-- =====================================================================================
-- Coaction Developer Workbench — 03_Restore_API_Data.sql
-- Run after 02. SAFE TO RE-RUN (inserts skip existing rows; updates only fill values that are
-- still missing). Run it TWICE:
--   1st run (before starting the application): Part A — catalog APIs, repository sources,
--            verified API environment.
--   2nd run (after the application's first repository sync has finished — Dashboard →
--            "Repository activity" shows every source as synced):
--            Part B then also applies domain/owner metadata, environment approvals and the
--            BookingAPI contract review to the rows the sync re-created. Part A is skipped
--            automatically on the second run.
--
-- Sources (nothing invented):
--   [SEED]    src/data/apis.js + src/data/samplePayloads.js — the exact rows backend/server.js
--             seedDatabase() writes (same api_id slug rule, status 'Active', environment 'Production').
--   [ADO]     Azure DevOps (read-only, 2026-11-23): project and default branch of every repository
--             that produced a discovered API. Source settings = what the Configuration UI used
--             (repository picker, catalog path '/', PAT auth, "On schedule" every 15 minutes).
--   [DB]      Values read from the live database before access was lost (2026-11-19/20).
--   [SESSION] Values shown in the application UI (flagged).
-- =====================================================================================

BEGIN;

SET LOCAL search_path TO public;

