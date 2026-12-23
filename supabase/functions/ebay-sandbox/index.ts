// Supabase Edge Function: ebay-sandbox
//
// Stage 2-3 of docs/EBAY_INTEGRATION_PLAN.md: connect ONE eBay Sandbox test
// seller and put one practice book up for sale. Used by ebay-sandbox-test.html.
//
// Safety:
//   - Sandbox only. Every eBay address below is a sandbox address, and the
//     function refuses to run unless EBAY_ENV is "sandbox".
//   - Admin only. The signed-in user's email must equal ADMIN_EMAIL.
//   - Tokens are encrypted in ebay_connections and never sent to the browser.
//
// Actions (POST {action}): status | connect | finish {code, state} | publish | withdraw
//
// Deploy: Supabase Dashboard → Edge Functions → New function, name: ebay-sandbox
// Secrets: EBAY_CLIENT_ID, EBAY_CLIENT_SECRET, EBAY_RUNAME, EBAY_ENV, ADMIN_EMAIL
// Table: db/ebay_connections.sql

import { createClient } from "jsr:@supabase/supabase-js@2";

const EBAY_API = "https://api.sandbox.ebay.com";
const EBAY_SIGN_IN = "https://auth.sandbox.ebay.com/oauth2/authorize";
const SCOPES = [
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
].join(" ");
const MARKETPLACE = "EBAY_US";
const LOCATION_KEY = "booksharez-practice";
const SKU = "BSZ-PRACTICE-1";
const POLICY_NAME = "BookSharez practice";
const STATE_MINUTES = 10;

const PRACTICE_ITEM = {
  availability: { shipToLocationAvailability: { quantity: 1 } },
  condition: "USED_VERY_GOOD",
  product: {
    title: "BookSharez Practice Book by Test Author",
    description: "A practice listing in the eBay Sandbox. Not a real book.",
    aspects: { "Book Title": ["BookSharez Practice Book"], Author: ["Test Author"], Language: ["English"] },
    isbn: ["Does not apply"],
    imageUrls: ["https://edulus.github.io/BookSharez/img/ebay-practice-book.jpg"],
  },
};

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

// An expected failure, with a message the admin page can show.
class StepError extends Error {}

// ── Encoding, signing, encryption ───────────────────────────────────────────

const utf8 = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

