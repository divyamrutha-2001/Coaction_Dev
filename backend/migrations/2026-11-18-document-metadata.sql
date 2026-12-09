-- Smart document upload metadata. Additive and idempotent; existing documents are preserved.
-- Production: run only after approval. Development applies the same statements at server start-up.
BEGIN;

ALTER TABLE api_documents
  ADD COLUMN IF NOT EXISTS title TEXT,
  ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS doc_version TEXT,
  ADD COLUMN IF NOT EXISTS review_date DATE,
  ADD COLUMN IF NOT EXISTS content_hash TEXT,
  ADD COLUMN IF NOT EXISTS previous_id INTEGER,
  ADD COLUMN IF NOT EXISTS comments JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS api_documents_hash_idx ON api_documents (spec_id, content_hash);

UPDATE api_documents SET content_hash = encode(sha256(content), 'hex') WHERE content_hash IS NULL;

COMMIT;
