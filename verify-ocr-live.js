// LIVE OCR probe — downloads a small set of real book covers from Open Library
// into a temp directory and sends them through the live Supabase `vision-extract`
// Edge Function (cover mode), reporting HTTP status, latency, server errors,
// and title/author extraction accuracy.
//
// Usage:
//   # Full live OCR test (recommended — pass a user JWT):
//   SUPABASE_JWT="<access_token>" node verify-ocr-live.js
//
//   # Or sign in with a throwaway test account:
//   TEST_EMAIL="test@example.com" TEST_PASSWORD="..." node verify-ocr-live.js
//
//   # Without credentials (downloads sample covers + checks 401 auth gate):
//   node verify-ocr-live.js
//
// Zero external dependencies (uses Node 18+ built-in fetch). Never stores
// covers in the repository; temp images are removed after the run.

const fs = require("fs");
const os = require("os");
const path = require("path");

const cfg = fs.readFileSync(path.join(__dirname, "js/supabase-config.js"), "utf8");
const SUPABASE_URL = (cfg.match(/SUPABASE_URL\s*=\s*"([^"]+)"/) || [])[1];
const SUPABASE_KEY = (cfg.match(/SUPABASE_PUBLISHABLE_KEY\s*=\s*"([^"]+)"/) || [])[1];
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Couldn't read SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY from js/supabase-config.js");
  process.exit(1);
}

const SAMPLE_BOOKS = [
  { isbn: "9780441172719", title: "Dune", author: "Frank Herbert" },
  { isbn: "9780547928227", title: "The Hobbit", author: "Tolkien" },
  { isbn: "9780451524935", title: "1984", author: "George Orwell" },
  { isbn: "9780141439518", title: "Pride and Prejudice", author: "Jane Austen" },
  { isbn: "9780061120084", title: "To Kill a Mockingbird", author: "Harper Lee" },
];

const KEEP_FILES = process.argv.includes("--keep");
const TMP_DIR = path.join(os.tmpdir(), "booksharez-ocr-covers");
let failures = 0;

function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}

async function getAccessToken() {
  if (process.env.SUPABASE_JWT) return process.env.SUPABASE_JWT.trim();
  const email = process.env.TEST_EMAIL;
  const password = process.env.TEST_PASSWORD;
  if (!email || !password) return null;

  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    throw new Error(`Sign-in failed (HTTP ${res.status}): ${json.error_description || json.msg || json.error || "unknown error"}`);
  }
  return json.access_token;
}

async function downloadCover(book) {
  const url = `https://covers.openlibrary.org/b/isbn/${book.isbn}-M.jpg?default=false`;
  const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const contentType = (res.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
  const mimeType = ["image/jpeg", "image/png", "image/webp"].includes(contentType) ? contentType : "image/jpeg";
  const filePath = path.join(TMP_DIR, `${book.isbn}.jpg`);
  fs.writeFileSync(filePath, buf);
  return { buf, mimeType, filePath };
}

function norm(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

async function callVisionExtract(token, imageBase64, mimeType) {
  const t0 = Date.now();
  const res = await fetch(`${SUPABASE_URL}/functions/v1/vision-extract`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ imageBase64, mimeType, mode: "cover" }),
    signal: AbortSignal.timeout(30000),
  });
  const elapsedMs = Date.now() - t0;
  const text = await res.text().catch(() => "");
  let json = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  return { status: res.status, ok: res.ok, elapsedMs, json, rawText: text.slice(0, 200) };
}

(async () => {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  try {
    // 1. Download real covers from Open Library into temp dir.
    const covers = [];
    for (const book of SAMPLE_BOOKS) {
      try {
        const cov = await downloadCover(book);
        covers.push({ book, ...cov });
        console.log(`COVER ${book.isbn} (${book.title}) -> ${Math.round(cov.buf.length / 1024)} KB ${cov.mimeType}`);
      } catch (e) {
        console.log(`SKIP  ${book.isbn} (${book.title}) download failed: ${e.message}`);
      }
    }
    check("downloaded at least 1 real sample cover", covers.length > 0, `count=${covers.length}`);
    if (!covers.length) process.exit(1);

    // 2. Verify unauthenticated request is rejected (401).
    const anonCheck = await callVisionExtract(SUPABASE_KEY, covers[0].buf.toString("base64"), covers[0].mimeType);
    check("vision-extract rejects unauthenticated call (401)", anonCheck.status === 401, `status=${anonCheck.status}`);

    // 3. Get user JWT if provided.
    const token = await getAccessToken();
    if (!token) {
      console.log("\nSKIP  Full live OCR run skipped (no SUPABASE_JWT or TEST_EMAIL/TEST_PASSWORD set).");
      console.log("      To run real OCR against the deployed vision-extract Edge Function:");
      console.log('      TEST_EMAIL="you@example.com" TEST_PASSWORD="..." node verify-ocr-live.js');
      process.exit(failures === 0 ? 0 : 1);
    }

    // 4. Send each real cover to live vision-extract.
    console.log("");
    for (const item of covers) {
      const { book, buf, mimeType } = item;
      const r = await callVisionExtract(token, buf.toString("base64"), mimeType);
      if (!r.ok || !r.json || !r.json.ok) {
        const reason = r.json?.reason ? ` [${r.json.reason}]` : "";
        const serverErr = r.json?.error || r.json?.message || r.rawText || "unknown error";
        check(`OCR ${book.title}`, false, `HTTP ${r.status}${reason}, ${r.elapsedMs}ms: ${serverErr}`);
        continue;
      }
      const d = r.json.data || {};
      const titleHit = norm(d.title).includes(norm(book.title));
      const authorHit = norm(d.author).includes(norm(book.author));
      check(
        `OCR ${book.title}`,
        titleHit && authorHit,
        `${r.elapsedMs}ms | got title="${d.title || ""}" author="${d.author || ""}" conf=${d.confidence || "?"}`
      );
    }

    console.log(failures === 0 ? "\nALL LIVE OCR CHECKS PASSED" : `\n${failures} FAILURES`);
    process.exit(failures === 0 ? 0 : 1);
  } finally {
    if (!KEEP_FILES) {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    }
  }
})().catch((e) => {
  console.error("FATAL:", e.message);
  process.exit(1);
});
