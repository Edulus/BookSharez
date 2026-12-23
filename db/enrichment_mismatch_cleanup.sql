-- BookSharez: clear book details that came from a different book.
-- FIRST redeploy the book-enrichment Edge Function, THEN run this in the
-- Supabase SQL Editor. (The old function would fetch the wrong details again.)
--
-- When an ISBN was unknown, the old function took the most popular result of a
-- title search, so "Lancashire Street Atlas" got the description, rating and
-- page count of "The Lancashire Witches". This clears those details wherever
-- the Hardcover page name doesn't fit the book's title. They are fetched again,
-- correctly, the next time a member opens the book. A few right ones may be
-- cleared too (an edition with a very different title); those come back.
-- Touches no titles, covers, shelves or listings. Safe to rerun.

WITH names AS (
  SELECT id,
    -- 'The Hobbit: There and Back' → 'hobbit'
    trim(BOTH '-' FROM regexp_replace(regexp_replace(
      regexp_replace(lower(regexp_replace(title, '[:(\[].*$', '')), '[''’]', '', 'g'),
      '[^[:alnum:]]+', '-', 'g'), '^-?(the|an|a)-', '')) AS title_name,
    -- 'the-hobbit-2' → 'hobbit'
    regexp_replace(regexp_replace(hc_slug, '-[0-9]+$', ''), '^(the|an|a)-', '') AS slug_name
  FROM books
  WHERE hc_slug IS NOT NULL
)
UPDATE books b
SET description = NULL, page_count = NULL,
    hc_rating = NULL, hc_rating_count = NULL, hc_users_read = NULL,
    hc_genres = NULL, hc_series_name = NULL, hc_series_pos = NULL,
    hc_slug = NULL, hc_book_category = NULL, hc_enriched_at = NULL
FROM names n
WHERE b.id = n.id
  AND n.title_name <> ''
  AND NOT starts_with(n.slug_name, n.title_name)
  AND NOT starts_with(n.title_name, n.slug_name)
RETURNING b.title, b.author, n.slug_name AS had_details_of;
