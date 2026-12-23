// Checks for the one-book eBay Sandbox test:
//   1. supabase/functions/ebay-sandbox/index.ts, run in Node against a pretend
//      eBay and database (needs Node 22.18+, which strips TypeScript types).
//   2. ebay-sandbox-test.html in a browser. Serve the app on port 7654 first.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");
const { chromium } = require("playwright");

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
  if (!ok) failed++;
}

const ADMIN = { id: "11111111-1111-1111-1111-111111111111", email: "Admin@Example.com", email_confirmed_at: "2026-01-01" };
const ENV = {
  SUPABASE_URL: "https://db.test", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service",
  EBAY_CLIENT_ID: "Test-App-SBX-1", EBAY_CLIENT_SECRET: "test-only-value", EBAY_RUNAME: "Test_RuName",
  EBAY_ENV: "sandbox", ADMIN_EMAIL: "admin@example.com",
};
const REFRESH = "v^1.1#refresh+token/=";

async function checkFunction() {
  let env, user, row, calls, ebay;
  const reset = () => {
    env = { ...ENV }; user = ADMIN; row = null; calls = [];
    ebay = { optedIn: false, location: false, policies: {}, offer: null, listings: 0, fail: null };
  };
  const reply = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status });
  const exists = (status) => reply(status, { errors: [{ errorId: 25803, message: "already exists" }] });

  function fakeEbay(url, init) {
    const u = new URL(url), p = u.pathname, body = init.body && init.headers["Content-Type"] === "application/json" ? JSON.parse(init.body) : init.body;
    calls.push({ host: u.host, path: p, method: init.method, headers: init.headers, body });
    if (ebay.fail && p.includes(ebay.fail)) return reply(400, { errors: [{ errorId: 25002, message: "Bad value", parameters: [{ name: "field", value: "Author" }] }] });
    if (p === "/identity/v1/oauth2/token") return reply(200, { access_token: "access", expires_in: 7200, refresh_token: REFRESH, refresh_token_expires_in: 47304000 });
    if (p.endsWith("/program/opt_in")) { if (ebay.optedIn) return exists(409); ebay.optedIn = true; return reply(200, {}); }
    if (p.includes("/location/")) { if (ebay.location) return exists(400); ebay.location = true; return reply(204); }
    const kind = p.match(/\/(payment|return|fulfillment)_policy/)?.[1];
    if (kind && init.method === "GET") return reply(200, { [kind === "return" ? "returnPolicies" : `${kind}Policies`]: ebay.policies[kind] || [] });
    if (kind) { const made = { name: body.name, [`${kind}PolicyId`]: `${kind}-1` }; (ebay.policies[kind] ||= []).push(made); return reply(201, made); }
    if (p.includes("/inventory_item/")) return reply(204);
    if (p.endsWith("/offer") && init.method === "GET") return ebay.offer ? reply(200, { offers: [ebay.offer] }) : reply(404, { errors: [{ errorId: 25713 }] });
    if (p.endsWith("/offer")) { ebay.offer = { offerId: "9", status: "UNPUBLISHED", details: body }; return reply(201, { offerId: "9" }); }
    if (p.endsWith("/publish")) { ebay.listings++; ebay.offer.status = "PUBLISHED"; ebay.offer.listing = { listingId: "110" }; return reply(200, { listingId: "110" }); }
    if (p.endsWith("/withdraw")) { ebay.offer.status = "UNPUBLISHED"; return reply(200, { listingId: "110" }); }
    if (/\/offer\/9$/.test(p)) return reply(204);
    return reply(500, {});
  }

  let handler;
  globalThis.Deno = { env: { get: (k) => env[k] }, serve: (h) => { handler = h; } };
  globalThis.__createClient = () => ({
    auth: { getUser: async () => ({ data: { user }, error: null }) },
    from: () => ({
      upsert: async (r) => { row = r; return { error: null }; },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }),
    }),
  });
  const realFetch = globalThis.fetch, realError = console.error;
  const logs = [];
  globalThis.fetch = async (url, init) => fakeEbay(String(url), init);
  console.error = (...a) => logs.push(a.join(" "));

  const src = fs.readFileSync(path.join(__dirname, "supabase/functions/ebay-sandbox/index.ts"), "utf8");
  const tmp = path.join(os.tmpdir(), `ebay-sandbox-${process.pid}.mts`);
  fs.writeFileSync(tmp, src.replace(/import \{ createClient \}.*\n/, "const createClient = (globalThis as any).__createClient;\n"));
  try { await import(pathToFileURL(tmp).href); } finally { fs.rmSync(tmp, { force: true }); }

  const post = async (body, headers = { Authorization: "Bearer jwt" }) => {
    const res = await handler(new Request("https://fn.test", { method: "POST", headers, body: JSON.stringify(body) }));
    const text = await res.text();
    return { status: res.status, text, ...JSON.parse(text) };
  };
  const connect = async () => {
    const url = new URL((await post({ action: "connect" })).url);
    return { url, state: url.searchParams.get("state") };
  };

  // Who may use it, and where it may point
  reset();
  check("no login is refused", (await post({ action: "status" }, {})).status === 401);
  user = { ...ADMIN, email: "someone@example.com" };
  check("another user is refused", (await post({ action: "publish" })).status === 403);
  user = { ...ADMIN, email_confirmed_at: null };
  check("an unconfirmed email is refused", (await post({ action: "publish" })).status === 403);
  user = { ...ADMIN, email: undefined }; env.ADMIN_EMAIL = "";
  check("nobody is admin when ADMIN_EMAIL is not set", (await post({ action: "publish" })).status === 403);
  reset(); env.EBAY_ENV = "production";
  check("refuses to run outside the sandbox", (await post({ action: "publish" })).status === 503);
  reset(); env.EBAY_CLIENT_ID = "Test-App-PRD-1";
  check("refuses a real-eBay App ID", (await post({ action: "publish" })).status === 503);
  reset(); env.EBAY_RUNAME = "";
  check("names a missing secret", /EBAY_RUNAME/.test((await post({ action: "status" })).error));
  check("none of those reached eBay", calls.length === 0);

  // Signing in
  reset();
  check("publishing needs a connection first", /Connect/.test((await post({ action: "publish" })).error) && calls.length === 0);
  const { url, state } = await connect();
  check("sign-in opens the sandbox with our RuName", url.host === "auth.sandbox.ebay.com" && url.searchParams.get("redirect_uri") === "Test_RuName" && url.searchParams.get("response_type") === "code");
  check("a changed state is refused", !(await post({ action: "finish", code: "c", state: state.slice(0, -3) + "AAA" })).ok && !row);
  user = { ...ADMIN, id: "22222222-2222-2222-2222-222222222222" };
  check("a state made for someone else is refused", !(await post({ action: "finish", code: "c", state })).ok && !row);
  user = ADMIN;
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60_000;
  check("an old state is refused", !(await post({ action: "finish", code: "c", state })).ok && !row);
  Date.now = realNow;
  const finished = await post({ action: "finish", code: "v^1.1#code+/=", state });
  const tokenCall = calls.at(-1);
  check("finishing saves the connection", finished.ok && row?.environment === "sandbox", finished.error);
  check("the code reaches eBay unchanged", tokenCall.body.get("code") === "v^1.1#code+/=" && tokenCall.body.get("redirect_uri") === "Test_RuName");
  check("the saved token is encrypted", !JSON.stringify(row).includes("refresh+token"));
  check("status says connected", (await post({ action: "status" })).connected === true);

  // Publishing
  calls = [];
  const first = await post({ action: "publish" });
  check("the practice book is published", first.ok && first.url === "https://www.sandbox.ebay.com/itm/110", first.error);
  check("the decrypted token is what eBay gets back", calls[0].body.get("refresh_token") === REFRESH);
  const item = calls.find((c) => c.path.includes("/inventory_item/"));
  check("the book has what eBay requires", ["Author", "Book Title", "Language"].every((k) => item.body.product.aspects[k]?.length) && item.body.product.imageUrls.length === 1 && item.headers["Content-Language"] === "en-US");
  const offer = ebay.offer.details;
  check("the offer has its policies, location and category", offer.listingPolicies.paymentPolicyId === "payment-1" && offer.listingPolicies.returnPolicyId === "return-1" && offer.listingPolicies.fulfillmentPolicyId === "fulfillment-1" && offer.merchantLocationKey && offer.categoryId === "261186");
  const second = await post({ action: "publish" });
  check("publishing twice makes one listing", second.ok && second.url === first.url && ebay.listings === 1);
  check("policies are reused, not made twice", Object.values(ebay.policies).every((list) => list.length === 1));

  // Taking it down, and failures
  check("it can be taken down", (await post({ action: "withdraw" })).ok && ebay.offer.status === "UNPUBLISHED");
  check("taking it down again is harmless", (await post({ action: "withdraw" })).ok);
  const again = await post({ action: "publish" });
  check("it can be listed again", again.ok && ebay.offer.status === "PUBLISHED");
  await post({ action: "withdraw" });
  ebay.fail = "/publish";
  const bad = await post({ action: "publish" });
  check("an eBay error shows its reason and how far it got", !bad.ok && /25002.*Author/.test(bad.error) && bad.steps.length > 3, bad.error);
  env.EBAY_CLIENT_SECRET = "replaced";
  check("a replaced secret asks to connect again", /connect again/.test((await post({ action: "publish" })).error));
  check("only sandbox addresses were called", calls.every((c) => c.host === "api.sandbox.ebay.com"));
  const said = [finished, first, second, again, bad].map((r) => r.text).join() + logs.join();
  check("no token or secret is returned or logged", !/refresh\+token|"access"|test-only-value/.test(said));

  globalThis.fetch = realFetch;
  console.error = realError;
}

