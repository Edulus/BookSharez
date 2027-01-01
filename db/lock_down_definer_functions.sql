-- BookSharez — lock down SECURITY DEFINER trigger functions
-- Applied January 1, 2027 (Supabase Security Advisor: "Function executable by
-- anon/authenticated" and "Function search path mutable").
--
-- All four functions below are trigger functions only. Nothing in the app,
-- the Edge Functions or the keep-alive workflow calls them through
-- /rest/v1/rpc. Postgres checks EXECUTE on a trigger function only when the
-- trigger is created, not when it fires, so the triggers keep working after
-- these REVOKEs:
--   handle_new_user         -> auth.users  on_auth_user_created (profile row on sign-up)
--   notify_listing_interest -> listing_interests on_listing_interest
--   notify_want_match       -> listings on_listing_want_match
--   prune_keepalive_ping    -> keepalive_ping prune_keepalive_ping_after_insert
--
-- service_role and postgres keep EXECUTE. Safe to re-run.

REVOKE EXECUTE ON FUNCTION public.handle_new_user()         FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notify_listing_interest() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.notify_want_match()       FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prune_keepalive_ping()    FROM PUBLIC, anon, authenticated;

-- handle_new_user had no fixed search_path. Its body already uses the
-- fully qualified public.profiles, so an empty search_path is safe.
ALTER FUNCTION public.handle_new_user() SET search_path = '';

-- Check (expect no anon/authenticated/"=X" entries, and search_path set):
-- SELECT proname, proacl, proconfig FROM pg_proc
--  WHERE pronamespace = 'public'::regnamespace AND prosecdef;
