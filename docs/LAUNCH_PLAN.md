# Launch Work Plan

**Agreed:** December 26, 2026 (Edward). This is the current order of work.
The experience behind it: [USER_STORY.md](USER_STORY.md).

**First release:** scan your books into an online bookshelf, download the list,
and sell to other members. **eBay selling is the second release.**

## Release 1: launch

### Finish what is open

- [ ] Redeploy `book-enrichment`, then run the cleanup SQL ([ToDo.md](../ToDo.md) items 24 and 25)

### Build

- [ ] **1. New front page:** one big Scan button, plus Buy and Sell.
- [ ] **2. First scan before sign-up.** The first book is kept and is on the shelf after signing up.
- [ ] **3. A limit on scans per person**, and a tighter one for visitors without an account. Must ship with or before item 2, because each AI cover read costs money.
- [ ] **4. Emails to sellers** when a member asks for their book, with Accept and Decline. Needs booksharez.com and an email-sending service.
- [ ] **5. More ways to log in** (below).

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

## Release 2: eBay selling

Batch listing from our account, labels, payouts and tax records. Starts with
the one-book Sandbox test and eBay's written OK to sell members' books.
Plan: [EBAY_INTEGRATION_PLAN.md](EBAY_INTEGRATION_PLAN.md).

## Later

Suggested prices from eBay and AbeBooks, member balance, milestones, phone apps.
