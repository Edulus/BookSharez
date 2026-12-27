// ─── Book object contract §6A (extracted from main.js July 4 — plan §5.2) ──
// One normalizer, one renderer. See docs/BOOKSHAREZ_ARCHITECTURE.md §6A.
// Never hand-build a `.book-card` or duplicate book markup elsewhere — add a
// data point by extending the Book/BookContext shape and these renderers.
//
// This module owns rendering only; it has no page-navigation logic of its
// own. Click handlers need to call back into main.js (view a listing, browse
// a book, search by author, buy), so main.js registers those via
// initBookRender(actions) once at startup — this keeps the dependency
// one-directional (book-render.js never imports main.js) instead of circular.

import { escapeHTML } from "./dom-utils.js";

// A generic book glyph, not a photo of any real book — the previous fallback
// (an Unsplash lifestyle photo that happened to depict a specific real book,
// "milk and honey") misread as "this is the cover" for unrelated listings.
// Inline SVG: no network dependency, scales via the img tag like any cover.
// The sole shared constant (§6A) — main.js/scanner.js import this rather
// than keeping their own differently-cropped copies of the old photo URL.
export const FALLBACK_COVER = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400">' +
    '<rect width="300" height="400" fill="#f0f0f0"/>' +
    '<rect x="90" y="110" width="120" height="180" rx="6" fill="#dcdcdc"/>' +
    '<rect x="90" y="110" width="18" height="180" rx="6" fill="#c8c8c8"/>' +
    '<line x1="130" y1="150" x2="190" y2="150" stroke="#b7b7b7" stroke-width="6" stroke-linecap="round"/>' +
    '<line x1="130" y1="175" x2="190" y2="175" stroke="#b7b7b7" stroke-width="6" stroke-linecap="round"/>' +
    '<line x1="130" y1="200" x2="190" y2="200" stroke="#b7b7b7" stroke-width="6" stroke-linecap="round"/>' +
  "</svg>"
)}`;

const DRAWN_COVER_COLORS = ["#4a5bc4", "#7a4b9d", "#2f6f73", "#9a4b3c", "#4d6a3a", "#5b5470"];

// Split text into at most `max` lines of about `width` characters.
function _wrapLines(text, width, max) {
  const lines = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    for (let rest = Array.from(word); rest.length; rest = rest.slice(width)) {
      const part = rest.slice(0, width).join("");
      const last = lines[lines.length - 1];
      if (last !== undefined && Array.from(last).length + part.length < width) lines[lines.length - 1] += " " + part;
      else lines.push(part);
    }
  }
  if (lines.length > max) lines.splice(max - 1, lines.length, lines[max - 1] + "…");
  return lines;
}

// A plain cover showing the book's title and author, for books whose real
// cover nobody has. Clearly drawn, so it can't be mistaken for the real one.
export function drawnCover(title, author) {
  const name = String(title || "").trim();
  if (!name) return FALLBACK_COVER;
  const text = (lines, size, y, weight) => lines.map((line, i) =>
    `<text x="150" y="${y + i * size * 1.25}" font-size="${size}" font-weight="${weight}">${escapeHTML(line)}</text>`).join("");
  const color = DRAWN_COVER_COLORS[Array.from(name).reduce((sum, c) => sum + c.codePointAt(0), 0) % DRAWN_COVER_COLORS.length];
  const by = _wrapLines(String(author || ""), 24, 2);
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="300" height="400">' +
    `<rect width="300" height="400" fill="${color}"/>` +
    '<rect x="16" y="16" width="268" height="368" fill="none" stroke="#fff" stroke-opacity="0.6" stroke-width="2"/>' +
    '<g fill="#fff" text-anchor="middle" font-family="Georgia, serif">' +
    text(_wrapLines(name, 15, 6), 30, 85, 700) + text(by, 18, 350 - (by.length - 1) * 22, 400) +
    "</g></svg>";
  try {
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  } catch {
    return FALLBACK_COVER; // broken characters in the title
  }
}

// isbn-lookup marks a cover it borrowed because the book's own edition has none.
export const isBorrowedCover = (url) => /#other-edition$/.test(url || "");

// Show a cover, falling back to a drawn one if there is none or it won't load.
// css/style.css adds "Cover from another edition" to a borrowed one.
export function setCoverImage(img, url, title, author) {
  const label = (borrowed) => img.parentElement?.toggleAttribute("data-other-edition", borrowed);
  img.onerror = () => { img.onerror = null; label(false); img.src = drawnCover(title, author); };
  label(isBorrowedCover(url));
  img.src = url || drawnCover(title, author);
}

let _actions = {
  viewListing: () => {},
  browseBookById: () => {},
  viewExternalBook: () => {},
  searchByAuthor: () => {},
  haveBook: () => {},
  wantBook: () => {},
  openCoverLightbox: () => {},
};

export function initBookRender(actions) {
  _actions = { ..._actions, ...actions };
}

export function formatCondition(condition) {
  const conditions = {
    like_new: "Like New",
    very_good: "Very Good",
    good: "Good",
    fair: "Fair",
    poor: "Poor",
  };
  return conditions[condition] || condition;
}

// Accepts a listings row (with books join), a plain books row, or an external
// API result and returns the canonical Book shape.
export function normalizeBook(raw) {
  const b = raw.books || raw;
  const ratingVal = b.hc_rating != null ? Number(b.hc_rating) : (raw.rating != null ? Number(raw.rating) : null);
  const countVal = b.hc_rating_count != null ? Number(b.hc_rating_count) : (raw.ratingCount != null ? Number(raw.ratingCount) : null);
  return {
    bookId: b.id || null,
    isbn:   b.isbn      || raw.isbn  || null,
    title:  b.title     || raw.title || "",
    author: b.author    || raw.author || "",
    coverUrl: b.cover_url || b.cover || raw.cover_url || raw.cover || raw.image || null,
    year:   b.year || raw.year || null,
    rating: Number.isFinite(ratingVal) && ratingVal > 0 ? ratingVal : null,
    ratingCount: Number.isFinite(countVal) && countVal > 0 ? countVal : null,
    hardcoverSlug: b.hc_slug || raw.slug || null,
  };
}

function _formatRatingHtml(rating, count, slug) {
  if (!(rating > 0)) return "";
  const score = rating.toFixed(1);
  let countStr = "";
  if (count >= 1000) countStr = ` (${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k)`;
  else if (count > 0) countStr = ` (${count})`;
  const inner = `<span class="book-rating-star" aria-hidden="true">★</span> ${score}${countStr}`;
  if (slug) {
    const href = `https://hardcover.app/books/${encodeURIComponent(slug)}`;
    return `<a class="book-rating book-rating-link" href="${href}" target="_blank" rel="noopener noreferrer" title="Hardcover Rating">${inner}</a>`;
  }
  return `<p class="book-rating" title="Hardcover Rating">${inner}</p>`;
}

