// Organization-based authorization. Deny by default: every /api route must be listed in POLICY.
import jwt from 'jsonwebtoken'
import { authMode, getJwtSecret, readToken, tokenMethodAllowed } from './jwtAuth.js'
import { listCatalogApis } from './catalog.js'
import { activeDemoAdmin, isDemoAdmin, showcaseAdminEmail, showcaseBlocks, showcaseMode } from './demo.js'

export const localDevPersonas = () => process.env.NODE_ENV === 'development' && authMode() === 'dev'
// Local dev personas, or the signed-in non-prod demo (AUTH_MODE=demo).
export const devPersonasEnabled = () => localDevPersonas() || authMode() === 'demo'

// Dev-only test identities. Seeded only when localDevPersonas().
export const DEV_PERSONAS = {
  admin: () => process.env.SEED_ADMIN_EMAIL || 'divya.m@coactionspecialty.com',
  employee: () => 'dev.employee@coactionspecialty.com',
  unassigned: () => 'dev.unassigned@unassigned.invalid',
}

// Dev-only external preview identity, one per organization; created on first use.
export const devExternalEmail = (orgId) => `dev.external+${orgId}@external.invalid`

// Generated source-derived drafts are unverified and stay internal unless an admin approved a pinned version for external use.
export const externallyEligible = (item) => Boolean(item) && (item.discovery?.kind !== 'draft' || Boolean(item.discovery?.externalApproval))

const RANK = { public: 0, external: 1, internal: 2, admin: 3 }

// First match wins. `authenticated` = any valid session, even without access; `external` = any user with access (handlers filter by organization);
// `configure` = administrators and internal users with the API Configurator role (repositories and API environments only).
const POLICY = [
  ['GET', /^\/api\/health$/, 'public'],
  ['GET', /^\/api\/auth\/okta\/(config|login|callback)$/, 'public'],
  ['GET', /^\/api\/auth\/(config|csrf)$/, 'public'],
  ['POST', /^\/api\/auth\/(refresh-token|password\/login|demo\/login|logout|dev\/persona)$/, 'public'],
  ['GET', /^\/api\/auth\/dev\/personas$/, 'public'],
  ['GET', /^\/api\/auth\/me$/, 'authenticated'],
  ['POST', /^\/api\/auth\/password\/change$/, 'authenticated'],

  ['POST', /^\/api\/access-requests\/\d+\/(approve|reject)$/, 'admin'],
  ['POST', /^\/api\/access-requests\/\d+\/cancel$/, 'external'],
  ['GET', /^\/api\/access-requests$/, 'external'],
  ['POST', /^\/api\/access-requests$/, 'external'],
  ['GET', /^\/api\/audit-log$/, 'admin'],

  ['GET', /^\/api\/catalog\/export\/(postman|openapi)$/, 'internal'],
  ['GET', /^\/api\/catalog\/source$/, 'internal'],
  ['POST', /^\/api\/catalog\/sync$/, 'admin'],

  ['GET', /^\/api\/apis$/, 'external'],
  ['*', /^\/api\/try\/[^/]+\/[^/]+\/.*$/, 'external'],
  ['GET', /^\/api\/apis\/[^/]+\/usage$/, 'internal'],
  ['GET', /^\/api\/available-apis$/, 'external'],
  ['GET', /^\/api\/tags$/, 'external'],
  ['GET', /^\/api\/assistant\/starters$/, 'external'],
  ['POST', /^\/api\/assistant(\/request-help)?$/, 'external'],
  ['POST', /^\/api\/catalog\/[^/]+\/review\/approve$/, 'admin'],
  ['*', /^\/api\/catalog\/[^/]+\/external-approval$/, 'configure'],
  ['GET', /^\/api\/catalog\/[^/]+\/(openapi-draft|source-file)$/, 'internal'],
  ['GET', /^\/api\/catalog\/[^/]+\/(openapi|postman)$/, 'external'],
  ['GET', /^\/api\/apis\/[^/]+\/documents$/, 'external'],
  // Scoped in the handler: only APIs visible to the caller; repository documents are read for internal callers only.
  ['GET', /^\/api\/apis\/[^/]+\/integration-guide$/, 'external'],
  // Workflow dependencies: confirm/correct and the operation picker are for administrators and API configurators;
  // version history is internal. Every handler re-scopes to APIs visible to the caller.
  ['GET', /^\/api\/apis\/[^/]+\/workflow\/operations$/, 'configure'],
  ['POST', /^\/api\/apis\/[^/]+\/workflow\/confirmations$/, 'configure'],
  ['DELETE', /^\/api\/apis\/[^/]+\/workflow\/confirmations\/\d+$/, 'configure'],
  ['GET', /^\/api\/apis\/[^/]+\/workflow\/versions$/, 'internal'],
  ['POST', /^\/api\/apis\/[^/]+\/documents$/, 'internal'],
  ['GET', /^\/api\/documents\/\d+\/(download|preview)$/, 'external'],
  ['DELETE', /^\/api\/documents\/\d+$/, 'admin'],
  ['*', /^\/api\/documents\/\d+\/shares\/[^/]+$/, 'admin'],

  ['GET', /^\/api\/dashboard$/, 'internal'],
  ['GET', /^\/api\/usage(\/(summary|timeseries|top-consumers))?$/, 'internal'],
  ['GET', /^\/api\/downloads$/, 'internal'],
  ['POST', /^\/api\/downloads$/, 'internal'],
  ['GET', /^\/api\/traces(\/[^/]+)?$/, 'internal'],
  ['GET', /^\/api\/access$/, 'internal'],
  ['POST', /^\/api\/access\/(users|requests)\/[^/]+\/(status|decision)$/, 'admin'],
  ['GET', /^\/api\/catalog-sources$/, 'internal'],
  ['DELETE', /^\/api\/catalog-sources\/[^/]+$/, 'admin'],
  ['*', /^\/api\/catalog-sources(\/.*)?$/, 'configure'],
  ['GET', /^\/api\/api-environments$/, 'internal'],
  ['POST', /^\/api\/api-environments\/import-env$/, 'admin'],
  ['*', /^\/api\/api-environments(\/.*)?$/, 'configure'],
  ['GET', /^\/api\/settings\/network-policy$/, 'internal'],
  ['PUT', /^\/api\/settings\/network-policy$/, 'admin'],
  ['*', /^\/api\/organizations(\/.*)?$/, 'admin'],
  ['*', /^\/api\/workbench-users(\/\d+)?$/, 'admin'],
]

