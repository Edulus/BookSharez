// BookSharez app entry (ES module). Module split in progress — plan §5.2:
// js/router.js (hash routing), js/api-lookup.js (external book lookups),
// js/dom-utils.js (escapeHTML), js/book-render.js (the §6A contract), and
// js/scanner.js (barcode/cover scanner + loop metrics) are extracted;
// everything else still lives here and moves out over time.
// Functions referenced from HTML (inline onclick / generated markup) are
// attached to window at the bottom of this file — see the export block.
import { initRouter, setRoute, applyInitialRoute } from "./router.js";
import {
  isPlaceholderTitle,
  lookupViaEdgeFunction,
  lookupOpenLibrary,
  lookupGoogleBooks,
  isbn10to13Client,
  searchBooksAPI,
} from "./api-lookup.js?v=20261226d";
import { escapeHTML } from "./dom-utils.js";
import { downloadShelfCsv } from "./shelf-export.js?v=20261226d";
import { showToast, confirmAction, promptValue } from "./ui-feedback.js";
import {
  FALLBACK_COVER,
  bookshelfLink,
  markOnShelf,
  unmarkOnShelf,
  isBorrowedCover,
  initBookRender,
  formatCondition,
  normalizeBook,
  renderBook,
  setCoverImage,
  setDetailCover,
} from "./book-render.js?v=20261226d";
import {
  initScanner,
  loopListingCreated,
  loopListingCancelled,
  openBookScanner, openBarcodeScanner, startLiveCamera, showIsbnEntry, scanFromPhoto,
  scanCoverPhoto, retryWithVision, addScannedBook, addScannedBookAndList,
  scanShelfPhoto, addSelectedShelfBooks,
  scannerReset, closeBarcodeScanner, scannerManualLookup, scannerIsbnTyped, scannerManualFromFound, loopMetricsSummary,
  _compressAndEncode, _callVisionExtract,
} from "./scanner.js?v=20261226d";

let isLoggedIn = false;
let currentUser = null;
let currentUserId = null;

// Phase 2 state
let myShelfHave = [];
let myShelfWant = [];
let currentListingShelfEntryId = null;
let currentListingBookId = null; // canonical books.id when the sell modal was pre-filled from a known catalog row
let currentProfileUserId = null;
let currentProfileIsFollowed = false;

// Hash routing lives in js/router.js; page functions are handed to it here.
// External-search books (no catalog id) are deliberately unrouted: their page
// is built from an in-memory object a URL can't reconstruct.
initRouter({
  home: () => showBuyBooks(),
  listing: (id) => viewListing(id),
  book: (id) => browseBookById(id),
  profile: (id) => viewProfile(id),
  members: () => showMembers(),
  communityShelf: (type) => showCommunityShelfPage(type),
  selling: () => showSellingPage(),
  dashboard: (tab) => showDashboard(tab),
});

const PAGE_IDS = [
  "homepage",
  "dashboard",
  "bookDetail",
  "profilePage",
  "membersPage",
  "communityShelfPage",
];

// Single source of truth for top-level page visibility so no stale page
// (e.g. #membersPage or #communityShelfPage) can remain stacked beneath another.
function _showOnlyPage(pageId) {
  PAGE_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.style.display = id === pageId ? "block" : "none";
  });
}

// book-render.js renders tiles/thumbs/the detail page but has no page-nav
// logic of its own; wire its click handlers back into this file's functions.
initBookRender({
  viewListing: (id) => viewListing(id),
  browseBookById: (id, title) => browseBookById(id, title),
  viewExternalBook: (book) => viewExternalBook(book),
  searchByAuthor: (author) => searchByAuthor(author),
  haveBook: (book, context) => haveBookFromCard(book, context),
  wantBook: (book, context) => wantBookFromCard(book, context),
  openCoverLightbox: (src, title) => openCoverLightbox(src, title),
});

let coverLightboxReturnFocus = null;
let coverLightboxScale = 1;

function setCoverLightboxZoom(scale, originX = 50, originY = 50) {
  const image = document.getElementById("coverLightboxImage");
  coverLightboxScale = Math.min(5, Math.max(1, scale));
  image.style.transformOrigin = `${originX}% ${originY}%`;
  image.style.transform = `scale(${coverLightboxScale})`;
  image.classList.toggle("is-zoomed", coverLightboxScale > 1);
  document.getElementById("coverLightboxZoom").textContent =
    `${Math.round(coverLightboxScale * 100)}%`;
}

function handleCoverLightboxWheel(event) {
  event.preventDefault();
  const image = event.currentTarget;
  const rect = image.getBoundingClientRect();
  const originX = ((event.clientX - rect.left) / rect.width) * 100;
  const originY = ((event.clientY - rect.top) / rect.height) * 100;
  const step = event.deltaY < 0 ? 0.25 : -0.25;
  setCoverLightboxZoom(coverLightboxScale + step, originX, originY);
}

// Request the largest version exposed by common cover providers. If that URL
// fails, the lightbox falls back to the exact cover already shown on the page.
function highResolutionCoverUrl(src) {
  if (!src) return "";
  if (/books\.google\./i.test(src) || /googleusercontent\.com/i.test(src)) {
    try {
      const url = new URL(src, window.location.href);
      url.protocol = "https:";
      url.searchParams.set("zoom", "3");
      url.searchParams.delete("edge");
      return url.href;
    } catch {
      return src;
    }
  }
  if (/covers\.openlibrary\.org/i.test(src)) {
    return src.replace(/-[SM]\.(jpg|png)(#.*)?$/i, "-L.$1").replace(/^http:/, "https:");
  }
  return src.replace(/^http:/, "https:");
}

function openCoverLightbox(src, title = "") {
  if (!src || src === FALLBACK_COVER) return;
  const lightbox = document.getElementById("coverLightbox");
  const image = document.getElementById("coverLightboxImage");
  const heading = document.getElementById("coverLightboxTitle");
  coverLightboxReturnFocus = document.activeElement;
  heading.textContent = title ? `Enlarged cover for ${title}` : "Enlarged book cover";
  image.alt = title ? `Cover of ${title}` : "Enlarged book cover";
  let triedFallback = false;
  image.onerror = () => {
    if (!triedFallback) {
      triedFallback = true;
      image.src = src;
    } else {
      image.onerror = null;
    }
  };
  image.src = highResolutionCoverUrl(src);
  setCoverLightboxZoom(1);
  lightbox.classList.add("is-open");
  lightbox.setAttribute("aria-hidden", "false");
  document.body.style.overflow = "hidden";
  document.getElementById("coverLightboxClose").focus();
}

function closeCoverLightbox() {
  const lightbox = document.getElementById("coverLightbox");
  if (!lightbox.classList.contains("is-open")) return;
  lightbox.classList.remove("is-open");
  lightbox.setAttribute("aria-hidden", "true");
  document.getElementById("coverLightboxImage").src = "";
  setCoverLightboxZoom(1);
  document.body.style.overflow = "";
  coverLightboxReturnFocus?.focus?.();
  coverLightboxReturnFocus = null;
}

// Tap, click, Enter or Space opens the full-size cover (hover enlarges it in CSS).
function makeCoverEnlargeable(imageId, getTitle) {
  const img = document.getElementById(imageId);
  const open = () => openCoverLightbox(img.getAttribute("src"), getTitle());
  img.classList.add("enlargeable-cover");
  img.tabIndex = 0;
  img.setAttribute("role", "button");
  img.setAttribute("aria-label", "Enlarge book cover");
  img.addEventListener("click", open);
  img.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
  });
}

// js/scanner.js drives the scanner modal itself; everything that crosses the
// module boundary — catalog writes, shelf refreshes, sell pre-fill, the
// compact search-result picker — is injected here (never imported back).
initScanner({
  ensureBook: (book) => ensureBook(book),
  loadShelfHave: () => loadShelfHave(),
  loadShelfWant: () => loadShelfWant(),
  lookupISBN: () => lookupISBN(),
  lookupShelfISBN: () => lookupShelfISBN(),
  renderBookSearchResults: (results, container, onSelect) =>
    renderBookSearchResults(results, container, onSelect),
  selectSellBook: (isbn, title, author, cover) => selectSellBook(isbn, title, author, cover),
  selectShelfBook: (isbn, title, author, cover) => selectShelfBook(isbn, title, author, cover),
  openSellModalPrefilled: (book, entryId, msg, bookId) =>
    _openSellModalPrefilled(book, entryId, msg, bookId),
  openManualShelfEntry: (book) => {
    showAddToShelfModal("have");
    if (book) {
      if (book.isbn) document.getElementById("shelfISBN").value = book.isbn;
      if (book.title && !String(book.title).startsWith("ISBN:")) {
        document.getElementById("shelfTitle").value = book.title;
      }
      if (book.author) document.getElementById("shelfAuthor").value = book.author;
    }
  },
});

// Initialize the app
document.addEventListener("DOMContentLoaded", function () {
  loadHomepageSections();
  loadCommunityStats();
  setupEventListeners();
  initAuth();
});

async function loadCommunityStats() {
  const [listingsRes, membersRes, shelfRes, titlesRes] = await Promise.all([
    supabaseClient.from("listings").select("*", { count: "exact", head: true }).eq("status", "active"),
    supabaseClient.from("profiles").select("*", { count: "exact", head: true }),
    supabaseClient.from("shelf_entries").select("*", { count: "exact", head: true }),
    supabaseClient.from("books").select("*", { count: "exact", head: true }),
  ]);
  const fmt = (n) => n != null ? n.toLocaleString() : "—";
  const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
  set("statListings",     fmt(listingsRes.count));
  set("statMembers",      fmt(membersRes.count));
  set("statShelfEntries", fmt(shelfRes.count));
  set("statTitles",       fmt(titlesRes.count));
}

// Setup event listeners
function setupEventListeners() {
  const coverLightboxImage = document.getElementById("coverLightboxImage");
  coverLightboxImage?.addEventListener("wheel", handleCoverLightboxWheel, { passive: false });
  // Phones have no wheel: a tap zooms in on that spot, another zooms out.
  coverLightboxImage?.addEventListener("click", (event) => {
    if (coverLightboxScale > 1) { setCoverLightboxZoom(1); return; }
    const rect = coverLightboxImage.getBoundingClientRect();
    setCoverLightboxZoom(2.5, ((event.clientX - rect.left) / rect.width) * 100, ((event.clientY - rect.top) / rect.height) * 100);
  });
  makeCoverEnlargeable("shelfCoverImg", () => document.getElementById("shelfTitle").value);
  makeCoverEnlargeable("sellCoverPreview", () => document.getElementById("sellSearchQuery").value);
  makeCoverEnlargeable("scannerBookCover", () => document.getElementById("scannerBookTitle").textContent);
  coverLightboxImage?.addEventListener("dblclick", () => setCoverLightboxZoom(1));
  document.getElementById("coverLightboxClose")?.addEventListener("click", closeCoverLightbox);
  document.getElementById("coverLightbox")?.addEventListener("click", (event) => {
    if (event.target.id === "coverLightbox") closeCoverLightbox();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeCoverLightbox();
  });
  // Login form
  document.getElementById("loginForm").addEventListener("submit", handleLogin);

  document.getElementById("nameBanner").addEventListener("submit", saveNameBanner);
  document.getElementById("nameBannerLater").addEventListener("click", dismissNameBanner);

  // Signup form
  document
    .getElementById("signupForm")
    .addEventListener("submit", handleSignup);

  // Sell form
  document
    .getElementById("sellForm")
    .addEventListener("submit", handleSellBook);

  // Add to shelf form
  document
    .getElementById("addToShelfForm")
    .addEventListener("submit", handleAddToShelf);

  // Profile settings form
  document
    .getElementById("profileSettingsForm")
    .addEventListener("submit", handleSaveProfile);

  // Content report form (§6.2)
  document
    .getElementById("reportForm")
    .addEventListener("submit", handleSubmitReport);

  document
    .getElementById("interestForm")
    .addEventListener("submit", handleSubmitInterest);

  // Password reset form (§6.5)
  document
    .getElementById("resetPasswordForm")
    .addEventListener("submit", handleResetPassword);

  // Search functionality
  document
    .getElementById("searchInput")
    .addEventListener("keypress", function (e) {
      if (e.key === "Enter") {
        searchBooks();
      }
    });

  // Close modals when clicking outside
  window.addEventListener("click", function (e) {
    if (e.target.classList.contains("modal")) {
      e.target.style.display = "none";
      if (e.target.id === "sellModal") _resetSellLinkage();
    }
    // Close the account dropdown menu on any click outside it (or its avatar button).
    const userMenu = document.getElementById("userMenuDropdown");
    const userMenuBtn = document.getElementById("userMenuBtn");
    if (
      userMenu &&
      userMenu.style.display !== "none" &&
      !userMenu.contains(e.target) &&
      (!userMenuBtn || !userMenuBtn.contains(e.target))
    ) {
      closeUserMenu();
    }
  });

  // Auto-suggest a price the moment a condition is picked, if the seller
  // hasn't typed one yet (vision: "accept or adjust the suggested price").
  // suggestPrice falls back silently to the local algorithm on any failure.
  document.getElementById("bookCondition").addEventListener("change", () => {
    const hasPrice = document.getElementById("bookPrice").value.trim() !== "";
    const hasTitle = document.getElementById("bookTitle").value.trim() !== "";
    if (!hasPrice && hasTitle) suggestPrice();
  });

  // Enter key on book search inputs
  document.getElementById("shelfSearchQuery").addEventListener("keypress", (e) => {
    if (e.key === "Enter") { e.preventDefault(); searchShelfBooks(); }
  });
  // A different ISBN means the cover shown is no longer this book's.
  document.getElementById("shelfISBN").addEventListener("input", hideShelfCoverPreview);
  document.getElementById("sellSearchQuery").addEventListener("keypress", (e) => {
    if (e.key === "Enter") { e.preventDefault(); searchSellBooks(); }
  });
}

// Load featured books
// --- Buyer-side browse/search (Supabase-backed, Phase 1) --------------------
// Reads ACTIVE listings joined to their book from Supabase (local DB only,
// never external sources) — see docs/SEARCH_SYSTEMS.md §2.

let myListings = []; // the logged-in user's own listings (My Shelf)
let pendingCover = { isbn: null, url: null }; // cover from the last ISBN lookup
let currentDetailId = null; // listing id shown on the book detail page

// Search results pagination
const SEARCH_PAGE_SIZE = 9;
let allSearchResults = []; // full merged result set (local + external)
let searchResultsLoaded = 0; // how many cards are currently rendered

// escapeHTML moved to js/dom-utils.js; normalizeBook / renderBook / the §6A
// contract renderers moved to js/book-render.js (imported at the top of this
// file).

function showGridMessage(message) {
  document.getElementById("booksGrid").innerHTML =
    '<p style="text-align:center;grid-column:1/-1;color:#666;">' +
    escapeHTML(message) +
    "</p>";
}

function renderListings(rows) {
  const booksGrid = document.getElementById("booksGrid");
  if (!rows || rows.length === 0) { showGridMessage("No books found."); return; }
  booksGrid.innerHTML = "";
  rows.forEach(row => {
    const book = normalizeBook(row);
    const context = { myListingId: row.id, sellerId: row.user_id, price: row.price, condition: row.condition, isListedLocally: true };
    booksGrid.appendChild(renderBook(book, context, "tile"));
  });
  fillListingCards(booksGrid);
}

// Fill in what listing cards need from other tables: the seller's name, and
// for books without a cover, the seller's first photo. Cards look fine before
// this finishes or if it fails. Returns the photo URLs by listing id.
async function fillListingCards(grid) {
  const cards = [...grid.querySelectorAll(".book-card[data-listing-id]:not([data-filled])")];
  cards.forEach((card) => { card.dataset.filled = ""; });
  const names = async () => {
    const ids = [...new Set(cards.map((card) => card.dataset.sellerId).filter(Boolean))];
    if (!ids.length) return;
    const { data } = await supabaseClient.from("profiles").select("id, username").in("id", ids);
    const byId = new Map((data || []).map((p) => [p.id, p.username]));
    cards.forEach((card) => {
      const name = byId.get(card.dataset.sellerId);
      const nameEl = card.querySelector(".book-seller-name");
      if (name && nameEl) nameEl.textContent = name;
    });
  };
  const photos = async () => {
    const bare = cards.filter((card) => "noCover" in card.dataset);
    if (!bare.length) return {};
    const urls = await firstListingPhotos(bare.map((card) => card.dataset.listingId));
    bare.forEach((card) => {
      const url = urls[card.dataset.listingId];
      const title = card.querySelector(".book-title").textContent;
      const author = card.querySelector(".author-link").textContent;
      if (url) setCoverImage(card.querySelector(".book-image img"), url, title, author);
    });
    return urls;
  };
  const [, urls] = await Promise.all([
    names().catch((e) => console.warn("Seller names failed:", e)),
    photos().catch((e) => console.warn("Seller photos failed:", e)),
  ]);
  return urls || {};
}

// listing id → short-lived link to that listing's first photo.
async function firstListingPhotos(listingIds) {
  const { data: rows } = await supabaseClient
    .from("listing_photos")
    .select("listing_id, photo_url, display_order")
    .in("listing_id", listingIds)
    .order("display_order", { ascending: true });
  const first = new Map();
  (rows || []).forEach((row) => { if (!first.has(row.listing_id)) first.set(row.listing_id, row.photo_url); });
  if (!first.size) return {};
  const { data: signed } = await supabaseClient.storage
    .from("listing-photos")
    .createSignedUrls([...first.values()], 3600);
  const urls = {};
  [...first.keys()].forEach((id, i) => { if (signed?.[i]?.signedUrl) urls[id] = signed[i].signedUrl; });
  return urls;
}

// Read the current browse controls (condition filter + sort).
function currentCondition() {
  const el = document.getElementById("conditionFilter");
  return el ? el.value : "all";
}
function currentSort() {
  const el = document.getElementById("sortSelect");
  return el ? el.value : "newest";
}

// Base query: active listings joined to their book, with the condition filter
// applied. Sort is added separately via applySort() (so search can compose it).
function baseListingsQuery() {
  let query = supabaseClient
    .from("listings")
    .select(
      "id, user_id, price, condition, created_at, books!inner(id, title, author, cover_url, isbn, hc_rating, hc_rating_count, hc_slug)"
    )
    .eq("status", "active");
  const condition = currentCondition();
  if (condition !== "all") query = query.eq("condition", condition);
  return query;
}

