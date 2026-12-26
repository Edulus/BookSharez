# The BookSharez User Story

**Date:** December 26, 2026 (told by Edward)
**Status:** The experience we are designing toward. Not a build order: anything
new here still needs Edward's go-ahead. Site design should flow from this story.

## 1. The problem

"I have so many books. Some are still in boxes from past moves. I can't just
give them away, they're precious to me." Used bookstores are mostly gone, and
listing books one by one on eBay, then packing and posting them, is too much work.

The ceiling opens and an angel comes down: "Have you heard of BookSharez? It
solves your problem." In awe: "No, tell me more."

*Possible first line for the homepage, not decided:* "Scan your books with your
phone, and BookSharez lists them for you, on eBay or to fellow readers. No
typing, no hassle."

## 2. The first book, before any sign-up

1. Take out your phone and open BookSharez (the website; later an app).
2. Pick any book and tap **Scan a book**: cover or barcode.
3. Tap **Add to bookshelf**.
4. "You've just added your first book! Create an account to keep building."

The reward comes before the friction. The first book must still be there after
signing up.

## 3. Scan, scan, scan

Keep scanning, one book after another. Then: "You've added 21 books. Have a look
at your bookshelf." The shelf shows a card for each book, with a **Sell** button.

## 4. Choosing what to sell

1. Tap **Sell**. We ask only for what eBay needs and we don't know yet, mainly
   the condition.
2. We suggest a price from real prices ([ToDo.md](../ToDo.md)).
3. We don't list books under $10 for them, and say why: we only take 20%, so it
   isn't worth the trouble. Show what the seller will take home. The book can
   stay on the shelf.
4. "What else do you want to sell?" Books are gathered and sent as one batch.

## 5. "Wow, this is really happening"

A big **List them** button, then progress, one book at a time. They look on eBay,
and there they are, sold by the BookSharez account.

## 6. It sells

- The buyer pays the postage. We make the label, and the member prints it, packs
  the book and posts it.
- We suggest a padded bubble mailer. Free USPS boxes are for Priority Mail, not
  Media Mail. A link to a cheaper bulk pack could be an affiliate link.
- Members who don't act like good sellers can no longer sell through us, but
  they keep their bookshelf.

## 7. Milestones

- After $100 of sales, we send 10 bubble mailers free. *(Heard on a voice call:
  confirm $100 or 100 sales, and how many mailers.)*
- **Top seller this week**, using chosen names, only for members who opt in.

## 8. The ending: cash out, or keep it going

- **Cash out**, or
- **Watch your balance grow** and spend it on other members' books.

A member browsing someone's bookshelf sees a book they want and sends a message
through BookSharez: "Can I have that book?" It costs less, because there is no
eBay fee.

## What exists today

| Part of the story | Today |
|---|---|
| Scan by cover or barcode, or type the ISBN | Yes |
| Scan a whole shelf from one photo | Built, but its button is hidden until single-book scanning is finished |
| First scan without an account | No, sign-up comes first |
| Add to bookshelf, sell from the shelf | Yes |
| Suggested price | An AI estimate, not real prices |
| $10 minimum, take-home amount, selling in a batch | No |
| Listing on eBay from our account | Practice test only, not yet run |
| Labels, payouts, balance, milestones | No |
| Message a member about a book | Only for books marked for sale ("I'm interested") |

## To settle before building

1. **A book on eBay that a member also wants (Edward, Dec 26).** Take the eBay
   listing down first, then sell directly. eBay lets sellers
   [end a fixed-price listing at any time](https://www.ebay.com/help/selling/listings/creating-managing-listings/cancelling-listing?id=4146),
   and our Sandbox code can already do it.
   - **The seller gets a notification** when a member asks (Edward, Dec 26).
     Today "I'm interested" puts the note under My Bookshelf, Notifications, so
     they only see it when they visit. To add: an email alert (Edward said
     yes, Dec 26), and Accept and Decline buttons.
   - Take it down when the **owner accepts**, not when someone taps "I'm
     interested". Otherwise anyone could pull books off eBay without buying.
   - Check with eBay first that it hasn't just sold there. If it has, eBay wins.
   - **Money (proposed):** don't wait for the payment to finish before taking it
     down, or the book can sell twice. While members pay each other directly,
     accepting takes it down and the buyer gets a short deadline, after which it
     goes back on eBay. Once BookSharez takes payments: hold the money on the
     buyer's card, take the book off eBay, then charge. If it just sold on eBay,
     release the hold.
   - eBay
     [bans moving its buyers off eBay](https://www.ebay.com/help/policies/payment-policies/offers-buy-sell-outside-ebay-policy?id=4272),
     so never steer them to us. Ask eBay whether showing the same book on both
     sites, and ending listings this way, is fine for our account.
2. **Holding a balance.** Members' money that can be spent or cashed out may fall
   under money-handling rules as well as tax. Ask an accountant or lawyer first.
   Credit for spending only, or paying out each sale, may be simpler.
3. **What BookSharez earns on a direct sale.** The 20% covers eBay sales only.
4. **Everyone shares one eBay rating.** One late parcel hurts all sellers, so
   set posting deadlines and tracking from the first day.
5. **Scanning without an account** costs us money for each AI cover read, so it
   needs a limit. Barcodes are cheaper.

Costs, commission and eBay's rules: [EBAY_INTEGRATION_PLAN.md](EBAY_INTEGRATION_PLAN.md).
On its estimate, a $10 book sold in the US leaves the member about $5.34.
