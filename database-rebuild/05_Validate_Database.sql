-- =====================================================================================
-- Coaction Developer Workbench — 05_Validate_Database.sql
-- READ-ONLY. Runs inside a READ ONLY transaction and ends with ROLLBACK; changes nothing.
-- Run after 01–04 (and again after the first application sync + second run of 03).
-- Each query returns: check_name | expected | actual | result (PASS / FAIL / INFO / AFTER SYNC).
-- Run as the Workbench owner role (or a DBA) so row counts are readable.
-- =====================================================================================

BEGIN;
SET TRANSACTION READ ONLY;
SET LOCAL search_path TO public;

-- 1. Schema objects ---------------------------------------------------------------------
WITH expected_tables(name) AS (VALUES
  ('organizations'), ('workbench_users'), ('workbench_audit_log'), ('api_access_grants'), ('api_discoverability'),
  ('api_access_requests'), ('apis'), ('catalog_sources'), ('discovered_apis'), ('api_environments'),
  ('workbench_settings'), ('api_documents'), ('api_call_logs'), ('downloads'), ('api_tags'), ('uploads'),
  ('usage_stats'), ('api_usage_events'), ('workbench_submissions'), ('workbench_submission_documents'),
  ('workbench_quotes'), ('workbench_policies'), ('workbench_policy_exposures'), ('workbench_claims'),
  ('workbench_claim_reserves'), ('workbench_claim_payments'), ('workbench_class_codes')
), expected_columns(tbl, col) AS (VALUES
  ('apis', 'tags_json'), ('apis', 'sample_request'), ('apis', 'sample_response'),
  ('organizations', 'is_active'), ('organizations', 'updated_at'), ('workbench_users', 'organization_id'),
  ('api_access_requests', 'spec_id'),
  ('catalog_sources', 'last_commit'), ('catalog_sources', 'last_discovery'), ('catalog_sources', 'last_discovery_at'),
  ('catalog_sources', 'sync_interval_minutes'), ('catalog_sources', 'sync_history'),
  ('discovered_apis', 'generated_spec'), ('discovered_apis', 'review'), ('discovered_apis', 'curated'),
  ('api_documents', 'title'), ('api_documents', 'tags'), ('api_documents', 'doc_version'), ('api_documents', 'review_date'),
  ('api_documents', 'content_hash'), ('api_documents', 'previous_id'), ('api_documents', 'comments')
), expected_fks(name) AS (VALUES
  ('workbench_users_organization_id_fkey'), ('api_access_grants_organization_id_fkey'), ('api_discoverability_organization_id_fkey'),
  ('api_access_requests_organization_id_fkey'), ('api_access_requests_requested_by_user_id_fkey'), ('downloads_api_id_fkey'),
  ('api_tags_api_id_fkey'), ('usage_stats_api_id_fkey'), ('api_usage_events_api_id_fkey')
), expected_indexes(name) AS (VALUES
  ('api_access_requests_one_pending'), ('idx_api_id'), ('idx_api_name'), ('discovered_apis_source_idx'),
  ('api_environments_url_idx'), ('api_environments_source_idx'), ('api_documents_spec_idx'), ('api_documents_hash_idx'),
  ('idx_downloads_api_id'), ('idx_api_tags_api_id'), ('idx_uploads_status'), ('idx_usage_stats_api_id'),
  ('idx_api_usage_events_api_id'), ('idx_api_usage_events_called_at'), ('idx_workbench_submissions_broker'),
  ('idx_workbench_submissions_created'), ('idx_wb_docs_submission'), ('idx_wb_quotes_submission'), ('idx_wb_policies_account'),
  ('idx_wb_exposures_policy'), ('idx_wb_claims_policy'), ('idx_wb_reserves_claim'), ('idx_wb_payments_claim'), ('idx_wb_class_codes_lookup')
), expected_sequences(name) AS (VALUES
  ('workbench_submission_seq'), ('workbench_document_seq'), ('workbench_quote_seq'), ('workbench_policy_seq'),
  ('workbench_claim_seq'), ('workbench_reserve_seq'), ('workbench_payment_seq')
)
SELECT 'Workbench tables present' AS check_name, '27' AS expected,
       (SELECT count(*) FROM expected_tables e WHERE to_regclass('public.' || e.name) IS NOT NULL)::text AS actual,
       CASE WHEN (SELECT count(*) FROM expected_tables e WHERE to_regclass('public.' || e.name) IS NULL) = 0 THEN 'PASS' ELSE 'FAIL: missing ' ||
         (SELECT string_agg(e.name, ', ') FROM expected_tables e WHERE to_regclass('public.' || e.name) IS NULL) END AS result
