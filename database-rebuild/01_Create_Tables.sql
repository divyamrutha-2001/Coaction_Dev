-- =====================================================================================
-- Coaction Developer Workbench — 01_Create_Tables.sql
-- Target : Amazon Aurora PostgreSQL 16, database PolicyODS, schema public
-- Source : live system catalog of PolicyODS (read 2026-11-23) + application code
--          (backend/*.js ensure* functions) + backend/migrations/*.sql
--
-- SAFE TO RE-RUN. Additive only:
--   * CREATE ... IF NOT EXISTS for sequences, tables and indexes
--   * ALTER TABLE ... ADD COLUMN IF NOT EXISTS for columns added by later releases
--   * constraints / foreign keys added only when missing
--   * no DROP, TRUNCATE, DELETE, UPDATE, or ownership changes
-- Touches only the 27 Workbench tables listed below. It does NOT touch other objects owned by
-- the same role (dc_defaults_perils, nexus_perils_defaults) or anything outside schema public.
--
-- RUN AS the Workbench owner role cs_esi_shrd_nonprod (or a DBA).
-- Since the 2026 org-wide change, logins as cs_esi_shrd_nonprod are switched to role
-- cs_esi_service in PolicyODS. If you log in as cs_esi_shrd_nonprod, run this first in the
-- same session so objects are created/altered as their owner:
--     RESET ROLE;
-- The guard below stops the script with a clear message if the current role cannot alter
-- the existing Workbench tables.
-- =====================================================================================

BEGIN;

SET LOCAL search_path TO public;

-- Guard: existing Workbench tables can only be altered by their owner (or a member of it).
DO $$
DECLARE owner_role text;
BEGIN
  SELECT tableowner INTO owner_role FROM pg_tables WHERE schemaname = 'public' AND tablename = 'apis';
  IF owner_role IS NOT NULL AND NOT pg_has_role(current_user, owner_role, 'USAGE') THEN
    RAISE EXCEPTION 'Current role "%" cannot alter Workbench tables owned by "%". Log in as % (and run RESET ROLE;) or as a DBA.', current_user, owner_role, owner_role;
  END IF;
END $$;

-- -------------------------------------------------------------------------------------
-- A. Standalone sequences (business-ID generators used by the legacy mock-upstream tables)
--    START values are the live values on 2026-11-23, so re-created sequences continue numbering.
-- -------------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.workbench_submission_seq AS bigint START 10001 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_document_seq   AS bigint START 78931 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_quote_seq      AS bigint START 45092 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_policy_seq     AS bigint START 98766 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_claim_seq      AS bigint START 45022 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_reserve_seq    AS bigint START 90021 INCREMENT 1 MINVALUE 1 CACHE 1;
CREATE SEQUENCE IF NOT EXISTS public.workbench_payment_seq    AS bigint START 55231 INCREMENT 1 MINVALUE 1 CACHE 1;

-- -------------------------------------------------------------------------------------
-- B. Organizations, users, roles, permissions, audit
--    Roles are values of workbench_users.role: ADMIN, CONFIGURATOR, VIEWER (internal org),
--    EXTERNAL_DEVELOPER (external org), UNASSIGNED (no access). Permissions are enforced in
--    backend/authz.js; there is no separate roles/permissions table.
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.organizations (
  id          text                     NOT NULL,
  name        text                     NOT NULL,
  type        text                     NOT NULL,
  created_at  timestamp with time zone NOT NULL DEFAULT now(),
  is_active   boolean                  NOT NULL DEFAULT true,
  updated_at  timestamp with time zone,
  CONSTRAINT organizations_pkey PRIMARY KEY (id),
  CONSTRAINT organizations_type_check CHECK (type = ANY (ARRAY['internal'::text, 'external'::text]))
);
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.organizations ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone;

CREATE TABLE IF NOT EXISTS public.workbench_users (
  id              serial,
  email           text                     NOT NULL,
  first_name      text,
  last_name       text,
  display_name    text,
  role            text                     NOT NULL DEFAULT 'VIEWER'::text,
  is_active       boolean                  NOT NULL DEFAULT true,
  sso_provider    text,
  sso_id          text,
  last_sso_login  timestamp with time zone,
  created_at      timestamp with time zone NOT NULL DEFAULT now(),
  organization_id text,
  CONSTRAINT workbench_users_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_users_email_key UNIQUE (email)
);
-- Nullable with no default: new SSO sign-ins start UNASSIGNED with no organization (backend/auth.js).
ALTER TABLE public.workbench_users ADD COLUMN IF NOT EXISTS organization_id text;

CREATE TABLE IF NOT EXISTS public.workbench_audit_log (
  id              serial,
  occurred_at     timestamp with time zone NOT NULL DEFAULT now(),
  actor_email     text,
  action          text                     NOT NULL,
  organization_id text,
  target_type     text,
  target_id       text,
  details         jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT workbench_audit_log_pkey PRIMARY KEY (id)
);

-- -------------------------------------------------------------------------------------
-- C. API access: grants, discoverability, access requests
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_access_grants (
  organization_id text                     NOT NULL,
  spec_id         text                     NOT NULL,
  granted_by      text,
  granted_at      timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT api_access_grants_pkey PRIMARY KEY (organization_id, spec_id)
);

CREATE TABLE IF NOT EXISTS public.api_discoverability (
  organization_id text                     NOT NULL,
  spec_id         text                     NOT NULL,
  public_name     text                     NOT NULL,
  public_summary  text,
  created_by      text,
  created_at      timestamp with time zone NOT NULL DEFAULT now(),
  updated_at      timestamp with time zone,
  CONSTRAINT api_discoverability_pkey PRIMARY KEY (organization_id, spec_id)
);

CREATE TABLE IF NOT EXISTS public.api_access_requests (
  id                   serial,
  organization_id      text                     NOT NULL,
  requested_by_user_id integer                  NOT NULL,
  requested_by_email   text                     NOT NULL,
  integration_name     text                     NOT NULL,
  justification        text                     NOT NULL,
  status               text                     NOT NULL DEFAULT 'PENDING'::text,
  requested_at         timestamp with time zone NOT NULL DEFAULT now(),
  reviewed_by          text,
  reviewed_at          timestamp with time zone,
  decision_comment     text,
  granted_spec_id      text,
  spec_id              text,
  CONSTRAINT api_access_requests_pkey PRIMARY KEY (id),
  CONSTRAINT api_access_requests_status_check CHECK (status = ANY (ARRAY['PENDING'::text, 'APPROVED'::text, 'REJECTED'::text, 'CANCELLED'::text]))
);
ALTER TABLE public.api_access_requests ADD COLUMN IF NOT EXISTS spec_id text;
-- One PENDING request per organization + integration name (case-insensitive).
CREATE UNIQUE INDEX IF NOT EXISTS api_access_requests_one_pending
  ON public.api_access_requests USING btree (organization_id, lower(integration_name)) WHERE (status = 'PENDING'::text);

-- -------------------------------------------------------------------------------------
-- D. API catalog (seeded catalog APIs) and repository discovery
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.apis (
  id              serial,
  api_id          character varying(100) NOT NULL,
  name            character varying(255) NOT NULL,
  version         character varying(50)  NOT NULL,
  lifecycle       character varying(50)  NOT NULL,
  type            character varying(50)  NOT NULL,
  description     text,
  owner           character varying(255),
  consumers       integer                DEFAULT 0,
  status          character varying(50)  DEFAULT 'Healthy'::character varying,
  published       timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  endpoint        text,
  environment     character varying(50),
  restricted      boolean                DEFAULT false,
  created_at      timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  updated_at      timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  tags_json       jsonb                  DEFAULT '[]'::jsonb,
  sample_request  jsonb,
  sample_response jsonb,
  CONSTRAINT apis_pkey PRIMARY KEY (id),
  CONSTRAINT apis_api_id_key UNIQUE (api_id)
);
ALTER TABLE public.apis ADD COLUMN IF NOT EXISTS tags_json jsonb DEFAULT '[]'::jsonb;
ALTER TABLE public.apis ADD COLUMN IF NOT EXISTS sample_request jsonb;
ALTER TABLE public.apis ADD COLUMN IF NOT EXISTS sample_response jsonb;
CREATE INDEX IF NOT EXISTS idx_api_id   ON public.apis USING btree (api_id);
CREATE INDEX IF NOT EXISTS idx_api_name ON public.apis USING btree (name);

CREATE TABLE IF NOT EXISTS public.catalog_sources (
  id                    text                     NOT NULL,
  name                  text                     NOT NULL,
  provider              text                     NOT NULL DEFAULT 'Azure Repos'::text,
  organization_url      text                     NOT NULL,
  project               text                     NOT NULL,
  repository            text                     NOT NULL,
  branch                text                     NOT NULL,
  catalog_path          text                     NOT NULL,
  auth_mode             text                     NOT NULL,
  sync_mode             text                     NOT NULL,
  status                text                     NOT NULL DEFAULT 'Needs setup'::text,
  last_sync             timestamp with time zone,
  last_error            text,
  spec_count            integer                  NOT NULL DEFAULT 0,
  discovered_files      jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  created_at            timestamp with time zone NOT NULL DEFAULT now(),
  updated_at            timestamp with time zone NOT NULL DEFAULT now(),
  last_commit           text,
  last_discovery        jsonb,
  last_discovery_at     timestamp with time zone,
  sync_interval_minutes integer                  DEFAULT 15,
  sync_history          jsonb                    DEFAULT '[]'::jsonb,
  CONSTRAINT catalog_sources_pkey PRIMARY KEY (id)
);
ALTER TABLE public.catalog_sources ADD COLUMN IF NOT EXISTS last_commit text;
ALTER TABLE public.catalog_sources ADD COLUMN IF NOT EXISTS last_discovery jsonb;
ALTER TABLE public.catalog_sources ADD COLUMN IF NOT EXISTS last_discovery_at timestamp with time zone;
ALTER TABLE public.catalog_sources ADD COLUMN IF NOT EXISTS sync_interval_minutes integer DEFAULT 15;
ALTER TABLE public.catalog_sources ADD COLUMN IF NOT EXISTS sync_history jsonb DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS public.discovered_apis (
  id                  text                     NOT NULL,
  source_key          text                     NOT NULL,
  source_id           text,
  kind                text                     NOT NULL,
  name                text                     NOT NULL,
  project_path        text,
  spec_path           text,
  spec                jsonb,
  evidence            jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  content_hash        text                     NOT NULL,
  repository          text                     NOT NULL,
  branch              text                     NOT NULL,
  commit_id           text                     NOT NULL,
  last_seen_commit    text,
  status              text                     NOT NULL DEFAULT 'active'::text,
  curated             jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  history             jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  first_discovered_at timestamp with time zone NOT NULL DEFAULT now(),
  discovered_at       timestamp with time zone NOT NULL DEFAULT now(),
  generated_spec      jsonb,
  review              jsonb,
  CONSTRAINT discovered_apis_pkey PRIMARY KEY (id),
  CONSTRAINT discovered_apis_source_key_key UNIQUE (source_key),
  CONSTRAINT discovered_apis_kind_check CHECK (kind = ANY (ARRAY['spec'::text, 'draft'::text]))
);
ALTER TABLE public.discovered_apis ADD COLUMN IF NOT EXISTS generated_spec jsonb;
ALTER TABLE public.discovered_apis ADD COLUMN IF NOT EXISTS review jsonb;
CREATE INDEX IF NOT EXISTS discovered_apis_source_idx ON public.discovered_apis USING btree (source_id);

-- -------------------------------------------------------------------------------------
-- E. API environments (Swagger "Try it out" targets) and application settings
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_environments (
  id                  text                     NOT NULL,
  spec_id             text                     NOT NULL,
  name                text                     NOT NULL,
  tier                text                     NOT NULL,
  base_url            text                     NOT NULL,
  source              text                     NOT NULL,
  source_key          text,
  source_detail       jsonb                    NOT NULL DEFAULT '{}'::jsonb,
  verification_status text                     NOT NULL DEFAULT 'unverified'::text,
  approved            boolean                  NOT NULL DEFAULT false,
  approved_by         text,
  approved_at         timestamp with time zone,
  enabled             boolean                  NOT NULL DEFAULT false,
  external_allowed    boolean                  NOT NULL DEFAULT false,
  pending_url         text,
  last_validated_at   timestamp with time zone,
  last_validation     jsonb,
  created_by          text,
  created_at          timestamp with time zone NOT NULL DEFAULT now(),
  updated_at          timestamp with time zone,
  CONSTRAINT api_environments_pkey PRIMARY KEY (id),
  CONSTRAINT api_environments_tier_check CHECK (tier = ANY (ARRAY['development'::text, 'qa'::text, 'uat'::text, 'production'::text, 'custom'::text])),
  CONSTRAINT api_environments_source_check CHECK (source = ANY (ARRAY['discovered'::text, 'manual'::text, 'migrated'::text])),
  CONSTRAINT api_environments_verification_status_check CHECK (verification_status = ANY (ARRAY['unverified'::text, 'reachable'::text, 'unreachable'::text, 'blocked'::text]))
);
CREATE UNIQUE INDEX IF NOT EXISTS api_environments_url_idx    ON public.api_environments USING btree (spec_id, lower(base_url));
CREATE UNIQUE INDEX IF NOT EXISTS api_environments_source_idx ON public.api_environments USING btree (spec_id, source_key) WHERE (source_key IS NOT NULL);

CREATE TABLE IF NOT EXISTS public.workbench_settings (
  key        text                     NOT NULL,
  value      jsonb                    NOT NULL,
  updated_by text,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_settings_pkey PRIMARY KEY (key)
);

-- -------------------------------------------------------------------------------------
-- F. Supporting documents (metadata, comments JSONB, version history via previous_id)
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_documents (
  id           serial,
  spec_id      text                     NOT NULL,
  file_name    text                     NOT NULL,
  file_type    text                     NOT NULL,
  size_bytes   integer                  NOT NULL,
  category     text                     NOT NULL DEFAULT 'Other'::text,
  description  text,
  content      bytea                    NOT NULL,
  uploaded_by  text                     NOT NULL,
  uploaded_at  timestamp with time zone NOT NULL DEFAULT now(),
  shared_with  text[]                   NOT NULL DEFAULT '{}'::text[],
  scan_status  text                     NOT NULL DEFAULT 'NOT_SCANNED'::text,
  title        text,
  tags         text[]                   NOT NULL DEFAULT '{}'::text[],
  doc_version  text,
  review_date  date,
  content_hash text,
  previous_id  integer,
  comments     jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT api_documents_pkey PRIMARY KEY (id)
);
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS title text;
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS doc_version text;
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS review_date date;
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS content_hash text;
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS previous_id integer;
ALTER TABLE public.api_documents ADD COLUMN IF NOT EXISTS comments jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS api_documents_spec_idx ON public.api_documents USING btree (spec_id);
CREATE INDEX IF NOT EXISTS api_documents_hash_idx ON public.api_documents USING btree (spec_id, content_hash);

-- -------------------------------------------------------------------------------------
-- G. Usage logs and download tracking
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_call_logs (
  id            serial,
  api_id        integer,
  api_name      text,
  method        text,
  path          text,
  environment   text,
  source        text,
  user_email    text,
  status_code   integer,
  duration_ms   integer,
  request_body  jsonb,
  response_body jsonb,
  error_message text,
  called_at     timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT api_call_logs_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.downloads (
  id            serial,
  download_id   character varying(100) NOT NULL,
  api_id        integer                NOT NULL,
  artifact_name character varying(255),
  downloaded_by character varying(255),
  created_at    timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT downloads_pkey PRIMARY KEY (id),
  CONSTRAINT downloads_download_id_key UNIQUE (download_id)
);
CREATE INDEX IF NOT EXISTS idx_downloads_api_id ON public.downloads USING btree (api_id);

-- -------------------------------------------------------------------------------------
-- H. Legacy tables — exist in the live database but are NOT read or written by the current code.
--    Kept so the schema matches production; safe to leave empty.
--    (api_tags, uploads, usage_stats, api_usage_events: from the original schema;
--     workbench_*: mock-upstream data behind /api/v1, which now returns 410 Gone.)
-- -------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.api_tags (
  id         serial,
  api_id     integer NOT NULL,
  label      character varying(100),
  value      character varying(255),
  created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT api_tags_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_api_tags_api_id ON public.api_tags USING btree (api_id);

CREATE TABLE IF NOT EXISTS public.uploads (
  id          serial,
  upload_id   character varying(100) NOT NULL,
  api_name    character varying(255) NOT NULL,
  version     character varying(50),
  file_path   text,
  file_type   character varying(50),
  uploaded_by character varying(255),
  status      character varying(50) DEFAULT 'Pending'::character varying,
  created_at  timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uploads_pkey PRIMARY KEY (id),
  CONSTRAINT uploads_upload_id_key UNIQUE (upload_id)
);
CREATE INDEX IF NOT EXISTS idx_uploads_status ON public.uploads USING btree (status);

CREATE TABLE IF NOT EXISTS public.usage_stats (
  id               serial,
  api_id           integer NOT NULL,
  calls_count      integer DEFAULT 0,
  error_rate       numeric(5,2),
  avg_latency      integer,
  active_consumers integer,
  recorded_date    timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT usage_stats_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_usage_stats_api_id ON public.usage_stats USING btree (api_id);

CREATE TABLE IF NOT EXISTS public.api_usage_events (
  id            serial,
  api_id        integer NOT NULL,
  consumer_name character varying(255),
  status_code   integer,
  success       boolean DEFAULT true,
  latency_ms    integer,
  called_at     timestamp without time zone DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT api_usage_events_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_api_usage_events_api_id    ON public.api_usage_events USING btree (api_id);
CREATE INDEX IF NOT EXISTS idx_api_usage_events_called_at ON public.api_usage_events USING btree (called_at);

CREATE TABLE IF NOT EXISTS public.workbench_submissions (
  id               serial,
  submission_id    text                     NOT NULL,
  broker_id        text                     NOT NULL,
  insured_name     text                     NOT NULL,
  line_of_business text                     NOT NULL,
  effective_date   date                     NOT NULL,
  annual_revenue   numeric(18,2),
  states           jsonb                    NOT NULL DEFAULT '[]'::jsonb,
  status           text                     NOT NULL DEFAULT 'RECEIVED'::text,
  created_at       timestamp with time zone NOT NULL DEFAULT now(),
  updated_at       timestamp with time zone NOT NULL DEFAULT now(),
  underwriter      text,
  priority         text,
  CONSTRAINT workbench_submissions_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_submissions_submission_id_key UNIQUE (submission_id),
  CONSTRAINT workbench_submissions_status_check CHECK (status = ANY (ARRAY['RECEIVED'::text, 'UNDER_REVIEW'::text, 'QUOTED'::text, 'DECLINED'::text, 'BOUND'::text]))
);
CREATE INDEX IF NOT EXISTS idx_workbench_submissions_broker  ON public.workbench_submissions USING btree (broker_id);
CREATE INDEX IF NOT EXISTS idx_workbench_submissions_created ON public.workbench_submissions USING btree (created_at DESC);

CREATE TABLE IF NOT EXISTS public.workbench_submission_documents (
  id                serial,
  document_id       text                     NOT NULL,
  submission_id     text                     NOT NULL,
  document_type     text                     NOT NULL,
  file_name         text                     NOT NULL,
  document_date     date,
  source            text,
  status            text                     NOT NULL DEFAULT 'UPLOADED'::text,
  extraction_status text                     NOT NULL DEFAULT 'PROCESSING'::text,
  created_at        timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_submission_documents_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_submission_documents_document_id_key UNIQUE (document_id)
);
CREATE INDEX IF NOT EXISTS idx_wb_docs_submission ON public.workbench_submission_documents USING btree (submission_id);

CREATE TABLE IF NOT EXISTS public.workbench_quotes (
  id              serial,
  quote_id        text                     NOT NULL,
  submission_id   text,
  coverage        text                     NOT NULL,
  coverage_limit  numeric(18,2),
  deductible      numeric(18,2),
  effective_date  date                     NOT NULL,
  premium         numeric(18,2)            NOT NULL,
  taxes_and_fees  numeric(18,2)            NOT NULL,
  total_cost      numeric(18,2)            NOT NULL,
  expiration_date date,
  status          text                     NOT NULL DEFAULT 'QUOTED'::text,
  created_at      timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_quotes_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_quotes_quote_id_key UNIQUE (quote_id)
);
CREATE INDEX IF NOT EXISTS idx_wb_quotes_submission ON public.workbench_quotes USING btree (submission_id);

CREATE TABLE IF NOT EXISTS public.workbench_policies (
  id                serial,
  policy_number     text                     NOT NULL,
  quote_id          text,
  account_id        text,
  insured_name      text                     NOT NULL,
  line_of_business  text                     NOT NULL,
  effective_date    date                     NOT NULL,
  expiration_date   date                     NOT NULL,
  status            text                     NOT NULL DEFAULT 'ACTIVE'::text,
  written_premium   numeric(18,2),
  bind_requested_by text,
  payment_plan      text,
  created_at        timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_policies_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_policies_policy_number_key UNIQUE (policy_number)
);
CREATE INDEX IF NOT EXISTS idx_wb_policies_account ON public.workbench_policies USING btree (account_id);

CREATE TABLE IF NOT EXISTS public.workbench_policy_exposures (
  id             serial,
  policy_number  text                     NOT NULL,
  location_id    text                     NOT NULL,
  address        text,
  class_code     text,
  payroll        numeric(18,2),
  employee_count integer,
  created_at     timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_policy_exposures_pkey PRIMARY KEY (id)
);
CREATE INDEX IF NOT EXISTS idx_wb_exposures_policy ON public.workbench_policy_exposures USING btree (policy_number);

CREATE TABLE IF NOT EXISTS public.workbench_claims (
  id               serial,
  claim_number     text                     NOT NULL,
  policy_number    text                     NOT NULL,
  date_of_loss     date                     NOT NULL,
  reported_date    date,
  loss_type        text,
  loss_location    text,
  description      text,
  status           text                     NOT NULL DEFAULT 'OPEN'::text,
  claim_stage      text                     NOT NULL DEFAULT 'INVESTIGATION'::text,
  adjuster         text,
  severity         text,
  total_paid       numeric(18,2)            NOT NULL DEFAULT 0,
  total_reserve    numeric(18,2)            NOT NULL DEFAULT 0,
  next_review_date date,
  created_at       timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_claims_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_claims_claim_number_key UNIQUE (claim_number)
);
CREATE INDEX IF NOT EXISTS idx_wb_claims_policy ON public.workbench_claims USING btree (policy_number);

CREATE TABLE IF NOT EXISTS public.workbench_claim_reserves (
  id               serial,
  transaction_id   text                     NOT NULL,
  claim_number     text                     NOT NULL,
  reserve_type     text                     NOT NULL,
  transaction_type text                     NOT NULL,
  amount           numeric(18,2)            NOT NULL,
  previous_reserve numeric(18,2)            NOT NULL,
  new_reserve      numeric(18,2)            NOT NULL,
  reason           text,
  status           text                     NOT NULL DEFAULT 'POSTED'::text,
  created_at       timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_claim_reserves_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_claim_reserves_transaction_id_key UNIQUE (transaction_id)
);
CREATE INDEX IF NOT EXISTS idx_wb_reserves_claim ON public.workbench_claim_reserves USING btree (claim_number);

CREATE TABLE IF NOT EXISTS public.workbench_claim_payments (
  id             serial,
  payment_id     text                     NOT NULL,
  claim_number   text                     NOT NULL,
  payment_type   text                     NOT NULL,
  payee          text                     NOT NULL,
  amount         numeric(18,2)            NOT NULL,
  payment_method text,
  invoice_number text,
  status         text                     NOT NULL DEFAULT 'APPROVED'::text,
  payment_date   date                     NOT NULL DEFAULT CURRENT_DATE,
  created_at     timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT workbench_claim_payments_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_claim_payments_payment_id_key UNIQUE (payment_id)
);
CREATE INDEX IF NOT EXISTS idx_wb_payments_claim ON public.workbench_claim_payments USING btree (claim_number);

CREATE TABLE IF NOT EXISTS public.workbench_class_codes (
  id               serial,
  class_code       text NOT NULL,
  description      text NOT NULL,
  line_of_business text NOT NULL,
  state            text NOT NULL,
  effective_date   date NOT NULL,
  CONSTRAINT workbench_class_codes_pkey PRIMARY KEY (id),
  CONSTRAINT workbench_class_codes_class_code_line_of_business_state_key UNIQUE (class_code, line_of_business, state)
);
CREATE INDEX IF NOT EXISTS idx_wb_class_codes_lookup ON public.workbench_class_codes USING btree (line_of_business, state);

-- -------------------------------------------------------------------------------------
-- I. Foreign keys (exactly the 9 present in the live database), added only when missing.
--    Note: the application connection runs with session_replication_role = replica, so these
--    are not enforced for application writes; the backend deletes child rows explicitly.
--    Spec ids (spec_id columns) are text references to catalog/discovered API ids and have no FK.
-- -------------------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workbench_users_organization_id_fkey' AND conrelid = 'public.workbench_users'::regclass) THEN
    ALTER TABLE public.workbench_users ADD CONSTRAINT workbench_users_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_access_grants_organization_id_fkey' AND conrelid = 'public.api_access_grants'::regclass) THEN
    ALTER TABLE public.api_access_grants ADD CONSTRAINT api_access_grants_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_discoverability_organization_id_fkey' AND conrelid = 'public.api_discoverability'::regclass) THEN
    ALTER TABLE public.api_discoverability ADD CONSTRAINT api_discoverability_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_access_requests_organization_id_fkey' AND conrelid = 'public.api_access_requests'::regclass) THEN
    ALTER TABLE public.api_access_requests ADD CONSTRAINT api_access_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES public.organizations(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_access_requests_requested_by_user_id_fkey' AND conrelid = 'public.api_access_requests'::regclass) THEN
    ALTER TABLE public.api_access_requests ADD CONSTRAINT api_access_requests_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES public.workbench_users(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'downloads_api_id_fkey' AND conrelid = 'public.downloads'::regclass) THEN
    ALTER TABLE public.downloads ADD CONSTRAINT downloads_api_id_fkey FOREIGN KEY (api_id) REFERENCES public.apis(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_tags_api_id_fkey' AND conrelid = 'public.api_tags'::regclass) THEN
    ALTER TABLE public.api_tags ADD CONSTRAINT api_tags_api_id_fkey FOREIGN KEY (api_id) REFERENCES public.apis(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'usage_stats_api_id_fkey' AND conrelid = 'public.usage_stats'::regclass) THEN
    ALTER TABLE public.usage_stats ADD CONSTRAINT usage_stats_api_id_fkey FOREIGN KEY (api_id) REFERENCES public.apis(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_usage_events_api_id_fkey' AND conrelid = 'public.api_usage_events'::regclass) THEN
    ALTER TABLE public.api_usage_events ADD CONSTRAINT api_usage_events_api_id_fkey FOREIGN KEY (api_id) REFERENCES public.apis(id) ON DELETE CASCADE;
  END IF;
END $$;

COMMIT;

-- -------------------------------------------------------------------------------------
-- J. Application access (DBA DECISION — intentionally commented out)
--    The application logs in as cs_esi_shrd_nonprod, but PolicyODS currently switches that
--    login to role cs_esi_service (pg_db_role_setting: role=cs_esi_service), which has no
--    rights on these tables. At start-up the backend also runs ALTER TABLE ... ADD COLUMN IF
--    NOT EXISTS, which requires OWNER rights — plain table GRANTs are therefore NOT enough.
--    Choose ONE of the following (run as a DBA):
--
--    Option 1 (recommended) — stop switching the Workbench login to the service role in PolicyODS:
--      ALTER ROLE cs_esi_shrd_nonprod IN DATABASE "PolicyODS" RESET role;
--
--    Option 2 — make the service role the owner of the Workbench objects (the app then runs as owner).
--      Note: "GRANT cs_esi_shrd_nonprod TO cs_esi_service" is NOT possible — cs_esi_shrd_nonprod is
--      already a member of cs_esi_service and PostgreSQL rejects circular role membership.
--      DO $$ DECLARE t text; BEGIN
--        FOREACH t IN ARRAY ARRAY['organizations','workbench_users','workbench_audit_log','api_access_grants',
--          'api_discoverability','api_access_requests','apis','catalog_sources','discovered_apis','api_environments',
--          'workbench_settings','api_documents','api_call_logs','downloads','api_tags','uploads','usage_stats',
--          'api_usage_events','workbench_submissions','workbench_submission_documents','workbench_quotes',
--          'workbench_policies','workbench_policy_exposures','workbench_claims','workbench_claim_reserves',
--          'workbench_claim_payments','workbench_class_codes'] LOOP
--          EXECUTE format('ALTER TABLE public.%I OWNER TO cs_esi_service', t);  -- owned serial sequences follow
--        END LOOP;
--        FOREACH t IN ARRAY ARRAY['workbench_submission_seq','workbench_document_seq','workbench_quote_seq',
--          'workbench_policy_seq','workbench_claim_seq','workbench_reserve_seq','workbench_payment_seq'] LOOP
--          EXECUTE format('ALTER SEQUENCE public.%I OWNER TO cs_esi_service', t);
--        END LOOP;
--      END $$;
-- -------------------------------------------------------------------------------------
