// Barcode / cover scanner + core-loop instrumentation (extracted from
// main.js July 8, plan §5.2). Owns the scanner modal (#barcodeScannerModal):
// live camera + photo barcode scanning, vision OCR (cover capture), manual
// ISBN fallback, the batch-capture session chip, and the loop metrics.
// Everything that crosses the module boundary (catalog ensureBook, shelf
// loaders, sell-modal pre-fill, search-result picker) is injected by main.js
// via initScanner(deps) — never imported back (same pattern as book-render).
import {
  isPlaceholderTitle,
  lookupViaEdgeFunction,
  lookupOpenLibrary,
  lookupGoogleBooks,
  searchBooksAPI,
  fetchOpenLibraryEditions,
} from "./api-lookup.js?v=20261226b";
import { escapeHTML } from "./dom-utils.js";
import { checkIsbn } from "./isbn-check.js?v=20261226b";
import { FALLBACK_COVER, isBorrowedCover } from "./book-render.js?v=20261226b";
import { showToast } from "./ui-feedback.js";

// Callbacks into main.js, injected once at startup.
let deps = {};

export function initScanner(d) {
  deps = d;
}

let _scanStream = null;      // MediaStream from getUserMedia
let _scanAnimFrame = null;   // requestAnimationFrame id
let _scannerFallback = null; // html5-qrcode instance (fallback only)
// ── Loop metrics (improvement plan §3.0 — the core loop's two health numbers) ──
// Session-scoped instrumentation, deliberately light: sessionStorage + a
// console.debug line per event. No database, no user-facing dashboard yet.
// Definitions:
//   captures        — a book reached the found screen (barcode, manual ISBN,
//                     or cover-confirmed candidate — no-ISBN included)
//   addsHave/Want/
//   addAndList      — which of the three intents the user tapped (and it
//                     succeeded). Kept separate: they mean different things.
//   duplicates      — shelf adds that resolved to an already-existing entry
//                     (marked as an outcome; the intent counter still counts)
//   listingsCreated — an Add & List flow's listing POST actually succeeded
//                     (intent ≠ creation; the seller must submit the form)
//   activeMs        — accumulated time with the scanner open (rate basis)
// Headline numbers: capturesPerMinute and listingRate (= listingsCreated/captures).

const _LOOP_METRICS_KEY = "bsLoopMetrics";
let _scannerOpenedAt = null; // in-progress open-time slice
let _pendingLoopListing = false; // Add & List tapped; awaiting the seller's submit

function _loopMetricsRaw() {
  try { return JSON.parse(sessionStorage.getItem(_LOOP_METRICS_KEY)) || {}; }
  catch (e) { return {}; }
}

function _bumpLoopMetric(field, n = 1) {
  try {
    const m = _loopMetricsRaw();
    m[field] = (m[field] || 0) + n;
    sessionStorage.setItem(_LOOP_METRICS_KEY, JSON.stringify(m));
    console.debug("[loop]", JSON.stringify(loopMetricsSummary()));
  } catch (e) { /* metrics must never break the loop */ }
}

function _loopTimerStart() {
  if (_scannerOpenedAt === null) _scannerOpenedAt = Date.now();
}

function _loopTimerStop() {
  if (_scannerOpenedAt !== null) {
    _bumpLoopMetric("activeMs", Date.now() - _scannerOpenedAt);
    _scannerOpenedAt = null;
  }
}

// Debug/harness view — window.loopMetricsSummary() in the console.
function loopMetricsSummary() {
  const m = _loopMetricsRaw();
  const captures = m.captures || 0;
  const listingsCreated = m.listingsCreated || 0;
  const activeMs = (m.activeMs || 0) + (_scannerOpenedAt !== null ? Date.now() - _scannerOpenedAt : 0);
  const minutes = activeMs / 60000;
  const shelfPhotos = m.shelfPhotos || 0;
  return {
    captures,
    addsHave: m.addsHave || 0,
    addsWant: m.addsWant || 0,
    addAndList: m.addAndList || 0,
    duplicates: m.duplicates || 0,
    listingsCreated,
    shelfPhotos,
    activeMs,
    capturesPerMinute: minutes > 0 ? Number((captures / minutes).toFixed(2)) : 0,
    listingRate: captures > 0 ? Number((listingsCreated / captures).toFixed(3)) : 0,
    booksPerShelfPhoto: shelfPhotos > 0 ? Number((captures / shelfPhotos).toFixed(1)) : 0,
  };
}

let _scannerTarget = null;   // 'shelf' | 'sell' | 'dashboard'
let _scannedBookData = null;
let _shelfRows = [];         // multi-book shelf-photo review rows (batch capture)
let _lastScanFile = null;    // File kept for AI barcode retry after the barcode readers fail
let _lastCaptureLive = false; // true when the current capture came from live camera (batch mode restarts it)
let _addedMsgTimer = null;

// ── Batch capture (core loop) ────────────────────────────────────────────────
// The session counter persists per calendar day in localStorage so closing the
// modal (or an accidental refresh) doesn't zero the "added tonight" feeling.

function _captureCountKey() {
  return "bsCaptures:" + new Date().toISOString().slice(0, 10);
}

function _getCaptureCount() {
  try { return Number(localStorage.getItem(_captureCountKey())) || 0; }
  catch (e) { return 0; }
}

function _updateSessionChip() {
  const chip = document.getElementById("scannerSessionCount");
  if (!chip) return;
  const n = _getCaptureCount();
  chip.textContent = n + (n === 1 ? " book added today" : " books added today");
  chip.style.display = n > 0 ? "" : "none";
}

function _bumpCaptureCount() {
  try { localStorage.setItem(_captureCountKey(), String(_getCaptureCount() + 1)); }
  catch (e) { /* storage unavailable — chip just won't persist */ }
  _updateSessionChip();
}

// Green confirmation inside the scanning state; auto-hides so the viewfinder
// stays clean while the user lines up the next book.
function _flashAddedMessage(html) {
  const el = document.getElementById("scannerAddedMsg");
  if (!el) return;
  el.innerHTML = html;
  el.style.display = "";
  clearTimeout(_addedMsgTimer);
  _addedMsgTimer = setTimeout(() => { el.style.display = "none"; }, 3500);
}

function openBookScanner() {
  _scannerTarget = "dashboard";
  _openScannerModal();
}

function openBarcodeScanner(target) {
  _scannerTarget = target;
  _openScannerModal();
}

const SCANNER_SCRIPT_URLS = {
  html5qrcode: "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js",
  zxing: "https://cdn.jsdelivr.net/npm/barcode-detector@3.2.6/dist/iife/ponyfill.js",
  quagga: "https://cdn.jsdelivr.net/npm/@ericblade/quagga2@1.8.4/dist/quagga.min.js",
};
const BARCODE_FORMATS = ["ean_13", "ean_8", "code_128", "upc_a", "upc_e"];
const ZXING_OVERRIDES = {
  locateFile: (path, prefix) => path.endsWith(".wasm")
    ? `https://cdn.jsdelivr.net/npm/zxing-wasm@${window.BarcodeDetectionAPI.ZXING_WASM_VERSION}/dist/reader/${path}`
    : prefix + path,
};
const _scriptPromises = {};