function applySort(query, sort) {
  if (sort === "price_asc") return query.order("price", { ascending: true });
  if (sort === "price_desc") return query.order("price", { ascending: false });
  return query.order("created_at", { ascending: false }); // newest (default)
}

// Re-run whichever view is active (browse or search) when a control changes.
function applyControls() {
  const term = document.getElementById("searchInput").value.trim();
  if (term) {
    searchBooks();
  } else {
    loadHomepageSections();
  }
}

// Show or hide the community want/have sections (hidden during search).
function setCommunityShelvesVisible(visible) {
  const display = visible ? "" : "none";
  const wrap = document.getElementById("communityShelvesSection");
  const want = document.getElementById("communityWantSection");
  const have = document.getElementById("communityHaveSection");
  if (wrap) wrap.style.display = display;
  if (want) want.style.display = display;
  if (have) have.style.display = display;
}

// Load active listings into the homepage grid.
async function loadFeaturedBooks() {
  const sectionTitle = document.getElementById("featuredTitle");
  if (sectionTitle) sectionTitle.innerHTML = 'Books Our Members<br /><span class="section-title-accent">Are Selling</span>';
  const sub = document.querySelector(".search-subtitle");
  if (sub) sub.remove();
  showGridMessage("Loading books…");
  setViewMoreBtn(false);
  setCommunityShelvesVisible(true);

  const { data, error } = await applySort(
    baseListingsQuery(),
    currentSort()
  ).limit(24);
  if (error) {
    console.error("Failed to load listings:", error);
    showGridMessage("Couldn't load books. Please try again.");
    return;
  }
  renderListings(data);
}

// Treat duplicate catalog rows as the same displayed work. Community grids are
// work-centric rather than edition-centric, so matching title + author wins
// even when two members scanned editions with different ISBNs.
function communityBookKey(entry) {
  const book = entry.books || {};
  const normalizeText = (value) => String(value || "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const title = normalizeText(book.title);
  const author = normalizeText(book.author);
  if (title && author) return `work:${title}|${author}`;

  // ISBN is the safest fallback when either half of the work identity is
  // missing. Last-resort title/id keys keep incomplete legacy rows stable.
  const isbn = String(book.isbn || "").replace(/[^0-9X]/gi, "").toUpperCase();
  if (isbn) return `isbn:${isbn}`;
  return title ? `title:${title}` : `id:${entry.book_id}`;
}

const COMMUNITY_PAGE_SIZE = 8;

// Load a community shelf section (want or have) with up to 8 deduplicated books.
async function loadCommunityShelfSection(shelfType, gridId) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">Loading…</p>';

  const { data, error } = await supabaseClient
    .from("shelf_entries")
    .select("book_id, books!inner(id, isbn, title, author, cover_url, hc_rating, hc_rating_count, hc_slug)")
    .eq("shelf_type", shelfType)
    .order("added_at", { ascending: false })
    .limit(54);

  if (error || !data || data.length === 0) {
    grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">None yet — be the first!</p>';
    return;
  }

  const seen = new Set();
  const unique = [];
  for (const entry of data) {
    const key = communityBookKey(entry);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(entry.books);
      if (unique.length >= COMMUNITY_PAGE_SIZE) break;
    }
  }

  grid.innerHTML = "";
  unique.forEach((bookRow) => {
    grid.appendChild(renderBook(normalizeBook(bookRow), {}, "tile"));
  });
}

// Load all three homepage sections.
function loadHomepageSections() {
  loadFeaturedBooks();
  loadCommunityShelfSection("want", "communityWantGrid");
  loadCommunityShelfSection("have", "communityHaveGrid");
}

// formatCondition moved to js/book-render.js (imported at the top of this file).

