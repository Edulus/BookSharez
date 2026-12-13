# BookSharez: Project Status

**Updated:** December 13, 2026

This is the short, current answer to "where does BookSharez stand?". For the longer roadmap see [IMPROVEMENT_PLAN.md](IMPROVEMENT_PLAN.md). For owner-only steps see [../FOR_YOU_TO_DO.md](../FOR_YOU_TO_DO.md).

## Summary

Phase 1 is built and live on GitHub Pages, with a good start on Phase 2. The code is in decent shape: one rendering path for books, paid keys kept on the server, database rules on every table, and a set of test scripts. Work paused on July 27, 2026, mostly because owner-only dashboard steps piled up.

The database is awake: the daily keep-alive workflow has succeeded every day since it was reworked in July.

## What works

- Sign up, log in and log out.
- Browse, search, filter by condition and sort.
- Books I Have and Books I Want shelves.
- Barcode scanning, cover photo reading, and whole-shelf photo capture with a review checklist.
- Listing a book with auto-filled details, a suggested price (DeepSeek) and photos.
- Book pages with Hardcover descriptions and ratings, a photo gallery and a discussion section.
- Public profiles, following, and a member directory.
- Web addresses for every book, listing and profile.
- Phone layout (bottom-sheet dialogs, large tap targets).

## Coded but not live yet

Each of these needs a SQL script pasted into Supabase. Until then the feature quietly stays off.

| Feature | Script |
| --- | --- |
| Books without an ISBN (older books, shelf photos) | `db/books_isbn_nullable.sql` |
| Catalog write hardening | `db/books_rls_harden.sql` |
| Report button | `db/reports.sql` |
| Notifications bell and want-match alerts | `db/notifications.sql` |
| "I'm interested" pings to sellers | `db/listing_interest.sql` (after notifications) |
| Photo cleanup on sold or deleted listings | `db/listing_photo_cleanup.sql` |
| Removing the six demo listings from the live site | `db/remove_seed_data.sql` |

## What's left before a public launch, in order

| # | Item | Size |
| --- | --- | --- |
| 1 | Apply the SQL scripts above, then the logged-in smoke test in FOR_YOU_TO_DO.md | Small (owner time) |
| 2 | Set the Supabase auth URLs so password reset and email links work on the live site | Small (owner time) |
| 3 | Privacy policy and terms of use. Quebec's Law 25 and Canada's federal privacy law apply once strangers' emails and photos are collected. | Small to medium |
| 4 | Supabase Pro (about US$25 a month) for daily backups, then email confirmation and leaked-password protection | Small (owner decision) |
| 5 | Decide where to launch. Prices are in US dollars and the launch plan targets a US campus; a Montreal launch would want Canadian dollars and probably French. | Small decision, medium follow-up |
| 6 | Error tracking, and the test scripts running on every push | Medium |
| 7 | Own domain and basic search engine setup | Small |

Not needed for launch: finishing the split of `js/main.js`, full-text search, and the planned move to Next.js before payments (see [GRADUATION_CRITERIA.md](GRADUATION_CRITERIA.md)).

## Recent changes

- **December 13, 2026:** the old Buy Now button, which showed a fake "Purchase successful" message, was replaced by "I'm interested". The buyer leaves a note on how to reach them and the seller is notified. Needs `db/notifications.sql` and `db/listing_interest.sql`.
