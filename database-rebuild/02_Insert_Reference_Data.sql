-- =====================================================================================
-- Coaction Developer Workbench — 02_Insert_Reference_Data.sql
-- Run after 01_Create_Tables.sql, as the same role. SAFE TO RE-RUN: every INSERT is
-- "ON CONFLICT DO NOTHING", so rows that already exist (including any edited by users)
-- are never overwritten. No passwords or secrets: the app stores none in these tables
-- (sign-in is Okta SSO / dev personas; JWT secrets and PATs live in the server .env only).
--
-- Sources (nothing invented):
--   [CODE]  backend/authz.js ensureOrganizationSchema, backend/auth.js ensureAuthSchema / dev persona
--   [ENV]   .env SEED_ADMIN_EMAIL (non-secret)
--   [DOC]   IMPLEMENTATION_STATUS.md (organizations: coaction = internal, stratosure = external)
--   [SESSION] values shown in the Configuration UI on 2026-11-19 (flagged VERIFY)
-- =====================================================================================

BEGIN;

SET LOCAL search_path TO public;

-- -------------------------------------------------------------------------------------
-- 1. Organizations (parent of users, grants, discoverability, access requests)
-- -------------------------------------------------------------------------------------
-- [CODE] Always created by the backend at start-up.
INSERT INTO public.organizations (id, name, type, is_active)
VALUES ('coaction', 'Coaction', 'internal', true)
ON CONFLICT (id) DO NOTHING;

-- [DOC] External partner organization (created through the Organizations admin API on 2026-11-17).
--       Original created_at is not recoverable; the default (now) is used.
INSERT INTO public.organizations (id, name, type, is_active)
VALUES ('stratosure', 'Stratosure', 'external', true)
ON CONFLICT (id) DO NOTHING;

-- -------------------------------------------------------------------------------------
-- 2. Users
--    Original serial ids are not recoverable without a data export; ids are assigned by the
--    sequence. Matching is by email (unique), which is how the app identifies users.
-- -------------------------------------------------------------------------------------
-- [CODE + ENV] Seed administrator (backend/auth.js: display_name = part before '@', sso_provider 'seed').
INSERT INTO public.workbench_users (email, display_name, role, is_active, sso_provider, organization_id)
VALUES ('dvudattu@coactionspecialty.com', 'dvudattu', 'ADMIN', true, 'seed', 'coaction')
ON CONFLICT (email) DO NOTHING;
-- Ensure the seed admin belongs to the internal organization (mirrors the start-up fix in authz.js).
UPDATE public.workbench_users SET organization_id = 'coaction'
 WHERE lower(email) = 'dvudattu@coactionspecialty.com' AND organization_id IS NULL;

-- [CODE] Development-only personas (created automatically when DISABLE_OKTA=true and NODE_ENV=development).
--        Skip this block for any non-development environment.
INSERT INTO public.workbench_users (email, display_name, role, is_active, sso_provider, organization_id)
VALUES ('dev.employee@coactionspecialty.com', 'Dev Coaction Employee', 'VIEWER',             true, 'dev', 'coaction'),
       ('dev.unassigned@unassigned.invalid',  'Dev Unassigned User',   'UNASSIGNED',         true, 'dev', NULL),
       ('dev.external+stratosure@external.invalid', 'Dev External Developer (Stratosure)', 'EXTERNAL_DEVELOPER', true, 'dev', 'stratosure')
ON CONFLICT (email) DO NOTHING;

-- NOT RESTORED (no verified source): other real users that existed (≈6 user rows in total on
-- 2026-11-23). Okta users are re-created automatically on their next sign-in as UNASSIGNED and
-- must then be placed in an organization/role by an administrator (Configuration → User access).

-- -------------------------------------------------------------------------------------
-- 3. Application settings
-- -------------------------------------------------------------------------------------
-- [SESSION] Network policy for Swagger "Try it out" as shown in Configuration → Network policy on
--           2026-11-19 (VERIFY: allowedPorts may have been changed to [443] before saving).
--           Without this row the app uses its built-in default (no remote hosts allowed).
INSERT INTO public.workbench_settings (key, value, updated_by)
VALUES ('networkPolicy',
        '{"allowedHostSuffixes": [".prosight.net"], "allowLocalhost": true, "allowPrivateNetworks": true, "allowedPorts": [80, 443], "allowProduction": false, "autoValidate": true}'::jsonb,
        'dvudattu@coactionspecialty.com')
ON CONFLICT (key) DO NOTHING;

-- -------------------------------------------------------------------------------------
-- 4. Lookup data for legacy tables
-- -------------------------------------------------------------------------------------
-- workbench_class_codes: NOT RESTORED. The rows were loaded manually on 2026-09-22 and the load
-- script is not in the repository. The table is only used by the retired /api/v1 mock routes.

COMMIT;