-- -------------------------------------------------------------------------------------
-- PART A1. Seeded catalog APIs (15 rows) — [SEED]
-- IMPORTANT: backend/server.js re-seeds (DELETE + INSERT on apis and downloads) whenever the
-- apis row count differs from 15, so keep exactly these 15 rows.
-- -------------------------------------------------------------------------------------
INSERT INTO public.apis (
  api_id, name, version, lifecycle, type, description,
  owner, consumers, status, published, endpoint,
  environment, restricted, tags_json, sample_request, sample_response,
  created_at, updated_at
) VALUES
  ('create-submission-api-underwriting & submissions', 'Create Submission API', 'v1.0', 'Published', 'REST', 'Creates a new broker or MGA submission and returns the carrier submission identifier.', 'Underwriting & Submissions Team', 4, 'Active', now(), 'POST /api/v1/submissions', 'Production', false, '["Production","REST","ACORD"]'::jsonb, '{"brokerId":"BRK-10021","insuredName":"Acme Manufacturing Inc.","lineOfBusiness":"General Liability","effectiveDate":"2026-10-01","annualRevenue":25000000,"states":["NJ","NY","PA"]}'::jsonb, '{"submissionId":"SUB-2026-10452","status":"RECEIVED","createdDate":"2026-08-17T13:30:00Z"}'::jsonb, now(), now()),
  ('submission-status-api-underwriting & submissions', 'Submission Status API', 'v1.0', 'Published', 'REST', 'Returns current workflow status, underwriting assignment and priority for a submission.', 'Underwriting & Submissions Team', 4, 'Active', now(), 'GET /api/v1/submissions/{id}/status', 'Production', false, '["Production","REST"]'::jsonb, NULL, '{"submissionId":"SUB-2026-10452","status":"UNDER_REVIEW","underwriter":"Jane Smith","priority":"HIGH","lastUpdated":"2026-08-17T15:10:00Z"}'::jsonb, now(), now()),
  ('submission-documents-api-underwriting & submissions', 'Submission Documents API', 'v1.0', 'Published', 'REST', 'Registers submission documents such as applications, SOVs, schedules and loss runs.', 'Underwriting & Submissions Team', 1, 'Active', now(), 'POST /api/v1/submissions/{id}/documents', 'Production', false, '["Production","REST","PII"]'::jsonb, '{"documentType":"LOSS_RUN","fileName":"Acme_Loss_Run_2026.pdf","documentDate":"2026-08-15","source":"BROKER_PORTAL"}'::jsonb, '{"documentId":"DOC-78931","status":"UPLOADED","extractionStatus":"PROCESSING"}'::jsonb, now(), now()),
  ('appetite-check-api-underwriting & submissions', 'Appetite Check API', 'v1.0', 'Published', 'REST', 'Evaluates whether a submission fits underwriting appetite and whether referral is required.', 'Underwriting & Submissions Team', 3, 'Active', now(), 'POST /api/v1/underwriting/appetite', 'Production', false, '["Production","REST","Underwriting & Submissions"]'::jsonb, '{"lineOfBusiness":"General Liability","industry":"Manufacturing","naicsCode":"332710","state":"NJ","annualRevenue":25000000,"priorLossCount":2}'::jsonb, '{"appetite":"ACCEPTABLE","score":84,"referralRequired":false,"reasons":[]}'::jsonb, now(), now()),
  ('risk-score-api-risk & exposure', 'Risk Score API', 'v1.0', 'Published', 'REST', 'Returns a risk score, risk tier, recommendation and explainable risk factors.', 'Risk & Exposure Team', 3, 'Active', now(), 'POST /api/v1/underwriting/risk-score', 'Production', false, '["Production","REST","Risk & Exposure"]'::jsonb, '{"submissionId":"SUB-2026-10452","annualRevenue":25000000,"employeeCount":175,"priorLossCount":3,"priorLossAmount":425000,"yearsInBusiness":12}'::jsonb, '{"riskScore":72,"riskTier":"MODERATE","recommendation":"REFER","factors":["Elevated loss frequency","Loss severity above peer average"]}'::jsonb, now(), now()),
  ('quote-api-underwriting & submissions', 'Quote API', 'v1.0', 'Published', 'REST', 'Creates an underwriting quote for the requested coverage and terms.', 'Underwriting & Submissions Team', 2, 'Active', now(), 'POST /api/v1/quotes', 'Production', false, '["Production","REST","Underwriting & Submissions"]'::jsonb, '{"submissionId":"SUB-2026-10452","coverage":"GENERAL_LIABILITY","limit":2000000,"deductible":25000,"effectiveDate":"2026-10-01"}'::jsonb, '{"quoteId":"QTE-45092","premium":185000,"taxesAndFees":8200,"totalCost":193200,"expirationDate":"2026-09-15"}'::jsonb, now(), now()),
  ('bind-api-policy administration', 'Bind API', 'v1.0', 'Published', 'REST', 'Binds an accepted quote and returns the resulting policy number.', 'Policy Administration Team', 2, 'Active', now(), 'POST /api/v1/quotes/{id}/bind', 'Production', false, '["Production","REST","Policy Administration"]'::jsonb, '{"bindRequestedBy":"broker@abc.com","bindDate":"2026-09-10","paymentPlan":"QUARTERLY"}'::jsonb, '{"policyNumber":"POL-2026-98765","status":"BOUND","effectiveDate":"2026-10-01"}'::jsonb, now(), now()),
  ('policy-lookup-api-policy administration', 'Policy Lookup API', 'v1.0', 'Published', 'REST', 'Retrieves the current policy header, insured, term and premium information.', 'Policy Administration Team', 6, 'Active', now(), 'GET /api/v1/policies/{policyNumber}', 'Production', false, '["Production","REST","Policy Administration"]'::jsonb, NULL, '{"policyNumber":"POL-2026-98765","insuredName":"Acme Manufacturing Inc.","lineOfBusiness":"General Liability","effectiveDate":"2026-10-01","expirationDate":"2027-10-01","status":"ACTIVE","writtenPremium":185000}'::jsonb, now(), now()),
  ('exposure-api-risk & exposure', 'Exposure API', 'v1.0', 'Published', 'REST', 'Retrieves insured exposures such as locations, payroll, vehicles or other LOB-specific exposure units.', 'Risk & Exposure Team', 2, 'Active', now(), 'GET /api/v1/policies/{policyNumber}/exposures', 'Production', false, '["Production","REST","Risk & Exposure"]'::jsonb, NULL, '{"policyNumber":"POL-2026-98765","exposures":[{"locationId":"LOC-001","address":"100 Industrial Way, Newark, NJ","classCode":"91580","payroll":4200000,"employeeCount":85},{"locationId":"LOC-002","address":"25 Commerce Drive, Edison, NJ","classCode":"91580","payroll":3100000,"employeeCount":62}]}'::jsonb, now(), now()),
  ('fnol-api-claims management', 'FNOL API', 'v1.0', 'Published', 'REST', 'Creates a new claim from First Notice of Loss and returns the claim identifier and initial assignment.', 'Claims Management Team', 2, 'Active', now(), 'POST /api/v1/claims/fnol', 'Production', false, '["Production","REST","Claims Management"]'::jsonb, '{"policyNumber":"POL-2026-98765","dateOfLoss":"2026-08-15","reportedDate":"2026-08-17","lossType":"BODILY_INJURY","lossLocation":"Newark, NJ","description":"Visitor slipped and fell at insured premises."}'::jsonb, '{"claimNumber":"CLM-2026-45021","status":"OPEN","adjusterAssigned":"John Carter","severity":"MEDIUM"}'::jsonb, now(), now()),
  ('claim-status-api-claims management', 'Claim Status API', 'v1.0', 'Published', 'REST', 'Returns current claim status, lifecycle stage, assigned adjuster and financial snapshot.', 'Claims Management Team', 3, 'Active', now(), 'GET /api/v1/claims/{claimNumber}/status', 'Production', false, '["Production","REST","Claims Management"]'::jsonb, NULL, '{"claimNumber":"CLM-2026-45021","status":"OPEN","claimStage":"INVESTIGATION","adjuster":"John Carter","totalIncurred":95000,"nextReviewDate":"2026-09-01"}'::jsonb, now(), now()),
  ('claim-reserve-api-claims management', 'Claim Reserve API', 'v1.0', 'Published', 'REST', 'Posts a reserve transaction and returns the updated reserve balance.', 'Claims Management Team', 1, 'Active', now(), 'POST /api/v1/claims/{claimNumber}/reserves', 'Production', false, '["Production","REST","Claims Management"]'::jsonb, '{"reserveType":"INDEMNITY","transactionType":"INCREASE","amount":50000,"reason":"Updated medical evaluation"}'::jsonb, '{"transactionId":"RSV-90021","previousReserve":75000,"newReserve":125000,"status":"POSTED"}'::jsonb, now(), now()),
  ('claim-payment-api-claims management', 'Claim Payment API', 'v1.0', 'Published', 'REST', 'Records or initiates a claim payment and returns the payment transaction status.', 'Claims Management Team', 1, 'Active', now(), 'POST /api/v1/claims/{claimNumber}/payments', 'Production', false, '["Production","REST","Claims Management"]'::jsonb, '{"paymentType":"INDEMNITY","payee":"John Doe","amount":15000,"paymentMethod":"ACH","invoiceNumber":"INV-7821"}'::jsonb, '{"paymentId":"PAY-55231","amount":15000,"status":"APPROVED","paymentDate":"2026-08-18"}'::jsonb, now(), now()),
  ('loss-run-api-risk & exposure', 'Loss Run API', 'v1.0', 'Draft', 'REST', 'Returns historical claims and loss experience as of a specified valuation date.', 'Risk & Exposure Team', 2, 'Active', now(), 'GET /api/v1/accounts/{accountId}/loss-runs', 'Production', false, '["Production","REST","Risk & Exposure"]'::jsonb, NULL, '{"accountId":"ACC-10045","valuationDate":"2026-08-17","claims":[{"claimNumber":"CLM-2025-10014","dateOfLoss":"2025-03-11","status":"CLOSED","paid":85000,"reserve":0,"totalIncurred":85000},{"claimNumber":"CLM-2026-45021","dateOfLoss":"2026-08-15","status":"OPEN","paid":15000,"reserve":125000,"totalIncurred":140000}]}'::jsonb, now(), now()),
  ('reference-data-api-actuarial pricing & modeling', 'Reference Data API', 'v1.0', 'Draft', 'REST', 'Provides governed reference values such as class codes, coverage codes, territories and state-specific values.', 'Actuarial Pricing & Modeling Team', 5, 'Active', now(), 'GET /api/v1/reference/class-codes', 'Production', false, '["Production","REST","Actuarial Pricing & Modeling"]'::jsonb, NULL, '{"lineOfBusiness":"Workers Compensation","state":"NJ","classCodes":[{"code":"8810","description":"Clerical Office Employees","effectiveDate":"2026-01-01"},{"code":"8742","description":"Outside Sales Employees","effectiveDate":"2026-01-01"}]}'::jsonb, now(), now())