// Returns a DOM element (tile/thumb) or populates the fixed detail DOM (full).
export function renderBook(book, context, density) {
  if (density === "thumb") return _renderThumb(book, context);
  if (density === "full")  { _renderFull(book, context); return null; }
  return _renderTile(book, context);
}

// Universal Book-object invariant: every compact/standard rendering navigates
// to the canonical book page. Listing actions remain explicit child controls.
function _bookPageAction(book, context) {
  if (context.isOfferTile && context.myListingId) return () => _actions.viewListing(context.myListingId);
  if (book.bookId) return () => _actions.browseBookById(book.bookId, book.title);
  if (book.isbn || book.title) return () => _actions.viewExternalBook(book);
  if (context.myListingId) return () => _actions.viewListing(context.myListingId);
  return null;
}

function _makeBookInteractive(element, book, context) {
  const action = _bookPageAction(book, context);
  if (!action) return;
  element.tabIndex = 0;
  element.setAttribute("role", "link");
  const label = (context.isOfferTile && context.myListingId)
    ? `View listing: ${book.title || "Untitled"}`
    : `View book: ${book.title || "Untitled"}`;
  element.setAttribute("aria-label", label);
  element.addEventListener("click", action);
  element.addEventListener("keydown", (event) => {
    if (event.target !== element) return; // a button or link inside the card
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      action();
    }
  });
}

const _bookKey = (book) => String(book.isbn || book.bookId || "");
const SHELF_NAMES = { have: "Books I Have", want: "Books I Want" };

function _setCardShelf(card, shelfType, entryId) {
  const btn = card.querySelector(`[data-action='${shelfType}-it']`);
  btn.classList.toggle("on-shelf", !!entryId);
  btn.setAttribute("aria-pressed", String(!!entryId));
  btn.dataset.entryId = entryId || "";
  const on = ["have", "want"].filter((type) => card.querySelector(`[data-action='${type}-it'].on-shelf`));
  card.querySelector(".book-shelf-status").textContent =
    on.length ? `✓ On your bookshelf: ${on.map((type) => SHELF_NAMES[type]).join(", ")}` : "";
}