// Search: queries local DB listings AND Google Books in parallel.
// Local results (BookSharez sellers) appear first and are highlighted;
// API results fill the remainder. Results are paginated 6 at a time.
async function searchBooks() {
  const searchTerm = document.getElementById("searchInput").value.trim();
  const sectionTitle = document.getElementById("featuredTitle");

  if (!searchTerm) {
    loadHomepageSections();
    return;
  }

  setCommunityShelvesVisible(false);
  if (sectionTitle) sectionTitle.textContent = `Results for "${searchTerm}"`;
  showGridMessage("Searching…");
  setViewMoreBtn(false);

  // Run both in parallel; API failure is non-fatal.
  let apiBooks = [];
  let apiOk = true;
  const [localData] = await Promise.all([
    searchLocalListings(searchTerm),
    searchBooksAPI(searchTerm)
      .then((r) => { apiBooks = r; })
      .catch((e) => { console.error("Google Books search failed:", e); apiOk = false; }),
  ]);

  // Local results first.
  const localPairs = (localData || []).map(row => ({
    book: normalizeBook(row),
    context: { myListingId: row.id, sellerId: row.user_id, price: row.price, condition: row.condition, isListedLocally: true },
  }));

  // External: only books not already represented by a local listing.
  const localISBNs = new Set(localPairs.map(({ book }) => book.isbn).filter(Boolean));
  const externalPairs = apiBooks
    .filter(b => !localISBNs.has(b.isbn))
    .map(b => ({ book: normalizeBook(b), context: { isListedLocally: false } }));

  allSearchResults = [...localPairs, ...externalPairs];
  searchResultsLoaded = 0;

  // Update the section title with a source breakdown.
  const subtitle = localPairs.length > 0
    ? `${localPairs.length} on BookSharez · ${externalPairs.length} online`
    : externalPairs.length > 0
      ? `${externalPairs.length} results online`
      : "";
  const apiNote = !apiOk ? " (online sources unavailable)" : "";
  if (sectionTitle) {
    sectionTitle.textContent = `Results for "${searchTerm}"`;
    sectionTitle.nextElementSibling &&
    sectionTitle.nextElementSibling.classList.contains("search-subtitle")
      ? (sectionTitle.nextElementSibling.textContent = subtitle + apiNote)
      : (() => {
          const sub = document.createElement("p");
          sub.className = "search-subtitle";
          sub.style.cssText = "color:#888;font-size:0.9rem;margin:-0.75rem 0 1rem;";
          sub.textContent = subtitle + apiNote;
          sectionTitle.insertAdjacentElement("afterend", sub);
        })();
  }

  const grid = document.getElementById("booksGrid");
  grid.innerHTML = "";

  if (allSearchResults.length === 0) {
    showGridMessage("No books found.");
    return;
  }

  showNextSearchResults();

  const resultsSection = document.querySelector(".featured");
  if (resultsSection) {
    resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

// Query local DB for active listings matching title or author.
async function searchLocalListings(term) {
  const safe = term.replace(/[,()%*]/g, " ").trim();
  const pattern = `%${safe}%`;
  const { data } = await applySort(
    baseListingsQuery().or(`title.ilike.${pattern},author.ilike.${pattern}`, {
      referencedTable: "books",
    }),
    currentSort()
  ).limit(48);
  return data || [];
}

// Append the next page of search results to the grid.
function showNextSearchResults() {
  const grid = document.getElementById("booksGrid");
  const page = allSearchResults.slice(
    searchResultsLoaded,
    searchResultsLoaded + SEARCH_PAGE_SIZE
  );
  page.forEach(({ book, context }) =>
    grid.appendChild(renderBook(book, { ...context, showSearchActions: true }, "tile"))
  );
  fillListingCards(grid);
  searchResultsLoaded += page.length;
  const remaining = allSearchResults.length - searchResultsLoaded;
  setViewMoreBtn(remaining > 0, remaining);
}

// Called by the "View more" button.
function showMoreSearchResults() {
  showNextSearchResults();
}

// Show or hide the "View more" button.
function setViewMoreBtn(show, remaining) {
  const btn = document.getElementById("viewMoreBtn");
  if (!btn) return;
  btn.style.display = show ? "inline-flex" : "none";
  if (show) btn.textContent = `View ${Math.min(remaining, SEARCH_PAGE_SIZE)} more`;
}

// ── One-tap Want/Have on the book page (plan §3.3) ──────────────────────────
// The book page is the canonical hub; building shelf identity from it must be
// one tap, not a detour through the Add Book modal. Duplicates are safe: the
// same user_id+book_id+shelf_type upsert handleAddToShelf uses (shelf_entries
// only — never a books upsert, §6.1; unknown external books go through the
// shared ensureBook select→insert).

function _shelfBtn(shelfType) {
  return document.getElementById(shelfType === "have" ? "detailHaveBtn" : "detailWantBtn");
}

function _setShelfBtnAdded(shelfType) {
  const btn = _shelfBtn(shelfType);
  if (!btn) return;
  btn.disabled = true;
  btn.classList.add("shelf-btn-added");
  btn.innerHTML =
    shelfType === "have"
      ? '<i class="fas fa-check"></i> On “Books I Have”'
      : '<i class="fas fa-check"></i> On “Books I Want”';
}

// Reset both buttons for a fresh book, wire their clicks, then (logged in,
// known catalog book) pre-mark the shelves it's already on. The token guards
// the async pre-check against navigate-away, like every detail-page fill.
function _wireShelfButtons(book, token) {
  [["have", '<i class="fas fa-bookmark"></i> I have this'],
   ["want", '<i class="fas fa-heart"></i> I want this']].forEach(([type, label]) => {
    const btn = _shelfBtn(type);
    if (!btn) return;
    btn.disabled = false;
    btn.classList.remove("shelf-btn-added");
    btn.innerHTML = label;
    btn.onclick = () => addBookToShelf(book, type, token);
  });
  if (isLoggedIn && book.bookId) _markShelfState(book.bookId, token);
}

async function _markShelfState(bookId, token) {
  const { data } = await supabaseClient
    .from("shelf_entries")
    .select("shelf_type")
    .eq("user_id", currentUserId)
    .eq("book_id", bookId);
  if (currentDetailId !== token || !data) return;
  data.forEach((e) => {
    if (e.shelf_type === "have" || e.shelf_type === "want") _setShelfBtnAdded(e.shelf_type);
  });
}

async function addBookToShelf(book, shelfType, token) {
  if (!isLoggedIn) { showLogin(); return; }
  const btn = _shelfBtn(shelfType);
  if (btn) btn.disabled = true;
  let added = false;
  try {
    let bookId = book.bookId || null;
    if (!bookId) {
      if (!book.isbn) {
        // Pre-ISBN external books can't be catalog-matched here (needs the
        // scanner's cover-confirm path, which carries verified metadata).
        showToast("This edition has no ISBN — add it with the scanner's cover capture instead.", "info", 5000);
        return;
      }
      bookId = await ensureBook({
        isbn: book.isbn,
        title: book.title,
        author: book.author,
        coverUrl: book.coverUrl || null,
      });
    }
    const { data: { user } } = await supabaseClient.auth.getUser();
    const { error } = await supabaseClient
      .from("shelf_entries")
      .upsert(
        { user_id: user.id, book_id: bookId, shelf_type: shelfType },
        { onConflict: "user_id,book_id,shelf_type" }
      );
    if (error) throw error;
    added = true;
    _setShelfBtnAdded(shelfType);
    if (shelfType === "have") loadShelfHave(); else loadShelfWant(); // background refresh
    // The want-count on this very page just changed — repaint it.
    if (shelfType === "want" && token) _loadBookSocial(bookId, token);
  } catch (err) {
    console.error("Failed to add to shelf:", err);
    showToast("Sorry, couldn't add to your shelf. Please try again.", "error");
  } finally {
    if (!added && btn) btn.disabled = false;
  }
}

// Open the rich book detail page for a book with no local listing yet (an
// external search result). Reuses the bookDetail page, hides the listing-only
// sections, and offers "Add to Shelf" + affiliate buy links. A click on a book
// always means "tell me more about this book" — never the add-to-shelf modal.
// Thin wrapper: open the book page for an external search result (no catalog
// id known yet; community offers are looked up by ISBN during enrichment).
function viewExternalBook(book) {
  _renderBookPage(book, []);
}

// The unified, book-centric detail page (architecture §5.4). Shows book
// metadata, community seller offers (primary), affiliate offers (secondary),
// the community want-count (social proof), and discussion — never a dead end.
// `book` is a normalized Book; `offers` is an array of active listing rows
// (with their books join) already fetched for this book.
function _renderBookPage(book, offers) {
  _showOnlyPage("bookDetail");
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Synthetic page token so async enrichment can tell if the user navigated
  // away before it resolved. (viewListing uses the real listing id instead.)
  const token = "book:" + (book.bookId || book.isbn || Date.now());
  currentDetailId = token;

  setDetailCover(book);
  document.getElementById("detailTitle").textContent = book.title || "Untitled";

  const authorEl = document.getElementById("detailAuthor");
  authorEl.textContent = "";
  if (book.author) {
    authorEl.appendChild(document.createTextNode("by "));
    const span = document.createElement("span");
    span.className = "author-link";
    span.textContent = book.author;
    span.addEventListener("click", () => searchByAuthor(book.author));
    authorEl.appendChild(span);
  }

  document.getElementById("detailIsbn").textContent = book.isbn ? "ISBN: " + book.isbn : "";
  document.getElementById("detailDescription").textContent =
    book.year ? `First published ${book.year}.` : "";

  // Hide the single-listing elements — this is a book page, not one offer.
  document.getElementById("detailCondition").textContent = "";
  document.getElementById("detailPrice").textContent = "";
  document.getElementById("detailSeller").textContent = "";
  document.getElementById("detailSellerTrust").textContent = "";
  document.getElementById("detailWantCount").textContent = "";
  document.getElementById("detailGallery").innerHTML = "";
  document.getElementById("detailInterestBtn").style.display = "none";
  document.getElementById("detailReportBtn").style.display = "none";
  document.getElementById("detailDiscussion").style.display = "none";

  // Community offers (primary). Each tile routes to its listing via renderBook.
  renderBookOffers(offers).then((photos) => {
    const photo = Object.values(photos)[0];
    if (currentDetailId !== token) return;
    if (photo && (!book.coverUrl || isBorrowedCover(book.coverUrl))) setDetailCover(book, photo);
    else fillMissingCover(book, token);
  });

  // One-tap Want/Have (§3.3) + affiliate buy links (secondary).
  document.getElementById("detailExternalActions").style.display = "block";
  _wireShelfButtons(book, token);
  renderAffiliateLinks(book, Boolean(offers && offers.length > 0));

  // Community want-count + discussion. Use the known catalog id directly, or
  // look it up by ISBN for external books not yet matched to the catalog.
  if (book.bookId) _loadBookSocial(book.bookId, token);
  else enrichExternalBook(book, token);

  // Hardcover enrichment (non-blocking; fills in below the ISBN line).
  runBookEnrichment(book.isbn, token, book.title, book.author);
}

// Ask isbn-lookup for a cover the catalog doesn't have. It also saves what it
// finds, so the next visitor gets it straight away. Members only: the function
// needs a login.
async function fillMissingCover(book, token) {
  if (book.coverUrl || !book.isbn || !isLoggedIn) return;
  const found = await lookupViaEdgeFunction(book.isbn).catch(() => null);
  if (!found?.cover || currentDetailId !== token) return;
  book.coverUrl = found.cover;
  setDetailCover(book);
  document.querySelectorAll('#detailOffersGrid .book-card[data-no-cover] .book-image img[src^="data:"]')
    .forEach((img) => setCoverImage(img, found.cover, book.title, book.author));
}

// Render community seller offers into the book page as renderBook tiles
// (§6A contract — never hand-build cards). Each tile links to its listing.
// Resolves to the photos used for offers without a cover.
async function renderBookOffers(offers) {
  const section = document.getElementById("detailOffers");
  const grid = document.getElementById("detailOffersGrid");
  grid.innerHTML = "";
  if (!offers || offers.length === 0) { section.style.display = "none"; return {}; }
  offers.forEach((row) => {
    const offerBook = normalizeBook(row);
    const context = { myListingId: row.id, sellerId: row.user_id, price: row.price, condition: row.condition, isListedLocally: true, isOfferTile: true };
    grid.appendChild(renderBook(offerBook, context, "tile"));
  });
  section.style.display = "block";
  return fillListingCards(grid);
}

// ─── Book detail enrichment (Hardcover) ─────────────────────────────────────────
// Progressive enhancement: the detail page renders instantly from listing/book
// data, then these sections fill in async. Wired into both detail render paths
// (_renderFull via viewListing, and _renderBookPage). Section styles live in
// css/style.css; the data source is the book-enrichment Edge Function.

async function fetchBookEnrichment(isbn, title, author) {
  if (!isbn) return null;
  if (!isLoggedIn) {
    // book-enrichment Edge Function is JWT-gated. For logged-out visitors, read
    // already-cached Hardcover columns directly from the public books table
    // (zero 401 console errors, instant metadata, falls back to Open Library).
    const clean = String(isbn).replace(/[-\s]/g, "");
    if (!clean) return null;
    try {
      const { data } = await supabaseClient
        .from("books")
        .select(
          "description, page_count, publisher, publish_date, hc_book_category, hc_rating, hc_rating_count, hc_users_read, hc_genres, hc_series_name, hc_series_pos, hc_slug, hc_enriched_at"
        )
        .eq("isbn", clean)
        .maybeSingle();
      if (!data || !data.hc_enriched_at) return null;
      const cached = {
        description: data.description || null,
        pageCount: data.page_count || null,
        publisher: data.publisher || null,
        publishDate: data.publish_date || null,
        category: data.hc_book_category || null,
        rating: data.hc_rating != null ? Number(data.hc_rating) : null,
        ratingCount: data.hc_rating_count != null ? Number(data.hc_rating_count) : null,
        usersRead: data.hc_users_read != null ? Number(data.hc_users_read) : null,
        genres: Array.isArray(data.hc_genres) ? data.hc_genres : [],
        seriesName: data.hc_series_name || null,
        seriesPosition: data.hc_series_pos != null ? Number(data.hc_series_pos) : null,
        slug: data.hc_slug || null,
      };
      const hasContent = Boolean(
        cached.description || cached.rating != null || cached.genres.length ||
        cached.seriesName || cached.pageCount || cached.publisher || cached.slug
      );
      return hasContent ? cached : null;
    } catch {
      return null;
    }
  }
  try {
    const resp = await supabaseClient.functions.invoke("book-enrichment", {
      body: { isbn, title, author },
    });
    if (resp.error || !resp.data?.enriched) return null;
    return resp.data;
  } catch (e) {
    console.error("Enrichment fetch failed:", e);
    return null;
  }
}

// Free, keyless Open Library fallback for the book detail page when Hardcover
// has no cached/live match. Maps into the same shape as renderEnrichment().
async function fetchOpenLibraryEnrichment(isbn, title, author) {
  const cleanIsbn = isbn ? String(isbn).replace(/[^0-9Xx]/g, "") : "";
  const query = cleanIsbn
    ? `isbn=${encodeURIComponent(cleanIsbn)}`
    : (title ? `title=${encodeURIComponent(title)}${author ? `&author=${encodeURIComponent(author)}` : ""}` : "");
  if (!query) return null;

  try {
    const searchResp = await fetch(
      `https://openlibrary.org/search.json?${query}&limit=1&fields=key,title,first_publish_year,number_of_pages_median,publisher,subject,ratings_average,ratings_count`
    );
    if (!searchResp.ok) return null;
    const searchData = await searchResp.json();
    const doc = searchData?.docs?.[0];
    if (!doc || !doc.key) return null;

    // A search result describes the whole work, so its page count and first year
    // can belong to another edition. With an ISBN, use that edition's own.
    let edition = null;
    if (cleanIsbn) {
      try {
        const resp = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${cleanIsbn}&jscmd=data&format=json`);
        if (resp.ok) edition = (await resp.json())?.[`ISBN:${cleanIsbn}`] || null;
      } catch { /* leave those facts out */ }
    }

    let description = null;
    try {
      const workResp = await fetch(`https://openlibrary.org${doc.key}.json`);
      if (workResp.ok) {
        const work = await workResp.json();
        if (typeof work.description === "string") description = work.description;
        else if (work.description && typeof work.description.value === "string") description = work.description.value;
      }
    } catch { /* optional description */ }

    const rating = Number.isFinite(Number(doc.ratings_average)) && Number(doc.ratings_average) > 0
      ? Number(doc.ratings_average) : null;
    const ratingCount = Number.isFinite(Number(doc.ratings_count)) && Number(doc.ratings_count) > 0
      ? Number(doc.ratings_count) : null;
    const genres = Array.isArray(doc.subject) ? doc.subject.slice(0, 5) : [];
    const editionYear = String(edition?.publish_date || "").match(/\b\d{4}\b/)?.[0] || null;
    const publisher = cleanIsbn
      ? edition?.publishers?.[0]?.name || null
      : (Array.isArray(doc.publisher) && doc.publisher[0]) || null;
    const result = {
      description,
      pageCount: (cleanIsbn ? Number(edition?.number_of_pages) : doc.number_of_pages_median) || null,
      publisher,
      publishDate: cleanIsbn ? editionYear : doc.first_publish_year ? String(doc.first_publish_year) : null,
      category: null,
      rating,
      ratingCount,
      usersRead: null,
      genres,
      seriesName: null,
      seriesPosition: null,
      slug: null,
      openLibraryUrl: `https://openlibrary.org${doc.key}`,
    };
    const hasContent = Boolean(result.description || result.rating != null || result.genres.length || result.pageCount || result.publisher);
    return hasContent ? result : null;
  } catch (e) {
    console.warn("Open Library fallback enrichment failed:", e);
    return null;
  }
}

// Kick off enrichment for the book currently on screen. `token` is the value of
// currentDetailId captured at render time; if the user navigates away before
// Hardcover (or Open Library fallback) responds we drop the stale result.
function runBookEnrichment(isbn, token, title, author) {
  const container = document.getElementById("detailEnrichment");
  if (!container) return;
  container.innerHTML = "";
  if (!isbn && !title) return;

  container.innerHTML =
    '<div class="detail-enrichment-skeleton">' +
    '<div class="skeleton-bar"></div>' +
    '<div class="skeleton-bar"></div>' +
    '<div class="skeleton-bar"></div></div>';

  fetchBookEnrichment(isbn, title, author).then(async (data) => {
    if (currentDetailId !== token) return; // navigated away
    if (!data) {
      const olData = await fetchOpenLibraryEnrichment(isbn, title, author);
      if (currentDetailId !== token) return; // navigated away
      if (!olData) {
        container.innerHTML = ""; // graceful degradation — page looks as before
        return;
      }
      renderEnrichment(olData);
      return;
    }
    renderEnrichment(data);
  });
}

function formatSeriesPos(pos) {
  const n = Number(pos);
  if (!Number.isFinite(n)) return String(pos);
  return Number.isInteger(n) ? String(n) : String(n);
}

// Set the search box to a genre and run a browse search (mirrors searchByAuthor).
function searchByGenre(genre) {
  _showOnlyPage("homepage");
  document.getElementById("searchInput").value = genre;
  searchBooks();
}

// Build the enrichment sections into #detailEnrichment. Any section whose data
// is null/empty is skipped. User-controlled text is set via textContent.
function renderEnrichment(data) {
  const container = document.getElementById("detailEnrichment");
  if (!container) return;
  container.innerHTML = "";

  // Description with a Read more toggle when long.
  if (data.description) {
    const desc = document.createElement("div");
    desc.className = "detail-book-description";
    const LIMIT = 500;
    const full = data.description;
    if (full.length > LIMIT) {
      const shortText = full.slice(0, LIMIT).trimEnd() + "… ";
      const span = document.createElement("span");
      span.textContent = shortText;
      const toggle = document.createElement("span");
      toggle.className = "read-more-toggle";
      toggle.textContent = "Read more";
      let expanded = false;
      toggle.addEventListener("click", () => {
        expanded = !expanded;
        span.textContent = expanded ? full + " " : shortText;
        toggle.textContent = expanded ? "Show less" : "Read more";
      });
      desc.appendChild(span);
      desc.appendChild(toggle);
    } else {
      desc.textContent = full;
    }
    container.appendChild(desc);
  }

  // Meta row: page count, publisher, year, category.
  const metaParts = [];
  if (data.pageCount) metaParts.push(`${data.pageCount} pages`);
  if (data.publisher) metaParts.push(data.publisher);
  if (data.publishDate) {
    const yr = String(data.publishDate).slice(0, 4);
    if (/^\d{4}$/.test(yr)) metaParts.push(yr);
  }
  if (data.category) metaParts.push(data.category);
  if (metaParts.length) {
    const row = document.createElement("div");
    row.className = "detail-meta-row";
    metaParts.forEach((p) => {
      const pill = document.createElement("span");
      pill.className = "detail-pill";
      pill.textContent = p;
      row.appendChild(pill);
    });
    container.appendChild(row);
  }

  // Community rating (CSS stars).
  if (data.rating != null) {
    const rating = document.createElement("div");
    rating.className = "detail-rating";
    const rounded = Math.round(Number(data.rating));
    const stars = document.createElement("span");
    stars.className = "detail-stars";
    for (let i = 1; i <= 5; i++) {
      const star = document.createElement("span");
      star.className = i <= rounded ? "star-filled" : "star-empty";
      star.textContent = "★";
      stars.appendChild(star);
    }
    rating.appendChild(stars);
    const num = document.createElement("span");
    num.className = "detail-rating-num";
    num.textContent = Number(data.rating).toFixed(1);
    rating.appendChild(num);
    const metaBits = [];
    if (data.ratingCount) metaBits.push(`${data.ratingCount.toLocaleString()} ratings`);
    if (data.usersRead) metaBits.push(`${data.usersRead.toLocaleString()} readers`);
    if (metaBits.length) {
      const meta = document.createElement("span");
      meta.className = "detail-rating-meta";
      meta.textContent = "· " + metaBits.join(" · ");
      rating.appendChild(meta);
    }
    container.appendChild(rating);
  }

  // Genre pills (clickable → browse search).
  if (Array.isArray(data.genres) && data.genres.length) {
    const genres = document.createElement("div");
    genres.className = "detail-genres";
    data.genres.slice(0, 5).forEach((g) => {
      const pill = document.createElement("button");
      pill.className = "detail-genre-pill";
      pill.textContent = g;
      pill.addEventListener("click", () => searchByGenre(g));
      genres.appendChild(pill);
    });
    container.appendChild(genres);
  }

  // Series line.
  if (data.seriesName) {
    const series = document.createElement("div");
    series.className = "detail-series";
    const icon = document.createElement("i");
    icon.className = "fas fa-layer-group";
    series.appendChild(icon);
    const label =
      data.seriesPosition != null
        ? `Book ${formatSeriesPos(data.seriesPosition)} in ${data.seriesName}`
        : `Part of ${data.seriesName}`;
    series.appendChild(document.createTextNode(label));
    container.appendChild(series);
  }

  // External community links sit in the affiliate row alongside Amazon/AbeBooks.
  renderHardcoverBuyLink(data.slug);
  renderOpenLibraryBuyLink(data.openLibraryUrl);
}

// For an external book with no catalog id, match it to the `books` catalog by
// ISBN, then load its social data. Guards on the page token throughout.
async function enrichExternalBook(book, token) {
  if (!book.isbn) return;
  const { data: catalogBook } = await supabaseClient
    .from("books")
    .select("id")
    .eq("isbn", book.isbn)
    .maybeSingle();
  if (currentDetailId !== token || !catalogBook) return; // navigated away, or not in catalog
  _loadBookSocial(catalogBook.id, token);
}

// Populate the book page's want-count and discussion for a known catalog book.
// Guards on the page token so a fast navigate-away can't populate a stale page.
function _loadBookSocial(bookId, token) {
  const wantEl = document.getElementById("detailWantCount");
  supabaseClient
    .from("shelf_entries")
    .select("*", { count: "exact", head: true })
    .eq("book_id", bookId)
    .eq("shelf_type", "want")
    .then(({ count }) => {
      if (currentDetailId !== token || !wantEl || !count) return;
      const label = count === 1 ? "person wants" : "people want";
      wantEl.innerHTML = `<i class="fas fa-heart"></i> ${count} ${label} this book`;
    });

  document.getElementById("detailDiscussion").style.display = "";
  loadDiscussion(bookId, token);
}

// Set this once enrolled in Amazon Associates (e.g. "booksharez-20").
// Left empty until approved so outbound links stay clean and untracked.
const AMAZON_AFFILIATE_TAG = "";

// Search pages for one book at each store, by ISBN when there is one.
function storeSearchUrls({ isbn = "", title = "", author = "" }) {
  const words = encodeURIComponent(isbn || `${title} ${author}`.trim());
  const amazonTag = AMAZON_AFFILIATE_TAG ? `&tag=${encodeURIComponent(AMAZON_AFFILIATE_TAG)}` : "";
  return {
    ebaySold: `https://www.ebay.com/sch/i.html?_nkw=${words}&LH_Sold=1&LH_Complete=1`,
    abebooks: `https://www.abebooks.com/servlet/SearchResults?${isbn ? "isbn" : "kn"}=${words}`,
    amazon: `https://www.amazon.com/s?k=${words}${amazonTag}`,
  };
}

// Sell form: open real prices for the book being listed, so the seller can
// judge the price. Links only; BookSharez does not read or store the results.
function checkStorePrices(store) {
  const isbn = document.getElementById("bookISBN").value.replace(/[\s-]/g, "");
  const title = document.getElementById("bookTitle").value.trim();
  const author = document.getElementById("bookAuthor").value.trim();
  if (!isbn && !title) {
    showToast("Enter the ISBN or title first.", "info");
    return;
  }
  window.open(storeSearchUrls({ isbn, title, author })[store], "_blank", "noopener,noreferrer");
}

// Build "Buy on …" affiliate links for a book page — search URLs keyed on
// ISBN (title fallback). When no BookSharez member is offering the book, show
// the two prominent Amazon & AbeBooks store cards inline on the page instead
// of a floating modal. No API keys required; Amazon Creators API (10 sales /
// 30 days) and AbeBooks SWS (partner-gated) are deferred per IMPROVEMENT_PLAN §13.
function renderAffiliateLinks(book, hasOffers = false) {
  const container = document.getElementById("detailAffiliates");
  container.innerHTML = "";
  const isbn = book.isbn || "";
  const urls = storeSearchUrls({ isbn, title: book.title || "" });
  const stores = [
    {
      name: "Amazon",
      label: "Buy on Amazon",
      note: isbn ? "Search by ISBN" : "Search by title",
      icon: "fab fa-amazon",
      url: urls.amazon,
    },
    {
      name: "AbeBooks",
      label: "Buy on AbeBooks",
      note: isbn ? "Search by ISBN" : "Search by title",
      icon: "fas fa-book-open",
      url: urls.abebooks,
    },
  ];

  if (!hasOffers) {
    const note = document.createElement("p");
    note.className = "want-store-note";
    note.textContent = "No BookSharez member is offering this book right now. You can check these bookstores:";
    container.appendChild(note);

    const grid = document.createElement("div");
    grid.className = "want-store-cards";
    stores.forEach((store) => {
      const a = document.createElement("a");
      a.className = "want-store-card";
      a.href = store.url;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.innerHTML = `
        <i class="${store.icon}" aria-hidden="true"></i>
        <span>${escapeHTML(store.name)}</span>
        <small>${escapeHTML(store.note)} <i class="fas fa-external-link-alt" style="font-size:0.7rem;"></i></small>
      `;
      grid.appendChild(a);
    });
    container.appendChild(grid);
    return;
  }

  stores.forEach(({ label, url }) => {
    const a = document.createElement("a");
    a.className = "affiliate-link";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.innerHTML = `<i class="fas fa-external-link-alt"></i> ${escapeHTML(label)}`;
    container.appendChild(a);
  });
}

// Append the Open Library attribution link when enrichment fell back to Open Library.
function renderOpenLibraryBuyLink(url) {
  const container = document.getElementById("detailAffiliates");
  if (!container) return;
  const existing = container.querySelector("[data-ol-link]");
  if (existing) existing.remove();
  if (!url) return;
  const a = document.createElement("a");
  a.className = "affiliate-link";
  a.setAttribute("data-ol-link", "");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.innerHTML = `<i class="fas fa-external-link-alt"></i> ${escapeHTML("View on Open Library")}`;
  container.appendChild(a);
}

// Append the Hardcover button to the affiliate buy row. Unlike Amazon/AbeBooks
// (ISBN-pattern search URLs that always resolve), Hardcover needs a catalog
// `slug` from a successful enrichment match — so this renders only when one
// exists, and it arrives async (after renderAffiliateLinks has painted the row).
function renderHardcoverBuyLink(slug) {
  const container = document.getElementById("detailAffiliates");
  if (!container) return;
  const existing = container.querySelector("[data-hc-link]");
  if (existing) existing.remove();
  if (!slug) return;
  const a = document.createElement("a");
  a.className = "affiliate-link";
  a.setAttribute("data-hc-link", "");
  a.href = `https://hardcover.app/books/${encodeURIComponent(slug)}`;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.innerHTML = `<i class="fas fa-external-link-alt"></i> ${escapeHTML("View on Hardcover")}`;
  container.appendChild(a);
}

// Show buy books page
function showBuyBooks() {
  setRoute("#/");
  _showOnlyPage("homepage");
  document.querySelector(".hero").scrollIntoView({ behavior: "smooth" });
}

// "How BookSharez Works" step 1 (Register) — already-registered users
// clicking this should land on their shelf, not see a signup form.
function goRegisterOrDashboard() {
  if (isLoggedIn) showDashboard(); else showSignup();
}

function showHomePage() { showBuyBooks(); }

// Show login modal
function showLogin() {
  closeModal("signupModal");
  clearAuthMessage("loginMessage");
  document.getElementById("loginModal").style.display = "block";
}

// Show signup modal
function showSignup() {
  closeModal("loginModal");
  clearAuthMessage("signupMessage");
  document.getElementById("signupModal").style.display = "block";
}

// Show sell modal — selling flows through the shelf (Phase 2 architecture).
// "Sell Books" opens "Add to Books I Have"; from there the user taps
// "List for Sale" on a shelf item to open the actual listing form.
function showSellModal() {
  if (!isLoggedIn) {
    showToast("Please login first to sell books", "info");
    showLogin();
    return;
  }
  showAddToShelfModal("have");
}

// ---------------------------------------------------------------------------
// Authentication (Supabase)
// ---------------------------------------------------------------------------

// Initialise auth: react to the current session and any future changes.
function initAuth() {
  // Fires once with the restored session (INITIAL_SESSION event) and again on
  // every sign in / sign out, so a page refresh keeps the user logged in.
  supabaseClient.auth.onAuthStateChange((_event, session) => {
    applyAuthState(session);
    // Arriving from a password-reset email: prompt for the new password.
    if (_event === "PASSWORD_RECOVERY") _openResetPasswordModal();
    // Apply the URL's route only after the first auth state is known, so a
    // direct link to #/dashboard works when a session is restored (and the
    // logged-out homepage reset above doesn't clobber a public deep link).
    applyInitialRoute();
  });
}

// Sync global state + header UI to the current session (null when logged out).
function applyAuthState(session) {
  const myBookshelfBtn = document.getElementById("myBookshelfBtn");
  const loggedOutMenu = document.getElementById("userMenuLoggedOut");
  const loggedInMenu = document.getElementById("userMenuLoggedIn");
  const emailEl = document.getElementById("userMenuEmail");
  const avatarImg = document.getElementById("userMenuAvatar");
  const avatarIcon = document.getElementById("userMenuIcon");
  const notifDot = document.getElementById("notifDot");
  const notifPanel = document.getElementById("notifPanel");

  closeUserMenu();

  if (session && session.user) {
    isLoggedIn = true;
    currentUser = session.user.email;
    currentUserId = session.user.id;
    if (myBookshelfBtn) myBookshelfBtn.style.display = "inline-flex";
    if (loggedOutMenu) loggedOutMenu.style.display = "none";
    if (loggedInMenu) loggedInMenu.style.display = "block";
    if (emailEl) emailEl.textContent = session.user.email || "";

    const avatarUrl = session.user.user_metadata?.avatar_url || session.user.user_metadata?.picture || "";
    if (avatarImg && avatarIcon) {
      if (avatarUrl) {
        avatarImg.src = avatarUrl;
        avatarImg.style.display = "block";
        avatarIcon.style.display = "none";
      } else {
        avatarImg.removeAttribute("src");
        avatarImg.style.display = "none";
        avatarIcon.style.display = "";
      }
    }
    refreshNotifBadge();
    askForUsername(session.user.id);
  } else {
    hideNameBanner();
    unmarkOnShelf();
    isLoggedIn = false;
    currentUser = null;
    currentUserId = null;
    if (myBookshelfBtn) myBookshelfBtn.style.display = "none";
    if (loggedOutMenu) loggedOutMenu.style.display = "block";
    if (loggedInMenu) loggedInMenu.style.display = "none";
    if (emailEl) emailEl.textContent = "";
    if (avatarImg && avatarIcon) {
      avatarImg.removeAttribute("src");
      avatarImg.style.display = "none";
      avatarIcon.style.display = "";
    }
    if (notifDot) notifDot.style.display = "none";
    if (notifPanel) notifPanel.style.display = "none";
    // If the user was viewing the dashboard or profile, send them back to homepage.
    _showOnlyPage("homepage");
  }
}

// Handle login form submission.
async function handleLogin(e) {
  e.preventDefault();
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;

  const { error } = await supabaseClient.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    showAuthMessage("loginMessage", mapAuthError(error), "error");
    return;
  }

  // onAuthStateChange updates the UI; just close the modal and reset the form.
  closeModal("loginModal");
  e.target.reset();
}

async function handleGoogleOAuth(messageElId = "loginMessage") {
  clearAuthMessage(messageElId);
  const { error } = await supabaseClient.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: window.location.origin + window.location.pathname,
    },
  });
  if (error) {
    showAuthMessage(messageElId, mapAuthError(error) || "Google sign-in is unavailable right now.", "error");
  }
}