function _loadExternalScript(key, globalName) {
  if (typeof window[globalName] !== "undefined") return Promise.resolve();
  if (_scriptPromises[key]) return _scriptPromises[key];
  _scriptPromises[key] = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = SCANNER_SCRIPT_URLS[key];
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      delete _scriptPromises[key];
      reject(new Error(`Failed to load ${key}`));
    };
    document.head.appendChild(s);
  });
  return _scriptPromises[key];
}

function _openScannerModal() {
  document.getElementById("scannerModalTitle").textContent =
    _scannerTarget === "sell" ? "Scan a Book to Sell" : "Add Books to Shelf";
  _loopTimerStart();
  _scannedBookData = null;
  _showScannerState("scanning");
  _resetCameraView();
  _updateSessionChip();
  document.getElementById("scannerPhotoInput").value = "";
  document.getElementById("scannerManualEntry").style.display = "none";
  document.getElementById("barcodeScannerModal").style.display = "block";
  // Warm barcode libraries in the background so browse-only visitors never pay their download cost.
  if (!("BarcodeDetector" in window)) {
    _loadExternalScript("html5qrcode", "Html5Qrcode").catch(() => {});
    _loadZXing()
      .then((api) => api.prepareZXingModule({ overrides: ZXING_OVERRIDES, fireImmediately: true }))
      .catch(() => {});
  }
  _loadExternalScript("quagga", "Quagga").catch(() => {});
}

// The status banner is pinned to the top of the scanner, so progress and errors
// stay visible wherever the user has scrolled. kind: "busy" | "error" | "info".
function _setStatus(message, kind = "info") {
  const el = document.getElementById("scannerStatus");
  el.style.display = message ? "" : "none";
  el.className = `scanner-status scanner-status-${kind}`;
  // The live camera repeats a hint every frame; don't re-announce it.
  if (el.textContent !== message) el.textContent = message;
}

function _resetCameraView() {
  const view = document.getElementById("barcodeScannerView");
  const btn = document.getElementById("btnLiveCamera");
  view.style.display = "none";
  view.innerHTML = "";
  _setStatus("");
  if (btn) btn.style.display = "";
}

function startLiveCamera() {
  _lastCaptureLive = true;
  const view = document.getElementById("barcodeScannerView");
  const btn = document.getElementById("btnLiveCamera");
  view.style.display = "";
  _setStatus("Starting camera…", "busy");
  if (btn) btn.style.display = "none";
  _startLiveScanner();
}

function _showScannerState(state) {
  document.getElementById("scannerStateScanning").style.display = state === "scanning" ? "" : "none";
  document.getElementById("scannerStateFound").style.display   = state === "found"    ? "block" : "none";
  document.getElementById("scannerStateShelfReview").style.display = state === "shelfReview" ? "block" : "none";
}

async function _startLiveScanner() {
  const view = document.getElementById("barcodeScannerView");
  view.innerHTML = "";

  try {
    _scanStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
    });

    const video = document.createElement("video");
    video.srcObject = _scanStream;
    video.setAttribute("playsinline", "");
    video.setAttribute("muted", "");
    video.style.cssText = "width:100%;border-radius:8px;display:block;";
    view.appendChild(video);
    await video.play();
    view.scrollIntoView({ behavior: "smooth", block: "nearest" });

    if ("BarcodeDetector" in window) {
      // Native BarcodeDetector — hardware-accelerated, works great on Android Chrome
      const detector = new BarcodeDetector({
        formats: BARCODE_FORMATS,
      });
      _setStatus("Point the barcode at the camera");
      const stream = _scanStream;
      const scan = async () => {
        try {
          const barcodes = await detector.detect(video);
          if (_scanStream !== stream) return; // stopped while detecting
          if (barcodes.length > 0) {
            const code = _pickBarcode(barcodes);
            await _onBarcodeDetected(code);
            if (_isIsbnCode(code)) return; // price barcode: keep scanning
          }
        } catch (e) { /* per-frame errors are normal */ }
        _scanAnimFrame = requestAnimationFrame(scan);
      };
      _scanAnimFrame = requestAnimationFrame(scan);
    } else {
      // BarcodeDetector not available — lazy-load html5-qrcode over the stream
      _setStatus("Loading scanner…", "busy");
      await _loadExternalScript("html5qrcode", "Html5Qrcode");
      _setStatus("Point the barcode at the camera");
      _scannerFallback = new Html5Qrcode("barcodeScannerView");
      // html5-qrcode will create its own video; remove ours first
      view.innerHTML = "";
      _scanStream.getTracks().forEach(t => t.stop());
      _scanStream = null;
      await _scannerFallback.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 240, height: 100 } },
        (isbn) => _onBarcodeDetected(isbn),
        () => {}
      );
    }
  } catch (err) {
    await _stopLiveScanner();
    _resetCameraView(); // brings the Scan Barcode button back to try again
    _setStatus("The camera didn't open. Allow camera access and try again, or take a photo of the barcode.", "error");
    console.warn("Camera error:", err);
  }
}

let _isbnTriedAnyway = null; // a doubtful ISBN the user has been warned about once
const ISBN_HINT = "It's on the back cover, by the barcode, or on the copyright page. Dashes are fine.";

function _showIsbnHint(state, message) {
  const el = document.getElementById("scannerIsbnHint");
  el.textContent = message || ISBN_HINT;
  el.className = `scanner-manual-hint isbn-${state}`;
}

// Runs on every key press, so a wrong digit shows before Look Up is tapped.
function scannerIsbnTyped() {
  _isbnTriedAnyway = null;
  const { state, message } = checkIsbn(document.getElementById("scannerManualISBN").value);
  _showIsbnHint(state, message);
}

// "Type In ISBN": focus first, while the tap still counts, so phones open the keyboard.
function showIsbnEntry() {
  const input = document.getElementById("scannerManualISBN");
  _lastCaptureLive = false;
  document.getElementById("scannerManualEntry").style.display = "";
  input.value = "";
  scannerIsbnTyped();
  input.focus();
  input.scrollIntoView({ behavior: "smooth", block: "center" });
  _stopLiveScanner();
  _resetCameraView();
}

async function _stopLiveScanner() {
  if (_scanAnimFrame) { cancelAnimationFrame(_scanAnimFrame); _scanAnimFrame = null; }
  if (_scanStream) { _scanStream.getTracks().forEach(t => t.stop()); _scanStream = null; }
  if (_scannerFallback) {
    try {
      if (_scannerFallback.isScanning) await _scannerFallback.stop();
      _scannerFallback.clear();
    } catch (e) { /* ignore */ }
    _scannerFallback = null;
  }
}

