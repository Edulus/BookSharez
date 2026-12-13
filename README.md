# BookSharez

BookSharez is a phone-first used book marketplace with a reader community.

You point your phone at a bookshelf. BookSharez identifies each book (by barcode, front cover, or a photo of the whole shelf) and puts it on your **Books I Have** shelf. One more tap lists a book for sale with the details filled in and a price suggested. You also keep a **Books I Want** shelf, and you hear about it when someone lists a book you want.

**Live site:** https://edulus.github.io/BookSharez/

## Where it stands (December 2026)

Phase 1, the marketplace foundation, is built and live. A good part of Phase 2 (shelves, profiles, follows, discussions) is built too.

| Area | Status |
| --- | --- |
| Sign up, log in, password reset | Built. Password reset needs the auth URLs set in Supabase (see owner steps). |
| Browse, search, filter, sort | Live |
| Books I Have / Books I Want shelves | Live |
| Barcode, cover photo and whole-shelf photo capture | Live. Books without an ISBN need one SQL script applied. |
| Listing a book with auto-filled details, AI price and photos | Live |
| Book pages with Hardcover descriptions, ratings and discussion | Live |
| Profiles and following | Live |
| "I'm interested" (buyer pings the seller) | Coded. Needs two SQL scripts applied. |
| Report button, want-match notifications, photo cleanup | Coded. Each needs its SQL script applied. |
| Payments, shipping, chat | Not in Phase 1. Payments (Stripe) are Phase 3. |

The full diagnosis, with what's left before a public launch, is in [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

## How a sale works today

BookSharez doesn't take payments yet. A buyer taps **I'm interested** on a listing and writes a short note saying how the seller can reach them. The seller gets that note in the bell menu and the two arrange the sale themselves.

## Stack

- **Front end:** plain HTML, CSS and JavaScript (ES modules). No framework and no build step.
- **Back end:** [Supabase](https://supabase.com) for login, the Postgres database, photo storage and four server functions.
- **Server functions** (`supabase/functions/`):
  - `isbn-lookup`: book details by ISBN (cached catalog first, then Google Books; ISBNdb optional).
  - `pricing`: suggested price (DeepSeek), with a local fallback formula.
  - `vision-extract`: reads covers and shelf photos (Gemini).
  - `book-enrichment`: descriptions, ratings and genres (Hardcover).
- **Hosting:** GitHub Pages, straight from `main`.
- **Automation:** GitHub Actions scan every push for leaked secrets and ping the database daily so the free Supabase plan doesn't pause it.

## Run it locally

You need Node.js (any recent version).

```
node dev-server.js
```

Then open http://localhost:7654. The site must be served over http (not opened as a file) because it uses JavaScript modules. It talks to the live Supabase project.

### Test scripts

The `verify-*.js` files are Playwright checks. With the dev server running:

```
npm install playwright
npx playwright install chromium
node verify-routing.js
```

They don't run automatically yet.

## Keys and secrets

The repository is public. The only keys in the code are the Supabase URL and its publishable key, which are safe to share because database rules (row-level security) protect the data. Every paid key (Google Books, DeepSeek, Gemini, Hardcover, ISBNdb) lives only in Supabase's Edge Function secrets. Never commit any other key. See [CLAUDE.md](CLAUDE.md) and [docs/SECURITY_CHECKLIST.md](docs/SECURITY_CHECKLIST.md).

## Steps only the owner can do

Database changes are written as SQL files in `db/` and applied by pasting them into the Supabase SQL Editor. Those steps, plus dashboard settings and the live smoke test, are listed in order in [FOR_YOU_TO_DO.md](FOR_YOU_TO_DO.md).

## Project layout

| Path | What's in it |
| --- | --- |
| `index.html` | The whole page; sections are shown and hidden by the router |
| `js/main.js` | Most of the app: auth, browse, sell, shelves, profiles, notifications |
| `js/router.js` | Web addresses for each page (`#/book/…`, `#/listing/…`, `#/profile/…`) |
| `js/book-render.js` | The one place book cards and the detail page are drawn |
| `js/scanner.js` | Barcode, cover and shelf-photo capture |
| `js/api-lookup.js` | Outside book lookups (Google Books, Open Library) |
| `js/supabase-config.js` | Supabase URL and publishable key |
| `css/style.css` | All shared styles |
| `db/` | Database schema and change scripts |
| `supabase/functions/` | The four server functions |
| `docs/` | Product, design and operations documents |

## Documents

Read these in this order:

1. [docs/BOOKSHAREZ_PRODUCT_VISION.md](docs/BOOKSHAREZ_PRODUCT_VISION.md): why the product exists and who it's for.
2. [docs/BOOKSHAREZ_ARCHITECTURE.md](docs/BOOKSHAREZ_ARCHITECTURE.md): the full target design, in phases.
3. [docs/PHASE_1_MVP_SPEC.md](docs/PHASE_1_MVP_SPEC.md): what is in scope right now.
4. [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md): where it stands and what's left for launch.

Working files: [ToDo.md](ToDo.md) (master backlog), [FOR_YOU_TO_DO.md](FOR_YOU_TO_DO.md) (owner steps), [CHANGELOG.md](CHANGELOG.md) (what was done and when), [docs/IMPROVEMENT_PLAN.md](docs/IMPROVEMENT_PLAN.md) (longer roadmap). Topic docs cover search, ISBN lookup, Hardcover, vision OCR, shelf capture, error handling and security.

Older or superseded documents live in [docs/history/](docs/history/): the June 2026 project review and gap analysis, the July batch-scanner audit, and the first vision draft. They describe the app as it was then and are kept for the record.