// Handle signup form submission.
async function handleSignup(e) {
  e.preventDefault();
  const email = document.getElementById("signupEmail").value.trim();
  const password = document.getElementById("signupPassword").value;
  const confirm = document.getElementById("signupPasswordConfirm").value;

  if (password.length < 8) {
    showAuthMessage(
      "signupMessage",
      "Password must be at least 8 characters.",
      "error"
    );
    return;
  }
  if (password !== confirm) {
    showAuthMessage("signupMessage", "Passwords do not match.", "error");
    return;
  }

  const { data, error } = await supabaseClient.auth.signUp({ email, password });

  if (error) {
    showAuthMessage("signupMessage", mapAuthError(error), "error");
    return;
  }

  // With email confirmation OFF, signUp returns an active session and
  // onAuthStateChange logs the user in. If confirmation is later turned on,
  // there is no session yet, so prompt the user to check their email.
  if (data.session) {
    closeModal("signupModal");
    e.target.reset();
  } else {
    showAuthMessage(
      "signupMessage",
      "Account created. Please check your email to confirm before logging in.",
      "success"
    );
    e.target.reset();
  }
}

// ── Password reset (§6.5) ────────────────────────────────────────────────────
// Request: "Forgot password?" on the login modal emails a reset link
// (redirects back to this site). Completion: Supabase fires the
// PASSWORD_RECOVERY auth event on arrival, which opens the set-new-password
// modal; updateUser({ password }) finishes the job.

async function handleForgotPassword() {
  const email = document.getElementById("email").value.trim();
  if (!email) {
    showAuthMessage("loginMessage", "Enter your email above first, then tap “Forgot password?”.", "error");
    document.getElementById("email").focus();
    return;
  }
  const { error } = await supabaseClient.auth.resetPasswordForEmail(email, {
    redirectTo: location.origin + location.pathname,
  });
  if (error) {
    console.error("Password reset request failed:", error);
    showAuthMessage("loginMessage", "Couldn't send the reset email right now. Please try again later.", "error");
    return;
  }
  // Same message either way — never leak whether an account exists.
  showAuthMessage("loginMessage", "If an account exists for that email, a reset link is on its way.", "success");
}

function _openResetPasswordModal() {
  closeModal("loginModal");
  clearAuthMessage("resetPasswordMessage");
  document.getElementById("newPassword").value = "";
  document.getElementById("newPasswordConfirm").value = "";
  document.getElementById("resetPasswordModal").style.display = "block";
}

async function handleResetPassword(e) {
  e.preventDefault();
  const pw = document.getElementById("newPassword").value;
  const confirm = document.getElementById("newPasswordConfirm").value;
  if (pw.length < 8) {
    showAuthMessage("resetPasswordMessage", "Password must be at least 8 characters.", "error");
    return;
  }
  if (pw !== confirm) {
    showAuthMessage("resetPasswordMessage", "Passwords do not match.", "error");
    return;
  }
  const { error } = await supabaseClient.auth.updateUser({ password: pw });
  if (error) {
    console.error("Password update failed:", error);
    showAuthMessage("resetPasswordMessage", mapAuthError(error), "error");
    return;
  }
  closeModal("resetPasswordModal");
  e.target.reset();
  showToast("Password updated — you're logged in.", "success");
}

// Handle logout. onAuthStateChange resets the UI to the logged-out state.
async function handleLogout() {
  await supabaseClient.auth.signOut();
  // The auth handler already shows the homepage; keep the URL in step so a
  // refresh doesn't try to reopen a login-only page.
  setRoute("#/");
}

// Map Supabase auth errors to friendly messages (never expose internals).
function mapAuthError(error) {
  const msg = error && error.message ? error.message.toLowerCase() : "";
  if (msg.includes("invalid login")) {
    return "Incorrect email or password.";
  }
  if (msg.includes("already registered")) {
    return "Email already registered. Try logging in instead.";
  }
  if (msg.includes("password")) {
    return "Password must be at least 8 characters.";
  }
  if (msg.includes("email")) {
    return "Please enter a valid email address.";
  }
  return "Something went wrong. Please try again.";
}

// Show an inline message inside a modal (type: "error" | "success").
function showAuthMessage(elId, text, type) {
  const el = document.getElementById(elId);
  el.textContent = text;
  el.className = "form-message " + type;
}

// Clear an inline modal message.
function clearAuthMessage(elId) {
  const el = document.getElementById(elId);
  el.textContent = "";
  el.className = "form-message";
}

// Show dashboard — defaults to Books I Have tab
// ---------------------------------------------------------------------------
// Notifications (rail: db/notifications.sql — v1 type: want_match)
// ---------------------------------------------------------------------------
// Rows are created server-side by the want-match trigger when someone lists a
// book on the user's Want shelf. The client only reads and marks read.
// Degrades silently if db/notifications.sql isn't applied yet: the badge
// stays hidden and the panel shows a friendly message.

function goStartShelf() {
  if (isLoggedIn) showAddToShelfModal("have");
  else showSignup();
}

// Main call to action at the top of the homepage: straight to the camera.
function goScanBooks() {
  if (isLoggedIn) { openBookScanner(); return; }
  showToast("Create a free account first, so your scans are saved.", "info");
  showSignup();
}

function toggleUserMenu() {
  const menu = document.getElementById("userMenuDropdown");
  const btn = document.getElementById("userMenuBtn");
  if (!menu) return;
  const open = menu.style.display === "none";
  menu.style.display = open ? "block" : "none";
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
}

function closeUserMenu() {
  const menu = document.getElementById("userMenuDropdown");
  const btn = document.getElementById("userMenuBtn");
  const panel = document.getElementById("notifPanel");
  if (menu) menu.style.display = "none";
  if (panel) panel.style.display = "none";
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function toggleNotificationsInMenu() {
  const panel = document.getElementById("notifPanel");
  if (!panel) return;
  if (panel.style.display === "none") {
    panel.style.display = "block";
    loadNotifications();
  } else {
    panel.style.display = "none";
  }
}

async function refreshNotifBadge() {
  if (!currentUserId) return;
  const { count, error } = await supabaseClient
    .from("notifications")
    .select("*", { count: "exact", head: true })
    .eq("user_id", currentUserId)
    .is("read_at", null);
  const badge = document.getElementById("notifBadge");
  const dot = document.getElementById("notifDot");
  if (error || !count) {
    if (badge) badge.style.display = "none";
    if (dot) dot.style.display = "none";
    return;
  }
  if (badge) {
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.style.display = "inline-flex";
  }
  if (dot) dot.style.display = "block";
}

function toggleNotifications() {
  const menu = document.getElementById("userMenuDropdown");
  if (menu && menu.style.display === "none") toggleUserMenu();
  toggleNotificationsInMenu();
}

async function loadNotifications() {
  const list = document.getElementById("notifList");
  list.innerHTML = '<p class="notif-empty">Loading…</p>';
  const { data, error } = await supabaseClient
    .from("notifications")
    .select("id, type, subject_type, subject_id, payload, read_at, created_at")
    .eq("user_id", currentUserId)
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) {
    list.innerHTML = '<p class="notif-empty">Notifications are unavailable right now.</p>';
    return;
  }
  if (!data || !data.length) {
    list.innerHTML =
      '<p class="notif-empty">Nothing yet. You\'ll see it here when someone lists a book you want, or is interested in one you\'re selling.</p>';
    return;
  }
  list.innerHTML = "";
  data.forEach((n) => list.appendChild(_renderNotifItem(n)));
}

function _renderNotifItem(n) {
  const item = document.createElement("div");
  item.className = "notif-item" + (n.read_at ? "" : " notif-unread");
  const p = n.payload || {};
  let text;
  if (n.type === "want_match") {
    const price = Number.isFinite(+p.price) ? ` for $${Number(p.price).toFixed(2)}` : "";
    const seller = p.seller_username ? ` by ${escapeHTML(p.seller_username)}` : "";
    text = `<strong>${escapeHTML(p.title || "A book you want")}</strong> was just listed${price}${seller} — it's on your Want shelf.`;
  } else if (n.type === "interested") {
    const who = p.buyer_username ? escapeHTML(p.buyer_username) : "Someone";
    const quote = p.message ? `<span class="notif-quote">${escapeHTML(p.message)}</span>` : "";
    text = `<strong>${who}</strong> is interested in <strong>${escapeHTML(p.title || "your listing")}</strong>.${quote}`;
  } else {
    // Future types (follow/mention/…) get renderers as they ship.
    text = escapeHTML(p.title || "New activity");
  }
  item.innerHTML = `<p>${text}</p><span class="notif-time">${_relativeTime(n.created_at)}</span>`;
  item.addEventListener("click", () => _openNotification(n));
  return item;
}

async function _openNotification(n) {
  closeUserMenu();
  if (!n.read_at) {
    // Fire-and-forget; the badge refreshes when the update lands.
    supabaseClient
      .from("notifications")
      .update({ read_at: new Date().toISOString() })
      .eq("id", n.id)
      .then(() => refreshNotifBadge());
  }
  if (n.subject_type === "listing") viewListing(n.subject_id);
  else if (n.subject_type === "book") browseBookById(n.subject_id);
  else if (n.subject_type === "profile") viewProfile(n.subject_id);
}

async function markAllNotificationsRead() {
  await supabaseClient
    .from("notifications")
    .update({ read_at: new Date().toISOString() })
    .eq("user_id", currentUserId)
    .is("read_at", null);
  refreshNotifBadge();
  loadNotifications();
}

// ---------------------------------------------------------------------------
// Content reporting (§6.2 — db/reports.sql)
// ---------------------------------------------------------------------------
// Lightweight moderation intake: logged-in users flag a listing / profile /
// discussion post via one shared modal. The snapshot captures what the
// reporter saw, so the report stays actionable if the subject is edited or
// deleted. Clients can only INSERT (RLS); review happens in the dashboard.
// Degrades to a friendly message if db/reports.sql isn't applied yet.

let _reportSubject = null; // { type, id, snapshot }

function openReportModal(subjectType, subjectId, snapshot, label) {
  if (!isLoggedIn) {
    showLogin();
    return;
  }
  _reportSubject = { type: subjectType, id: subjectId, snapshot: snapshot || {} };
  document.getElementById("reportModalTitle").textContent = label || "Report";
  document.getElementById("reportReason").value = "";
  document.getElementById("reportDetails").value = "";
  document.getElementById("reportStatus").textContent = "";
  document.getElementById("reportModal").style.display = "block";
}

async function handleSubmitReport(e) {
  e.preventDefault();
  if (!_reportSubject) return;
  const statusEl = document.getElementById("reportStatus");
  const reason = document.getElementById("reportReason").value;
  if (!reason) {
    statusEl.textContent = "Pick a reason first.";
    return;
  }
  statusEl.textContent = "Submitting…";

  const { error } = await supabaseClient.from("reports").insert({
    reporter_id: currentUserId,
    subject_type: _reportSubject.type,
    subject_id: _reportSubject.id,
    reason,
    details: document.getElementById("reportDetails").value.trim() || null,
    snapshot: _reportSubject.snapshot,
  });

  if (error && error.code === "23505") {
    statusEl.textContent = "You've already reported this — thank you.";
    return;
  }
  if (error) {
    console.error("Report failed:", error);
    statusEl.textContent = "Couldn't submit the report right now. Please try again later.";
    return;
  }
  closeModal("reportModal");
  _reportSubject = null;
  showToast("Thanks — a moderator will take a look.", "success");
}

// Generated-markup entry point for discussion posts (UUID args only — the
// text excerpt is read from the DOM to avoid HTML-quoting bugs).
function reportDiscussionPost(postId, authorId) {
  const postEl = document.querySelector(`.discussion-post[data-id="${postId}"] .discussion-post-body`);
  openReportModal(
    "discussion_post",
    postId,
    { owner_id: authorId, excerpt: (postEl ? postEl.textContent : "").slice(0, 300) },
    "Report post"
  );
}

const DASHBOARD_TABS = ["shelf-have", "shelf-want", "listings", "profile"];

// `tab` is optional; non-string values and unknown names fall back to the
// default tab.
function showDashboard(tab) {
  if (!isLoggedIn) {
    showLogin();
    return;
  }
  _showOnlyPage("dashboard");
  showDashboardTab(DASHBOARD_TABS.includes(tab) ? tab : "shelf-have");
}

function activateDashboardTab(tabName) {
  document.querySelectorAll('[id$="-tab"]').forEach((tab) => {
    tab.style.display = "none";
  });
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.remove("active");
  });
  document.getElementById(tabName + "-tab").style.display = "block";
  const btn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
  if (btn) btn.classList.add("active");
}

function showDashboardTab(tabName) {
  // Push when arriving at the dashboard, replace when switching tabs inside it.
  setRoute("#/dashboard/" + tabName, location.hash.startsWith("#/dashboard"));
  activateDashboardTab(tabName);
  if (tabName === "shelf-have") loadShelfHave();
  else if (tabName === "shelf-want") loadShelfWant();
  else if (tabName === "listings") loadUserListings();
  else if (tabName === "profile") loadProfileSettings();
}

// Handle sell book form
// ISBN auto-fill: calls the isbn-lookup Edge Function (cache → optional ISBNdb →
// Google Books, all server-side; keys never reach the browser). Falls back to
// the old client-side pipeline only if the function itself is unreachable.
function setLookupStatus(message) {
  const el = document.getElementById("isbnLookupStatus");
  if (el) el.textContent = message;
}

function setPriceSuggestStatus(message) {
  const el = document.getElementById("priceSuggestStatus");
  if (el) el.textContent = message;
}

// AI price suggestion: calls the `pricing` Edge Function (holds the DeepSeek
// key server-side), falling back to a simple condition-multiplier algorithm
// if the AI call fails for any reason. See docs/ERROR_HANDLING_PATTERNS.md
// "AI Pricing Errors" — this mirrors that pattern.
async function estimatePrice(bookData, condition) {
  try {
    const { data, error } = await supabaseClient.functions.invoke("pricing", {
      body: { bookData, condition },
    });
    if (error) throw new Error(`Pricing function error: ${error.message}`);

    const { price, confidence } = data;
    if (!(price >= 0.5 && price <= 1000)) {
      throw new Error("Invalid price estimate");
    }
    return { price, confidence, source: "ai" };
  } catch (err) {
    console.error("AI pricing failed:", err);
    return { ...fallbackPricing(bookData, condition), source: "fallback" };
  }
}

function fallbackPricing(bookData, condition) {
  const basePrice = bookData.listPrice || 20; // no list-price source yet; default $20
  const multipliers = {
    like_new: 0.75,
    very_good: 0.55,
    good: 0.35,
    fair: 0.2,
    poor: 0.1,
  };
  const estimated = basePrice * (multipliers[condition] || 0.35);
  return {
    price: Math.max(2, Math.round(estimated * 2) / 2), // min $2, round to $0.50
    confidence: "low",
  };
}

// Wired to the sell form's "Suggest price" button.
async function suggestPrice() {
  const title = document.getElementById("bookTitle").value.trim();
  const author = document.getElementById("bookAuthor").value.trim();
  const isbn = document.getElementById("bookISBN").value.trim();
  const condition = document.getElementById("bookCondition").value;

  if (!title) {
    setPriceSuggestStatus("Enter a title (or look up the ISBN) first.");
    return;
  }
  if (!condition) {
    setPriceSuggestStatus("Select a condition first.");
    return;
  }

  setPriceSuggestStatus("Estimating price…");
  const { price, confidence, source } = await estimatePrice(
    { title, author, isbn },
    condition
  );

  document.getElementById("bookPrice").value = price.toFixed(2);
  setPriceSuggestStatus(
    source === "ai"
      ? `Suggested price: $${price.toFixed(2)} (an AI estimate). Check real prices below, then adjust.`
      : `Estimated price: $${price.toFixed(2)} (you can adjust this).`
  );
}

function fillBookFields(isbn, result) {
  _resetSellLinkage(); // a fresh ISBN lookup replaces any pre-filled shelf link
  document.getElementById("bookTitle").value = result.title || "";
  document.getElementById("bookAuthor").value = result.author || "";
  pendingCover = { isbn, url: result.cover || null };
  showSellCoverPreview(result.cover || null, result.title || "");
}

function hideSellCoverPreview() {
  const box = document.getElementById("sellCoverPreviewBox");
  if (box) box.style.display = "none";
}

// Show the found cover image + a note in the sell modal.
function showSellCoverPreview(coverUrl, title) {
  const box = document.getElementById("sellCoverPreviewBox");
  const img = document.getElementById("sellCoverPreview");
  const note = document.getElementById("sellCoverNote");
  if (!box) return;
  if (coverUrl) {
    img.src = coverUrl;
    img.style.display = "block";
    note.textContent =
      (isBorrowedCover(coverUrl)
        ? `We only found a cover from another edition of "${title}", so yours may look different. `
        : `Cover found for "${title}". `) + `Upload photos of your actual copy below so buyers can see its real condition.`;
  } else {
    img.style.display = "none";
    note.textContent =
      `No cover image found. Add photos of your copy so buyers know what they're getting.`;
  }
  box.style.display = "block";
}

