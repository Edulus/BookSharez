# BookSharez docs

Updated December 13, 2026. Start with [PROJECT_STATUS.md](PROJECT_STATUS.md) for where things stand.

## The three authoritative docs (read in this order)

| Doc | What it is |
| --- | --- |
| [BOOKSHAREZ_PRODUCT_VISION.md](BOOKSHAREZ_PRODUCT_VISION.md) | Why the product exists, who it's for, the core capture loop |
| [BOOKSHAREZ_ARCHITECTURE.md](BOOKSHAREZ_ARCHITECTURE.md) | The full target design in phases, with what's built so far |
| [PHASE_1_MVP_SPEC.md](PHASE_1_MVP_SPEC.md) | What is in scope now; wins any conflict about current scope |

## Status and planning

| Doc | What it is |
| --- | --- |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Current status and the launch list |
| [IMPROVEMENT_PLAN.md](IMPROVEMENT_PLAN.md) | Longer roadmap, with a December progress check at the top |
| [GRADUATION_CRITERIA.md](GRADUATION_CRITERIA.md) | When to move the front end to Next.js |
| [PHASE_1_OPERATIONS.md](PHASE_1_OPERATIONS.md) | Launch and operations plan (provisional; launch location is an open decision) |

## Features and systems

| Doc | What it is | Status |
| --- | --- | --- |
| [SEARCH_SYSTEMS.md](SEARCH_SYSTEMS.md) | The two kinds of search: seller ISBN lookup vs buyer browse | Current |
| [ISBN_LOOKUP_DESIGN.md](ISBN_LOOKUP_DESIGN.md) | The `isbn-lookup` Edge Function | Shipped; ISBNdb optional |
| [ISBNdb_API.md](ISBNdb_API.md) | ISBNdb API reference | Not in use (optional) |
| [HARDCOVER_INTEGRATION.md](HARDCOVER_INTEGRATION.md) | What Hardcover can and can't do for us | Tier 1 live |
| [VISION_OCR_FEATURE.md](VISION_OCR_FEATURE.md) | Reading covers with Gemini | Shipped |
| [SHELF_PHOTO_CAPTURE.md](SHELF_PHOTO_CAPTURE.md) | Many books from one shelf photo | Shipped |
| [ERROR_HANDLING_PATTERNS.md](ERROR_HANDLING_PATTERNS.md) | How API failures fall back | Current |
| [SECURITY_CHECKLIST.md](SECURITY_CHECKLIST.md) | Security requirements, with a status snapshot at the top | Partly done |
| [env.example](env.example) | Every secret the project expects, by phase | Current |

## History

[history/](history/) holds documents that describe the project as it was at an earlier date. They are kept for the record and are not authoritative: the June 2026 project review and gap analysis, the July batch-scanner audit, and the first vision draft.