export function requiredLevel(method, path) {
  const rule = POLICY.find(([m, pattern]) => (m === '*' || m === method) && pattern.test(path))
  return rule ? rule[2] : null
}

// internal org + ADMIN → admin; internal org + VIEWER/CONFIGURATOR → internal; external org + EXTERNAL_DEVELOPER → external; else none.
export function levelFor(role, orgType) {
  if (orgType === 'internal' && role === 'ADMIN') return 'admin'
  if (orgType === 'internal' && (role === 'VIEWER' || role === 'CONFIGURATOR')) return 'internal'
  if (orgType === 'external' && role === 'EXTERNAL_DEVELOPER') return 'external'
  return null
}

export function allows(level, required, canConfigure = false) {
  if (required === 'public') return true
  if (required === 'configure') return Boolean(canConfigure)
  if (!level || !required) return false
  return RANK[level] >= RANK[required]
}

function sessionClaims(req) {
  const token = readToken(req)
  if (!token) return null
  let decoded
  try {
    decoded = jwt.verify(token, getJwtSecret())
  } catch {
    return null
  }
  if (!tokenMethodAllowed(decoded.amr)) return null
  // Removing someone from DEMO_ADMINS ends their demo sessions, whichever profile they were using.
  if (decoded.amr === 'demo' && !isDemoAdmin(decoded.demo_admin)) return null
  return decoded
}