// Separate keys for signing and encrypting, both derived from the eBay secret.
// If that secret is ever replaced, connect again.
async function deriveKey(secret: string, purpose: "state" | "token"): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", utf8.encode(secret), "HKDF", false, ["deriveKey"]);
  const params = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8.encode(`booksharez-ebay-${purpose}`) };
  return purpose === "state"
    ? crypto.subtle.deriveKey(params, base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"])
    : crypto.subtle.deriveKey(params, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// The state ties eBay's answer to the admin who started the sign-in.
async function makeState(secret: string, userId: string): Promise<string> {
  const payload = `${userId}.${Date.now() + STATE_MINUTES * 60_000}.${crypto.randomUUID()}`;
  const signature = await crypto.subtle.sign("HMAC", await deriveKey(secret, "state"), utf8.encode(payload));
  return `${payload}.${toBase64Url(new Uint8Array(signature))}`;
}

async function isValidState(secret: string, userId: string, state: string): Promise<boolean> {
  const cut = state.lastIndexOf(".");
  const payload = state.slice(0, cut);
  const [owner, expires] = payload.split(".");
  if (cut < 0 || owner !== userId || !(Number(expires) > Date.now())) return false;
  try {
    return await crypto.subtle.verify(
      "HMAC", await deriveKey(secret, "state"), fromBase64Url(state.slice(cut + 1)), utf8.encode(payload)
    );
  } catch {
    return false;
  }
}

async function encryptToken(secret: string, token: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await deriveKey(secret, "token"), utf8.encode(token));
  return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(data))}`;
}

async function decryptToken(secret: string, stored: string): Promise<string> {
  const [iv, data] = stored.split(".").map(fromBase64Url);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await deriveKey(secret, "token"), data);
  return new TextDecoder().decode(plain);
}

// ── eBay calls ──────────────────────────────────────────────────────────────

interface EbayError { errorId?: number; message?: string; longMessage?: string; parameters?: { name?: string; value?: string }[] }
interface EbayReply { status: number; ok: boolean; body: Record<string, any>; errors: EbayError[] }

async function requestToken(clientId: string, secret: string, form: Record<string, string>) {
  const res = await fetch(`${EBAY_API}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${btoa(`${clientId}:${secret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(20000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new StepError(`eBay sign-in failed (HTTP ${res.status}): ${body.error_description || body.error || "no details given"}`);
  }
  return body;
}

async function callEbay(token: string, method: string, path: string, body?: unknown): Promise<EbayReply> {
  const res = await fetch(EBAY_API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      // Without this, fetch sends "*", which the Inventory API rejects.
      "Accept-Language": "en-US",
      "Content-Language": "en-US",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25000),
  });
  const text = await res.text();
  let parsed: Record<string, any> = {};
  try { parsed = text ? JSON.parse(text) : {}; } catch { /* not JSON: the status still tells */ }
  return { status: res.status, ok: res.ok, body: parsed, errors: Array.isArray(parsed.errors) ? parsed.errors : [] };
}

function failure(step: string, reply: EbayReply): StepError {
  const details = reply.errors.map((e) => {
    const extra = (e.parameters || []).map((p) => `${p.name}: ${p.value}`).join(", ");
    return `[${e.errorId}] ${e.longMessage || e.message || ""}${extra ? ` (${extra})` : ""}`;
  });
  return new StepError(`${step} failed (HTTP ${reply.status}). ${details.join(" ") || "eBay gave no details."}`);
}

const alreadyExists = (reply: EbayReply) => reply.status === 409 || reply.errors.some((e) => e.errorId === 25803);

// ── Publishing ──────────────────────────────────────────────────────────────

const CATEGORY_TYPES = [{ name: "ALL_EXCLUDING_MOTORS_VEHICLES" }];
const POLICIES = [
  {
    kind: "payment", list: "paymentPolicies", id: "paymentPolicyId", createPath: "payment_policy",
    settings: { immediatePay: true },
  },
  {
    kind: "return", list: "returnPolicies", id: "returnPolicyId", createPath: "return_policy",
    settings: { returnsAccepted: true, returnPeriod: { value: 30, unit: "DAY" }, returnShippingCostPayer: "BUYER" },
  },
  {
    kind: "fulfillment", list: "fulfillmentPolicies", id: "fulfillmentPolicyId", createPath: "fulfillment_policy/",
    settings: {
      handlingTime: { value: 3, unit: "DAY" },
      shippingOptions: [{
        optionType: "DOMESTIC",
        costType: "FLAT_RATE",
        shippingServices: [{
          sortOrder: 1, shippingCarrierCode: "USPS", shippingServiceCode: "USPSMedia",
          shippingCost: { value: "4.50", currency: "USD" },
        }],
      }],
    },
  },
];

async function ensurePolicies(token: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const policy of POLICIES) {
    const found = await callEbay(token, "GET", `/sell/account/v1/${policy.kind}_policy?marketplace_id=${MARKETPLACE}`);
    if (!found.ok) throw failure(`Reading the ${policy.kind} policy`, found);
    let id = (found.body[policy.list] || []).find((p: any) => p.name === POLICY_NAME)?.[policy.id];
    if (!id) {
      const made = await callEbay(token, "POST", `/sell/account/v1/${policy.createPath}`, {
        name: POLICY_NAME, marketplaceId: MARKETPLACE, categoryTypes: CATEGORY_TYPES, ...policy.settings,
      });
      if (!made.ok) throw failure(`Creating the ${policy.kind} policy`, made);
      id = made.body[policy.id];
    }
    ids[policy.id] = id;
  }
  return ids;
}

async function findOffer(token: string): Promise<Record<string, any> | null> {
  const reply = await callEbay(token, "GET", `/sell/inventory/v1/offer?sku=${SKU}&marketplace_id=${MARKETPLACE}`);
  if (reply.status === 404) return null; // eBay answers 404 when a SKU has no offers
  if (!reply.ok) throw failure("Looking for the practice listing", reply);
  return reply.body.offers?.[0] || null;
}

const listingLink = (id: string) => `https://www.sandbox.ebay.com/itm/${id}`;

// Safe to repeat: every step reuses what an earlier attempt left behind, so
// pressing the button twice never makes two listings.
async function publishPracticeBook(token: string, steps: string[]) {
  const optIn = await callEbay(token, "POST", "/sell/account/v1/program/opt_in", { programType: "SELLING_POLICY_MANAGEMENT" });
  if (!optIn.ok && !alreadyExists(optIn)) throw failure("Turning on business policies", optIn);
  steps.push("Business policies are on");

  const location = await callEbay(token, "POST", `/sell/inventory/v1/location/${LOCATION_KEY}`, {
    name: "BookSharez practice location",
    location: { address: { postalCode: "10001", country: "US" } },
    locationTypes: ["WAREHOUSE"],
    merchantLocationStatus: "ENABLED",
  });
  if (!location.ok && !alreadyExists(location)) throw failure("Saving the item location", location);
  steps.push("Location is saved");

  const policyIds = await ensurePolicies(token);
  steps.push("Payment, returns and shipping are set");

  const item = await callEbay(token, "PUT", `/sell/inventory/v1/inventory_item/${SKU}`, PRACTICE_ITEM);
  if (!item.ok) throw failure("Saving the book", item);
  steps.push("Book is saved");

  const offerDetails = {
    sku: SKU,
    marketplaceId: MARKETPLACE,
    format: "FIXED_PRICE",
    availableQuantity: 1,
    categoryId: "261186", // Books
    listingDescription: PRACTICE_ITEM.product.description,
    listingDuration: "GTC",
    listingPolicies: policyIds,
    merchantLocationKey: LOCATION_KEY,
    pricingSummary: { price: { value: "10.00", currency: "USD" } },
    includeCatalogProductDetails: false,
  };
  const existing = await findOffer(token);
  if (existing?.status === "PUBLISHED" && existing.listing?.listingId) {
    steps.push("It was already for sale");
    return listingLink(existing.listing.listingId);
  }
  let offerId = existing?.offerId;
  const offer = offerId
    ? await callEbay(token, "PUT", `/sell/inventory/v1/offer/${offerId}`, offerDetails)
    : await callEbay(token, "POST", "/sell/inventory/v1/offer", offerDetails);
  if (!offer.ok) throw failure("Saving the price", offer);
  offerId = offerId || offer.body.offerId;
  steps.push("Price is saved");

  const published = await callEbay(token, "POST", `/sell/inventory/v1/offer/${offerId}/publish`);
  if (!published.ok || !published.body.listingId) throw failure("Putting the book up for sale", published);
  steps.push("The book is for sale in the Sandbox");
  return listingLink(published.body.listingId);
}

async function withdrawPracticeBook(token: string, steps: string[]) {
  const offer = await findOffer(token);
  if (offer?.status !== "PUBLISHED") {
    steps.push("The practice book is not for sale");
    return;
  }
  const reply = await callEbay(token, "POST", `/sell/inventory/v1/offer/${offer.offerId}/withdraw`);
  if (!reply.ok) throw failure("Taking the book down", reply);
  steps.push("The practice book was taken down");
}

// ── Handler ─────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS_HEADERS });
  if (req.method !== "POST") return jsonResponse({ error: "Use POST" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Unauthorized" }, 401);
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) return jsonResponse({ error: "Unauthorized" }, 401);

  const adminEmail = (Deno.env.get("ADMIN_EMAIL") || "").trim().toLowerCase();
  if (!adminEmail || !user.email_confirmed_at || (user.email || "").toLowerCase() !== adminEmail) {
    return jsonResponse({ error: "This page is only for the BookSharez admin." }, 403);
  }

  if (Deno.env.get("EBAY_ENV") !== "sandbox") {
    return jsonResponse({ error: "EBAY_ENV must be set to sandbox. Nothing was sent to eBay." }, 503);
  }
  const clientId = Deno.env.get("EBAY_CLIENT_ID")?.trim();
  const secret = Deno.env.get("EBAY_CLIENT_SECRET")?.trim();
  const ruName = Deno.env.get("EBAY_RUNAME")?.trim();
  const missing = Object.entries({ EBAY_CLIENT_ID: clientId, EBAY_CLIENT_SECRET: secret, EBAY_RUNAME: ruName })
    .filter(([, value]) => !value).map(([name]) => name);
  if (!clientId || !secret || !ruName) {
    return jsonResponse({ error: `Missing Supabase secret: ${missing.join(", ")}` }, 503);
  }
  if (!clientId.includes("-SBX-")) {
    return jsonResponse({ error: "EBAY_CLIENT_ID is not a Sandbox App ID (those contain -SBX-). Nothing was sent to eBay." }, 503);
  }

  let body: { action?: string; code?: string; state?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const steps: string[] = [];
  try {
    if (body.action === "connect") {
      const params = new URLSearchParams({
        client_id: clientId, redirect_uri: ruName, response_type: "code", scope: SCOPES,
        state: await makeState(secret, user.id), prompt: "login",
      });
      return jsonResponse({ ok: true, url: `${EBAY_SIGN_IN}?${params}` });
    }

    if (body.action === "finish") {
      if (!body.code || !body.state || !(await isValidState(secret, user.id, body.state))) {
        throw new StepError("That eBay sign-in has expired or wasn't started here. Please connect again.");
      }
      const tokens = await requestToken(clientId, secret, {
        grant_type: "authorization_code", code: body.code, redirect_uri: ruName,
      });
      if (!tokens.refresh_token) throw new StepError("eBay did not send a long-lived sign-in. Please connect again.");
      const { error } = await db.from("ebay_connections").upsert({
        environment: "sandbox",
        refresh_token_enc: await encryptToken(secret, tokens.refresh_token),
        refresh_expires_at: tokens.refresh_token_expires_in
          ? new Date(Date.now() + tokens.refresh_token_expires_in * 1000).toISOString() : null,
        connected_by: user.id,
        updated_at: new Date().toISOString(),
      });
      if (error) throw new StepError(`Couldn't save the eBay sign-in: ${error.message}`);
      return jsonResponse({ ok: true, connected: true, steps: ["Connected to the eBay test seller"] });
    }

    const { data: connection, error: readError } = await db
      .from("ebay_connections").select("refresh_token_enc").eq("environment", "sandbox").maybeSingle();
    if (readError) throw new StepError(`Couldn't read the eBay sign-in. Has db/ebay_connections.sql been run? (${readError.message})`);
    if (body.action === "status") return jsonResponse({ ok: true, connected: !!connection });

    if (body.action !== "publish" && body.action !== "withdraw") return jsonResponse({ error: "Unknown action" }, 400);
    if (!connection) throw new StepError("Connect the eBay test seller first.");

    let refreshToken: string;
    try {
      refreshToken = await decryptToken(secret, connection.refresh_token_enc);
    } catch {
      throw new StepError("The saved eBay sign-in can't be read any more. Please connect again.");
    }
    const { access_token } = await requestToken(clientId, secret, { grant_type: "refresh_token", refresh_token: refreshToken });

    if (body.action === "publish") {
      const url = await publishPracticeBook(access_token, steps);
      return jsonResponse({ ok: true, connected: true, steps, url });
    }
    await withdrawPracticeBook(access_token, steps);
    return jsonResponse({ ok: true, connected: true, steps });
  } catch (err) {
    // StepError messages hold eBay's explanation, never a token. Expected
    // failures return 200 so the page can show how far it got.
    console.error("ebay-sandbox:", body.action, err instanceof Error ? err.message : "unknown error");
    const message = err instanceof StepError ? err.message
      : err instanceof Error && err.name === "TimeoutError" ? "eBay took too long to answer. Try again."
      : "Something went wrong. Check the ebay-sandbox logs in Supabase.";
    return jsonResponse({ ok: false, steps, error: message });
  }
});
