# Implementation Status

_Last updated: 2026-11-24 (Runtime auth modes; temporary no-sign-in IIS build)_

## Rules
- Preserve existing UI; minimal, targeted changes; reuse existing code.
- No Okta work. One phase at a time; stop and ask when config/credentials are missing.
- Full history lives in `PROJECT_LOG.md`.

## Stack
- Frontend: React + Vite + Tailwind v4 (`src/`), React Query, recharts, lucide-react.
- Backend: Node/Express `backend/server.js` (+ `uiRoutes.js`, `catalog.js`, `auth.js`, `assistant.js`), PostgreSQL (PolicyODS).
- Catalog: git-backed specs in `catalog/`.
- Run: `npm run dev:full` (Vite :5173 + API :8787). Build: `npm run build` → `dist/`.
- Deploy: IIS serves `dist/` + `iis-deploy-bundle/web.config` (proxies `/api` → :8787); PM2 runs `backend/server.js` via `ecosystem.config.cjs`.

## Key files
| Area | Path |
|---|---|
| Routes/shell | `src/App.jsx` |
| API client | `src/api/client.js` |
| Shared UI | `src/components/ui.jsx` (PageHeader, Panel, SegmentedControl, StatusBadge, EmptyState…) |
| Theme tokens | `src/index.css` (light/dark CSS vars, `.kpi-tile`, `.pulse-end-dot`) |
| Pages | `src/pages/` Dashboard, Library, Sandbox, Upload, Tags, Usage, Trace, Access, Settings |
| Backend seed data | `src/data/apis.js`, `src/data/samplePayloads.js` (imported by `backend/server.js`) |

## Phase 1 — Azure DevOps catalog sources (complete, live-tested)
- `backend/azureDevOps.js`: validates org/project/repo/branch/folder via ADO REST 7.1, recursive file listing, OpenAPI/Swagger detection (JSON + YAML), fetches contents; errors: 400 input, 401 auth, 404 not found, 501 auth mode, 502 network/timeout, 503 no PAT. Org URL limited to `dev.azure.com` / `*.visualstudio.com`.
- Table `catalog_sources` (created at startup by `ensureCatalogSourcesSchema`) stores config, status, last_sync, last_error, spec_count, discovered_files (incl. content).
- Routes: `GET/POST /api/catalog-sources`, `PUT/DELETE /api/catalog-sources/:id`, `POST /api/catalog-sources/:id/sync`, `POST /api/catalog-sources/sync`. Save = real connection test.
- `src/pages/Settings.jsx`: same UI; localStorage replaced by the API; badge shows real status (tooltip = last error / last sync).
- Config: `AZURE_DEVOPS_PAT` in backend `.env` (Code Read). Only "Personal access token" auth mode works; others return 501.
- Tests: `node scripts/test-azure-devops.mjs` (offline, 14 checks).
- Live (2026-11-12): table created (approved); PAT valid (67 repos in ProSight IT). Source "BookingAPI" (master, `/`) synced → Connected, 8 JSON/YAML scanned, 0 specs (none committed; ASP.NET generates Swagger at runtime). Only spec file in the project: `Binding Authority Support Tools` `/docs/design-archive/.../swagger.json`.
- Not done: sync-mode scheduling, auth gate on these routes.

## Phase 2 — OpenAPI processing (BLOCKED, no code changes)
- Prerequisite failed: BookingAPI sync (master, `/`) re-run 2026-11-12 22:44 UTC → Connected, 0 OpenAPI/Swagger documents. Content scan of all JSON/YAML confirms no spec is committed; Swagger is generated at runtime (`src/Coaction.BookingApi/Program.cs`).
- Stratosure sample request (`/samples/Stratosure_WC_California_Sample_Request_Draft_V5_Latest.json`) cannot be schema-validated without the spec.
- Unblock options: (a) BookingAPI team commits generated `swagger.json` (e.g. Swashbuckle CLI) to the repo; (b) provide a reachable BookingAPI `/swagger/v1/swagger.json` URL per environment and approve fetching it; (c) supply the exported spec file another approved way.

## Phase 4A — Organization personas & authorization (complete)
- `backend/authz.js`: deny-by-default `POLICY` table for every `/api` route (unlisted → 403), mounted in `server.js` via `app.use('/api', authorize(query))`. Levels: public < external < internal < admin. Principal re-read from DB each request.
- Roles (reuse `workbench_users.role`): `ADMIN`+internal org = Coaction Administrator; `VIEWER`+internal = Coaction Employee; `EXTERNAL_DEVELOPER`+external org = External Client Developer. Any other combo = no access.
- DB (approved): `organizations` (coaction=internal, stratosure=external), `workbench_users.organization_id` (default coaction), `api_access_grants` (org, spec_id) — empty ⇒ every API internal-only. Dev personas seeded only when `DISABLE_OKTA=true` and `NODE_ENV≠production`.
- External-filtered: `/api/apis`, `/api/tags`, assistant (+starters, request-help), `/api/catalog/:id/openapi|postman`, `/api/catalog/try` (404 for ungranted). Denied to external: dashboard, usage*, traces, access, runs, downloads, exports, catalog source/sync, catalog-sources, upload, `/api/v1/*` mock upstream, organizations. Admin-only: catalog-sources writes, catalog sync, access decisions, `/api/organizations` grant API (`PUT/DELETE /api/organizations/:org/grants/:specId`, external orgs only, no UI).
- Sandbox executor calls `/api/v1/*` with a per-process `x-workbench-service` token. Try It logs now use the signed-in email.
- Frontend (no visual changes): `src/main.jsx` dev-only `?persona=admin|employee|stratosure` (default admin when no token); `src/App.jsx` hides internal nav items + Upload button for external users and redirects internal routes to `/api-library`; avatar tooltip shows user · org.
- Tests: `node scripts/test-authz.mjs` → 43/43 pass (run against a test instance with `CATALOG_DIR=./catalog`); Sandbox Try It as employee returns 200 via service token. Temporary grant removed; grants table empty.
- Blockers/notes: `.env` `CATALOG_DIR` points to the project root, so the main dev server's catalog is empty (pre-existing; set it to `.../catalog` or blank). With auth enforced, deployed environments need a login (Okta or local) — dev personas are disabled there. Okta first-login users default to VIEWER + coaction (revisit before enabling external Okta users).

## Phase 4B — External access request & approval backend (complete, backend only)
- `backend/accessRequests.js`: table `api_access_requests` (org, requester id/email, integration_name, justification, status PENDING/APPROVED/REJECTED/CANCELLED, requested_at, reviewed_by, reviewed_at, decision_comment, granted_spec_id) + partial unique index = one PENDING per org + integration name (case-insensitive).
- Requests are "general integration requests": external users describe the integration in their own words; the admin picks the internal API (`specId`) at approval. External responses never include `grantedSpecId` or `reviewedBy`.
- Endpoints:
  - `POST /api/access-requests` (external only) `{ integrationName, justification }` → 201; duplicate pending → 409.
  - `GET /api/access-requests[?status=]` — admin: all orgs; external: own org only; employee: 403.
  - `POST /api/access-requests/:id/cancel` (external, own org, PENDING only).
  - `POST /api/access-requests/:id/approve` (admin) `{ specId, comment? }` — one transaction: lock row → `grantApi` → update request → audit. Bad spec rolls back (request stays PENDING).
  - `POST /api/access-requests/:id/reject` (admin) `{ comment }` (required).
  - `GET /api/audit-log?limit=` (admin).
  - Revocation = existing `DELETE /api/organizations/:org/grants/:specId` (now audited).
- `backend/authz.js`: shared `grantApi` / `revokeApi` / `recordAudit`; table `workbench_audit_log` (REQUEST_SUBMITTED/APPROVED/REJECTED/CANCELLED, GRANT_CREATED/REVOKED); new `authenticated` policy level (used by `/api/auth/me`); principal uses LEFT JOIN so users without an org get level `null` → 403 everywhere except `/me`.
- Security fixes (`backend/auth.js`): first Okta login now creates `role='UNASSIGNED'`, `organization_id=NULL` (no access); `workbench_users.organization_id` default + NOT NULL dropped; seed admin backfilled to `coaction`; Okta login no longer re-activates deactivated users (returns 403).
- `backend/server.js`: `transaction()` helper; wiring for schema + routes.
- Dev persona added: `unassigned` (dev only).
- Tests: `node scripts/test-access-requests.mjs` → 40/40; `node scripts/test-authz.mjs` → 43/43 (one expectation updated: grant to internal org now 400). Stratosure grants after tests: 0. Test request rows remain (prefixed `[TEST <timestamp>]`, status APPROVED/REJECTED/CANCELLED).
- Notes: users created before 4B kept `organization_id='coaction'` from the 4A backfill — review real users before enabling external sign-in. Decision comments are shown to external users; admins should not put internal API names in them.

