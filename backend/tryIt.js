// Swagger "Try it out" through the Workbench. Destinations come only from approved, enabled environments in the database;
// every call re-checks API, operation, organization, environment and the network policy, and pins the checked IP.
import { assertSpecVisible } from './authz.js'
import { listCatalogApis, specDocument } from './catalog.js'
import { checkDestination, contractCallable, getPolicy, pinnedRequest, usableEnvironment } from './environments.js'
import { templateMatches } from './integrationGuide.js'

const TIMEOUT_MS = 30000
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const RATE_LIMIT = 60
const FORWARD_HEADERS = ['accept', 'content-type', 'idempotency-key', 'x-correlation-id', 'x-request-id']
const recent = new Map()

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

function withinRateLimit(userId) {
  const now = Date.now()
  const calls = (recent.get(userId) || []).filter((at) => now - at < 60000)
  if (calls.length >= RATE_LIMIT) return false
  calls.push(now)
  recent.set(userId, calls)
  return true
}

// Only operations present in the spec the caller may see can be called.
function findOperation(spec, method, subPath) {
  for (const [template, item] of Object.entries(spec?.paths || {})) {
    const pattern = new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]+\\?\}/g, '[^/]+')}$`)
    if (pattern.test(subPath) && item?.[method]) return item[method]
  }
  return null
}

// Environments the caller may execute against, keyed by spec id (used to mark APIs as tryable).
export async function executableEnvironments(query, principal, items) {
  const policy = await getPolicy(query)
  const external = principal?.level === 'external'
  const { rows } = await query(`SELECT * FROM api_environments WHERE approved AND enabled AND verification_status = 'reachable'`)
  const map = new Map()
  for (const env of rows) {
    if (!usableEnvironment(env, policy, { external })) continue
    if (!map.has(env.spec_id)) map.set(env.spec_id, [])
    map.get(env.spec_id).push({ id: env.id, name: env.name, tier: env.tier })
  }
  return new Map(items.filter((item) => contractCallable(item) && map.has(item.id)).map((item) => [item.id, map.get(item.id)]))
}

export function registerTryItRoutes(app, { query, workflowFor = null }) {
  // Guided execution re-checks the caller's own workflow definition on every call: the workflow must be verified and
  // executable for this caller, the call must be one of its steps (same API, operation and environment), and production
  // environments are refused regardless of approval.
  async function assertGuidedStep({ principal, guided, stepId, item, env, method, subPath }) {
    if (!workflowFor) throw fail(503, 'Guided execution is not available.')
    if (env.tier === 'production') throw fail(403, 'Guided execution is disabled for production environments.')
    const { definition } = await workflowFor(principal, guided, { record: false })
    if (!definition.executable) throw fail(409, 'This workflow is not ready for guided execution.')
    const step = definition.steps.find((entry) => entry.id === stepId)
    if (!step || step.mode !== 'api' || step.apiId !== item.id) throw fail(403, 'This call is not a step of the workflow.')
    const allowed = step.role === 'call' ? definition.operations : [step.operation]
    if (!allowed.some((op) => op?.method === method && templateMatches(op.path, subPath))) throw fail(403, 'This operation is not part of the workflow step.')
    if (!step.environments.some((entry) => entry.id === env.id)) throw fail(403, 'This environment is not approved for the workflow step.')
  }
  async function specFor(principal, item) {
    const external = principal.level === 'external'
    if (!external && item.discovery?.kind === 'draft') {
      const { rows } = await query('SELECT generated_spec FROM discovered_apis WHERE id = $1', [item.id])
      return rows[0]?.generated_spec || null
    }
    return specDocument(item.id, { external })
  }

  app.all('/api/try/:specId/:envId/*', async (req, res, next) => {
    const started = Date.now()
    const principal = req.principal
    const subPath = `/${req.params[0] || ''}`
    const method = req.method.toLowerCase()
    let item = null
    let env = null
    let status = 0
    let errorMessage = null
    const guided = req.headers['x-workbench-workflow'] ? String(req.headers['x-workbench-workflow']) : null
    try {
      await assertSpecVisible(query, principal, req.params.specId)
      item = (await listCatalogApis()).find((entry) => entry.id === req.params.specId)
      if (!item) throw fail(404, 'API not found.')
      if (!contractCallable(item)) throw fail(409, 'Try it out needs an OpenAPI specification; none could be generated from this API\'s source code.')
      env = (await query('SELECT * FROM api_environments WHERE id = $1 AND spec_id = $2', [req.params.envId, item.id])).rows[0]
      const policy = await getPolicy(query)
      if (!env || !usableEnvironment(env, policy, { external: principal.level === 'external' })) throw fail(403, 'This environment is not approved for Try it out.')
      if (!withinRateLimit(principal.userId)) throw fail(429, 'Too many test calls. Wait a minute and try again.')
      const spec = await specFor(principal, item)
      const operation = findOperation(spec, method, subPath)
      if (!operation) throw fail(404, 'This operation is not part of the documentation available to you.')
      if (guided) await assertGuidedStep({ principal, guided, stepId: String(req.headers['x-workbench-step'] || ''), item, env, method: req.method.toUpperCase(), subPath })
      const target = `${env.base_url}${subPath}${req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''}`
      const checked = await checkDestination(target, policy)
      if (!checked.ok) throw fail(403, `Destination blocked: ${checked.reason}`)

      const headers = {}
      const declared = (operation.parameters || []).filter((param) => param?.in === 'header').map((param) => String(param.name).toLowerCase())
      for (const name of [...FORWARD_HEADERS, ...declared]) if (req.headers[name] && name !== 'authorization') headers[name] = req.headers[name]
      if (req.headers['x-api-authorization']) headers.authorization = req.headers['x-api-authorization']
      // Guided execution only: an API key goes in the header its security scheme declares, never anywhere else.
      const credentialHeader = String(req.headers['x-api-credential-header'] || '').toLowerCase()
      if (guided && credentialHeader && req.headers['x-api-credential']) {
        const declaredKeys = Object.values(spec?.components?.securitySchemes || spec?.securityDefinitions || {}).filter((scheme) => scheme?.type === 'apiKey' && scheme.in === 'header').map((scheme) => String(scheme.name).toLowerCase())
        if (!declaredKeys.includes(credentialHeader)) throw fail(400, 'That credential header is not declared by this API.')
        headers[credentialHeader] = req.headers['x-api-credential']
      }
      let body
      if (!['get', 'head'].includes(method)) {
        body = Buffer.isBuffer(req.body) ? req.body : req.body && Object.keys(req.body).length ? JSON.stringify(req.body) : undefined
        if (body) headers['content-length'] = Buffer.byteLength(body)
      }
      let upstream
      try {
        upstream = await pinnedRequest({ url: target, address: checked.address, family: checked.family, method: req.method, headers, body, timeoutMs: TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES })
      } catch (error) {
        throw fail(502, error.tooLarge ? 'The response is larger than 2 MB and was not returned.' : `The environment did not respond (${error.timedOut ? 'timed out' : error.code || error.message}).`)
      }
      status = upstream.status
      res.status(upstream.status)
      if (upstream.headers['content-type']) res.setHeader('Content-Type', upstream.headers['content-type'])
      res.setHeader('Cache-Control', 'no-store')
      res.send(upstream.body)
    } catch (error) {
      status = error.status || 500
      errorMessage = error.expose ? error.message : 'Unexpected error'
      next(error)
    } finally {
      // Request and response bodies and tokens are never stored; only call metadata for usage tracking.
      if (item && env) {
        query(
          `INSERT INTO api_call_logs (api_id, api_name, method, path, environment, source, user_email, status_code, duration_ms, request_body, response_body, error_message, called_at)
           VALUES (NULL, $1, $2, $3, $4, $10, $5, $6, $7, $8::jsonb, NULL, $9, NOW())`,
          [item.name, req.method, subPath, env?.name || 'Try it out', principal?.email || null, status || null, Date.now() - started, JSON.stringify({ specId: item.id, organizationId: principal?.orgId || null, environmentId: env?.id || null, ...(guided ? { workflow: guided, step: String(req.headers['x-workbench-step'] || '') } : {}) }), errorMessage, guided ? 'Workbench guided execution' : 'Workbench Try it out'],
        ).catch((error) => console.error('[try-it] could not log call:', error.message))
      }
    }
  })

  app.get('/api/apis/:specId/usage', async (req, res, next) => {
    try {
      const item = (await listCatalogApis()).find((entry) => entry.id === req.params.specId)
      if (!item) throw fail(404, 'API not found.')
      const { rows } = await query(
        `SELECT COUNT(*) FILTER (WHERE called_at >= NOW() - INTERVAL '7 days')::int AS last7,
                COUNT(*) FILTER (WHERE called_at >= NOW() - INTERVAL '30 days')::int AS last30,
                COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status_code BETWEEN 200 AND 399)::int AS ok,
                COUNT(DISTINCT user_email)::int AS callers,
                MAX(called_at) AS last_call
         FROM api_call_logs WHERE request_body->>'specId' = $1 OR api_name = $2`,
        [item.id, item.name],
      )
      res.json(rows[0])
    } catch (error) {
      next(error)
    }
  })
}
