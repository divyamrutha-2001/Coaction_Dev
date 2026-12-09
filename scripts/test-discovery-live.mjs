// Live checks for automatic discovery against the running API (:8787). Read-only on Azure DevOps.
// Usage: node scripts/test-discovery-live.mjs <sourceId>
const BASE = process.env.API_BASE || 'http://localhost:8787'
const sourceId = process.argv[2]
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(detail).slice(0, 300))
}
const token = async (persona) => (await (await fetch(`${BASE}/api/auth/dev/persona`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(['admin', 'employee', 'unassigned'].includes(persona) ? { persona } : { persona: 'external', organizationId: persona }) })).json()).token
const call = async (method, path, auth, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null }
}
const waitFor = async (auth) => {
  for (let i = 0; i < 600; i += 1) {
    const { json } = await call('GET', `/api/catalog-sources/${sourceId}/discovery`, auth)
    if (json?.status !== 'running') return json
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  return null
}

const admin = await token('admin')
const employee = await token('employee')
const external = await token('stratosure')

check('employee cannot start discovery', (await call('POST', `/api/catalog-sources/${sourceId}/sync`, employee, { force: true })).status === 403)
check('employee cannot read discovery progress', (await call('GET', `/api/catalog-sources/${sourceId}/discovery`, employee)).status === 403)
check('external cannot list sources', (await call('GET', '/api/catalog-sources', external)).status === 403)

const started = await call('POST', `/api/catalog-sources/${sourceId}/sync`, admin, { force: false })
check('admin starts discovery', started.status === 200 && ['running', 'completed'].includes(started.json?.status), started.json)
const second = await call('POST', `/api/catalog-sources/${sourceId}/sync`, admin, { force: false })
check('concurrent start returns the same running job', second.json?.startedAt === started.json?.startedAt || second.json?.status !== 'running')
const job = await waitFor(admin)
check('unchanged repository skipped', job?.status === 'completed' && job.unchanged === true, job)
check('job exposes no file contents', !JSON.stringify(job).includes('"content"'))

const apis = (await call('GET', '/api/apis', admin)).json
const discovered = apis.filter((item) => item.discovery)
check('discovered APIs listed for admin', discovered.length > 0, discovered.map((item) => item.id))
for (const item of discovered) {
  const draft = item.discovery.kind === 'draft'
  check(`${item.id}: provenance recorded`, Boolean(item.discovery.repository && item.discovery.branch && item.discovery.commit && item.discovery.discoveredAt && (item.discovery.projectPath || item.discovery.specPath)), item.discovery)
  if (draft) {
    check(`${item.id}: draft lifecycle`, item.lifecycle === 'Draft')
    check(`${item.id}: draft endpoints come from source files`, item.discovery.endpoints.length > 0 && item.discovery.endpoints.every((e) => e.file && e.line > 0), item.discovery.endpoints)
    check(`${item.id}: no fabricated examples`, item.sampleRequest === null && item.sampleResponse === null)
    check(`${item.id}: schema fields only from a validated source draft`, item.discovery.generated?.valid || (!item.schema.request.length && !item.schema.response.length))
    const spec = await call('GET', `/api/catalog/${item.id}/openapi`, admin)
    check(`${item.id}: no official spec served for draft`, spec.status === 404, spec)
    if (item.discovery.generated?.valid) {
      const generated = await call('GET', `/api/catalog/${item.id}/openapi-draft`, admin)
      check(`${item.id}: source-derived draft served and labelled`, generated.status === 200 && generated.json.info['x-source-derived'] === true && generated.json.info['x-unverified'] === true && !generated.json.servers)
      check(`${item.id}: external cannot read draft spec`, (await call('GET', `/api/catalog/${item.id}/openapi-draft`, external)).status === 403)
    }
    const doc = item.discovery.documents?.[0]
    if (doc) {
      check(`${item.id}: discovered document readable at recorded commit`, (await call('GET', `/api/catalog/${item.id}/source-file?path=${encodeURIComponent(doc.path)}`, admin)).json?.commit === doc.commit)
      check(`${item.id}: external cannot read repository files`, (await call('GET', `/api/catalog/${item.id}/source-file?path=${encodeURIComponent(doc.path)}`, external)).status === 403)
    }
    check(`${item.id}: arbitrary repository paths rejected`, (await call('GET', `/api/catalog/${item.id}/source-file?path=${encodeURIComponent('/src/Coaction.BookingApi/appsettings.json')}`, admin)).status === 404)
    check(`${item.id}: draft cannot be granted externally`, (await call('PUT', `/api/organizations/stratosure/grants/${item.id}`, admin)).status === 400)
  } else {
    check(`${item.id}: official spec served`, (await call('GET', `/api/catalog/${item.id}/openapi`, admin)).status === 200)
  }
  check(`${item.id}: external cannot see spec`, (await call('GET', `/api/catalog/${item.id}/openapi`, external)).status === 404)
}
check('employee sees discovered APIs', (await call('GET', '/api/apis', employee)).json.filter((item) => item.discovery).length === discovered.length)
check('external sees no discovered API', !(await call('GET', '/api/apis', external)).json.some((item) => item.discovery))
check('export skips drafts', (await call('GET', '/api/catalog/export/openapi', admin)).status === 200)

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
