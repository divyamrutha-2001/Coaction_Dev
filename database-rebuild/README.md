# Developer Workbench — database rebuild scripts

Target: **Amazon Aurora PostgreSQL 16**, cluster `aurora-serverless-ods-policy-postgres-cluster-dev` (10.191.4.18), database **`PolicyODS`**, schema **`public`**.
Run manually in **DBeaver**, in the order below. The scripts contain no passwords or secrets.

## Read first: the data is probably still there

A read-only check of the system catalog on **2026-11-23** showed that every Workbench table still exists. They are owned by `cs_esi_shrd_nonprod` and still contain rows (estimates: 43 discovered APIs, 86 API environments, 492 audit entries, 6 users, 1 access grant).

What changed in the organization-wide update is the **login role**. PolicyODS now switches the application login `cs_esi_shrd_nonprod` to role `cs_esi_service` (`pg_db_role_setting`: `role=cs_esi_service`). That role has no rights on the Workbench tables, so the backend fails at start-up with `permission denied for table apis`.

**Recommended order of actions**

1. **Restore access** using one of the options in `01_Create_Tables.sql` section J (commented out; DBA decision):
   - **Option 1 (recommended):** `ALTER ROLE cs_esi_shrd_nonprod IN DATABASE "PolicyODS" RESET role;`
   - **Option 2:** transfer ownership of the 27 Workbench tables and 7 sequences to `cs_esi_service`.
   - Plain `GRANT SELECT/INSERT/UPDATE/DELETE` is **not enough**. The backend runs `ALTER TABLE … ADD COLUMN IF NOT EXISTS` at start-up, which requires owner rights.
   - `GRANT cs_esi_shrd_nonprod TO cs_esi_service` is **not possible**, because the roles are already members the other way round (circular membership).
2. **Optional but recommended:** export the existing data before running anything else:
   - `node scripts/export-workbench-sql.mjs` (read-only) writes `database/workbench-schema.sql` and `database/export/workbench-data.sql`.
   - This keeps original IDs, users, history and documents.
   - The export needs the access from step 1. Keep the data file out of source control: it contains internal users and the audit log.
3. **Run 01 → 05.** Every script is additive and skips anything that already exists, so it is safe on the intact database. It only fills in what is missing.

## Files and execution order

| # | File | Purpose | Run as | Re-runnable |
|---|------|---------|--------|-------------|
| 1 | `01_Create_Tables.sql` | 7 sequences, 27 tables, columns, checks, 24 indexes, 9 foreign keys. Section J (access) is commented out. | `cs_esi_shrd_nonprod` after `RESET ROLE;`, or a DBA | Yes |
| 2 | `02_Insert_Reference_Data.sql` | Organizations, seed admin and dev personas, network policy | same | Yes |
| 3 | `03_Restore_API_Data.sql` | 15 catalog APIs, 40 repository sources, BookingAPI Dev environment. **Run again after the first sync** (Part B: domains/owners, contract review, env approval). | same | Yes |
| 4 | `04_Restore_Application_Data.sql` | Stratosure → BookingAPI access grant, plus the list of data that is not restorable | same | Yes |
| 5 | `05_Validate_Database.sql` | Read-only checks (READ ONLY transaction, ends in ROLLBACK) | same | Yes |

**How to run in DBeaver**
1. Open each file.
2. Use **Execute SQL Script (Alt+X)**, not "Execute statement".
3. Each script runs in its own `BEGIN … COMMIT`, so a failure rolls the whole file back.

`01` starts with a guard that stops with a clear message if the session cannot alter the Workbench tables. Typically that means you logged in as `cs_esi_shrd_nonprod` without running `RESET ROLE;` first.

**Complete sequence**

1. `01` → `02` → `03` → `04` → `05`. In section 3 of `05`, results marked "AFTER SYNC" are expected at this point.
2. Start the application (`npm run dev:full`). The scheduler syncs all repository sources automatically.
3. When **Dashboard → Repository activity** shows the sources synced, run `03` again (Part B), then run `05` again.

## Expected results

