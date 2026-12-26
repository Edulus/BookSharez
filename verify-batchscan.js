// Playwright verification for batch capture mode (core loop):
// add a book from the scanner → modal STAYS OPEN, flash confirms, session
// counter increments, and the flow is immediately ready for the next book.
// Serve the app dir on port 7654 first (node dev-server.js).
const { chromium } = require("playwright");

const APP = "http://localhost:7654/index.html";

const BOOK_A = { id: "book-A", isbn: "9780111111116", title: "The Way of Zen", author: "Alan Watts", cover_url: null };
const BOOK_B = { id: "book-B", isbn: "9780222222220", title: "Siddhartha", author: "Hermann Hesse", cover_url: null };
const BOOK_C = { id: "book-C", isbn: "9780333333334", title: "The Compleat Angler", author: "Izaak Walton", cover_url: null };

// Cover-path candidates for the "Compleat Angler" query: a modern edition
// with an ISBN, and a pre-ISBN first edition WITHOUT one — the real parity test.
const GBOOKS_COVER = {
  items: [
    { volumeInfo: { title: "The Compleat Angler", authors: ["Izaak Walton"], publishedDate: "1955", industryIdentifiers: [{ type: "ISBN_13", identifier: "9780333333334" }], imageLinks: {} } },
    { volumeInfo: { title: "The Compleat Angler", authors: ["Izaak Walton"], publishedDate: "1653", industryIdentifiers: [], imageLinks: {} } },
  ],
};

// Tiny valid 1×1 JPEG for the cover input
const TINY_JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
  "base64"
);

// access-control-expose-headers required or the browser hides content-range
const json = (route, body, headers = {}, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    headers: { "access-control-expose-headers": "content-range", ...headers },
    body: JSON.stringify(body),
  });
const isSingle = (route) => (route.request().headers()["accept"] || "").includes("vnd.pgrst.object");

let shelfInsertCount = 0;
let duplicateMode = false; // when true, shelf insert returns 23505
const listingPosts = []; // captured POST bodies to /rest/v1/listings
const shelfPosts = []; // captured POST bodies to /rest/v1/shelf_entries
const booksWriteViolations = []; // §6.1: any upsert/PATCH/DELETE against books

async function installRoutes(page) {
  await page.route("**/auth/v1/**", (route) => {
    const url = route.request().url();
    const user = { id: "test-user-id", email: "t@e.com", aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} };
    if (url.includes("/auth/v1/user")) return json(route, user);
    if (url.includes("/auth/v1/token"))
      return json(route, { access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r", user });
    return route.continue();
  });
  await page.route("**/rest/v1/books*", (route) => {
    const req = route.request();
    const url = req.url();
    // §6.1 guard: catalog writes are append-only for clients. An upsert
    // (on_conflict) or PATCH/DELETE from the app is a security regression.
    if (url.includes("on_conflict") || req.method() === "PATCH" || req.method() === "DELETE") {
      booksWriteViolations.push(req.method() + " " + url);
    }
    if (req.method() === "POST") {
      // upsert/insert from _addScannedToShelf — echo back an id from payload
      const body = req.postData() || "";
      if (body.includes('"isbn":null')) return json(route, { id: "book-noisbn" });
      const b = body.includes(BOOK_B.isbn) ? BOOK_B : BOOK_A;
      return json(route, { id: b.id });
    }
    // no-ISBN dedup lookup (isbn=is.null&title=eq...) → no existing match
    if (url.includes("isbn=is.null")) return json(route, []);
    // catalog lookups by isbn
    if (url.includes("isbn=eq." + BOOK_C.isbn)) return json(route, isSingle(route) ? BOOK_C : [BOOK_C]);
    if (url.includes("isbn=eq." + BOOK_B.isbn)) return json(route, isSingle(route) ? BOOK_B : [BOOK_B]);
    if (url.includes("isbn=eq." + BOOK_A.isbn)) return json(route, isSingle(route) ? BOOK_A : [BOOK_A]);
    return json(route, isSingle(route) ? BOOK_A : [BOOK_A]);
  });
  await page.route("**/rest/v1/shelf_entries*", (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      if (duplicateMode)
        return json(route, { code: "23505", message: "duplicate key value violates unique constraint", details: "", hint: "" }, {}, 409);
      shelfInsertCount++;
      shelfPosts.push(req.postData() || "");
      // insert().select("id").single() expects a single object back
      return json(route, { id: "entry-" + shelfInsertCount }, {}, 201);
    }
    if (req.method() === "HEAD") return json(route, [], { "content-range": "0-0/0" });
    if (isSingle(route)) return json(route, { id: "entry-existing" }); // duplicate-path lookup
    return json(route, []);
  });
  await page.route("**/rest/v1/notifications*", (route) => json(route, []));
  await page.route("**/rest/v1/listings*", (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      listingPosts.push(req.postData() || "");
      return json(route, { id: "list-new" }, {}, 201);
    }
    return json(route, []);
  });
  await page.route("**/rest/v1/profiles*", (route) => (isSingle(route) ? json(route, { id: "test-user-id", username: "me" }) : json(route, [])));
  await page.route("**/rest/v1/discussion_posts*", (route) => json(route, []));
  await page.route("**/rest/v1/listing_photos*", (route) => json(route, []));
  await page.route("**/rest/v1/follows*", (route) => json(route, [], { "content-range": "0-0/0" }));
  await page.route("**/books/v1/volumes*", (route) => {
    const q = decodeURIComponent(route.request().url());
    return json(route, q.includes("Compleat") ? GBOOKS_COVER : { items: [] });
  });
  await page.route("**/openlibrary.org/**", (route) => json(route, { docs: [] }));
  await page.route("**/functions/v1/**", (route) => route.fulfill({ status: 404, body: "{}" }));
  // registered after the generic 404 so it takes precedence; the function
  // wraps its payload in an { ok, data } envelope
  await page.route("**/functions/v1/vision-extract*", (route) =>
    json(route, { ok: true, data: { title: "The Compleat Angler", author: "Izaak Walton", isbn: "", confidence: "low" } }));
}