UNION ALL
SELECT 'Upgraded columns present', (SELECT count(*) FROM expected_columns)::text,
       (SELECT count(*) FROM expected_columns e JOIN information_schema.columns c ON c.table_schema = 'public' AND c.table_name = e.tbl AND c.column_name = e.col)::text,
       CASE WHEN (SELECT count(*) FROM expected_columns e WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = e.tbl AND c.column_name = e.col)) = 0
            THEN 'PASS' ELSE 'FAIL: missing ' || (SELECT string_agg(e.tbl || '.' || e.col, ', ') FROM expected_columns e WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema = 'public' AND c.table_name = e.tbl AND c.column_name = e.col)) END
UNION ALL
SELECT 'Foreign keys present', '9',
       (SELECT count(*) FROM expected_fks e JOIN pg_constraint k ON k.conname = e.name AND k.contype = 'f')::text,
       CASE WHEN (SELECT count(*) FROM expected_fks e WHERE NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conname = e.name AND k.contype = 'f')) = 0 THEN 'PASS'
            ELSE 'FAIL: missing ' || (SELECT string_agg(e.name, ', ') FROM expected_fks e WHERE NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conname = e.name AND k.contype = 'f')) END
UNION ALL
SELECT 'Indexes present', (SELECT count(*) FROM expected_indexes)::text,
       (SELECT count(*) FROM expected_indexes e JOIN pg_indexes i ON i.schemaname = 'public' AND i.indexname = e.name)::text,
       CASE WHEN (SELECT count(*) FROM expected_indexes e WHERE NOT EXISTS (SELECT 1 FROM pg_indexes i WHERE i.schemaname = 'public' AND i.indexname = e.name)) = 0 THEN 'PASS'
            ELSE 'FAIL: missing ' || (SELECT string_agg(e.name, ', ') FROM expected_indexes e WHERE NOT EXISTS (SELECT 1 FROM pg_indexes i WHERE i.schemaname = 'public' AND i.indexname = e.name)) END
UNION ALL
SELECT 'Standalone sequences present', '7',
       (SELECT count(*) FROM expected_sequences e WHERE to_regclass('public.' || e.name) IS NOT NULL)::text,
       CASE WHEN (SELECT count(*) FROM expected_sequences e WHERE to_regclass('public.' || e.name) IS NULL) = 0 THEN 'PASS' ELSE 'FAIL' END;

-- 2. Reference and restored data ------------------------------------------------------------
SELECT 'Organization coaction (internal, active)' AS check_name, '1' AS expected,
       (SELECT count(*) FROM organizations WHERE id = 'coaction' AND type = 'internal' AND is_active)::text AS actual,
       CASE WHEN EXISTS (SELECT 1 FROM organizations WHERE id = 'coaction' AND type = 'internal' AND is_active) THEN 'PASS' ELSE 'FAIL' END AS result
UNION ALL
SELECT 'Organization stratosure (external)', '1',
       (SELECT count(*) FROM organizations WHERE id = 'stratosure' AND type = 'external')::text,
       CASE WHEN EXISTS (SELECT 1 FROM organizations WHERE id = 'stratosure' AND type = 'external') THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Seed admin is ADMIN in coaction', '1',
       (SELECT count(*) FROM workbench_users WHERE lower(email) = 'dvudattu@coactionspecialty.com' AND role = 'ADMIN' AND organization_id = 'coaction' AND is_active)::text,
       CASE WHEN EXISTS (SELECT 1 FROM workbench_users WHERE lower(email) = 'dvudattu@coactionspecialty.com' AND role = 'ADMIN' AND organization_id = 'coaction' AND is_active) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Users without an organization (cannot sign in until assigned)', 'info',
       (SELECT count(*) FROM workbench_users WHERE organization_id IS NULL)::text, 'INFO'
