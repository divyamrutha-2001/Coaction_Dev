-- API Integration Guide & Workflow Assistant: workflow version history and user-confirmed dependencies. Additive and idempotent.
-- Approved 2026-12-03 (option A). Development applies the same statements at server start-up (ensureWorkflowSchema).
-- Production / shared databases: run only after approval. No secrets, tokens or credentials are ever stored in these tables.
BEGIN;

-- One row per distinct workflow definition (internal view). A new version is written only when the definition's hash changes.
CREATE TABLE IF NOT EXISTS api_workflow_versions (
  id BIGSERIAL PRIMARY KEY,
  spec_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  source_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('verified', 'partial', 'incomplete')),
  executable BOOLEAN NOT NULL DEFAULT false,
  breaking BOOLEAN NOT NULL DEFAULT false,
  changes JSONB NOT NULL DEFAULT '[]'::jsonb,
  source_commit TEXT,
  definition JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (spec_id, version)
);
CREATE INDEX IF NOT EXISTS api_workflow_versions_spec_idx ON api_workflow_versions (spec_id, version DESC);

-- Dependencies confirmed or corrected by an administrator or API configurator.
-- kind: token-issuer (token comes from another API operation), token-manual (caller supplies an existing token),
--       upstream (an output of another API operation feeds an input of this API).
CREATE TABLE IF NOT EXISTS api_workflow_confirmations (
  id BIGSERIAL PRIMARY KEY,
  spec_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('token-issuer', 'token-manual', 'upstream')),
  related_spec_id TEXT,
  related_method TEXT,
  related_path TEXT,
  output_path TEXT,
  target_in TEXT CHECK (target_in IS NULL OR target_in IN ('header', 'path', 'query', 'body')),
  target_name TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs-review', 'withdrawn')),
  review_reason TEXT,
  confirmed_by TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT,
  updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS api_workflow_confirmations_spec_idx ON api_workflow_confirmations (spec_id) WHERE status <> 'withdrawn';
CREATE INDEX IF NOT EXISTS api_workflow_confirmations_related_idx ON api_workflow_confirmations (related_spec_id) WHERE status <> 'withdrawn';

COMMIT;