// isbn-lookup Edge Function — primary lookup path. Returns the book if found,
// null if not found, or throws if the function itself is unreachable.
// lookupViaEdgeFunction / lookupOpenLibrary / lookupGoogleBooks moved to
// js/api-lookup.js (imported at the top of this file).

async function lookupISBN() {
  const isbn = (document.getElementById("bookISBN").value || "").replace(
    /[\s-]/g,
    ""
  );
  if (!/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) {
    setLookupStatus("Enter a valid ISBN (10 or 13 digits) first.");
    return;
  }

  setLookupStatus("Looking up…");

  // Primary: Edge Function (cache → optional ISBNdb → Google Books, server-side).
  try {
    const result = await lookupViaEdgeFunction(isbn);
    if (result && result.title) {
      fillBookFields(isbn, result);
      setLookupStatus("Details filled ✓ — add condition & price.");
      return;
    }
    if (result === null) {
      // function responded but book wasn't found in any source
      setLookupStatus("Not found — please type the details in.");
      return;
    }
  } catch (e) {
    console.error("isbn-lookup Edge Function unavailable, trying fallback:", e);
  }

  // Fallback: client-side Open Library → Google Books (keyless, browser-safe).
  const fallbacks = [
    { name: "Open Library", fn: lookupOpenLibrary },
    { name: "Google Books", fn: lookupGoogleBooks },
  ];
  for (const src of fallbacks) {
    try {
      const result = await src.fn(isbn);
      if (result && result.title) {
        fillBookFields(isbn, result);
        setLookupStatus(
          `Details filled from ${src.name} ✓ — add condition & price.`
        );
        return;
      }
    } catch (e) {
      console.error(src.name, "lookup error:", e);
    }
  }

  setLookupStatus("Not found — please type the details in.");
}

// Persist a new listing to Supabase (Step 2). Ensures the catalog book row
// exists (by ISBN), then inserts the listing under the logged-in user. Photos
// are a later step; the grid uses the book's cover (fallback image for now).
async function handleSellBook(e) {
  e.preventDefault();

  const formData = new FormData(e.target);
  const title = (formData.get("bookTitle") || "").trim();
  const author = (formData.get("bookAuthor") || "").trim();
  const isbn = (formData.get("bookISBN") || "").replace(/[\s-]/g, "");
  const condition = formData.get("bookCondition");
  const price = parseFloat(formData.get("bookPrice"));
  const description = (formData.get("bookDescription") || "").trim();
  const photos = Array.from(formData.getAll("bookPhoto")).filter(
    (f) => f instanceof File && f.size > 0
  );

  // Validate (DB also enforces these via CHECK constraints). A known catalog
  // book id (pre-filled from shelf / Add & List) stands in for the ISBN —
  // pre-ISBN era books have none and are still listable.
  if (!currentListingBookId && !/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) {
    showToast("Please enter a valid ISBN — 10 or 13 digits.", "error");
    return;
  }
  if (!(price >= 0.01 && price <= 9999.99)) {
    showToast("Please enter a price between $0.01 and $9999.99.", "error");
    return;
  }
  if (description.length > 500) {
    showToast("Description must be 500 characters or fewer.", "error");
    return;
  }
  if (photos.length > 5) {
    showToast("You can add up to 5 photos of your book.", "error");
    return;
  }
  const MAX_PHOTO_BYTES = 5 * 1024 * 1024; // matches the bucket's 5 MB cap
  const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
  if (photos.some((f) => !ALLOWED_TYPES.includes(f.type))) {
    showToast("Photos must be JPEG, PNG, or WebP images.", "error");
    return;
  }
  if (photos.some((f) => f.size > MAX_PHOTO_BYTES)) {
    showToast("Each photo must be 5 MB or smaller.", "error");
    return;
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    if (!(await ensureSellerName())) return; // every listing says whose shelf it is on
    const coverUrl = pendingCover.isbn === isbn ? pendingCover.url : null;
    const bookId =
      currentListingBookId || (await ensureBook({ isbn, title, author, coverUrl }));
    const {
      data: { user },
    } = await supabaseClient.auth.getUser();

    const { data: listing, error } = await supabaseClient
      .from("listings")
      .insert({
        user_id: user.id,
        book_id: bookId,
        price,
        condition,
        description: description || null,
        status: "active",
        shelf_entry_id: currentListingShelfEntryId || null,
      })
      .select("id")
      .single();
    if (error) throw error;

    // metric: an Add & List flow completed — the seller actually submitted.
    loopListingCreated();

    // Photos must be uploaded AFTER the listing exists: the Storage + table RLS
    // policies require the path's first folder to be a listing the user owns.
    const photoWarning = await uploadListingPhotos(listing.id, photos);

    closeModal("sellModal");
    e.target.reset();
    _resetSellLinkage();
    hideSellCoverPreview();
    showToast(
      photoWarning
        ? "Book listed, but some photos didn't upload. You can edit the listing later."
        : "Book listed successfully!",
      photoWarning ? "info" : "success",
      photoWarning ? 5000 : 3500
    );
    showBuyBooks(); // back to the homepage...
    loadHomepageSections(); // ...where the new listing now appears
  } catch (err) {
    console.error("Failed to list book:", err);
    showToast("Sorry, something went wrong listing your book. Please try again.", "error");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// Ensure a catalog book row exists for this ISBN; return its book_id. Reuses an
// existing row (so multiple sellers share one canonical book) and only inserts
// when the ISBN is new.
async function ensureBook({ isbn, title, author, coverUrl }) {
  const { data: existing, error: selErr } = await supabaseClient
    .from("books")
    .select("id, title")
    .eq("isbn", isbn)
    .maybeSingle();
  if (selErr) throw selErr;
  if (existing) {
    // Browser cannot UPDATE books (§6.1 append-only). If an older failed lookup
    // left a placeholder "ISBN: ..." title and we now have a real title (from
    // Open Library or manual entry), ask isbn-lookup to repair it server-side.
    if (isPlaceholderTitle(existing.title) && title && !isPlaceholderTitle(title)) {
      try {
        await supabaseClient.functions.invoke("isbn-lookup", {
          body: { isbn, title, author: author || null, coverUrl: coverUrl || null },
        });
      } catch (e) {
        console.warn("Could not repair placeholder book row:", e);
      }
    }
    return existing.id;
  }

  const { data: created, error: insErr } = await supabaseClient
    .from("books")
    .insert({ isbn, title, author, cover_url: coverUrl || null })
    .select("id")
    .single();
  if (!insErr) return created.id;

  // Race: another insert won the UNIQUE(isbn) between our select and insert.
  if (insErr.code === "23505") {
    const { data: again } = await supabaseClient
      .from("books")
      .select("id")
      .eq("isbn", isbn)
      .maybeSingle();
    if (again) return again.id;
  }
  throw insErr;
}

// Upload listing photos to the private `listing-photos` bucket under
// `<listingId>/...` (the path the RLS policies key off), then record one
// listing_photos row per file. The listing already exists, so we never throw —
// we return true if anything failed so the caller can soften its message.
async function uploadListingPhotos(listingId, photos) {
  let hadFailure = false;

  for (let i = 0; i < photos.length; i++) {
    const file = photos[i];
    const ext = (file.name.split(".").pop() || "jpg").toLowerCase();
    const path = `${listingId}/${i}-${Date.now()}.${ext}`;

    const { error: upErr } = await supabaseClient.storage
      .from("listing-photos")
      .upload(path, file, { contentType: file.type, upsert: false });
    if (upErr) {
      console.error("Photo upload failed:", upErr);
      hadFailure = true;
      continue;
    }

    // Store the storage PATH (bucket is private; reads use signed URLs).
    const { error: rowErr } = await supabaseClient
      .from("listing_photos")
      .insert({ listing_id: listingId, photo_url: path, display_order: i });
    if (rowErr) {
      console.error("Photo record insert failed:", rowErr);
      // Do not leave an object behind when its metadata row cannot be saved.
      const { error: cleanupErr } = await supabaseClient.storage
        .from("listing-photos")
        .remove([path]);
      if (cleanupErr) console.error("Failed to roll back photo upload:", cleanupErr);
      hadFailure = true;
    }
  }

  return hadFailure;
}

// Remove a listing's private Storage objects before its DB row disappears or
// becomes sold. Storage is not covered by Postgres ON DELETE CASCADE, and the
// DELETE policy needs the owning listing row to exist while removal happens.
async function cleanupListingPhotos(listingId) {
  const { data: photos, error: loadErr } = await supabaseClient
    .from("listing_photos")
    .select("photo_url")
    .eq("listing_id", listingId);
  if (loadErr) {
    console.error("Photo cleanup lookup failed:", loadErr);
    return false;
  }

  const paths = (photos || []).map((photo) => photo.photo_url).filter(Boolean);
  if (paths.length > 0) {
    const { error: storageErr } = await supabaseClient.storage
      .from("listing-photos")
      .remove(paths);
    if (storageErr) {
      console.error("Photo Storage cleanup failed:", storageErr);
      return false;
    }
  }

  // Needed for sold listings, which remain in the DB. Delete listings cascade
  // these rows, but doing it here makes the helper safe for both paths.
  const { error: rowsErr } = await supabaseClient
    .from("listing_photos")
    .delete()
    .eq("listing_id", listingId);
  if (rowsErr) {
    console.error("Photo metadata cleanup failed:", rowsErr);
    return false;
  }
  return true;
}

// Load user listings
// My Shelf: the logged-in user's own listings, read from Supabase (all
// statuses), with working edit/mark-sold/delete. (RLS lets a user see and
// modify only their own rows.)
async function loadUserListings() {
  const userListingsDiv = document.getElementById("userListings");
  userListingsDiv.innerHTML = "<p>Loading your listings…</p>";

  const {
    data: { user },
  } = await supabaseClient.auth.getUser();
  if (!user) {
    userListingsDiv.innerHTML = "<p>Please log in to see your listings.</p>";
    return;
  }

  const { data, error } = await supabaseClient
    .from("listings")
    .select("id, price, condition, status, description, books!inner(title, author, cover_url)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Failed to load your listings:", error);
    userListingsDiv.innerHTML =
      "<p>Couldn't load your listings. Please try again.</p>";
    return;
  }

  myListings = data || [];

  if (myListings.length === 0) {
    userListingsDiv.innerHTML =
      '<p>You haven\'t listed any books yet. <a href="#" onclick="showSellModal()">List your first book!</a></p>';
    return;
  }

  userListingsDiv.innerHTML = "";
  myListings.forEach((row) => {
    const book = row.books || {};
    const priceLabel = `$${Number(row.price).toFixed(2)}`;
    const isActive = row.status === "active";
    const listingCard = document.createElement("div");
    listingCard.className = "listing-card";
    listingCard.innerHTML = `
      <div class="listing-main">
        <img class="listing-cover" src="${escapeHTML(book.cover_url || "")}" alt="${escapeHTML(book.title)}"
          loading="lazy" onerror="this.style.display='none'">
        <div class="listing-info">
          <h4>${escapeHTML(book.title)}</h4>
          <p>by ${escapeHTML(book.author)}</p>
          <p>Condition: ${formatCondition(row.condition)}</p>
          <p class="listing-price">${priceLabel}</p>
          <p>Status: ${escapeHTML(row.status)}</p>
        </div>
      </div>
      <div class="listing-actions">
        <button class="btn btn-secondary btn-small" onclick="editListing('${row.id}')">
          <i class="fas fa-edit"></i> Edit price
        </button>
        ${
          isActive
            ? `<button class="btn btn-secondary btn-small" onclick="markAsSold('${row.id}')">
          <i class="fas fa-check"></i> Mark sold
        </button>`
            : ""
        }
        <button class="btn btn-primary btn-small" onclick="deleteListing('${row.id}')">
          <i class="fas fa-trash"></i> Delete
        </button>
      </div>
    `;
    userListingsDiv.appendChild(listingCard);
  });

}

// Buy book functionality (Phase 1: visual only — no real payment; Stripe is Phase 3)
// Book detail page: fetch the full listing by id and show it as a toggled
// "page" (same display-toggle approach as homepage/dashboard; no routing).
async function viewListing(listingId) {
  setRoute("#/listing/" + encodeURIComponent(listingId));
  const detail = document.getElementById("bookDetail");

  // Show the detail page immediately with a loading state.
  _showOnlyPage("bookDetail");
  document.getElementById("detailEnrichment").innerHTML = "";
  window.scrollTo({ top: 0, behavior: "smooth" });

  const { data, error } = await supabaseClient
    .from("listings")
    .select(
      "id, user_id, price, condition, created_at, description, book_id, books!inner(title, author, cover_url, isbn)"
    )
    .eq("id", listingId)
    .single();

  if (error || !data) {
    console.error("Failed to load listing:", error);
    document.getElementById("detailTitle").textContent =
      "Sorry, we couldn't load this book.";
    document.getElementById("detailAuthor").textContent = "";
    document.getElementById("detailIsbn").textContent = "";
    document.getElementById("detailPrice").textContent = "";
    document.getElementById("detailDescription").textContent = "";
    document.getElementById("detailCondition").textContent = "";
    document.getElementById("detailGallery").innerHTML = "";
    document.getElementById("detailWantCount").textContent = "";
    document.getElementById("discussionPosts").innerHTML = "";
    document.getElementById("discussionForm").style.display = "none";
    document.getElementById("discussionAuthPrompt").style.display = "none";
    document.getElementById("detailInterestBtn").style.display = "none";
    document.getElementById("detailReportBtn").style.display = "none";
    return;
  }

  currentDetailId = data.id;
  renderBook(normalizeBook(data), {
    myListingId: data.id,
    price: data.price,
    condition: data.condition,
    description: data.description,
    isListedLocally: true,
  }, "full");

  // Report link (§6.2) — for other people's listings only
  const reportBtn = document.getElementById("detailReportBtn");
  if (currentUserId && currentUserId !== data.user_id) {
    reportBtn.style.display = "inline-flex";
    reportBtn.onclick = () =>
      openReportModal("listing", data.id, {
        owner_id: data.user_id,
        title: data.books?.title || null,
        isbn: data.books?.isbn || null,
        price: data.price,
      }, "Report listing");
  } else {
    reportBtn.style.display = "none";
  }

  _setupInterestButton({ id: data.id, sellerId: data.user_id, title: data.books?.title });

  // Hardcover enrichment (non-blocking; fills in below the ISBN line).
  runBookEnrichment(data.books?.isbn, data.id, data.books?.title, data.books?.author);

  // Show want count (async; page is already visible)
  if (data.book_id) {
    const wantEl = document.getElementById("detailWantCount");
    supabaseClient
      .from("shelf_entries")
      .select("*", { count: "exact", head: true })
      .eq("book_id", data.book_id)
      .eq("shelf_type", "want")
      .then(({ count }) => {
        if (currentDetailId !== data.id || !wantEl || !count) return;
        const label = count === 1 ? "person wants" : "people want";
        wantEl.innerHTML =
          `<i class="fas fa-heart"></i> ${count} ${label} this book`;
      });
  }

  // Show seller name + trust signals (§3.2: member-since, shelf size,
  // follower count, active listings — reader identity, not just a name).
  // Async; page is already visible. Guarded on data.id like the want-count
  // fetch above, so a fast navigate-away can't paint a stale listing.
  const sellerEl = document.getElementById("detailSeller");
  const trustEl = document.getElementById("detailSellerTrust");
  if (sellerEl && data.user_id) {
    const sellerId = data.user_id;
    sellerEl.innerHTML = bookshelfLink(sellerId);
    Promise.all([
      supabaseClient.from("profiles").select("username, created_at").eq("id", sellerId).maybeSingle(),
      supabaseClient.from("shelf_entries").select("*", { count: "exact", head: true }).eq("user_id", sellerId),
      supabaseClient.from("follows").select("*", { count: "exact", head: true }).eq("followed_id", sellerId),
      supabaseClient.from("listings").select("*", { count: "exact", head: true }).eq("user_id", sellerId).eq("status", "active"),
    ]).then(([profileRes, shelfRes, followerRes, listingsRes]) => {
      if (currentDetailId !== data.id) return;
      const profile = profileRes.data;
      sellerEl.innerHTML = bookshelfLink(sellerId, profile?.username);
      if (!trustEl) return;
      const parts = [];
      if (profile?.created_at) parts.push("Member since " + _formatMemberSince(profile.created_at));
      const shelfCount = shelfRes.count || 0;
      if (shelfCount) parts.push(`${shelfCount} book${shelfCount === 1 ? "" : "s"} on shelf`);
      const followerCount = followerRes.count || 0;
      if (followerCount) parts.push(`${followerCount} follower${followerCount === 1 ? "" : "s"}`);
      const listingCount = listingsRes.count || 0;
      if (listingCount) parts.push(`${listingCount} active listing${listingCount === 1 ? "" : "s"}`);
      trustEl.textContent = parts.join(" · ");
    });
  }

  renderDetailGallery(data.id, normalizeBook(data));
  loadDiscussion(data.book_id, data.id);
}

// Fetch this listing's photos and render them as a gallery. The bucket is
// private, so each stored path is turned into a short-lived signed URL.
async function renderDetailGallery(listingId, book) {
  const gallery = document.getElementById("detailGallery");
  gallery.innerHTML = "";

  const { data: rows, error } = await supabaseClient
    .from("listing_photos")
    .select("photo_url, display_order")
    .eq("listing_id", listingId)
    .order("display_order", { ascending: true });
  if (error || !rows || rows.length === 0) return fillMissingCover(book, listingId); // cover alone is fine

  const paths = rows.map((r) => r.photo_url);
  const { data: signed, error: signErr } = await supabaseClient.storage
    .from("listing-photos")
    .createSignedUrls(paths, 3600);
  if (signErr || !signed) {
    console.error("Failed to sign photo URLs:", signErr);
    return;
  }

  // Bail if the user navigated away while we were fetching.
  if (currentDetailId !== listingId) return;

  if ((!book.coverUrl || isBorrowedCover(book.coverUrl)) && signed[0]?.signedUrl) setDetailCover(book, signed[0].signedUrl);

  signed.forEach((item) => {
    if (!item.signedUrl) return;
    const img = document.createElement("img");
    img.className = "detail-thumb";
    img.loading = "lazy";
    img.src = item.signedUrl;
    img.alt = "Book photo";
    gallery.appendChild(img);
  });
}

// ─── Discussion ───────────────────────────────────────────────────────────────

let currentDiscussionBookId = null;

async function loadDiscussion(bookId, listingId) {
  currentDiscussionBookId = bookId;
  const postsEl  = document.getElementById("discussionPosts");
  const formEl   = document.getElementById("discussionForm");
  const authEl   = document.getElementById("discussionAuthPrompt");
  if (!postsEl) return;

  postsEl.innerHTML = '<p class="discussion-empty">Loading…</p>';
  formEl.style.display = "none";
  authEl.style.display = "none";

  const { data: posts, error } = await supabaseClient
    .from("discussion_posts")
    .select("id, body, created_at, user_id")
    .eq("book_id", bookId)
    .order("created_at", { ascending: true })
    .limit(100);

  if (currentDetailId !== listingId) return;

  if (error) {
    postsEl.innerHTML = '<p class="discussion-empty">Couldn\'t load discussion.</p>';
    return;
  }

  // Batch-fetch usernames for all unique authors in one query.
  let profileMap = {};
  if (posts && posts.length > 0) {
    const userIds = [...new Set(posts.map(p => p.user_id))];
    const { data: profiles } = await supabaseClient
      .from("profiles")
      .select("id, username")
      .in("id", userIds);
    if (profiles) profiles.forEach(p => { profileMap[p.id] = p.username; });
  }

  if (currentDetailId !== listingId) return;

  _renderDiscussionPosts(posts || [], profileMap);

  if (isLoggedIn) {
    formEl.style.display = "block";
    authEl.style.display = "none";
  } else {
    formEl.style.display = "none";
    authEl.style.display = "block";
  }
}

function _renderDiscussionPosts(posts, profileMap) {
  const postsEl = document.getElementById("discussionPosts");
  if (!postsEl) return;
  if (posts.length === 0) {
    postsEl.innerHTML =
      '<p class="discussion-empty">No posts yet — be the first to start the conversation!</p>';
    return;
  }
  postsEl.innerHTML = posts.map(p => {
    const name = escapeHTML(profileMap[p.user_id] || "BookSharez reader");
    const time = _relativeTime(p.created_at);
    const body = escapeHTML(p.body);
    const isOwn = currentUserId && currentUserId === p.user_id;
    const del = isOwn
      ? `<button type="button" class="discussion-delete" onclick="deleteDiscussionPost('${p.id}')">` +
        `<i class="fas fa-trash"></i></button>`
      : "";
    // UUID args only — reportDiscussionPost reads the excerpt from the DOM
    const report = !isOwn && isLoggedIn
      ? `<button type="button" class="discussion-report" onclick="reportDiscussionPost('${p.id}', '${p.user_id}')">` +
        `<i class="fas fa-flag"></i> Report</button>`
      : "";
    return `<div class="discussion-post" data-id="${p.id}">
      <div class="discussion-post-header">
        <a href="#" class="discussion-username"
           onclick="viewProfile('${p.user_id}'); return false;">${name}</a>
        <span class="discussion-time">${time}</span>
        ${del}${report}
      </div>
      <div class="discussion-post-body">${body}</div>
    </div>`;
  }).join("");
}

async function submitDiscussionPost() {
  if (!isLoggedIn || !currentDiscussionBookId) return;
  const input = document.getElementById("discussionInput");
  const body  = input.value.trim();
  if (!body) return;

  const btn = document.querySelector("#discussionForm .btn");
  btn.disabled    = true;
  btn.textContent = "Posting…";

  const { error } = await supabaseClient
    .from("discussion_posts")
    .insert({ book_id: currentDiscussionBookId, user_id: currentUserId, body });

  btn.disabled   = false;
  btn.innerHTML  = "Post";

  if (error) { showToast("Couldn't post. Please try again.", "error"); return; }

  input.value = "";
  document.getElementById("discussionCharCount").textContent = "0 / 2000";
  loadDiscussion(currentDiscussionBookId, currentDetailId);
}

async function deleteDiscussionPost(postId) {
  if (!(await confirmAction("Delete this post?", { title: "Delete post", confirmText: "Delete", danger: true }))) return;
  const { error } = await supabaseClient
    .from("discussion_posts")
    .delete()
    .eq("id", postId);
  if (!error) loadDiscussion(currentDiscussionBookId, currentDetailId);
}

// "Member since Jul 2026" — coarser than _relativeTime on purpose; a seller
// trust signal cares about tenure, not precise recency.
function _formatMemberSince(iso) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", year: "numeric" });
}