ON CONFLICT (api_id) DO NOTHING;

-- -------------------------------------------------------------------------------------
-- PART A2. Repository catalog sources (40 rows) — [ADO]
-- Original source ids were random UUIDs and cannot be recovered without a data export, so new
-- ids are generated. A source is inserted only if no source for the same organization/project/
-- repository exists. Discovery (APIs, endpoints, generated OpenAPI, documents, samples and
-- localhost environment candidates) is rebuilt automatically by the application's first sync.
-- -------------------------------------------------------------------------------------
INSERT INTO public.catalog_sources (id, name, provider, organization_url, project, repository, branch, catalog_path, auth_mode, sync_mode, sync_interval_minutes)
SELECT gen_random_uuid()::text, s.repository, 'Azure Repos', 'https://dev.azure.com/prosightspecialty', 'ProSight IT', s.repository, s.branch, '/', 'Personal access token', 'On schedule', 15
FROM (VALUES
  ('Account Api', 'master'),
  ('Billing Api', 'master'),
  ('Binding Authority Api', 'develop'),
  ('Binding Authority Companion API', 'develop'),
  ('Binding Authority Utils', 'master'),
  ('BizTalk', 'master'),
  ('BookingAPI', 'master'),
  ('Claim Api', 'master'),
  ('Claim Scheduler', 'master'),
  ('DemosAndTraining', 'main'),
  ('Document Api', 'master'),
  ('Document Scheduler', 'master'),
  ('EA_FinancialIntegrations', 'develop'),
  ('Endorsement Api', 'master'),
  ('External Partner Api', 'master'),
  ('LegalReview Api', 'master'),
  ('Location Api', 'develop'),
  ('NewBusiness Process Api', 'master'),
  ('Note Api', 'master'),
  ('Notification Api', 'master'),
  ('Notification Scheduler', 'master'),
  ('NServiceBusDemo', 'main'),
  ('Oden Notice API', 'master'),
  ('Ofac Api', 'master'),
  ('Partner-Orchestration-API', 'main'),
  ('PartnerApi', 'develop'),
  ('PartnerBookingAPI', 'feature/01-partnerbookingapi-initial-extraction'),
  ('Policy Api', 'master'),
  ('Producer Api', 'master'),
  ('Product Api', 'master'),
  ('Quote Process Api', 'master'),
  ('RatingAnalytics', 'develop'),
  ('Renewal Api', 'master'),
  ('Renewal Scheduler', 'master'),
  ('Security Api', 'master'),
  ('SparkSupportAPI', 'master'),
  ('Submission Api', 'master'),
  ('User Management Api', 'master'),
  ('VendorAPI', 'main'),
  ('Workflow Api', 'master')
) AS s(repository, branch)
WHERE NOT EXISTS (
  SELECT 1 FROM public.catalog_sources c
  WHERE lower(c.organization_url) = 'https://dev.azure.com/prosightspecialty'
    AND lower(c.project) = 'prosight it'
    AND lower(c.repository) = lower(s.repository)
);
-- NOT RESTORED: 3 further sources existed (43 connected in total). One was named
-- "Binding Authority API" (a second source on the Binding Authority Api repository that found
-- 0 APIs); the other two cannot be identified without a data export.