async function checkPage() {
  const PAGE = "http://localhost:7654/ebay-sandbox-test.html";
  const browser = await chromium.launch();
  const open = async (query, { loggedIn = true, answer }) => {
    const context = await browser.newContext({ viewport: { width: 412, height: 924 } });
    const page = await context.newPage();
    const sent = [];
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    await page.route("**/functions/v1/ebay-sandbox", (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 200, headers: cors });
      const body = route.request().postDataJSON();
      sent.push(body);
      const [status, json] = answer(body);
      return route.fulfill({ status, headers: cors, contentType: "application/json", body: JSON.stringify(json) });
    });
    await page.route("https://auth.sandbox.ebay.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "eBay" }));
    if (loggedIn) {
      await context.addInitScript(() => {
        const wrap = (lib) => ({ ...lib, createClient: (...a) => {
          const client = lib.createClient(...a);
          client.auth.getSession = async () => ({ data: { session: { user: { id: "u" } } } });
          return client;
        } });
        let lib;
        Object.defineProperty(window, "supabase", { configurable: true, get: () => lib, set: (v) => { lib = wrap(v); } });
      });
    }
    await page.goto(PAGE + query);
    await page.waitForFunction(() => !document.getElementById("ebayStatus").textContent.includes("…"));
    return { page, sent, context };
  };
  const enabled = (page) => page.$$eval(".ebay-test .btn", (b) => b.map((x) => !x.disabled).join());

  let t = await open("", { loggedIn: false, answer: () => [401, {}] });
  check("page: logged out shows how to start", /Log in/.test(await t.page.textContent("#ebayError")) && (await enabled(t.page)) === "false,false,false" && t.sent.length === 0);
  await t.context.close();

  t = await open("", { answer: () => [403, { error: "This page is only for the BookSharez admin." }] });
  check("page: another user gets no buttons", /only for/.test(await t.page.textContent("#ebayError")) && (await enabled(t.page)) === "false,false,false");
  await t.context.close();

  t = await open("", { answer: (b) => [200, b.action === "connect" ? { ok: true, url: "https://auth.sandbox.ebay.com/oauth2/authorize?x=1" } : { ok: true, connected: false }] });
  check("page: before connecting only step 1 works", (await enabled(t.page)) === "true,false,false");
  await t.page.click("#ebayConnect");
  await t.page.waitForURL("https://auth.sandbox.ebay.com/**");
  check("page: step 1 opens eBay's sandbox", true);
  await t.context.close();

  t = await open("?declined=1", { answer: () => [200, { ok: true, connected: false }] });
  check("page: a cancelled sign-in is explained", /cancelled/.test(await t.page.textContent("#ebayError")));
  await t.context.close();

  t = await open("?state=s.1.2&code=v%5E1.1%23a%2Bb", {
    answer: (b) => [200, b.action === "publish"
      ? { ok: true, steps: ["Book is saved", "<img src=x>"], url: "https://www.sandbox.ebay.com/itm/110" }
      : { ok: true, connected: true, steps: b.action === "finish" ? ["Connected to the eBay test seller"] : undefined }],
  });
  check("page: returning from eBay finishes the sign-in", t.sent[0].action === "finish" && t.sent[0].code === "v^1.1#a+b" && t.sent[0].state === "s.1.2");
  check("page: the code is removed from the address", t.page.url() === PAGE);
  await t.page.click("#ebayPublish");
  await t.page.waitForSelector("#ebayLink:not([hidden])");
  check("page: shows the steps and the listing link", (await t.page.getAttribute("#ebayLink", "href")) === "https://www.sandbox.ebay.com/itm/110" && (await t.page.locator("#ebaySteps li").count()) === 2 && (await t.page.locator("#ebaySteps img").count()) === 0);
  check("page: no sideways scrolling on a phone", await t.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.SHOT) await t.page.screenshot({ path: process.env.SHOT });
  await browser.close();
}

(async () => {
  await checkFunction();
  await checkPage();
  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll eBay Sandbox checks passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("FAIL ", e); process.exit(1); });
