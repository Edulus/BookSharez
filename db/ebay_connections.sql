-- BookSharez: eBay sign-in storage (docs/EBAY_INTEGRATION_PLAN.md, stages 2-3)
-- Apply in Supabase SQL Editor before using ebay-sandbox-test.html.
--
-- One row per eBay environment, because BookSharez uses a single eBay account.
-- Holds the long-lived eBay token, encrypted by the ebay-sandbox Edge Function.
-- RLS is on with NO policies and the browser roles have no grants, so only Edge
-- Functions (service role) can read or write it. Safe to rerun.

CREATE TABLE IF NOT EXISTS ebay_connections (
  environment         TEXT PRIMARY KEY CHECK (environment IN ('sandbox', 'production')),
  refresh_token_enc   TEXT NOT NULL,
  refresh_expires_at  TIMESTAMPTZ,
  connected_by        UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE ebay_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ebay_connections FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ebay_connections TO service_role;