function fakeSession() {
  try { localStorage; } catch { return; }
  localStorage.setItem("sb-kkmxdemnbuyuxnrezxmn-auth-token", JSON.stringify({
    access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r",
    user: { id: "test-user-id", email: "t@e.com", aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} },
  }));
  // start each run with a clean per-day capture counter + loop metrics
  const key = "bsCaptures:" + new Date().toISOString().slice(0, 10);
  localStorage.removeItem(key);
  sessionStorage.removeItem("bsLoopMetrics");
}

let failures = 0;
function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}
const vis = (page, id) => page.evaluate((i) => { const el = document.getElementById(i); return !!el && el.style.display !== "none" && el.offsetParent !== null; }, id);
// The modal container is position:fixed → offsetParent is always null; use computed style.
const modalVis = (page, id) => page.evaluate((i) => { const el = document.getElementById(i); return !!el && getComputedStyle(el).display !== "none"; }, id);
const txt = (page, id) => page.evaluate((i) => (document.getElementById(i) || {}).textContent || "", id);

// Drive one capture via the manual-ISBN path (works headless, no camera).
async function captureViaManualEntry(page, isbn) {
  await page.evaluate((i) => {
    document.getElementById("scannerManualEntry").style.display = "";
    document.getElementById("scannerManualISBN").value = i;
    return window.scannerManualLookup();
  }, isbn);
  await page.waitForTimeout(400);
}

