// Playwright verification of the "Download CSV" button on Books I Have.
// Serve the app dir on port 7654 first (node dev-server.js).
const { chromium } = require("playwright");
const fs = require("fs");

const APP = "http://localhost:7654/index.html";
const user = { id: "test-user-id", email: "t@e.com", aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} };
const json = (route, body, status = 200) =>
  route.fulfill({ status, contentType: "application/json", headers: { "access-control-expose-headers": "content-range" }, body: JSON.stringify(body) });

const book = (i, extra = {}) => ({
  id: "entry-" + i, added_at: "2026-12-20T10:00:00",
  books: { id: "book-" + i, isbn: "9780441172719", title: "Book " + i, author: "Author", cover_url: "", ...extra },
});
const SPECIAL = [
  book(0, { title: 'Dune, "Deluxe"\nEdition', author: "Frank Herbert", publisher: "Ace", publish_date: "2005-01-01", page_count: 604, hc_genres: ["Sci-Fi", "Classics"], hc_series_name: "Dune", hc_series_pos: 1.0, hc_slug: "dune" }),
  book(1, { title: "L'élégance du hérisson", isbn: null }),
  book(2, { title: '=HYPERLINK("http://bad.example")', author: "@evil" }),
  book(3, { title: "-1 and Other Stories", isbn: "080442957X" }),
];
const LISTINGS = [
  { id: "l1", book_id: "book-0", price: 7.5, condition: "very_good" },
  { id: "l2", book_id: "book-0", price: 12, condition: "good" },
];

// Small strict CSV reader, so the test does not trust the code it checks.
function parseCsv(text) {
  const rows = [[]]; let cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { rows.at(-1).push(cell); cell = ""; }
    else if (c === "\r" && text[i + 1] === "\n") { rows.at(-1).push(cell); cell = ""; rows.push([]); i++; }
    else cell += c;
  }
  rows.pop();
  return rows;
}

let failures = 0;
function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}

(async () => {
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, acceptDownloads: true })).newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));

  let shelf = SPECIAL, failListings = false;
  const exportQueries = [];
  await page.route("**/auth/v1/**", (route) =>
    json(route, route.request().url().includes("/token")
      ? { access_token: "fake", token_type: "bearer", expires_in: 3600, refresh_token: "r", user } : user));
  await page.route("**/rest/v1/**", (route) => json(route, []));
  await page.route("**/rest/v1/shelf_entries*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (!params.has("limit")) return json(route, shelf.slice(0, 1000)); // on-screen shelf
    if ((params.get("select") || "").includes("publisher")) exportQueries.push(params);
    const from = Number(params.get("offset") || 0);
    return json(route, shelf.slice(from, from + Math.min(1000, Number(params.get("limit")))));
  });
  await page.route("**/rest/v1/listings*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get("user_id") !== "eq.test-user-id") return json(route, []);
    if (params.has("limit") && failListings) return json(route, { message: "boom" }, 400);
    return json(route, LISTINGS);
  });
  await page.route("**/openlibrary.org/**", (route) => json(route, { docs: [] }));
  await page.route("**/books/v1/volumes*", (route) => json(route, { items: [] }));
  await page.addInitScript((u) => {
    if (location.protocol === "about:") return;
    localStorage.setItem("sb-kkmxdemnbuyuxnrezxmn-auth-token", JSON.stringify({
      access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r", user: u,
    }));
  }, user);

  const openShelf = async () => {
    await page.goto("about:blank");
    await page.goto(APP + "#/dashboard/shelf-have", { waitUntil: "networkidle" });
    await page.waitForTimeout(300);
  };
  const download = async () => {
    const [d] = await Promise.all([page.waitForEvent("download", { timeout: 8000 }), page.click("#downloadShelfBtn")]);
    return { name: d.suggestedFilename(), text: fs.readFileSync(await d.path(), "utf8") };
  };

  await openShelf();
  const box = await page.locator("#downloadShelfBtn").boundingBox();
  check("button shows on a shelf with books, 44px tall", !!box && box.height >= 44, JSON.stringify(box));
  check("button fits a 360px phone", !!box && box.x >= 0 && box.x + box.width <= 360 &&
    (await page.evaluate(() => document.documentElement.scrollWidth)) <= 361);

  const file = await download();
  check("file name", /^booksharez-my-books-\d{4}-\d\d-\d\d\.csv$/.test(file.name), file.name);
  check("starts with the UTF-8 mark for Excel", file.text.charCodeAt(0) === 0xfeff);
  const rows = parseCsv(file.text.slice(1));
  const get = (r, col) => rows[r][rows[0].indexOf(col)];
  check("one header and one row per book", rows.length === 5 && rows.every((r) => r.length === rows[0].length), "rows=" + rows.length);
  check("commas, quotes and line breaks survive", get(1, "Title") === 'Dune, "Deluxe"\nEdition', get(1, "Title"));
  check("accents survive", get(2, "Title") === "L'élégance du hérisson");
  check("book details", ["Publisher", "Year Published", "Pages", "Genres", "Series", "Series Number", "Date Added", "Hardcover Link"].map((c) => get(1, c)).join("|") ===
    "Ace|2005|604|Sci-Fi; Classics|Dune|1|2026-12-20|https://hardcover.app/books/dune");
  check("sale prices and conditions line up", get(1, "For Sale Price") === "7.50; 12.00" && get(1, "For Sale Condition") === "Very Good; Good", get(1, "For Sale Price") + " / " + get(1, "For Sale Condition"));
  check("For Sale is Yes or No", [1, 2, 3, 4].map((r) => get(r, "For Sale")).join("|") === "Yes|No|No|No");
  check("missing ISBN and price are blank", get(2, "ISBN") === "" && get(2, "For Sale Price") === "");
  check("formulas are turned into text", get(3, "Title").startsWith("'=") && get(3, "Author") === "'@evil" && get(4, "Title").startsWith("'-"));
  check("only this user's Have shelf is exported", exportQueries.every((q) => q.get("user_id") === "eq.test-user-id" && q.get("shelf_type") === "eq.have") && exportQueries.length === 1);

  failListings = true;
  let unexpected = false;
  page.once("download", () => { unexpected = true; });
  await page.click("#downloadShelfBtn");
  await page.getByText("Couldn't download your books").waitFor({ timeout: 5000 }).catch(() => {});
  check("a failed read gives a message, not a partial file", !unexpected && await page.getByText("Couldn't download your books").isVisible());
  check("button works again afterwards", await page.locator("#downloadShelfBtn").isEnabled());
  failListings = false;

  shelf = Array.from({ length: 1003 }, (_, i) => book(i));
  await openShelf();
  const titles = parseCsv((await download()).text.slice(1)).slice(1).map((r) => r[0]);
  check("shelves over 1000 books are complete", titles.length === 1003 && new Set(titles).size === 1003, "books=" + titles.length);

  shelf = [];
  await openShelf();
  check("button hidden on an empty shelf", !(await page.locator("#downloadShelfBtn").isVisible()));
  check("no page errors", errors.length === 0, errors.join(" | "));

  await browser.close();
  console.log(failures ? `\n${failures} FAILED` : "\nAll shelf export checks passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
