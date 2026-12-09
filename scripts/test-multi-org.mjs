// Multi-organization isolation checks against a running dev backend. Run: node scripts/test-multi-org.mjs
// Creates two temporary external organizations and deletes them (with their users, grants, listings, requests) at the end.
// Audit rows are kept.
import 'dotenv/config'
import pg from 'pg'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const stamp = Date.now()
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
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

async function login(persona, organizationId) {
  const { status, json } = await call('POST', '/api/auth/dev/persona', null, { persona, organizationId })
  return status === 200 ? json.token : null
}

const pool = new pg.Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
})

const admin = await login('admin')
const employee = await login('employee')
const orgIds = []
let approvedDraftId = null

try {
  const catalog = (await call('GET', '/api/apis', admin)).json
  const eligible = catalog.filter((item) => item.discovery?.kind !== 'draft')
  const draft = catalog.find((item) => item.discovery?.kind === 'draft' && !item.discovery.externalApproval)
  const [A, B] = eligible
  check('catalog has two eligible APIs', Boolean(A && B))

  // Organizations
  const orgA = (await call('POST', '/api/organizations', admin, { name: `ZZ Test Org A ${stamp}` })).json
  const orgB = (await call('POST', '/api/organizations', admin, { name: `ZZ Test Org B ${stamp}` })).json
  orgIds.push(orgA.id, orgB.id)
  check('admin creates two external orgs', orgA.type === 'external' && orgB.type === 'external' && orgA.id !== orgB.id)
  check('duplicate org name → 409', (await call('POST', '/api/organizations', admin, { name: orgA.name.toUpperCase() })).status === 409)
  check('employee cannot create org', (await call('POST', '/api/organizations', employee, { name: `x ${stamp}` })).status === 403)

  const personas = (await call('GET', '/api/auth/dev/personas')).json
  const externalPersona = personas.find((p) => p.key === 'external')
  check('persona list: admin, employee, External Developer; no stratosure key', personas.some((p) => p.key === 'admin') && personas.some((p) => p.key === 'employee') && externalPersona?.label === 'External Developer' && !personas.some((p) => p.key === 'stratosure'))
  check('persona list includes both test orgs', [orgA.id, orgB.id].every((id) => externalPersona.organizations.some((o) => o.id === id)))

  const extA = await login('external', orgA.id)
  const extB = await login('external', orgB.id)
  check('external personas sign in per org', Boolean(extA && extB))
  check('internal org cannot be used as external persona', (await call('POST', '/api/auth/dev/persona', null, { persona: 'external', organizationId: 'coaction' })).status === 400)
  const meA = (await call('GET', '/api/auth/me', extA)).json.user
  check('/me reports org A', meA.organizationId === orgA.id && meA.level === 'external')

  // Defaults: newly created org sees nothing
  check('new org: no APIs', (await call('GET', '/api/apis', extA)).json.length === 0)
  check('new org: nothing available', (await call('GET', '/api/available-apis', extA)).json.length === 0)

  // Visibility configuration
  check('A discoverable for org A', (await call('PUT', `/api/organizations/${orgA.id}/apis/${A.id}`, admin, { state: 'discoverable', publicName: 'Public A', publicSummary: 'Summary A' })).status === 200)
  check('B granted for org A', (await call('PUT', `/api/organizations/${orgA.id}/apis/${B.id}`, admin, { state: 'granted' })).status === 200)
  check('B discoverable for org B', (await call('PUT', `/api/organizations/${orgB.id}/apis/${B.id}`, admin, { state: 'discoverable', publicName: 'Public B' })).status === 200)
  check('discoverable needs a public name', (await call('PUT', `/api/organizations/${orgB.id}/apis/${A.id}`, admin, { state: 'discoverable', publicName: ' ' })).status === 400)
  check('internal org cannot be configured', (await call('PUT', `/api/organizations/coaction/apis/${A.id}`, admin, { state: 'granted' })).status === 400)
  check('external cannot configure visibility', (await call('PUT', `/api/organizations/${orgA.id}/apis/${A.id}`, extA, { state: 'granted' })).status === 403)
  if (draft) {
    check('generated draft cannot be discoverable', (await call('PUT', `/api/organizations/${orgA.id}/apis/${draft.id}`, admin, { state: 'discoverable', publicName: 'x' })).status === 400)
    check('generated draft cannot be granted', (await call('PUT', `/api/organizations/${orgA.id}/apis/${draft.id}`, admin, { state: 'granted' })).status === 400)
  }

  // Org A view
  const apisA = (await call('GET', '/api/apis', extA)).json
  check('org A sees only granted B', apisA.length === 1 && apisA[0].id === B.id, JSON.stringify(apisA.map((a) => a.id)))
  check('org A API payload has no discovery/internal variant', !('discovery' in apisA[0]) && !('externalVariant' in apisA[0]))
  const availA = (await call('GET', '/api/available-apis', extA)).json
  check('org A available = locked A with public fields only', availA.length === 1 && availA[0].id === A.id && availA[0].name === 'Public A' && Object.keys(availA[0]).sort().join() === 'id,name,pendingRequestId,summary', JSON.stringify(availA))
  check('org A: locked A spec → 404', (await call('GET', `/api/catalog/${A.id}/openapi`, extA)).status === 404)
  check('org A: locked A postman → 404', (await call('GET', `/api/catalog/${A.id}/postman`, extA)).status === 404)
  check('org A: locked A documents → 404', (await call('GET', `/api/apis/${A.id}/documents`, extA)).status === 404)
  check('org A: granted B spec → 200', (await call('GET', `/api/catalog/${B.id}/openapi`, extA)).status === 200)
  check('org A: draft source endpoints → 403', (await call('GET', `/api/catalog/${B.id}/openapi-draft`, extA)).status === 403)
  const tagsA = (await call('GET', '/api/tags', extA)).text
  check('org A tags do not mention locked A', !A.name || !tagsA.includes(A.name) || A.name === B.name)
  const startersA = (await call('GET', '/api/assistant/starters', extA)).text
  check('org A assistant starters do not mention locked A', !startersA.includes(A.name) || A.name === B.name)

  // Org B view (isolation)
  check('org B sees no APIs', (await call('GET', '/api/apis', extB)).json.length === 0)
  const availB = (await call('GET', '/api/available-apis', extB)).json
  check('org B available = B only (not org A listings)', availB.length === 1 && availB[0].id === B.id && availB[0].name === 'Public B')
  check('org B: B spec → 404 before grant', (await call('GET', `/api/catalog/${B.id}/openapi`, extB)).status === 404)
  check('org B: A spec → 404', (await call('GET', `/api/catalog/${A.id}/openapi`, extB)).status === 404)

  // Requests
  check('org B cannot request API not listed to it', (await call('POST', '/api/access-requests', extB, { specId: A.id })).status === 404)
  const reqB = await call('POST', '/api/access-requests', extB, { specId: B.id })
  check('org B requests B with no typing', reqB.status === 201 && reqB.json.integrationName === 'Public B' && reqB.json.specId === B.id)
  check('duplicate pending request → 409', (await call('POST', '/api/access-requests', extB, { specId: B.id })).status === 409)
  check('org B available shows pending', (await call('GET', '/api/available-apis', extB)).json[0]?.pendingRequestId === reqB.json.id)
  const reqA = await call('POST', '/api/access-requests', extA, { specId: A.id, organizationId: orgB.id, justification: 'test' })
  check('org A request ignores client-supplied organizationId', reqA.status === 201)
  const adminView = (await call('GET', '/api/access-requests', admin)).json
  check('request stored under caller org, not body org', adminView.find((r) => r.id === reqA.json.id)?.organizationId === orgA.id)
  const listA = (await call('GET', '/api/access-requests', extA)).json
  check('org A sees only its own requests', listA.some((r) => r.id === reqA.json.id) && !listA.some((r) => r.id === reqB.json.id))
  check('org A cannot cancel org B request', (await call('POST', `/api/access-requests/${reqB.json.id}/cancel`, extA)).status === 404)
  check('external cannot approve', (await call('POST', `/api/access-requests/${reqB.json.id}/approve`, extB, {})).status === 403)
  check('admin approves using requested API', (await call('POST', `/api/access-requests/${reqB.json.id}/approve`, admin, { comment: 'test' })).status === 200)
  const apisB = (await call('GET', '/api/apis', extB)).json
  check('org B now sees B', apisB.length === 1 && apisB[0].id === B.id)
  check('org B: B removed from available after grant', (await call('GET', '/api/available-apis', extB)).json.length === 0)
  check('org A unaffected by org B grant', (await call('GET', '/api/apis', extA)).json.length === 1)
  await call('POST', `/api/access-requests/${reqA.json.id}/cancel`, extA)

  // Admin-only surfaces
  for (const [label, token] of [['employee', employee], ['external', extA]]) {
    check(`${label} cannot list organizations`, (await call('GET', '/api/organizations', token)).status === 403)
    check(`${label} cannot list users`, (await call('GET', '/api/workbench-users', token)).status === 403)
  }
  check('internal user gets 403 on available-apis', (await call('GET', '/api/available-apis', employee)).status === 403)

  // Users
  const users = (await call('GET', '/api/workbench-users', admin)).json
  const userA = users.find((u) => u.organizationId === orgA.id)
  check('admin lists real users with org', Boolean(userA) && userA.role === 'EXTERNAL_DEVELOPER')
  check('external user cannot become admin', (await call('PATCH', `/api/workbench-users/${userA.id}`, admin, { organizationId: orgA.id, role: 'ADMIN' })).status === 400)
  check('external user cannot become employee', (await call('PATCH', `/api/workbench-users/${userA.id}`, admin, { organizationId: orgA.id, role: 'VIEWER' })).status === 400)
  check('no-org user must be UNASSIGNED', (await call('PATCH', `/api/workbench-users/${userA.id}`, admin, { organizationId: null, role: 'EXTERNAL_DEVELOPER' })).status === 400)
  check('suspend external user', (await call('PATCH', `/api/workbench-users/${userA.id}`, admin, { organizationId: orgA.id, role: 'EXTERNAL_DEVELOPER', isActive: false })).status === 200)
  check('suspended user session blocked', (await call('GET', '/api/apis', extA)).status === 401)
  check('reactivate user', (await call('PATCH', `/api/workbench-users/${userA.id}`, admin, { organizationId: orgA.id, role: 'EXTERNAL_DEVELOPER', isActive: true })).status === 200)
  const activeAdmins = users.filter((u) => u.role === 'ADMIN' && u.isActive && u.organizationType === 'internal' && u.organizationActive)
  if (activeAdmins.length === 1) check('last admin cannot be demoted', (await call('PATCH', `/api/workbench-users/${activeAdmins[0].id}`, admin, { organizationId: 'coaction', role: 'VIEWER' })).status === 409)
  else console.log('SKIP last-admin guard (', activeAdmins.length, 'active admins; not demoting real admins )')

  // Deactivation / reactivation
  check('deactivate org A', (await call('POST', `/api/organizations/${orgA.id}/deactivate`, admin)).status === 200)
  check('existing org A session blocked from APIs', (await call('GET', '/api/apis', extA)).status === 403)
  check('existing org A session blocked from specs', (await call('GET', `/api/catalog/${B.id}/openapi`, extA)).status === 403)
  check('existing org A session blocked from requests', (await call('GET', '/api/access-requests', extA)).status === 403)
  check('inactive org hidden from persona list', !(await call('GET', '/api/auth/dev/personas')).json.find((p) => p.key === 'external').organizations.some((o) => o.id === orgA.id))
  check('cannot sign in to inactive org persona', (await call('POST', '/api/auth/dev/persona', null, { persona: 'external', organizationId: orgA.id })).status === 400)
  check('org B unaffected', (await call('GET', '/api/apis', extB)).status === 200)
  check('reactivate without confirmation → 400', (await call('POST', `/api/organizations/${orgA.id}/reactivate`, admin, {})).status === 400)
  check('reactivate with confirmation', (await call('POST', `/api/organizations/${orgA.id}/reactivate`, admin, { confirm: true })).status === 200)
  check('org A access restored after review', (await call('GET', '/api/apis', extA)).json.length === 1)

  // Rename and unlisting
  check('rename org B', (await call('PATCH', `/api/organizations/${orgB.id}`, admin, { name: `ZZ Test Org B renamed ${stamp}` })).status === 200)
  check('rename to existing name → 409', (await call('PATCH', `/api/organizations/${orgB.id}`, admin, { name: orgA.name })).status === 409)
  check('set A internal for org A', (await call('PUT', `/api/organizations/${orgA.id}/apis/${A.id}`, admin, { state: 'internal' })).status === 200)
  check('org A: A no longer available', (await call('GET', '/api/available-apis', extA)).json.length === 0)
  check('granted → discoverable revokes', (await call('PUT', `/api/organizations/${orgA.id}/apis/${B.id}`, admin, { state: 'discoverable', publicName: 'Public B' })).status === 200)
  check('org A lost B docs after revoke', (await call('GET', `/api/catalog/${B.id}/openapi`, extA)).status === 404)

  const orgs = (await call('GET', '/api/organizations', admin)).json
  const summary = orgs.find((o) => o.id === orgB.id)
  check('org summary counts', summary.userCount === 1 && summary.grants.length === 1 && summary.pendingRequests === 0)

  // Generated draft approved for external use (temporary; withdrawn in cleanup)
  if (draft && !draft.discovery.externalApproval && draft.discovery.generated?.valid) {
    check('employee cannot approve external use', (await call('POST', `/api/catalog/${draft.id}/external-approval`, employee)).status === 403)
    check('external cannot approve external use', (await call('POST', `/api/catalog/${draft.id}/external-approval`, extA)).status === 403)
    check('official spec cannot be "approved"', [400, 404].includes((await call('POST', `/api/catalog/${A.id}/external-approval`, admin)).status))
    check('admin approves draft for external use', (await call('POST', `/api/catalog/${draft.id}/external-approval`, admin)).status === 200)
    approvedDraftId = draft.id
    const listed = (await call('GET', '/api/apis', admin)).json.find((item) => item.id === draft.id)
    check('approval recorded as current', listed.discovery.externalApproval?.current === true)
    check('org A does not see approved draft before grant', (await call('GET', `/api/catalog/${draft.id}/openapi`, extA)).status === 404)
    check('approved draft can be granted', (await call('PUT', `/api/organizations/${orgA.id}/apis/${draft.id}`, admin, { state: 'granted' })).status === 200)
    const shown = (await call('GET', '/api/apis', extA)).json.find((item) => item.id === draft.id)
    check('org A sees approved draft without repository metadata', Boolean(shown) && !('discovery' in shown) && !('externalVariant' in shown))
    const served = (await call('GET', `/api/catalog/${draft.id}/openapi`, extA)).json
    const generated = (await call('GET', `/api/catalog/${draft.id}/openapi-draft`, admin)).json
    check('org A receives the approved contract, sanitized (same operations, no x- source fields)', JSON.stringify(Object.keys(served?.paths || {})) === JSON.stringify(Object.keys(generated?.paths || {})) && !JSON.stringify(served).includes('"x-'), draft.id)
    check('org A still cannot read source evidence', (await call('GET', `/api/catalog/${draft.id}/openapi-draft`, extA)).status === 403)
    check('org B cannot see approved draft', (await call('GET', `/api/catalog/${draft.id}/openapi`, extB)).status === 404)
    check('withdraw blocked while granted', (await call('DELETE', `/api/catalog/${draft.id}/external-approval`, admin)).status === 409)
    check('set approved draft internal', (await call('PUT', `/api/organizations/${orgA.id}/apis/${draft.id}`, admin, { state: 'internal' })).status === 200)
    check('withdraw approval', (await call('DELETE', `/api/catalog/${draft.id}/external-approval`, admin)).status === 204)
    approvedDraftId = null
    check('withdrawn draft cannot be granted', (await call('PUT', `/api/organizations/${orgA.id}/apis/${draft.id}`, admin, { state: 'granted' })).status === 400)
  } else console.log('SKIP draft approval checks (no unapproved valid draft)')
} catch (error) {
  failed += 1
  console.log('FAIL unexpected error', error.message)
} finally {
  if (orgIds.length) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM api_access_requests WHERE organization_id = ANY($1)', [orgIds])
      await client.query('DELETE FROM workbench_users WHERE organization_id = ANY($1)', [orgIds])
      // Explicit: ON DELETE CASCADE did not fire on this database during testing.
      await client.query('DELETE FROM api_access_grants WHERE organization_id = ANY($1)', [orgIds])
      await client.query('DELETE FROM api_discoverability WHERE organization_id = ANY($1)', [orgIds])
      for (const id of orgIds) await client.query('UPDATE api_documents SET shared_with = array_remove(shared_with, $1) WHERE $1 = ANY(shared_with)', [id])
      await client.query('DELETE FROM organizations WHERE id = ANY($1)', [orgIds])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      failed += 1
      console.log('FAIL cleanup', error.message)
    } finally {
      client.release()
    }
    const left = await pool.query(
      `SELECT (SELECT COUNT(*) FROM organizations WHERE id = ANY($1))::int AS orgs,
              (SELECT COUNT(*) FROM workbench_users WHERE organization_id = ANY($1))::int AS users,
              (SELECT COUNT(*) FROM api_access_grants WHERE organization_id = ANY($1))::int AS grants,
              (SELECT COUNT(*) FROM api_discoverability WHERE organization_id = ANY($1))::int AS listed,
              (SELECT COUNT(*) FROM api_access_requests WHERE organization_id = ANY($1))::int AS requests,
              (SELECT COUNT(*) FROM workbench_audit_log WHERE organization_id = ANY($1))::int AS audit`,
      [orgIds],
    )
    const row = left.rows[0]
    check('cleanup removed test orgs, users, grants, listings, requests', row.orgs + row.users + row.grants + row.listed + row.requests === 0, JSON.stringify(row))
    console.log(`audit rows kept for test orgs: ${row.audit}`)
  }
  if (approvedDraftId) check('restore: draft approval withdrawn', (await call('DELETE', `/api/catalog/${approvedDraftId}/external-approval`, admin)).status === 204)
  await pool.end()
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll multi-organization checks passed')
process.exit(failed ? 1 : 0)
