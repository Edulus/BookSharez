-- Clean up placeholder catalog rows saved as "ISBN: <number>" when an earlier
-- lookup failed (e.g. 9780008275990). Safe to run more than once.
--
-- Paste into Supabase Dashboard → SQL Editor → Run.

-- 1. Preview any placeholder rows and whether they are referenced.
SELECT
  b.id,
  b.isbn,
  b.title,
  b.hc_enriched_at,
  (SELECT count(*) FROM shelf_entries s WHERE s.book_id = b.id) AS shelf_count,
  (SELECT count(*) FROM listings l      WHERE l.book_id = b.id) AS listing_count
FROM books b
WHERE b.title ~* '^ISBN:\s*[\dXx\s-]+$';

-- 2. Delete placeholder rows that have NO shelf entries and NO listings.
DELETE FROM books b
WHERE b.title ~* '^ISBN:\s*[\dXx\s-]+$'
  AND NOT EXISTS (SELECT 1 FROM shelf_entries s WHERE s.book_id = b.id)
  AND NOT EXISTS (SELECT 1 FROM listings l      WHERE l.book_id = b.id);

-- 3. For any placeholder rows still referenced by a user's shelf or listing,
--    clear hc_enriched_at so the next isbn-lookup / book-enrichment call
--    refetches and repairs title, author, and cover_url in place.
UPDATE books
SET hc_enriched_at = NULL
WHERE title ~* '^ISBN:\s*[\dXx\s-]+$';
