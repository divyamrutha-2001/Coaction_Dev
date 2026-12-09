-- Multi-organization external developer portal. Additive and idempotent; existing rows are preserved.
-- Production: run only after approval. Development applies the same statements at server start-up.
BEGIN;

ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS api_discoverability (
  organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  spec_id TEXT NOT NULL,
  public_name TEXT NOT NULL,
  public_summary TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ,
  PRIMARY KEY (organization_id, spec_id)
);

ALTER TABLE api_access_requests ADD COLUMN IF NOT EXISTS spec_id TEXT;

COMMIT;
