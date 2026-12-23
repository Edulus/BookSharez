# BookSharez — Improvement Plan

**Date:** July 4, 2026
**Status:** ADVISORY — a prioritized review of how to improve the product and codebase.
This document does **not** override the doc hierarchy:
[BOOKSHAREZ_PRODUCT_VISION.md](BOOKSHAREZ_PRODUCT_VISION.md) →
[BOOKSHAREZ_ARCHITECTURE.md](BOOKSHAREZ_ARCHITECTURE.md) →
[PHASE_1_MVP_SPEC.md](PHASE_1_MVP_SPEC.md). When an item here graduates into real
work, move it into [../ToDo.md](../ToDo.md) and spec it against those docs.

---

## 1. Where the Project Stands (July 2026)

The honest summary: **Phase 1 is essentially built and live**, plus a meaningful
head start on Phase 2. Working end-to-end against Supabase:

- Real auth, browse/search/filter/sort, sell flow with ISBN auto-fill (Edge
  Function → ISBNdb/Google Books), AI price suggestion (DeepSeek), photo upload,
  book detail page with gallery, barcode scanning + Gemini vision OCR fallback.
- Phase 2 head start: `profiles`, `shelf_entries`, `follows` (schema + UI),
  public profile pages, follow/unfollow, per-book Discuss section.
- Hardcover enrichment (Tier 1) is **coded but not fully live** — DB columns,
  function deploy, and secret are still pending (ToDo items 9–11).
- Solid engineering discipline for a prototype: single rendering contract
  (`renderBook` §6A), secrets proxied through Edge Functions, RLS verified,
  pre-commit + gitleaks secret scanning, Playwright verify harnesses.

The biggest structural facts shaping this plan:

