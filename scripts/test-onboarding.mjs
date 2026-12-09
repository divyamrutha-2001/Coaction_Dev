// Self-service onboarding as a non-admin API Configurator, against a running dev backend. Run: node scripts/test-onboarding.mjs
// Re-onboards one existing repository (admin removes its source, the configurator reconnects it), adds a test environment backed by a
// local echo server, and checks discovery, environments, Try it out, usage, sync idempotency and authorization. Restores everything it changes.
import 'dotenv/config'
import http from 'node:http'
import pg from 'pg'
import { syncDiscoveredEnvironments } from '../backend/environments.js'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const REPO = process.env.ONBOARD_REPO || 'Note Api'
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const echo = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ method: req.method, url: req.url, authorization: req.headers.authorization || null, cookie: req.headers.cookie || null }))
})
await new Promise((resolve) => echo.listen(5299, resolve))

async function call(method, path, token, body, headers = {}) {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}
const login = async (persona, organizationId) => (await call('POST', '/api/auth/dev/persona', null, { persona, organizationId })).json?.token
const waitFor = async (token, sourceId) => {
  for (let i = 0; i < 200; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const job = (await call('GET', `/api/catalog-sources/${sourceId}/discovery`, token)).json
    if (job && !['running', 'queued'].includes(job.status)) return job
  }
  return null
}

const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined })
const q = (sql, params) => pool.query(sql, params)
const started = (await q('SELECT NOW() AS now')).rows[0].now
const admin = await login('admin')
const employee = await login('employee')
const ext = await login('external', 'stratosure')
const originalPolicy = (await call('GET', '/api/settings/network-policy', admin)).json
const employeeUser = (await call('GET', '/api/workbench-users', admin)).json.find((user) => /^dev\.employee@/i.test(user.email))
const createdEnvs = []
let reviewedHere = null

