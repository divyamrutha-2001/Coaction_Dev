// Organization administration (admin only), user assignment, and the external "Available APIs" list.
// Organization membership always comes from the authenticated principal; client-supplied org ids are only admin targets.
import { externallyEligible, grantApi, recordAudit, revokeApi } from './authz.js'
import { listCatalogApis } from './catalog.js'

const ROLES_BY_TYPE = { internal: ['ADMIN', 'CONFIGURATOR', 'VIEWER'], external: ['EXTERNAL_DEVELOPER'] }
const API_STATES = ['internal', 'discoverable', 'granted']

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

function text(value, field, max, required = true) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed && required) throw fail(400, `${field} is required.`)
  if (trimmed.length > max) throw fail(400, `${field} must be ${max} characters or fewer.`)
  return trimmed || null
}

async function externalOrg(q, orgId, lock = false) {
  const { rows } = await q(`SELECT * FROM organizations WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [orgId])
  if (!rows[0]) throw fail(404, 'Organization not found.')
  if (rows[0].type !== 'external') throw fail(400, 'Only external organizations can be managed here.')
  return rows[0]
}

function slugFor(name) {
  return name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'org'
}

export function registerOrganizationAdminRoutes(app, { query, transaction }) {
  app.get('/api/organizations', async (_req, res, next) => {
    try {
      const [orgs, grants, listed, users, pending] = await Promise.all([
        query('SELECT id, name, type, is_active, created_at, updated_at FROM organizations ORDER BY type, lower(name)'),
        query('SELECT organization_id, spec_id, granted_by, granted_at FROM api_access_grants ORDER BY granted_at'),
        query('SELECT organization_id, spec_id, public_name, public_summary, created_by, created_at, updated_at FROM api_discoverability ORDER BY lower(public_name)'),
        query('SELECT organization_id, COUNT(*)::int AS total, COUNT(*) FILTER (WHERE is_active)::int AS active FROM workbench_users GROUP BY organization_id'),
        query(`SELECT organization_id, COUNT(*)::int AS count FROM api_access_requests WHERE status = 'PENDING' GROUP BY organization_id`),
      ])
      const by = (rows, orgId) => rows.filter((row) => row.organization_id === orgId)
      res.json(orgs.rows.map((org) => {
        const members = users.rows.find((row) => row.organization_id === org.id)
        return {
          ...org,
          isActive: org.is_active,
          grants: by(grants.rows, org.id),
          discoverable: by(listed.rows, org.id),
          userCount: members?.total || 0,
          activeUserCount: members?.active || 0,
          pendingRequests: pending.rows.find((row) => row.organization_id === org.id)?.count || 0,
        }
      }))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/organizations', async (req, res, next) => {
    try {
      const name = text(req.body?.name, 'Organization name', 100)
      const actor = req.principal.email
      const org = await transaction(async (q) => {
        const clash = await q('SELECT 1 FROM organizations WHERE lower(name) = lower($1)', [name])
        if (clash.rows[0]) throw fail(409, 'An organization with that name already exists.')
        const base = slugFor(name)
        let id = base
        for (let n = 2; (await q('SELECT 1 FROM organizations WHERE id = $1', [id])).rows[0]; n += 1) id = `${base}-${n}`
        const { rows } = await q(`INSERT INTO organizations (id, name, type, is_active) VALUES ($1, $2, 'external', true) RETURNING *`, [id, name])
        await recordAudit(q, { actor, action: 'ORG_CREATED', orgId: id, targetType: 'organization', targetId: id, details: { name } })
        return rows[0]
      })
      res.status(201).json(org)
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/organizations/:orgId', async (req, res, next) => {
    try {
      const name = text(req.body?.name, 'Organization name', 100)
      const actor = req.principal.email
      const org = await transaction(async (q) => {
        const current = await externalOrg(q, req.params.orgId, true)
        const clash = await q('SELECT 1 FROM organizations WHERE lower(name) = lower($1) AND id <> $2', [name, current.id])
        if (clash.rows[0]) throw fail(409, 'An organization with that name already exists.')
        const { rows } = await q('UPDATE organizations SET name = $2, updated_at = NOW() WHERE id = $1 RETURNING *', [current.id, name])
        await recordAudit(q, { actor, action: 'ORG_UPDATED', orgId: current.id, targetType: 'organization', targetId: current.id, details: { from: current.name, to: name } })
        return rows[0]
      })
      res.json(org)
    } catch (error) {
      next(error)
    }
  })

  // Deactivation blocks every request from the organization's users immediately (see loadPrincipal); nothing is deleted.
  app.post('/api/organizations/:orgId/deactivate', async (req, res, next) => {
    try {
      const actor = req.principal.email
      await transaction(async (q) => {
        const org = await externalOrg(q, req.params.orgId, true)
        if (!org.is_active) throw fail(409, 'Organization is already inactive.')
        await q('UPDATE organizations SET is_active = false, updated_at = NOW() WHERE id = $1', [org.id])
        await recordAudit(q, { actor, action: 'ORG_DEACTIVATED', orgId: org.id, targetType: 'organization', targetId: org.id })
      })
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  // Reactivation restores the existing users and grants, so the admin must confirm after reviewing them; the restored set is audited.
  app.post('/api/organizations/:orgId/reactivate', async (req, res, next) => {
    try {
      if (req.body?.confirm !== true) throw fail(400, 'Review the organization\'s users and API access, then confirm reactivation.')
      const actor = req.principal.email
      await transaction(async (q) => {
        const org = await externalOrg(q, req.params.orgId, true)
        if (org.is_active) throw fail(409, 'Organization is already active.')
        const grants = (await q('SELECT spec_id FROM api_access_grants WHERE organization_id = $1', [org.id])).rows.map((row) => row.spec_id)
        const users = (await q('SELECT email FROM workbench_users WHERE organization_id = $1 AND is_active = true', [org.id])).rows.map((row) => row.email)
        await q('UPDATE organizations SET is_active = true, updated_at = NOW() WHERE id = $1', [org.id])
        await recordAudit(q, { actor, action: 'ORG_REACTIVATED', orgId: org.id, targetType: 'organization', targetId: org.id, details: { restoredGrants: grants, restoredUsers: users } })
      })
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  // Sets one API's visibility for one organization: internal (nothing), discoverable (public name/summary), or granted.
  app.put('/api/organizations/:orgId/apis/:specId', async (req, res, next) => {
    try {
      const state = String(req.body?.state || '')
      if (!API_STATES.includes(state)) throw fail(400, `state must be one of: ${API_STATES.join(', ')}`)
      const { orgId, specId } = req.params
      const actor = req.principal.email
      const item = (await listCatalogApis()).find((entry) => entry.id === specId)
      if (state !== 'internal') {
        if (!item) throw fail(400, 'API not found in the catalog.')
        if (!externallyEligible(item)) throw fail(400, 'Generated APIs need a reviewed contract before external clients can see them.')
      }
      const publicName = state === 'discoverable' ? text(req.body?.publicName, 'Public name', 120) : null
      const publicSummary = state === 'discoverable' ? text(req.body?.publicSummary, 'Public summary', 500, false) : null
      await transaction(async (q) => {
        await externalOrg(q, orgId)
        if (state === 'granted') return grantApi(q, { orgId, specId, actor })
        await revokeApi(q, { orgId, specId, actor })
        if (state === 'internal') {
          const { rowCount } = await q('DELETE FROM api_discoverability WHERE organization_id = $1 AND spec_id = $2', [orgId, specId])
          if (rowCount) await recordAudit(q, { actor, action: 'DISCOVERABLE_REMOVED', orgId, targetType: 'api', targetId: specId })
          return
        }
        await q(
          `INSERT INTO api_discoverability (organization_id, spec_id, public_name, public_summary, created_by)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (organization_id, spec_id) DO UPDATE SET public_name = EXCLUDED.public_name, public_summary = EXCLUDED.public_summary, updated_at = NOW()`,
          [orgId, specId, publicName, publicSummary, actor],
        )
        await recordAudit(q, { actor, action: 'DISCOVERABLE_SET', orgId, targetType: 'api', targetId: specId, details: { publicName } })
      })
      res.json({ ok: true, state })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/workbench-users', async (_req, res, next) => {
    try {
      const { rows } = await query(
        `SELECT u.id, u.email, u.display_name, u.role, u.is_active, u.organization_id, u.last_sso_login, u.created_at,
                o.name AS organization_name, o.type AS organization_type, o.is_active AS organization_active
         FROM workbench_users u LEFT JOIN organizations o ON o.id = u.organization_id
         ORDER BY lower(coalesce(u.display_name, u.email))`,
      )
      res.json(rows.map((row) => ({
        id: row.id,
        email: row.email,
        name: row.display_name || row.email,
        role: row.role,
        isActive: row.is_active,
        organizationId: row.organization_id,
        organizationName: row.organization_name,
        organizationType: row.organization_type,
        organizationActive: row.organization_active,
        lastSignIn: row.last_sso_login,
        createdAt: row.created_at,
      })))
    } catch (error) {
      next(error)
    }
  })

  // Role must match the organization type; the last active administrator can't be demoted, moved, or deactivated.
  app.patch('/api/workbench-users/:id', async (req, res, next) => {
    try {
      const actor = req.principal.email
      const organizationId = req.body?.organizationId ? String(req.body.organizationId) : null
      const role = String(req.body?.role || '')
      const isActive = req.body?.isActive !== false
      const user = await transaction(async (q) => {
        // Locking the admin rows serializes concurrent demotions.
        const admins = (await q(
          `SELECT u.id FROM workbench_users u JOIN organizations o ON o.id = u.organization_id
           WHERE u.role = 'ADMIN' AND u.is_active AND o.type = 'internal' AND o.is_active FOR UPDATE OF u`,
        )).rows.map((row) => row.id)
        const { rows } = await q('SELECT * FROM workbench_users WHERE id = $1 FOR UPDATE', [req.params.id])
        const current = rows[0]
        if (!current) throw fail(404, 'User not found.')
        let orgType = null
        if (organizationId) {
          const org = (await q('SELECT type FROM organizations WHERE id = $1', [organizationId])).rows[0]
          if (!org) throw fail(400, 'Organization not found.')
          orgType = org.type
        }
        const allowed = orgType ? ROLES_BY_TYPE[orgType] : ['UNASSIGNED']
        if (!allowed.includes(role)) throw fail(400, orgType === 'external' ? 'External organization users can only be External Developers.' : orgType ? 'Coaction users must be an Administrator, API Configurator or Employee.' : 'Users without an organization stay Unassigned.')
        const staysAdmin = role === 'ADMIN' && isActive && orgType === 'internal'
        if (admins.includes(current.id) && !staysAdmin && admins.length <= 1) throw fail(409, 'This is the last active administrator. Assign another administrator first.')
        const updated = await q(
          'UPDATE workbench_users SET organization_id = $2, role = $3, is_active = $4 WHERE id = $1 RETURNING id, email, role, is_active, organization_id',
          [current.id, organizationId, role, isActive],
        )
        await recordAudit(q, {
          actor,
          action: 'USER_UPDATED',
          orgId: organizationId,
          targetType: 'user',
          targetId: current.id,
          details: {
            email: current.email,
            from: { organizationId: current.organization_id, role: current.role, isActive: current.is_active },
            to: { organizationId, role, isActive },
          },
        })
        return updated.rows[0]
      })
      res.json(user)
    } catch (error) {
      next(error)
    }
  })

  // External users only: APIs listed to the caller's organization and not yet granted. Only admin-approved public fields leave the server.
  app.get('/api/available-apis', async (req, res, next) => {
    try {
      const principal = req.principal
      if (principal.level !== 'external') throw fail(403, 'Available APIs are shown to external organizations only.')
      const [{ rows }, pending, catalog] = await Promise.all([
        query(
          `SELECT d.spec_id, d.public_name, d.public_summary FROM api_discoverability d
           WHERE d.organization_id = $1
             AND NOT EXISTS (SELECT 1 FROM api_access_grants g WHERE g.organization_id = d.organization_id AND g.spec_id = d.spec_id)
           ORDER BY lower(d.public_name)`,
          [principal.orgId],
        ),
        query(`SELECT id, spec_id FROM api_access_requests WHERE organization_id = $1 AND status = 'PENDING' AND spec_id IS NOT NULL`, [principal.orgId]),
        listCatalogApis(),
      ])
      const eligible = new Set(catalog.filter(externallyEligible).map((item) => item.id))
      res.json(rows.filter((row) => eligible.has(row.spec_id)).map((row) => ({
        id: row.spec_id,
        name: row.public_name,
        summary: row.public_summary || '',
        pendingRequestId: pending.rows.find((request) => request.spec_id === row.spec_id)?.id || null,
      })))
    } catch (error) {
      next(error)
    }
  })
}
