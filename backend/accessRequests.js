// External API access requests. External users describe an integration in their own words;
// admins map it to an internal API on approval, so internal names/ids never reach the requester.
import { grantApi, recordAudit } from './authz.js'

const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

function text(value, field, max) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed) throw fail(400, `${field} is required.`)
  if (trimmed.length > max) throw fail(400, `${field} must be ${max} characters or fewer.`)
  return trimmed
}

export async function ensureAccessRequestSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS api_access_requests (
      id SERIAL PRIMARY KEY,
      organization_id TEXT NOT NULL REFERENCES organizations(id),
      requested_by_user_id INTEGER NOT NULL REFERENCES workbench_users(id),
      requested_by_email TEXT NOT NULL,
      integration_name TEXT NOT NULL,
      justification TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
      requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_by TEXT,
      reviewed_at TIMESTAMPTZ,
      decision_comment TEXT,
      granted_spec_id TEXT
    )
  `)
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS api_access_requests_one_pending
    ON api_access_requests (organization_id, lower(integration_name)) WHERE status = 'PENDING'
  `)
  await query('ALTER TABLE api_access_requests ADD COLUMN IF NOT EXISTS spec_id TEXT')
  console.log('✓ Ensured api_access_requests table exists')
}

// External view omits reviewer identity and the internal API mapping.
function shape(row, forAdmin) {
  const base = {
    id: row.id,
    integrationName: row.integration_name,
    justification: row.justification,
    status: row.status,
    requestedBy: row.requested_by_email,
    requestedAt: row.requested_at,
    reviewedAt: row.reviewed_at,
    decisionComment: row.decision_comment,
    // Only set for requests made from the caller's own Available APIs list.
    specId: row.spec_id || null,
  }
  if (!forAdmin) return base
  return { ...base, organizationId: row.organization_id, reviewedBy: row.reviewed_by, grantedSpecId: row.granted_spec_id }
}

export function registerAccessRequestRoutes(app, { query, transaction }) {
  app.post('/api/access-requests', async (req, res, next) => {
    try {
      const principal = req.principal
      if (principal.level !== 'external') throw fail(403, 'Only external client developers can request API access.')
      const specId = req.body?.specId ? String(req.body.specId) : null
      let integrationName
      let justification
      if (specId) {
        // The API must be listed to the caller's own organization; the name shown is the approved public name.
        const listed = await query(
          `SELECT d.public_name, EXISTS (SELECT 1 FROM api_access_grants g WHERE g.organization_id = d.organization_id AND g.spec_id = d.spec_id) AS granted
           FROM api_discoverability d WHERE d.organization_id = $1 AND d.spec_id = $2`,
          [principal.orgId, specId],
        )
        if (!listed.rows[0]) throw fail(404, 'API not found.')
        if (listed.rows[0].granted) throw fail(409, 'Your organization already has access to this API.')
        integrationName = listed.rows[0].public_name
        justification = String(req.body?.justification ?? '').trim().slice(0, 2000) || 'Requested from the API Library.'
      } else {
        integrationName = text(req.body?.integrationName, 'integrationName', 200)
        justification = text(req.body?.justification, 'justification', 2000)
      }
      const { rows } = await query(
        `INSERT INTO api_access_requests (organization_id, requested_by_user_id, requested_by_email, integration_name, justification, spec_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [principal.orgId, principal.userId, principal.email, integrationName, justification, specId],
      ).catch((error) => {
        if (error.code === '23505') throw fail(409, 'Your organization already has a pending request for this integration.')
        throw error
      })
      await recordAudit(query, { actor: principal.email, action: 'REQUEST_SUBMITTED', orgId: principal.orgId, targetType: 'access_request', targetId: rows[0].id })
      res.status(201).json(shape(rows[0], false))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/access-requests', async (req, res, next) => {
    try {
      const principal = req.principal
      const status = STATUSES.includes(String(req.query.status || '').toUpperCase()) ? String(req.query.status).toUpperCase() : null
      if (principal.level === 'admin') {
        const { rows } = await query(
          'SELECT * FROM api_access_requests WHERE ($1::text IS NULL OR status = $1) ORDER BY requested_at DESC',
          [status],
        )
        return res.json(rows.map((row) => shape(row, true)))
      }
      if (principal.level !== 'external') throw fail(403, 'You do not have access to this feature.')
      const { rows } = await query(
        'SELECT * FROM api_access_requests WHERE organization_id = $1 AND ($2::text IS NULL OR status = $2) ORDER BY requested_at DESC',
        [principal.orgId, status],
      )
      res.json(rows.map((row) => shape(row, false)))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/access-requests/:id/cancel', async (req, res, next) => {
    try {
      const principal = req.principal
      if (principal.level !== 'external') throw fail(403, 'Only the requesting organization can cancel a request.')
      const { rows } = await query(
        `UPDATE api_access_requests SET status = 'CANCELLED', reviewed_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND status = 'PENDING' RETURNING *`,
        [req.params.id, principal.orgId],
      )
      if (!rows[0]) throw fail(404, 'No pending request with that id for your organization.')
      await recordAudit(query, { actor: principal.email, action: 'REQUEST_CANCELLED', orgId: principal.orgId, targetType: 'access_request', targetId: rows[0].id })
      res.json(shape(rows[0], false))
    } catch (error) {
      next(error)
    }
  })

  // Approval locks the request row, creates the grant, and records the decision in one transaction.
  app.post('/api/access-requests/:id/approve', async (req, res, next) => {
    try {
      const actor = req.principal.email
      const comment = String(req.body?.comment ?? '').trim().slice(0, 2000) || null
      const row = await transaction(async (q) => {
        const { rows } = await q('SELECT * FROM api_access_requests WHERE id = $1 FOR UPDATE', [req.params.id])
        const request = rows[0]
        if (!request) throw fail(404, 'Access request not found.')
        if (request.status !== 'PENDING') throw fail(409, `Request is already ${request.status}.`)
        const specId = req.body?.specId ? text(req.body.specId, 'specId', 200) : text(request.spec_id, 'specId', 200)
        await grantApi(q, { orgId: request.organization_id, specId, actor, requestId: request.id })
        const updated = await q(
          `UPDATE api_access_requests SET status = 'APPROVED', reviewed_by = $2, reviewed_at = NOW(), decision_comment = $3, granted_spec_id = $4
           WHERE id = $1 RETURNING *`,
          [request.id, actor, comment, specId],
        )
        await recordAudit(q, { actor, action: 'REQUEST_APPROVED', orgId: request.organization_id, targetType: 'access_request', targetId: request.id, details: { specId, comment } })
        return updated.rows[0]
      })
      res.json(shape(row, true))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/access-requests/:id/reject', async (req, res, next) => {
    try {
      const actor = req.principal.email
      const comment = text(req.body?.comment, 'comment', 2000)
      const row = await transaction(async (q) => {
        const { rows } = await q(
          `UPDATE api_access_requests SET status = 'REJECTED', reviewed_by = $2, reviewed_at = NOW(), decision_comment = $3
           WHERE id = $1 AND status = 'PENDING' RETURNING *`,
          [req.params.id, actor, comment],
        )
        if (!rows[0]) throw fail(409, 'Only pending requests can be rejected.')
        await recordAudit(q, { actor, action: 'REQUEST_REJECTED', orgId: rows[0].organization_id, targetType: 'access_request', targetId: rows[0].id, details: { comment } })
        return rows[0]
      })
      res.json(shape(row, true))
    } catch (error) {
      next(error)
    }
  })
}
