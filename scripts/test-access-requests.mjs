// Phase 4B access request workflow checks against a running dev backend. Run: node scripts/test-access-requests.mjs
// Uses one existing catalog API; every grant created here is revoked before exit.
const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const TEST_SPEC = 'appetite-check-api'
const stamp = Date.now()
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, detail)
}

async function call(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json, text }
}

async function login(persona) {
  const { status, json } = await call('POST', '/api/auth/dev/persona', null, ['admin', 'employee', 'unassigned'].includes(persona) ? { persona } : { persona: 'external', organizationId: persona })
  if (status !== 200) throw new Error(`persona ${persona} login failed: ${status}`)
  return json.token
}

const admin = await login('admin')
const employee = await login('employee')
const ext = await login('stratosure')
const unassigned = await login('unassigned')

try {
  const catalog = (await call('GET', '/api/apis', admin)).json
  check('test API exists in catalog', catalog.some((a) => a.id === TEST_SPEC))
  await call('DELETE', `/api/organizations/stratosure/grants/${TEST_SPEC}`, admin)
  check('starts internal-only', (await call('GET', '/api/apis', ext)).json.length === 0)

  // Unassigned / unverified users
  const me = await call('GET', '/api/auth/me', unassigned)
  check('unassigned /me works, level null', me.status === 200 && me.json.user.level == null, JSON.stringify(me.json?.user))
  check('unassigned gets no APIs', (await call('GET', '/api/apis', unassigned)).status === 403)
  check('unassigned cannot request', (await call('POST', '/api/access-requests', unassigned, { integrationName: 'x', justification: 'y' })).status === 403)

  // Submit
  const name = `[TEST ${stamp}] Workers comp booking integration`
  const created = await call('POST', '/api/access-requests', ext, { integrationName: name, justification: 'Automated workflow test.' })
  check('external submits request → 201 PENDING', created.status === 201 && created.json.status === 'PENDING')
  const requestId = created.json.id
  check('validation: justification required', (await call('POST', '/api/access-requests', ext, { integrationName: 'x' })).status === 400)
  check('duplicate pending → 409', (await call('POST', '/api/access-requests', ext, { integrationName: name.toUpperCase(), justification: 'dup' })).status === 409)
  check('internal employee cannot submit', (await call('POST', '/api/access-requests', employee, { integrationName: 'x', justification: 'y' })).status === 403)

  // External view: own org only, no internal identifiers
  const extList = await call('GET', '/api/access-requests', ext)
  check('external sees own request', extList.json.some((r) => r.id === requestId))
  const leaked = catalog.filter((a) => extList.text.includes(a.id) || extList.text.includes(a.name)).map((a) => a.id)
  check('external list exposes no internal API names/ids', leaked.length === 0, leaked.join(','))
  check('external list hides reviewer + mapping fields', extList.json.every((r) => !('grantedSpecId' in r) && !('reviewedBy' in r)))

  // Who can decide
  check('external cannot approve own request', (await call('POST', `/api/access-requests/${requestId}/approve`, ext, { specId: TEST_SPEC })).status === 403)
  check('employee cannot approve', (await call('POST', `/api/access-requests/${requestId}/approve`, employee, { specId: TEST_SPEC })).status === 403)
  check('employee cannot list requests', (await call('GET', '/api/access-requests', employee)).status === 403)
  check('external cannot reach organizations API', (await call('PUT', `/api/organizations/stratosure/grants/${TEST_SPEC}`, ext)).status === 403)
  const pending = await call('GET', '/api/access-requests?status=PENDING', admin)
  check('admin sees pending request', pending.json.some((r) => r.id === requestId && r.organizationId === 'stratosure'))

  // Atomicity: bad spec leaves request pending and creates no grant
  const bad = await call('POST', `/api/access-requests/${requestId}/approve`, admin, { specId: 'does-not-exist' })
  check('approve with unknown API → 400', bad.status === 400)
  check('failed approval left request PENDING', (await call('GET', '/api/access-requests?status=PENDING', admin)).json.some((r) => r.id === requestId))
  check('failed approval created no grant', (await call('GET', '/api/apis', ext)).json.length === 0)

  // Approve
  const approved = await call('POST', `/api/access-requests/${requestId}/approve`, admin, { specId: TEST_SPEC, comment: 'Approved for workflow test' })
  check('admin approves → APPROVED', approved.status === 200 && approved.json.status === 'APPROVED' && approved.json.grantedSpecId === TEST_SPEC)
  const visible = (await call('GET', '/api/apis', ext)).json
  check('external now sees exactly the granted API', visible.length === 1 && visible[0].id === TEST_SPEC)
  check('second approval → 409', (await call('POST', `/api/access-requests/${requestId}/approve`, admin, { specId: TEST_SPEC })).status === 409)
  check('external cannot cancel approved request', (await call('POST', `/api/access-requests/${requestId}/cancel`, ext)).status === 404)

  // Revoke through existing grant endpoint
  check('admin revokes grant', (await call('DELETE', `/api/organizations/stratosure/grants/${TEST_SPEC}`, admin)).status === 204)
  check('revoked → internal-only again', (await call('GET', '/api/apis', ext)).json.length === 0)

  // Reject
  const r2 = await call('POST', '/api/access-requests', ext, { integrationName: `[TEST ${stamp}] Claims status feed`, justification: 'Reject path.' })
  check('reject requires comment', (await call('POST', `/api/access-requests/${r2.json.id}/reject`, admin, {})).status === 400)
  const rejected = await call('POST', `/api/access-requests/${r2.json.id}/reject`, admin, { comment: 'Not in scope' })
  check('admin rejects → REJECTED', rejected.status === 200 && rejected.json.status === 'REJECTED')
  check('rejected request has no grant', (await call('GET', '/api/apis', ext)).json.length === 0)

  // Cancel
  const r3 = await call('POST', '/api/access-requests', ext, { integrationName: `[TEST ${stamp}] Policy lookup`, justification: 'Cancel path.' })
  check('external cancels own pending → CANCELLED', (await call('POST', `/api/access-requests/${r3.json.id}/cancel`, ext)).json?.status === 'CANCELLED')
  check('cancel twice → 404', (await call('POST', `/api/access-requests/${r3.json.id}/cancel`, ext)).status === 404)
  check('approve cancelled → 409', (await call('POST', `/api/access-requests/${r3.json.id}/approve`, admin, { specId: TEST_SPEC })).status === 409)

  // Audit trail
  const audit = (await call('GET', '/api/audit-log?limit=50', admin)).json
  const actions = new Set(audit.filter((e) => [String(requestId), String(r2.json.id), String(r3.json.id), TEST_SPEC].includes(e.target_id)).map((e) => e.action))
  for (const action of ['REQUEST_SUBMITTED', 'REQUEST_APPROVED', 'GRANT_CREATED', 'GRANT_REVOKED', 'REQUEST_REJECTED', 'REQUEST_CANCELLED']) {
    check(`audit has ${action}`, actions.has(action))
  }
  check('external cannot read audit log', (await call('GET', '/api/audit-log', ext)).status === 403)
} finally {
  await call('DELETE', `/api/organizations/stratosure/grants/${TEST_SPEC}`, admin)
  const orgs = (await call('GET', '/api/organizations', admin)).json
  const leftover = orgs.find((o) => o.id === 'stratosure')?.grants?.length ?? -1
  check('no test grants left assigned', leftover === 0, `stratosure grants=${leftover}`)
}

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