1. **The social layer is the differentiator** (vision: "reader identity, not
   seller ratings") but is currently the thinnest part: follows exist with **no
   feed**, shelves exist with **no recommendations or matching**, discussions
   exist with **no notifications**. The marketplace works; the "Hardcover-like"
   half is scaffolding.
2. **The app has no URLs.** Pages are `display:none` toggles. Nothing is
   shareable or indexable — no book page links, no profile links. For a
   community product, shareability *is* growth.
3. **`js/main.js` is 3,425 lines** and all global. It works, but every new
   feature raises the cost of the next one.
4. Search is `ilike` with client-side merge — fine for a campus pilot,
   a known cliff after that.

---

## 2. Quick Wins (do these first — days, not weeks)

| # | Item | Why | Effort |
|---|------|-----|--------|
| 2.1 | **Finish Hardcover enrichment go-live** — apply [../db/book_enrichment_columns.sql](../db/book_enrichment_columns.sql), deploy `book-enrichment`, set `HARDCOVER_API_TOKEN` (ToDo 9–11) | Fully coded feature sitting dark; instantly richer book pages (description, rating, genres, series) | S |
| 2.2 | **Fix `<title>` typo** — `index.html` says "**Booke**Sharez" | It's the browser tab and the first Google result line | S |
| 2.3 | **Add basic SEO/social meta** — `<meta name="description">`, Open Graph + Twitter card tags, favicon | Zero-cost credibility when links are shared | S |
| 2.4 | **`loading="lazy"` on all book cover `<img>`** in the three renderers | Free performance on grid-heavy pages | S |
| 2.5 | **Done July 10:** ISBNdb demoted to an optional paid enhancement; Google Books is the default external provider and Open Library the browser fallback | Removes the mismatch between the working runtime and documented defaults without deleting future ISBNdb support | S |
| 2.6 | **Delete `css/style_B.css`** (unlinked duplicate) and prune stale verify screenshot folders from the repo root | Housekeeping; repo is public | S |
| 2.7 | **Done July 10:** Storage orphan cleanup removes objects and metadata on mark-sold/delete and rolls back uploads whose metadata insert fails; owner DELETE policies are in `db/listing_photo_cleanup.sql` | Prevents unbounded private Storage growth | M |

---

## 3. Product — Make the Marketplace Loop Close

These are the highest-leverage *product* gaps in the buy/sell core. Ordered by
impact.

### 3.0 The capture loop — the core idea, and the bar for everything else ★★
*(Elevated July 7, 2026 — now enshrined in PRODUCT_VISION "The Core Loop",
architecture principle §12.7, and the Phase 1 spec's Core UX Principle.)*

The product's defining flow: a reader stands at their bookshelf with a phone,
points the camera at a book — **barcode or front cover** — and BookSharez
identifies it, shelves it, and offers a one-tap listing. Repeated dozens of
times in a session, this mirrors a whole physical collection onto the site.
The pieces exist (barcode scanner, Gemini cover OCR, shelf-routed sell flow);
what's missing is making the *repetition* frictionless on a phone:

- **Batch capture mode.** *(Shipped July 7 — see CHANGELOG.)* After "Add to
  shelf," return straight to the live camera with a running session counter
  ("14 added tonight"), instead of closing the modal. Capture → confirm → next
  should be a rhythm with zero re-opening taps.
- **Mobile-first audit of the loop screens.** *(Shipped July 7 — see
  CHANGELOG; guarded by verify-mobile.js.)* Scanner modal, add-to-shelf, and
  sell modal at 360–414 px widths: primary buttons thumb-reachable at the
  bottom, no pinch-zoom, no keyboard-covered inputs, camera viewfinder sized
  right. The audit found the logged-in header was forcing a 572px layout
  viewport — the whole site was zoomed out on phones.
- **Capture → listed in one confirm.** *(Shipped July 7 — see CHANGELOG.)*
  The sell flow already routes through the shelf; from a fresh capture, "Add &
  List for Sale" lands on a pre-filled sell form (price auto-suggested on
  condition pick) needing one confirm. Listing is never silent — condition and
  price are always confirmed by the seller.
- **Cover-photo path parity.** *(Shipped July 7 — see CHANGELOG; needs
  db/books_isbn_nullable.sql applied for no-ISBN books.)* The AI cover path
  must stay as fast as the barcode path — it's what handles older books with
  no barcode, which heavy shelves are full of. Cover candidates (including
  pre-ISBN books with no ISBN at all) now land on the same found screen with
  the same three actions as a barcode scan.
- **Measure the loop.** *(Shipped July 7 — see CHANGELOG; session-scoped,
  `loopMetricsSummary()` in the console.)* Books captured per minute, and % of
  captures that become listings — these two numbers are the product's health
  metrics (feed §10). Promoting them to a durable store rides the analytics
  work in §8.

Everything else in this section builds on the shelves this loop fills.

### 3.1 Want-match notifications (the killer connector) — HIGH IMPACT
The single feature that makes the two halves of the product (shelves +
marketplace) reinforce each other, and it's already promised in the vision
("add it to your wish list and get notified when a copy becomes available").
- When a new listing's `book_id` (or ISBN) matches someone's **Books I Want**
  entry, notify them.
- Phase-appropriate v1: **no email infra needed.** A `notifications` table +
  a bell icon in the header + a badge count. Row inserted by a Postgres trigger
  on `listings` insert (`want` shelf match). Email can come later.
- This also gives you the notification rail that discussions, follows, and
  price drops will all need — build the table generically
  (`type`, `actor_id`, `subject_type`, `subject_id`, `read_at`).

### 3.2 Trust signals on listings and detail pages
Vision: trust through reader identity. Currently a listing shows a seller name
and nothing else. Cheap, high-trust additions to the detail page seller block:
- Shelf size ("212 books on their shelf"), member-since date, follower count,
  count of active listings — all one query against existing tables.
- Later: link "see their shelf" more prominently (it exists but is buried).

### 3.3 The book page as the canonical hub
Architecture §6 says every book has one page with Buy / Sell / Discuss. The
plumbing exists (`_renderBookPage`, `renderBookOffers`, Discuss). Improvements:
- **Aggregate listings by book** in browse: if 4 people sell the same ISBN,
  show one card with "from $6.50 · 4 copies" instead of 4 near-identical cards.
  This makes the catalog feel bigger and comparison natural. (Ranking rules
  already spec'd in architecture §4.2.)
- **"Want" / "Have" buttons directly on the book page and on tiles** for
  logged-in users — one tap to build shelf identity from anywhere in browse,
  not only via the dashboard Add Book modal. This is the Hardcover interaction
  pattern that makes shelf-building effortless, and shelf data feeds
  everything else (3.1, §4).

### 3.4 Transaction close-the-loop (still no payments — Phase 3 discipline)
Buy Now is visual-only per spec, but the *human* loop can still be closed:
- v1: "I'm interested" button → creates a notification for the seller with the
  buyer's profile link (buyers and sellers arrange cash exchange themselves,
  per the Phase 1 business model). No messaging system needed yet — it's a
  structured ping, not a chat.
- Mark-as-sold already exists; add "sold to @user" (optional) so shelves can
  later reflect transfers.
- This gives you real transaction *signal* (how many pings per listing?) for
  graduation metrics without touching Stripe.

### 3.5 Saved searches & browse depth
- Persist last-used condition filter/sort per user (localStorage is fine).
- "Notify me when a book matching *X* is listed" can ride the §3.1
  notifications rail later — don't build separately.

---

## 4. Product — Build the Social Layer (the Hardcover-like half)

The vision's differentiation lives here, and it's the thinnest part today.
Recommended build order — each step feeds the next:

### 4.1 Activity feed (architecture §5.5) — the reason follows exist
Following someone currently does nothing visible. A feed makes the social graph
real:
- v1 scope: a "Following" tab/section on the dashboard showing recent events
  from followed users: *added X to shelf*, *listed Y for sale*, *posted in
  discussion of Z*.
- Implementation: **fan-out on read** (query events for followed user IDs,
  newest first) — at campus scale this is one indexed query, no event queue
  needed. Add a lightweight `events` table written by the same triggers as
  notifications (or derive v1 purely from `shelf_entries.added_at` +
  `listings.created_at` + `discussion_posts.created_at` with no new table at
  all — zero schema risk, slightly uglier query).
- The critical-event system in architecture §10 is the eventual home; don't
  over-build it now.

### 4.2 Reviews & ratings (architecture §2.9)
Currently the only rating shown is Hardcover's community rating. BookSharez
readers can't say anything structured about a book:
- `reviews` table: `user_id`, `book_id`, `rating (1–5)`, `body`, unique on
  (user, book). Public read, owner write — same RLS shape as discussions.
- Render on the book page above Discuss; show BookSharez rating alongside the
  Hardcover rating ("Community: 4.2 ★ (12) · Hardcover: 4.05 ★").
- Reviews are the #1 profile-page content for reader identity (architecture §7
  puts activity right after the shelf).

