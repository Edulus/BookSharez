-- Safe cleanup/inspection script for placeholder catalog rows saved as
-- "ISBN: <number>" when an earlier lookup failed (e.g. 9780008275990).
-- Safe to run more than once.
--
-- ALL three tables referencing books(id) with ON DELETE CASCADE are checked:
--   1. listings          (db/schema.sql)
--   2. shelf_entries     (db/phase2_schema.sql)
--   3. discussion_posts  (db/discussions.sql)
--
-- Prefer UPDATING a known placeholder row in place (Option A) over deleting it,
-- so existing listings, shelf entries, and discussion posts stay intact.
--
-- Paste into Supabase Dashboard → SQL Editor → Run.

-- 1. Preview all placeholder rows and every table referencing them.
SELECT
  b.id,
  b.isbn,
  b.title,
  b.author,
  b.cover_url,
  b.hc_enriched_at,
  (SELECT count(*) FROM listings l          WHERE l.book_id  = b.id) AS listing_count,
  (SELECT count(*) FROM shelf_entries s     WHERE s.book_id  = b.id) AS shelf_count,
  (SELECT count(*) FROM discussion_posts dp WHERE dp.book_id = b.id) AS discussion_count
FROM books b
WHERE b.title ~* '^ISBN:\s*[\dXx\s-]+$';

-- 2. Option A (PREFERRED): repair a placeholder row in place with verified metadata.
--    Replace the values below and uncomment to run (preserves all FK references).
--
-- UPDATE books
-- SET
--   title          = 'Exact Verified Title',
--   author         = 'Exact Verified Author',
--   cover_url      = NULL, -- or verified cover URL
--   hc_enriched_at = NULL  -- lets book-enrichment retry on next view
-- WHERE isbn = '9780008275990'
--   AND title ~* '^ISBN:\s*[\dXx\s-]+$';

-- 3. Option B: delete ONLY completely unreferenced placeholder rows
--    (zero listings, zero shelf_entries, AND zero discussion_posts).
DELETE FROM books b
WHERE b.title ~* '^ISBN:\s*[\dXx\s-]+$'
  AND NOT EXISTS (SELECT 1 FROM listings l          WHERE l.book_id  = b.id)
  AND NOT EXISTS (SELECT 1 FROM shelf_entries s     WHERE s.book_id  = b.id)
  AND NOT EXISTS (SELECT 1 FROM discussion_posts dp WHERE dp.book_id = b.id);

-- 4. Optional retry trigger: clearing hc_enriched_at on any remaining referenced
--    placeholder rows does NOT repair them on its own — it only allows the next
--    book-enrichment call to retry Hardcover if Hardcover has a match.
--    (For non-Hardcover books, repair via Option A or via the redeployed
--    isbn-lookup Edge Function, which now includes Open Library + manual repair.)
UPDATE books
SET hc_enriched_at = NULL
WHERE title ~* '^ISBN:\s*[\dXx\s-]+$'
  AND hc_enriched_at IS NOT NULL;