try {
  check('admin sets network policy', (await call('PUT', '/api/settings/network-policy', admin, { allowedHostSuffixes: ['.coactionspecialty.com'], allowLocalhost: true, allowPrivateNetworks: true, allowedPorts: [443], allowProduction: false, autoValidate: true })).status === 200)
  check('employee becomes API Configurator', (await call('PATCH', `/api/workbench-users/${employeeUser.id}`, admin, { organizationId: 'coaction', role: 'CONFIGURATOR', isActive: true })).status === 200)
  const me = (await call('GET', '/api/auth/me', employee)).json.user
  check('configurator is internal, not admin, can configure', me.level === 'internal' && me.canConfigure === true)

  // Re-onboard an existing repository end to end
  const old = (await call('GET', '/api/catalog-sources', employee)).json.find((source) => source.repository === REPO)
  check(`repository "${REPO}" was connected`, Boolean(old))
  const apiIdsBefore = (await q(`SELECT id FROM discovered_apis WHERE source_id = $1`, [old.id])).rows.map((row) => row.id)
  const grantsBefore = (await q('SELECT organization_id, spec_id FROM api_access_grants WHERE spec_id = ANY($1::text[]) ORDER BY 1, 2', [apiIdsBefore])).rows
  check('configurator cannot remove a source', (await call('DELETE', `/api/catalog-sources/${old.id}`, employee)).status === 403)
  check('admin removes the source', (await call('DELETE', `/api/catalog-sources/${old.id}`, admin)).status === 204)
  const repos = (await call('GET', '/api/catalog-sources/repositories', employee)).json
  const pick = repos.find((repo) => repo.repository === REPO)
  check('repository picker lists the repo as not connected', pick && pick.connected === false)
  const created = await call('POST', '/api/catalog-sources', employee, { name: pick.repository, organizationUrl: pick.organizationUrl, project: pick.project, repository: pick.repository, branch: pick.defaultBranch, catalogPath: '/', syncMode: 'On schedule' })
  check('configurator connects the repository', created.status === 201, JSON.stringify(created.json))
  const sourceId = created.json.source.id
  const job = await waitFor(employee, sourceId)
  check('automatic discovery completes', job?.status === 'completed', job?.error)
  check('scheduled sync enabled', created.json.source.syncMode === 'On schedule')
  const apiIds = (await q(`SELECT id FROM discovered_apis WHERE source_id = $1 AND status = 'active'`, [sourceId])).rows.map((row) => row.id)
  check('API Library entry restored with the same stable ID', apiIds.length > 0 && apiIds.every((id) => apiIdsBefore.includes(id)), JSON.stringify({ apiIds, apiIdsBefore }))
  const specId = apiIds[0]
  const library = (await call('GET', '/api/apis', employee)).json
  const item = library.find((entry) => entry.id === specId)
  check('API visible in the library', Boolean(item))
  check('no duplicate API rows for the repository', (await q(`SELECT COUNT(*)::int AS n FROM discovered_apis WHERE lower(repository) = lower($1)`, [REPO])).rows[0].n === apiIdsBefore.length)
  const discovered = (await call('GET', '/api/api-environments', employee)).json.environments.filter((env) => env.specId === specId)
  check('environment candidates discovered automatically', discovered.some((env) => env.source === 'discovered'), JSON.stringify(discovered.map((env) => [env.name, env.baseUrl, env.sourceDetail?.file])))
  console.log('   discovered:', discovered.map((env) => `${env.name} ${env.baseUrl} [${env.status}] from ${env.sourceDetail?.file}`).join(' | ') || 'none')

  // Configure the missing URL (same API the UI uses)
  const added = await call('POST', '/api/api-environments', employee, { specId, tier: 'qa', name: 'QA', baseUrl: 'http://localhost:5299' })
  check('configurator adds an environment; validated and approved by policy', added.status === 201 && added.json.status === 'reachable' && added.json.approved && added.json.enabled, JSON.stringify(added.json))
  if (added.json?.id) createdEnvs.push(added.json.id)
  check('duplicate environment URL rejected', (await call('POST', '/api/api-environments', employee, { specId, tier: 'qa', baseUrl: 'http://localhost:5299/' })).status === 409)

  const subPath = await (async () => {
    const spec = (await call('GET', `/api/catalog/${specId}/openapi-draft`, employee)).json
    const path = Object.keys(spec?.paths || {}).find((p) => spec.paths[p].get) || ''
    return path.replace(/\{[^}]*version[^}]*\}/i, '1').replace(/\{[^}]+\}/g, 'x')
  })()
  const approvalBefore = (await q(`SELECT curated ? 'externalApproval' AS reviewed FROM discovered_apis WHERE id = $1`, [specId])).rows[0].reviewed
  if (!approvalBefore) {
    check('unreviewed generated contract cannot be executed', (await call('GET', `/api/try/${specId}/${added.json.id}${subPath}`, employee)).status === 409)
    check('configurator marks the generated contract reviewed', (await call('POST', `/api/catalog/${specId}/external-approval`, employee)).status === 200)
    reviewedHere = specId
  }
  const ready = (await call('GET', '/api/apis', employee)).json.find((entry) => entry.id === specId)
  check('API becomes executable without restart', ready.tryable === true && ready.tryEnvironments.some((env) => env.id === added.json.id))
  const run = await call('GET', `/api/try/${specId}/${added.json.id}${subPath}`, employee, null, { 'X-Api-Authorization': 'Bearer api-token' })
  check('Try it out reaches the approved environment', run.status === 200 && run.json?.url === subPath, JSON.stringify(run))
  check('API token forwarded; Workbench session and cookies are not', run.json?.authorization === 'Bearer api-token' && run.json?.cookie === null)
  check('undocumented operation rejected', (await call('GET', `/api/try/${specId}/${added.json.id}/admin/secrets`, employee)).status === 404)
  const usage = (await call('GET', `/api/apis/${specId}/usage`, employee)).json
  check('usage metrics count the call', usage.last7 >= 1, JSON.stringify(usage))
  const log = (await q(`SELECT environment, request_body, response_body FROM api_call_logs WHERE called_at >= $1 AND request_body->>'specId' = $2 ORDER BY id DESC LIMIT 1`, [started, specId])).rows[0]
  check('call logged with environment, no bodies or tokens', log?.environment === 'QA' && log.response_body === null && !JSON.stringify(log.request_body).includes('api-token'))

  // Unauthorized destinations
  const evil = await call('POST', '/api/api-environments', employee, { specId, tier: 'uat', baseUrl: 'https://evil.example.org' })
  if (evil.json?.id) createdEnvs.push(evil.json.id)
  check('destination outside policy stays blocked', evil.status === 201 && evil.json.status === 'blocked' && !evil.json.approved)
  check('blocked destination cannot be approved', (await call('POST', `/api/api-environments/${evil.json.id}/approve`, employee)).status === 403)
  check('blocked destination cannot be executed', (await call('GET', `/api/try/${specId}/${evil.json.id}${subPath}`, employee)).status === 403)
  const meta = await call('POST', '/api/api-environments', employee, { specId, tier: 'custom', baseUrl: 'https://169.254.169.254' })
  if (meta.json?.id) createdEnvs.push(meta.json.id)
  check('metadata IP blocked', meta.json?.status === 'blocked')
  const prod = await call('POST', '/api/api-environments', employee, { specId, tier: 'production', baseUrl: 'http://localhost:5299/prod' })
  if (prod.json?.id) createdEnvs.push(prod.json.id)
  check('production is not auto-approved', prod.status === 201 && !prod.json.approved)
  check('configurator cannot approve production', (await call('POST', `/api/api-environments/${prod.json.id}/approve`, employee)).status === 403)
  check('configurator cannot change the network policy', (await call('PUT', '/api/settings/network-policy', employee, { allowedHostSuffixes: ['.example.org'] })).status === 403)
  check('configurator cannot allow external use', (await call('PATCH', `/api/api-environments/${added.json.id}`, employee, { externalAllowed: true })).status === 403)
  check('configurator cannot import .env mappings', (await call('POST', '/api/api-environments/import-env', employee)).status === 403)
  check('external org without grant cannot execute', (await call('GET', `/api/try/${specId}/${added.json.id}${subPath}`, ext)).status === 404)
  check('external org cannot read environments', (await call('GET', '/api/api-environments', ext)).status === 403)

  // Re-sync is idempotent and keeps approved configuration
  const before = (await q('SELECT id, base_url, approved FROM api_environments WHERE spec_id = $1 ORDER BY id', [specId])).rows
  await call('POST', `/api/catalog-sources/${sourceId}/sync`, employee, { force: true })
  check('re-sync completes', (await waitFor(employee, sourceId))?.status === 'completed')
  const after = (await q('SELECT id, base_url, approved FROM api_environments WHERE spec_id = $1 ORDER BY id', [specId])).rows
  check('re-sync creates no duplicate environments', after.length === before.length, `${before.length} → ${after.length}`)
  check('approved environment preserved', after.find((env) => env.id === added.json.id)?.approved === true)
  check('API grants preserved', JSON.stringify((await q('SELECT organization_id, spec_id FROM api_access_grants WHERE spec_id = ANY($1::text[]) ORDER BY 1, 2', [apiIdsBefore])).rows) === JSON.stringify(grantsBefore))

  // Changed discovered URL of an approved environment is flagged, not applied
  const fake = 'zz-test-onboarding-spec'
  await syncDiscoveredEnvironments(q, fake, [{ url: 'https://a.coactionspecialty.com', tier: 'qa', name: 'QA', sourceType: 'pipeline', file: '/p.yml', key: 'line 1', sourceKey: 'pipeline:/p.yml:line 1' }])
  await q(`UPDATE api_environments SET approved = true WHERE spec_id = $1`, [fake])
  await syncDiscoveredEnvironments(q, fake, [{ url: 'https://b.coactionspecialty.com', tier: 'qa', name: 'QA', sourceType: 'pipeline', file: '/p.yml', key: 'line 1', sourceKey: 'pipeline:/p.yml:line 1' }])
  const flagged = (await q('SELECT base_url, pending_url FROM api_environments WHERE spec_id = $1', [fake])).rows
  check('changed URL flagged for review, approved URL kept', flagged.length === 1 && flagged[0].base_url === 'https://a.coactionspecialty.com' && flagged[0].pending_url === 'https://b.coactionspecialty.com')
  await q('DELETE FROM api_environments WHERE spec_id = $1', [fake])

  // Plain employees cannot configure
  await call('PATCH', `/api/workbench-users/${employeeUser.id}`, admin, { organizationId: 'coaction', role: 'VIEWER', isActive: true })
  check('employee without the role cannot add environments', (await call('POST', '/api/api-environments', employee, { specId, tier: 'uat', baseUrl: 'http://localhost:5299/x' })).status === 403)
  check('employee without the role cannot connect repositories', (await call('POST', '/api/catalog-sources', employee, { repository: 'x' })).status === 403)
} catch (error) {
  failed += 1
  console.log('FAIL unexpected error', error.stack)
} finally {
  for (const id of createdEnvs) await call('DELETE', `/api/api-environments/${id}`, admin)
  if (reviewedHere) await call('DELETE', `/api/catalog/${reviewedHere}/external-approval`, admin)
  await call('PUT', '/api/settings/network-policy', admin, originalPolicy)
  if (employeeUser) await call('PATCH', `/api/workbench-users/${employeeUser.id}`, admin, { organizationId: 'coaction', role: 'VIEWER', isActive: true })
  const removed = await q(`DELETE FROM api_call_logs WHERE called_at >= $1 AND source = 'Workbench Try it out'`, [started])
  console.log(`cleanup: ${createdEnvs.length} test environments removed, review ${reviewedHere ? 'withdrawn' : 'unchanged'}, policy restored, employee back to VIEWER, ${removed.rowCount} test call logs removed`)
  await pool.end()
  echo.close()
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll onboarding checks passed')
process.exit(failed ? 1 : 0)