function _relativeTime(iso) {
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1)  return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7)  return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

// ─── end Discussion ────────────────────────────────────────────────────────────

// Return from the detail page to the browse grid.
function backToBrowse() {
  setRoute("#/");
  _showOnlyPage("homepage");
  document.getElementById("detailEnrichment").innerHTML = "";
  currentDetailId = null;
}

// ---------------------------------------------------------------------------
// "I'm interested" (db/listing_interest.sql)
// ---------------------------------------------------------------------------
// The buyer leaves a note saying how to reach them; a SECURITY DEFINER trigger
// turns it into an 'interested' notification for the seller. No payments: the
// two people arrange the sale themselves.

let _interestListing = null; // { id, sellerId, title }

// Set up the button on the single-listing page: hidden on your own listing,
// "Interest sent" if this buyer has already written to the seller.
function _setupInterestButton(listing) {
  const btn = document.getElementById("detailInterestBtn");
  btn.style.display = currentUserId === listing.sellerId ? "none" : "inline-flex";
  btn.disabled = false;
  btn.innerHTML = '<i class="fas fa-hand-paper"></i> I\'m interested';
  btn.onclick = () => _openInterestModal(listing);
  if (!currentUserId || currentUserId === listing.sellerId) return;
  supabaseClient
    .from("listing_interests")
    .select("id")
    .eq("listing_id", listing.id)
    .eq("buyer_id", currentUserId)
    .limit(1)
    .then(({ data }) => { if (data && data.length) _showInterestSent(listing.id); });
}

function _openInterestModal(listing) {
  if (!isLoggedIn) {
    showToast("Please log in first, so the seller knows who is interested.", "info");
    showLogin();
    return;
  }
  // The page may have been opened before logging in.
  if (listing.sellerId === currentUserId) {
    showToast("This is your own listing.", "info");
    return;
  }
  _interestListing = listing;
  document.getElementById("interestModalTitle").textContent =
    listing.title ? `I'm interested in "${listing.title}"` : "I'm interested";
  document.getElementById("interestMessage").value = "";
  document.getElementById("interestStatus").textContent = "";
  document.getElementById("interestModal").style.display = "block";
}

async function handleSubmitInterest(e) {
  e.preventDefault();
  const listing = _interestListing;
  if (!listing) return;
  const statusEl = document.getElementById("interestStatus");
  const submitBtn = document.getElementById("interestSubmitBtn");
  const message = document.getElementById("interestMessage").value.trim();
  if (!message) {
    statusEl.textContent = "Tell the seller how to reach you first.";
    return;
  }
  statusEl.textContent = "Sending…";
  submitBtn.disabled = true;
  const { error } = await supabaseClient.from("listing_interests").insert({
    listing_id: listing.id,
    buyer_id: currentUserId,
    message,
  });
  submitBtn.disabled = false;

  if (error && error.code !== "23505") { // 23505: already sent
    console.error("Couldn't send interest:", error);
    statusEl.textContent = error.code === "42501"
      ? "This book is no longer for sale."
      : "Couldn't send this. Your note was not delivered. Please try again later.";
    return;
  }
  closeModal("interestModal");
  _showInterestSent(listing.id);
  showToast(error
    ? "You already sent this seller a note about this book."
    : "Sent. The seller can see your note and contact you.", error ? "info" : "success", 5000);
}

function _showInterestSent(listingId) {
  if (currentDetailId !== listingId) return; // another book is on screen now
  const btn = document.getElementById("detailInterestBtn");
  btn.disabled = true;
  btn.innerHTML = '<i class="fas fa-check"></i> Interest sent';
}

// Shared helper: resolve book_id (via ensureBook if external) and upsert into shelf_entries.
async function _ensureShelfEntry(book, shelfType) {
  let bookId = book.bookId || null;
  if (!bookId) {
    if (!book.isbn) {
      showToast("This edition has no ISBN — add it with the scanner's cover capture first.", "info", 5000);
      return null;
    }
    bookId = await ensureBook({
      isbn: book.isbn,
      title: book.title,
      author: book.author,
      coverUrl: book.coverUrl || null,
    });
  }

  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) { showLogin(); return null; }

  const { data: existing, error: existingErr } = await supabaseClient
    .from("shelf_entries")
    .select("id")
    .eq("user_id", user.id)
    .eq("book_id", bookId)
    .eq("shelf_type", shelfType)
    .maybeSingle();
  if (existingErr) throw existingErr;
  if (existing) return { bookId, entryId: existing.id, alreadyExisted: true };

  const { data: entry, error } = await supabaseClient
    .from("shelf_entries")
    .upsert(
      { user_id: user.id, book_id: bookId, shelf_type: shelfType },
      { onConflict: "user_id,book_id,shelf_type" }
    )
    .select("id")
    .single();
  if (error || !entry) throw error || new Error("Missing shelf entry id");

  return { bookId, entryId: entry.id, alreadyExisted: false };
}

// Universal card HAVE IT flow:
// 1) Add book to user's "Books I Have" shelf.
// 2) Ask if they want to sell it -> yes opens the pre-filled sell card.
async function haveBookFromCard(book) {
  if (!book) return;
  if (!isLoggedIn) {
    showToast("Please log in or continue with Google to add books to your bookshelf.", "info");
    showLogin();
    return;
  }

  try {
    const saved = await _ensureShelfEntry(book, "have");
    if (!saved) return;
    markOnShelf(book, "have", saved.entryId);

    loadShelfHave();
    showToast(`Added "${book.title || "this book"}" to your Books I Have shelf.`, "success");

    const wantsToSell = await confirmAction(
      `"${book.title || "this book"}" is now in your Books I Have shelf. Do you want to sell it?`,
      { title: "Want to sell it?", confirmText: "Yes, Sell It", cancelText: "Not Now" }
    );
    if (wantsToSell) {
      _openSellModalPrefilled(
        { isbn: book.isbn, title: book.title, author: book.author, cover_url: book.coverUrl || null },
        saved.entryId,
        "Confirm condition and price to list for sale.",
        saved.bookId
      );
    }
  } catch (err) {
    console.error("Failed to add book to Have shelf:", err);
    showToast("Sorry, couldn't add this book to your shelf. Please try again.", "error");
  }
}

// Universal card WANT IT flow:
// 1) Add book to user's "Books I Want" shelf.
// 2) Toast "Added to the Want section of your Bookshelf."
// 3) Navigate to the book's page, which shows member offers (if any) or the
//    inline Amazon & AbeBooks store cards (no floating modal).
async function wantBookFromCard(book) {
  if (!book) return;
  if (!isLoggedIn) {
    showToast("Please log in or continue with Google to add books to your want list.", "info");
    showLogin();
    return;
  }

  try {
    const saved = await _ensureShelfEntry(book, "want");
    if (!saved) return;
    markOnShelf(book, "want", saved.entryId);

    if (saved.alreadyExisted) {
      showToast("Already on your Want List!", "info");
    } else {
      loadShelfWant();
      showToast("Added to the Want section of your Bookshelf.", "success");
    }
  } catch (err) {
    console.error("Failed to add book to Want shelf:", err);
    showToast("Sorry, couldn't add this book to your want list. Please try again.", "error");
  }
}

// Edit a listing's price (basic; condition/description editing can follow).
async function editListing(listingId) {
  const current = myListings.find((l) => l.id === listingId);
  if (!current) return;

  const input = await promptValue(
    "New price (USD):",
    Number(current.price).toFixed(2),
    { title: "Edit price", confirmText: "Update", inputType: "number", inputMode: "decimal", step: "0.01" }
  );
  if (input === null) return; // cancelled
  const price = parseFloat(input);
  if (!(price >= 0.01 && price <= 9999.99)) {
    showToast("Please enter a price between $0.01 and $9999.99.", "error");
    return;
  }

  const { error } = await supabaseClient
    .from("listings")
    .update({ price })
    .eq("id", listingId);
  if (error) {
    console.error("Edit failed:", error);
    showToast("Couldn't update the price. Please try again.", "error");
    return;
  }
  await loadUserListings();
  loadFeaturedBooks();
  showToast("Price updated.", "success");
}

// Mark a listing as sold (removes it from public browse; stays on My Shelf).
async function markAsSold(listingId) {
  if (!(await confirmAction("Mark this listing as sold?", { title: "Mark as sold", confirmText: "Mark sold" }))) return;

  const { error } = await supabaseClient
    .from("listings")
    .update({ status: "sold" })
    .eq("id", listingId);
  if (error) {
    console.error("Mark-sold failed:", error);
    showToast("Couldn't update the listing. Please try again.", "error");
    return;
  }
  const photosRemoved = await cleanupListingPhotos(listingId);
  await loadUserListings();
  loadFeaturedBooks();
  showToast(
    photosRemoved
      ? "Marked as sold."
      : "Marked as sold, but some photo cleanup failed. Delete the listing later to retry cleanup.",
    photosRemoved ? "success" : "info",
    photosRemoved ? 3500 : 6000
  );
}

// Delete a listing for good.
async function deleteListing(listingId) {
  if (!(await confirmAction("Are you sure you want to delete this listing?", { title: "Delete listing", confirmText: "Delete", danger: true }))) return;

  if (!(await cleanupListingPhotos(listingId))) {
    showToast("Couldn't remove the listing photos, so the listing was not deleted. Please try again.", "error", 5000);
    return;
  }

  const { error } = await supabaseClient
    .from("listings")
    .delete()
    .eq("id", listingId);
  if (error) {
    console.error("Delete failed:", error);
    showToast("Couldn't delete the listing. Please try again.", "error");
    return;
  }
  await loadUserListings();
  loadFeaturedBooks();
  showToast("Listing deleted.", "success");
}

// Close modal
function closeModal(modalId) {
  document.getElementById(modalId).style.display = "none";
  if (modalId === "sellModal") _resetSellLinkage();
}

// Utility function to handle responsive behavior
function handleResize() {
  if (window.innerWidth <= 768) {
    // Mobile adjustments. Padding would squeeze the profile picture to nothing.
    document.querySelectorAll(".btn:not(.user-avatar-btn)").forEach((btn) => {
      btn.style.fontSize = "0.85rem";
      btn.style.padding = "0.6rem 1.2rem";
    });
  }
}

window.addEventListener("resize", handleResize);
handleResize(); // Call on load

// Navigate from a shelf card to the browse grid, searching by ISBN (exact) or
// title (fallback). ISBN gives the cleanest single-book result.
function searchByAuthor(author) {
  setRoute("#/");
  _showOnlyPage("homepage");
  document.getElementById("searchInput").value = author;
  searchBooks();
}

function browseBook(isbn, title) {
  setRoute("#/");
  const term = isbn || title;
  _showOnlyPage("homepage");
  document.getElementById("searchInput").value = term;
  searchBooks();
}

// Open the unified book page for a catalog book (architecture §5.4): book
// metadata + its community seller offers (primary) + affiliate offers + want
// count + discussion. Uses book_id, so no external API calls are needed.
async function browseBookById(bookId, title) {
  setRoute("#/book/" + encodeURIComponent(bookId));
  _showOnlyPage("bookDetail");
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Show the title immediately so the page isn't blank while we fetch.
  document.getElementById("detailTitle").textContent = title || "Book";

  // Fetch the catalog book row and its active listings in parallel.
  const [bookRes, listingRes] = await Promise.all([
    supabaseClient
      .from("books")
      .select("id, isbn, title, author, cover_url")
      .eq("id", bookId)
      .maybeSingle(),
    applySort(baseListingsQuery().eq("book_id", bookId), currentSort()),
  ]);

  const book = bookRes.data
    ? normalizeBook(bookRes.data)
    : normalizeBook({ id: bookId, title });
  _renderBookPage(book, (listingRes && listingRes.data) || []);
}

// ─────────────────────────────────────────────────────────────────────────────
// Book search via Google Books API (title/author — both modals share this)
// ─────────────────────────────────────────────────────────────────────────────

// isbn10to13Client / searchGoogleBooks / searchOpenLibrary / searchBooksAPI
// moved to js/api-lookup.js (imported at the top of this file).

// Render search results into a container div; onSelect(book) is called on click.
function renderBookSearchResults(results, container, onSelect) {
  container.innerHTML = "";
  results.forEach((book) => {
    const item = document.createElement("div");
    item.style.cssText =
      "display:flex;gap:0.75rem;align-items:center;padding:0.5rem 0.75rem;" +
      "cursor:pointer;border-bottom:1px solid #f0f0f0;";
    item.onmouseenter = () => { item.style.background = "#f8f9fa"; };
    item.onmouseleave = () => { item.style.background = ""; };
    const img = document.createElement("img");
    img.loading = "lazy";
    img.src = book.cover || "";
    img.alt = "";
    img.style.cssText = "width:36px;height:50px;object-fit:cover;border-radius:4px;flex-shrink:0;";
    img.style.background = `url("${FALLBACK_COVER}") center / cover`; // shows while the picture loads
    img.onerror = () => { img.onerror = null; img.src = FALLBACK_COVER; };
    const meta = document.createElement("div");
    meta.style.minWidth = "0";
    const titleEl = document.createElement("div");
    titleEl.style.cssText = "font-weight:600;font-size:0.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    titleEl.textContent = book.title;
    const subEl = document.createElement("div");
    subEl.style.cssText = "color:#666;font-size:0.8rem;";
    subEl.textContent = book.author + (book.year ? " · " + book.year : "");
    meta.appendChild(titleEl);
    meta.appendChild(subEl);
    if (book.detail) {
      const detailEl = document.createElement("div");
      detailEl.style.cssText = "color:#666;font-size:0.8rem;";
      detailEl.textContent = book.detail;
      meta.appendChild(detailEl);
    }
    item.appendChild(img);
    item.appendChild(meta);
    item.onclick = () => onSelect(book);
    container.appendChild(item);
  });
}

// ── Shelf modal search ────────────────────────────────────────────────────────

