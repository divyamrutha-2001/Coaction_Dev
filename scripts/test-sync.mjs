// Offline checks for automatic catalog sync rules. Run: node scripts/test-sync.mjs
import { resolveGeneratedSpec } from '../backend/discovery.js'
import { listCatalogApis, setDiscoveredLoader, specDocument } from '../backend/catalog.js'

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : JSON.stringify(detail).slice(0, 300))
}

const validSpec = { openapi: '3.0.3', info: { title: 'Fixture', version: '1' }, paths: { '/a': { get: { responses: { 200: { description: 'ok' } } } } } }
const old = { generated_spec: validSpec, generated: { valid: true, operations: 1, commit: 'aaa1111' } }
const failedRecord = { kind: 'draft', generationFailed: true, evidence: { generated: { valid: false, errors: ['openapi must be 3.0.x'] } } }
const kept = resolveGeneratedSpec(failedRecord, old, { at: '2026-11-17T12:00:00Z', commit: 'bbb2222' })
check('failed regeneration keeps last valid spec', kept.preserved && JSON.parse(kept.json).info.title === 'Fixture')
check('kept evidence stays valid and records the failure', kept.evidence.valid === true && kept.evidence.commit === 'aaa1111' && kept.evidence.lastFailure.commit === 'bbb2222' && kept.evidence.lastFailure.errors[0] === 'openapi must be 3.0.x')
check('valid regeneration replaces normally', resolveGeneratedSpec({ ...failedRecord, generationFailed: false }, old, {}).preserved === false)
check('nothing to keep when no previous valid spec', resolveGeneratedSpec(failedRecord, { generated_spec: validSpec, generated: { valid: false } }, {}).preserved === false)
check('official specs are never swapped', resolveGeneratedSpec({ ...failedRecord, kind: 'spec' }, old, {}).preserved === false)

const approved = { openapi: '3.0.3', info: { title: 'Fixture API', version: '1.0' }, paths: { '/orders': { get: { responses: { 200: { description: 'ok' } } } } } }
const current = { openapi: '3.0.3', info: { title: 'Fixture API', version: '2.0' }, paths: { '/orders/v2': { get: { responses: { 200: { description: 'ok' } } } } } }
setDiscoveredLoader(async () => [{
  id: 'fixture-sync-api', kind: 'spec', name: 'Fixture API', spec: current, evidence: { documents: [{ path: '/docs/x.md' }] }, generated_spec: null,
  repository: 'Fixture', branch: 'main', commit_id: 'ccc3333', project_path: null, spec_path: '/api.json', status: 'active',
  history: [{ date: '2026-11-17T12:00:00Z', commit: 'ccc3333', title: 'Breaking contract change detected', changeType: 'breaking', details: ['Breaking: removed GET /orders'] }, { date: '2026-11-16T09:00:00Z', commit: 'aaa1111', title: 'Imported official specification' }],
  review: { status: 'pending', detectedAt: '2026-11-17T12:00:00Z', commit: 'ccc3333', changes: ['Breaking: removed GET /orders'], approvedSpec: approved },
  sync_mode: 'On schedule', sync_interval_minutes: 15, sync_history: [], last_discovery_at: '2026-11-17T12:00:00Z', source_name: 'Fixture',
}])
const item = (await listCatalogApis()).find((entry) => entry.id === 'fixture-sync-api')
check('internal view shows current contract + pending review', item?.version === '2.0' && item.discovery.review.status === 'pending' && !('approvedSpec' in item.discovery.review))
check('internal change log carries change type + details', item?.changelog[0].changeType === 'breaking' && item.changelog[0].details.length === 1)
check('external variant is the last approved contract without repository metadata', item?.externalVariant?.version === '1.0' && !item.externalVariant.discovery && item.externalVariant.changelog.length === 1)
check('external spec request gets approved contract', (await specDocument('fixture-sync-api', { external: true })).info.version === '1.0')
check('internal spec request gets current contract', (await specDocument('fixture-sync-api')).info.version === '2.0')
check('sync status exposed with next run', item?.discovery.sync.mode === 'On schedule' && new Date(item.discovery.sync.nextSyncAt).toISOString() === '2026-11-17T12:15:00.000Z')

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
