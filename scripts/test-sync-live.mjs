// Live checks for scheduled catalog sync against the running API. Read-only on Azure DevOps.
// Usage: node scripts/test-sync-live.mjs <sourceId>   (server started with DISCOVERY_TICK_MS=15000 for a quick scheduler check)
const BASE = process.env.API_BASE || 'http://localhost:8787'
const sourceId = process.argv[2]
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(detail).slice(0, 300))
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const token = async (persona) => (await (await fetch(`${BASE}/api/auth/dev/persona`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(['admin', 'employee', 'unassigned'].includes(persona) ? { persona } : { persona: 'external', organizationId: persona }) })).json()).token
const call = async (method, path, auth, body) => {
  const res = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${auth}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  return { status: res.status, json: text ? JSON.parse(text) : null }
}
const admin = await token('admin')
const employee = await token('employee')
const external = await token('stratosure')
const source = async () => (await call('GET', '/api/catalog-sources', admin)).json.find((entry) => entry.id === sourceId)
const waitDone = async () => {
  for (let i = 0; i < 300; i += 1) {
    const { json } = await call('GET', `/api/catalog-sources/${sourceId}/discovery`, admin)
    if (json?.status !== 'running') return json
    await sleep(1000)
  }
  return null
}
const booking = async () => (await call('GET', '/api/apis', admin)).json.filter((item) => item.discovery?.repository === 'BookingAPI')

const original = await source()
check('source exposes interval, history and schedule fields', original && 'syncIntervalMinutes' in original && Array.isArray(original.syncHistory) && 'nextSyncAt' in original)
await waitDone()
const before = await booking()
const historyBefore = before[0]?.changelog.length

await call('POST', `/api/catalog-sources/${sourceId}/sync`, admin, { force: false })
const run1 = await waitDone()
await call('POST', `/api/catalog-sources/${sourceId}/sync`, admin, { force: false })
const run2 = await waitDone()
check('repeated manual sync on unchanged commit is skipped', run1?.unchanged && run2?.unchanged, [run1?.skipReason, run2?.skipReason])
await call('POST', `/api/catalog-sources/${sourceId}/sync`, admin, { force: true })
const run3 = await waitDone()
check('forced re-analysis of unchanged content updates nothing', run3?.status === 'completed' && run3.apis.every((entry) => entry.action === 'unchanged'), run3?.apis)
const after = await booking()
check('no duplicate APIs after repeated syncs', after.length === before.length && new Set(after.map((item) => item.id)).size === after.length, after.map((item) => item.id))
check('no duplicate change-log entries for unchanged commits', after[0]?.changelog.length === historyBefore, [historyBefore, after[0]?.changelog.length])
const history = (await source()).syncHistory
check('sync history records each run (newest first, with trigger)', history.length >= 3 && history[0].trigger === 'reanalyze' && history[1].trigger === 'manual' && history[1].unchanged === true, history.slice(0, 3))

const update = (syncMode, syncIntervalMinutes) => call('PUT', `/api/catalog-sources/${sourceId}`, admin, { ...original, syncMode, syncIntervalMinutes })
await update('On schedule', 5)
await waitDone()
const scheduled = await source()
const expected = new Date(new Date(scheduled.discovery.finishedAt).getTime() + 5 * 60000)
check('scheduled source reports next sync = last run + interval', scheduled.syncMode === 'On schedule' && Math.abs(new Date(scheduled.nextSyncAt) - expected) < 5000, [scheduled.nextSyncAt, expected])
let scheduledRun = null
for (let i = 0; i < 80 && !scheduledRun; i += 1) {
  await sleep(5000)
  scheduledRun = (await source()).syncHistory.find((entry) => entry.trigger === 'schedule')
}
check('scheduler ran the source automatically when due', Boolean(scheduledRun), scheduledRun)
check('scheduled run on unchanged commit skipped the scan', scheduledRun?.unchanged === true, scheduledRun)
await waitDone()
await update(original.syncMode, original.syncIntervalMinutes)
await waitDone()
check('original sync mode restored', (await source()).syncMode === original.syncMode)

const ext = (await call('GET', '/api/apis', external)).json
check('external API list carries no repository metadata', ext.every((item) => !('discovery' in item) && !('externalVariant' in item)))
check('external cannot read generated spec', (await call('GET', `/api/catalog/${after[0].id}/openapi-draft`, external)).status === 403)
check('employee cannot approve contract changes', (await call('POST', `/api/catalog/${after[0].id}/review/approve`, employee)).status === 403)
check('approve without pending review is rejected', (await call('POST', `/api/catalog/${after[0].id}/review/approve`, admin)).status === 409)
check('external cannot trigger sync', (await call('POST', `/api/catalog-sources/${sourceId}/sync`, external, { force: false })).status === 403)
check('discovered drafts still cannot be granted externally', (await call('PUT', `/api/organizations/stratosure/grants/${after[0].id}`, admin)).status === 400)

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