UNION ALL
SELECT 'Network policy setting', '1',
       (SELECT count(*) FROM workbench_settings WHERE key = 'networkPolicy')::text,
       CASE WHEN EXISTS (SELECT 1 FROM workbench_settings WHERE key = 'networkPolicy') THEN 'PASS' ELSE 'FAIL (app falls back to "no remote hosts")' END
UNION ALL
SELECT 'Seeded catalog APIs (must be exactly 15, else the app re-seeds)', '15',
       (SELECT count(*) FROM apis)::text,
       CASE WHEN (SELECT count(*) FROM apis) = 15 THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Repository catalog sources', '>= 40',
       (SELECT count(*) FROM catalog_sources)::text,
       CASE WHEN (SELECT count(*) FROM catalog_sources) >= 40 THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Duplicate sources for the same repository', '0',
       (SELECT count(*) FROM (SELECT lower(organization_url), lower(project), lower(repository) FROM catalog_sources GROUP BY 1, 2, 3 HAVING count(*) > 1) d)::text,
       CASE WHEN (SELECT count(*) FROM (SELECT 1 FROM catalog_sources GROUP BY lower(organization_url), lower(project), lower(repository) HAVING count(*) > 1) d) = 0 THEN 'PASS' ELSE 'INFO (review duplicates)' END
UNION ALL
SELECT 'BookingAPI Development environment', '1',
       (SELECT count(*) FROM api_environments WHERE spec_id = 'coaction-booking-api' AND lower(base_url) = 'https://api-dev.prosight.net' AND approved AND enabled)::text,
       CASE WHEN EXISTS (SELECT 1 FROM api_environments WHERE spec_id = 'coaction-booking-api' AND lower(base_url) = 'https://api-dev.prosight.net' AND approved AND enabled) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Stratosure grant for BookingAPI', '1',
       (SELECT count(*) FROM api_access_grants WHERE organization_id = 'stratosure' AND spec_id = 'coaction-booking-api')::text,
       CASE WHEN EXISTS (SELECT 1 FROM api_access_grants WHERE organization_id = 'stratosure' AND spec_id = 'coaction-booking-api') THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Grants pointing to unknown organizations', '0',
       (SELECT count(*) FROM api_access_grants g WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = g.organization_id))::text,
       CASE WHEN NOT EXISTS (SELECT 1 FROM api_access_grants g WHERE NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = g.organization_id)) THEN 'PASS' ELSE 'FAIL' END
UNION ALL
SELECT 'Users pointing to unknown organizations', '0',
       (SELECT count(*) FROM workbench_users u WHERE u.organization_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = u.organization_id))::text,
       CASE WHEN NOT EXISTS (SELECT 1 FROM workbench_users u WHERE u.organization_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM organizations o WHERE o.id = u.organization_id)) THEN 'PASS' ELSE 'FAIL' END;

-- 3. After the first application sync (expected FAIL/AFTER SYNC before the app has synced) ---------
SELECT 'Discovered APIs (active)' AS check_name, '43' AS expected,
       (SELECT count(*) FROM discovered_apis WHERE status = 'active')::text AS actual,
       CASE WHEN (SELECT count(*) FROM discovered_apis WHERE status = 'active') >= 43 THEN 'PASS' ELSE 'AFTER SYNC' END AS result
UNION ALL
SELECT 'Discovered APIs with a domain (03 Part B1)', '43',
       (SELECT count(*) FROM discovered_apis WHERE (curated -> 'domain') IS NOT NULL)::text,
       CASE WHEN (SELECT count(*) FROM discovered_apis WHERE (curated -> 'domain') IS NOT NULL) >= 43 THEN 'PASS' ELSE 'AFTER SYNC (rerun 03)' END
