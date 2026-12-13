-- BookSharez — "I'm interested" pings (improvement plan §3.4)
-- Apply in Supabase SQL Editor AFTER db/notifications.sql is live.
--
-- Replaces the old visual-only "Buy Now" (which faked a purchase). A buyer
-- taps "I'm interested" on someone else's active listing and leaves a short
-- note saying how the seller can reach them. The seller gets an 'interested'
-- notification in the header bell. No payments, no chat: the two people
-- arrange the sale themselves (Phase 1 business model; Stripe is Phase 3).
--
-- Privacy: the note is readable only by the buyer who wrote it and the
-- seller of that listing (RLS below + the seller's own notification row).
-- Safe to rerun.

DO $$
BEGIN
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Apply db/notifications.sql first: listing_interest.sql notifies sellers through it.';
  END IF;
END $$;

-- ── listing_interests ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS listing_interests (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  listing_id  UUID REFERENCES listings(id) ON DELETE CASCADE NOT NULL,
  buyer_id    UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL DEFAULT auth.uid(),
  message     TEXT NOT NULL CHECK (char_length(btrim(message)) BETWEEN 1 AND 500),
  created_at  TIMESTAMP DEFAULT NOW(),
  UNIQUE (listing_id, buyer_id)            -- one ping per buyer per listing
);

CREATE INDEX IF NOT EXISTS idx_listing_interests_listing ON listing_interests(listing_id);
CREATE INDEX IF NOT EXISTS idx_listing_interests_buyer   ON listing_interests(buyer_id);

-- ── RLS ───────────────────────────────────────────────────────────────────────

ALTER TABLE listing_interests ENABLE ROW LEVEL SECURITY;

-- A buyer can ping only as themselves, only on an active listing, and never
-- on their own listing.
DROP POLICY IF EXISTS "Buyers can express interest in active listings" ON listing_interests;
CREATE POLICY "Buyers can express interest in active listings"
  ON listing_interests FOR INSERT
  WITH CHECK (
    auth.uid() = buyer_id
    AND EXISTS (
      SELECT 1 FROM listings l
      WHERE l.id = listing_id
        AND l.status = 'active'
        AND l.user_id <> auth.uid()
    )
  );

-- The buyer sees their own pings (so the app can show "Interest sent").
DROP POLICY IF EXISTS "Buyers can view their own interests" ON listing_interests;
CREATE POLICY "Buyers can view their own interests"
  ON listing_interests FOR SELECT
  USING (auth.uid() = buyer_id);

-- The seller sees pings on their own listings.
DROP POLICY IF EXISTS "Sellers can view interest in their listings" ON listing_interests;
CREATE POLICY "Sellers can view interest in their listings"
  ON listing_interests FOR SELECT
  USING (EXISTS (
    SELECT 1 FROM listings l
    WHERE l.id = listing_id AND l.user_id = auth.uid()
  ));

-- Deliberately no UPDATE/DELETE policies in v1.

-- ── notify the seller ─────────────────────────────────────────────────────────
-- SECURITY DEFINER because clients have no INSERT on notifications. The
-- payload carries what the bell needs to render without extra queries.

CREATE OR REPLACE FUNCTION public.notify_listing_interest()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO notifications (user_id, type, actor_id, subject_type, subject_id, payload)
  SELECT
    l.user_id,
    'interested',
    NEW.buyer_id,
    'profile',
    NEW.buyer_id,
    jsonb_build_object(
      'listing_id',     l.id,
      'book_id',        l.book_id,
      'title',          b.title,
      'price',          l.price,
      'buyer_username', p.username,
      'message',        NEW.message
    )
  FROM listings l
  JOIN books b ON b.id = l.book_id
  LEFT JOIN profiles p ON p.id = NEW.buyer_id
  WHERE l.id = NEW.listing_id;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_listing_interest ON listing_interests;
CREATE TRIGGER on_listing_interest
  AFTER INSERT ON listing_interests
  FOR EACH ROW
  EXECUTE PROCEDURE public.notify_listing_interest();

-- ── Manual test (after applying) ─────────────────────────────────────────────
-- 1. As user B, open user A's active listing → tap "I'm interested" → write a
--    note → Send. The button changes to "Interest sent".
-- 2. SELECT * FROM listing_interests;  → one row for B on that listing.
-- 3. SELECT * FROM notifications WHERE type = 'interested';  → one row for A.
-- 4. Log in as user A → the bell shows a badge; the entry shows B's note and
--    opens B's profile.
-- 5. Tapping "I'm interested" again as B says the seller already has the note.