### 4.3 Reading status — one small, high-character upgrade to shelves
Hardcover's shelves are Want / Currently Reading / Read. BookSharez has
have/want. Adding a `status` to `shelf_entries` (`have`, `want`,
`reading`, `read`) rather than new tables:
- "Currently reading" is the most *social* status — it's conversation bait and
  feed content ("Alex started reading Dune").
- Keep the marketplace semantics: only `have` entries can be listed for sale.
  `read` + `have` can coexist via a flag or by treating `read` as a sub-state
  of have — decide in the spec before touching the schema.

### 4.4 Shelf-similarity recommendations (architecture §4.1)
The "readers like you" feature. Don't start with ML:
- v1: "People who have this book also have…" — one SQL query over
  `shelf_entries` (co-occurrence), shown on the book page. Cheap, effective,
  needs zero new infrastructure.
- v2: profile-level "Readers with similar shelves" using overlap counts
  (Jaccard on shelf ISBNs) — a nightly job or on-demand query at campus scale.

### 4.5 Discussion upgrades — only after there is *usage*
Threads, mentions, and realtime are attractive but premature until posts/day
is nonzero. When it is:
- Supabase Realtime subscription on `discussion_posts` for live updates (small
  client change, no schema change).
- Reply-to (one level, Hardcover-style) via a nullable `parent_id`.
- Mentions can ride the §3.1 notifications rail.

---

## 5. Architecture & Code Health

### 5.1 URL routing — the most important technical investment ★
Everything in §3/§4 produces content people will want to **share** (a book
page, a profile, a discussion) — and none of it has an address. Also breaks
back-button, refresh (always resets to home), and any SEO.

- **Recommendation: hash-based routing, no framework.** `#/book/9780…`,
  `#/profile/<id>`, `#/listing/<id>`, `#/dashboard/shelf-have`. A ~60-line
  router: parse `location.hash` → call the existing `viewListing` /
  `browseBookById` / `viewProfile` / `showDashboard` functions; those functions
  set the hash instead of being called from `onclick` directly. `hashchange`
  listener handles back/forward for free. No server config needed — still a
  static site, works from `file://`.
- This is a *refactor of entry points, not of pages* — the display-toggle
  mechanism can stay. Do it **before** the social features, because every
  feature added without URLs deepens the hole.
- Real path-based URLs + SSR/SEO remain a graduation-time concern
  ([GRADUATION_CRITERIA.md](GRADUATION_CRITERIA.md)) — hash routing is the
  right-sized Phase 2 step.

### 5.2 Split `main.js` into ES modules — no build step required
3,425 lines in one global-scope file. Native ES modules solve this with zero
tooling (`<script type="module">`), keeping the vanilla-JS ADR intact:

```
js/
  main.js            ← entry: init, event wiring, router
  book-render.js     ← normalizeBook, renderBook, _renderTile/Thumb/Full (§6A contract)
  browse.js          ← loadFeaturedBooks, searchBooks, filters/sort
  sell.js            ← sell modal, handleSellBook, photos, pricing
  shelf.js           ← shelves, add-to-shelf, shelf search
  detail.js          ← viewListing, enrichment, discussion
  profile.js         ← viewProfile, follow, settings
  scanner.js         ← barcode + vision OCR
  lookup.js          ← lookupISBN + client fallbacks
  supabase-config.js
```