// Show on every card of this book that it is on the member's bookshelf.
export function markOnShelf(book, shelfType, entryId) {
  const key = _bookKey(book);
  if (!key) return;
  document.querySelectorAll(".book-card").forEach((card) => {
    if (card.dataset.book === key) _setCardShelf(card, shelfType, entryId);
  });
}

// Take the mark off again: for one shelf entry, or for all when logging out.
export function unmarkOnShelf(entryId) {
  document.querySelectorAll(".book-card .on-shelf").forEach((btn) => {
    if (!entryId || btn.dataset.entryId === String(entryId)) {
      _setCardShelf(btn.closest(".book-card"), btn.dataset.action.replace("-it", ""), null);
    }
  });
}

// "On PaulG's bookshelf", linked to that shelf. Cards start without the name
// and main.js fills it in.
export function bookshelfLink(userId, username) {
  const text = `On <span class="book-seller-name">${escapeHTML(username || "a BookSharez reader")}</span>'s bookshelf`;
  return userId ? `<a class="bookshelf-link" href="#/profile/${encodeURIComponent(userId)}">${text}</a>` : text;
}

function _renderTile(book, context) {
  const card = document.createElement("div");
  card.className = "book-card";
  // main.js fills in the seller's name, and their photo when this edition has
  // no cover of its own.
  if (context.myListingId) card.dataset.listingId = context.myListingId;
  if (context.sellerId) card.dataset.sellerId = context.sellerId;
  card.dataset.book = _bookKey(book);
  if (!book.coverUrl || isBorrowedCover(book.coverUrl)) card.dataset.noCover = "";

  _makeBookInteractive(card, book, context);

  let badgeHtml = "";
  if (context.isListedLocally === false) {
    badgeHtml = `<div class="book-condition" style="background:rgba(108,117,125,0.85);">Not listed locally</div>`;
  }

  let conditionHtml = "";
  if (context.condition) {
    conditionHtml = `<p class="book-condition-text">Condition: <strong>${escapeHTML(formatCondition(context.condition))}</strong></p>`;
  }

  let footerHtml = "";
  if (context.price != null) {
    footerHtml = `
      <div class="book-footer">
        <span class="book-price">$${Number(context.price).toFixed(2)}</span>
      </div>`;
  } else if (context.showSearchActions) {
    footerHtml = `
      <div class="book-footer">
        <span class="book-price" style="font-size:0.95rem;color:#667eea;">Not listed by members</span>
      </div>`;
  } else if (context.isListedLocally === false) {
    footerHtml = `
      <div class="book-footer" style="margin-bottom:0.5rem;">
        <span class="book-price" style="font-size:1rem;color:#667eea;">Be the first to list this!</span>
      </div>`;
  }

  footerHtml += `
    <div class="book-card-actions">
      <button type="button" class="btn btn-pill-have" data-action="have-it">
        <i class="fas fa-book"></i> HAVE IT
      </button>
      <button type="button" class="btn btn-pill-want" data-action="want-it">
        <i class="fas fa-heart"></i> WANT IT
      </button>
    </div>
    <p class="book-shelf-status" role="status"></p>`;

  let sellerHtml = "";
  if (context.myListingId && !context.onOwnerShelf) {
    sellerHtml = `<p class="book-seller"><i class="fas fa-book-open" aria-hidden="true"></i> ${bookshelfLink(context.sellerId)}</p>`;
  }

  const yearSpan = (context.isListedLocally === false && book.year)
    ? ` <span style="color:#aaa;font-size:0.85em;">(${escapeHTML(book.year)})</span>`
    : "";

  card.innerHTML = `
    <div class="book-image">
      <img alt="${escapeHTML(book.title)}" loading="lazy">
      ${badgeHtml}
    </div>
    <div class="book-info">
      <h3 class="book-title">${escapeHTML(book.title)}</h3>
      <p class="book-author">by <span class="author-link">${escapeHTML(book.author || "")}</span>${yearSpan}</p>
      ${_formatRatingHtml(book.rating, book.ratingCount, book.hardcoverSlug)}
      ${conditionHtml}
      ${footerHtml}
      ${sellerHtml}
    </div>
  `;

  setCoverImage(card.querySelector(".book-image img"), book.coverUrl, book.title, book.author);

  if (book.author) {
    const span = card.querySelector(".author-link");
    if (span) span.addEventListener("click", (e) => { e.stopPropagation(); _actions.searchByAuthor(book.author); });
  }
  // The bookshelf link opens the shelf, not the book the card is about.
  const shelfLink = card.querySelector(".bookshelf-link");
  if (shelfLink) shelfLink.addEventListener("click", (e) => e.stopPropagation());
  const ratingLink = card.querySelector(".book-rating-link");
  if (ratingLink) ratingLink.addEventListener("click", (e) => { e.stopPropagation(); });
  // Have it / Want it never open the book page, even on a near miss.
  card.querySelector(".book-card-actions").addEventListener("click", (e) => e.stopPropagation());
  card.querySelector("[data-action='have-it']").addEventListener("click", () => _actions.haveBook(book, context));
  card.querySelector("[data-action='want-it']").addEventListener("click", () => _actions.wantBook(book, context));

  return card;
}

