# For You To Do

**Updated:** December 24, 2026
**Derived from:** [ToDo.md](ToDo.md), the master backlog and status record

This file contains only active tasks that require the user's service-dashboard
access, a spending decision, or hands-on authenticated verification. Code work
and completed tasks belong in `ToDo.md` and `CHANGELOG.md`, not here. When an
item is completed, report the result so it can be recorded in the master files
and removed from this checklist.

## Do now

Apply the database scripts in this order. Each script is safe to rerun after a
partial or completed application.

### 1. Allow books without ISBNs *(SQL applied Dec 20)*

- [x] In Supabase → SQL Editor, run [db/books_isbn_nullable.sql](db/books_isbn_nullable.sql). *(Applied Dec 20, 2026 — `Success. No rows returned`.)*
- [ ] Verify with an old barcode-less book: Scan Book Cover → confirm candidate
      → Yes, Add to Books I Have → List for Sale from the shelf → submit with
      the ISBN empty.

### 2. Harden catalog writes *(Applied & verified Dec 21)*

- [x] Run [db/books_rls_harden.sql](db/books_rls_harden.sql). *(Applied Dec 21, 2026 — `Success. No rows returned`.)*
- [x] Tell Codex after it succeeds; Codex can run `node verify-rls-live.js`. *(Verified Dec 21 — `ALL LIVE RLS CHECKS PASSED`.)*

### 3. Enable content reporting *(SQL applied Dec 21)*

- [x] Run [db/reports.sql](db/reports.sql). *(Applied Dec 21, 2026 — `Success`.)*
- [ ] Open another user's listing → Report this listing → select a reason →
      submit. Confirm the success message, then run `SELECT * FROM reports;`.

### 4. Enable notifications *(SQL applied Dec 21)*

- [x] Run [db/notifications.sql](db/notifications.sql). *(Applied Dec 21, 2026 — `Success`.)*
- [ ] As user A, add a book to Books I Want. As user B, list that book. Return
      as user A and confirm the orange-red dot appears on **My Bookshelf** and
      **Notifications** inside the user menu opens the listing.

### 5. Enable listing-photo cleanup *(SQL applied Dec 21)*

- [x] Run [db/listing_photo_cleanup.sql](db/listing_photo_cleanup.sql). *(Applied Dec 21, 2026 — `Success`.)*
- [ ] Create a listing with photos, mark it sold, and confirm its Storage folder
      and `listing_photos` rows are gone. Repeat with a deleted listing.

### 6. Remove demo production data *(SQL applied Dec 21)*

- [x] Run [db/remove_seed_data.sql](db/remove_seed_data.sql). *(Applied Dec 21, 2026 — `Success`.)*
- [ ] Confirm the demo seller has no listings and browse no longer shows the
      six fake listings. A seed book may remain when real activity references it.

### 7. Verify password reset email *(Auth URLs configured Dec 20)*

- [x] Site URL (`https://edulus.github.io/BookSharez/`) and Redirect URLs (`https://edulus.github.io/BookSharez/`, `http://localhost:7654`) saved in Supabase Authentication → URL Configuration.
- [ ] From the live site, complete Forgot password end-to-end and confirm the
      email returns to the Set a New Password form on the live site.

### 8. Run the authenticated production smoke test

- [ ] Log in and confirm the dashboard shelves load.
- [ ] Scan or enter an ISBN → Books I Have; confirm the scanner stays open and
      its session count increases.
- [ ] On the shelf, choose List for Sale; select condition, confirm the suggested price, add
      required photos, and publish the listing.
- [ ] Submit a report on someone else's listing (requires item 3).
- [ ] Complete the password-reset test (requires item 7).

### 9. Redeploy the lookup functions *(Done Dec 22)*

- [x] Redeploy `isbn-lookup` and `book-enrichment` in Supabase. *(Done Dec 22;
      barcode lookup confirmed on a phone, including `9780008275990`.)*

> Pushing to GitHub updates the website only. Whenever a file in
> `supabase/functions/` changes, paste it into Supabase → Edge Functions →
> (function) → Code → Deploy.

## Optional

### 10. Cloudflare Web Analytics

- [ ] Cloudflare → Web Analytics → Add a site for `edulus.github.io`; copy the
      token and give it to Codex. Codex will update `index.html`, verify the
      change, and publish it when asked.
- [ ] Visit the live site and confirm the dashboard begins receiving traffic.

### 11. Remove old RLS test users

- [ ] Run the CLEANUP block at the bottom of [db/rls_test.sql](db/rls_test.sql).

### 12. Rotate Google OAuth Client Secret

- [ ] In Google Cloud Console → **Google Auth Platform → Clients**, rotate the
      OAuth Client Secret (it appeared in a setup screenshot) and paste the new
      value into Supabase → Authentication → Providers → Google.

## Pre-launch

### Frontend hosting (planned, no cutover yet)

See the [Cloudflare Pages migration plan](docs/CLOUDFLARE_PAGES_MIGRATION.md). Once the repository's static packaging and preview are ready:

- [ ] Confirm the desired production hostname and authorize Cloudflare Pages
      Git integration for BookSharez. Do not purchase a domain or switch DNS yet.
- [ ] Approve the preview URL in Supabase Auth redirect configuration, review
      Google OAuth and eBay Sandbox settings, and test phone scanning, auth,
      shelf export and a controlled listing. Preserve the existing production URL.
- [ ] After the acceptance gate passes, approve the cutover and DNS changes;
      verify the new hostname and the rollback route. Supabase data and Edge
      Functions stay on the existing project.


- [ ] Upgrade Supabase to Pro. Afterward, ask Codex to remove
      `.github/workflows/keep-alive.yml`.
- [ ] Optional: attach a custom Supabase auth domain (e.g. `auth.booksharez.com`,
      Pro plan) to replace `kkmxdemnbuyuxnrezxmn.supabase.co` on Google's sign-in screen.
- [ ] Enable email confirmation and leaked-password protection in Supabase.
- [ ] Enable daily backups.
- [ ] Review the Supabase authentication email templates.