- Caveat: `onclick="…"` in HTML requires globals. Do this **together with**
  §5.1 (routing) and convert inline `onclick` to `addEventListener` while
  splitting — the two refactors touch the same seams and CLAUDE.md already
  prefers `addEventListener`. This is the one "big" refactor in this plan;
  everything else is additive.
- Migrate incrementally: one module extracted per session, verify harness run
  after each. Do not combine with feature work.

### 5.3 Search: move to Postgres full-text / trigram before it embarrasses you
`title.ilike.%term%` can't rank, can't handle typos, and won't use an index
without `pg_trgm`. One SQL file:
- Enable `pg_trgm`, add a GIN index on `books.title` and `books.author`, or
  add a generated `tsvector` column + `websearch_to_tsquery`. Either fits the
  existing "paste SQL in the dashboard" workflow.
- Client change is one line (call an RPC or keep `ilike` but now indexed;
  trigram similarity also gives "did you mean" ordering for free).

### 5.4 Notifications/events schema — build once, reuse four times
§3.1 (want match), §3.4 (interested ping), §4.1 (feed), §4.5 (mentions) all
need the same rail. Spec one generic `notifications` (+ optional `events`)
table with RLS before building any of the four.

### 5.5 Image handling
- Client-side resize before upload (canvas, ~1200px max edge) — the
  compression helper for vision OCR (`_compressAndEncode`) shows the pattern
  already exists in the codebase; reuse it for listing photos. Cuts storage
  and load time dramatically.
- Keep `object-fit: contain` convention (CLAUDE.md).

### 5.6 Error observability
Silent graceful degradation (the house style) is right for users but means you
never learn about failures. Add a tiny `logClientError(context, err)` that
inserts into an `client_errors` table (RLS: insert-only for authed users,
read for you) or `console`-gated in dev. When something breaks on a real
user's phone, you currently have no way to know.

---

## 6. Security & Integrity (beyond the June 18 work — which was good)

| # | Item | Why | Priority |
|---|------|-----|----------|
| 6.1 | **Harden `books` writes** — the documented Phase-1 simplification (any authed user can write catalog rows). Path: route client `ensureBook` through the existing `isbn-lookup`/enrichment functions (service-role upsert already exists there), then tighten RLS to read-only for clients | A hostile user can corrupt shared catalog data (titles/covers) for everyone; the fix path is already half-built | High, pre-launch |
| 6.2 | **Content reporting + moderation** — a `reports` table + "Report" link on listings/posts/profiles; a `is_hidden` flag honored by queries | The moment strangers can post text and images publicly, you need a takedown path. Also required by most campus/app policies | High, pre-launch |
| 6.3 | **DB-level validation constraints** — price `<= 9999.99`, description length, photo count — as CHECK constraints, not just client checks | RLS is the security layer; constraints are the integrity layer. Client JS is bypassable by design | Medium |
| 6.4 | **Durable rate limiting** on Edge Functions — the in-memory gate resets per isolate; a simple `rate_limits` table or per-user daily quota check protects DeepSeek/Gemini spend | Billing exposure is the stated top security concern of this repo | Medium |
| 6.5 | **Auth hardening pass** — enable Supabase email confirmation + leaked-password protection; add a password-reset flow in the UI (currently missing entirely) | Password reset is table stakes; its absence will generate support requests on day one | Medium |

---

## 7. UX Polish & Accessibility

- **Empty states with next actions.** New user's dashboard: instead of empty
  grids, "Scan your first book" with the scanner button. Every empty state
  should sell the next step — this is the activation funnel.
- **Onboarding moment.** After signup, route straight into "Add 3 books you
  own" (scanner-first). Shelf size is the identity metric; the first session
  should produce a nonzero shelf. (Vision §How It Works promises exactly this.)