-- -------------------------------------------------------------------------------------
-- PART A3. Manually added API environment — [DB] full row read on 2026-11-19 (original id kept)
-- BookingAPI → Development (shared Dev gateway). Base URL comes from PartnerBookingAPI
-- appsettings.Development.json (BookingApi:BaseUrl).
-- -------------------------------------------------------------------------------------
INSERT INTO public.api_environments (
  id, spec_id, name, tier, base_url, source, source_key, source_detail, verification_status,
  approved, approved_by, approved_at, enabled, external_allowed, pending_url,
  last_validated_at, last_validation, created_by, created_at, updated_at
) VALUES (
  '73cdede7-3765-4681-95fe-6cbe7461f4bf', 'coaction-booking-api', 'Development', 'development', 'https://api-dev.prosight.net', 'manual', NULL, '{}'::jsonb, 'reachable',
  true, 'network policy (automatic)', '2026-11-19 20:16:42.064+00', true, false, NULL,
  '2026-11-19 20:16:42.064+00', '{"ms": 82, "ok": true, "httpStatus": 503}'::jsonb, 'dvudattu@coactionspecialty.com', '2026-11-19 20:10:13.254+00', '2026-11-19 20:16:42.064+00'
)
ON CONFLICT DO NOTHING;

-- -------------------------------------------------------------------------------------
-- PART B. Run again AFTER the first repository sync. Each statement only changes rows the sync
-- has re-created and only fills values that are still missing, so it never overwrites later edits.
-- On the first run these statements affect 0 rows.
-- -------------------------------------------------------------------------------------