// Land a capture on the "book found" confirmation screen — the single
// destination for every successful capture path (barcode, cover candidate,
// manual ISBN), exposing: Yes, Add to Books I Have / No, Enter Manually / Cancel.
function _showBookFound(book) {
  _bumpLoopMetric("captures"); // metric: any capture path reaching this screen
  _scannedBookData = book;
  const cover = document.getElementById("scannerBookCover");
  cover.style.background = `url("${FALLBACK_COVER}") center / cover`; // shows while the picture loads
  cover.onerror = () => { cover.onerror = null; cover.src = FALLBACK_COVER; };
  cover.src = book.cover_url || FALLBACK_COVER;
  document.getElementById("scannerCoverNote").hidden = !isBorrowedCover(book.cover_url);
  document.getElementById("scannerBookTitle").textContent = book.title || "Unknown Title";
  document.getElementById("scannerBookAuthor").textContent = book.author ? "by " + book.author : "";
  _showScannerState("found");
}

// A cover candidate the user just confirmed already carries verified
// metadata; the catalog lookup only adds the canonical id (dedup) when an
// ISBN exists. Never re-derive via the barcode pipeline — a failed re-lookup
// would lose data we already have (§3.0 cover-path parity).
async function _confirmCoverCandidate(book) {
  let data = {
    isbn: book.isbn || null,
    title: book.title,
    author: book.author || "",
    cover_url: book.cover || "",
  };
  if (book.isbn) {
    try {
      const { data: row } = await supabaseClient
        .from("books")
        .select("id, isbn, title, author, cover_url")
        .eq("isbn", book.isbn)
        .maybeSingle();
      if (row) data = { ...row, cover_url: row.cover_url || data.cover_url };
      // Clients can't edit catalog rows; isbn-lookup saves a missing cover.
      if (row && !row.cover_url) lookupViaEdgeFunction(book.isbn).catch(() => {});
    } catch (e) { /* catalog unavailable — the candidate data is enough */ }
  }
  _showBookFound(data);
}

function _isIsbnCode(code) {
  return /^(97[89]\d{10}|\d{9}[\dXx])$/.test(String(code || "").replace(/[\s-]/g, ""));
}

// Books often carry a price/UPC barcode next to the ISBN one, and detectors
// return them in no useful order: prefer the ISBN, else the first code seen
// (null when there are none).
function _pickBarcode(barcodes) {
  const codes = barcodes.map((b) => b.rawValue);
  return codes.find(_isIsbnCode) || codes[0] || null;
}

async function _onBarcodeDetected(isbn) {
  isbn = String(isbn || "").replace(/[\s-]/g, "");
  // Reject non-ISBN barcodes (UPC-A, store price codes, etc.)
  if (!_isIsbnCode(isbn)) {
    document.getElementById("scannerManualEntry").style.display = "";
    if (_lastCaptureLive) {
      // The camera keeps scanning, so this can run every frame: don't grab
      // focus (it would pop the phone keyboard over the viewfinder).
      _setStatus("That’s a price barcode — point at the ISBN barcode, or enter it below:", "error");
      return;
    }
    _setStatus("That’s a price barcode, not an ISBN — enter the ISBN below:", "error");
    document.getElementById("scannerManualISBN").focus();
    document.getElementById("scannerPhotoInput").value = "";
    return;
  }

  await _stopLiveScanner();
  document.getElementById("barcodeScannerView").innerHTML = "";
  document.getElementById("scannerManualEntry").style.display = "none";

  if (_scannerTarget !== "dashboard") {
    await closeBarcodeScanner();
    if (_scannerTarget === "shelf") {
      document.getElementById("shelfISBN").value = isbn;
      await deps.lookupShelfISBN();
    } else {
      document.getElementById("bookISBN").value = isbn;
      await deps.lookupISBN();
    }
    return;
  }

  _setStatus("ISBN " + isbn + " — looking up…", "busy");

  const book = await _fetchBookByISBN(isbn);

  if (!book) {
    // Lookup failed — never save a placeholder "ISBN: ..." row into `books`.
    // Hand the user straight to the manual Add to Shelf form with the ISBN pre-filled.
    if (deps.openManualShelfEntry) {
      await closeBarcodeScanner();
      showToast(`Couldn't find ISBN ${isbn} online — enter the details manually.`, "info");
      deps.openManualShelfEntry({ isbn });
      return;
    }
    _setStatus("Couldn't load book info for ISBN " + isbn + ". Enter details manually below.", "error");
    document.getElementById("scannerManualEntry").style.display = "";
    return;
  }

  _showBookFound(book);
}

// Manual ISBN entry inside the scanner modal (the fallback shown when a scan
// fails). Routes through the same path as a successful barcode scan.
// Was referenced by index.html but never defined until July 4 — the "Look up"
// button threw a ReferenceError.
async function scannerManualLookup() {
  _lastCaptureLive = false;
  const input = document.getElementById("scannerManualISBN");
  const { isbn, state, message, canTry } = checkIsbn(input.value);
  // Some books have a misprinted ISBN, so tapping Look Up again goes ahead.
  if (state !== "ok" && !(canTry && _isbnTriedAnyway === isbn)) {
    _isbnTriedAnyway = canTry ? isbn : null;
    _showIsbnHint(state === "typing" || state === "empty" ? "wrong" : state,
      canTry ? `${message} If it matches the book, tap Look Up again.` : message || "Type the ISBN first. It has 10 or 13 digits.");
    input.focus();
    return;
  }
  _isbnTriedAnyway = null;
  _showIsbnHint("empty", "");
  document.getElementById("scannerManualEntry").style.display = "none";
  await _onBarcodeDetected(isbn);
}

async function _fetchBookByISBN(isbn) {
  const clean = String(isbn || "").replace(/[\s-]/g, "");
  if (!clean) return null;

  const timeout = (ms) => new Promise((_, reject) =>
    setTimeout(() => reject(new Error("timeout")), ms));

  // 1. Local Supabase catalog (instant if already in BookSharez DB; ignore placeholders)
  try {
    const { data } = await Promise.race([
      supabaseClient.from("books").select("id, isbn, title, author, cover_url")
        .eq("isbn", clean).maybeSingle(),
      timeout(4000),
    ]);
    if (data && data.title && !isPlaceholderTitle(data.title)) {
      if (data.cover_url) return data;
      const found = await lookupViaEdgeFunction(clean).catch(() => null); // finds and saves a missing cover
      return { ...data, cover_url: found?.cover || "" };
    }
  } catch (e) { /* fall through */ }

  // 2. Server-side isbn-lookup Edge Function (uses server-side API keys + caches in DB)
  try {
    const edge = await lookupViaEdgeFunction(clean);
    if (edge && edge.title && !isPlaceholderTitle(edge.title)) {
      return { isbn: clean, title: edge.title, author: edge.author || "", cover_url: edge.cover || "" };
    }
  } catch (e) { /* fall through */ }

  // 3. Hardcover via book-enrichment Edge Function (searches ISBN-13 + ISBN-10
  //    and writes title/author/cover_url + ratings directly into books table)
  try {
    const { data: hcData, error: hcErr } = await Promise.race([
      supabaseClient.functions.invoke("book-enrichment", { body: { isbn: clean } }),
      timeout(7000),
    ]);
    if (!hcErr && hcData?.enriched) {
      const { data: savedBook } = await Promise.race([
        supabaseClient.from("books").select("id, isbn, title, author, cover_url")
          .eq("isbn", clean).maybeSingle(),
        timeout(4000),
      ]);
      if (savedBook && savedBook.title && !isPlaceholderTitle(savedBook.title)) return savedBook;
    }
  } catch (e) { /* fall through to free browser sources */ }

  // 4. Direct keyless Open Library ISBN endpoint (no API key needed)
  try {
    const ol = await lookupOpenLibrary(clean);
    if (ol && ol.title && !isPlaceholderTitle(ol.title)) {
      return { isbn: clean, title: ol.title, author: ol.author || "", cover_url: ol.cover || "" };
    }
  } catch (e) { /* fall through */ }

  // 5. General search fallback (Open Library first; Google Books keyed via Edge Function above)
  try {
    const results = await Promise.race([searchBooksAPI(clean), timeout(8000)]);
    if (results && results.length > 0) {
      const b = results[0];
      if (b.title && !isPlaceholderTitle(b.title)) {
        return { isbn: clean, title: b.title, author: b.author || "", cover_url: b.cover || "" };
      }
    }
  } catch (e) { /* ignore */ }

  return null;
}

