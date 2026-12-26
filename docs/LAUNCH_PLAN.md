# Launch Work Plan

**Agreed:** December 26, 2026 (Edward). This is the current order of work.
The experience behind it: [USER_STORY.md](USER_STORY.md).

**First release:** scan your books into an online bookshelf, download the list,
sell to other members, and get a file that helps you list on **your own** eBay
account. **BookSharez as the eBay seller, taking a cut, is the second release.**

## Release 1: the beta

In the beta BookSharez never sells a book, holds money or takes a cut. Members
are the sellers, here and on eBay, which leaves most of the legal and tax
questions for release 2. The terms of use and privacy policy still matter.

### Finish what is open

- [x] Redeploy `book-enrichment`, then clear the wrong book details ([ToDo.md](../ToDo.md) items 24 and 25)

### Build

- [ ] **1. New front page:** one big Scan button, plus Buy and Sell.
- [ ] **2. First scan before sign-up.** The first book is kept and is on the shelf after signing up.
- [ ] **3. A limit on scans per person**, and a tighter one for visitors without an account. Must ship with or before item 2, because each AI cover read costs money.
- [ ] **4. Emails to sellers** when a member asks for their book, with Accept and Decline. Needs booksharez.com and an email-sending service.
- [ ] **5. More ways to log in** (below).
- [ ] **6. A file for eBay** (below).
- [ ] **7. Messages between members** (Edward, Dec 26). Today a comment on a book's page is public and nobody is told about a reply, and "I'm interested" is a single note with no way to answer.
  - A private conversation between two members, started from a book, a comment or someone's bookshelf.
  - A notification for each new message, and for replies to a comment. An email too, once item 4 is ready.
  - Block and Report from the first day, and a limit on messages from new accounts, to stop spam.
  - Say plainly in the privacy policy who can read messages.
- [ ] **8. Every book for sale says whose bookshelf it is on.** Most members have no username yet, so there is no name to show. Proposed: choose a username before listing.

### Set up

- [ ] **Point booksharez.com at the site.** Do this first: the login services, the email service and eBay all get given our address.
- [ ] Daily database backups (paid Supabase plan).
- [ ] Email confirmation for new accounts.
- [ ] Test the whole path on a phone, with two accounts.

## Logins

Google and email already work. The code for each new button is small; most of
the work is registering BookSharez with each company.

| Login | Decision | What it needs |
|---|---|---|
| Microsoft | Add, instead of Apple for now | An app registration with Microsoft. Its secret expires and must be renewed |
| Facebook | Add | A Facebook app, and a [way to request data deletion](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback). Meta may also want to review the app or verify the business: check |
| X (Twitter) | Add | An X developer app ([Supabase guide](https://supabase.com/docs/guides/auth/social-login/auth-twitter)). Some X accounts have no email. Sources disagree on whether it is free: check first |
| Apple | Skipped for now | A paid Apple developer account, and a [new secret every 6 months](https://supabase.com/docs/guides/auth/social-login/auth-apple) for websites. Look again before an iPhone app: App Store rules may call for it |

- Keys go in the Supabase dashboard only, never in this repo.
- Update [privacy.html](../privacy.html) with each login added. It names only Google today.
- Check that someone who joined with Google, then uses another login with the same email, gets the same bookshelf.
- A member without an email cannot get seller emails, so ask for one.

## The eBay file (Edward, Dec 26)

Tick books on the shelf, download a CSV, upload it in eBay's Seller Hub, and
they arrive as **drafts** in the member's own account. They check each one and
press List.

- Our Dec 22 tests: eBay accepted the file. Title, price, quantity and
  description came through. The ISBN was ignored in the UPC column, and most
  condition words came up blank.
- **Do first:** find out whether extra columns for author, title, language and
  ISBN work (test file 3). If not, members fill those in for every book, which
  may be too much work to be worth offering.
- **Photos:** the file has a column for a photo link, so a cover from Open
  Library can go in. eBay normally bans stock photos for used items, but its
  [photo tips](https://export.ebay.com/en/sell-even-more/how-to-sell-more/how-optimize-your-listings/photo-tips)
  make an exception for books when using **eBay's catalog** pictures. Whether an
  Open Library cover counts is not confirmed. Ask for a real photo as well.
- eBay deletes unfinished drafts after 75 days. Tell members.
- If a book sells on eBay, the member must mark it sold here. Remind them.

## Release 2: BookSharez sells on eBay

BookSharez is the seller and keeps 20%. Batch listing from our account, labels, payouts and tax records. Starts with
the one-book Sandbox test and eBay's written OK to sell members' books.
Plan: [EBAY_INTEGRATION_PLAN.md](EBAY_INTEGRATION_PLAN.md).

## Later

Suggested prices from eBay and AbeBooks, member balance, milestones, phone apps.