UNION ALL
SELECT 'BookingAPI contract review (03 Part B2 or UI)', '1',
       (SELECT count(*) FROM discovered_apis WHERE id = 'coaction-booking-api' AND (curated -> 'externalApproval') IS NOT NULL)::text,
       CASE WHEN EXISTS (SELECT 1 FROM discovered_apis WHERE id = 'coaction-booking-api' AND (curated -> 'externalApproval') IS NOT NULL) THEN 'PASS' ELSE 'AFTER SYNC (rerun 03 or approve in UI)' END
UNION ALL
SELECT 'Catalog sources that synced successfully', '>= 40',
       (SELECT count(*) FROM catalog_sources WHERE last_sync IS NOT NULL AND last_error IS NULL)::text,
       CASE WHEN (SELECT count(*) FROM catalog_sources WHERE last_sync IS NOT NULL AND last_error IS NULL) >= 40 THEN 'PASS' ELSE 'AFTER SYNC' END;

-- 4. Access for the application (see 01 section J) ------------------------------------------
SELECT 'This session' AS check_name, '' AS expected,
       'login=' || session_user || ', effective=' || current_user AS actual, 'INFO' AS result
UNION ALL
SELECT 'Role switch on Workbench login in PolicyODS', 'none (Option 1) or owner = cs_esi_service (Option 2)',
       coalesce((SELECT array_to_string(s.setconfig, ',') FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole JOIN pg_database d ON d.oid = s.setdatabase
                  WHERE r.rolname = 'cs_esi_shrd_nonprod' AND d.datname = current_database()), 'none'),
       CASE
         WHEN NOT EXISTS (SELECT 1 FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole JOIN pg_database d ON d.oid = s.setdatabase
                           WHERE r.rolname = 'cs_esi_shrd_nonprod' AND d.datname = current_database() AND 'role=cs_esi_service' = ANY (s.setconfig)) THEN 'PASS'
         WHEN (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'apis') = 'cs_esi_service' THEN 'PASS'
         ELSE 'FAIL: app session runs as cs_esi_service but tables are owned by ' || (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'apis')
       END
UNION ALL
SELECT 'Workbench table owners', 'one owner',
       (SELECT string_agg(DISTINCT tableowner, ', ') FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
         'organizations','workbench_users','workbench_audit_log','api_access_grants','api_discoverability','api_access_requests','apis',
         'catalog_sources','discovered_apis','api_environments','workbench_settings','api_documents','api_call_logs','downloads')),
       CASE WHEN (SELECT count(DISTINCT tableowner) FROM pg_tables WHERE schemaname = 'public' AND tablename IN (
         'organizations','workbench_users','workbench_audit_log','api_access_grants','api_discoverability','api_access_requests','apis',
         'catalog_sources','discovered_apis','api_environments','workbench_settings','api_documents','api_call_logs','downloads')) = 1 THEN 'PASS' ELSE 'FAIL' END;

-- 5. Row counts (informational) --------------------------------------------------------------
SELECT 'organizations' AS table_name, count(*) AS row_count FROM organizations
UNION ALL SELECT 'workbench_users', count(*) FROM workbench_users
UNION ALL SELECT 'workbench_audit_log', count(*) FROM workbench_audit_log
UNION ALL SELECT 'api_access_grants', count(*) FROM api_access_grants
UNION ALL SELECT 'api_discoverability', count(*) FROM api_discoverability
UNION ALL SELECT 'api_access_requests', count(*) FROM api_access_requests
UNION ALL SELECT 'apis', count(*) FROM apis
UNION ALL SELECT 'catalog_sources', count(*) FROM catalog_sources
UNION ALL SELECT 'discovered_apis', count(*) FROM discovered_apis
UNION ALL SELECT 'api_environments', count(*) FROM api_environments
UNION ALL SELECT 'workbench_settings', count(*) FROM workbench_settings
UNION ALL SELECT 'api_documents', count(*) FROM api_documents
UNION ALL SELECT 'api_call_logs', count(*) FROM api_call_logs
UNION ALL SELECT 'downloads', count(*) FROM downloads
ORDER BY 1;

ROLLBACK;
