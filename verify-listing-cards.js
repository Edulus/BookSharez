// Browser checks for sale cards and book pages: seller names, covers for books
// without one, and asking members to choose a name. Serve on port 7654 first.
const { chromium } = require("playwright");
const APP = "http://localhost:7654/index.html";

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === "" ? "" : `  (${detail})`}`);
  if (!ok) failed++;
}

const book = (id, title, author, cover_url = null) => ({ id, title, author, cover_url, isbn: "978054006443" + id.slice(-1) });
const LISTINGS = [
  { id: "l-photo", user_id: "paul", price: 8, condition: "fair", created_at: "2026-12-22", book_id: "b1", description: "", books: book("b1", "Lancashire Street Atlas. Pocket Ed", "Ordnance Survey") },
  { id: "l-bare", user_id: "noname", price: 5, condition: "good", created_at: "2026-12-21", book_id: "b2", description: "", books: book("b2", `Fish & "Chips" <b>'n Peas</b>`, "A. Cook") },
  { id: "l-cover", user_id: "paul", price: 9, condition: "good", created_at: "2026-12-20", book_id: "b3", description: "", books: book("b3", "Dune", "Frank Herbert", "https://covers.test/dune.png") },
];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function open(browser, { username, loggedIn = true, saveStatus = 201, width = 1280 } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  const errors = [], saved = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-expose-headers": "content-range" }, body: JSON.stringify(body) });
  const eq = (url, key) => (new URL(url).searchParams.get(key) || "").replace(/^eq\./, "");
  const single = (route) => (route.request().headers().accept || "").includes("vnd.pgrst.object");

  await page.route("**/rest/v1/**", (route) => json(route, []));
  await page.route("**/functions/v1/**", (route) => json(route, { enriched: false }));
  await page.route("**/openlibrary.org/**", (route) => json(route, { docs: [] }));
  await page.route("https://covers.test/**", (route) => route.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("**/auth/v1/user*", (route) => json(route, { id: "me", email: "me@e.com", aud: "authenticated" }));
  await page.route("**/rest/v1/listings*", (route) => {
    const url = route.request().url();
    const id = eq(url, "id"), bookId = eq(url, "book_id");
    const rows = LISTINGS.filter((l) => (!id || l.id === id) && (!bookId || l.book_id === bookId));
    return json(route, single(route) ? rows[0] : rows);
  });
  await page.route("**/rest/v1/books*", (route) => {
    const row = LISTINGS.map((l) => l.books).find((b) => b.id === eq(route.request().url(), "id"));
    return json(route, single(route) ? row : row ? [row] : []);
  });
  await page.route("**/rest/v1/profiles*", (route) => {
    if (route.request().method() === "POST") {
      saved.push(route.request().postDataJSON());
      return json(route, saveStatus === 409 ? { code: "23505", message: "duplicate" } : [], saveStatus);
    }
    const url = new URL(route.request().url());
    const all = [{ id: "paul", username: "PaulG" }, { id: "noname", username: null }, { id: "me", username: username ?? null }];
    const rows = all.filter((p) => (url.searchParams.get("id") || "").includes(p.id));
    return json(route, single(route) ? rows[0] : rows);
  });
  await page.route("**/rest/v1/listing_photos*", (route) =>
    json(route, route.request().url().includes("l-photo") ? [
      { listing_id: "l-photo", photo_url: "l-photo/1.jpg", display_order: 0 }, { listing_id: "l-photo", photo_url: "l-photo/2.jpg", display_order: 1 }] : []));
  await page.route("**/storage/v1/object/sign/listing-photos", (route) =>
    json(route, route.request().postDataJSON().paths.map((path) => ({ path, error: null, signedURL: `/object/sign/listing-photos/${path}?token=t` }))));
  await page.route("**/storage/v1/object/sign/listing-photos/**", (route) => route.fulfill({ contentType: "image/png", body: PNG }));
  if (loggedIn) await page.addInitScript(() => localStorage.setItem("sb-kkmxdemnbuyuxnrezxmn-auth-token", JSON.stringify({
    access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r",
    user: { id: "me", email: "me@e.com", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} } })));
  await page.goto(APP);
  await page.waitForSelector("#booksGrid .book-card");
  return { page, context, errors, saved };
}

const drawnText = (src) => (src.startsWith("data:image/svg+xml,") ? decodeURIComponent(src.slice(19)) : "");

