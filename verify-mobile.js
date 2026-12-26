// Playwright verification of core-loop mobile ergonomics (plan §3.0 / July 7
// audit). Guards against three regressions at phone widths:
//   1. layout-viewport expansion (any element forcing >device-width makes
//      mobile Chrome render the whole site zoomed out),
//   2. sub-44px tap targets in the loop screens,
//   3. primary actions not visible without scrolling (bottom-sheet + sticky
//      submit must keep them in thumb reach).
// Serve the app dir on port 7654 first (node dev-server.js).
const { chromium } = require("playwright");

const APP = "http://localhost:7654/index.html";

const json = (route, body, headers = {}) =>
  route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-expose-headers": "content-range", ...headers }, body: JSON.stringify(body) });

async function installRoutes(page) {
  await page.route("**/auth/v1/**", (route) => {
    const user = { id: "test-user-id", email: "t@e.com", aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} };
    if (route.request().url().includes("/auth/v1/user")) return json(route, user);
    if (route.request().url().includes("/auth/v1/token")) return json(route, { access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r", user });
    return route.continue();
  });
  await page.route("**/rest/v1/**", (route) => {
    if (route.request().method() === "HEAD") return json(route, [], { "content-range": "0-0/0" });
    return json(route, []);
  });
  // Shelf tiles, incl. a long unbroken title that must not widen its column.
  await page.route("**/rest/v1/shelf_entries*", (route) =>
    route.request().method() === "HEAD"
      ? json(route, [], { "content-range": "0-0/0" })
      : json(route, ["L'eleganza del riccio", "The Chicago Manual of Style", "ISBN: 9780008275990", "Donaudampfschifffahrtsgesellschaft"].map((title, i) => ({
          id: "entry-" + i, added_at: new Date().toISOString(),
          books: { id: "book-" + i, isbn: null, title, author: "Muriel Barbery", cover_url: "" },
        }))));
  // Only the shelf's own-listings query; browse queries keep the empty default.
  await page.route(/\/rest\/v1\/listings\?select=book_id(%2C|,)price&/, (route) =>
    json(route, [
      { book_id: "book-0", price: 7.5 },
      { book_id: "book-3", price: 12 },
      { book_id: "book-3", price: 9.25 },
    ]));
  await page.route("**/books/v1/volumes*", (route) => json(route, { items: [] }));
  await page.route("**/openlibrary.org/**", (route) => json(route, { docs: [] }));
  await page.route("**/functions/v1/**", (route) => route.fulfill({ status: 404, body: "{}" }));
}

function fakeSession() {
  try { localStorage; } catch { return; }
  localStorage.setItem("sb-kkmxdemnbuyuxnrezxmn-auth-token", JSON.stringify({
    access_token: "fake", token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r",
    user: { id: "test-user-id", email: "t@e.com", aud: "authenticated", role: "authenticated", created_at: new Date().toISOString(), app_metadata: {}, user_metadata: {} },
  }));
}

// Runs inside the page: ergonomics measurements for one open modal.
function measure(modalId) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const modal = document.getElementById(modalId);
  const out = { smallTapTargets: [], tinyInputs: [], primaryHidden: [] };
  modal.querySelectorAll("button, .scanner-photo-label, .btn-live-camera, .btn").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const label = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 30);
    if (r.height < 44) out.smallTapTargets.push(label + "=" + Math.round(r.height) + "px");
    if (el.matches(".btn-primary, .scanner-photo-primary, [type=submit]") && (r.bottom > vh || r.top < 0))
      out.primaryHidden.push(label);
  });
  modal.querySelectorAll("input, select, textarea").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    if (parseFloat(getComputedStyle(el).fontSize) < 16) out.tinyInputs.push(el.id || el.type);
  });
  return out;
}

let failures = 0;
function check(name, cond, extra = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (extra ? "  [" + extra + "]" : ""));
  if (!cond) failures++;
}

