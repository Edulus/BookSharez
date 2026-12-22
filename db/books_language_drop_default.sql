-- Drop the misleading DEFAULT 'en' on books.language so books with an unknown
-- language store NULL instead of being mislabeled as English.
--
-- Does NOT modify existing rows: previously defaulted 'en' cannot be told
-- apart from verified English rows without checking external sources.
-- Safe to run more than once (DROP DEFAULT is idempotent in PostgreSQL).
--
-- Paste into Supabase Dashboard → SQL Editor → Run.

ALTER TABLE books ALTER COLUMN language DROP DEFAULT;
