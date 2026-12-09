// Try it out proxy + smart upload backend checks against a running dev backend (development mode, localhost allowed by policy).
// Run: node scripts/test-try-it.mjs   (starts its own echo server on :5299, registers it as a QA environment of the booking API,
// and removes the environment, its log rows and test documents afterwards)
import 'dotenv/config'
import http from 'node:http'
import pg from 'pg'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const SPEC = 'coaction-booking-api'
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const echo = http.createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ method: req.method, url: req.url, authorization: req.headers.authorization || null, cookie: req.headers.cookie || null, body }))
  })
})
await new Promise((resolve) => echo.listen(5299, resolve))

async function call(method, path, token, { body, headers = {}, raw } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(raw ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: raw || (body ? JSON.stringify(body) : undefined),
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}
const login = async (persona, organizationId) => (await call('POST', '/api/auth/dev/persona', null, { body: { persona, organizationId } })).json?.token

const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined })
const started = (await pool.query('SELECT NOW() AS now')).rows[0].now
const admin = await login('admin')
const employee = await login('employee')
const ext = await login('external', 'stratosure')
const docIds = []
let envId = null

try {
  const env = await call('POST', '/api/api-environments', admin, { body: { specId: SPEC, tier: 'qa', name: 'QA', baseUrl: 'http://localhost:5299' } })
  envId = env.json?.id
  check('test environment approved by policy', env.status === 201 && env.json.approved && env.json.status === 'reachable', JSON.stringify(env.json))
  const T = `/api/try/${SPEC}/${envId}`
  const apis = (await call('GET', '/api/apis', admin)).json
  check('booking API marked tryable', apis.find((a) => a.id === SPEC)?.tryable === true)
  const other = apis.find((a) => a.id !== SPEC && !a.tryable)

  // Try it out
  const plain = await call('GET', `${T}/v1/booking/health/healthcheck`, admin)
  check('admin call reaches the test environment', plain.status === 200 && plain.json?.url === '/v1/booking/health/healthcheck', JSON.stringify(plain))
  check('Workbench session and cookies are not forwarded', plain.json?.authorization === null && plain.json?.cookie === null)
  const withToken = await call('GET', `${T}/v1/booking/health/repocheck`, admin, { headers: { 'X-Api-Authorization': 'Bearer api-token-123' } })
  check('API token forwarded as Authorization', withToken.json?.authorization === 'Bearer api-token-123')
  const post = await call('POST', `${T}/v1/booking/bordereaux/validate`, admin, { body: { hello: 'world' } })
  check('POST body forwarded', post.status === 200 && JSON.parse(post.json?.body || '{}').hello === 'world')
  check('query string forwarded', (await call('GET', `${T}/v1/booking/bordereaux/abc/status?responseDetail=Business`, admin)).json?.url === '/v1/booking/bordereaux/abc/status?responseDetail=Business')
  check('undocumented path rejected', (await call('GET', `${T}/v1/admin/secrets`, admin)).status === 404)
  check('undocumented method rejected', (await call('DELETE', `${T}/v1/booking/health/healthcheck`, admin)).status === 404)
  if (other) check('another API cannot use this environment', [403, 409].includes((await call('GET', `/api/try/${other.id}/${envId}/anything`, admin)).status))
  check('employee can try', (await call('GET', `${T}/v1/booking/health/version`, employee)).status === 200)
  check('external org needs an environment allowed for external use', (await call('GET', `${T}/v1/booking/health/healthcheck`, ext)).status === 403)
  await call('PATCH', `/api/api-environments/${envId}`, admin, { body: { externalAllowed: true } })
  check('external org with grant can try an external-allowed environment', (await call('GET', `${T}/v1/booking/health/healthcheck`, ext)).status === 200)
  if (other) check('external org without grant → 404', (await call('GET', `/api/try/${other.id}/${envId}/anything`, ext)).status === 404)
  check('anonymous → 401', (await call('GET', `${T}/v1/booking/health/healthcheck`, null)).status === 401)

  // Usage tracking
  const usage = (await call('GET', `/api/apis/${SPEC}/usage`, admin)).json
  check('usage counts Try it out calls', usage?.last7 >= 7 && usage?.callers >= 3, JSON.stringify(usage))
  check('external cannot read usage', (await call('GET', `/api/apis/${SPEC}/usage`, ext)).status === 403)
  const logs = (await pool.query(`SELECT request_body, response_body, user_email, status_code FROM api_call_logs WHERE source = 'Workbench Try it out' AND called_at >= $1`, [started])).rows
  check('calls logged with metadata only (no bodies)', logs.length >= 7 && logs.every((row) => row.response_body === null && Object.keys(row.request_body || {}).sort().join() === 'environmentId,organizationId,specId'))
  check('external call logged with its organization', logs.some((row) => row.request_body?.organizationId === 'stratosure'))

  // Smart upload backend
  const file = `# Field Mapping Guide\n\nVersion: 2.1\n\nThis guide maps partner bordereaux fields to Coaction policy fields. ${Date.now()}\n`
  const up = await call('POST', `/api/apis/${SPEC}/documents`, admin, {
    raw: file,
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'Field_Mapping_Guide_v2.1.md', 'X-Title': encodeURIComponent('Field Mapping Guide'), 'X-Tags': encodeURIComponent('Field mapping,Test'), 'X-Version': '2.1', 'X-Comment-Templates': encodeURIComponent('Initial upload,Not a template'), 'X-Comment': encodeURIComponent('First drop') },
  })
  check('upload with metadata', up.status === 201, JSON.stringify(up.json))
  if (up.json?.id) docIds.push(up.json.id)
  check('metadata stored (unknown template dropped)', up.json?.title === 'Field Mapping Guide' && up.json?.version === '2.1' && up.json?.tags?.join() === 'Field mapping,Test' && up.json?.comments?.[0]?.templates?.join() === 'Initial upload' && up.json?.comments?.[0]?.text === 'First drop' && /^[a-f0-9]{64}$/.test(up.json?.contentHash || ''))
  check('zero-typing upload works', (await (async () => {
    const r = await call('POST', `/api/apis/${SPEC}/documents`, admin, { raw: `plain ${Date.now()}`, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'notes.txt' } })
    if (r.json?.id) docIds.push(r.json.id)
    return r.status === 201 && r.json.title === 'notes' && r.json.tags.length === 0
  })()))
  const dup = await call('POST', `/api/apis/${SPEC}/documents`, admin, { raw: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'copy.md' } })
  check('identical content rejected', dup.status === 409, JSON.stringify(dup.json))
  const v2 = await call('POST', `/api/apis/${SPEC}/documents`, admin, { raw: `${file}\nupdated`, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'Field_Mapping_Guide_v2.2.md', 'X-Previous-Id': String(up.json?.id), 'X-Version': '2.2', 'X-Comment-Templates': encodeURIComponent('Updated version') } })
  if (v2.json?.id) docIds.push(v2.json.id)
  check('new version linked to previous', v2.status === 201 && v2.json.previousId === up.json?.id)
  const list = (await call('GET', `/api/apis/${SPEC}/documents`, admin)).json
  check('history and comments preserved', list.documents.some((d) => d.id === up.json?.id && d.comments.length === 1) && list.commentTemplates.length === 7)
  check('previous version from another API rejected', (await call('POST', `/api/apis/${apis.find((a) => a.id !== SPEC).id}/documents`, admin, { raw: `x ${Date.now()}`, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'x.txt', 'X-Previous-Id': String(up.json?.id) } })).status === 400)
  await call('PUT', `/api/documents/${v2.json?.id}/shares/stratosure`, admin)
  const extDocs = (await call('GET', `/api/apis/${SPEC}/documents`, ext)).json
  const shared = extDocs.documents.find((d) => d.id === v2.json?.id)
  check('documents stay internal unless shared', extDocs.documents.every((d) => d.id === v2.json?.id))
  check('external sees no tags, comments, hashes or uploader', shared && !('comments' in shared) && !('tags' in shared) && !('contentHash' in shared) && !('uploadedBy' in shared))
} catch (error) {
  failed += 1
  console.log('FAIL unexpected error', error.message)
} finally {
  for (const id of docIds) await call('DELETE', `/api/documents/${id}`, admin)
  if (envId) await call('DELETE', `/api/api-environments/${envId}`, admin)
  const removed = await pool.query(`DELETE FROM api_call_logs WHERE source = 'Workbench Try it out' AND called_at >= $1`, [started])
  console.log(`cleanup: ${docIds.length} test documents deleted, ${removed.rowCount} test call logs removed`)
  await pool.end()
  echo.close()
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll Try it out and smart upload checks passed')
process.exit(failed ? 1 : 0)