async function loadPrincipal(query, req) {
  let decoded = sessionClaims(req)
  if (!decoded && showcaseMode()) {
    // Open showcase: a visitor without a chosen profile is the showcase administrator.
    const admin = await activeDemoAdmin(query, showcaseAdminEmail())
    if (admin) decoded = { user_id: admin.id, amr: 'demo', demo_admin: admin.email }
  }
  if (!decoded) return null
  const { rows } = await query(
    `SELECT u.id, u.email, u.display_name, u.role, u.organization_id, o.name AS org_name, o.type AS org_type, o.is_active AS org_active
     FROM workbench_users u LEFT JOIN organizations o ON o.id = u.organization_id
     WHERE u.id = $1 AND u.is_active = true`,
    [decoded.user_id],
  )
  const user = rows[0]
  if (!user) return null
  let mustChangePassword = false
  if (decoded.amr === 'pwd') {
    // Resetting or removing a password ends every session issued under the old one.
    const credential = (await query('SELECT must_change_password, password_updated_at FROM workbench_user_credentials WHERE user_id = $1', [user.id])).rows[0]
    if (!credential || new Date(credential.password_updated_at).getTime() !== decoded.pv) return null
    mustChangePassword = credential.must_change_password
  }
  const level = user.org_active === false ? null : levelFor(user.role, user.org_type)
  return {
    userId: user.id,
    email: user.email,
    name: user.display_name || user.email,
    role: user.role,
    orgId: user.organization_id,
    orgName: user.org_name,
    orgType: user.org_type,
    orgActive: user.org_active !== false,
    // Checked on every request, so deactivating an organization also cuts off existing sessions.
    level,
    canConfigure: level === 'admin' || (level === 'internal' && user.role === 'CONFIGURATOR'),
    authMethod: decoded.amr || null,
    mustChangePassword,
  }
}

// While a temporary password is unchanged, the session can only identify itself and set a new password.
const PASSWORD_CHANGE_PATHS = new Set(['/api/auth/me', '/api/auth/password/change'])

export function authorize(query) {
  return async (req, res, next) => {
    try {
      const path = `${req.baseUrl}${req.path}`.replace(/\/+$/, '') || '/'
      const required = requiredLevel(req.method, path)
      if (!required) return res.status(403).json({ message: 'Access denied.' })
      if (required === 'public') return next()
      if (showcaseBlocks(req.method, path)) return res.status(403).json({ message: 'This showcase is read-only. Changes are disabled.' })
      const principal = await loadPrincipal(query, req)
      if (!principal) return res.status(401).json({ message: 'Authentication required' })
      if (principal.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(path)) return res.status(403).json({ message: 'Change your temporary password to continue.', code: 'PASSWORD_CHANGE_REQUIRED' })
      if (required !== 'authenticated' && !allows(principal.level, required, principal.canConfigure)) return res.status(403).json({ message: 'You do not have access to this feature.' })
      req.principal = principal
      next()
    } catch (error) {
      next(error)
    }
  }
}

// null = every API (internal users); otherwise the set of spec ids granted to the caller's organization.
export async function visibleSpecIds(query, principal, catalog = null) {
  if (principal?.level === 'admin' || principal?.level === 'internal') return null
  if (principal?.level !== 'external') return new Set()
  const { rows } = await query('SELECT spec_id FROM api_access_grants WHERE organization_id = $1', [principal.orgId])
  const eligible = new Set((catalog || await listCatalogApis()).filter(externallyEligible).map((item) => item.id))
  return new Set(rows.map((row) => row.spec_id).filter((id) => eligible.has(id)))
}

export async function visibleApis(query, principal, apis) {
  const ids = await visibleSpecIds(query, principal, apis)
  return ids ? apis.filter((item) => ids.has(item.id)) : apis
}

// 404 rather than 403 so external callers can't probe which internal APIs exist.
export async function assertSpecVisible(query, principal, specId) {
  const ids = await visibleSpecIds(query, principal)
  if (ids && !ids.has(String(specId || ''))) {
    const error = new Error('API not found.')
    error.status = 404
    error.expose = true
    throw error
  }
}

