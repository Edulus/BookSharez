// "Books I Have" as a spreadsheet file. shelfToCsv() is pure (no DOM, no
// network); downloadShelfCsv() fetches the owner's rows and saves the file.
import { formatCondition } from "./book-render.js?v=20261226b";
import { showToast } from "./ui-feedback.js";

// Supabase returns at most 1000 rows per request, so read in pages.
const PAGE_SIZE = 1000;

const BOOK_FIELDS =
  "id, isbn, title, author, publisher, publish_date, page_count, cover_url, " +
  "hc_genres, hc_series_name, hc_series_pos, hc_slug";

// Language is left out on purpose: the database fills in "en" when it is
// unknown, so the column would be wrong for some books.
const COLUMNS = [
  ["Title", (b) => b.title],
  ["Author", (b) => b.author],
  ["ISBN", (b) => b.isbn],
  ["Publisher", (b) => b.publisher],
  // Year only: when a source gives just a year it is stored as January 1.
  ["Year Published", (b) => String(b.publish_date || "").slice(0, 4)],
  ["Pages", (b) => b.page_count],
  ["Genres", (b) => (Array.isArray(b.hc_genres) ? b.hc_genres.join("; ") : "")],
  ["Series", (b) => b.hc_series_name],
  ["Series Number", (b) => (b.hc_series_pos == null ? "" : Number(b.hc_series_pos))],
  ["Date Added", (b, entry) => String(entry.added_at || "").slice(0, 10)],
  ["For Sale", (b, entry, sale) => (sale.length ? "Yes" : "No")],
  ["For Sale Price", (b, entry, sale) => sale.map((l) => Number(l.price).toFixed(2)).join("; ")],
  ["For Sale Condition", (b, entry, sale) => sale.map((l) => formatCondition(l.condition)).join("; ")],
  ["Cover Image", (b) => b.cover_url],
  ["Hardcover Link", (b) => (b.hc_slug ? "https://hardcover.app/books/" + encodeURIComponent(b.hc_slug) : "")],
];

function csvCell(value) {
  let text = value == null ? "" : String(value);
  // A cell starting with one of these runs as a formula in Excel and Sheets.
  // Book titles can come from anyone, so make it plain text.
  if (/^\s*[=+\-@]/.test(text)) text = "'" + text;
  return /[",;\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

export function shelfToCsv(entries, listings = []) {
  const saleByBook = new Map();
  listings.forEach((l) => saleByBook.set(l.book_id, [...(saleByBook.get(l.book_id) || []), l]));

  const rows = entries.map((entry) => {
    const book = entry.books || {};
    const sale = saleByBook.get(book.id) || [];
    return COLUMNS.map(([, read]) => csvCell(read(book, entry, sale))).join(",");
  });
  // The leading mark tells Excel the file is UTF-8, so accents survive.
  return "\uFEFF" + [COLUMNS.map(([name]) => name).join(","), ...rows].join("\r\n") + "\r\n";
}

async function fetchAll(buildQuery) {
  const rows = [];
  for (;;) {
    const { data, error } = await buildQuery().range(rows.length, rows.length + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

export async function downloadShelfCsv() {
  const button = document.getElementById("downloadShelfBtn");
  button.disabled = true;
  try {
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      showToast("Please log in to download your books.", "error");
      return;
    }
    // Ordering by id as well keeps pages from repeating or skipping rows.
    const [entries, listings] = await Promise.all([
      fetchAll(() => supabaseClient
        .from("shelf_entries")
        .select(`id, added_at, books!inner(${BOOK_FIELDS})`)
        .eq("user_id", user.id)
        .eq("shelf_type", "have")
        .order("added_at", { ascending: false })
        .order("id")),
      fetchAll(() => supabaseClient
        .from("listings")
        .select("id, book_id, price, condition")
        .eq("user_id", user.id)
        .eq("status", "active")
        .order("id")),
    ]);
    if (entries.length === 0) {
      showToast("There are no books on this shelf yet.", "info");
      return;
    }

    const url = URL.createObjectURL(new Blob([shelfToCsv(entries, listings)], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `booksharez-my-books-${new Date().toLocaleDateString("en-CA")}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000); // phones may still be reading it
    showToast(`Downloading ${entries.length} ${entries.length === 1 ? "book" : "books"}.`, "success");
  } catch (err) {
    console.error("Shelf download failed:", err);
    showToast("Couldn't download your books. Please try again.", "error");
  } finally {
    button.disabled = false;
  }
}