## Phase 4C — Access request & approval UI (complete)
- Placement approved by user: external form in API Library; admin decisions in existing Access → Requests/Audit tabs; no nav changes.
- `src/pages/Library.jsx`: external users only — empty state "No APIs shared with your organization yet" + "Request API access"; "Request access to another integration" button under the list; `ExternalRequests` panel (form: integration + justification; list with status badge, decision comment, Cancel for pending). `/api/access` no longer queried for external users.
- `src/pages/Access.jsx`: Requests tab uses `/api/access-requests` (demo requests removed); pending cards add API dropdown + comment field next to existing Approve/Deny (Approve needs an API, Deny needs a comment). Audit tab uses `/api/audit-log`. Pending metric is real.
- `backend/uiRoutes.js`: `/api/access` `summary.pendingRequests` = real PENDING count (Configuration card).
- `src/api/client.js`: accessRequests, createAccessRequest, cancelAccessRequest, approveAccessRequest, rejectAccessRequest, auditLog.
- Browser test: Stratosure submitted → admin approved with Appetite Check API → Stratosure saw 1 API → audit showed approval + grant. Grant revoked afterwards. Regression: 4B 40/40, 4A 43/43.
- Not done: revoke button in UI (use `DELETE /api/organizations/:org/grants/:specId`); Users/Roles tabs still demo data; employees see an error on the Requests tab (admin-only API).

## Dev persona switcher on avatar (complete)
- Avatar keeps its look; in Vite dev builds it becomes a Radix `DropdownMenu` trigger (existing `@radix-ui/react-dropdown-menu` dep). Menu: current user name, organization · role; Coaction Administrator / Coaction Employee / Stratosure Developer with checkmark on the active one.
- Switch = existing `POST /api/auth/dev/persona` → clears old tokens → full navigation (drops React Query cache, assistant conversation, page state). Target: external → `/api-library`; non-admin leaving `/access` → `/`; otherwise same page.
- New `GET /api/auth/dev/personas` (public in policy, 404 unless enabled). Gate tightened: `DISABLE_OKTA=true` AND `NODE_ENV=development` (was "not production"). Frontend also requires `import.meta.env.DEV`.
- Verified: NODE_ENV unset → personas 404, switch 403; browser switch Stratosure/Employee/Admin with correct checkmark, nav/Upload visibility, API counts (0/15/15); 4A 43/43, 4B 40/40.
- **Config needed:** add `NODE_ENV=development` to the local `.env` (not on servers). Without it the dev backend refuses personas and the app has no session.
- Files: `src/App.jsx`, `src/api/client.js`, `backend/auth.js`, `backend/authz.js`.

## E2E verification — access request workflow (2026-11-13)
- Browser (persona switcher): Stratosure submitted 3 requests from API Library → cancelled one in UI → admin (Configuration → User access → Requests) approved one with Appetite Check API and denied one (Deny disabled until a comment is entered) → Stratosure saw exactly 1 API; granted spec/Postman 200, other spec 404, Try It on granted spec OK, Try It on other spec 404; `/usage` redirects to API Library; dashboard/usage/traces/access/audit/organizations/approve-own all 403.
- Revocation via existing grant endpoint: spec + Try It 404 immediately; Library shows 0 after reload. (An already-open page keeps its loaded list until refresh; backend denies regardless.)
- Persona switching: full reload; localStorage holds only `nav-collapsed` + `workbench_token`; API counts 0/1/15 correct per persona.
- Unverified/unassigned user: `/me` 200 with level null; `/api/apis` 403; cannot submit requests (API test).
- **Fix:** `src/pages/Sandbox.jsx` — external users were stuck on "Recent runs: Loading history…" (internal-only `/api/runs` → 403 retries). Now the query is skipped for external users, the panel shows "Run history is internal", and the Usage link is hidden for them.
- Gaps (not implemented, by instruction): no Revoke button in UI; only one external org exists, so cross-org isolation is verified by the org-scoped query + tests rather than with a second org's data.
- Tests: 4B 40/40, 4A 43/43. Grants after cleanup: stratosure=0. E2E request rows remain (`[E2E]` prefix).

## API documents, Swagger preview, Sandbox/Upload removal (complete)
- DB (approved, non-destructive): `api_documents` (spec_id, file_name, file_type, size_bytes, category, description, content BYTEA, uploaded_by, uploaded_at, shared_with TEXT[] default '{}', scan_status default 'NOT_SCANNED') + index on spec_id.
- `backend/documents.js`: `GET/POST /api/apis/:specId/documents`, `GET /api/documents/:id/download|preview`, `DELETE /api/documents/:id` (admin), `PUT/DELETE /api/documents/:id/shares/:orgId` (admin; external org with an active grant only → else 409/400). Upload = raw body (`X-File-Name`, optional `X-Category`, `X-Description`), 10 MB, PDF/DOCX/XLSX/MD/TXT with magic-byte checks, name sanitised, category auto-suggested. Upload: admin + employee; external/unassigned 403. External read requires grant + share (else 404). Served with `nosniff`, `CSP: default-src 'none'; sandbox`, `no-store`; download always `application/octet-stream` attachment; preview only PDF/MD/TXT. `NODE_ENV=production` blocks files whose scan_status ≠ CLEAN (423). Audit: DOC_UPLOADED / DOC_DELETED / DOC_SHARED / DOC_UNSHARED.
- Removed: global Upload API (header button, `/upload`, `POST /api/apis`), Sandbox (`/sandbox`, Library "Try it in Sandbox", Try It code, `POST /api/catalog/try`, `/api/runs`, `/api/environments`, `/api/test-run`, `/api/v1/*` mock upstream, `/mock-api/*`) → all return 410 before auth. `src/pages/Sandbox.jsx` + `Upload.jsx` deleted; search intents + assistant links point to the Library. Legacy handler code for `/api/v1/*`, `/mock-api`, `/api/test-run` still sits (unreachable) in `server.js` — safe to delete in a cleanup. `api_call_logs`/audit data untouched.
- Library Document tab (same tab, same styles): quick actions **Preview Swagger** (lazy `swagger-ui-react`, read-only: no submit methods, no validator, non-same-origin fetches redirected to a denied path) and **Download OpenAPI**; **Integration guidance** from the actual spec (security schemes, extra descriptions, 4xx/5xx responses + existing notes; says "not declared" instead of guessing); **Supporting documents** (drag-drop / multi-file, auto category + optional description, preview on demand, download, admin delete/share chips).
- Dependency: `swagger-ui-react@^5.35.0` (npm skipped some install scripts incl. `@scarf/scarf` telemetry; app builds/runs).
- Tests: `node scripts/test-documents.mjs` 42/42; `test-authz.mjs` all pass (updated: removed endpoints → 410, Try It checks dropped); `test-access-requests.mjs` 40/40. Browser: Swagger renders with no "Try it out", no Sandbox/Upload links. Test docs + grants cleaned up.
- Blockers before production: no malware scanner is wired (files stay NOT_SCANNED → blocked in production until a scanner sets CLEAN); PDF preview uses the browser's PDF viewer from a blob URL.
- Skipped by decision: ZIP integration package.
- UX/perf pass: spec, document list and organizations cached 5 min per API (global query `staleTime` 60 s); Download OpenAPI uses the already-loaded spec (no extra request); file contents fetched only on Preview/Download; loading text for spec/documents, "Uploading n of m…" progress, per-document busy state, success/error toasts. Measured: 3 Document-tab opens → 1 documents call + 1 spec call; preview → 1 call; OpenAPI download → 0 calls.

## API Library — Examples, Access, Change Log tabs (complete)
- Same tabs/styles; no new routes, DB objects or dependencies. Files: `src/pages/Library.jsx`, `src/components/ui.jsx` (`CodeBlock` optional `actions`), `src/api/client.js` (`revokeGrant`), `backend/catalog.js`.
- **Examples:** read from the cached spec only (`example`/`examples` on request bodies + responses, local `#/` refs resolved). Operation, request-scenario and response dropdowns; Copy + Download (JSON). Empty state "No documented examples" — nothing is generated.
- **Access:** your organization, role, documentation access and permission list; authentication from spec `securitySchemes`/`security` ("does not declare" when absent); note that Workbench access ≠ API credentials. Internal users: user-access readers line. Admin: external org grants with Revoke (confirm → audit), latest 5 approved requests, link to pending requests in User Access. External users see only their own org/role (no admin calls made — verified as Stratosure).
- **Change Log:** current version, last spec change, source revision, catalog source (internal only; `/api/catalog/source` takes ~5 s on OneDrive, shows "Loading…" then caches), git commit timeline, admin-only last 10 access/document audit events for the API. `catalog.js historyFor` no longer emits fabricated `impact`/`action`/`owner` fields.
- Tests: `test-authz`, `test-access-requests`, `test-documents` pass; browser-checked as admin and Stratosure. Temporary Stratosure grant revoked (grants = 0).
- Future version comparison needs (not implemented): store each synced spec version/hash per source + revision with sync timestamps, an OpenAPI diff engine (e.g. openapi-diff) for breaking/non-breaking changes, and a release-notes source. Note: git commit titles are visible to granted external users.

