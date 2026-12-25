# BookSharez production hosting migration — Cloudflare Pages

**Decision date:** December 24, 2026 (Montréal)  
**Status:** Planned. No production migration, domain purchase, DNS change, or Supabase configuration change has been made.

## Decision

Move the BookSharez **frontend** from its current GitHub Pages production URL,
`https://edulus.github.io/BookSharez/`, to a Cloudflare Pages project backed by
`Edulus/BookSharez` (`main`). Keep GitHub as source control and **keep the
existing Supabase production backend**: Postgres, Auth, Storage, RLS, Edge
Functions, and their secrets. No database migration or frontend framework
rewrite is required.

Prefer Cloudflare Pages over Netlify for this static application. GitHub Pages
[restricts hosting sites primarily facilitating commercial transactions](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits).
BookSharez is becoming a real marketplace even though Phase 1 does not charge
fees and eBay selling is still Sandbox-only. A commercial-hosting platform is
a better fit before expanding the marketplace.

| Option | Assessment |
| --- | --- |
| GitHub Pages | Current production. Preserve as a temporary rollback path during migration, then retire or redirect the old entry point. |
| Netlify Free | Supports Git-based production deploys, previews and custom domains. The existing Vibra International team has a 300-credit monthly allowance; a production deploy uses 15 credits, and exhausting credits can pause every site on that team. The June 17 manual BookSharez deployment at `vermillion-beijinho-b17578.netlify.app` is lapsed and is not a production candidate. |
| Cloudflare Pages Free | Recommended. Static delivery is free and unlimited; the Free plan lists 500 builds per month. Function/Workers limits are separate. Existing Supabase services still have their own quotas/costs. |

