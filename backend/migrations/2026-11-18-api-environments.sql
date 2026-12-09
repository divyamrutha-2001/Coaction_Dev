-- API execution environments and central Workbench settings. Additive and idempotent.
-- Production: run only after approval. Development applies the same statements at server start-up.
BEGIN;

CREATE TABLE IF NOT EXISTS api_environments (
  id TEXT PRIMARY KEY,
  spec_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('development', 'qa', 'uat', 'production', 'custom')),
  base_url TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('discovered', 'manual', 'migrated')),
  source_key TEXT,
  source_detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'reachable', 'unreachable', 'blocked')),
  approved BOOLEAN NOT NULL DEFAULT false,
  approved_by TEXT,
  approved_at TIMESTAMPTZ,
  enabled BOOLEAN NOT NULL DEFAULT false,
  external_allowed BOOLEAN NOT NULL DEFAULT false,
  pending_url TEXT,
  last_validated_at TIMESTAMPTZ,
  last_validation JSONB,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS api_environments_url_idx ON api_environments (spec_id, lower(base_url));
CREATE UNIQUE INDEX IF NOT EXISTS api_environments_source_idx ON api_environments (spec_id, source_key) WHERE source_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS workbench_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
