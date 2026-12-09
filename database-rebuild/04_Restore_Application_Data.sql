-- =====================================================================================
-- Coaction Developer Workbench — 04_Restore_Application_Data.sql
-- Run after 03 (first run). SAFE TO RE-RUN: inserts use ON CONFLICT DO NOTHING.
-- Restores only application data with a verified source; everything else is listed below as
-- NOT RESTORED so it can be recovered from a database export/snapshot if one exists.
-- =====================================================================================

BEGIN;

SET LOCAL search_path TO public;

-- -------------------------------------------------------------------------------------
-- 1. API access grants
-- -------------------------------------------------------------------------------------
-- [DOC] IMPLEMENTATION_STATUS.md (2026-11-17/18): the real Stratosure → BookingAPI grant
-- ("left in place"; the only grant row, 1 row on 2026-11-23). Who granted it and when is not
-- recorded outside the database, so granted_by is left empty and granted_at uses now().
-- Stratosure only sees BookingAPI once its contract review is restored (03 Part B2 or the UI).
INSERT INTO public.api_access_grants (organization_id, spec_id, granted_by)
VALUES ('stratosure', 'coaction-booking-api', NULL)
ON CONFLICT (organization_id, spec_id) DO NOTHING;

-- -------------------------------------------------------------------------------------
-- 2. NOT RESTORED — no verified source outside the database (row counts are the PostgreSQL
--    estimates for PolicyODS on 2026-11-23; the rows still existed then, see README):
--
--   api_discoverability      ~0   nothing to restore.
--   api_documents            ~0   no supporting documents were stored (test uploads were deleted).
--   api_access_requests      ~46  mostly automated-test rows ([TEST …] / [E2E] prefixes) plus any
--                                 real Stratosure requests; history only.
--   api_call_logs            ~36  Try it out / usage history (Usage & KPIs and Dashboard charts).
--   workbench_audit_log      ~492 audit history (grants, approvals, environment and policy changes).
--   downloads                ~0   nothing to restore.
--   workbench_users          ~6   only the seed admin and dev personas are restored by 02; real
--                                 users re-appear on next Okta sign-in as UNASSIGNED.
--   catalog_sources          ~43  40 restored by 03 (new ids); sync state/history rebuilds itself.
--   discovered_apis          ~43  rebuilt by the first sync; curated metadata re-applied by 03 Part B.
--   api_environments         ~86  rebuilt by sync (localhost candidates); BookingAPI Development
--                                 restored by 03; any other manually added environments are lost.
--   legacy workbench_* mock tables (submissions, quotes, policies, claims, …, class codes):
--                                 seeded manually on 2026-09-22; script not in the repository and
--                                 the tables are unused by the current application.
-- -------------------------------------------------------------------------------------

COMMIT;