// Shared core: put a *specific* book on a shelf. Returns
// { book, bookId, entryId, isDuplicate } on success (duplicates count as
// success and resolve to the *existing* entry id, so Add & List can link the
// listing to it), or null on failure (after alerting). Both single-capture
// (via _addScannedToShelf) and batch shelf-photo capture route through here,
// so the append-only books invariant and the no-ISBN insert path live in one
// place. `book` shape: { id?, isbn?, title, author, cover_url }.
async function _addBookToShelf(book, shelfType, opts = {}) {
  if (!book) return null;
  // Batch shelf capture passes { silent:true } so one bad row doesn't fire a
  // dialog per book; it aggregates failures into a single summary toast. The
  // single-capture path passes nothing → alerts exactly as before.
  const alertErr = (m) => { if (!opts.silent) showToast(m, "error"); };
  if (!book.id && isPlaceholderTitle(book.title)) {
    alertErr("Please enter the book's title before adding it to your shelf.");
    return null;
  }

  const { data: { user } } = await supabaseClient.auth.getUser();
  if (!user) { alertErr("Please log in first."); return null; }

  let bookId = book.id;

  if (!bookId && book.isbn) {
    // Reuse the shared select→insert helper. NEVER upsert here: catalog rows
    // are append-only for clients (§6.1) — an upsert's ON CONFLICT DO UPDATE
    // would let any user overwrite the canonical title/author/cover for a
    // shared ISBN (and is denied by RLS anyway, since books has no client
    // UPDATE policy).
    try {
      bookId = await deps.ensureBook({
        isbn: book.isbn,
        title: book.title,
        author: book.author,
        coverUrl: book.cover_url,
      });
    } catch (e) {
      console.error("Couldn't ensure catalog book:", e);
      alertErr("Couldn't save book. Please try again.");
      return null;
    }
  } else if (!bookId) {
    // No ISBN (pre-ISBN era books from the cover path). There is no key to
    // upsert on — never upsert with isbn:"" (all such books would collapse
    // into one row). Best-effort dedup by exact title+author, else insert.
    // Requires db/books_isbn_nullable.sql (ToDo 14); until applied the insert
    // fails and the user sees the retry alert.
    let query = supabaseClient
      .from("books").select("id").is("isbn", null).eq("title", book.title);
    query = book.author ? query.eq("author", book.author) : query.is("author", null);
    const { data: matches } = await query.limit(1);
    if (matches && matches.length) {
      bookId = matches[0].id;
    } else {
      const { data: inserted, error } = await supabaseClient
        .from("books")
        .insert({ isbn: null, title: book.title, author: book.author || null, cover_url: book.cover_url || null })
        .select("id").single();
      if (error || !inserted) { alertErr("Couldn't save book. Please try again."); return null; }
      bookId = inserted.id;
    }
  }

  const { data: entry, error: shelfError } = await supabaseClient
    .from("shelf_entries")
    .insert({ user_id: user.id, book_id: bookId, shelf_type: shelfType })
    .select("id")
    .single();

  const isDuplicate = !!(shelfError && shelfError.code === "23505");
  if (shelfError && !isDuplicate) {
    alertErr("Couldn't add to shelf. Please try again.");
    return null;
  }

  let entryId = entry ? entry.id : null;
  if (isDuplicate) {
    const { data: existing } = await supabaseClient
      .from("shelf_entries")
      .select("id")
      .eq("user_id", user.id)
      .eq("book_id", bookId)
      .eq("shelf_type", shelfType)
      .maybeSingle();
    entryId = existing ? existing.id : null;
  }

  return { book, bookId, entryId, isDuplicate };
}

// Thin wrapper for the single-capture paths: operates on the currently
// scanned book. Batch shelf capture calls _addBookToShelf directly per row.
async function _addScannedToShelf(shelfType) {
  return _addBookToShelf(_scannedBookData, shelfType);
}

async function addScannedBook(shelfType) {
  const result = await _addScannedToShelf(shelfType);
  if (!result) return;
  const { book, isDuplicate } = result;

  _bumpLoopMetric(shelfType === "have" ? "addsHave" : "addsWant"); // metric: intent
  if (isDuplicate) _bumpLoopMetric("duplicates"); // metric: outcome overlay

  // Batch capture (core loop): stay in the scanner and go straight back to
  // capture — the next book must cost zero extra taps. The shelf refreshes in
  // the background; the modal closes only when the user decides they're done.
  if (!isDuplicate) _bumpCaptureCount();
  if (shelfType === "have") deps.loadShelfHave(); else deps.loadShelfWant();

  const shelfLabel = shelfType === "have" ? "Books I Have" : "Books I Want";
  await scannerReset();
  _flashAddedMessage(
    isDuplicate
      ? `<i class="fas fa-info-circle"></i> “${escapeHTML(book.title)}” is already on your shelf.`
      : `<i class="fas fa-check-circle"></i> “${escapeHTML(book.title)}” added to ${shelfLabel}.`
  );
  // If the capture came from live camera, put the viewfinder straight back up.
  // Photo/manual paths return to the capture-choice screen (a file picker
  // can't be reopened programmatically).
  if (_lastCaptureLive) startLiveCamera();
}

// "Add & List" (plan §3.0): one clean transition from a fresh capture into a
// pre-filled sell form. The book lands on Books I Have, the scanner closes,
// and the sell modal opens with the details filled in. The listing is created
// only when the user confirms condition/price and submits — never silently.
async function addScannedBookAndList() {
  const result = await _addScannedToShelf("have");
  if (!result) return;

  _bumpLoopMetric("addAndList"); // metric: listing INTENT (creation counts on submit)
  if (result.isDuplicate) _bumpLoopMetric("duplicates");
  _pendingLoopListing = true; // consumed by handleSellBook on successful insert

  if (!result.isDuplicate) _bumpCaptureCount();
  deps.loadShelfHave(); // background refresh

  await closeBarcodeScanner();
  deps.openSellModalPrefilled(
    result.book,
    result.entryId,
    "Added to your shelf ✓ — confirm condition and price below",
    result.bookId
  );
}

