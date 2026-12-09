// Phase 4A authorization checks against a running dev backend. Run: node scripts/test-authz.mjs
// Uses an existing catalog spec for a temporary Stratosure grant and removes it at the end.
import { allows, levelFor, requiredLevel } from '../backend/authz.js'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, detail)
}

// Pure policy checks.
check('unknown route denied', requiredLevel('GET', '/api/not-a-route') === null)
check('export is internal, not spec-scoped', requiredLevel('GET', '/api/catalog/export/postman') === 'internal')
check('spec openapi is external-scoped', requiredLevel('GET', '/api/catalog/x/openapi') === 'external')
check('external org with ADMIN role is not admin', levelFor('ADMIN', 'external') === null)
check('unknown role denied', levelFor('SOMETHING', 'internal') === null)
check('external cannot reach internal', !allows('external', 'internal'))
check('employee cannot reach admin', !allows('internal', 'admin'))

async function call(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}

async function login(persona) {
  const { status, json } = await call('POST', '/api/auth/dev/persona', null, ['admin', 'employee', 'unassigned'].includes(persona) ? { persona } : { persona: 'external', organizationId: persona })
  if (status !== 200) throw new Error(`persona ${persona} login failed: ${status} ${JSON.stringify(json)}`)
  return json.token
}

const admin = await login('admin')
const employee = await login('employee')
const ext = await login('stratosure')

// Identity
const me = await call('GET', '/api/auth/me', ext)
check('external /me reports external level', me.json?.user?.level === 'external' && me.json?.user?.organizationId === 'stratosure', JSON.stringify(me.json?.user))

// Anonymous
check('anonymous /api/apis → 401', (await call('GET', '/api/apis')).status === 401)
for (const [method, path] of [['GET', '/api/v1/reference/class-codes'], ['POST', '/api/catalog/try'], ['POST', '/api/apis'], ['POST', '/api/test-run'], ['GET', '/api/runs'], ['GET', '/api/environments'], ['GET', '/mock-api/x']]) {
  check(`removed ${method} ${path} → 410`, (await call(method, path, admin, method === 'POST' ? {} : undefined)).status === 410)
}

// Catalog visibility (no grants)
const allApis = (await call('GET', '/api/apis', admin)).json
const sample = allApis[0]
check('admin sees full catalog', Array.isArray(allApis) && allApis.length > 0, `${allApis.length} APIs`)
check('employee sees full catalog', (await call('GET', '/api/apis', employee)).json.length === allApis.length)
await call('DELETE', `/api/organizations/stratosure/grants/${sample.id}`, admin)
check('external sees 0 APIs by default', (await call('GET', '/api/apis', ext)).json.length === 0)
check('external tags empty by default', (await call('GET', '/api/tags', ext)).json.every((tag) => tag.count === 0))
check('external direct spec URL → 404', (await call('GET', `/api/catalog/${sample.id}/openapi`, ext)).status === 404)
check('external postman URL → 404', (await call('GET', `/api/catalog/${sample.id}/postman`, ext)).status === 404)
const ask = await call('POST', '/api/assistant', ext, { question: `what does ${sample.name} do?` })
check('assistant does not leak ungranted API', ask.status === 200 && !(ask.json?.sources || []).some((s) => s.id === sample.id), JSON.stringify(ask.json?.sources || []))

// Internal-only features
for (const [method, path] of [
  ['GET', '/api/dashboard'], ['GET', '/api/usage?range=30d'], ['GET', '/api/usage/summary'], ['GET', '/api/traces'],
  ['GET', '/api/traces/PK202700023245'], ['GET', '/api/access'], ['GET', '/api/catalog-sources'],
  ['GET', '/api/downloads'], ['GET', '/api/catalog/export/openapi'], ['GET', '/api/catalog/export/postman'],
  ['GET', '/api/catalog/source'], ['GET', '/api/organizations'],
]) {
  check(`external ${method} ${path} → 403`, (await call(method, path, ext, method === 'POST' ? {} : undefined)).status === 403)
}

// Admin-only
check('employee cannot manage catalog sources', (await call('POST', '/api/catalog-sources/sync', employee)).status === 403)
check('employee cannot grant API', (await call('PUT', `/api/organizations/stratosure/grants/${sample.id}`, employee)).status === 403)
check('employee can read dashboard', (await call('GET', '/api/dashboard', employee)).status === 200)

// Explicit grant → only that API visible, then revoke
check('admin grant succeeds', (await call('PUT', `/api/organizations/stratosure/grants/${sample.id}`, admin)).status === 200)
const granted = (await call('GET', '/api/apis', ext)).json
check('external sees only granted API', granted.length === 1 && granted[0].id === sample.id, granted.map((a) => a.id).join(','))
check('external granted spec URL → 200', (await call('GET', `/api/catalog/${sample.id}/openapi`, ext)).status === 200)
const other = allApis.find((a) => a.id !== sample.id)
check('external other spec still 404', (await call('GET', `/api/catalog/${other.id}/openapi`, ext)).status === 404)
check('grant to internal org rejected', (await call('PUT', `/api/organizations/coaction/grants/${sample.id}`, admin)).status === 400)
await call('DELETE', `/api/organizations/stratosure/grants/${sample.id}`, admin)
check('revoke restores internal-only', (await call('GET', '/api/apis', ext)).json.length === 0)

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
