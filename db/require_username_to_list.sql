-- Every book for sale says whose bookshelf it is on, so a seller needs a name.
-- Run AFTER the site update that asks for a name in the sell form is live.
-- Safe to run again. All or nothing.

BEGIN;

-- 1. Sellers without a name get a temporary one, like Reader_4821. It gives
--    away nothing about them, and the site invites them to choose their own.
DO $$
DECLARE
  seller UUID;
  candidate TEXT;
BEGIN
  FOR seller IN
    SELECT p.id FROM public.profiles p
    WHERE p.username IS NULL
      AND EXISTS (SELECT 1 FROM public.listings l WHERE l.user_id = p.id AND l.status = 'active')
  LOOP
    LOOP
      candidate := 'Reader_' || (1000 + floor(random() * 9000))::int;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.profiles WHERE username = candidate);
    END LOOP;
    UPDATE public.profiles SET username = candidate WHERE id = seller AND username IS NULL;
  END LOOP;
END $$;

-- 2. No name, no new listing, whatever page or program sends it.
ALTER POLICY "Users can insert their own listings" ON public.listings
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.username IS NOT NULL)
  );

COMMIT;

-- Check: this should return no rows.
SELECT DISTINCT l.user_id
FROM public.listings l LEFT JOIN public.profiles p ON p.id = l.user_id
WHERE l.status = 'active' AND p.username IS NULL;

-- To undo part 2:
--   ALTER POLICY "Users can insert their own listings" ON public.listings
--     WITH CHECK (auth.uid() = user_id);