async function searchShelfBooks() {
  const query = document.getElementById("shelfSearchQuery").value.trim();
  if (!query) return;
  const statusEl = document.getElementById("shelfSearchStatus");
  const resultsDiv = document.getElementById("shelfSearchResults");
  statusEl.textContent = "Searching…";
  resultsDiv.style.display = "none";
  try {
    const results = await searchBooksAPI(query);
    if (!results.length) {
      statusEl.textContent = "No results found — try different terms or enter the ISBN directly.";
      return;
    }
    statusEl.textContent = "";
    resultsDiv.style.cssText =
      "display:block;max-height:240px;overflow-y:auto;" +
      "border:1px solid #e9ecef;border-radius:8px;margin-bottom:0.75rem;";
    renderBookSearchResults(results, resultsDiv, (book) => {
      selectShelfBook(book.isbn, book.title, book.author, book.cover);
    });
  } catch (e) {
    console.error("Shelf book search failed:", e);
    statusEl.textContent = "Search failed. Please try again.";
  }
}

function selectShelfBook(isbn, title, author, coverUrl) {
  document.getElementById("shelfISBN").value = isbn;
  document.getElementById("shelfTitle").value = title;
  document.getElementById("shelfAuthor").value = author || "";
  pendingCover = { isbn, url: coverUrl || null };
  document.getElementById("shelfSearchResults").style.display = "none";
  document.getElementById("shelfSearchQuery").value = title;
  document.getElementById("shelfSearchStatus").textContent = `"${title}" selected ✓`;
  document.getElementById("shelfIsbnStatus").textContent = "";
  showShelfCoverPreview(isbn, coverUrl);
}

// ── Sell modal search ─────────────────────────────────────────────────────────

async function searchSellBooks() {
  const query = document.getElementById("sellSearchQuery").value.trim();
  if (!query) return;
  const statusEl = document.getElementById("sellSearchStatus");
  const resultsDiv = document.getElementById("sellSearchResults");
  statusEl.textContent = "Searching…";
  resultsDiv.style.display = "none";
  try {
    const results = await searchBooksAPI(query);
    if (!results.length) {
      statusEl.textContent = "No results found — try different terms or enter the ISBN directly.";
      return;
    }
    statusEl.textContent = "";
    resultsDiv.style.cssText =
      "display:block;max-height:240px;overflow-y:auto;" +
      "border:1px solid #e9ecef;border-radius:8px;margin-bottom:0.75rem;";
    renderBookSearchResults(results, resultsDiv, (book) => {
      selectSellBook(book.isbn, book.title, book.author, book.cover);
    });
  } catch (e) {
    console.error("Sell book search failed:", e);
    statusEl.textContent = "Search failed. Please try again.";
  }
}