References: [Cloudflare Pages pricing](https://developers.cloudflare.com/pages/functions/pricing/),
[Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/),
[Netlify credit accounting](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/how-credits-work/).
Recheck plan limits at implementation time.

## Accounts and URLs

| Component | Current | Planned |
| --- | --- | --- |
| Source | `Edulus/BookSharez`, branch `main` | Same |
| Site | `https://edulus.github.io/BookSharez/` | A new Cloudflare Pages production project with a stable HTTPS URL; final custom domain to be chosen and confirmed by Edward |
| Backend/auth/API | Existing Supabase project | Same project, endpoint, user IDs, tables, policies, storage and function deployments |
| Older Netlify copy | `https://vermillion-beijinho-b17578.netlify.app/` | Do not deploy to it or remove it as part of this migration; retire separately only after confirming no users, callbacks or dependencies need it |
| Local dev | `http://localhost:7654` | Same |

Do not assume that a proposed domain such as `booksharez.com` is owned or
available. Do not buy one, change DNS, change plan, or disable the current
production deployment without an explicit cutover decision.

## Phase 1 — inventory and prepare a release (repository work)

- [ ] Identify the exact current GitHub Pages production commit and save its SHA,
  current URL settings, and rollback instructions. Pick a tested target commit.
  Complete or explicitly account for the outstanding Supabase book-enrichment
  fix separately; moving the frontend does not deploy Supabase functions.
- [ ] Inventory public frontend assets and HTML entry pages (including
  `index.html`, `privacy.html`, `terms.html`, CSS, JS, and referenced images).
  This is vanilla HTML/CSS/JS with native ES modules and hash routes; no SPA
  framework rebuild is needed.
- [ ] Prepare a deterministic, allowlisted static output directory (e.g.
  `dist/`), preserving relative paths. Do not publish the entire repo root:
  exclude `.git`, SQL, Supabase function sources, documentation, harnesses,
  local config/secrets, and admin-only Sandbox pages by default. If the
  eBay Sandbox page must be used for testing, gate it with real backend
  authorization and keep it out of the public production artifact.
- [ ] Search current source and docs for hardcoded `edulus.github.io/BookSharez/`,
  `/BookSharez/`, absolute asset links, origin checks, redirect targets and
  canonical/Open Graph URLs. In particular, `index.html` has a legacy
  `og:url`, and `verify-production.js` asserts it. Parameterize the smoke
  test to accept the preview and chosen production URL; update the canonical
  only at cutover. Keep hash routes and legacy deep links working.
- [ ] Run the existing CI/verification harnesses, secret scan and local static
  output smoke tests. Test served assets and browser console errors, confirm
  unrelated files are not in the output, and do not add secrets to the frontend.

## Phase 2 — deploy and validate before switching production

- [ ] In Cloudflare Pages, create a Git-integrated project for `Edulus/BookSharez`.
  Use a test branch or deploy preview before promoting the tested commit. Select
  no framework; use the static packaging script and its output directory.
  Keep GitHub Pages active during this work. Do not put Supabase service-role
  keys, eBay secrets, or other paid API keys into Pages variables or JavaScript.
- [ ] Confirm the actual HTTPS preview URL(s). If connecting to real Supabase
  data, restrict testing to authorized, clearly identified test records/accounts;
  avoid public promotion of a second production frontend and do not index it.
- [ ] In Supabase Authentication → URL Configuration, preserve the existing
  Site URL and allowed redirect URLs during preview. Add the exact approved
  preview callback URL(s) where necessary; leave localhost intact and avoid
  broad production redirect wildcards. Test sign-in, email confirmation,
  password recovery and sign-out. The Google OAuth redirect URI at Supabase
  remains the Supabase callback unless the auth domain itself changes.
  Review Google Cloud OAuth branding/authorized domains, permitted JavaScript
  origins if applicable, homepage/privacy/terms URLs, and any verification
  requirements for the chosen production hostname.
- [ ] Review Edge Function CORS origin allowlists and any explicit browser
  origin checks, notification links, auth email links, email templates and
  external API/referrer restrictions. Add the new approved origin alongside
  the old one during transition; do not weaken RLS or authorization.
- [ ] Treat eBay as a separate integration: update planned Sandbox RuName
  accepted/declined URLs and privacy URL only after stable HTTPS URLs exist.
  Reconcile them with [EBAY_INTEGRATION_PLAN.md](EBAY_INTEGRATION_PLAN.md).
  Do not switch eBay credentials or env to production as part of hosting.

**Acceptance gate:** Test desktop and a real Android/iPhone if available:
logged-out browsing, hash deep links, Google OAuth, restored session,
password reset, viewer/seller isolation, barcode and cover scan, shelf add
and CSV export, book enrichment, listing/interest/photo flow with controlled
test records, logout, mobile camera permission, and privacy/terms. Confirm
existing member shelves and listings remain available from the same backend.
Run `verify-production.js <preview-url>` after adapting its current
hardcoded canonical check. Record target SHA, URL, pass/fail evidence, and
any unverified item. No public launch if auth, data integrity, or critical
phone capture fails.

## Phase 3 — explicit cutover and rollback

- [ ] Edward approves the final production hostname and cutover after preview
  passes. Attach verified domain in Pages, add needed DNS records, and confirm
  HTTPS, DNS, canonical/Open Graph URLs, robots/sitemap and privacy/terms.
- [ ] Change Supabase Site URL to that canonical production URL; retain the old
  redirect and localhost temporarily. Update Google OAuth branding and eBay
  Sandbox callbacks where required. Publish the tested main commit to Pages.
  Smoke-test the live canonical URL again on desktop and phone.
- [ ] Update docs, public links, SEO/Search Console, and shareable deep links.
  Retire the old GitHub Pages app as soon as safe, ideally with a simple
  redirect/transition retaining the route hash, rather than keeping stale
  public app copies. Verify there is an intentional path for existing users
  and links. Remove old authorized redirects and obsolete URLs once no longer
  needed.
- [ ] Monitor errors, availability, and authenticated flows. If a critical
  regression occurs, restore the prior known-good static frontend and matching
  Auth Site URL/allowlist (or roll back the Pages deploy). No schema migration
  is planned, so rollback does not revert or erase user data. If using the old
  GitHub Pages URL as a temporary fallback, keep the rollback window short
  given the hosting-policy concern.

Operational guides: [Cloudflare Pages Git integration](https://developers.cloudflare.com/pages/configuration/git-integration/),
[Pages custom domains](https://developers.cloudflare.com/pages/configuration/custom-domains/),
[Supabase Auth redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls).

## Non-goals

No production changes are authorized by this planning document alone.
Do not move or recreate the Supabase database, change tiers, deploy functions,
switch eBay Sandbox to production, publish a second public marketplace, or
delete Netlify/GitHub Pages during planning. Development and staging are
separate from the eventual approved cutover.