// "No, Enter Manually" on the confirmation screen: close the scanner and open
// the manual Add to Shelf ("Books I Have") form pre-filled with any scanned info.
async function scannerManualFromFound() {
  const prefill = _scannedBookData ? { ..._scannedBookData } : null;
  await closeBarcodeScanner();
  if (deps.openManualShelfEntry) deps.openManualShelfEntry(prefill);
}

async function scannerReset() {
  await _stopLiveScanner();
  _scannedBookData = null;
  _lastScanFile = null;
  _shelfRows = [];
  _showScannerState("scanning");
  _resetCameraView();
  document.getElementById("scannerAddedMsg").style.display = "none";
  document.getElementById("scannerPhotoInput").value = "";
  document.getElementById("scannerCoverInput").value = "";
  document.getElementById("scannerShelfInput").value = "";
  document.getElementById("scannerVisionFallback").style.display = "none";
  document.getElementById("scannerCoverResults").style.display = "none";
}

async function closeBarcodeScanner() {
  _loopTimerStop();
  await _stopLiveScanner();
  _lastCaptureLive = false;
  clearTimeout(_addedMsgTimer);
  document.getElementById("barcodeScannerModal").style.display = "none";
  document.getElementById("scannerAddedMsg").style.display = "none";
  document.getElementById("barcodeScannerView").innerHTML = "";
  document.getElementById("scannerPhotoInput").value = "";
  document.getElementById("scannerCoverInput").value = "";
  document.getElementById("scannerShelfInput").value = "";
  document.getElementById("scannerVisionFallback").style.display = "none";
  document.getElementById("scannerCoverResults").style.display = "none";
  _scannedBookData = null;
  _lastScanFile = null;
  _shelfRows = [];
}

async function scanFromPhoto(input) {
  const file = input.files[0];
  if (!file) return;
  _lastCaptureLive = false;
  _lastScanFile = file; // saved for AI barcode retry
  _setStatus("Scanning photo…", "busy");
  await _stopLiveScanner();

  const code = await _readPhotoBarcode(file);
  if (code) {
    await _onBarcodeDetected(code);
    return;
  }
  _setStatus("Couldn't read barcode — try AI reader, scan the cover, or enter manually.", "error");
  document.getElementById("scannerVisionFallback").style.display = "";
  input.value = "";
  document.getElementById("scannerPhotoInput").value = "";
}

// Try each reader until one finds an ISBN. They fail on different photos: ZXing
// reads small barcodes Quagga2 misses, Quagga2 reads blurry and 45° ones ZXing
// misses. Returns a non-ISBN code only if no reader found an ISBN, else null.
async function _readPhotoBarcode(file) {
  const readers = [_readWithZXing, _readWithQuagga];
  if ("BarcodeDetector" in window) readers.unshift(_readWithNative);
  let otherCode = null;
  for (const read of readers) {
    try {
      const code = await read(file);
      if (_isIsbnCode(code)) return code;
      otherCode = otherCode || code;
    } catch (e) {
      console.warn("Barcode reader failed:", e);
    }
  }
  return otherCode;
}

async function _readWithNative(file) {
  const bitmap = await createImageBitmap(file);
  try {
    return _pickBarcode(await new BarcodeDetector({ formats: BARCODE_FORMATS }).detect(bitmap));
  } finally {
    bitmap.close();
  }
}

async function _readWithZXing(file) {
  const { BarcodeDetector: ZXingDetector } = await _loadZXing();
  const bitmap = await createImageBitmap(file);
  try {
    // No ean_8/upc_e: books don't use them and they misread background texture.
    const detector = new ZXingDetector({ formats: ["ean_13", "upc_a", "code_128"] });
    return _pickBarcode(await detector.detect(_capPixels(bitmap)));
  } finally {
    bitmap.close();
  }
}

async function _readWithQuagga(file) {
  await _loadExternalScript("quagga", "Quagga");
  const objUrl = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      Quagga.decodeSingle({
        src: objUrl,
        numOfWorkers: 0,
        decoder: { readers: ["ean_reader", "ean_8_reader", "code_128_reader", "upc_reader"] },
        locate: true,
      }, (result) => {
        resolve(result && result.codeResult ? result.codeResult.code : null);
      });
    });
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

// ZXing (WebAssembly) behind the standard BarcodeDetector interface.
async function _loadZXing() {
  await _loadExternalScript("zxing", "BarcodeDetectionAPI");
  const api = window.BarcodeDetectionAPI;
  // Same CDN host as our other scripts. Repeat calls reuse the loaded module.
  api.prepareZXingModule({ overrides: ZXING_OVERRIDES, fireImmediately: false });
  return api;
}

// iOS Safari can't read back a canvas above ~16.7 megapixels, which newer
// phone photos exceed. Shrink those; barcodes stay readable.
function _capPixels(bitmap) {
  const MAX_PIXELS = 12e6;
  const pixels = bitmap.width * bitmap.height;
  if (pixels <= MAX_PIXELS) return bitmap;
  const scale = Math.sqrt(MAX_PIXELS / pixels);
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(bitmap.width * scale);
  canvas.height = Math.floor(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// ─────────────────────────────────────────────────────────────────────────────
// Vision OCR helpers (vision-extract Edge Function)
// ─────────────────────────────────────────────────────────────────────────────

// Compress a phone photo to a fast, OCR-friendly JPEG (~150-300 KB) and return
// { base64, mimeType }. Keeps small JPEG/PNG/WebP files (<= 800 KB) as-is.
async function _compressAndEncode(file) {
  const FAST_MAX_BYTES = 800 * 1024;
  const MAX_DIM = 1400;
  const ALLOWED = ["image/jpeg", "image/png", "image/webp"];
  const fileType = (file.type || "").toLowerCase();

  // Fast path: already small and a Gemini-supported format.
  if (file.size <= FAST_MAX_BYTES && ALLOWED.includes(fileType)) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result;
        const [header, base64] = dataUrl.split(",");
        const mimeType = header.match(/:(.*?);/)?.[1]?.toLowerCase() || fileType;
        resolve({ base64, mimeType: ALLOWED.includes(mimeType) ? mimeType : "image/jpeg" });
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  // Phone photo (> 800 KB or HEIC/HEIF) — downscale to max 1400px & encode JPEG.
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const longest = Math.max(bitmap.width, bitmap.height) || 1;
    const scale = longest > MAX_DIM ? MAX_DIM / longest : 1;
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    canvas.width = w;
    canvas.height = h;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, w, h);
  } finally {
    bitmap.close();
  }

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error("Couldn't convert this photo. Try JPEG or PNG.")); return; }
      const reader = new FileReader();
      reader.onload = () => {
        resolve({ base64: reader.result.split(",")[1], mimeType: "image/jpeg" });
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    }, "image/jpeg", 0.82);
  });
}