function selectSellBook(isbn, title, author, coverUrl) {
  _resetSellLinkage(); // a different book replaces any pre-filled shelf link
  document.getElementById("bookISBN").value = isbn;
  document.getElementById("bookTitle").value = title;
  document.getElementById("bookAuthor").value = author || "";
  pendingCover = { isbn, url: coverUrl || null };
  showSellCoverPreview(coverUrl || null, title);
  document.getElementById("sellSearchResults").style.display = "none";
  document.getElementById("sellSearchQuery").value = title;
  document.getElementById("sellSearchStatus").textContent = `"${title}" selected ✓`;
  setLookupStatus("");
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2: Shelf system
// ─────────────────────────────────────────────────────────────────────────────

function showAddToShelfModal(defaultType = "have") {
  if (!isLoggedIn) { showLogin(); return; }
  document.getElementById("shelfType").value = defaultType;
  document.getElementById("shelfISBN").value = "";
  document.getElementById("shelfTitle").value = "";
  document.getElementById("shelfAuthor").value = "";
  document.getElementById("shelfIsbnStatus").textContent = "";
  document.getElementById("shelfSearchQuery").value = "";
  document.getElementById("shelfSearchStatus").textContent = "";
  document.getElementById("shelfSearchResults").style.display = "none";
  document.getElementById("shelfSearchResults").innerHTML = "";
  hideShelfCoverPreview();
  document.getElementById("addToShelfModal").style.display = "block";
}

let _shelfCoverRequest = 0;

function hideShelfCoverPreview() {
  _shelfCoverRequest++; // ignore images still loading for the previous book
  document.getElementById("shelfCoverPreview").style.display = "none";
}

// Show the cover so the user can confirm the edition. Catalogs often have no
// cover link for a book, so Open Library's cover-by-ISBN is tried as well.
function showShelfCoverPreview(isbn, coverUrl) {
  hideShelfCoverPreview();
  const request = _shelfCoverRequest;
  const img = document.getElementById("shelfCoverImg");
  const note = document.getElementById("shelfCoverNote");
  const urls = [coverUrl, isbn && `https://covers.openlibrary.org/b/isbn/${isbn}-M.jpg?default=false`].filter(Boolean);
  img.style.display = "none";
  note.textContent = "Looking for the cover…";
  document.getElementById("shelfCoverPreview").style.display = "flex";

  const tryNext = () => {
    const url = urls.shift();
    if (!url) {
      note.textContent = "No cover picture found." + (isbn ? " Check that the ISBN matches the one on your book." : "");
      return;
    }
    const probe = new Image();
    probe.onload = () => {
      if (request !== _shelfCoverRequest) return;
      img.src = url;
      img.style.display = "block";
      note.textContent = isBorrowedCover(url)
        ? "This cover is from another edition, so yours may look different. Tap it to enlarge."
        : "Is this your edition? Tap the cover to enlarge it. If it isn't yours, check the ISBN on your book.";
      if (pendingCover && pendingCover.isbn === isbn) pendingCover.url = url;
    };
    probe.onerror = () => { if (request === _shelfCoverRequest) tryNext(); };
    probe.src = url;
  };
  tryNext();
}

function setShelfLookupStatus(msg) {
  const el = document.getElementById("shelfIsbnStatus");
  if (el) el.textContent = msg;
}

async function lookupShelfISBN() {
  const isbn = (document.getElementById("shelfISBN").value || "").replace(/[\s-]/g, "");
  if (!/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) {
    setShelfLookupStatus("Enter a valid ISBN (10 or 13 digits) first.");
    return;
  }
  setShelfLookupStatus("Looking up…");
  hideShelfCoverPreview();

  try {
    const result = await lookupViaEdgeFunction(isbn);
    if (result && result.title) {
      document.getElementById("shelfTitle").value = result.title;
      document.getElementById("shelfAuthor").value = result.author || "";
      pendingCover = { isbn, url: result.cover || null };
      setShelfLookupStatus("Details filled ✓");
      showShelfCoverPreview(isbn, result.cover);
      return;
    }
    if (result === null) {
      setShelfLookupStatus("Not found — please type the details in.");
      return;
    }
  } catch (e) {
    console.error("isbn-lookup unavailable, trying fallback:", e);
  }

  const fallbacks = [
    { name: "Open Library", fn: lookupOpenLibrary },
    { name: "Google Books", fn: lookupGoogleBooks },
  ];
  for (const src of fallbacks) {
    try {
      const result = await src.fn(isbn);
      if (result && result.title) {
        document.getElementById("shelfTitle").value = result.title;
        document.getElementById("shelfAuthor").value = result.author || "";
        pendingCover = { isbn, url: result.cover || null };
        setShelfLookupStatus(`Details filled from ${src.name} ✓`);
        showShelfCoverPreview(isbn, result.cover);
        return;
      }
    } catch (e) {
      console.error(src.name, "lookup error:", e);
    }
  }
  setShelfLookupStatus("Not found — please type the details in.");
}

async function handleAddToShelf(e) {
  e.preventDefault();
  const isbn = (document.getElementById("shelfISBN").value || "").replace(/[\s-]/g, "");
  const title = document.getElementById("shelfTitle").value.trim();
  const author = document.getElementById("shelfAuthor").value.trim();
  const shelfType = document.getElementById("shelfType").value;

  if (!/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) {
    showToast("Please enter a valid ISBN.", "error");
    return;
  }
  if (!title) {
    showToast("Please enter a title.", "error");
    return;
  }

  const submitBtn = e.target.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  try {
    const coverUrl = pendingCover.isbn === isbn ? pendingCover.url : null;
    const bookId = await ensureBook({ isbn, title, author, coverUrl });
    const { data: { user } } = await supabaseClient.auth.getUser();

    const { error } = await supabaseClient
      .from("shelf_entries")
      .upsert(
        { user_id: user.id, book_id: bookId, shelf_type: shelfType },
        { onConflict: "user_id,book_id,shelf_type" }
      );
    if (error) throw error;

    closeModal("addToShelfModal");
    activateDashboardTab(shelfType === "have" ? "shelf-have" : "shelf-want");
    _showOnlyPage("dashboard");
    if (shelfType === "have") loadShelfHave();
    else loadShelfWant();
  } catch (err) {
    console.error("Failed to add to shelf:", err);
    showToast("Sorry, something went wrong. Please try again.", "error");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

// Build one shelf tile (cover, title/author, management actions) for the Have /
// Want shelves. Laid out in a horizontal .shelf-grid so a shelf reads like a row
// of books, not a column of full-width cards. `salePrices` (the owner's active listing prices for this
// book) only applies to "have"; empty means not for sale.
function _renderShelfTile(book, entryId, shelfType, salePrices = []) {
  const isListed = salePrices.length > 0;
  const card = document.createElement("div");
  card.className = "shelf-card";

  const coverWrap = document.createElement("div");
  coverWrap.className = "shelf-cover-wrap";

  const img = document.createElement("img");
  img.className = "shelf-cover";
  img.loading = "lazy";
  img.alt = book.title || "";
  setCoverImage(img, book.cover_url, book.title, book.author);
  coverWrap.appendChild(img);

  if (isListed) {
    const badge = document.createElement("div");
    badge.textContent = "For Sale";
    badge.style.cssText =
      "position:absolute;top:4px;right:4px;background:rgba(102,126,234,0.92);" +
      "color:#fff;font-size:0.6rem;font-weight:700;padding:2px 5px;" +
      "border-radius:4px;line-height:1.3;white-space:nowrap;";
    coverWrap.appendChild(badge);
  }
  coverWrap.addEventListener("click", () => browseBookById(book.id, book.title));

  const info = document.createElement("div");
  info.className = "shelf-card-info";
  info.innerHTML = `
    <h4>${escapeHTML(book.title)}</h4>
    <p>${escapeHTML(book.author || "")}</p>
  `;

  const actions = document.createElement("div");
  actions.className = "shelf-card-actions";
  // Several copies can be listed at different prices: show the lowest.
  const lowest = Math.min(...salePrices);
  const saleLabel = isListed
    ? `On sale ${salePrices.some((p) => p !== lowest) ? "from" : "for"} $${lowest.toFixed(2)}`
    : "";
  actions.innerHTML = `
    ${isListed ? `<p class="shelf-sale-price">${saleLabel}</p>` : ""}
    ${shelfType === "have" && !isListed
      ? `<button class="btn btn-primary btn-small" onclick="listShelfItemForSale('${entryId}')">
           <i class="fas fa-tags"></i> List for Sale
         </button>`
      : ""}
    <button class="btn btn-secondary btn-small" onclick="removeFromShelf('${entryId}','${shelfType}')">
      <i class="fas fa-times"></i> Remove
    </button>
  `;

  card.appendChild(coverWrap);
  card.appendChild(info);
  card.appendChild(actions);
  return card;
}

async function loadShelfHave() {
  const container = document.getElementById("shelfHaveList");
  const downloadBtn = document.getElementById("downloadShelfBtn");
  container.innerHTML = "<p>Loading…</p>";
  downloadBtn.style.display = "none";

  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) { container.innerHTML = "<p>Please log in.</p>"; return; }

  const [shelfRes, listingsRes] = await Promise.all([
    supabaseClient
      .from("shelf_entries")
      .select("id, added_at, books!inner(id, isbn, title, author, cover_url)")
      .eq("user_id", user.id)
      .eq("shelf_type", "have")
      .order("added_at", { ascending: false }),
    supabaseClient
      .from("listings")
      .select("book_id, price")
      .eq("user_id", user.id)
      .eq("status", "active"),
  ]);

  if (shelfRes.error) {
    console.error("Failed to load Books I Have:", shelfRes.error);
    container.innerHTML = "<p>Couldn't load your shelf. Please try again.</p>";
    return;
  }

  myShelfHave = shelfRes.data || [];
  const salePricesByBook = new Map();
  (listingsRes.data || []).forEach((l) => {
    salePricesByBook.set(l.book_id, [...(salePricesByBook.get(l.book_id) || []), Number(l.price)]);
  });

  if (myShelfHave.length === 0) {
    container.innerHTML =
      '<p>Your "Books I Have" shelf is empty. ' +
      '<a href="#" onclick="showAddToShelfModal(\'have\')">Add a book</a></p>';
    return;
  }

  container.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "shelf-grid";
  myShelfHave.forEach((entry) => {
    const book = entry.books || {};
    grid.appendChild(_renderShelfTile(book, entry.id, "have", salePricesByBook.get(book.id)));
  });
  container.appendChild(grid);
  downloadBtn.style.display = "";
}

async function loadShelfWant() {
  const container = document.getElementById("shelfWantList");
  container.innerHTML = "<p>Loading…</p>";

  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) { container.innerHTML = "<p>Please log in.</p>"; return; }

  const { data, error } = await supabaseClient
    .from("shelf_entries")
    .select("id, added_at, books!inner(id, isbn, title, author, cover_url)")
    .eq("user_id", user.id)
    .eq("shelf_type", "want")
    .order("added_at", { ascending: false });

  if (error) {
    console.error("Failed to load Books I Want:", error);
    container.innerHTML = "<p>Couldn't load your shelf. Please try again.</p>";
    return;
  }

  myShelfWant = data || [];

  if (myShelfWant.length === 0) {
    container.innerHTML =
      '<p>Your "Books I Want" shelf is empty. ' +
      '<a href="#" onclick="showAddToShelfModal(\'want\')">Add a book</a></p>';
    return;
  }

  container.innerHTML = "";
  const grid = document.createElement("div");
  grid.className = "shelf-grid";
  myShelfWant.forEach((entry) => {
    grid.appendChild(_renderShelfTile(entry.books || {}, entry.id, "want"));
  });
  container.appendChild(grid);
}

async function removeFromShelf(entryId, shelfType) {
  if (!(await confirmAction("Remove this book from your shelf?", { title: "Remove book", confirmText: "Remove", danger: true }))) return;
  const { error } = await supabaseClient
    .from("shelf_entries")
    .delete()
    .eq("id", entryId);
  if (error) {
    console.error("Remove from shelf failed:", error);
    showToast("Couldn't remove the book. Please try again.", "error");
    return;
  }
  unmarkOnShelf(entryId);
  if (shelfType === "have") loadShelfHave();
  else loadShelfWant();
}

// Open the sell modal pre-populated from a "Books I Have" shelf entry.
function listShelfItemForSale(shelfEntryId) {
  const entry = myShelfHave.find((e) => e.id === shelfEntryId);
  if (!entry) return;
  const book = entry.books || {};
  _openSellModalPrefilled(book, shelfEntryId, "Book pre-filled from shelf ✓", book.id || null);
}

// Pre-fill and open the sell modal for a shelf-linked book. Used by the shelf
// "List for Sale" button and the scanner's Add & List path. Condition and
// price start empty on purpose — the seller must confirm them to submit.
// The pre-fill linkage must never outlive the pre-filled book: stale ids
// would silently attach the next listing to the wrong shelf entry / catalog
// row. Cleared on modal close and whenever the form's book changes.
function _resetSellLinkage() {
  currentListingShelfEntryId = null;
  currentListingBookId = null;
  loopListingCancelled(); // cancelled/abandoned Add & List is not a created listing
}

// bookId (when known) lets handleSellBook skip the ISBN-keyed ensureBook —
// which is also what makes no-ISBN books listable.
function _openSellModalPrefilled(book, shelfEntryId, statusMsg, bookId = null) {
  currentListingShelfEntryId = shelfEntryId;
  currentListingBookId = bookId;
  document.getElementById("bookISBN").value = book.isbn || "";
  document.getElementById("bookTitle").value = book.title || "";
  document.getElementById("bookAuthor").value = book.author || "";
  document.getElementById("bookCondition").value = "";
  document.getElementById("bookPrice").value = "";
  document.getElementById("bookDescription").value = "";
  pendingCover = { isbn: book.isbn || null, url: book.cover_url || null };
  showSellCoverPreview(book.cover_url || null, book.title || "");

  document.getElementById("sellSearchQuery").value = book.title || "";
  document.getElementById("sellSearchStatus").textContent = statusMsg;
  document.getElementById("sellSearchResults").style.display = "none";
  document.getElementById("sellSearchResults").innerHTML = "";
  setLookupStatus("");
  setPriceSuggestStatus("");
  showSellerNameField();
  document.getElementById("sellModal").style.display = "block";
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2: Profile page (viewing another user's public shelves)
// ─────────────────────────────────────────────────────────────────────────────

async function viewProfile(userId) {
  setRoute("#/profile/" + encodeURIComponent(userId));
  currentProfileUserId = userId;
  _showOnlyPage("profilePage");
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Reset UI before async loads
  document.getElementById("profileDisplayName").textContent = "Loading…";
  document.getElementById("profileDisplayBio").textContent = "";
  document.getElementById("profileFollowerCount").textContent = "";
  document.getElementById("profileFollowingCount").textContent = "";
  document.getElementById("followBtn").style.display = "none";
  document.getElementById("profileShelfHave").innerHTML = "";
  document.getElementById("profileShelfWant").innerHTML = "";
  const profileSellEl = document.getElementById("profileShelfSell");
  if (profileSellEl) profileSellEl.innerHTML = "";

  const [profileRes, followerRes, followingRes, haveRes, wantRes, listingsRes] = await Promise.all([
    supabaseClient.from("profiles").select("username, bio").eq("id", userId).maybeSingle(),
    supabaseClient.from("follows").select("*", { count: "exact", head: true }).eq("followed_id", userId),
    supabaseClient.from("follows").select("*", { count: "exact", head: true }).eq("follower_id", userId),
    supabaseClient
      .from("shelf_entries")
      .select("id, books!inner(id, isbn, title, author, cover_url)")
      .eq("user_id", userId).eq("shelf_type", "have").eq("visibility", "public")
      .order("added_at", { ascending: false }).limit(24),
    supabaseClient
      .from("shelf_entries")
      .select("id, books!inner(id, isbn, title, author, cover_url)")
      .eq("user_id", userId).eq("shelf_type", "want").eq("visibility", "public")
      .order("added_at", { ascending: false }).limit(24),
    supabaseClient
      .from("listings")
      .select("id, price, condition, books!inner(id, isbn, title, author, cover_url, hc_rating, hc_rating_count, hc_slug)")
      .eq("user_id", userId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(24),
  ]);

  const profile = profileRes.data;
  const displayName = profile?.username || "BookSharez Reader";
  document.getElementById("profileDisplayName").textContent = `${displayName}'s Bookshelf`;
  document.getElementById("profileDisplayBio").textContent = profile?.bio || "";
  document.getElementById("profileFollowerCount").textContent =
    `${followerRes.count || 0} followers`;
  document.getElementById("profileFollowingCount").textContent =
    `${followingRes.count || 0} following`;

  // Follow + report buttons — only for other users when logged in
  const profileReportBtn = document.getElementById("profileReportBtn");
  if (isLoggedIn && currentUserId && currentUserId !== userId) {
    profileReportBtn.style.display = "inline-flex";
    profileReportBtn.onclick = () =>
      openReportModal("profile", userId, { username: profile?.username || null }, "Report user");
    const { data: existingFollow } = await supabaseClient
      .from("follows")
      .select("id")
      .eq("follower_id", currentUserId)
      .eq("followed_id", userId)
      .maybeSingle();
    currentProfileIsFollowed = !!existingFollow;
    const followBtn = document.getElementById("followBtn");
    followBtn.textContent = currentProfileIsFollowed ? "Unfollow" : "Follow";
    followBtn.style.display = "inline-flex";
  } else {
    profileReportBtn.style.display = "none";
  }

  const activeListings = listingsRes.data || [];
  const listedIsbns = new Set(
    activeListings.map((l) => l.books?.isbn).filter(Boolean)
  );
  renderProfileShelf("profileShelfHave", haveRes.data || [], listedIsbns);
  renderProfileShelf("profileShelfWant", wantRes.data || [], listedIsbns);

  if (profileSellEl) {
    if (!activeListings.length) {
      profileSellEl.innerHTML = '<p style="color:#888;">Nothing for sale right now.</p>';
    } else {
      const grid = document.createElement("div");
      grid.className = "books-grid";
      activeListings.forEach((row) => {
        const book = normalizeBook(row);
        const context = { myListingId: row.id, sellerId: userId, price: row.price, condition: row.condition, isListedLocally: true, onOwnerShelf: true };
        grid.appendChild(renderBook(book, context, "tile"));
      });
      fillListingCards(grid);
      profileSellEl.appendChild(grid);
    }
  }
}

function renderProfileShelf(containerId, entries, listedIsbns = new Set()) {
  const container = document.getElementById(containerId);
  if (!entries.length) {
    container.innerHTML = '<p style="color:#888;">Nothing here yet.</p>';
    return;
  }
  const grid = document.createElement("div");
  grid.style.cssText = "display:flex;flex-wrap:wrap;gap:1rem;margin-bottom:1.5rem;";
  entries.forEach((entry) => {
    const book = normalizeBook(entry);
    grid.appendChild(renderBook(book, { isForSale: listedIsbns.has(book.isbn) }, "thumb"));
  });
  container.appendChild(grid);
}

function backFromProfile() {
  setRoute("#/");
  _showOnlyPage("homepage");
  currentProfileUserId = null;
}

// Member directory (linked under "How BookSharez Works"). Public
// profiles only (visibility='public', RLS: "Anyone can view profiles" already
// allows this select — no schema change needed) with a username set, so
// blank just-signed-up rows don't clutter the list.
async function showMembers() {
  setRoute("#/members");
  _showOnlyPage("membersPage");
  window.scrollTo({ top: 0, behavior: "smooth" });

  const grid = document.getElementById("membersGrid");
  const status = document.getElementById("membersStatus");
  grid.innerHTML = "";
  status.textContent = "Loading members…";

  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id, username, bio")
    .eq("visibility", "public")
    .not("username", "is", null)
    .order("username")
    .limit(48);

  if (error) {
    console.error("Members load failed:", error);
    status.textContent = "Couldn't load members. Please try again.";
    return;
  }
  if (!data || !data.length) {
    status.textContent = "No members to show yet.";
    return;
  }
  status.textContent = "";
  grid.innerHTML = data
    .map(
      (p) => `
    <div class="member-card" data-user-id="${escapeHTML(p.id)}">
      <div class="member-avatar">${escapeHTML(p.username[0].toUpperCase())}</div>
      <div class="member-name">${escapeHTML(p.username)}</div>
      ${p.bio ? `<div class="member-bio">${escapeHTML(p.bio)}</div>` : ""}
    </div>`
    )
    .join("");
  grid.querySelectorAll(".member-card").forEach((card) => {
    card.addEventListener("click", () => viewProfile(card.dataset.userId));
  });
}

function backFromMembers() {
  setRoute("#/");
  _showOnlyPage("homepage");
}

async function showCommunityShelfPage(shelfType) {
  const type = shelfType === "have" ? "have" : "want";
  setRoute(type === "have" ? "#/have" : "#/want");

  const page = document.getElementById("communityShelfPage");
  const titleEl = document.getElementById("communityShelfPageTitle");
  const grid = document.getElementById("communityShelfPageGrid");
  page.classList.toggle("want-page", type === "want");
  page.classList.toggle("have-page", type === "have");
  page.classList.remove("selling-page");
  titleEl.innerHTML = type === "have"
    ? 'Books Our Members<br /><span class="section-title-accent">Have</span>'
    : 'Books Our Members<br /><span class="section-title-accent">Want</span>';
  _showOnlyPage("communityShelfPage");
  window.scrollTo({ top: 0, behavior: "smooth" });

  grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">Loading…</p>';
  const { data, error } = await supabaseClient
    .from("shelf_entries")
    .select("book_id, books!inner(id, isbn, title, author, cover_url, hc_rating, hc_rating_count, hc_slug)")
    .eq("shelf_type", type)
    .order("added_at", { ascending: false })
    .limit(200);

  if (error || !data || data.length === 0) {
    grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">None yet — be the first!</p>';
    return;
  }

  const seen = new Set();
  const unique = [];
  for (const entry of data) {
    const key = communityBookKey(entry);
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(entry.books);
    }
  }

  grid.innerHTML = "";
  unique.forEach((bookRow) => {
    grid.appendChild(renderBook(normalizeBook(bookRow), {}, "tile"));
  });

  const crossLinks = document.getElementById("communityShelfCrossLinks");
  if (crossLinks) {
    const otherType = type === "have" ? "want" : "have";
    const otherLabel = otherType === "have" ? "Books Members Have" : "Books Members Want";
    const otherClass = otherType === "have" ? "pill-have" : "pill-want";
    crossLinks.innerHTML = "";

    const sellingBtn = document.createElement("button");
    sellingBtn.type = "button";
    sellingBtn.className = "community-more-btn pill-selling";
    sellingBtn.textContent = "Books for Sale";
    sellingBtn.addEventListener("click", () => showSellingPage());

    const otherBtn = document.createElement("button");
    otherBtn.type = "button";
    otherBtn.className = `community-more-btn ${otherClass}`;
    otherBtn.textContent = otherLabel;
    otherBtn.addEventListener("click", () => showCommunityShelfPage(otherType));

    crossLinks.appendChild(sellingBtn);
    crossLinks.appendChild(otherBtn);
  }
}

async function showSellingPage() {
  setRoute("#/selling");

  const page = document.getElementById("communityShelfPage");
  const titleEl = document.getElementById("communityShelfPageTitle");
  const grid = document.getElementById("communityShelfPageGrid");
  page.classList.remove("want-page", "have-page");
  page.classList.add("selling-page");
  titleEl.innerHTML = 'Books Our Members<br /><span class="section-title-accent">Are Selling</span>';
  _showOnlyPage("communityShelfPage");
  window.scrollTo({ top: 0, behavior: "smooth" });

  grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">Loading…</p>';
  const { data, error } = await supabaseClient
    .from("listings")
    .select("id, user_id, price, condition, created_at, books!inner(id, title, author, cover_url, isbn, hc_rating, hc_rating_count, hc_slug)")
    .eq("status", "active")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error || !data || data.length === 0) {
    grid.innerHTML = '<p style="text-align:center;grid-column:1/-1;color:#888;">No books for sale yet.</p>';
  } else {
    grid.innerHTML = "";
    data.forEach((row) => {
      const book = normalizeBook(row);
      const context = { myListingId: row.id, sellerId: row.user_id, price: row.price, condition: row.condition, isListedLocally: true };
      grid.appendChild(renderBook(book, context, "tile"));
    });
    fillListingCards(grid);
  }

  const crossLinks = document.getElementById("communityShelfCrossLinks");
  if (crossLinks) {
    crossLinks.innerHTML = "";

    const wantBtn = document.createElement("button");
    wantBtn.type = "button";
    wantBtn.className = "community-more-btn pill-want";
    wantBtn.textContent = "Books Members Want";
    wantBtn.addEventListener("click", () => showCommunityShelfPage("want"));

    const haveBtn = document.createElement("button");
    haveBtn.type = "button";
    haveBtn.className = "community-more-btn pill-have";
    haveBtn.textContent = "Books Members Have";
    haveBtn.addEventListener("click", () => showCommunityShelfPage("have"));

    crossLinks.appendChild(wantBtn);
    crossLinks.appendChild(haveBtn);
  }
}

function backFromCommunityShelf() {
  setRoute("#/");
  _showOnlyPage("homepage");
}

async function toggleFollow() {
  if (!isLoggedIn) { showLogin(); return; }
  const followBtn = document.getElementById("followBtn");
  followBtn.disabled = true;

  if (currentProfileIsFollowed) {
    const { error } = await supabaseClient
      .from("follows")
      .delete()
      .eq("follower_id", currentUserId)
      .eq("followed_id", currentProfileUserId);
    if (error) { console.error("Unfollow failed:", error); followBtn.disabled = false; return; }
    currentProfileIsFollowed = false;
    followBtn.textContent = "Follow";
    const el = document.getElementById("profileFollowerCount");
    el.textContent = `${Math.max(0, parseInt(el.textContent) - 1)} followers`;
  } else {
    const { error } = await supabaseClient
      .from("follows")
      .insert({ follower_id: currentUserId, followed_id: currentProfileUserId });
    if (error) { console.error("Follow failed:", error); followBtn.disabled = false; return; }
    currentProfileIsFollowed = true;
    followBtn.textContent = "Unfollow";
    const el = document.getElementById("profileFollowerCount");
    el.textContent = `${(parseInt(el.textContent) || 0) + 1} followers`;
  }
  followBtn.disabled = false;
}

// ─────────────────────────────────────────────────────────────────────────────
// Phase 2: Profile settings (own account)
// ─────────────────────────────────────────────────────────────────────────────

const USERNAME_PATTERN = /^[a-zA-Z0-9_]{3,30}$/;
const USERNAME_RULE = "Username must be 3–30 characters: letters, numbers, underscores only.";
const USERNAME_TAKEN = "That username is taken. Please choose another.";
const NAME_REMINDER_DAYS = 7;
const TEMPORARY_NAME = /^Reader_\d{4}$/; // given by db/require_username_to_list.sql
let nameAskedFor = null; // the user already checked since the page loaded

const nameLaterKey = (userId) => `booksharez_name_later_${userId}`;

function hideNameBanner() {
  document.getElementById("nameBanner").hidden = true;
}

// This member's username, "" if they have none, or null if it can't be read.
async function fetchMyUsername(userId = currentUserId) {
  const { data, error } = await supabaseClient
    .from("profiles").select("username").eq("id", userId).maybeSingle();
  return error ? null : data?.username || "";
}

// Save a username. Resolves to "" when saved, else what to tell the member.
async function saveUsername(username) {
  if (!USERNAME_PATTERN.test(username)) return USERNAME_RULE;
  const { error } = await supabaseClient
    .from("profiles").upsert({ id: currentUserId, username }, { onConflict: "id" });
  if (error) {
    if (error.code === "23505") return USERNAME_TAKEN;
    console.error("Username save failed:", error);
    return "Couldn't save your name. Please try again.";
  }
  hideNameBanner();
  document.getElementById("profileUsername").value = username;
  return "";
}

// The sell form asks for a name only when the seller has none.
async function showSellerNameField() {
  const field = document.getElementById("sellerNameField");
  field.hidden = true;
  document.getElementById("sellerNameStatus").textContent = "";
  if ((await fetchMyUsername()) === "") field.hidden = false;
}

// True once the seller has a name, saving the one typed in the sell form. If
// the name can't be read, go on: the database refuses nameless listings anyway.
async function ensureSellerName() {
  if ((await fetchMyUsername()) !== "") return true;
  const field = document.getElementById("sellerNameField");
  const input = document.getElementById("sellerNameInput");
  const problem = await saveUsername(input.value.trim());
  field.hidden = !problem;
  document.getElementById("sellerNameStatus").textContent = problem;
  if (!problem) return true;
  input.focus();
  field.scrollIntoView({ block: "center" });
  return false;
}

// Ask members without a username, or with a temporary one, to choose a name,
// however they signed up. "Not now" keeps the question away for a week.
async function askForUsername(userId) {
  if (nameAskedFor === userId) return;
  nameAskedFor = userId;
  try {
    if (Date.now() < Number(localStorage.getItem(nameLaterKey(userId)))) return;
  } catch { /* storage blocked: ask anyway */ }
  const name = await fetchMyUsername(userId);
  if (name === null || (name && !TEMPORARY_NAME.test(name)) || currentUserId !== userId) return;
  document.getElementById("nameBannerLabel").textContent = name
    ? `Your books are on ${name}'s bookshelf. That's a temporary name. Choose your own:`
    : "Choose a name so other readers know who you are:";
  document.getElementById("nameBannerInput").value = "";
  document.getElementById("nameBannerStatus").textContent = "";
  document.getElementById("nameBanner").hidden = false;
}

function dismissNameBanner() {
  try {
    localStorage.setItem(nameLaterKey(currentUserId), String(Date.now() + NAME_REMINDER_DAYS * 86_400_000));
  } catch { /* storage blocked: it will ask again next visit */ }
  hideNameBanner();
}

async function saveNameBanner(e) {
  e.preventDefault();
  const status = document.getElementById("nameBannerStatus");
  const username = document.getElementById("nameBannerInput").value.trim();
  const problem = await saveUsername(username);
  if (problem) {
    status.textContent = problem;
    return;
  }
  showToast(`Nice to meet you, ${username}!`, "success");
}

async function loadProfileSettings() {
  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) return;

  const { data: profile } = await supabaseClient
    .from("profiles")
    .select("username, bio")
    .eq("id", user.id)
    .maybeSingle();

  document.getElementById("profileUsername").value = profile?.username || "";
  document.getElementById("profileBioInput").value = profile?.bio || "";
  document.getElementById("profileSaveStatus").textContent = "";
}

async function handleSaveProfile(e) {
  e.preventDefault();
  const username = document.getElementById("profileUsername").value.trim();
  const bio = document.getElementById("profileBioInput").value.trim();
  const status = document.getElementById("profileSaveStatus");

  if (username && !USERNAME_PATTERN.test(username)) {
    status.textContent = USERNAME_RULE;
    return;
  }
  if (bio.length > 300) {
    status.textContent = "Bio must be 300 characters or fewer.";
    return;
  }
  if (!username && (await fetchMyUsername())) {
    status.textContent = "You can change your username, but not remove it.";
    return;
  }

  const { data: { user } } = await supabaseClient.auth.getUser();
  const { error } = await supabaseClient
    .from("profiles")
    .upsert(
      { id: user.id, username: username || null, bio: bio || null },
      { onConflict: "id" }
    );

  if (error) {
    if (error.code === "23505") {
      status.textContent = USERNAME_TAKEN;
    } else {
      console.error("Profile save failed:", error);
      status.textContent = "Couldn't save profile. Please try again.";
    }
    return;
  }
  if (username) hideNameBanner();
  status.textContent = "Profile saved ✓";
  setTimeout(() => { status.textContent = ""; }, 3000);
}

// ─────────────────────────────────────────────────────────────────────────────
// Barcode / cover scanner + loop metrics live in js/scanner.js (plan §5.2).
// ─────────────────────────────────────────────────────────────────────────────

// ---------------------------------------------------------------------------
// window exports
// ---------------------------------------------------------------------------
// This file is an ES module (module scope, not global scope), but the HTML
// still calls functions by name: inline onclick/onchange/onkeydown attributes
// in index.html, onclick strings in generated markup, and the Playwright
// verify harnesses via page.evaluate. Every such function must be attached to
// window here. When an inline handler is converted to addEventListener,
// delete its line from this block too.
Object.assign(window, {
  // header / nav / auth
  showHomePage, showBuyBooks, showSellModal, showLogin, showSignup,
  goRegisterOrDashboard,
  handleLogout, showDashboard, showDashboardTab, closeModal,
  handleForgotPassword, handleGoogleOAuth,
  // internal, but invoked by verify-security.js to simulate PASSWORD_RECOVERY
  _openResetPasswordModal,
  downloadShelfCsv,
  // notifications / account menu
  goStartShelf, goScanBooks, toggleUserMenu, closeUserMenu, toggleNotificationsInMenu,
  toggleNotifications, markAllNotificationsRead,
  // browse / search / detail
  searchBooks, showMoreSearchResults, applyControls, backToBrowse,
  viewListing, browseBookById, browseBook, viewProfile, backFromProfile,
  showMembers, backFromMembers, showCommunityShelfPage, showSellingPage, backFromCommunityShelf,
  searchByAuthor, searchByGenre, viewExternalBook,
  haveBookFromCard, wantBookFromCard, submitDiscussionPost, deleteDiscussionPost, toggleFollow,
  reportDiscussionPost,
  // sell / shelf
  lookupISBN, suggestPrice, checkStorePrices, showAddToShelfModal, searchShelfBooks,
  searchSellBooks, lookupShelfISBN, editListing, markAsSold, deleteListing,
  removeFromShelf, listShelfItemForSale,
  // scanner (imported from js/scanner.js)
  openBookScanner, openBarcodeScanner, startLiveCamera, showIsbnEntry, scanFromPhoto,
  scanCoverPhoto, retryWithVision, addScannedBook, addScannedBookAndList,
  scanShelfPhoto, addSelectedShelfBooks,
  scannerReset, closeBarcodeScanner, scannerManualLookup, scannerIsbnTyped, scannerManualFromFound,
  // loop metrics (debug: run loopMetricsSummary() in the console)
  loopMetricsSummary,
  // internal, but probed by verify-vision.js
  _compressAndEncode, _callVisionExtract,
});