-- B1. Domain and owner metadata — [DB] applied with approval on 2026-11-20 (curated JSONB,
--     which repository syncs never overwrite). Owners are top repository contributors (Azure DevOps
--     commit history), not formally confirmed owners.
UPDATE public.discovered_apis d
   SET curated = coalesce(d.curated, '{}'::jsonb) || jsonb_build_object('domain', m.domain, 'owner', m.owner)
  FROM (VALUES
    ('Coaction.BookingApi', 'Partner & Distribution', 'Raja Sethuraman, Charlene Fletcher'),
    ('Coaction.PartnerBookingApi', 'Partner & Distribution', 'Raja Sethuraman, Ravi Kumar'),
    ('Coaction.PartnerApi', 'Partner & Distribution', 'Chris Bristol, Tony Steed'),
    ('Coaction.VendorApi', 'Partner & Distribution', 'Tony Steed, Shariq Ali'),
    ('ProSight.CoreAPI.External.Partner', 'Partner & Distribution', 'Charlene Fletcher, Allen Decker'),
    ('Partner.Orchestration.API', 'Partner & Distribution', 'Shariq Ali, Rishi'),
    ('Coaction.BindingAuthority.CompanionApi', 'Underwriting & Submissions', 'Lawrence Savarimuthu, Ethan Eller'),
    ('Coaction.BindingAuthority.WebApi', 'Underwriting & Submissions', 'Lawrence Savarimuthu, Robert Rosen'),
    ('ProSight.CoreAPI.Submission', 'Underwriting & Submissions', 'Rishi, Shariq Ali'),
    ('CoreOrchestrate.NBS', 'Underwriting & Submissions', 'Charlene Fletcher, Robert Rosen'),
    ('CoreOrchestrate.Quote', 'Underwriting & Submissions', 'Shariq Ali, Rishi'),
    ('ProSight.CoreAPI.Producer', 'Underwriting & Submissions', 'Shariq Ali, Charlene Fletcher'),
    ('ProSight.CoreAPI.Ofac', 'Underwriting & Submissions', 'Unnati Thube, Robert Rosen'),
    ('ProSight.CoreAPI.LegalReview', 'Underwriting & Submissions', 'Allen Decker, Rishi'),
    ('ProSight.CoreAPI.Policy', 'Policy Administration', 'Rushikesh Acharya, Charlene Fletcher'),
    ('ProSight.CoreAPI.Endorsement', 'Policy Administration', 'Charlene Fletcher, Allen Decker'),
    ('ProSight.CoreAPI.Renewal', 'Policy Administration', 'Rishi, Rushikesh Acharya'),
    ('Scheduler.Renewal', 'Policy Administration', 'Rishi, Rushikesh Acharya'),
    ('ProSight.CoreAPI.Account', 'Policy Administration', 'Rishi, Rushikesh Acharya'),
    ('ProSight.CoreAPI.Product', 'Policy Administration', 'Charlene Fletcher, Rishi'),
    ('ProSight.CoreAPI.Claim', 'Claims Management', 'Charlene Fletcher, Rishi'),
    ('Scheduler.Claim', 'Claims Management', 'Charlene Fletcher, Allen Decker'),
    ('ProSight.CoreAPI.Billing', 'Finance & Billing', 'Rushikesh Acharya, Rishi'),
    ('Billing', 'Finance & Billing', 'Balinder Singh, Chris Bristol'),
    ('Ledger', 'Finance & Billing', 'Balinder Singh, Chris Bristol'),
    ('Monitor', 'Finance & Billing', 'Balinder Singh, Chris Bristol'),
    ('RatingAnalytics.Listener', 'Actuarial Pricing & Modeling', 'Chris Bristol, Balinder Singh'),
    ('Coaction.CoreAPI.SparkSupport', 'Actuarial Pricing & Modeling', 'Chris Bristol, Charlene Fletcher'),
    ('Coaction.CoreAPI.Location', 'Risk & Exposure', 'Lawrence Savarimuthu, Robert Rosen'),
    ('ProSight.CoreAPI.Security', 'Platform Services', 'Unnati Thube, Chris Bristol'),
    ('ProSight.CoreAPI.UserManagement', 'Platform Services', 'Rushikesh Acharya, Unnati Thube'),
    ('ProSight.CoreAPI.Workflow', 'Platform Services', 'Rishi, Shariq Ali'),
    ('ProSight.CoreAPI.Document', 'Platform Services', 'Charlene Fletcher, Rishi'),
    ('Scheduler.Document', 'Platform Services', 'Charlene Fletcher, Riddhi'),
    ('ProSight.CoreAPI.Note', 'Platform Services', 'Charlene Fletcher, Unnati Thube'),
    ('ProSight.CoreAPI.Notification', 'Platform Services', 'Charlene Fletcher, Unnati Thube'),
    ('Scheduler.Notification', 'Platform Services', 'Riddhi, Charlene Fletcher'),
    ('ProSight.CoreAPI.ODEN', 'Platform Services', 'Robert Rosen'),
    ('ProsEmailWeb', 'Platform Services', 'Steve Lemkau, Joseph Amato'),
    ('ODataPoc', 'Demo / POC', 'Ethan Eller, ridpatel'),
    ('PolicySystem', 'Demo / POC', 'Chris Bristol'),
    ('Portal', 'Demo / POC', 'Chris Bristol'),
    ('SagaPoc.WebApp', 'Demo / POC', 'Chris Bristol')
  ) AS m(name, domain, owner)
 WHERE d.name = m.name
   AND (coalesce(d.curated, '{}'::jsonb) -> 'domain') IS NULL;