| Check (`05`) | Expected |
|---|---|
| Workbench tables / upgraded columns / FKs / indexes / sequences | PASS (27 / 22 / 9 / 24 / 7) |
| Organizations `coaction` (internal), `stratosure` (external) | PASS |
| Seed admin `dvudattu@coactionspecialty.com` = ADMIN in `coaction` | PASS |
| `networkPolicy` setting | PASS |
| Catalog APIs | **exactly 15**. The backend deletes and re-seeds `apis` and `downloads` if the count differs. |
| Repository sources | ≥ 40, with 0 duplicates |
| BookingAPI Development environment (`https://api-dev.prosight.net`) | PASS |
| Stratosure → BookingAPI grant | PASS |
| After the first sync + second run of `03` | 43 discovered APIs, 43 with a domain, BookingAPI contract reviewed |
| Role switch / table owners | PASS once section J is applied |

On an **intact** database (the current situation), `01`–`04` change nothing or almost nothing. The ON CONFLICT and NOT EXISTS guards skip all existing rows.

## Data sources (nothing invented)

| Data | Source |
|---|---|
| Table structure | Live PolicyODS system catalog (2026-11-23), cross-checked with every `ensure*Schema` function in `backend/` and `backend/migrations/*.sql` |
| 15 catalog APIs | `src/data/apis.js` + `src/data/samplePayloads.js`, same transformation as `backend/server.js` `seedDatabase()` |
| Organizations, admin, dev personas | `backend/authz.js`, `backend/auth.js`, `.env` `SEED_ADMIN_EMAIL`, `IMPLEMENTATION_STATUS.md` |
| 40 repository sources | Azure DevOps, read-only: project + default branch of each repository that produced a discovered API. Settings as used by the Configuration UI. |
| BookingAPI Development environment | Full row read from the database on 2026-11-19 (original id kept) |
| Domains / owners for 43 APIs | Values applied with approval on 2026-11-20 (`IMPLEMENTATION_STATUS.md`) |
| BookingAPI contract review | Backup table `discovered_apis_curated_backup_20261120`, if it still exists |
| Network policy, localhost:5242 approval | Configuration UI on 2026-11-19 (**verify** allowed ports: `80, 443` vs `443`) |
| Stratosure → BookingAPI grant | `IMPLEMENTATION_STATUS.md` (granted_by / granted_at not recorded) |

## Missing or unrecoverable data (needs an export or snapshot, or manual re-entry)

| Item | Approx. rows | Impact | Manual recovery |
|---|---|---|---|
| Original IDs of users, catalog sources, environments | — | New IDs are assigned; spec IDs (`coaction-booking-api`, …) are deterministic and unchanged | Use the export (step 2) to keep the originals |
| Real users other than the seed admin | ~6 total | They return as UNASSIGNED on next Okta sign-in | Admin re-assigns organization/role in Configuration → User access |
| 3 of 43 repository sources | 3 | One was "Binding Authority API" (a duplicate source on `Binding Authority Api` that found 0 APIs); 2 unknown | Re-add in Configuration if needed |
| Manually added environments other than BookingAPI Dev | unknown | Try it out targets missing | Re-add in Configuration → API environments |
| BookingAPI contract review | 1 | Try it out off; Stratosure cannot see BookingAPI | Re-approve: API Library → BookingAPI → Access → Contract review → **Mark contract reviewed** |
| Access requests | ~46 | History only (mostly automated-test rows) | Export only |
| API call logs | ~36 | Usage & KPIs / Dashboard charts start empty | Export only |
| Audit log | ~492 | Audit history | Export only |
| Grant author/time | 1 | `granted_by` empty, `granted_at` = load time | Fill in manually if known |
| `workbench_class_codes` and legacy mock tables (`workbench_submissions`, quotes, policies, claims…) | unknown | None. These are only used by the retired `/api/v1` mock routes (HTTP 410) | Load script not in the repository |
| Supporting documents | ~0 | None (no documents were stored) | — |

## Scope and safety

- **Touched:** only the 27 Workbench tables and 7 Workbench sequences in `public`.
- **Not touched:** `dc_defaults_perils`, `nexus_perils_defaults` (another project, same owner role), `discovered_apis_curated_backup_20261120` (kept as a backup), and anything outside `public`.
- **No destructive statements:** no `DROP`, `TRUNCATE` or `DELETE`. The only `UPDATE`s fill values that are still empty.
- **Database connections:** no changes. `.env` and the application code are unchanged.
- **Foreign keys:** the application connection runs with `session_replication_role = replica`, so FKs are not enforced for app writes. The backend deletes child rows itself. In a normal DBeaver session FKs are enforced, which is why `02` (organizations) must run before `04` (grants).