## Automatic API discovery from catalog sources (complete, live-tested 2026-11-16)
- Trigger: Configuration → Catalog sources → Add/Update source starts discovery automatically (connection test = first stage). "Sync all sources" and the card's Retry / Re-analyze button reuse the same job. No new pages or forms.
- DB (approved 2026-11-16, created at startup by `ensureDiscoverySchema`): table `discovered_apis` (id = stable Library id, source_key unique = org|project|repo|path, source_id, kind spec/draft, name, project_path, spec_path, spec JSONB, evidence JSONB, content_hash, repository, branch, commit_id, last_seen_commit, status active/missing, curated JSONB, history JSONB, first_discovered_at, discovered_at) + index on source_id; `catalog_sources` + `last_commit`, `last_discovery` JSONB, `last_discovery_at`. Beyond the approved list: source_key, name, spec_path, content_hash, history, first_discovered_at (needed for stable ids, change detection and Change Log). Nothing dropped; no existing rows changed.
- `backend/discovery.js` (new): stages Connecting → Scanning → Analyzing source → Discovering OpenAPI → Generating API info → Creating/updating Library entries → Completed/Failed. Progress kept in memory, polled by the UI every 1.5 s, saved to `catalog_sources.last_discovery` on every stage; survives navigation; a server restart mid-run shows Failed + Retry. One job per source.
- Analysis (read-only, nothing executed, string-aware regex parsing; comments/strings ignored): `.csproj` (Web SDK / AspNetCore / Swashbuckle; test + class-library projects skipped), attribute-routed controllers (incl. C# 12 primary constructors, `[controller]`/`[action]`, `~/`, route constraints), `[Authorize]`/`[AllowAnonymous]`, `[FromBody]` type, `ProducesResponseType`, Minimal APIs (`Map*`, `MapGroup` prefix, `RequireAuthorization`), Swagger config (`AddSwaggerGen`, `SwaggerDoc` title/version/description), nearest README excerpt. Skips bin/obj/node_modules/packages/.git/wwwroot etc. Limits: 300 file reads, 80 source files per project, 100 spec candidates, 512 KB per source file, 2 MB per spec.
- Specs: JSON OpenAPI 3.x / Swagger 2.0 with info.title and ≥1 operation, not under archive/sample/test folders → imported as the official spec. YAML is detected but reported (no parser). Projects without a spec but with source endpoints → internal **Draft** (endpoints + file:line only; no schemas, examples or auth requirements inferred). Web projects with no routes and invalid specs → skipped with an actionable warning.
- Sync: stable ids by source_key (slug of title, repo-suffixed on collision with file catalog or other sources); unchanged branch head commit → whole run skipped; unchanged content → `unchanged`; vanished APIs → `status='missing'` (hidden, rows kept so documents/grants/curated stay attached); deleting a source hides its APIs. `curated` overrides (name, desc, domain, owner, tags, lifecycle, version) are never overwritten (no edit UI yet).
- Library (`backend/catalog.js`): `listCatalogApis()` merges file specs + active discovered rows (30 s cache, invalidated after each run); `specDocument`/`postmanCollection` now async and serve discovered official specs; drafts return 404 "No official OpenAPI specification…". Export skips drafts. `grantApi` rejects drafts (400). New APIs have no grants → internal only.
- UI: source card shows stages with real details, counts (Discovered / Imported / Drafts / Updated / Unchanged / Skipped), per-API "View API" (`/api-library?api=<id>`), warnings, error + Retry. Completion invalidates apis/dashboard/tags. Library Overview adds a "Source" section (repo/branch/commit/project or spec path/discovered time, "From source" badge, draft notice, runtime-Swagger location, source endpoint table); Schema/Examples/Access/Change Log state when data comes from source or is unavailable.
- Security: admin-only start/progress (existing `/api/catalog-sources/*` admin policy; employees 403); PAT stays server-side; Azure access read-only (GET only); repository text sanitized (control chars, length caps) and rendered as plain text; no repository content sent to any AI service.
- Live (2026-11-16): BookingAPI (`/src`, master @ 4bc271c) → 46 files, 1 API project, 6 endpoints, 0 specs → 1 internal draft `coaction-booking-api` + warning to commit the runtime swagger.json; re-run → skipped as unchanged. Binding Authority (`/docs/design-archive`) → 1 spec skipped (archive folder).
- Tests: `node scripts/test-discovery.mjs` 33/33 (offline parsers); `node scripts/test-discovery-live.mjs <sourceId>` 18/18 (permissions, unchanged skip, provenance, no fabricated data, draft spec 404, draft not grantable, external isolation); regression: test-authz all pass, test-access-requests 40/40, test-documents 41/41, test-azure-devops 14/14; `vite build` OK.
- Not supported / needs decision: AI summaries and context tags (no approved AI integration; descriptions come only from spec/README/Swagger config and are labeled as source). YAML specs (needs a parser dependency, e.g. `yaml`). Request/response schemas from C# models (not inferred). Conventional (non-attribute) MVC routing, chained `MapGroup(...).MapGet(...)`, API versioning substitution (`v{version}` kept literally), Node/Express, Java and other stacks. Global auth policies (`RequireAuthorization` on `MapControllers`, fallback policies) are not detected. Archived specs cannot be force-imported. No sync scheduling (sync mode is still a label). Curated metadata has storage but no edit UI.
- Catalog Sources decongestion (2026-11-16, `src/pages/Settings.jsx`): description "Connect Azure repositories to automatically discover and synchronize APIs."; each card = compact summary (name, connection badge, discovery badge Not analyzed / Discovering APIs / Discovery complete / Up to date / Discovery failed, `repo · branch · path`, API + draft counts from the job's API list, endpoint count only when it comes from a real analysis, warning count, Checked time, short commit) + existing View API rows; stage list shown expanded only while running; collapsed "Scan details" holds organization URL, project, repo, branch, path, auth/sync mode, last sync, last full analysis, last error, stages (unchanged runs show only the Connecting stage), counts grid, warnings; unchanged runs show one line "Up to date — No new commits since the last analysis."; Edit / Remove / Re-analyze moved into a Radix three-dot menu (existing `@radix-ui/react-dropdown-menu`), Retry stays visible on failure. Backend (reporting only, `backend/discovery.js`): an unchanged-commit skip now carries counts and unresolved warnings from the last successful analysis (`job.prior`, removed before persisting) and full runs record `analyzedAt`; discovery, sync, schema and ids unchanged. Tests: test-discovery 33/33, test-discovery-live 18/18, `vite build` OK.
- Library split view (2026-11-16): draggable divider between API list and details on xl screens (20–70 %, arrow keys / Home / End / Enter, double-click resets to 45 %); width saved in localStorage `library-split`.
- Overview "Source" redesign (2026-11-16, UI only, `src/pages/Library.jsx`): header badge "Draft from source" + one-line endpoint/auth-attribute counts; compact one-line source-derived notice (replaces the amber banner); endpoints grouped by the first two static route segments after `api`/version prefixes, health/diagnostic groups (health, ready, live, ping, metrics, diagnostics) last and collapsed; Swagger-style expandable rows (color-coded method, path, lock/unlock source-attribute icon, chevron) whose details show request body model, one row per declared response code + model, authorization attribute, `file:line` and full path on demand; repository/branch/project/commit/discovered/Swagger configuration/purpose source moved into a collapsed "Repository details" panel. Native `<details>` (keyboard accessible), existing tokens + dark variants, no new dependencies. Effective auth and schemas still not inferred; Schema/Examples/Document/Access/Change Log unchanged. `vite build` OK.

## Complete documentation for discovered APIs (2026-11-17, BookingAPI only)
- Root cause: the Document/Examples/Access tabs only read the official spec endpoint (404 for drafts); source evidence lived only in `item.discovery`; models, XML docs, version and JWT setup were never parsed; `/samples` and `/docs` were outside the `/src` source path; no OpenAPI generator existed.
- Approved: dependency `yaml@^2.9.1` (YAML specs now importable; alias limit 50) and dev-DB column `discovered_apis.generated_spec JSONB` (created at startup; **production needs an approved migration**). Official `spec` and `generated_spec` are kept strictly separate; the official spec always wins.
- Spec resolution: (1) committed JSON/YAML OpenAPI → official; (2) runtime Swagger URL / pipeline artifact → **deferred** (needs an allowlisted URL or a PAT with Build (Read) scope); (3) source-derived OpenAPI 3.0.3 draft built from verified evidence → `generated_spec`, validated structurally, served only if valid.
- `backend/openapiDraft.js` (new, reused by `backend/discovery.js`): C# model parser (classes, structs, positional records, nested types, inheritance → `allOf`, enums incl. `[EnumMember]`), properties with `required`/`[Required]`/`[JsonRequired]`, `[StringLength]`/`[MaxLength]`/`[MinLength]`/`[Range]`/`[RegularExpression]`/`[EmailAddress]`/`[Url]`, `[JsonPropertyName]`, `[JsonIgnore]`, collections/dictionaries/nullable; System.Text.Json naming (camelCase default, explicit policy honoured), `JsonStringEnumConverter`; `///` XML docs (summary, remarks, param, response); `AddJwtBearer` → `Bearer` scheme; `[ApiVersion]`/`MapToApiVersion`/`DefaultApiVersion` → version enum; route constraints/signature types → path, query and header params; `ProducesResponseType`/`ActionResult<T>` → responses (ProblemDetails family → `application/problem+json`, RFC 7807 shape). Types not found in source stay "Unresolved" and are reported, never invented; security is only added for `[Authorize]`/`[AllowAnonymous]` with a registered scheme; no `servers`, examples or owners are generated. Info carries `x-source-derived`, `x-unverified`, `x-generated-from` (repo/branch/commit/project).
- Discovery additions: reads every `.cs` file in the project (controllers first, cap 150); repository docs (`/README.md`, `/docs/**`, source-path `.md`; archives and agent/contributing/licence files excluded) and documented samples (`samples|examples|payloads/*.json`, ≤256 KB) also outside the source path; samples with secret-like fields, JWT-like, SSN-like or private-key values are not linked (warning). Only references (path, commit, title, excerpt, size) are stored in `evidence`; contents are fetched on demand.
- Internal-only routes (authz `internal`): `GET /api/catalog/:id/openapi-draft` (valid drafts only, `X-Source-Derived`) and `GET /api/catalog/:id/source-file?path=` (only paths recorded in evidence, read at the recorded commit, 512 KB cap, `nosniff`, `no-store`; repository context cached 10 min). Drafts remain non-grantable and absent from exports.
- UI (`src/pages/Library.jsx`, same tabs): Document — "Preview draft Swagger" (read-only swagger-ui-react; Try it out stays disabled, `supportedSubmitMethods=[]`) and "Download draft OpenAPI" (`<id>.source-draft.openapi.json`) with "Source-derived · unverified" badge and one-line notice; Integration guidance uses the draft (auth scheme with source location, error codes aggregated across operations, README/doc excerpts with paths); new compact "Repository documents" list with on-demand plain-text preview; manual supporting-document uploads unchanged. Examples — "Repository samples" (selector, Copy/Download, path @ commit, "not validated"). Schema — fields from the draft's request/response models labelled "Source-derived (unverified)". Access — auth scheme from the draft.
- BookingAPI result (master @ 4bc271c): same `coaction-booking-api` entry updated in place (history: "Source-derived OpenAPI draft generated", "Source evidence updated"); valid draft with 6 operations, 60 schemas, 0 unresolved types, version 1.0, Bearer JWT from `Program.cs:36`; 6 repository docs; 1 linked sample (`/samples/Stratosure_WC_California_Sample_Request_Draft_V5_Latest.json`); Schema tab 141 request / 67 response fields. Grants, documents and curated metadata untouched; no other repositories rescanned.
- Tests: `test-discovery.mjs` 55/55 (adds model, naming, XML doc, config, draft generation, validator, sensitive-sample and YAML checks); `test-discovery-live.mjs` 24/24 (adds draft served + labelled, external 403 on draft and files, arbitrary path 404, file read at recorded commit); `test-authz` 44/44; `test-documents` 41/41; `test-azure-devops` 14/14; `vite build` OK.
- Not done / limits: runtime Swagger URL and build artifacts (priority 2); generic model types, conventional routing, minimal-API typed handlers, `[FromForm]`/file uploads, custom JSON converters, global auth fallback policies and API-key schemes are not modelled; regex parsing (no Roslyn) can miss unusual syntax; sample-to-model validation is not performed; Try it out remains disabled until the contract and a non-production environment are verified and approved.

## Automatic API catalog synchronization (2026-11-17, scheduled sync; webhooks deferred)
- Before: one job per source, unchanged-commit skip, `last_discovery` persistence, stable ids/`content_hash`, `missing` status and manual Sync/Re-analyze existed; `sync_mode` was only a label (no scheduler, no run history, no breaking-change review, failed generation overwrote the previous draft).
- Approved dev-DB changes (additive, created at startup; **production needs an approved migration**): `catalog_sources.sync_interval_minutes INT DEFAULT 15`, `catalog_sources.sync_history JSONB DEFAULT '[]'` (last 20 runs), `discovered_apis.review JSONB` (pending/approved breaking change + last approved official spec).
- Scheduler (`backend/discovery.js` `startScheduler`, started after `app.listen`): every source whose Sync mode is not `Manual` runs when `last run + interval` is due (default 15 min, 5–1440 configurable per source); tick 60 s (`DISCOVERY_TICK_MS`), concurrency 2 (`DISCOVERY_CONCURRENCY`), `DISCOVERY_SCHEDULER=off` disables. No overlap per source (existing job map). Consecutive failures back off 2×/4×/8× the interval. ADO calls retry twice on network/5xx (2 s, 6 s). On startup, runs left `running` by a previous process are closed as failed ("Interrupted by a server restart") and recorded in history. New sources default to `On schedule`; existing sources keep their mode (both are still `Manual` — switch them in Configuration to enable auto-sync). Single-instance assumption (PM2 one process); multiple instances would need a DB lock.
- Change detection: head commit checked first (unchanged → skipped). If the commit changed, the ADO commit diff is listed; if no changed file is under the source path, `/docs`, sample folders or root markdown, the scan is skipped ("N changed files; none affect APIs…") and `last_commit` advances. Otherwise the existing bounded full analysis of the source path runs (per-project incremental analysis not implemented).
- Updates: existing upsert (source_key + content_hash) refreshes metadata, endpoints, schemas, generated OpenAPI, auth, examples/sample refs and doc refs in place; removed APIs → `missing`. A regenerated draft that fails validation keeps the last valid `generated_spec` (`resolveGeneratedSpec`) and records `lastFailure` + a warning. Official specs always win over generated ones. Same API name from another source → warning "possible duplicate identity" (never merged). New APIs are never granted externally.
- Change Log: entries get `changeType` (breaking / non-breaking / documentation / specification-origin) and contract details from `diffSpecs` (removed operation, new/now-required input, type change, removed request enum value, removed response field = breaking). No entry for unchanged content. Breaking change → `review.status = 'pending'`; external clients keep receiving the last approved official contract (spec, Postman and `/api/apis` view) until an admin approves via `POST /api/catalog/:id/review/approve` (audited `API_CHANGE_APPROVED`). External `/api/apis` responses never include repository metadata (`discovery`).
- UI: Library — "Discovered" lifecycle label for source-derived entries (backend lifecycle stays Draft); one compact indicator ("Generated from source" / "Official OpenAPI" · Synced X ago · Review required, details in tooltip) in the API header and Document tab replaces the repeated unverified badges; buttons read "Preview Swagger" / "Download OpenAPI" (draft download file still `*.source-draft.openapi.json`; Try it out stays disabled); Change Log shows change-type badges, collapsible contract details and an admin "Approve change" banner. Configuration — source card shows auto-sync status, next run, last success, "Sync now", sync history (last 10) inside Scan details; form gains Sync interval when not Manual; sources list refreshes every 60 s and adopts background runs.
- Webhooks (deferred, needs approval): Azure DevOps Service Hook "Code pushed" subscription requires a publicly reachable HTTPS endpoint (nonprod IIS 7073 has no HTTPS binding), Project Administrator rights to create the subscription, a shared secret (basic auth/HMAC) stored server-side, and an event-dedup store (event id table or reuse of `sync_history`). Handler would validate org/project/repo/branch and just trigger the existing job.
- Tests: `test-discovery.mjs` all pass (adds diff + schedule/backoff checks); new `test-sync.mjs` 11/11 (preserve last valid spec, external approved-contract view, internal pending review, sync status); new `test-sync-live.mjs` 16/16 on BookingAPI (repeated syncs skip, no duplicate APIs or history, sync history, next-run calculation, real scheduled run, mode restored to Manual, external/employee restrictions); regression authz 44/44, documents 41/41, access-requests 40/40, discovery-live 24/24, azure-devops 14/14; `vite build` OK. No Azure writes.

## Dashboard — Design B (2026-11-17, `src/pages/Dashboard.jsx`, UI only)
- Layout from mockup B (`Docs/dashboard-mockups/design-b.html`) using existing app styling (kpi-tile tones, `border-line`/`bg-surface`/`text-ink` tokens, dark mode, recharts): slim Control-tower hero; 5 KPI tiles (Total APIs, Published, Connected repos, Needs review, Peak calls heartbeat); row of Catalog health donut (Published/Draft/Deprecated) · Documentation readiness (Official OpenAPI / Generated from source / Missing specification) · Action center (discovered APIs to review, breaking changes to approve when any, pending access requests, repositories needing review, discovery warnings — each links to Library/Access/Configuration); existing Traffic quality + Consumer demand charts; Recently discovered APIs (latest 5, View API links) + Repository activity (result, APIs, last check + commit, status) tables.
- Data only from existing endpoints: `/api/dashboard`, `/api/apis`, `/api/access`, `/api/catalog-sources` (dashboard is internal-only). No backend changes. Hero text no longer mentions the removed Sandbox. `vite build` OK.

## Multi-organization external developer portal (2026-11-17)
- DB (approved, dev applied at start-up; prod script `backend/migrations/2026-11-17-multi-organization.sql`, not run): `organizations.is_active` (default true) + `updated_at`; new `api_discoverability` (org, spec_id, public_name, public_summary, created_by/at, updated_at; PK org+spec); `api_access_requests.spec_id`. Existing users, orgs, grants, documents and requests untouched. Stratosure is now ordinary data (seed removed from code; its row, user and history kept).
- Visibility per organization: no row = internal only (default for every API, including newly discovered ones); `api_discoverability` row = Discoverable (only the admin-approved public name/summary leave the server); `api_access_grants` row = Access granted (full approved docs; external contract-review restriction unchanged). Generated source drafts can't be made discoverable or granted (`externallyEligible`).
- Backend: new `backend/organizations.js` (admin): `GET /api/organizations` (status, users, discoverable, grants, pending counts), `POST` create (external only, slug id), `PATCH` rename, `POST …/deactivate`, `POST …/reactivate` (requires `confirm: true`; audit lists restored grants/users), `PUT /api/organizations/:org/apis/:spec` {state internal|discoverable|granted} in one transaction; `GET/PATCH /api/workbench-users` (role must match org type: internal → Administrator/Employee, external → External Developer, none → Unassigned; last active admin can't be demoted/moved/deactivated, admin rows locked). External: `GET /api/available-apis` (own org only, not yet granted, public fields only). `POST /api/access-requests` accepts `specId` (must be listed to the caller's org; name filled from public name; note optional); approval defaults to the requested API. Org always from the session, never the body. `loadPrincipal` gives no access when the org is inactive, so existing sessions are blocked on every endpoint immediately. Audit: ORG_CREATED/UPDATED/DEACTIVATED/REACTIVATED, DISCOVERABLE_SET/REMOVED, USER_UPDATED (from → to).
- Dev personas (still `DISABLE_OKTA=true` + `NODE_ENV=development` only): Coaction Administrator, Coaction Employee, External Developer with a searchable list of active external orgs from the backend; `POST /api/auth/dev/persona {persona:'external', organizationId}` reuses the org's dev user or creates `dev.external+<org>@external.invalid`. URL: `?persona=external&org=<id>`. Switching still does a full navigation (cache cleared).
- UI (existing components only, no new sidebar items): User Access → Users tab now real `workbench_users` (search, organization/role filters, Manage panel to set organization/role/active); KPIs now Active users / Pending requests / Administrators / Unassigned users. New Organizations tab: create, edit, deactivate (confirm), review & reactivate panel, Manage users (filters Users tab), Manage API access panel (per-API Internal only / Discoverable with public name+summary / Access granted; drafts disabled). Requests tab preselects the requested API. API Library for external users: My APIs (granted, "View API") · Available APIs (locked cards, Request Access with optional note, "Request pending") · My Requests (status list + free-text request for unlisted integrations).
- Tests: new `scripts/test-multi-org.mjs` (two temporary orgs; visibility defaults, discoverable/granted isolation, locked spec/postman/docs 404, tags/starters don't leak, request isolation, ignores body org id, approval, admin-only surfaces, role rules, user suspend, deactivate blocks existing sessions, reactivation needs confirm, rename, unlisting/revoke) → all pass; cleanup deletes the test orgs, users, grants, listings and requests (audit rows kept). Last-admin guard skipped live (3 admins; real admins not demoted). Regression: authz 44/44, access-requests 40/40, documents 41/41, discovery all pass, sync 11/11; test scripts now log in as `external` + org. `vite build` OK; browser-checked admin Users/Organizations/Manage API access and External persona Library + persona menu.
- Finding: the DB connection runs with `session_replication_role = replica`, so foreign keys and `ON DELETE CASCADE` are **not enforced** for app connections (test cleanup deletes child rows explicitly). Review with the DBA before relying on FK integrity in production.

## Approve generated APIs for external use (2026-11-17)
- Admin-only `POST /api/catalog/:id/external-approval` pins the current valid generated OpenAPI as a snapshot in the existing `discovered_apis.curated` JSONB (`externalApproval`: spec, hash, commit, approver, time; no schema change; syncs don't touch `curated`). Audited `API_EXTERNAL_APPROVED`. `DELETE` withdraws (`API_EXTERNAL_WITHDRAWN`), refused (409) while any organization still has the API discoverable or granted.
- External clients only ever receive the pinned snapshot (`/api/apis`, OpenAPI, Postman); repository evidence and `openapi-draft`/`source-file` stay internal. When the generated spec changes, `discovery.externalApproval.current = false` and admins see "source changed since approval" + "Approve current version"; external clients keep the approved version until then.
- `externallyEligible` = official spec or approved draft. External grant lists are re-filtered by eligibility on every request, so a withdrawn or unapproved draft can't leak through an old grant.
- UI: API Library → Access tab → "External use" box (admins, generated APIs only). Manage API access unlocks the API once it's approved.
- Tests: `test-multi-org.mjs` adds approval checks (admin-only, not before grant, org A gets exactly the approved spec, org B isolated, source endpoints still internal, withdraw blocked while granted, withdrawn draft can't be granted; approval withdrawn afterwards) → all pass; authz, access-requests, documents, discovery, sync pass; `vite build` OK.

## External developer UX refinements (2026-11-18, UI only, no DB changes)
- Persona switcher (dev only, unchanged gate): External Developer now uses a compact `OrgAutocomplete` combobox in `src/App.jsx` — suggests active external orgs from `/api/auth/dev/personas` as you type, preselects the current org, arrow keys + Enter or click to select; typed text never creates an org. Production users never see the switcher (needs Vite DEV and the backend dev gate).
- Shared external API Library (`src/pages/Library.jsx`, same component for every org): org name in the header text; metric cards Available / Unlocked / Locked / Pending requests; views Available APIs (unlocked first, then locked) · My APIs · Locked APIs · My Requests; same search/filters (locked entries only match the search box since they carry just a public name/summary). Locked cards (`LockedApiCard`) show Request Access / Request pending. Internal-only APIs never reach the client. Internal library unchanged.
- Tests: `test-multi-org.mjs` all pass (draft-approval checks skipped now that BookingAPI is approved; test now only picks an unapproved draft); `vite build` OK; browser-checked Stratosure view and persona combobox. Note: legacy `test-authz` / `test-access-requests` assume Stratosure starts with zero grants and now fail 4 / 6 checks only because of the real Stratosure → BookingAPI grant (left in place).

## Repository examples detail (2026-11-18)
- Discovery now records every sample under `samples/`, `examples/`, `sample-payloads/`, `payloads/` at any depth (was top level only), the states each sample covers (two-letter values under state-like keys), a `sampleScan` report (candidates, skipped files with reason: invalid JSON, > 256 KB, possible sensitive data, over the 15-file limit; request files read) and request scenarios parsed from `.http` files (name, method, path, header names only, auth required, linked body sample). Stored in `discovered_apis.evidence` (no schema change); internal only.
- Examples tab: "States covered" badge, "Why only N samples? / N not linked — why?" dialog (`@radix-ui/react-dialog`, already a dependency) explaining what was searched, found, linked and skipped; "Request scenarios" list with Bearer/Anonymous badges and links to the body sample.
- BookingAPI re-analyzed (Azure read-only) @ 4bc271c: the repository has exactly one sample (`/samples/Stratosure_WC_California_Sample_Request_Draft_V5_Latest.json`, CA); no other state is mentioned in any sample or doc; 6 scenarios from `/requests/BookingAPI.http`. External approval still current. `test-discovery`, `test-sync` pass; `vite build` OK.
- Not done (needs decisions): Swagger "Try it out" against a running BookingAPI and a Bearer token. BookingAPI validates HS256 JWTs (issuer `coaction-security-api-v2`, audience `coaction-partner-booking`, key from approved secret configuration); `.http` uses local base URL `https://localhost:7241` and a token from Security API v2.

## All Azure DevOps API repositories connected (2026-11-18)
- Read-only inventory of `prosightspecialty` (134 repos in ProSight IT + ProSight Data): 43 repos with API projects. The 41 not yet connected were added as catalog sources via the admin API (same settings as BookingAPI: default branch, Manual sync, repo root `/`). All 43 sources synced; 2 repos have no API project after full analysis (Oden API, BDX-Portal).
- Result: 43 discovered APIs (all generated from source, 540 endpoints), 43/43 valid generated OpenAPI; API Library total 58 (15 catalog files + 43 Azure). All new APIs are internal-only by default (no grants/listings).
- Generator fixes: route parameters with hyphens (`{api-version:apiVersion}`, used by most CoreAPI repos) in `discovery.js` route normalization and `openapiDraft.js` `pathParams`; built-in `ValidationProblemDetails` now pulls in `ProblemDetails`. `test-discovery` passes.

## Swagger "Try it out" + usage tracking (2026-11-18, no schema change)
- `backend/tryIt.js`: `ALL /api/try/:specId/*` forwards to the API's test environment from `TRY_IT_TARGETS` in `.env` (JSON map spec id → base URL, e.g. `{"coaction-booking-api":"http://localhost:5242"}`); callers can't pick the host. Only operations in the spec the caller may see are allowed (external orgs: granted APIs, approved snapshot). The API's own token travels as `X-Api-Authorization` (set by Swagger's Authorize via a request interceptor) and is never stored; the Workbench session/cookies are never forwarded. 30 s timeout, 2 MB response cap, 60 calls/min per user.
- Every call is logged to the existing `api_call_logs` (environment `Try it out`, method, path, status, duration, user, `request_body` = `{specId, organizationId}` only; no payloads). `GET /api/apis/:id/usage` (internal) → last 7/30 days, successful, callers, last call; shown in the Access tab. Usage & KPIs/Dashboard also count these rows.
- UI: Swagger preview enables Try it out when `tryable`, with server set to the Workbench proxy; otherwise read-only with a note.
- Config needed: add `TRY_IT_TARGETS` to `.env` (not done by me) and restart. Local BookingAPI: `http://localhost:5242` with a token from `scripts/dev-booking-token.mjs`.
- Tests: new `scripts/test-try-it.mjs` (own echo server on :5299; needs backend started with that target) → all pass, removes its log rows.

## Smart document upload (2026-11-18)
- DB (approved; dev applied at start-up; prod script `backend/migrations/2026-11-18-document-metadata.sql`, not run): `api_documents` + `title`, `tags`, `doc_version`, `review_date`, `content_hash` (+ index on spec/hash, backfill), `previous_id`, `comments` JSONB.
- `src/lib/docMeta.js` (browser only, no new deps, nothing sent anywhere): title from the document heading/properties or file name, category and tags from file name/title + the API's own tags, version only when stated (file name `v1.2`, a `Version:` line, DOCX/XLSX `cp:version`), description from the first real paragraph of MD/TXT/DOCX (PDF: title only from an uncompressed info dictionary; XLSX: no description), SHA-256 via Web Crypto. DOCX/XLSX parts read with a small ZIP reader + built-in `DecompressionStream`.
- Document tab: one-click upload (no typing needed), editable title + category inline, "More details" (tags, version, review date, description, comment) collapsed; quick comment chips (7 templates) combinable with custom text; "Apply to all" for category/tags/comments with per-file overrides; identical files blocked (client hash check + server 409); a file matching an existing document's title is offered as a new version (checked by default) that reuses its title/category/tags/description and adds "Updated version"; list shows latest versions with tags, version, review date, comments (incl. earlier versions) and history with downloads. New versions stay internal until shared by an admin; external users never see tags, comments, hashes or uploader.
- Tests: `test-try-it.mjs` upload checks (metadata, unknown template dropped, zero-typing upload, duplicate 409, version link, cross-API previous rejected, external shape); browser: dropped 2 files → suggestions filled (title from heading, v1.2, Field mapping tag, Integration Guide) → Upload 2 files with no typing; re-dropping the same file blocked; v1.3 offered as new version, history + comment shown. Test documents deleted. `test-documents` passes except its "no grants left" baseline check (real Stratosure → BookingAPI grant). `vite build` OK.

## Self-service API onboarding + database-driven API environments (2026-11-18)
- DB (approved, dev applied at start-up; prod script `backend/migrations/2026-11-18-api-environments.sql`, not run): `api_environments` (per stable API id: name, tier development/qa/uat/production/custom, base_url, source discovered/manual/migrated + source_key/detail, verification_status, approved/by/at, enabled, external_allowed, pending_url, last validation; unique per API+URL and per API+source key) and `workbench_settings` (network policy). No other schema change.
- Permission: new internal role **CONFIGURATOR** ("Coaction API Configurator", assignable in User Access; no schema change). `principal.canConfigure` = admin or configurator; policy level `configure` for connecting/editing/syncing sources, environment management and contract review. Admin-only: removing sources, network policy, external environment access, production approval, `.env` import, grants/organizations.
- Discovery (`backend/environments.js`, wired into `discovery.js`): candidates only from explicitly stated addresses — `launchSettings.json` applicationUrl, the API's own `Urls`/`Kestrel:Endpoints` in appsettings, deployment/pipeline YAML URLs, Kubernetes Ingress hosts, README/docs URLs that point at Swagger/health/the API's routes, OpenAPI `servers`. Never builds hosts, never calls other services' URLs, never executes code. Stored per API id idempotently; a changed URL for an approved environment sets `pending_url` (audited) instead of replacing it. Catalog-file APIs get candidates from their spec `servers` at start-up.
- Network policy (admin): approved host suffixes (default none), https + allowed ports for remote hosts, private networks on, localhost only outside production, metadata/link-local/multicast always blocked, production execution off, auto-validate on. Destinations are checked (protocol, credentials, IP literals, host, port, DNS answers) and the checked IP is pinned for the request; redirects are never followed.
- Validation: one unauthenticated GET (5 s, 64 KB, no body stored). Inside the policy + reachable + not production → approved and enabled automatically ("network policy (automatic)", audited); users can check, approve (within policy), enable/disable, accept or dismiss URL changes, add or remove environments. Production approval needs an admin and `allowProduction`.
- Try it out: `/api/try/:api/:environment/*`; executable only for verified contracts (official OpenAPI or generated + reviewed and still current; generated contracts are never verified automatically) and approved, enabled, reachable environments (external orgs: granted API + `external_allowed`). Swagger's server selector lists those environments; preview/downloads unchanged without them. `/api/apis` returns `contract`, `tryable`, `tryEnvironments`. Calls logged to `api_call_logs` with the environment name and `{specId, organizationId, environmentId}` only. `TRY_IT_TARGETS` is no longer read at runtime; admins can import it once as unverified candidates (Configuration → Network policy); `.env` is never edited (it isn't set locally).
- UI (Configuration): repository picker (fills org/project/repo/default branch; catalog path `/`, scheduled sync by default), automatic-onboarding checklist, per-API readiness on source cards (documentation, environments, connectivity, Try it out readiness, Complete configuration, View API), new API environments section (search, filters Ready / Needs configuration / Review needed / Blocked, editor with pre-selected missing tier and suggested URLs), Network policy card. Library: environment-aware Try it out note, "Contract review" (was "External use") available to configurators.
- All 43 sources switched to On schedule (15 min) and fully re-analyzed: 85 candidates on 42 APIs — 83 from launchSettings and 2 from README files, all `localhost` (unreachable here). No deployed URLs are stated in these repositories (no pipeline/ingress/appsettings URLs), so QA/UAT URLs must be added via Complete configuration and the admin must add the internal host suffixes to the network policy.
- Tests: new `scripts/test-onboarding.mjs` (non-admin configurator removes nothing, reconnects "Note Api" after an admin removed its source → same API id, no duplicates, launchSettings candidates discovered, adds a QA URL → validated + auto-approved, unreviewed contract blocked → reviewed → executable without restart, call + usage logged without tokens, evil host / metadata IP blocked, production not auto-approved, admin-only actions 403, external org 404/403, re-sync idempotent, approved env + grants preserved, changed URL flagged, plain employee 403; restores everything) → all pass. `test-try-it.mjs` moved to DB environments → pass. `test-multi-org` pass (spec check now expects the sanitized external copy). `test-discovery`, `test-sync` pass; `test-authz` / `test-access-requests` / `test-documents` only fail their "Stratosure starts with zero grants" baseline checks. `vite build` OK.

## Document tab visibility fix — Swagger Try it out + upload modal (2026-11-19, UI only, no DB/dependency changes)
- Swagger (`src/components/SwaggerPreview.jsx`): Preview Swagger / Download OpenAPI unchanged. The server selector and Try it out are always shown for library APIs; approved environments are listed as servers, otherwise a placeholder "Try it out unavailable — <reason>" server is shown and the amber note above Swagger explains why. The proxy refuses placeholder calls (403 "This environment is not approved for Try it out."); only calls to a real environment are logged (`backend/tryIt.js`). Swagger's Authorize token travels as `X-Api-Authorization`; the Workbench session stays in `Authorization`.
- Supporting documents (`src/pages/Library.jsx`): "Upload documents" button (internal users) opens a modal (existing `@radix-ui/react-dialog`) with the existing smart upload — multi-file drop/select, auto title/category/tags/version, Apply to all, per-file More details (tags, version, review date, description, comment templates + own note), new-version detection; closes when all uploads succeed. List shows metadata, comments and version history.
- Browser-verified (headless Edge, 1400×900, admin persona, BookingAPI) — screenshots in `Docs/screenshots/`: 1–2 no environment (placeholder server, reason, 403 on Execute), 3–4 temporary QA environment selected → Execute healthcheck → 200, 5 Upload documents button, 6 modal with two files + More details, 7 v1.3 detected as new version, 8 list with metadata, comments, history. Test environment, documents and the one call-log row were removed afterwards.
- Fix (same day): PDF upload showed "Failed to fetch". Cause: `request()` let `options.headers` replace the merged headers, so uploads sent no `Authorization` header and fell back to the cookie. When the session was stale, the server rejected the request with 401 while the browser was still sending the file, and the browser reports that as a network error. The client now merges headers correctly. If an upload fails at the network level, it refreshes the session once and retries; otherwise it shows a readable message. Failed files stay in the list and can be retried. The comment templates and note now show on every file without opening More details. Verified in the browser: an invalid session gets the readable message, a valid session reaches the server, and the user's PDF is read with a comment row.
- Fix (same day): BookingAPI calls to Dev returned 503. The 503 came from the AWS load balancer in front of `api-dev.prosight.net` (`awselb/2.0`). It only forwards `/v1/booking/...` (the path PartnerBookingAPI uses); `/v1.0/...` gets 503. Swagger's version dropdown now offers the short form first (`1`, then `1.0`). The stored contract and its review are unchanged. Verified: Development → `GET /v1/booking/health/healthcheck` returns 200 "Healthy".

## API Library — single scroll + documentation-first layout (2026-11-20, frontend only)
- Files: `src/pages/Library.jsx`, `src/components/SwaggerPreview.jsx`. No new pages, tables, dependencies or backend changes.
- Scrolling: the details panel no longer has its own scrollbar (removed `max-h` / `overflow-y-auto`). It stays pinned only while it fits on screen (ResizeObserver) and otherwise scrolls with the page. Swagger's wrapper lost its 32rem inner scroll and is now full height. The list and details grow naturally, so the page is the single vertical scrollbar.
- Compact library: the header and statistics block is shorter (≈105px), with the same domain bar and legend. API cards are smaller (1-line description and a metadata line; the endpoint is in the tooltip). The selected card gets a navy ring and a left accent bar. Search, filters and tags are unchanged. The filter grid no longer overflows at 1024px.
- Navigation: the active tab is kept when switching APIs. After selecting, the API heading is scrolled into view only if it is off-screen. A slim tab bar is pinned under the app header (desktop) with a "Search APIs" shortcut that scrolls up and focuses search.
- Document tab, top to bottom:
  - An "API documentation" summary: source and contract status, Try it out status, operation count, environments, and the Try it out message. Actions: Preview/Hide Swagger, Download OpenAPI, and Upload documents for internal users. Jump links go to each section below.
  - Supporting documents, then Integration guidance, then Repository documents.
  - A collapsible "Swagger documentation" section using the real `swagger-ui-react` (Authorize, environment selection, Try it out), with "Back to documents" and "Supporting documents" buttons.
  - The upload dialog state was lifted into `Document`, so both Upload buttons open the existing enhanced modal.
- Verified in headless Edge (1400 / 1024 / 390 widths, light and dark; screenshots in `Docs/screenshots/library-ux/`):
  - no nested scrollers and no horizontal overflow
  - selecting item 40 brings its heading into view; selecting near the top does not jump
  - the tab stays on Document when switching APIs
  - Swagger expands and collapses, and has Authorize and 6 operations
  - Supporting documents can be reached directly from the summary and from below Swagger
  - an external (Stratosure) user sees only the granted API, no upload and no repository documents
- `vite build` OK.

## API Library — dedicated API view + clean API names (2026-11-20, frontend only)
- Clicking an API opens a dedicated full-width view and no longer splits the screen with the list.
  - The view has a breadcrumb (`← API Library › BookingAPI`), the API header, a pinned tab bar with an "All APIs" button, and the existing tabs.
  - The URL is `?api=<id>`, so the browser Back button and Dashboard / global-search links work. Returning to the list restores its search and scroll position.
  - The active tab is kept between APIs.
  - The list is a full-width grid of compact cards (1 / 2 / 3 columns).
  - The split-pane resizer and its sticky logic were removed.
- Display names: `src/lib/apiName.js` `displayApiName()` drops `Coaction.` / `ProSight.` / `CoreAPI.` segments and normalises `Api` to `API`. Examples:
  - `Coaction.BookingApi` → `BookingAPI`
  - `ProSight.CoreAPI.Security` → `Security API`
  - `Partner.Orchestration.API` → `Partner Orchestration API`
- Display names are used in the Library (cards, header, breadcrumb, dialogs, confirmations, locked cards), the Swagger title, global search (labels and matching; results open the API directly), Dashboard, Usage, Settings and Access.
- Stored names, IDs, grants, usage logs and the downloaded OpenAPI are unchanged. Search matches both the old and the new names.
- Verified in the browser:
  - list → API → back restores the scroll position (y=1243) and the search
  - browser Back works; the Document tab is kept when switching
  - Swagger title shows "BookingAPI"; no nested scrollbars
  - no horizontal overflow at 390 / 1024 / 1400 px
- `vite build` OK.
- Removed the "Why only N samples?" button and its scan dialog from Examples → Repository samples / Request scenarios (user request). The "States covered" badge was also removed. The samples and request scenarios are unchanged.
- Dashboard: removed the "Published" and "Needs review" KPI tiles (Total APIs, Connected repos and Peak calls remain). Library: removed the lifecycle badge (Published / Draft / Discovered) from API cards and the API header. The Lifecycle filter and the Overview "Lifecycle" row are kept.

## API domains and owners for discovered APIs (2026-11-20, dev DB data update, user-approved)
- Evidence was gathered read-only from Azure DevOps: repository, README summary, and top commit authors (last 150 commits).
- Applied as `discovered_apis.curated.domain` and `curated.owner` (curated fields override discovery, so syncs do not overwrite them) for all 43 discovered APIs in one transaction.
- Previous values were backed up in `discovered_apis_curated_backup_20261120`, with audit entry `API_METADATA_CURATED`.
- New domains: Partner & Distribution, Platform Services, Finance & Billing, Demo / POC. Existing domains were reused where they fit.
- Owners are the top contributors, not formal owners. Confirm or replace them with team names.
- Result: no "Uncategorized" APIs. 58 APIs across 9 domains (Underwriting 13, Platform 10, Policy Admin 8, Claims 6, Partner 6, Risk 4, Finance 4, Demo/POC 4, Actuarial 3).
- Rollback: `UPDATE discovered_apis d SET curated = b.curated FROM discovered_apis_curated_backup_20261120 b WHERE b.id = d.id;`
- Production: not applied.

## Dashboard aligned with the domain and lifecycle changes (2026-11-20, frontend only)
- `src/pages/Dashboard.jsx`:
  - The lifecycle "Catalog health" donut (Published / Draft / Deprecated) is replaced by "APIs by domain" (9 domains with counts, centre shows the number of domains).
  - New KPI "Try it out ready", counting APIs with an approved environment (`tryable`).
  - The Total APIs tile shows the domain count.
  - "Discovered APIs to review" was removed from the Action center.
  - "Recently discovered APIs" shows Domain instead of the lifecycle status badge.
- Verified in the browser: 58 APIs, 9 domains, 1 Try it out ready (2%), no horizontal overflow, no console errors.
- "Consumer demand" now ranks domains by 30-day call volume. It used to rank owners, which mixed team owners (catalog APIs) with person owners (discovered APIs). `/api/dashboard` returns a new `topDomains` field (`backend/uiRoutes.js`); `topOwners` is kept. The Repository activity table scrolls inside a fixed height with a sticky header.

## Database rebuild scripts (2026-11-23, scripts only, nothing executed)
- Cause of the outage: PolicyODS now switches the app login `cs_esi_shrd_nonprod` to role `cs_esi_service` (`pg_db_role_setting role=cs_esi_service`, also on SHRD_STG, SHRD_STG_TRANS, BDX_staging). That role has no rights on the Workbench tables, so the backend stops at start-up with "permission denied for table apis".
- The catalog shows all 27 Workbench tables still exist with data (estimates: 43 discovered APIs, 86 environments, 492 audit rows, 6 users, 1 grant).
- New folder `database-rebuild/` (for manual execution in DBeaver):
  - `01_Create_Tables.sql`: 7 sequences, 27 tables, upgrade columns, 24 indexes, 9 FKs, owner guard. Access options are commented in section J: reset the role switch, or transfer ownership. Plain GRANTs are not enough because start-up runs ALTER TABLE. Reverse role membership is impossible (circular).
  - `02_Insert_Reference_Data.sql`: organizations coaction/stratosure, seed admin, dev personas, network policy.
  - `03_Restore_API_Data.sql`: 15 seed APIs generated from `src/data`, 40 ADO repository sources (verified project and default branch), BookingAPI Dev environment (original id). Part B, run after the first sync: domains/owners, contract review from the 11/20 backup table, localhost:5242 approval.
  - `04_Restore_Application_Data.sql`: Stratosure → BookingAPI grant, plus the list of unrecoverable data.
  - `05_Validate_Database.sql`: read-only checks.
  - `README.md`
- All scripts are additive and rerunnable (IF NOT EXISTS, ON CONFLICT DO NOTHING, NOT EXISTS, fill-only UPDATEs). No DROP/TRUNCATE/DELETE. No secrets. JDBC-safe (no jsonb `?` operator).
- Not restorable without an export: original user/source/environment ids, other users, 3 sources, other manual environments, access requests (~46), call logs (~36), audit log (~492), legacy mock data and class codes.
- `scripts/export-workbench-sql.mjs` (read-only full export) had its output path fixed, which created a stray `OneDrive%20…` folder; that folder was removed. Once access is restored, the export can capture the existing data with original IDs.

## Runtime auth modes + temporary no-sign-in IIS build (2026-11-24)
- Cause of the IIS 401: the production build had no sign-in path. Dev personas are dev-only, Okta wasn't configured, and nothing in the UI called the email-only login.
- `AUTH_MODE` = `okta` | `password` | `dev` | `open` (`backend/jwtAuth.js` `authMode()`). Unset keeps the legacy rule: DISABLE_OKTA=true → dev, otherwise okta. `assertAuthReady()` validates the mode at start-up. Tokens carry `amr`, and a token is only accepted in its own mode.
- **open** (deployed now on non-prod IIS): no sign-in. Every request acts as `AUTH_OPEN_EMAIL`. Writes are allowed only with `AUTH_OPEN_WRITES=true`. CSRF is skipped. Role/org checks are unchanged (they apply to that user).
- **password** (built, NOT yet tested end-to-end, migration not run):
  - scrypt hashes; table `workbench_user_credentials` (`backend/migrations/2026-11-24-password-sign-in.sql`).
  - Exact email match; generic errors; 5-failure lockout; per-IP (30) and per-account (10) limits per 15 min.
  - Forced change of the temporary password; sessions 8h with a 12h hard cap; revoked on password change.
  - CSRF double-submit (`backend/csrf.js`); HTTPS required in production (X-ARR-SSL / X-Forwarded-Proto).
  - Provisioning: `scripts/workbench-password.mjs`. Test: `scripts/test-password-auth.mjs`.
- Email-only `/api/auth/local/login` removed; `findActiveUser` and the seed-admin lookup use exact `lower(email)=lower($1)` matching instead of ILIKE.
- `DOCUMENT_SCAN_REQUIRED=false` turns off the production malware-scan block on document downloads (no scanner exists yet).
- Frontend:
  - `AuthGate.jsx`: sign-in and change-password screens, used in password mode only.
  - Account menu (sign out / change password).
  - CSRF header in `client.js`.
  - Okta redirect + token capture in `main.jsx`.
  - Dashboard no longer crashes when its data is briefly missing.
- Deployment zip `Downloads/coaction-developer-workbench-full-nosignin-20261124-1504.zip`:
  - Its `ecosystem.config.cjs` sets open mode as dvudattu@ (ADMIN), with writes and document downloads enabled.
  - Password sign-in files are excluded.
  - The repo's own `ecosystem.config.cjs` is unchanged.
- Verified locally in production + open mode: all 7 pages load as admin; a write passes authorization (rejected only by validation, no DB write).
- Persona switching on the no-sign-in site (`AUTH_OPEN_PERSONAS=true`):
  - The avatar menu switches between Admin, Coaction Employee and external organizations; with no persona chosen, requests act as `AUTH_OPEN_EMAIL`.
  - `/api/auth/config` reports `personas`, and the production UI shows the switcher only when it is true.
  - Verified in the production build: Employee sees 58 APIs and the dashboard; Stratosure sees only BookingAPI and is redirected away from the dashboard (403).
  - Zip: `Downloads/coaction-developer-workbench-personas-20261124-1539.zip`.

## Non-prod demo mode replaces open mode (2026-11-24)
- `AUTH_MODE=open` (anonymous admin) is removed.
- `AUTH_MODE=demo` (`backend/demo.js`):
  - Demo administrators sign in at `/api/auth/demo/login`. Credentials are scrypt hashes in `DEMO_ADMINS` (env, no table), generated by `scripts/demo-admin.mjs`.
  - The account must also be an active Coaction ADMIN.
  - Sign-in is protected by the existing CSRF check, rate limits, generic errors and HTTPS-by-default.
- Profiles (existing users only):
  - Coaction Administrator: the demo admin's own account.
  - Coaction Developer: `DEMO_DEVELOPER_EMAIL`, default dev.employee.
  - Stratosure Developer: the active EXTERNAL_DEVELOPER in `DEMO_EXTERNAL_ORG`.
- Switching:
  - Uses the existing `/api/auth/dev/persona` and `PersonaMenu`, with a fixed Stratosure item and Sign out.
  - Allowed only from a demo session. Each switch issues a new per-browser JWT (`amr: demo`, `demo_admin`, original `auth_time`); a full reload clears cached data and the assistant.
- Permissions come from the selected user's role and organization through the unchanged authorization middleware. A token stops working once its `demo_admin` leaves `DEMO_ADMINS`.
- Guard: refuses to start unless `WORKBENCH_ENV` is nonprod/dev/test/qa/uat. Off unless `AUTH_MODE=demo`.
- UI: "Non-prod demo" badge in the header; the sign-in screen is reused.
- Test `scripts/test-demo-mode.mjs` (no DB writes): all checks pass against the local backend and against the backend started from the staged zip. All three profiles were also verified in the browser on the production build.
- IIS hardening:
  - `public/web.config` gives `dist/web.config`, with `<remove>` before each mimeMap.
  - `deploy-iis.ps1` covers permissions, site physical path, ARR proxy, `CATALOG_DIR`, `DEMO_ADMINS` creation, PM2 restart and the checks.
- Zip: `Downloads/coaction-developer-workbench-demo-20261124-1702.zip`. It bundles 8 backend packages in `node_modules`, and leaves out `server/` and `.env`.
- Open showcase (2026-11-24, user request: no sign-in for demos):
  - `DEMO_OPEN=true` on top of `AUTH_MODE=demo` (same non-prod guard).
  - Visitors without a session act as `DEMO_OPEN_ADMIN` (an active Coaction ADMIN), and anyone can switch between the three profiles.
  - Read-only unless `DEMO_ALLOW_WRITES=true`; assistant, Try it out and download logging stay allowed.
  - Config adds `showcase`/`readOnly`; the UI hides the sign-in screen and Sign out, and the badge reads "Non-prod demo · read-only".
  - `requireAuth` reuses `req.principal`. `deploy-iis.ps1` skips `DEMO_ADMINS` in showcase.
  - Test `scripts/test-showcase.mjs` (no DB writes) passes locally and against the staged zip; the browser check passed on the production build.
  - Zip: `Downloads/coaction-developer-workbench-showcase-20261124-1740.zip`.

## Recovery of Dec 4 work overwritten on Dec 7 (2026-12-08)
- What happened: on 12/07 at 11:29:31, eight files were saved back to their 11/24 content in the same second:
  - `Dashboard.jsx`, `App.jsx`, `client.js`, `server.js`, `authz.js`, `web.config`, `deploy-iis.ps1`, this file.
  - That undid the Dec 4 edits in those files: the dashboard redesign and the workflow / integration-guide wiring. The other Dec 4 files were untouched.
- Restored, with the source of each:
  - `backend/server.js`, `backend/authz.js`, `web.config`, `deploy-iis.ps1`: from `Downloads/Dev.zip` (Dec 4 package). The Dec 4 copies are supersets of the 11/24 versions. Pre-restore copies: `Downloads/workbench-before-dec4-restore-20261208-1511/`.
  - `src/pages/Dashboard.jsx`: rebuilt to match the Dec 4 build in `Dev.zip`. Layout: header, KPIs, Traffic quality + APIs by domain, full-width Consumer demand; Documentation readiness, Action center, Recently discovered APIs and Repository activity are removed.
  - `src/api/client.js`: `integrationGuide` and `guidedCall` re-added to match the Dec 4 build.
- Smart AI search bar (header, `src/App.jsx`), also lost on 12/07, rebuilt from the Dec 4 build:
  - "Search or ask anything about APIs…" with a Ctrl K hint.
  - On focus: suggested questions (scoped to the open API and tab via `useApiView`) plus "Open API Assistant".
  - Typed text: grouped results (APIs / Categories / Pages / Trace / Search). Question-like input puts "Ask API Assistant" first and shows an inline answer "From the API catalog" with source chips.
  - Mobile: an assistant button replaces the hidden search.
  - `client.assistantStarters(specId, tab)` passes the context again. The logic in `lib/search/intent.js`, `lib/apiView.js` and `Assistant.jsx` was intact.
- `App.jsx` matches the Dec 4 build (same routes, nav and header). No DB changes: the workflow tables already existed.
- Not recoverable from the package: this file's Dec 4 entries (`Dev.zip` has no docs).

## Pushed to GitHub (2026-12-08)
- Commit `cadb5fc` on `main` at `origin` (`divyamrutha-2001/Coaction_Dev`), on top of `c77c9e6`. 108 files.
- Secret scan before the push: no `.env` values are in the commit; `.env` and `.env.backup-*` are gitignored.
- `catalog/` is a nested repo (gitlink pointing at `280b2c7`). Its local spec edits are not part of this push.

## IIS review fixes (2026-12-09)
- Removed the "Non-prod demo" header badge.
- Usage & KPIs: added "All time" and made it the default (7/30/90 days remain). `/api/usage?range=all` has no date filter.
- Azure DevOps README template text ("TODO: Give a short introduction…") is no longer used as a description:
  - Filtered at read time for the description, document excerpts and the generated draft spec (`isReadmeTemplate` / `withoutReadmeTemplate` in `catalog.js`).
  - `readmeExcerpt` skips it on future discovery runs.
  - APIs whose README is only the template now show "No description in the specification or repository."
- `deploy-iis.ps1`: clears a `CATALOG_DIR` that has no OpenAPI specs (not only a missing one) and reports the bundled spec count. IIS showed 0 tags and no examples because the 15 catalog specs weren't found.
- Unchanged, by design: Try it out stays off for unreviewed source-generated contracts. There is no UI action to review one yet; only the API `POST /api/catalog/:id/external-approval` exists.
- Package: `Downloads/coaction-developer-workbench-nonprod-20261209-1233.zip`.

## Try it out without contract review (2026-12-09)
- Try it out no longer requires a reviewed contract. An official spec or a valid source-generated draft is enough (`contractCallable` in `environments.js`, used by `tryIt.js`).
- UI and assistant messages updated. The "Contract needs review" badge now reads "Generated contract".
- External visibility of generated APIs still requires the approved contract (unchanged).
- Still required: an approved, enabled, reachable environment.
  - Locally, 43 of 44 generated APIs have none.
  - Of 89 discovered URLs, 83 are developer `localhost` ports from launch settings (connection refused) and 3 are blocked by the network policy.
  - Real non-prod base URLs must be added in Configuration → API environments.
- `scripts/test-onboarding.mjs` updated: it now expects generated contracts to be runnable without review.
- 2026-12-09, user approved: added `https://api-dev.prosight.net` as the "Development" environment for the 43 generated APIs that lacked one.
  - Added through `POST /api/api-environments` (43 rows in `api_environments`), the same way BookingAPI's was added. All were auto-approved by the network policy.
  - All 44 generated APIs are now Try it out ready.
  - The gateway answers HTTP 503 (seen on the Billing healthcheck and on BookingAPI's original check), so calls go through but the upstream doesn't serve them yet.
- Same day, user approved: added the same environment to the 15 catalog-file APIs (15 more `api_environments` rows). All 59 APIs are now Try it out ready.

## API Library pagination (2026-12-09)
- "Show more" replaced with numbered pagination: 24 per page, previous/next and page numbers, with an ellipsis when there are many pages, plus "Showing X–Y of N".
- Filters and search reset to page 1. Changing page scrolls to the top.

## Completed
- Dashboard restored to Control Tower layout; Peak calls heartbeat sparkline with hover; dark-mode chips.
- Upload page aligned to app styling (PageHeader, card, step tiles).
- Policy Trace: time range select, filters with counts (incl. Retries), vertical day-grouped timeline.
- Deploy zip must include `backend/`, `catalog/`, `src/data/apis.js`, `src/data/samplePayloads.js`.

## Pending
- Nonprod IIS port 7073 has no HTTPS binding (blocks Okta; infra task, not code).
- Upload "Save draft" button disabled (not implemented).

## Decisions
- Theme via CSS variables + Tailwind `@theme inline`; use `dark:` variants for tinted chips.
- `server/dist/server.mjs` is stale and unused; PM2 runs `backend/server.js`.