-- B2. BookingAPI contract review ("Reviewed contract", needed for Try it out and for the
--     Stratosure grant). The approved snapshot can only be recovered from the backup table
--     discovered_apis_curated_backup_20261120 (created 2026-11-20 in PolicyODS). If that table is
--     gone, an administrator re-approves in the app: API Library → BookingAPI → Access → Contract review
--     → "Mark contract reviewed".
DO $$
BEGIN
  IF to_regclass('public.discovered_apis_curated_backup_20261120') IS NOT NULL THEN
    EXECUTE $sql$
      UPDATE public.discovered_apis d
         SET curated = coalesce(d.curated, '{}'::jsonb) || jsonb_build_object('externalApproval', b.curated -> 'externalApproval')
        FROM public.discovered_apis_curated_backup_20261120 b
       WHERE b.id = d.id
         AND (b.curated -> 'externalApproval') IS NOT NULL
         AND (coalesce(d.curated, '{}'::jsonb) -> 'externalApproval') IS NULL
    $sql$;
  END IF;
END $$;

-- B3. BookingAPI local environment approval — [SESSION] Configuration → API environments on
--     2026-11-19 showed http://localhost:5242 "Approved, Enabled, approved by
--     dvudattu@coactionspecialty.com". The row itself is re-created by discovery (launchSettings.json);
--     the original approval time is not recoverable and is left empty.
UPDATE public.api_environments
   SET approved = true, enabled = true, approved_by = 'dvudattu@coactionspecialty.com', updated_at = now()
 WHERE spec_id = 'coaction-booking-api'
   AND lower(base_url) = 'http://localhost:5242'
   AND approved = false
   AND approved_by IS NULL;

COMMIT;