function _renderThumb(book, context) {
  const item = document.createElement("div");
  item.className = "book-thumb";
  item.style.cssText = "text-align:center;width:90px;cursor:pointer;";
  item.title = book.title || "";

  const imgWrapper = document.createElement("div");
  imgWrapper.style.cssText = "position:relative;width:80px;height:110px;margin:0 auto;";

  const img = document.createElement("img");
  img.loading = "lazy";
  img.alt = book.title || "";
  img.style.cssText =
    "width:80px;height:110px;object-fit:contain;background:#f5f5f5;" +
    "border-radius:8px;box-shadow:0 3px 8px rgba(0,0,0,0.12);display:block;";
  setCoverImage(img, book.coverUrl, book.title, book.author);
  imgWrapper.appendChild(img);

  if (context.isForSale) {
    const badge = document.createElement("div");
    badge.textContent = "For Sale";
    badge.style.cssText =
      "position:absolute;top:4px;right:4px;background:rgba(102,126,234,0.92);" +
      "color:#fff;font-size:0.6rem;font-weight:700;padding:2px 5px;" +
      "border-radius:4px;line-height:1.3;white-space:nowrap;";
    imgWrapper.appendChild(badge);
  }

  const titleEl = document.createElement("p");
  titleEl.style.cssText =
    "font-size:0.75rem;margin:0.4rem 0 0;color:#333;overflow:hidden;" +
    "text-overflow:ellipsis;white-space:nowrap;max-width:90px;";
  titleEl.textContent = book.title || "";

  item.appendChild(imgWrapper);
  item.appendChild(titleEl);
  _makeBookInteractive(item, book, context);
  return item;
}

// The large cover on both detail pages. `url` is the catalog cover, or the
// seller's own photo when the catalog has none.
export function setDetailCover(book, url = book.coverUrl) {
  const cover = document.getElementById("detailCover");
  const open = () => _actions.openCoverLightbox(url, book.title);
  setCoverImage(cover, url, book.title, book.author);
  cover.classList.toggle("cover-zoomable", Boolean(url));
  cover.tabIndex = url ? 0 : -1;
  cover.setAttribute("role", url ? "button" : "img");
  cover.setAttribute("aria-label", url ? `Enlarge cover for ${book.title || "this book"}` : "Book cover unavailable");
  cover.title = url ? "Click to enlarge cover" : "";
  cover.onclick = url ? open : null;
  cover.onkeydown = url ? (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  } : null;
}

function _renderFull(book, context) {
  setDetailCover(book);
  document.getElementById("detailTitle").textContent = book.title || "Untitled";

  const authorEl = document.getElementById("detailAuthor");
  authorEl.textContent = "";
  if (book.author) {
    authorEl.appendChild(document.createTextNode("by "));
    const span = document.createElement("span");
    span.className = "author-link";
    span.textContent = book.author;
    span.addEventListener("click", () => _actions.searchByAuthor(book.author));
    authorEl.appendChild(span);
  }

  document.getElementById("detailIsbn").textContent = book.isbn ? "ISBN: " + book.isbn : "";
  document.getElementById("detailCondition").textContent = formatCondition(context.condition || "");
  document.getElementById("detailPrice").textContent =
    context.price != null ? "$" + Number(context.price).toFixed(2) : "";
  document.getElementById("detailDescription").textContent =
    context.description || "No description provided.";

  const wantEl = document.getElementById("detailWantCount");
  if (wantEl) wantEl.textContent = "";

  // Listing path: hide the book-page sections (community offers + Add to Shelf
  // + affiliates) and restore the discussion section (the book page hides it).
  const offers = document.getElementById("detailOffers");
  if (offers) offers.style.display = "none";
  const externalActions = document.getElementById("detailExternalActions");
  if (externalActions) externalActions.style.display = "none";
  const discussion = document.getElementById("detailDiscussion");
  if (discussion) discussion.style.display = "";
}