// Call the vision-extract Edge Function. Returns the parsed `data` object,
// or throws with the actual server error message on failure.
async function _callVisionExtract(base64, mimeType, mode) {
  const { data, error } = await supabaseClient.functions.invoke("vision-extract", {
    body: { imageBase64: base64, mimeType, mode },
  });
  if (error) {
    let detail = error.message || "Vision read failed";
    try {
      const resp = error.context;
      if (resp && typeof resp.status === "number") {
        let serverMsg = "";
        try {
          const j = await resp.clone().json();
          serverMsg = j?.error || j?.message || "";
        } catch {
          serverMsg = (await resp.clone().text().catch(() => "")).slice(0, 140);
        }
        // 5xx = the AI service failed, not the photo; don't tell people to retake it.
        if (resp.status >= 500) serverMsg = "The AI reader isn't working right now. Scan the barcode or enter the ISBN instead.";
        if (serverMsg) detail = `${serverMsg} (HTTP ${resp.status})`;
        else detail = `${detail} (HTTP ${resp.status})`;
      }
    } catch { /* fall back to error.message */ }
    throw new Error(detail);
  }
  if (!data || !data.ok) throw new Error((data && data.error) || "Couldn't read the image.");
  return data.data;
}

// Called by the "Try AI barcode reader" button — retries the last failed
// scan photo through the vision-extract Edge Function (barcode mode).
async function retryWithVision() {
  if (!_lastScanFile) return;
  _lastCaptureLive = false;
  document.getElementById("scannerVisionFallback").style.display = "none";
  _setStatus("Reading barcode with AI…", "busy");

  try {
    const { base64, mimeType } = await _compressAndEncode(_lastScanFile);
    const result = await _callVisionExtract(base64, mimeType, "barcode");
    const isbn = (result.isbn || "").replace(/[\s-]/g, "");

    if (/^(\d{13}|\d{9}[\dXx])$/.test(isbn)) {
      _setStatus("Barcode read: " + isbn + " — looking up…", "busy");
      await _onBarcodeDetected(isbn);
    } else {
      _setStatus("Couldn't read the ISBN. Try scanning the cover or enter manually.", "error");
      document.getElementById("scannerManualEntry").style.display = "";
    }
  } catch (e) {
    console.error("Vision barcode retry failed:", e);
    _setStatus(e.message || "Couldn't read the image. Enter details manually.", "error");
    document.getElementById("scannerManualEntry").style.display = "";
  }
}

const _plainTitle = (t) => String(t || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

function _sameTitle(a, b) {
  const x = _plainTitle(a), y = _plainTitle(b);
  return Boolean(x && y) && (x.includes(y) || y.includes(x));
}

// Books without an ISBN count as the same only if everything shown matches.
function _uniqueBooks(books) {
  const seen = new Set();
  return books.filter((b) => {
    const key = b.isbn || [b.title, b.author, b.year, b.detail, b.cover].join("|").toLowerCase();
    return !seen.has(key) && seen.add(key);
  });
}

async function _pickCoverChoice(book) {
  document.getElementById("scannerCoverResults").style.display = "none";
  _setStatus("");
  if (_scannerTarget === "sell") {
    await closeBarcodeScanner();
    deps.selectSellBook(book.isbn || "", book.title, book.author, book.cover);
  } else if (_scannerTarget === "shelf") {
    await closeBarcodeScanner();
    deps.selectShelfBook(book.isbn || "", book.title, book.author, book.cover);
  } else {
    // Dashboard capture: land on the same found screen as a barcode scan
    // (Have / Want / Add & List) — with or without an ISBN.
    await _confirmCoverCandidate(book);
  }
}

const _CREDIT_STOP_WORDS = new Set([
  "by", "with", "and", "of", "the", "from", "in", "for", "on", "to", "a", "an",
  "illustrated", "illustrations", "illustration", "illustrator", "illus",
  "pictures", "drawings", "art", "artwork", "paintings", "cover",
  "translated", "translation", "translator", "trans",
  "edited", "edition", "editor", "ed",
  "foreword", "introduction", "intro", "afterword", "preface", "notes", "commentary", "epilogue", "prologue",
  "adapted", "adaptation", "retold", "abridged", "compiled", "selected", "designed",
  "photographs", "photography", "photographer",
  "jr", "sr", "ii", "iii", "iv", "phd", "md", "dr", "mr", "mrs", "ms", "prof", "sir", "dame",
]);

function _foldText(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Extract credited names (e.g. "Illustrated by Tove Jansson" -> ["tove jansson"]).
// Ignores case, accents, role words ("illustrated", "by", etc.) and initials.
function _creditNames(credits) {
  if (!credits) return [];
  const names = [];
  for (const part of _foldText(credits).split(/[,;/&\n]|\b(?:and|with)\b/)) {
    const words = (part.match(/[\p{L}\p{N}]+/gu) || [])
      .filter((w) => w.length >= 2 && /^\p{L}+$/u.test(w) && !_CREDIT_STOP_WORDS.has(w));
    if (words.length) names.push(words.join(" "));
  }
  return [...new Set(names)];
}

// Special editions are often cataloged as a separate book from the main one,
// so a plain title + author search never reaches them. Search with each
// credited name too (two at most, to stay quick).
async function _searchByCredits(title, names) {
  const found = await Promise.all(names.slice(0, 2).map((name) =>
    searchBooksAPI(title + " " + name, { requireIsbn: false }).catch(() => [])));
  return found.flatMap((books) => books.filter((b) => _sameTitle(b.title, title)).slice(0, 2));
}

function _detailMatchesCredits(detail, surnames) {
  if (!detail || !surnames.length) return false;
  const tokens = new Set(_foldText(detail).match(/\p{L}+/gu) || []);
  return surnames.some((s) => tokens.has(s));
}

// Load editions within a 6-second budget when cover credits are present, so
// matching editions (e.g. a specific illustrator) appear first. Fails soft:
// on timeout or error, the caller falls back to the normal cover choices list.
async function _prefetchEditionsForCredits(works, surnames, maxMs = 6000) {
  const matched = [];
  const other = [];
  let offset = 0;
  const deadline = Date.now() + maxMs;

  while (works.length) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    let timer;
    let page;
    try {
      page = await Promise.race([
        fetchOpenLibraryEditions(works[0], offset),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Editions prefetch timed out")), remaining);
        }),
      ]);
    } catch (e) {
      console.warn("Credits edition prefetch unavailable:", e.message);
      break;
    } finally {
      clearTimeout(timer);
    }
    for (const ed of page.editions) {
      if (_detailMatchesCredits(ed.detail, surnames)) matched.push(ed);
      else other.push(ed);
    }
    offset += 100;
    if (page.done) {
      works.shift();
      offset = 0;
    }
    if (matched.length) break; // found it: "Show more covers" loads the rest
  }

  matched.sort((a, b) => Boolean(b.cover) - Boolean(a.cover));
  return { matched, other, offset };
}