export async function ensureOrganizationSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('internal', 'external')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await query(`INSERT INTO organizations (id, name, type) VALUES ('coaction', 'Coaction', 'internal') ON CONFLICT (id) DO NOTHING`)
  await query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true, ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ')
  await query(`ALTER TABLE workbench_users ADD COLUMN IF NOT EXISTS organization_id TEXT NOT NULL DEFAULT 'coaction' REFERENCES organizations(id)`)
  // New sign-ins start unassigned (no access) until an admin places them in an organization.
  await query('ALTER TABLE workbench_users ALTER COLUMN organization_id DROP DEFAULT, ALTER COLUMN organization_id DROP NOT NULL')
  await query(`UPDATE workbench_users SET organization_id = 'coaction' WHERE lower(email) = lower($1) AND organization_id IS NULL`, [DEV_PERSONAS.admin()])
  await query(`
    CREATE TABLE IF NOT EXISTS workbench_audit_log (
      id SERIAL PRIMARY KEY,
      occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      actor_email TEXT,
      action TEXT NOT NULL,
      organization_id TEXT,
      target_type TEXT,
      target_id TEXT,
      details JSONB NOT NULL DEFAULT '{}'::jsonb
    )
  `)
  await query(`
    CREATE TABLE IF NOT EXISTS api_access_grants (
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      spec_id TEXT NOT NULL,
      granted_by TEXT,
      granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (organization_id, spec_id)
    )
  `)
  // No row = internal only. A row lists the API to that organization by its approved public name/summary only.
  await query(`
    CREATE TABLE IF NOT EXISTS api_discoverability (
      organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      spec_id TEXT NOT NULL,
      public_name TEXT NOT NULL,
      public_summary TEXT,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ,
      PRIMARY KEY (organization_id, spec_id)
    )
  `)
  if (localDevPersonas()) {
    await query(
      `INSERT INTO workbench_users (email, display_name, role, is_active, sso_provider, organization_id)
       VALUES ($1, 'Dev Coaction Employee', 'VIEWER', true, 'dev', 'coaction'),
              ($2, 'Dev Unassigned User', 'UNASSIGNED', true, 'dev', NULL)
       ON CONFLICT (email) DO NOTHING`,
      [DEV_PERSONAS.employee(), DEV_PERSONAS.unassigned()],
    )
  }
  console.log('✓ Ensured organizations / api_access_grants / audit log')
}

export async function recordAudit(q, { actor, action, orgId = null, targetType = null, targetId = null, details = {} }) {
  await q(
    `INSERT INTO workbench_audit_log (actor_email, action, organization_id, target_type, target_id, details)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [actor, action, orgId, targetType, targetId == null ? null : String(targetId), JSON.stringify(details)],
  )
}

function grantError(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

// Shared by the admin grant endpoint and request approval. `q` may be a transaction-bound query.
export async function grantApi(q, { orgId, specId, actor, requestId = null }) {
  const org = await q('SELECT type FROM organizations WHERE id = $1', [orgId])
  if (!org.rows[0]) throw grantError(404, 'Organization not found.')
  if (org.rows[0].type !== 'external') throw grantError(400, 'Grants only apply to external organizations.')
  const item = (await listCatalogApis()).find((entry) => entry.id === specId)
  if (!item) throw grantError(400, 'API not found in the catalog.')
  if (!externallyEligible(item)) throw grantError(400, 'Generated APIs need a reviewed contract before external access.')
  await q(
    `INSERT INTO api_access_grants (organization_id, spec_id, granted_by) VALUES ($1, $2, $3)
     ON CONFLICT (organization_id, spec_id) DO NOTHING`,
    [orgId, specId, actor],
  )
  await recordAudit(q, { actor, action: 'GRANT_CREATED', orgId, targetType: 'api', targetId: specId, details: requestId ? { requestId } : {} })
}

export async function revokeApi(q, { orgId, specId, actor }) {
  const { rowCount } = await q('DELETE FROM api_access_grants WHERE organization_id = $1 AND spec_id = $2', [orgId, specId])
  if (rowCount) await recordAudit(q, { actor, action: 'GRANT_REVOKED', orgId, targetType: 'api', targetId: specId })
  return rowCount > 0
}

// Admin-only grant management; organization CRUD and listing live in organizations.js.
export function registerOrganizationRoutes(app, { query, transaction }) {
  app.put('/api/organizations/:orgId/grants/:specId', async (req, res, next) => {
    try {
      await transaction((q) => grantApi(q, { orgId: req.params.orgId, specId: req.params.specId, actor: req.principal.email }))
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/organizations/:orgId/grants/:specId', async (req, res, next) => {
    try {
      await transaction((q) => revokeApi(q, { orgId: req.params.orgId, specId: req.params.specId, actor: req.principal.email }))
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/audit-log', async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 50, 1), 200)
      const { rows } = await query('SELECT * FROM workbench_audit_log ORDER BY id DESC LIMIT $1', [limit])
      res.json(rows)
    } catch (error) {
      next(error)
    }
  })
}