- **Accessibility basics:** clickable `div` cards need `role="button"` +
  `tabindex="0"` + Enter/Space handlers (or become real `<button>`/`<a>` —
  which §5.1's routing gives you for free via real `<a href="#/…">` links);
  modals need focus trap + Escape-to-close + `aria-modal`; all covers need
  meaningful `alt` (title — already partially done); form inputs need
  `<label for>`.
- **Skeleton loaders** for the grids instead of blank space (CSS-only shimmer
  on placeholder tiles).
- **Mobile scanner ergonomics** are the make-or-break flow for campus users —
  keep investing there (the Playwright harness can't test camera; periodically
  hand-test on a real phone).

---

## 8. Quality, Tooling & Ops

- **Formalize the verify harnesses.** Three ad-hoc Playwright scripts exist
  (`verify-vision.js`, `verify-bookflow.js`, `verify-enrichment.js`). Move to
  `tests/`, add a `package.json` script (`npm run verify`), and a shared
  helper for server-port checking (per the port-collision lesson). They are
  the de-facto regression suite — treat them as one.
- **ESLint (flat config) + Prettier**, no build step implied — catches the
  global-leak and typo class of bug that a no-build project can't catch any
  other way. Optionally `tsc --checkJs` with JSDoc types on the §6A contract
  (`Book`, `BookContext`) — the rendering contract is exactly where type
  checking pays.
- **Hosting:** the repo is public but the app has no public URL. GitHub Pages
  (or Cloudflare Pages) serves it as-is — no build step means zero config.
  This is a prerequisite for any real user test. Pair with §2.3 meta tags.
- **Analytics + error monitoring before first users:** a privacy-light
  analytics script (Plausible/GoatCounter) and §5.6's error table. Graduation
  criteria are metric-based — you can't graduate on metrics you don't collect.
- **Supabase pre-launch checklist:** upgrade to Pro + delete keep-alive
  workflow (already noted in ToDo), turn on daily backups, confirm Storage
  bucket policies, review Auth email templates (they'll say "Supabase" by
  default).

---

## 9. Suggested Sequence

**Now (1–2 sessions each, independent):**
1. Quick wins §2.1–2.7 — especially enrichment go-live (2.1).
2. Hash routing (§5.1) — do this before any new social surface.
3. Notifications rail spec + SQL (§5.4), then want-match notifications (§3.1).

**Next (pre-any-real-users):**
4. `main.js` module split + inline-onclick removal (§5.2), incremental.
5. Books-write hardening (§6.1) + reporting (§6.2) + password reset (§6.5).
6. Hosting + meta + analytics (§8) — get a URL people can visit.
7. Trust signals (§3.2) + book-page Want/Have buttons (§3.3) + empty-state
   onboarding (§7).

**Then (the social layer, in order):**
8. Activity feed v1 (§4.1) — derived queries first, no new tables.
9. Reviews & ratings (§4.2).
10. "I'm interested" ping (§3.4) + listing aggregation by book (§3.3).
11. Reading statuses (§4.3), co-occurrence recommendations (§4.4).
12. Search upgrade (§5.3) when the catalog outgrows `ilike`.

**Deliberately NOT recommended now** (consistent with existing ADRs):
payments/Stripe (Phase 3), direct messaging (the §3.4 ping covers the need),
framework migration (graduation criteria govern), native apps, email
infrastructure (in-app notifications first), Hardcover Tier 2 social sync
(blocked on their OAuth — [HARDCOVER_INTEGRATION.md](HARDCOVER_INTEGRATION.md)).

---

## 10. Metrics That Should Exist Before Launch

Aligned with [GRADUATION_CRITERIA.md](GRADUATION_CRITERIA.md); all derivable
from existing tables once analytics (§8) is in:

- **Activation:** % of signups with ≥3 shelf books in first session; % with ≥1
  listing in first week.
- **Marketplace pulse:** listings created/week, "interested" pings per
  listing, time-to-first-ping.
- **Social pulse:** follows/user, feed views, discussion posts/week,
  want-match notifications clicked.
- **Supply/demand shape:** most-wanted books with zero listings (that list is
  also a campus marketing asset: "10 people here want this book").

---

## 11. Codebase Audit Addendum (December 20, 2026)

A follow-up pass against `main` (`30f657b`) separating low-effort **quick wins**
from **heavier structural work**.

### Quick Wins

| Status | Item | Notes |
|---|---|---|
| Done (Dec 21) | **Apply all 6 pending Supabase SQL scripts** | Applied `books_isbn_nullable.sql` (Dec 20), then `books_rls_harden.sql` (live-verified with `verify-rls-live.js`), `reports.sql`, `notifications.sql`, `listing_photo_cleanup.sql`, and `remove_seed_data.sql` (Dec 21). |
| Done (Dec 20) | **Lazy-load scanner libraries** | Removed eager `html5-qrcode@2.3.8` and `@ericblade/quagga2@1.8.4` tags from [../index.html](../index.html); [../js/scanner.js](../js/scanner.js) now warms them in the background on first scanner open and awaits them before fallback use. Browse-only visitors no longer download them. Updated [../verify-production.js](../verify-production.js) and [../verify-vision.js](../verify-vision.js). |
| Done (Dec 20) | **Hygiene & dev-server path fix** | Updated footer copyright year to 2026 in [../index.html](../index.html). Tightened [../dev-server.js](../dev-server.js) containment check from `file.startsWith(ROOT)` to `path.relative(ROOT, file)` to prevent sibling-directory prefix bypasses. |
| Pending (CDN) | **Pin CDN versions & add SRI hashes** | [../index.html](../index.html) loads Font Awesome, `@supabase/supabase-js@2` (unpinned minor), and scanner libs without Subresource Integrity (`integrity="..."`). Needs exact hashes computed from the live CDN before enabling. |
| Done (Dec 20) | **Move JS-injected CSS into [../css/style.css](../css/style.css)** | Migrated `#bookCardStyles` from [../js/book-render.js](../js/book-render.js) and `#bookDetailStyles` (`ensureDetailStyles()`) from [../js/main.js](../js/main.js) into [../css/style.css](../css/style.css). Eliminates runtime style injection and trims ~250 lines from `main.js`. |
| Done (Dec 20) | **Run verification harnesses in CI** | Added [../.github/workflows/verify.yml](../.github/workflows/verify.yml) to run the 4 static checks and 9 mocked Playwright harnesses against `dev-server.js` on pushes to `main` and PRs. (`verify-production.js` and `verify-rls-live.js` stay manual/live.) |

### Heavier Work (Backlog)

1. **Done (Dec 20):** **Replace native `alert()` / `confirm()` / `prompt()` dialogs (36 call sites)** — replaced all 34 sites in [../js/main.js](../js/main.js) and both sites in [../js/scanner.js](../js/scanner.js) with the new reusable [../js/ui-feedback.js](../js/ui-feedback.js) module (`showToast`, `confirmAction`, `promptValue`). Updated [../verify-security.js](../verify-security.js) and [../verify-batchscan.js](../verify-batchscan.js) to assert against `#toastContainer`.
2. **Finish splitting [../js/main.js](../js/main.js)** (~3,610 lines after adding `_showOnlyPage()`, logged-out cached enrichment, and removing dead `sellFromSearch()`) — continue one-module-per-session ES module extraction (e.g., `sell.js`, `shelf.js`, `profile.js`, `notifications.js`).
3. **Tighten Edge Function CORS/rate limits** — restrict `Access-Control-Allow-Origin` to deployed origin + localhost and consider per-user rate limiting on `vision-extract`, `pricing`, and `book-enrichment` (currently only `isbn-lookup` has an in-memory gate for ISBNdb). *(Functions are intentionally kept self-contained without `_shared/` imports so they stay paste-deployable in the Supabase Dashboard.)*
4. **Shelf-photo capture follow-ups** — add per-row *swap match* and *manual search* in the batch review checklist in [../js/scanner.js](../js/scanner.js).
5. **Pre-launch infrastructure hardening** — daily automated backups (requires Supabase Pro; `keep-alive.yml` does not cover data loss). Optional: custom Supabase auth domain (`auth.booksharez.com`, Pro plan) to replace `kkmxdemnbuyuxnrezxmn.supabase.co` on Google's consent screen.

### Additional Work Shipped (December 20–21, 2026)

- **Homepage & dedicated browse pages:** compact hero with 2+2 flanking stats, ~15% smaller standardized `.book-card` tiles, side-by-side Want/Have columns (8 deduplicated books each), and matching rounded tinted `#/want` (`#fff5f5`), `#/have` (`#dff5e5`), and `#/selling` (`#dcebff`) pages with pill cross-links and visible Back button.
- **Offer-tile & Selling-card navigation bug fixes:** restored `viewListing` on `#detailOffersGrid` tiles via `isOfferTile: true` (caught by `verify-bookflow.js` in CI), and added missing `books.id` to `baseListingsQuery()` (Dec 21, caught live in browser) so Selling cards open `#/book/<id>` with active member offers.
- **Typography & two-line section headings (Dec 21):** paired **Plus Jakarta Sans** (body/UI) with bold **Fraunces** display serif accents (`.section-title-accent`) for **Are Selling**, **Want**, and **Have** across homepage and dedicated pages.
- **Unified page switching & logged-out enrichment (Dec 21):** added `_showOnlyPage(pageId)` covering all 6 pages (fixing stacked `#membersPage`/`#communityShelfPage` bugs), served cached Hardcover columns from public `books` when logged out (eliminating `401` console errors), encoded Hardcover slugs, and removed dead `sellFromSearch()`.
- **Universal card pills (HAVE IT / WANT IT):** replaced card `Buy Now` and the interim search `Buy`/`Sell` buttons with universal **HAVE IT** (adds to Have shelf, prompts to sell via pre-filled wizard) and **WANT IT** (adds to Want shelf, prompts to buy if a member is listing it, otherwise shows inline Amazon & AbeBooks cards on the book page).
- **Cover & detail cleanup:** removed condition pill overlays from covers (moved condition into card info text), moved `#detailCondition` into `.detail-info` and hid it when empty, and fixed `Back to browse` contrast on `#bookDetail`.
- **My Bookshelf & header user menu:** unified dashboard tabs as **I Have**, **I Want**, **I'm Selling**, **Profile** (removed `+ Add Book`, right-aligned **Browse Other Bookshelves** on the tab row); expanded public member bookshelves (`#profilePage`) to show all three tinted panels; replaced header bell + Login/Logout pills with an orange-red unread dot (`#notifDot`) on **My Bookshelf** and a circular headshot/user dropdown menu (`#userMenuBtn` / `#userMenuDropdown`).
- **Google OAuth + policy pages:** **Continue with Google** live **In production** with Supabase URL config updated, [../privacy.html](../privacy.html) and [../terms.html](../terms.html) published and linked in the footer.
- **CI green on `main`:** fixed `360px` mobile header wrapping in `css/style.css` (`verify-mobile.js`) and updated `verify-routing.js` profile heading assertion to `"zenfan's Bookshelf"`.

---

## 12. Goodreads Alternatives — Traffic Context (December 20, 2026)

Estimated monthly website visits comparing open-source and indie Goodreads alternatives (informs the parked Hardcover acquisition idea in [../ToDo.md](../ToDo.md) and data-import strategy).

| Service | Open-source? | Main strength | Est. monthly web visits | Measurement period / caveat |
|---|---|---|---|---|
| **Open Library** | Yes | Public book catalog, metadata, borrowing | **6.2M** | Similarweb, Oct 2026 — includes catalog & borrowing, not just reading tracking. ([source](https://www.similarweb.com/website/openlibrary.org/)) |
| **The StoryGraph** | No | Reading tracking, recommendations, stats | **2.92–5.5M** | Nov 2026 — competing estimates (Semrush 2.92M; Similarweb 5.5M), not a statistical range. ([Semrush](https://www.semrush.com/website/thestorygraph.com/overview/), [Similarweb](https://www.similarweb.com/website/thestorygraph.com/)) |
| **LibraryThing** | No | Detailed personal-library cataloging | **1.2M** | Similarweb, Nov 2026. ([source](https://www.similarweb.com/website/librarything.com/)) |
| **Hardcover** | Not fully OSS | Social book discovery & tracking | **215K** | Semrush, Oct 2026. ([source](https://www.semrush.com/website/hardcover.app/overview/)) |
| **BookWyrm** | Yes | Federated, self-hostable social reading | *N/A (federated)* | Activity is spread across independent servers; main site visits do not measure network usage. ([joinbookwyrm](https://joinbookwyrm.com/)) |
| **Openreads** | Yes | Private, offline reading tracker | *N/A (app)* | Mobile/desktop app rather than a centralized social site; web visits do not capture app usage. ([Similarweb app](https://www.similarweb.com/app/google/software.mdev.bookstracker/)) |

**Same-month, same-provider baseline (Similarweb, Sep 2025):** Open Library 4.8M · The StoryGraph 3.3M · LibraryThing 1.4M.

**Caveats:** These are estimated *visits* (not unique users, registered accounts, or active reviewers). Repeat visits count, and the large StoryGraph discrepancy between Semrush and Similarweb means figures should only be used for broad scale comparisons.

### Implications & Collaborative Integration Strategy for BookSharez

BookSharez does not need to reinvent Goodreads' social features from scratch. The goal is **above-board, collaborative connections** that respect each service's API terms, attribute data clearly, and send readers back to partner communities:

| Partner | Integration approach | Why it's above-board / collaborative |
|---|---|---|
| **Hardcover** *(already integrated)* | Cached ratings (`hc_rating`, `hc_rating_count`, `hc_slug`), genres, series, read counts, descriptions, plus outbound `"More on Hardcover →"` links. **Clickable card ratings (tooltip: `Hardcover Rating`) shipped Dec 20.** | Uses their official GraphQL API server-side with caching and attribution backlinks. Per [HARDCOVER_INTEGRATION.md](HARDCOVER_INTEGRATION.md), per-user account sync waits until Hardcover ships OAuth. |
| **Open Library** *(already integrated)* | Durable open-source catalog fallback (`api-lookup.js`); optional future fallback ratings (`/works/.../ratings.json`) and outbound links when Hardcover has no match. | 100% open-source, open public API (Internet Archive), zero scraping or keys required. |
| **The StoryGraph / Goodreads** | **CSV import** (not API scraping) into **My Bookshelf** (`I Have` / `I Want`) + paired CSV export for portability. | Both are closed platforms; user-initiated CSV export/import respects ToS and removes migration friction. |
| **BookWyrm** *(future option)* | Optional CSV compatibility or ActivityPub federation. | Decentralized and explicitly designed for collaborative cross-server social reading. |

- **Next steps:**
  1. *(Done Dec 20)* Surface already-cached `hc_rating`, `hc_rating_count`, and `hc_slug` on `.book-card` tiles as clickable links opening Hardcover in a new tab (`Hardcover Rating` tooltip; zero extra API calls).
  2. Reach out to the **Hardcover** team regarding indie collaboration / early OAuth access if desired.
  3. Consider adding **Open Library** ratings as a fallback for books where `hc_rating` is null.
  4. Build **CSV import + export** inside **My Bookshelf** to bridge Goodreads/StoryGraph/LibraryThing/BookWyrm libraries.

---

## 13. External Storefront & Affiliate API Strategy (December 20, 2026)

Status of official APIs for embedding live book availability or pricing cards from Amazon and AbeBooks:

| Storefront | Official API status (late 2026) | Can BookSharez use it now? |
|---|---|---|
| **Amazon** | **PA-API 5.0** was deprecated April 30, 2026 and retired May 15, 2026. Replaced by the [**Amazon Creators API**](https://affiliate-program.amazon.com/creatorsapi/docs/) (OAuth 2.0). | **No.** Requires final-accepted Amazon Associates membership **plus at least 10 qualifying referred sales in a rolling 30-day window**. |
| **AbeBooks** | Offers seller APIs (`Inventory Update`, `Order Update`) plus [**Search Web Services (SWS)**](https://www.abebooks.com/developer/search-web-services/overview) (XML inventory search) and a `Purchase API`. | **No.** SWS and Purchase API access are restricted to **approved select partners**, not open self-serve signup. |

### Phased Approach Adopted

1. **Now — Inline search links + affiliate-tag hook:** Keep the inline **Amazon** and **AbeBooks** cards on book pages with no member offers (`renderAffiliateLinks` in [../js/main.js](../js/main.js)), linking by ISBN (title fallback). `AMAZON_AFFILIATE_TAG` is defined as an empty constant ready to populate once enrolled in Amazon Associates.
2. **Now — Open/official metadata enrichment:** Populate rich book-detail data (description, rating, genres, series, page count, publisher, outbound links) from **Hardcover** (primary, via `book-enrichment` Edge Function) with automatic keyless fallback to **Open Library** (`fetchOpenLibraryEnrichment()` in [../js/main.js](../js/main.js)) when Hardcover has no match. Google Books remains part of the search/ISBN lookup pipeline.
3. **Later — Live storefront cards (once eligible):**
   - Once BookSharez drives **10+ qualifying Amazon Associates sales per 30 days**, add a Supabase Edge Function calling the **Amazon Creators API** (OAuth 2.0 credentials stored strictly in Edge Function secrets) to show live Amazon pricing/availability on book pages.
   - Revisit **AbeBooks SWS** partner access once traffic warrants.

### Store roles and affiliate programs (Edward, December 23, 2026)

**AbeBooks first for buying, Amazon as the backup, eBay for selling.** Members'
copies always come first. Found by web search on Dec 23; check each program's own
terms before joining.

| Store | Role | Reported commission | Counts if bought within | Watch out |
|---|---|---|---|---|
| [AbeBooks](https://www.abebooks.com/books/AffiliateProgram/) | Buying, first choice | 5% on books up to $500 | 30 days of the click | Free to join. Other sites report different terms |
| [Amazon Associates](https://affiliate-program.amazon.com/help/operating/policies) | Buying, backup | 4.5% on physical books (US) | Not checked | Reported: account closed without 3 qualifying sales in 180 days; own and friends' orders don't count |
| [eBay Partner Network](https://partnernetwork.ebay.com/solutions/step-1-understanding-cookies-commissions-and-getting-paid) | Selling; affiliate links optional | About 1% to 6%, books rate not found | 24 hours | Not known whether we may earn on links to BookSharez's own listings |

- Links only for now. Showing live AbeBooks copies needs its search API, which is
  for approved partners (table above).
- **Join AbeBooks first.** Join Amazon only once there is enough traffic to make
  three sales in 180 days.
- Affiliate links need a clear notice to visitors that BookSharez may earn a
  commission.
