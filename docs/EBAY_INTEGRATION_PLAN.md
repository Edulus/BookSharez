# eBay Integration Plan

**Date:** December 22, 2026
**Status:** One-book Sandbox test built (Dec 23), not yet tried against eBay. The rest is a plan.
**Decision (Edward, Dec 22):** connect BookSharez to eBay directly instead of
exporting files. A file export cannot prevent double selling, because the two
sites never talk to each other.

## Goal

1. A seller connects their eBay account once.
2. They tick active BookSharez listings and send them to eBay.
3. A book sold, removed or deleted on BookSharez comes down from eBay.
4. A book sold on eBay is marked sold on BookSharez.

**Limit:** two people can still buy within the same short gap before the sites
sync. We make the gap small and tell the seller when it happens.

## Business model option: BookSharez sells for its users

**Added Dec 22 (Edward's idea). Proposed, not final.** Many people want the easy
scanning and a digital copy of their library, but not the work of selling on
eBay. So BookSharez would be the only eBay seller:

1. Users scan their books and can download the inventory as a CSV, free.
2. They tick books and choose "Sell these for me".
3. BookSharez lists them on **its own** eBay account.
4. When one sells, BookSharez sends the user a shipping label. They pack and post.
5. BookSharez keeps a commission and pays the user the rest.

**Commission (agreed with Edward, Dec 22)**

- **20% of what is left after eBay's fees and the postage label.**
- **At least $2 per book.**
- **Books under $10 are not listed.** They are not worth our time or the
  seller's. The app should say so plainly instead of hiding them.

Estimates for a book posted within the US, buyer paying $4.50 shipping:

| Book price | eBay fee | Label | BookSharez keeps | User gets |
|---|---|---|---|---|
| $10 | $2.77 | $4.39 | $2.00 (minimum) | $5.34 |
| $15 | $3.59 | $4.39 | $2.30 | $9.21 |
| $20 | $4.41 | $4.39 | $3.14 | $12.56 |

Assumes eBay's 15.3% plus $0.40, charged on price, shipping and about 7% sales
tax, and a 1 lb USPS Media Mail label. Returns, refunds and the cost of paying
users are not included. Fees, postage and commission norms come from Gemini's
web research (Dec 22); check them again before launch.

- Full-service eBay consignment sellers reportedly charge 30 to 50%, but they
  store, pack and post. Our users do that, so 20% is fair.
- **USPS is only for books posted from the US.** Canada and the UK need their own
  postage figures, and may need a different minimum price.

**Currency (Edward, Dec 22):** US$10 is the yardstick everywhere.

- Check the USD to CAD and USD to GBP rates once a day and convert the US$10
  minimum price and US$2 minimum commission.
- Round up to a whole dollar or pound so the minimum looks tidy and does not
  change by pennies every day.
- Save the rate with each listing. A later rate change must not remove or
  reprice a book that is already listed.
- If the daily check fails, keep using the last saved rate.
- Likely source: [Frankfurter](https://www.frankfurter.dev/docs/), which is free,
  needs no key and allows commercial use. Rates update on business days only.
- The converted minimum is a starting point. If postage in Canada or the UK
  leaves the seller too little, raise the minimum there.

**Postage by country (Gemini's web research, Dec 22)**

One 400 g paperback. Mostly from third-party rate pages, so check official
prices before launch.

| Posted from | Within the country | To the US | Label we can send the owner |
|---|---|---|---|
| US | $4.39, tracked | n/a | Yes, EasyPost or Shippo |
| UK | £2.40 untracked (up to 25 mm thick), about £2.40 to £2.62 tracked | £12.40 or more | Needs a Royal Mail business account or a broker |
| Canada | CA$6.85 untracked (up to 20 mm thick), CA$10.91 or more tracked | CA$13.87 or more | Yes for parcels, not for the CA$6.85 rate |

- **Proposed order: US-posted books first, UK next, Canada last.** Sell within
  each country only; overseas postage costs more than most books.
- eBay's own labels on ebay.com are reported to work only for parcels posted
  in the US. Elsewhere, buy the label outside eBay and add the tracking number.
- One eBay account can reportedly list books in several countries if each
  item's location is accurate. Many different addresses may still look like
  drop shipping to eBay.

**Protecting the eBay rating**

- Three strikes: late, wrong or badly described books. Third strike ends
  "Sell for me" for that user; scanning stays free.
- Pay users only after delivery is confirmed. Decide whether to also wait for
  the return window.
- Require real photos of the actual book, and a clear shipping deadline.
- Start with a few trusted users and a small cap on listings.

**Must be answered before building**

1. **Does eBay allow it?** The seller would list books they do not own or hold.
   eBay's [drop shipping rules](https://www.ebay.com/help/selling/posting-items/setting-postage-options/drop-shipping?id=4176)
   allow items you own or have a wholesale supplier agreement for. We found no
   clear rule covering books posted by their private owners. **Ask eBay and
   get the answer in writing.** If it is no, users could send the books to us
   first, or connect their own accounts as in the original plan.
   **Dec 22 update, leaning yes but not confirmed:** eBay's AI help tool said
   that if the owner is "not a retailer or marketplace but a source you have an
   agreement with", the seller stays responsible for safe, on-time delivery and
   the buyer's satisfaction. It is an AI summary, not an official ruling. A
   human agent still needs to confirm. A written agreement with each owner
   looks essential either way.
2. **Money and tax.** BookSharez would hold and pay out other people's money.
   Ask an accountant about tax, reporting and the rules for holding funds.
3. **User agreement:** who pays for returns, lost parcels and refunds, and when
   an agreed sale can be cancelled.
4. **Country.** Labels, postage and currency differ in Canada, the US and the UK.

**What changes in the technical plan**

- One eBay account to connect, so no eBay sign-in for each user. Simpler.
- Two-way sync is still required, exactly as described below.
- New work: consent per book, commission and payout records, strikes, labels.
- Labels need the buyer's address, so buyer data must be shared with the user
  who posts the book, protected, and deleted afterwards. The "do not store
  addresses" rule below would need to change.
- Payments and shipping are Phase 3 in the current spec. This moves them
  forward, so it needs Edward's explicit go-ahead.

**Sell only on eBay (Edward's idea, Dec 22, proposed)**

**Dec 23 update:** the member marketplace stays, and eBay is where most selling
happens ([direction](BOOKSHAREZ_PRODUCT_VISION.md#direction-the-front-door-edward-december-23-2026)).
The rule below still fits any single book that is listed on eBay.

BookSharez would stop taking buyers itself. A book for sale shows a
**Buy on eBay** button that opens its eBay listing.

- One place to buy means the same copy cannot be sold twice by our two sites.
- Sync becomes mostly one-way: when eBay sells or ends a listing, BookSharez
  marks the book not for sale. If the owner withdraws a book, the eBay listing
  must still come down.
- No checkout or card payments to build on BookSharez.
- Cost: every sale pays eBay's fee, and buyers need eBay.
- **Keep the current For Sale pages until eBay listings work.** Removing them
  first would leave users with no way to sell.

**Cheapest first test:** build the inventory CSV download, then have Edward sell
a few books for two or three friends by hand. That tests demand, shipping
habits and real profit before any automation.

## What the file tests taught us (Dec 22)

- Category `261186` (Books) works.
- `LIKE_NEW` is accepted as a condition. `5000` and `USED_VERY_GOOD` came up
  blank in the draft file. The API has its own condition list (below).
- eBay requires **Author**, **Book Title** and **Language** for books. We have
  title and author. `books.language` cannot be trusted: it is
  saved as `en` when unknown. The seller must confirm the language.

## How it works

All eBay calls run in Supabase Edge Functions. The browser never sees an eBay
secret or token.

| Function | Called by | Job |
|---|---|---|
| `ebay-connect` | Seller | Start sign-in, disconnect, report connection status |
| `ebay-callback` | eBay redirect (no JWT) | Check `state`, swap the code for tokens, store them |
| `ebay-publish` | Seller | Create item + offer, publish, save the eBay ids |
| `ebay-sync` | Schedule, and right after a change | End eBay listings that are no longer active here; pull recent eBay orders and mark books sold |
| `ebay-account-deletion` | eBay (no JWT) | Answer eBay's challenge and delete that person's eBay data |

### Tables (new SQL file, run by hand in Supabase)

- `ebay_connections`: one row per seller, with encrypted tokens, eBay user id,
  marketplace and policy ids. RLS on with **no client policies**, so only Edge
  Functions can read it.
- `ebay_oauth_states`: random, single-use sign-in codes tied to a user, valid
  for 10 minutes. Stops someone linking the wrong account.
- `ebay_listings`: SKU, offer id, eBay listing id, state (`publishing`, `live`,
  `ending`, `ended`, `sold`, `error`), last error, last sync. Owners can read
  their own rows; only Edge Functions write.
  **Do not cascade-delete with `listings`:** if a listing is deleted here, this
  row is the only record of what must come down on eBay.

### Preventing double selling

- **SKU = BookSharez listing id, quantity always 1.** Every eBay order can be
  matched to exactly one listing.
- **Sold here:** a database trigger on `listings` (sold, removed or deleted)
  sets the row to `ending`. `ebay-sync` then withdraws the offer. A trigger
  catches every path, including ones we add later.
- **Sold on eBay:** `ebay-sync` reads recent orders, sets the listing to `sold`
  and notifies the seller (a new type on the existing `notifications` table).
- **If eBay can't be reached,** the row stays `ending`, is retried, and the
  seller sees "Still live on eBay" with a link. Never fail silently.
- **Repeat calls are safe:** publishing twice must not create two listings.

### Conditions

| BookSharez | eBay API | Id |
|---|---|---|
| Like New | `LIKE_NEW` | 2750 |
| Very Good | `USED_VERY_GOOD` | 4000 |
| Good | `USED_GOOD` | 5000 |
| Fair | `USED_ACCEPTABLE` | 6000 |
| Poor | Not sent; seller lists it on eBay by hand | |

## Sandbox test (built Dec 23)

A first, admin-only version of stages 2 and 3 for the single-seller model: one
eBay account (BookSharez's own), one practice book, sandbox only.

- [ebay-sandbox-test.html](../ebay-sandbox-test.html): unlinked page with three
  buttons: connect, list the practice book, take it down.
- [ebay-sandbox](../supabase/functions/ebay-sandbox/index.ts): one Edge Function
  for all of it. It only accepts the admin (`ADMIN_EMAIL`), refuses to run unless
  `EBAY_ENV` is `sandbox`, and has no real-eBay address in it.
- [db/ebay_connections.sql](../db/ebay_connections.sql): the encrypted sign-in,
  one row per environment.
- [verify-ebay-sandbox.js](../verify-ebay-sandbox.js): checks it against a
  pretend eBay.

Simpler than the design above, on purpose: eBay returns to the page, not to a
public callback function; the sign-in `state` is signed instead of stored; and
the encryption key is derived from `EBAY_CLIENT_SECRET`, so `EBAY_TOKEN_KEY` is
not needed (replacing that secret means connecting again).

**Setup:** in the eBay developer portal, create the Sandbox redirect setting
(RuName) with these addresses, then save its name as `EBAY_RUNAME`:

| Field | Value |
|---|---|
| Privacy policy | `https://edulus.github.io/BookSharez/privacy.html` |
| Auth accepted | `https://edulus.github.io/BookSharez/ebay-sandbox-test.html` |
| Auth declined | `https://edulus.github.io/BookSharez/ebay-sandbox-test.html?declined=1` |

## Stages

1. **Setup:** eBay developer account, sandbox keys, secrets, tables, deletion
   endpoint.
2. **Connect:** sign in, disconnect, show the connected eBay name.
3. **Publish one book in the sandbox** (eBay's test site).
4. **Sync both ways in the sandbox.** Test: sold here, sold there, deleted here,
   eBay down, and a sale on both sides at once.
5. **One real book** on Edward's account, then a small trial.
6. **Bulk:** tick many books, with progress and per-book errors.

**Do not publish to the real eBay before stage 4 passes.** Publishing without
sync is what causes double selling.

## Secrets (Supabase Edge Function secrets only)

`EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET`, `EBAY_RUNAME`, `EBAY_ENV`
(`sandbox` or `production`), `EBAY_TOKEN_KEY` (encrypts stored tokens),
`EBAY_DELETION_TOKEN`, `EBAY_SYNC_SECRET` (protects the scheduled call),
`ADMIN_EMAIL` (the BookSharez login allowed to use the sandbox test).

## Seller requirements

- An eBay seller account opted in to **business policies** (payment, shipping,
  returns), and an item location. eBay will not publish without them.

## Open questions

- **Marketplace and currency.** BookSharez prices show `$` with no currency.
  Edward's eBay account bills in CAD but opened ebay.com. Each connection needs
  a marketplace, and the seller must confirm the price in its currency.
- **Photos.** Ours are private, with links that expire after an hour, and are
  deleted when a book is marked sold. Check whether eBay keeps its own copy, or
  upload them to eBay first. eBay needs at least one photo; ours are optional.
- **Schedule.** Choose the timing (aim for 5 to 15 minutes) after checking
  eBay's call limits. Later, look at eBay's sale notifications for speed.
- **Order data.** Read only what is needed (SKU, order id, status). Do not store
  buyers' names or addresses.

## Checked against eBay's documentation (via search, Dec 22)

- [Business policies and a location are needed to publish](https://developer.ebay.com/api-docs/sell/static/inventory/publishing-offers.html)
- [`withdrawOffer` ends the listing and keeps the offer](https://developer.ebay.com/api-docs/sell/inventory/resources/offer/methods/withdrawOffer)
- [Condition values](https://developer.ebay.com/api-docs/sell/static/metadata/condition-id-values.html).
  Sources disagree on whether `LIKE_NEW` is allowed for books; our upload test
  accepted it. Confirm in the sandbox.
- [Sign-in uses a one-time code, then tokens](https://developer.ebay.com/api-docs/static/oauth-authorization-code-grant.html).
  Access tokens last 2 hours. Refresh tokens reportedly last about 18 months,
  after which the seller must sign in again.
- [Account deletion notices](https://developer.ebay.com/develop/guides/sell/marketplace-user-account-deletion)
  are required before production keys work. We store eBay user data, so we need
  the endpoint and cannot opt out.

**Not yet checked:** order lookup details, call limits, photo rules.
