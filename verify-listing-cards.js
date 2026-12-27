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
  { id: "l-borrowed", user_id: "paul", price: 7, condition: "good", created_at: "2026-12-19", book_id: "b4", description: "", books: book("b4", "Emma", "Jane Austen", "https://covers.test/emma.png#other-edition") },
  { id: "l-photo2", user_id: "paul", price: 7, condition: "good", created_at: "2026-12-18", book_id: "b5", description: "", books: book("b5", "Persuasion", "Jane Austen", "https://covers.test/p.png#other-edition") },
];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function open(browser, { username, loggedIn = true, saveStatus = 201, width = 1280, foundCover, edition } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 } });
  const page = await context.newPage();
  const errors = [], saved = [], listed = [], shelved = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", headers: { "access-control-expose-headers": "content-range" }, body: JSON.stringify(body) });
  const eq = (url, key) => (new URL(url).searchParams.get(key) || "").replace(/^eq\./, "");
  const single = (route) => (route.request().headers().accept || "").includes("vnd.pgrst.object");

  await page.route("**/rest/v1/**", (route) => json(route, []));
  await page.route("**/rest/v1/shelf_entries*", (route) => {
    if (route.request().method() === "POST") {
      shelved.push(route.request().postDataJSON());
      return json(route, { id: "entry-" + shelved.length }, 201);
    }
    if (route.request().method() === "DELETE") return json(route, []);
    if (eq(route.request().url(), "book_id")) return json(route, []); // not on a shelf yet
    return json(route, eq(route.request().url(), "user_id") === "me" && !single(route) ? [{ id: "entry-1", added_at: "2026-12-22", books: book("b1", "Persuasion", "Jane Austen") }] : []);
  });
  await page.route("**/functions/v1/**", (route) => json(route, { enriched: false }));
  await page.route("**/functions/v1/isbn-lookup", (route) => json(route, foundCover ? { found: true, book: { title: "Fish", author: "A. Cook", coverUrl: foundCover } } : { found: false }));
  await page.route("**/openlibrary.org/**", (route) => json(route, { docs: [] }));
  if (edition) {
    await page.route("https://openlibrary.org/search.json*", (route) => json(route, { docs: [{ key: "/works/OL1W", title: "Fish", number_of_pages_median: 289, first_publish_year: 1950, publisher: ["Someone Else"] }] }));
    await page.route("https://openlibrary.org/api/books*", (route) => json(route, { "ISBN:9780540064432": edition }));
  }
  await page.route("https://covers.test/**", (route) => route.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("**/auth/v1/user*", (route) => json(route, { id: "me", email: "me@e.com", aud: "authenticated" }));
  await page.route("**/rest/v1/listings*", (route) => {
    const url = route.request().url();
    if (route.request().method() === "POST") {
      listed.push(route.request().postDataJSON());
      return json(route, { id: "l-new" }, 201);
    }
    if (eq(url, "user_id") === "me") return json(route, []);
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
      if (saveStatus === 201) username = route.request().postDataJSON().username;
      return json(route, saveStatus === 409 ? { code: "23505", message: "duplicate" } : [], saveStatus);
    }
    const url = new URL(route.request().url());
    const all = [{ id: "paul", username: "PaulG" }, { id: "noname", username: null }, { id: "me", username: username ?? null }];
    const rows = all.filter((p) => (url.searchParams.get("id") || "").includes(p.id));
    return json(route, single(route) ? rows[0] : rows);
  });
  await page.route("**/rest/v1/listing_photos*", (route) =>
    json(route, route.request().url().includes("l-photo2") ? [{ listing_id: "l-photo2", photo_url: "l-photo2/1.jpg", display_order: 0 }, { listing_id: "l-photo", photo_url: "l-photo/1.jpg", display_order: 0 }] : route.request().url().includes("l-photo") ? [
      { listing_id: "l-photo", photo_url: "l-photo/1.jpg", display_order: 0 }, { listing_id: "l-photo", photo_url: "l-photo/2.jpg", display_order: 1 }] : []));
  await page.route("**/storage/v1/object/sign/listing-photos", (route) =>
    json(route, route.request().postDataJSON().paths.map((path) => ({ path, error: null, signedURL: `/object/sign/listing-photos/${path}?token=t` }))));
  await page.route("**/storage/v1/object/sign/listing-photos/**", (route) => route.fulfill({ contentType: "image/png", body: PNG }));
  if (loggedIn) await page.addInitScript(() => localStorage.setItem("sb-kkmxdemnbuyuxnrezxmn-auth-token", JSON.stringify({
    access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r",
    user: { id: "me", email: "me@e.com", aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} } })));
  await page.goto(APP);
  await page.waitForSelector("#booksGrid .book-card");
  if (loggedIn) await page.waitForSelector("#myBookshelfBtn", { state: "visible" }); // pages can only be opened once login is done
  return { page, context, errors, saved, listed, shelved };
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
  const shelf = card("l-photo").locator(".bookshelf-link");
  check("a card says whose bookshelf the book is on", (await shelf.innerText()) === "On PaulG's bookshelf");
  await shelf.click();
  await t.page.waitForFunction(() => document.getElementById("profileDisplayName").textContent === "PaulG's Bookshelf");
  check("tapping it opens that bookshelf, not the book", await t.page.locator("#profilePage").isVisible() && !(await t.page.locator("#bookDetail").isVisible()));
  await t.page.goBack();
  await t.page.waitForSelector("#booksGrid .book-card");
  await t.page.evaluate(() => document.querySelector('#booksGrid [data-listing-id="l-photo"] .bookshelf-link').focus());
  await t.page.keyboard.press("Enter");
  await t.page.waitForFunction(() => location.hash === "#/profile/paul");
  check("the keyboard opens it too", true);
  await t.page.waitForSelector("#profileShelfSell .book-card");
  check("cards on a bookshelf don't repeat whose it is", (await t.page.locator("#profileShelfSell .book-card").count()) > 0 && (await t.page.locator("#profileShelfSell .bookshelf-link").count()) === 0);
  await t.page.goBack();
  await t.page.waitForSelector("#booksGrid .book-card");
  check("a seller without a name is still described", (await card("l-bare").locator(".book-seller").innerText()).trim() === "On a BookSharez reader's bookshelf");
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
  await t.page.waitForFunction(() => document.getElementById("detailSeller").textContent === "On PaulG's bookshelf");
  check("the sale page links to the bookshelf", (await t.page.getAttribute("#detailSeller a", "href")) === "#/profile/paul");
  check("the sale page uses the photo too", (await t.page.locator("#detailGallery img").count()) === 2);
  await t.page.goto(APP + "#/book/b2");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailTitle").textContent.startsWith("Fish"));
  check("a book page without any picture draws a cover", drawnText(await t.page.getAttribute("#detailCover", "src")).includes("A. Cook"));
  check("no name is asked of a member who has one", await t.page.locator("#nameBanner").isHidden());
  check("no page errors", t.errors.length === 0, t.errors.join("; "));
  await t.context.close();

  // Covers from other editions
  const LABEL = "Cover from another edition";
  const label = (page, sel) => page.locator(sel).evaluate((el) => getComputedStyle(el, "::after").content);
  t = await open(browser, { username: "edward", foundCover: "https://covers.test/fish.png#other-edition", edition: { number_of_pages: 306, publishers: [{ name: "George Philip" }], publish_date: "June 1997" } });
  const at = (id) => `#booksGrid .book-card[data-listing-id="${id}"] .book-image`;
  check("a borrowed cover says so on its card", (await label(t.page, at("l-borrowed"))).includes(LABEL));
  check("a book's own cover has no such label", (await label(t.page, at("l-cover"))) === "none");
  await t.page.waitForFunction(() => document.querySelector('[data-listing-id="l-photo2"] img').src.includes("/l-photo2/1.jpg"));
  check("the seller's photo beats a borrowed cover, without the label", (await label(t.page, at("l-photo2"))) === "none");
  if (process.env.SHOT) await t.page.locator("#booksGrid").screenshot({ path: process.env.SHOT + "-borrowed-cards.png" });
  await t.page.goto(APP + "#/book/b4");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailTitle").textContent === "Emma");
  check("the book page says so too", (await label(t.page, ".detail-cover")).includes(LABEL));
  await t.page.goto(APP + "#/book/b2");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailCover").src.includes("fish.png"));
  check("opening a book without a cover looks for one", (await label(t.page, ".detail-cover")).includes(LABEL));
  check("and fills in its sale cards", (await t.page.getAttribute("#detailOffersGrid img", "src")).includes("fish.png"));
  await t.page.waitForFunction(() => document.getElementById("detailEnrichment").textContent.includes("pages"));
  const facts = await t.page.innerText("#detailEnrichment");
  check("pages, publisher and year are this edition's", facts.includes("306 pages") && facts.includes("George Philip") && facts.includes("1997") && !facts.includes("289"), facts);
  if (process.env.SHOT) await t.page.screenshot({ path: process.env.SHOT + "-borrowed-page.png" });
  await t.page.goto(APP + "#/listing/l-bare");
  await t.page.reload();
  await t.page.waitForFunction(() => document.getElementById("detailCover").src.includes("fish.png"));
  check("a sale page without photos looks for one too", true);
  await t.page.goto(APP + "#/book/b4");
  await t.page.waitForFunction(() => document.getElementById("detailTitle").textContent === "Emma");
  await t.page.goto(APP + "#/book/b3");
  await t.page.waitForFunction(() => document.getElementById("detailTitle").textContent === "Dune");
  check("the label goes away on the next book", (await label(t.page, ".detail-cover")) === "none");
  check("no page errors with borrowed covers", t.errors.length === 0, t.errors.join("; "));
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

  // Have it / Want it on search results
  t = await open(browser, { username: "edward" });
  await t.page.fill("#searchInput", "Dune");
  await t.page.press("#searchInput", "Enter");
  await t.page.waitForFunction(() => /Results for/.test(document.getElementById("featuredTitle").textContent));
  await t.page.waitForSelector("#booksGrid .book-card");
  const result = t.page.locator("#booksGrid .book-card").first();
  const others = t.page.locator("#booksGrid .book-card").nth(1).locator(".on-shelf");
  await t.page.waitForFunction(() => document.querySelector("#booksGrid .bookshelf-link")?.textContent === "On PaulG's bookshelf");
  check("search results say whose bookshelf too", (await result.locator(".bookshelf-link").getAttribute("href")) === "#/profile/paul");
  const onResults = async () => (await t.page.locator("#homepage").isVisible()) && !(await t.page.locator("#bookDetail").isVisible());
  await result.locator("[data-action='want-it']").click();
  await result.locator("[data-action='want-it'].on-shelf").waitFor();
  await t.page.waitForTimeout(300);
  check("Want it stays on the search results", await onResults());
  check("and saves the book", t.shelved.length === 1 && t.shelved[0].shelf_type === "want", JSON.stringify(t.shelved));
  check("and says so on the card", (await result.locator(".book-shelf-status").innerText()) === "✓ On your bookshelf: Books I Want");
  check("only on that book", (await others.count()) === 0);
  await result.locator("[data-action='have-it']").focus();
  await t.page.keyboard.press("Enter");
  await result.locator("[data-action='have-it'].on-shelf").waitFor();
  await t.page.getByRole("button", { name: "Not Now" }).click();
  check("Have it stays on the results too, also from the keyboard", await onResults());
  check("both show on the card", (await result.locator(".book-shelf-status").innerText()) === "✓ On your bookshelf: Books I Have, Books I Want");
  if (process.env.SHOT) await t.page.screenshot({ path: process.env.SHOT + "-shelved.png" });
  await result.locator(".book-title").click();
  await t.page.waitForSelector("#bookDetail", { state: "visible" });
  check("the rest of the card opens the book page", true);
  await t.page.goBack();
  await t.page.waitForSelector("#homepage", { state: "visible" });
  check("the sign is still there after going back", (await result.locator(".on-shelf").count()) === 2);
  const gone = t.page.evaluate(() => window.removeFromShelf("entry-1", "want"));
  await t.page.getByRole("button", { name: "Remove", exact: true }).click();
  await gone;
  check("taking the book off the shelf clears its sign", (await result.locator(".book-shelf-status").innerText()) === "✓ On your bookshelf: Books I Have");
  check("no script errors", t.errors.length === 0, t.errors.join("; "));
  await t.context.close();

  // My Bookshelf is centered on wide screens
  t = await open(browser, { username: "edward", width: 1920 });
  for (const [tab, id] of [["have", "shelfHaveList"], ["want", "shelfWantList"]]) {
    await t.page.evaluate((h) => { location.hash = h; }, `#/dashboard/shelf-${tab}`);
    await t.page.waitForSelector(`#${id} .shelf-card`);
    for (const count of [2, 13]) {
      const off = await t.page.evaluate(([id, tab, count]) => {
        const grid = document.querySelector(`#${id} .shelf-grid`);
        while (grid.children.length < count) grid.append(grid.firstElementChild.cloneNode(true));
        const mid = (l, r) => (l + r) / 2;
        const p = document.getElementById(`shelf-${tab}-tab`).getBoundingClientRect();
        const cards = [...grid.children].map((c) => c.getBoundingClientRect());
        const range = document.createRange();
        range.selectNodeContents(document.querySelector(`#shelf-${tab}-tab h3`));
        const h = range.getBoundingClientRect();
        return { cards: Math.abs(mid(Math.min(...cards.map((c) => c.left)), Math.max(...cards.map((c) => c.right))) - mid(p.left, p.right)),
          heading: Math.abs(mid(h.left, h.right) - mid(p.left, p.right)) };
      }, [id, tab, count]);
      check(`${tab} shelf: ${count} books and the heading are centered`, off.cards < 2 && off.heading < 2, JSON.stringify(off));
    }
    if (process.env.SHOT) await t.page.screenshot({ path: `${process.env.SHOT}-shelf-${tab}.png` });
  }
  await t.context.close();

  // Listing a book needs a name
  const openSellForm = async (options) => {
    t = await open(browser, { width: 390, ...options });
    await t.page.evaluate(() => { location.hash = "#/dashboard/shelf-have"; });
    await t.page.locator("#shelfHaveList").getByText("List for Sale").click();
    await t.page.waitForSelector("#sellModal", { state: "visible" });
    await t.page.waitForTimeout(400);
    await t.page.selectOption("#bookCondition", "good");
    await t.page.fill("#bookPrice", "8");
  };
  const submitSale = () => t.page.click("#sellForm button[type=submit]");
  await openSellForm({});
  check("a seller without a name is asked in the sell form", await t.page.locator("#sellerNameField").isVisible());
  if (process.env.SHOT) await t.page.screenshot({ path: process.env.SHOT + "-sellname.png" });
  await submitSale();
  await t.page.waitForFunction(() => /3–30/.test(document.getElementById("sellerNameStatus").textContent));
  check("no name, no listing", t.listed.length === 0 && await t.page.locator("#sellModal").isVisible());
  await t.page.fill("#sellerNameInput", "PaulG2");
  await submitSale();
  await t.page.waitForSelector("#sellModal", { state: "hidden" });
  check("with a name, both are saved", t.listed.length === 1 && JSON.stringify(t.saved) === '[{"id":"me","username":"PaulG2"}]', JSON.stringify([t.listed, t.saved]));
  check("and the question at the top goes away", await t.page.locator("#nameBanner").isHidden());
  await t.context.close();

  await openSellForm({ saveStatus: 409 });
  await t.page.fill("#sellerNameInput", "PaulG");
  await submitSale();
  await t.page.waitForFunction(() => /taken/.test(document.getElementById("sellerNameStatus").textContent));
  check("a taken name stops the listing", t.listed.length === 0);
  await t.context.close();

  await openSellForm({ username: "edward" });
  check("a seller with a name isn't asked", await t.page.locator("#sellerNameField").isHidden());
  await submitSale();
  await t.page.waitForSelector("#sellModal", { state: "hidden" });
  check("and lists as before", t.listed.length === 1 && t.saved.length === 0);
  await t.page.evaluate(() => { location.hash = "#/dashboard/profile"; });
  await t.page.waitForFunction(() => document.getElementById("profileUsername").value === "edward");
  await t.page.fill("#profileUsername", "");
  await t.page.click("#profileSettingsForm button[type=submit]");
  await t.page.waitForFunction(() => /not remove/.test(document.getElementById("profileSaveStatus").textContent));
  check("a name can't be removed again", t.saved.length === 0);
  // The profile picture fills its round button on phones
  const avatar = await t.page.evaluate(async (src) => {
    const img = document.getElementById("userMenuAvatar");
    img.src = src;
    img.style.display = "block";
    document.getElementById("userMenuIcon").style.display = "none";
    await img.decode();
    const r = img.getBoundingClientRect();
    return [r.width, r.height];
  }, "data:image/png;base64," + PNG.toString("base64"));
  check("the profile picture isn't squeezed on phones", avatar[0] > 35 && avatar[1] > 35, avatar.join(" x "));
  await t.context.close();

  t = await open(browser, { username: "Reader_4821" });
  await t.page.waitForSelector("#nameBanner", { state: "visible" });
  check("a temporary name can be replaced", /Reader_4821's bookshelf/.test(await t.page.innerText("#nameBannerLabel")));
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