(async () => {
  const browser = await chromium.launch();
  for (const vp of [{ w: 360, h: 640 }, { w: 390, h: 844 }, { w: 412, h: 924 }, { w: 414, h: 896 }]) {
    const page = await (await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await installRoutes(page);
    await page.addInitScript(fakeSession);
    await page.goto(APP, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);

    const tag = `${vp.w}x${vp.h}`;

    // 1. THE regression guard: logged-in layout viewport === device width and no horizontal clipping.
    const vpMetrics = await page.evaluate(() => ({
      iw: window.innerWidth,
      sw: document.documentElement.scrollWidth,
    }));
    check(`${tag} layout viewport is device width (no zoom-out)`, Math.abs(vpMetrics.iw - vp.w) <= 1, "innerWidth=" + vpMetrics.iw);
    check(`${tag} homepage has no horizontal overflow/clipping`, vpMetrics.sw <= vp.w + 1, "scrollWidth=" + vpMetrics.sw);

    // Secondary buttons: white text belongs only on the purple header.
    const secondary = await page.evaluate(() => {
      const isWhite = (c) => /^rgba?\(255, 255, 255/.test(c);
      const faint = (b) => { const c = getComputedStyle(b); return isWhite(c.color) && (isWhite(c.backgroundColor) || c.backgroundColor === "rgba(0, 0, 0, 0)"); };
      const all = [...document.querySelectorAll(".btn-secondary")];
      return {
        faint: all.filter((b) => !b.closest("header") && faint(b)).map((b) => b.textContent.trim()),
        headerWhite: all.filter((b) => b.closest("header")).every((b) => isWhite(getComputedStyle(b).color)),
      };
    });
    check(`${tag} secondary buttons visible outside the header`, secondary.faint.length === 0, secondary.faint.join(", "));
    check(`${tag} header buttons still white`, secondary.headerWhite);

    // 2–4. the three loop screens
    const screens = [
      ["scanner", "barcodeScannerModal", () => window.openBookScanner()],
      ["add-to-shelf", "addToShelfModal", () => window.showAddToShelfModal("have")],
      ["sell", "sellModal", () => { document.getElementById("sellModal").style.display = "block"; }],
    ];
    for (const [name, id, open] of screens) {
      await page.evaluate(open);
      await page.waitForTimeout(250);
      // The sheet slides up for 0.25s: measure it only once it has stopped.
      await page.evaluate((i) => Promise.all(document.getElementById(i).getAnimations({ subtree: true })
        .filter((a) => a.effect.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))), id);
      const m = await page.evaluate(measure, id);
      check(`${tag} ${name}: no tap targets under 44px`, m.smallTapTargets.length === 0, m.smallTapTargets.join(", "));
      check(`${tag} ${name}: no inputs under 16px font (iOS zoom)`, m.tinyInputs.length === 0, m.tinyInputs.join(", "));
      check(`${tag} ${name}: primary action in thumb reach`, m.primaryHidden.length === 0, m.primaryHidden.join(", "));
      await page.evaluate((i) => { document.getElementById(i).style.display = "none"; }, id);
    }

    // Sell form price checks open the right search page for the book typed in.
    const priceLinks = await page.evaluate(() => {
      const opened = [], realOpen = window.open;
      window.open = (url) => { opened.push(url); return null; };
      const set = (isbn, title, author) => {
        document.getElementById("bookISBN").value = isbn;
        document.getElementById("bookTitle").value = title;
        document.getElementById("bookAuthor").value = author;
      };
      const buttons = [...document.querySelectorAll(".price-check button")];
      set("978-0-441-17271-9", "Dune", "Frank Herbert");
      buttons.forEach((b) => b.click());
      set("", "Tom & Jerry", "A. B");
      buttons.forEach((b) => b.click());
      set("", "", "");
      buttons[0].click(); // nothing to search for: must not open a page
      window.open = realOpen;
      return opened;
    });
    check(`${tag} sell: price buttons open the right searches`, priceLinks.join(" ") === [
      "https://www.ebay.com/sch/i.html?_nkw=9780441172719&LH_Sold=1&LH_Complete=1",
      "https://www.abebooks.com/servlet/SearchResults?isbn=9780441172719",
      "https://www.amazon.com/s?k=9780441172719",
      "https://www.ebay.com/sch/i.html?_nkw=Tom%20%26%20Jerry%20A.%20B&LH_Sold=1&LH_Complete=1",
      "https://www.abebooks.com/servlet/SearchResults?kn=Tom%20%26%20Jerry%20A.%20B",
      "https://www.amazon.com/s?k=Tom%20%26%20Jerry%20A.%20B",
    ].join(" "), priceLinks.join(" "));

    // ── Add Book: cover preview to confirm the edition, submit as wide as the fields ──
    let lookupCover = "https://covers.example/a.jpg", libraryCover = 404;
    await page.route("**/functions/v1/isbn-lookup*", (route) => json(route, { found: true, book: { title: "The Hobbit", author: "J. R. R. Tolkien", coverUrl: lookupCover } }));
    const picture = { status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="90"><rect width="60" height="90" fill="teal"/></svg>' };
    await page.route("https://covers.example/**", (route) => route.fulfill(picture));
    await page.route("https://covers.openlibrary.org/**", (route) => route.fulfill(libraryCover === 200 ? picture : { status: 404, body: "" }));
    const lookUp = async () => {
      await page.fill("#shelfISBN", "9780008843076");
      await page.click('button[onclick="lookupShelfISBN()"]');
      await page.waitForFunction(() => !/Looking/.test(document.getElementById("shelfCoverNote").textContent) && document.getElementById("shelfCoverPreview").offsetParent, null, { timeout: 4000 }).catch(() => {});
      return page.evaluate(() => {
        const img = document.getElementById("shelfCoverImg");
        return { src: img.offsetParent ? img.src : "", note: document.getElementById("shelfCoverNote").textContent };
      });
    };
    await page.evaluate(() => { document.querySelectorAll(".modal").forEach((m) => { m.style.display = "none"; }); window.showAddToShelfModal("have"); });
    let preview = await lookUp();
    check(`${tag} add book: shows the cover to confirm the edition`, preview.src === lookupCover && /Is this your edition/.test(preview.note), JSON.stringify(preview));
    const bar = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect(), b = box(document.querySelector("#addToShelfForm [type=submit]")), field = box(document.getElementById("shelfTitle"));
      return { button: [b.left, b.right], field: [field.left, field.right] };
    });
    check(`${tag} add book: submit is as wide as the fields, not the screen`, Math.abs(bar.button[0] - bar.field[0]) <= 1 && Math.abs(bar.button[1] - bar.field[1]) <= 1, JSON.stringify(bar));
    await page.click("#shelfCoverImg");
    const big = page.locator("#coverLightboxImage");
    const opened = await page.evaluate(() => {
      const box = document.getElementById("coverLightbox").getBoundingClientRect();
      return document.getElementById("coverLightbox").contains(document.elementFromPoint(box.width / 2, box.height / 2));
    });
    check(`${tag} add book: tapping the cover opens it full size, on top`, opened && (await big.getAttribute("src")) === lookupCover);
    await big.click();
    const zoomed = await page.locator("#coverLightboxZoom").textContent();
    await big.click({ force: true });
    check(`${tag} full-size cover: a tap zooms in, another zooms out`, zoomed === "250%" && (await page.locator("#coverLightboxZoom").textContent()) === "100%", zoomed);
    await page.click("#coverLightboxClose");
    check(`${tag} full-size cover: closing returns to the form`, !(await big.isVisible()) && (await page.locator("#shelfTitle").isVisible()));
    await page.fill("#shelfISBN", "97800088430");
    check(`${tag} add book: changing the ISBN removes the old cover`, !(await page.locator("#shelfCoverPreview").isVisible()));
    lookupCover = null;
    preview = await lookUp();
    check(`${tag} add book: says when no cover exists`, !preview.src && /No cover picture found/.test(preview.note), JSON.stringify(preview));
    libraryCover = 200;
    preview = await lookUp();
    check(`${tag} add book: no cover link falls back to Open Library`, preview.src.includes("/b/isbn/9780008843076"), JSON.stringify(preview));
    await page.evaluate(() => window.closeModal("addToShelfModal"));

    // 5. bookshelf: two books per row, nothing spilling out of its card
    for (const [tab, id] of [["shelf-have", "shelfHaveList"], ["shelf-want", "shelfWantList"]]) {
      await page.evaluate((t) => { location.hash = "#/dashboard/" + t; }, tab);
      await page.waitForSelector(`#${id} .shelf-card`, { timeout: 5000 }).catch(() => {});
      const s = await page.evaluate((i) => {
        const cards = [...document.querySelectorAll(`#${i} .shelf-card`)];
        const tops = cards.map((c) => Math.round(c.getBoundingClientRect().top));
        return {
          perRow: tops.filter((t) => t === tops[0]).length,
          spills: cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length,
          pageWidth: document.documentElement.scrollWidth,
        };
      }, id);
      check(`${tag} ${tab}: two books per row, no overflow`,
        s.perRow === 2 && s.spills === 0 && s.pageWidth <= vp.w + 1, JSON.stringify(s));
      const removeColor = await page.evaluate((i) => {
        const btn = document.querySelector(`#${i} .shelf-card-actions .btn-secondary`);
        return btn ? getComputedStyle(btn).color : "missing";
      }, id);
      check(`${tag} ${tab}: Remove button is visible (not white on white)`,
        removeColor !== "missing" && removeColor !== "rgb(255, 255, 255)", removeColor);
    }

    const sale = await page.evaluate(() => ["shelfHaveList", "shelfWantList"].map((id) =>
      [...document.querySelectorAll(`#${id} .shelf-card`)].map((c) => ({
        price: (c.querySelector(".shelf-sale-price") || {}).textContent || "",
        canList: !!c.querySelector(".shelf-card-actions .btn-primary"),
      }))));
    check(`${tag} have shelf: listed books show their sale price`,
      sale[0].map((s) => s.price).join("|") === "On sale for $7.50|||On sale from $9.25", JSON.stringify(sale[0]));
    check(`${tag} have shelf: List for Sale only on unlisted books`,
      sale[0].every((s) => s.canList === !s.price), JSON.stringify(sale[0]));
    check(`${tag} want shelf: no sale price`, sale[1].length > 0 && sale[1].every((s) => !s.price));

    // 6. pages keep a side margin instead of touching the screen edge
    for (const [hash, id] of [["#/profile/test-user-id", "profilePage"], ["#/members", "membersPage"]]) {
      await page.evaluate((h) => { location.hash = h; }, hash);
      await page.waitForFunction((i) => document.getElementById(i).style.display === "block", id, { timeout: 5000 }).catch(() => {});
      const g = await page.evaluate((i) => {
        const boxes = [...document.querySelector(`#${i} > .container`).children]
          .map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
        return {
          left: Math.min(...boxes.map((r) => r.left)),
          right: window.innerWidth - Math.max(...boxes.map((r) => r.right)),
          pageWidth: document.documentElement.scrollWidth,
        };
      }, id);
      check(`${tag} ${id}: side margins`, g.left >= 16 && g.right >= 16 && g.pageWidth <= vp.w + 1, JSON.stringify(g));
    }

    check(`${tag} no page errors`, errors.length === 0, errors.join(" | "));
    await page.close();
  }
  await browser.close();
  console.log(failures === 0 ? "\nALL MOBILE ERGONOMICS CHECKS PASSED" : `\n${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})();