// Five choices, then "Show more covers": first every edition of the matching
// book, then the remaining search results. When cover credits matched any
// prefetched editions, those appear at the very top of the list.
function _renderCoverChoices(container, results, works, prefetched = null) {
  const FIRST = 5, MORE = 10;
  const matched = prefetched ? prefetched.matched : [];
  let choices = matched.length
    ? _uniqueBooks([...matched, ...results.slice(0, FIRST)])
    : results.slice(0, FIRST);
  let shown = Math.min(choices.length, FIRST);
  let bufferedEditions = prefetched ? prefetched.other : [];
  let offset = prefetched ? prefetched.offset : 0;
  let restAdded = false;

  const hasMore = () =>
    shown < choices.length || bufferedEditions.length > 0 || works.length > 0 || (!restAdded && results.length > FIRST);

  async function loadMore() {
    while (choices.length < shown + MORE && hasMore()) {
      if (bufferedEditions.length) {
        choices = _uniqueBooks([...choices, ...bufferedEditions]);
        bufferedEditions = [];
      } else if (works.length) {
        const { editions, done } = await fetchOpenLibraryEditions(works[0], offset);
        choices = _uniqueBooks([...choices, ...editions]);
        offset += 100;
        if (done) { works.shift(); offset = 0; }
      } else if (!restAdded) {
        restAdded = true;
        choices = _uniqueBooks([...choices, ...results.slice(FIRST)]);
      } else break;
    }
    shown = Math.min(choices.length, shown + MORE);
  }

  function render() {
    const scrollTop = container.scrollTop;
    deps.renderBookSearchResults(choices.slice(0, shown), container, _pickCoverChoice);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-secondary scanner-more-covers";
    button.textContent = hasMore() ? "Show more covers" : "None of these: enter it myself";
    button.onclick = hasMore() ? async () => {
      button.disabled = true;
      button.textContent = "Loading more covers…";
      try {
        await loadMore();
      } catch (e) {
        console.warn("More editions unavailable:", e.message);
        works.length = 0; // fall back to the other search results
        await loadMore();
      }
      if (button.isConnected) render(); // a newer scan may have replaced this list
    } : () => {
      document.getElementById("scannerManualEntry").style.display = "";
      document.getElementById("scannerManualEntry").scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    container.appendChild(button);
    container.scrollTop = scrollTop;
  }
  render();
}

// Called by the "Scan Book Cover" file input. Sends the cover photo to
// vision-extract (cover mode), searches by the returned title/author,
// and shows candidates for the user to confirm — never silently auto-fills.
async function scanCoverPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  _lastCaptureLive = false;

  const coverResultsDiv = document.getElementById("scannerCoverResults");
  _setStatus("Reading cover…", "busy");
  coverResultsDiv.style.display = "none";
  document.getElementById("scannerVisionFallback").style.display = "none";

  try {
    const { base64, mimeType } = await _compressAndEncode(file);
    const result = await _callVisionExtract(base64, mimeType, "cover");

    const title = (result.title || "").trim();
    const author = (result.author || "").trim();
    const credits = (result.credits || "").trim();
    const isbnRaw = (result.isbn || "").replace(/[\s-]/g, "");

    const isbnHint = /^(\d{13}|\d{9}[\dXx])$/.test(isbnRaw) && result.confidence === "high" ? isbnRaw : "";

    if (!title && isbnHint) {
      _setStatus("ISBN found on cover: " + isbnHint + " — looking up…", "busy");
      await _onBarcodeDetected(isbnHint);
      return;
    }

    if (!title) {
      _setStatus("Couldn't read the cover. Try a clearer photo or enter details manually.", "error");
      document.getElementById("scannerManualEntry").style.display = "";
      return;
    }

    const query = [title, author].filter(Boolean).join(" ");
    _setStatus("Searching: " + [title, author].filter(Boolean).join(" · ") + "…", "busy");

    // Search local BookSharez DB and external catalogs in parallel (local first).
    // An ISBN "read" from a front cover may be the AI's guess at an edition, so
    // it only adds a first suggestion; the user still picks from the list.
    const titleLower = title.toLowerCase();
    const creditNames = _creditNames(credits);
    const [hinted, localRes, externalResults, creditResults] = await Promise.all([
      isbnHint
        ? Promise.race([_fetchBookByISBN(isbnHint), new Promise((r) => setTimeout(r, 6000, null))]).catch(() => null)
        : null,
      supabaseClient
        .from("books")
        .select("id, isbn, title, author, cover_url")
        .ilike("title", `%${title}%`)
        .limit(5)
        .then((r) => (r.data || []).filter((b) => (b.title || "").toLowerCase().includes(titleLower)))
        .catch(() => []),
      searchBooksAPI(query, { requireIsbn: false }).catch(() => []),
      _searchByCredits(title, creditNames),
    ]);

    const catalogRows = hinted && _sameTitle(hinted.title, title) ? [hinted, ...localRes] : localRes;
    const results = _uniqueBooks([
      ...catalogRows.map((b) => ({ isbn: b.isbn || "", title: b.title, author: b.author || "", cover: b.cover_url || "" })),
      ...creditResults,
      ...externalResults,
    ]);

    if (!results.length) {
      _setStatus("No matches found. You can enter the details manually below.", "error");
      document.getElementById("scannerManualEntry").style.display = "";
      return;
    }

    // Books whose editions we can load. Taken from the full search results, not
    // `results`: there, a copy already saved in our catalog hides the matching
    // search result. Books found by the credited name come first.
    const works = [...creditResults, ...externalResults]
      .filter((b, i, all) => b.workKey && _sameTitle(b.title, title) && all.findIndex((o) => o.workKey === b.workKey) === i)
      .slice(0, 3);

    let prefetched = null;
    const creditSurnames = creditNames.map((name) => name.split(" ").pop());
    if (creditSurnames.length && works.length) {
      _setStatus("Checking editions…", "busy");
      prefetched = await _prefetchEditionsForCredits(works, creditSurnames, 6000);
    }

    _setStatus("Select the correct book:");
    coverResultsDiv.style.display = "";
    _renderCoverChoices(coverResultsDiv, results, works, prefetched);
    coverResultsDiv.scrollIntoView({ behavior: "smooth", block: "nearest" });
  } catch (e) {
    console.error("Cover scan failed:", e);
    const msg = e.message || "Couldn't read the cover. Enter details manually.";
    _setStatus(msg, "error");
    document.getElementById("scannerManualEntry").style.display = "";
  } finally {
    input.value = "";
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Multi-book shelf-photo capture (docs/SHELF_PHOTO_CAPTURE.md)
// One photo → many book hints (vision-extract "shelf" mode) → resolve each to a
// catalog candidate → a single batch REVIEW screen (deselect, don't confirm
// each) → bulk add to a shelf. The batch-level confirm keeps the cover-path
// invariant: nothing is added the user didn't leave checked.
// ─────────────────────────────────────────────────────────────────────────────

// Called by the "Scan a Shelf" file input. Reads many books from one photo and
// hands off to the review screen. Never silently adds anything.
async function scanShelfPhoto(input) {
  const file = input.files[0];
  if (!file) return;
  _lastCaptureLive = false;

  _setStatus("Reading shelf…", "busy");
  document.getElementById("scannerVisionFallback").style.display = "none";
  document.getElementById("scannerCoverResults").style.display = "none";
  await _stopLiveScanner();

  try {
    const { base64, mimeType } = await _compressAndEncode(file);
    const result = await _callVisionExtract(base64, mimeType, "shelf");
    const books = (result && Array.isArray(result.books)) ? result.books : [];

    if (!books.length) {
      _setStatus("Couldn't identify books in this photo — try better lighting or fewer books per shot, or scan them individually.", "error");
      return;
    }

    _setStatus("Matching " + books.length + " book" + (books.length === 1 ? "" : "s") + "…", "busy");
    const rows = await _resolveShelfCandidates(books);
    _bumpLoopMetric("shelfPhotos"); // metric: one shelf shot (books count on add)
    _setStatus("");
    _renderShelfReview(rows);
  } catch (e) {
    console.error("Shelf scan failed:", e);
    _setStatus(e.message || "Couldn't read the shelf. Try again or scan books individually.", "error");
  } finally {
    input.value = "";
  }
}

// Resolve each detected {title, author, confidence} to a catalog candidate via
// searchBooksAPI, with bounded concurrency so a 30-book shelf doesn't fan out
// into 30 simultaneous requests. Dedupes rows that resolve to the same book.
async function _resolveShelfCandidates(books) {
  const CONCURRENCY = 4;
  const rows = new Array(books.length);
  let next = 0;

  async function worker() {
    while (next < books.length) {
      const i = next++;
      const b = books[i];
      const query = [b.title, b.author].filter(Boolean).join(" ");
      let match = null;
      try {
        // requireIsbn:false — pre-ISBN / old editions are normal shelf finds.
        const results = await searchBooksAPI(query, { requireIsbn: false });
        if (results && results.length) match = results[0];
      } catch (e) { /* no match — the row stays unmatched */ }
      const highOrMed = b.confidence === "high" || b.confidence === "medium";
      rows[i] = {
        detected: b,
        match,
        status: match ? "matched" : "unmatched",
        // Pre-check policy (§8): a catalog match AND high/medium confidence.
        checked: !!match && highOrMed,
      };
    }
  }

  const n = Math.min(CONCURRENCY, books.length);
  await Promise.all(Array.from({ length: n }, worker));

  // Dedup: two spines can read to the same book (or the same title twice).
  const seen = new Set();
  const deduped = [];
  for (const r of rows) {
    const m = r.match;
    const key = m
      ? (m.isbn ? "i:" + m.isbn
         : "t:" + (m.title || "").toLowerCase() + "|" + (m.author || "").toLowerCase())
      : "d:" + (r.detected.title || "").toLowerCase() + "|" + (r.detected.author || "").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(r);
  }
  return deduped;
}

// Build the review checklist. DOM-constructed (not innerHTML) so titles with
// quotes/brackets can't break markup — same rule as the shelf/profile cards.
function _renderShelfReview(rows) {
  _shelfRows = rows;
  const list = document.getElementById("scannerShelfList");
  const matched = rows.filter(r => r.status === "matched").length;
  document.getElementById("scannerShelfHint").textContent =
    "Found " + matched + " of " + rows.length + " — uncheck any that are wrong, then add:";
  list.innerHTML = "";

  rows.forEach((r, i) => {
    const m = r.match || {};
    const title = (r.match ? (m.title || r.detected.title) : r.detected.title) || "Unknown title";
    const author = r.match ? (m.author || "") : (r.detected.author || "");
    const cover = (r.match && m.cover) || FALLBACK_COVER;

    const rowEl = document.createElement("label");
    rowEl.className = "scanner-shelf-row" + (r.status === "unmatched" ? " scanner-shelf-row-unmatched" : "");

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "scanner-shelf-check";
    cb.checked = r.checked;
    cb.disabled = r.status === "unmatched";
    cb.addEventListener("change", () => { _shelfRows[i].checked = cb.checked; _updateShelfAddBtn(); });

    const img = document.createElement("img");
    img.className = "scanner-shelf-cover";
    img.src = cover;
    img.alt = "";

    const info = document.createElement("div");
    info.className = "scanner-shelf-info";
    const t = document.createElement("div");
    t.className = "scanner-shelf-title";
    t.textContent = title;
    const a = document.createElement("div");
    a.className = "scanner-shelf-author";
    a.textContent = r.status === "unmatched"
      ? "No catalog match — scan this one individually"
      : (author ? "by " + author : "");
    info.appendChild(t);
    info.appendChild(a);

    rowEl.appendChild(cb);
    rowEl.appendChild(img);
    rowEl.appendChild(info);
    list.appendChild(rowEl);
  });

  _updateShelfAddBtn();
  _showScannerState("shelfReview");
}

function _updateShelfAddBtn() {
  const n = _shelfRows.filter(r => r.checked).length;
  const btn = document.getElementById("scannerShelfAddBtn");
  if (!btn) return;
  btn.textContent = n > 0 ? "Add " + n + " to Books I Have" : "Select books to add";
  btn.disabled = n === 0;
}

// Bulk-add the checked rows in one pass. Aggregates duplicates and failures
// into a single summary toast (no per-row dialogs — _addBookToShelf runs silent
// here). Each newly-added book counts as one capture.
async function addSelectedShelfBooks(shelfType = "have") {
  const selected = _shelfRows.filter(r => r.checked && r.match);
  if (!selected.length) return;

  const btn = document.getElementById("scannerShelfAddBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Adding…"; }

  let added = 0, dupes = 0, failed = 0;
  for (const r of selected) {
    const m = r.match;
    const book = {
      isbn: m.isbn || null,
      title: m.title || r.detected.title,
      author: m.author || r.detected.author || "",
      cover_url: m.cover || "",
    };
    const res = await _addBookToShelf(book, shelfType, { silent: true });
    if (!res) { failed++; continue; }
    _bumpLoopMetric(shelfType === "have" ? "addsHave" : "addsWant"); // metric: intent
    if (res.isDuplicate) {
      dupes++;
      _bumpLoopMetric("duplicates");
    } else {
      added++;
      _bumpLoopMetric("captures"); // metric: a book reached a confirmed, added state
      _bumpCaptureCount();
    }
  }

  if (shelfType === "have") deps.loadShelfHave(); else deps.loadShelfWant();

  const shelfLabel = shelfType === "have" ? "Books I Have" : "Books I Want";
  let msg = `<i class="fas fa-check-circle"></i> Added ${added} book${added === 1 ? "" : "s"} to ${shelfLabel}.`;
  if (dupes) msg += ` ${dupes} already on your shelf.`;
  if (failed) msg += ` ${failed} couldn’t be saved.`;

  await scannerReset();
  _flashAddedMessage(msg);
}

// ── Add & List completion (crosses the module boundary) ─────────────────────
// _pendingLoopListing is set when Add & List is tapped; the sell flow in
// main.js reports how it ended. Submitted successfully → count the listing;
// cancelled/abandoned or the form's book changed → not a created listing.
export function loopListingCreated() {
  if (_pendingLoopListing) {
    _pendingLoopListing = false;
    _bumpLoopMetric("listingsCreated");
  }
}

export function loopListingCancelled() {
  _pendingLoopListing = false;
}

export {
  openBookScanner, openBarcodeScanner, startLiveCamera, showIsbnEntry, scanFromPhoto,
  scanCoverPhoto, retryWithVision, addScannedBook, addScannedBookAndList,
  scanShelfPhoto, addSelectedShelfBooks,
  scannerReset, closeBarcodeScanner, scannerManualLookup, scannerIsbnTyped, scannerManualFromFound, loopMetricsSummary,
  // internal, but probed by verify-vision.js (through main.js's window block)
  _compressAndEncode, _callVisionExtract,
};