(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(); // phone-sized
  const errors = [];
  const dialogs = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("dialog", (d) => { dialogs.push(d.message()); d.accept(); });
  await installRoutes(page);
  await page.addInitScript(fakeSession);
  await page.goto(APP, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);

  // open the scanner (dashboard target = shelf-building mode)
  await page.evaluate(() => window.openBookScanner());
  check("scanner modal opens", await modalVis(page, "barcodeScannerModal"));
  check("session chip hidden at 0", !(await vis(page, "scannerSessionCount")));

  // ── capture 1 ──
  await captureViaManualEntry(page, "9780111111116");
  check("book A found state", (await txt(page, "scannerBookTitle")).includes("Way of Zen"));
  await page.click('button[onclick="addScannedBook(\'have\')"]');
  await page.waitForTimeout(500);

  check("modal STAYS OPEN after add", await modalVis(page, "barcodeScannerModal"));
  check("back on scanning state (ready for next book)", await vis(page, "scannerStateScanning"));
  check("no blocking dialog appeared", errors.length === 0); // alert() would hang playwright; reaching here at all is the real check
  check("flash confirms the add", (await txt(page, "scannerAddedMsg")).includes("Way of Zen"));
  check("session chip: 1 book", (await txt(page, "scannerSessionCount")).trim() === "1 book added today", await txt(page, "scannerSessionCount"));
  check("shelf insert hit the API", shelfInsertCount === 1, String(shelfInsertCount));

  // ── capture 2 (different book, straight away — the rhythm) ──
  await captureViaManualEntry(page, "9780222222220");
  check("book B found state", (await txt(page, "scannerBookTitle")).includes("Siddhartha"));
  await page.click('button[onclick="addScannedBook(\'have\')"]');
  await page.waitForTimeout(500);
  check("chip counts books: 2 books", (await txt(page, "scannerSessionCount")).trim() === "2 books added today", await txt(page, "scannerSessionCount"));
  check("flash names book B", (await txt(page, "scannerAddedMsg")).includes("Siddhartha"));

  // ── duplicate: same book again → no count bump, honest message ──
  duplicateMode = true;
  await captureViaManualEntry(page, "9780111111116");
  await page.click('button[onclick="addScannedBook(\'have\')"]');
  await page.waitForTimeout(500);
  check("duplicate: chip stays at 2", (await txt(page, "scannerSessionCount")).trim() === "2 books added today", await txt(page, "scannerSessionCount"));
  check("duplicate: message says already on shelf", (await txt(page, "scannerAddedMsg")).includes("already on your shelf"));
  duplicateMode = false;

  // ── counter survives closing and reopening the modal ──
  await page.evaluate(() => window.closeBarcodeScanner());
  await page.waitForTimeout(200);
  check("modal closed on demand", !(await modalVis(page, "barcodeScannerModal")));
  await page.evaluate(() => window.openBookScanner());
  await page.waitForTimeout(200);
  check("chip persists across reopen", (await txt(page, "scannerSessionCount")).trim() === "2 books added today", await txt(page, "scannerSessionCount"));

  // loop metrics survive scanner close/reopen (session-scoped)
  const midMetrics = await page.evaluate(() => window.loopMetricsSummary());
  check("metrics survive close/reopen (captures 3, have 3, dup 1)",
    midMetrics.captures === 3 && midMetrics.addsHave === 3 &&
    midMetrics.duplicates === 1 && midMetrics.listingsCreated === 0,
    JSON.stringify(midMetrics));

  check("no dialogs during batch adds", dialogs.length === 0, dialogs.join(" | "));

  // ── "No, Enter Manually": closes scanner and opens manual Books I Have form ──
  await captureViaManualEntry(page, "9780111111116");
  await page.click(".scanner-manual-btn");
  await page.waitForTimeout(400);

  check("Enter Manually: scanner closed", !(await modalVis(page, "barcodeScannerModal")));
  check("Enter Manually: Add to Shelf modal open", await modalVis(page, "addToShelfModal"));
  check("Enter Manually: shelfType defaulted to have", (await page.evaluate(() => document.getElementById("shelfType").value)) === "have");
  check("Enter Manually: ISBN prefilled", (await page.evaluate(() => document.getElementById("shelfISBN").value)) === "9780111111116");
  check("Enter Manually: title prefilled", (await page.evaluate(() => document.getElementById("shelfTitle").value)).includes("Way of Zen"));
  await page.evaluate(() => window.closeModal("addToShelfModal"));

  // ── Cover-path parity (§3.0): cover photo → candidates → SAME confirm screen ──
  // The no-ISBN candidate is the real test: pre-ISBN books must be first-class.
  await page.evaluate(() => window.openBookScanner());
  await page.waitForTimeout(200);
  await page.setInputFiles("#scannerCoverInput", { name: "cover.jpg", mimeType: "image/jpeg", buffer: TINY_JPEG });
  await page.waitForSelector("#scannerCoverResults > div", { timeout: 8000 });

  const candidateCount = await page.evaluate(() => document.querySelectorAll("#scannerCoverResults > div").length);
  check("cover: candidates rendered (incl. no-ISBN edition)", candidateCount === 2, String(candidateCount));

  // confirm the NO-ISBN candidate (second in the mock: the 1653 edition)
  await page.click("#scannerCoverResults > div:nth-child(2)");
  await page.waitForTimeout(500);

  check("cover no-ISBN: lands on the SAME confirm screen", await vis(page, "scannerStateFound"));
  check("cover no-ISBN: scanner modal still open (no reopen)", await modalVis(page, "barcodeScannerModal"));
  check("cover no-ISBN: no dead-end manual form", !(await vis(page, "scannerManualEntry")));
  check("cover no-ISBN: title shown", (await txt(page, "scannerBookTitle")).includes("Compleat Angler"));
  check("cover no-ISBN: Books I Have + Enter Manually + Cancel exposed", await page.evaluate(() => {
    const v = (sel) => { const el = document.querySelector(sel); return !!el && el.offsetParent !== null; };
    return v('button[onclick="addScannedBook(\'have\')"]') && v(".scanner-manual-btn") && v(".scanner-rescan-btn");
  }));

  // Confirm Yes → adds no-ISBN book to Books I Have
  const shelfPostsBefore = shelfPosts.length;
  await page.click('button[onclick="addScannedBook(\'have\')"]');
  await page.waitForTimeout(600);

  check("cover no-ISBN: canonical book row created (isbn:null insert)", shelfPosts.length === shelfPostsBefore + 1 && shelfPosts[shelfPosts.length - 1].includes('"book_id":"book-noisbn"'), shelfPosts[shelfPosts.length - 1]);
  check("cover no-ISBN: scanner stays open for next book", await modalVis(page, "barcodeScannerModal"));

  // ── Cover-path parity: the WITH-ISBN candidate also lands on confirm screen ──
  await page.setInputFiles("#scannerCoverInput", { name: "cover2.jpg", mimeType: "image/jpeg", buffer: TINY_JPEG });
  await page.waitForSelector("#scannerCoverResults > div", { timeout: 8000 });
  await page.click("#scannerCoverResults > div:nth-child(1)"); // the 1955 edition (ISBN)
  await page.waitForTimeout(500);
  check("cover with-ISBN: lands on confirm screen (not re-routed away)", await vis(page, "scannerStateFound"));
  check("cover with-ISBN: candidate metadata kept", (await txt(page, "scannerBookTitle")).includes("Compleat Angler"));
  await page.click(".scanner-rescan-btn"); // Cancel returns to scanning state
  await page.waitForTimeout(300);
  check("Cancel returns to scanning state", await vis(page, "scannerStateScanning"));
  await page.evaluate(() => window.closeBarcodeScanner());

  // ── Loop metrics after the whole mixed session ──
  const m = await page.evaluate(() => window.loopMetricsSummary());
  check("metrics: captures = 6 (re-scans and no-ISBN cover count)", m.captures === 6, JSON.stringify(m));
  check("metrics: addsHave = 4", m.addsHave === 4, JSON.stringify(m));
  check("metrics: exactly one duplicate outcome", m.duplicates === 1, String(m.duplicates));
  check("metrics: captures/minute computed from open time", m.capturesPerMinute > 0 && m.activeMs > 0,
    `rate=${m.capturesPerMinute} activeMs=${m.activeMs}`);

  check("§6.1: no catalog upsert/PATCH/DELETE from the client (append-only)",
    booksWriteViolations.length === 0, booksWriteViolations.join(" | "));

  // ── Photo reader without native BarcodeDetector: real images, real decoder ──
  const drawBarcodes = (codes) => page.evaluate((list) => {
    const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
    const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
    const flip = (b) => b.replace(/./g, (c) => 1 - c);
    const ean13 = (c) => "101" +
      [1, 2, 3, 4, 5, 6].map((i) => (PARITY[c[0]][i - 1] === "L" ? L[c[i]] : [...flip(L[c[i]])].reverse().join(""))).join("") +
      "01010" + [7, 8, 9, 10, 11, 12].map((i) => flip(L[c[i]])).join("") + "101";
    const canvas = document.createElement("canvas");
    canvas.width = 500; canvas.height = 220 * list.length;
    const g = canvas.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#000";
    list.forEach((code, n) => [...ean13(code)].forEach((bit, i) => { if (bit === "1") g.fillRect(100 + i * 3, 40 + n * 220, 3, 140); }));
    return canvas.toDataURL("image/png").split(",")[1];
  }, codes);
  const scanPhoto = async (codes) => {
    await page.setInputFiles("#scannerPhotoInput", { name: "back.png", mimeType: "image/png", buffer: Buffer.from(await drawBarcodes(codes), "base64") });
    await page.waitForFunction(() => document.getElementById("scannerStateFound").style.display === "block" ||
      /price barcode|Couldn't read/.test(document.getElementById("scannerStatus").textContent), null, { timeout: 15000 }).catch(() => {});
    return txt(page, "scannerStatus");
  };
  await page.evaluate(() => { delete window.BarcodeDetector; window.openBookScanner(); });
  let status = await scanPhoto(["9783161484100"]);
  check("photo reader: decodes a real ISBN barcode", status.includes("9783161484100"), status);
  await page.evaluate(() => window.scannerReset());
  status = await scanPhoto(["1234567891019", "9783161484100"]);
  check("photo reader: ISBN wins when a price barcode is in the photo", status.includes("9783161484100"), status);
  await page.evaluate(() => window.scannerReset());
  status = await scanPhoto(["1234567891019"]);
  check("photo reader: price barcode alone asks for the ISBN", status.includes("price barcode"), status);
  await page.evaluate(() => { document.activeElement.blur(); return window.closeBarcodeScanner(); });

  // ── Cover choices: an AI-supplied ISBN never skips the list, and "Show more
  // covers" brings in every edition of the book ──
  const hobbit = { title: "The Hobbit", author: "J.R.R. Tolkien", isbn: "9780261102217", confidence: "high" };
  let coverVisionData = hobbit;
  await page.route("**/functions/v1/vision-extract*", (route) => json(route, { ok: true, data: coverVisionData }));
  await page.route("**/functions/v1/isbn-lookup*", (route) =>
    json(route, { ok: true, found: true, book: { isbn: hobbit.isbn, title: "The Hobbit", author: hobbit.author, coverUrl: null } }));
  const TOVE_ISBN = "9789129000009";
  const lookedUp = [];
  const noCatalogRows = (route) => {
    lookedUp.push(route.request().url());
    return json(route, []);
  };
  await page.route("**/rest/v1/books*", noCatalogRows);
  let editionCalls = [], editionsDown = false;
  await page.route("https://openlibrary.org/**", (route) => {
    const url = route.request().url();
    if (url.includes("/search.json")) {
      return json(route, { docs: [
        { key: "/works/OL1W", title: "The Hobbit", author_name: [hobbit.author], isbn: ["9780007458424"], cover_i: 1, first_publish_year: 1937 },
        ...Array.from({ length: 7 }, (_, i) => ({ key: "/works/OL9" + i + "W", title: "Unrelated Guide " + i, author_name: ["Someone"], isbn: ["978000000100" + i] })),
      ] });
    }
    if (url.includes("/editions.json")) {
      editionCalls.push(url);
      if (editionsDown) return route.fulfill({ status: 503, body: "" });
      const offset = Number(new URL(url).searchParams.get("offset"));
      const all = Array.from({ length: 101 }, (_, i) => ({ title: "The Hobbit", publishers: ["Publisher " + i], publish_date: "May 19" + String(i % 100).padStart(2, "0"), isbn_13: ["97800000" + String(10000 + i)], covers: i % 2 ? [100 + i] : [-1] }));
      all[100] = { title: "The Hobbit", publishers: ["Rabén & Sjögren"], publish_date: "1962", isbn_13: [TOVE_ISBN], covers: [555], contributions: ["Tove Jansson (Illustrator)"] };
      return json(route, { entries: all.slice(offset, offset + 100) });
    }
    return json(route, {});
  });
  const choices = () => page.evaluate(() => [...document.querySelectorAll("#scannerCoverResults > div")].map((d) => d.innerText));
  const moreButton = page.locator(".scanner-more-covers");
  const scanHobbit = async (input = "#scannerCoverInput") => {
    await page.evaluate(() => window.openBookScanner());
    await page.setInputFiles(input, { name: "hobbit.jpg", mimeType: "image/jpeg", buffer: TINY_JPEG });
    await moreButton.waitFor({ timeout: 9000 });
  };

  const titles = await page.evaluate(() => {
    const title = () => document.getElementById("scannerModalTitle").textContent;
    window.openBarcodeScanner("sell"); const sell = title();
    window.openBookScanner(); return [sell, title()];
  });
  check("scanner title says what it adds to", titles.join() === "Scan a Book to Sell,Add Books to Shelf", titles.join());
  await scanHobbit("#scannerCoverUpload");
  check("upload: a saved cover picture gives the same list of choices", (await choices()).length > 0);
  check("upload: opens saved photos; the scan button opens the camera", await page.evaluate(() =>
    !document.getElementById("scannerCoverUpload").hasAttribute("capture") && document.getElementById("scannerCoverInput").hasAttribute("capture")));
  await page.evaluate(() => window.scannerReset());

  await scanHobbit();
  let list = await choices();
  check("cover with AI ISBN: shows choices instead of jumping to one book", list.length === 5 && !(await vis(page, "scannerStateFound")), "choices=" + list.length);
  check("cover with no credits (old vision-extract): does not prefetch editions", editionCalls.length === 0, "editionCalls=" + editionCalls.length);
  const box = await moreButton.boundingBox();
  check("cover choices: Show more button is 44px tall", !!box && box.height >= 44, JSON.stringify(box));
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + "/choices1.png" });
  await moreButton.click();
  await page.waitForFunction(() => document.querySelectorAll("#scannerCoverResults > div").length > 5, null, { timeout: 5000 }).catch(() => {});
  list = await choices();
  check("Show more: adds ten editions with publisher and year", list.length === 15 && /Publisher \d+/.test(list[6]) && /19\d\d/.test(list[6]), list[6]);
  if (process.env.SHOT_DIR) await page.screenshot({ path: process.env.SHOT_DIR + "/choices2.png" });
  for (let i = 0; i < 20 && (await moreButton.innerText()) === "Show more covers"; i++) {
    const before = (await choices()).length;
    await moreButton.click();
    await page.waitForFunction((n) => document.querySelectorAll("#scannerCoverResults > div").length > n, before, { timeout: 5000 }).catch(() => {});
  }
  list = await choices();
  check("Show more: reaches every edition once, across pages", new Set(list).size === list.length && list.filter((t) => t.includes("The Hobbit")).length === 103 && editionCalls.length === 2, list.length + " choices, calls=" + editionCalls.length);
  check("Show more: ends with a manual option", (await moreButton.innerText()).includes("enter it myself"), await moreButton.innerText());
  await moreButton.click();
  check("Show more: manual option opens the ISBN box", await vis(page, "scannerManualEntry"));
  const tove = page.locator("#scannerCoverResults > div", { hasText: "Tove Jansson" });
  const pickedCover = await tove.locator("img").getAttribute("src");
  await tove.click();
  await page.waitForTimeout(300);
  check("illustrated edition can be picked, with its own ISBN and cover", await vis(page, "scannerStateFound") &&
    pickedCover.includes("/b/id/555-") && lookedUp.some((u) => u.includes("isbn=eq." + TOVE_ISBN)), pickedCover);

  editionsDown = true;
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();
  await moreButton.click();
  await page.waitForFunction(() => document.querySelectorAll("#scannerCoverResults > div").length > 5, null, { timeout: 5000 }).catch(() => {});
  list = await choices();
  check("Show more: still offers the other results when editions fail", list.length === 9 && !(await moreButton.isDisabled()), "choices=" + list.length);

  // ── Cover credits: prefetch editions and put matching credited edition first ──
  editionsDown = false;
  editionCalls = [];
  coverVisionData = { ...hobbit, credits: "ILLUSTRATED BY TOVÉ JÁNSSON" };
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();
  list = await choices();
  check("cover credits: loads editions before showing list and puts credited edition first (case/accents/stop-words ignored)",
    list.length === 5 && editionCalls.length === 2 && list[0].includes("Tove Jansson"),
    `calls=${editionCalls.length} first=${JSON.stringify(list[0])}`);
  await moreButton.click();
  await page.waitForFunction(() => document.querySelectorAll("#scannerCoverResults > div").length > 5, null, { timeout: 5000 }).catch(() => {});
  list = await choices();
  check("cover credits: Show more reuses prefetched editions without re-fetching",
    list.length === 15 && editionCalls.length === 2, `choices=${list.length} calls=${editionCalls.length}`);

  editionsDown = true;
  editionCalls = [];
  coverVisionData = { ...hobbit, credits: "Illustrated by Tove Jansson" };
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();
  list = await choices();
  check("cover credits + editions fail: falls back to normal list",
    list.length === 5 && !list[0].includes("Tove Jansson") && (await txt(page, "scannerStatus")).includes("Select the correct book"),
    `choices=${list.length} first=${JSON.stringify(list[0])}`);
  await moreButton.click();
  await page.waitForFunction(() => document.querySelectorAll("#scannerCoverResults > div").length > 5, null, { timeout: 5000 }).catch(() => {});
  list = await choices();
  check("cover credits + editions fail: Show more still offers remaining results",
    list.length === 9 && !(await moreButton.isDisabled()), "choices=" + list.length);

  // The real record: a special edition filed as its own book, which the plain
  // title + author search does not return.
  coverVisionData = { ...hobbit, isbn: null, credits: "Illustrated by Tove Jansson" };
  const searches = [];
  await page.route("https://openlibrary.org/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/search.json") {
      const q = url.searchParams.get("q");
      searches.push(q);
      const main = { key: "/works/OL1W", title: "The Hobbit", author_name: [hobbit.author], isbn: ["9780007458424"], cover_i: 1 };
      const special = { key: "/works/OL45346371W", title: "The Hobbit", author_name: [hobbit.author, "Tove Jansson"], isbn: ["9780008843076"], cover_i: 15266208 };
      return json(route, { docs: /jansson/i.test(q) ? [special] : [main] });
    }
    if (url.pathname === "/works/OL45346371W/editions.json") return json(route, { entries: [{
      title: "The Hobbit", subtitle: "Illustrated by Tove Jansson", publishers: ["HarperCollins Publishers Limited"], publish_date: "2026",
      isbn_13: ["9780008843076"], covers: [15266208], contributors: [{ role: "Illustrator", name: "Tove Jansson" }] }] });
    return json(route, { entries: [{ title: "The Hobbit", publishers: ["Allen & Unwin"], publish_date: "1937", isbn_13: ["9780000000019"], contributors: [{ role: "Illustrator", name: "Alan Lee" }] }] });
  });
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();
  list = await choices();
  check("cover credits: finds a special edition filed as a separate book, and lists it first",
    /2026/.test(list[0]) && list[0].includes("Illustrated by Tove Jansson") && list.filter((t) => t.includes("Tove Jansson")).length === 1 && list.length === 2,
    JSON.stringify({ list, searches }));
  // An earlier ISBN lookup saved this book without a cover; the main book also
  // has a foreign edition by the same illustrator.
  const savedCopy = (route) => json(route, [{ id: "b1", isbn: "9780008843076", title: "The Hobbit", author: hobbit.author, cover_url: null }]);
  await page.route("**/rest/v1/books*", savedCopy);
  await page.route("https://openlibrary.org/works/OL1W/editions.json*", (route) => json(route, { entries: [{
    title: "Hobbiten", publishers: ["Tiden Norsk Forlag"], publish_date: "2023", isbn_13: ["9780000000026"], covers: [9], contributors: [{ role: "Illustrator", name: "Tove Jansson" }] }] }));
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();
  const saved = await choices();
  check("cover credits: a copy saved without a cover doesn't hide the right edition",
    saved[0].includes("Illustrated by Tove Jansson") && saved[0].includes("2026") && (await page.locator("#scannerCoverResults > div").first().locator("img").count()) === 1, JSON.stringify(saved));
  // Picking it keeps its cover, though the saved copy has none.
  const savedRow = (route) => json(route, { id: "b1", isbn: "9780008843076", title: "The Hobbit", author: hobbit.author, cover_url: null });
  await page.route("**/rest/v1/books?select=id%2Cisbn%2Ctitle%2Cauthor%2Ccover_url&isbn=eq.*", savedRow);
  const anyPicture = (route) => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="6" height="9"/>' });
  await page.route("https://covers.openlibrary.org/**", anyPicture);
  const fillsCover = page.waitForRequest("**/functions/v1/isbn-lookup*", { timeout: 5000 }).then(() => true, () => false);
  await page.locator("#scannerCoverResults > div").first().click();
  await page.waitForSelector("#scannerStateFound", { state: "visible", timeout: 5000 });
  const keptCover = await page.evaluate(() => document.getElementById("scannerBookCover").src);
  check("picked book: a saved copy without a cover keeps the picked cover", keptCover.includes("15266208"), keptCover.slice(0, 80));
  check("picked book: asks the server to save the missing cover", await fillsCover);
  await page.unroute("https://covers.openlibrary.org/**", anyPicture);
  await page.unroute("**/rest/v1/books?select=id%2Cisbn%2Ctitle%2Cauthor%2Ccover_url&isbn=eq.*", savedRow);
  await page.unroute("**/rest/v1/books*", savedCopy);
  await page.unroute("https://openlibrary.org/works/OL1W/editions.json*");
  await page.evaluate(() => window.scannerReset());
  await scanHobbit();

  check("editions: the same credit is not repeated", !list[0].includes("(Illustrator)"), list[0]);
  await moreButton.click();
  await page.waitForFunction(() => document.querySelectorAll("#scannerCoverResults > div").length > 2, null, { timeout: 5000 }).catch(() => {});
  check("editions: contributors are read", (await choices()).some((t) => t.includes("Alan Lee (Illustrator)")), JSON.stringify(await choices()));

  await page.unroute("https://openlibrary.org/**");
  await page.unroute("**/functions/v1/isbn-lookup*");
  await page.unroute("**/rest/v1/books*", noCatalogRows);
  await page.evaluate(() => { window.scannerReset(); return window.closeBarcodeScanner(); });

  // ── Sections + status banner: the AI service fails while reading a cover ──
  await page.route("**/functions/v1/vision-extract*", (route) => route.fulfill({
    status: 502, contentType: "application/json", headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify({ ok: false, error: "Couldn't read the image. Try a clearer photo or enter details manually." }),
  }));
  await page.evaluate(() => window.openBookScanner());
  check("scanner has separate Cover and Barcode sections", await page.evaluate(() =>
    !!document.querySelector("#scannerCoverSection #scannerCoverInput") &&
    ["scannerPhotoInput", "btnLiveCamera"].every((id) => document.querySelector(`#scannerBarcodeSection #${id}`))));
  check("barcode choices: live scan first, then photo, then typing", await page.evaluate(() => {
    const items = [...document.querySelectorAll("#scannerBarcodeSection .scanner-photo-options > *")];
    return items.map((el) => el.textContent.trim()).join("|") === "Scan Barcode|Take Photo of Barcode|Type In ISBN" &&
      items[0].id === "btnLiveCamera" && items[0].classList.contains("scanner-photo-primary") && !!items[1].querySelector("#scannerPhotoInput");
  }));
  check("ISBN box hidden until asked for", !(await vis(page, "scannerManualEntry")));
  await page.click("#btnTypeIsbn");
  check("Type In ISBN: box opens, ready to type", (await vis(page, "scannerManualEntry")) && await page.evaluate(() => document.activeElement.id === "scannerManualISBN"));
  const typed = async (value) => {
    await page.fill("#scannerManualISBN", value);
    return page.evaluate(() => { const el = document.getElementById("scannerIsbnHint"); return el.className.split("isbn-")[1] + ": " + el.textContent; });
  };
  for (const [value, expected, why] of [
    ["978044", /^typing: 6 digits so far/, "half typed"],
    ["978-0-441-17271-9", /^ok/, "right, with dashes"],
    ["080442957X", /^ok/, "10 digits ending in X"],
    ["080442957", /^ok: If it ends in X/, "X left off on a number pad"],
    ["9780441172718", /^wrong: One of the digits/, "one wrong digit"],
    ["9780414172719", /^wrong: One of the digits/, "two digits swapped"],
    ["0441172710", /^wrong: One of the digits/, "10 digits, one wrong"],
    ["9780441172", /^typing: 10 of 13/, "10 digits into a 13-digit one"],
    ["0718310079953", /^wrong: .*978 or 979/, "price barcode number"],
    ["97804411727199", /^wrong: That's 14 digits/, "too long"],
    ["97804A", /^wrong: .*only numbers/, "a letter"],
    ["441172717", /^ok: Older 9-digit/, "9-digit number from an older book"],
  ]) check(`ISBN help: ${why}`, expected.test(await typed(value)), await typed(value));
  const helper = await page.evaluate(async () => {
    const { checkIsbn } = await import("/js/isbn-check.js");
    return [checkIsbn("080442957").isbn, checkIsbn("441172717").isbn, checkIsbn("978-0-441-17271-9").isbn].join(" ");
  });
  check("ISBN help: fills in a left-off X or first 0", helper === "080442957X 0441172717 9780441172719", helper);
  await typed("9780441172718");
  await page.click("#scannerManualEntry .btn-primary");
  check("wrong ISBN: warns before looking it up", /tap Look Up again/.test(await txt(page, "scannerIsbnHint")) && await vis(page, "scannerManualEntry"));
  await page.evaluate(() => window.closeBarcodeScanner());
  await page.evaluate(() => window.openBookScanner());
  check("ISBN box hidden again next time", !(await vis(page, "scannerManualEntry")));
  await page.evaluate(() => {
    window.__media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => { throw new Error("denied"); } } });
  });
  await page.click("#btnLiveCamera");
  await page.waitForSelector(".scanner-status-error", { timeout: 5000 }).catch(() => {});
  check("camera refused: says so and offers the button again", /take a photo/.test(await txt(page, "scannerStatus")) && await vis(page, "btnLiveCamera"), await txt(page, "scannerStatus"));
  await page.evaluate(() => {
    if (window.__media) Object.defineProperty(navigator, "mediaDevices", window.__media); else delete navigator.mediaDevices;
    return window.closeBarcodeScanner();
  });
  await page.evaluate(() => window.openBookScanner());
  check("status banner hidden until there is something to say", !(await vis(page, "scannerStatus")));
  await page.setInputFiles("#scannerCoverInput", { name: "cover3.jpg", mimeType: "image/jpeg", buffer: TINY_JPEG });
  await page.waitForSelector(".scanner-status-error", { timeout: 8000 }).catch(() => {});
  const banner = await page.evaluate(() => {
    document.querySelector("#barcodeScannerModal .modal-body").scrollTop = 9999;
    const el = document.getElementById("scannerStatus"), r = el.getBoundingClientRect();
    const onTop = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: el.textContent, error: el.classList.contains("scanner-status-error"), onScreen: r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && el.contains(onTop) };
  });
  check("cover failure: error banner stays on screen, even scrolled down", banner.error && banner.onScreen, JSON.stringify(banner));
  check("cover failure: service error doesn't blame the photo", /AI reader isn't working/.test(banner.text) && !/clearer photo/.test(banner.text), banner.text);
  check("cover failure: ISBN box is shown and not covered", await page.evaluate(() => {
    const el = document.getElementById("scannerManualISBN"), r = el.getBoundingClientRect();
    return r.height > 0 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
  }));
  await page.evaluate(() => window.closeBarcodeScanner());

  // ── Price barcode beside the ISBN (native BarcodeDetector, stubbed) ──
  // Runs after the metrics checks: these captures would change the counts.
  await page.evaluate(() => {
    window.__frames = [];
    window.BarcodeDetector = class {
      async detect() {
        const codes = window.__frames.length > 1 ? window.__frames.shift() : window.__frames[0] || [];
        return codes.map((rawValue) => ({ rawValue }));
      }
    };
    const canvas = document.createElement("canvas");
    canvas.getContext("2d").fillRect(0, 0, 10, 10);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true, value: { getUserMedia: async () => canvas.captureStream(10) },
    });
    window.openBookScanner();
    window.__frames = [["071831007995"]];
    window.startLiveCamera();
  });
  await page.waitForFunction(() => document.getElementById("scannerStatus").textContent.includes("price barcode"), null, { timeout: 5000 }).catch(() => {});
  check("price barcode live: hint shown", (await txt(page, "scannerStatus")).includes("price barcode"));
  check("price barcode live: ISBN input not focused", await page.evaluate(() => document.activeElement.id !== "scannerManualISBN"));
  await page.evaluate(() => { window.__frames = [["9780111111116"]]; });
  await page.waitForFunction(() => document.getElementById("scannerStateFound").style.display === "block", null, { timeout: 5000 }).catch(() => {});
  check("price barcode live: keeps scanning and finds the ISBN", await vis(page, "scannerStateFound"));
  await page.click(".scanner-rescan-btn");
  await page.waitForTimeout(300);
  check("price barcode live: manual entry hidden for the next book", !(await vis(page, "scannerManualEntry")));

  await page.evaluate(() => { window.__frames = [["071831007995", "9780111111116"]]; });
  await page.setInputFiles("#scannerPhotoInput", { name: "back.png", mimeType: "image/png", buffer: Buffer.from(
    await page.evaluate(() => document.createElement("canvas").toDataURL("image/png").split(",")[1]), "base64") });
  await page.waitForFunction(() => document.getElementById("scannerStateFound").style.display === "block", null, { timeout: 5000 }).catch(() => {});
  check("two barcodes in one photo: ISBN wins over price code", await vis(page, "scannerStateFound"));

  // ── Failed ISBN lookup: must NOT show or save a fake "ISBN: ..." title ──
  const PLACEHOLDER_ISBN = "9780999999998";
  const MISSING_ISBN = "9780000000002";
  const isbnRepairCalls = [];
  const placeholderBookPosts = [];
  await page.route("**/rest/v1/books*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (req.method() === "POST" && /"title"\s*:\s*"ISBN:/i.test(req.postData() || "")) {
      placeholderBookPosts.push(req.postData());
    }
    if (url.includes("isbn=eq." + MISSING_ISBN)) {
      return json(route, isSingle(route) ? null : []);
    }
    if (url.includes("isbn=eq." + PLACEHOLDER_ISBN)) {
      const row = { id: "book-placeholder-id", isbn: PLACEHOLDER_ISBN, title: "ISBN: " + PLACEHOLDER_ISBN, author: "", cover_url: null };
      return json(route, isSingle(route) ? row : [row]);
    }
    return route.fallback();
  });
  await page.route("**/functions/v1/isbn-lookup*", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    if (body.isbn === MISSING_ISBN) return json(route, { found: false });
    if (body.isbn === PLACEHOLDER_ISBN) {
      isbnRepairCalls.push(body);
      return json(route, {
        found: true, source: "manual_repair",
        book: { isbn: PLACEHOLDER_ISBN, title: body.title || "Real Recovered Book", author: body.author || null, coverUrl: null },
      });
    }
    return route.fallback();
  });
  await page.route("**/functions/v1/book-enrichment*", async (route) => {
    const body = JSON.parse(route.request().postData() || "{}");
    if (body.isbn === MISSING_ISBN) return json(route, { enriched: false });
    return route.fallback();
  });
  await page.route("https://openlibrary.org/**", (route) => json(route, {}));
  await page.route("https://www.googleapis.com/**", (route) => json(route, { totalItems: 0 }));

  await page.evaluate(() => window.openBookScanner());
  await page.evaluate((isbn) => {
    document.getElementById("scannerManualEntry").style.display = "";
    document.getElementById("scannerManualISBN").value = isbn;
    return window.scannerManualLookup();
  }, MISSING_ISBN);
  await page.waitForFunction(() => document.getElementById("addToShelfModal").style.display === "block", null, { timeout: 10000 }).catch(() => {});
  check("failed lookup: opens manual Add to Shelf modal (no fake ISBN card)",
    await modalVis(page, "addToShelfModal") && !(await vis(page, "scannerStateFound")));
  check("failed lookup: pre-fills ISBN and leaves title empty", await page.evaluate((isbn) =>
    document.getElementById("shelfISBN").value === isbn &&
    document.getElementById("shelfTitle").value === "", MISSING_ISBN));
  check("failed lookup: never POSTs a placeholder 'ISBN: ...' row", placeholderBookPosts.length === 0, placeholderBookPosts.join(" | "));

  // ── Existing placeholder row: manual save triggers server-side repair via isbn-lookup ──
  await page.evaluate((isbn) => {
    document.getElementById("shelfISBN").value = isbn;
    document.getElementById("shelfTitle").value = "Real Recovered Book";
    document.getElementById("shelfAuthor").value = "Real Author";
  }, PLACEHOLDER_ISBN);
  await page.click('#addToShelfForm button[type="submit"]');
  await page.waitForFunction(() => document.getElementById("addToShelfModal").style.display !== "block", null, { timeout: 8000 }).catch(() => {});
  check("placeholder row repair: ensureBook invokes isbn-lookup with real title",
    isbnRepairCalls.some((c) => c.isbn === PLACEHOLDER_ISBN && c.title === "Real Recovered Book" && c.author === "Real Author"),
    JSON.stringify(isbnRepairCalls));

  check("no page errors", errors.length === 0, errors.join(" | "));
  await browser.close();
  console.log(failures === 0 ? "\nALL BATCH-CAPTURE CHECKS PASSED" : `\n${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})();