(async () => {
  const browser = await chromium.launch();

  // Cards and book pages
  let t = await open(browser, { username: "edward" });
  const card = (id) => t.page.locator(`#booksGrid .book-card[data-listing-id="${id}"]`);
  await t.page.waitForFunction(() => document.querySelector('[data-listing-id="l-photo"] .book-seller-name')?.textContent === "PaulG");
  await t.page.waitForFunction(() => document.querySelector('[data-listing-id="l-photo"] img')?.src.includes("/l-photo/1.jpg"));
  check("a card shows the seller's name", true);
  check("a card without a cover shows the seller's first photo", true);
  check("a seller without a name is still described", (await card("l-bare").locator(".book-seller").innerText()).trim() === "Sold by a BookSharez seller");
  const drawn = drawnText(await card("l-bare").locator("img").getAttribute("src"));
  check("with no photo, a cover is drawn with title and author", drawn.includes("Fish &amp;") && drawn.includes("A. Cook") && !drawn.includes("<b>"), drawn);
  check("the drawn cover is a valid picture", await card("l-bare").locator("img").evaluate((img) => img.decode().then(() => img.naturalWidth > 0, () => false)));
  check("a real cover is left alone", (await card("l-cover").locator("img").getAttribute("src")) === "https://covers.test/dune.png");
  if (process.env.SHOT) await t.page.locator("#booksGrid").screenshot({ path: process.env.SHOT + "-cards.png" });

  await card("l-photo").locator(".book-title").click();
  await t.page.waitForFunction(() => document.getElementById("detailCover").src.includes("/l-photo/1.jpg"));
  await t.page.waitForFunction(() => document.querySelector("#detailOffersGrid .book-seller-name")?.textContent === "PaulG");
  check("the book page uses the photo as its cover", true);
  check("the book page names the seller", true);
  await t.page.click("#detailCover");
  check("that photo can be enlarged", await t.page.locator("#coverLightbox").isVisible());
  await t.page.keyboard.press("Escape");

  await t.page.goto(APP + "#/listing/l-photo");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailCover").src.includes("/l-photo/1.jpg"));
  check("the sale page uses the photo too", (await t.page.locator("#detailGallery img").count()) === 2);
  await t.page.goto(APP + "#/book/b2");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailTitle").textContent.startsWith("Fish"));
  check("a book page without any picture draws a cover", drawnText(await t.page.getAttribute("#detailCover", "src")).includes("A. Cook"));
  check("no name is asked of a member who has one", await t.page.locator("#nameBanner").isHidden());
  check("no page errors", t.errors.length === 0, t.errors.join("; "));
  await t.context.close();

  // Choosing a name
  t = await open(browser, { loggedIn: false });
  await t.page.waitForTimeout(400);
  check("visitors are not asked for a name", await t.page.locator("#nameBanner").isHidden());
  await t.context.close();

  t = await open(browser, { width: 360 });
  await t.page.waitForSelector("#nameBanner", { state: "visible" });
  check("a member without a name is asked", true);
  check("the question fits a small phone", await t.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.SHOT) await t.page.screenshot({ path: process.env.SHOT + "-banner.png" });
  await t.page.fill("#nameBannerInput", "a b");
  await t.page.click("#nameBanner button[type=submit]");
  check("a bad name is explained and not saved", /3–30/.test(await t.page.innerText("#nameBannerStatus")) && t.saved.length === 0);
  await t.page.fill("#nameBannerInput", "PaulG2");
  await t.page.click("#nameBanner button[type=submit]");
  await t.page.waitForSelector("#nameBanner", { state: "hidden" });
  check("a good name is saved, and only the name", JSON.stringify(t.saved) === '[{"id":"me","username":"PaulG2"}]', JSON.stringify(t.saved));
  await t.context.close();

  t = await open(browser, { saveStatus: 409 });
  await t.page.waitForSelector("#nameBanner", { state: "visible" });
  await t.page.fill("#nameBannerInput", "PaulG");
  await t.page.click("#nameBanner button[type=submit]");
  await t.page.waitForFunction(() => /taken/.test(document.getElementById("nameBannerStatus").textContent));
  check("a taken name is explained", await t.page.locator("#nameBanner").isVisible());
  await t.page.click("#nameBannerLater");
  await t.page.reload();
  await t.page.waitForSelector("#booksGrid .book-card");
  await t.page.waitForTimeout(400);
  check("Not now keeps the question away", await t.page.locator("#nameBanner").isHidden());
  await browser.close();

  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll listing card checks passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("FAIL ", e.message); process.exit(1); });
