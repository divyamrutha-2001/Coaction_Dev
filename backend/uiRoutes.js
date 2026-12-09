// Serves the workbench UI from the OpenAPI catalog plus real call logs in the public schema.
import {
  catalogSource,
  listCatalogApis,
  listCatalogTags,
  postmanCollection,
  specDocument,
  syncCatalog,
  withoutReadmeTemplate,
} from './catalog.js'
import { answerQuestion, displayApiName, requestHelp, starterQuestions } from './assistant.js'
import { buildIntegrationGuide, operationsOf, pickDocuments } from './integrationGuide.js'
import { assertSpecVisible, recordAudit as recordWorkbenchAudit, visibleApis } from './authz.js'
import { executableEnvironments } from './tryIt.js'
import { contractStatus } from './environments.js'
import { buildFieldIndex, buildWorkflow, describeOperation, flagConfirmationsForReview, latestVersion, listConfirmations, listVersions, recordVersion, saveConfirmation, withdrawConfirmation } from './workflows.js'

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90, all: null }
const SELF_BASE_URL = process.env.API_TEST_REAL_BASE_URL || `http://127.0.0.1:${Number(process.env.PORT || 8787)}`

// This database has no access-control tables, so approvals live in memory for the session.
const accessStore = {
  users: [
    { id: 'u1', name: 'Divya M.', email: 'divya.m@coactionspecialty.com', team: 'Platform', role: 'Admin', access: 'All APIs', status: 'Active', lastActive: 'Today', expires: 'None', apis: ['Policy Lookup API', 'Quote API'] },
    { id: 'u2', name: 'Jane Smith', email: 'jane.smith@coactionspecialty.com', team: 'Underwriting & Submissions', role: 'API Owner', access: 'Underwriting & Submissions', status: 'Active', lastActive: 'Today', expires: '2026-12-31', apis: ['Appetite Check API', 'Risk Score API', 'Quote API'] },
    { id: 'u3', name: 'John Carter', email: 'john.carter@coactionspecialty.com', team: 'Claims Management', role: 'Developer', access: 'Claims Management', status: 'Active', lastActive: 'Yesterday', expires: 'None', apis: ['FNOL API', 'Claim Status API'] },
    { id: 'u4', name: 'Maria Lopez', email: 'maria.lopez@coactionspecialty.com', team: 'Claims Management', role: 'Developer', access: 'Claims Management', status: 'Suspended', lastActive: '3 weeks ago', expires: '2026-10-15', apis: ['Claim Payment API'] },
    { id: 'u5', name: 'Derek Shaw', email: 'derek.shaw@coactionspecialty.com', team: 'Risk & Exposure', role: 'Analyst', access: 'Read only', status: 'Active', lastActive: 'Today', expires: 'None', apis: ['Loss Run API', 'Reference Data API'] },
  ],
  requests: [
    { id: 'r1', requester: 'Priya Nair', team: 'Accounting & Billing', api: 'Policy Lookup API', accessType: 'Read', risk: 'Low', reason: 'Billing reconciliation needs policy terms.', requestedAt: '2026-09-25', status: 'Pending' },
    { id: 'r2', requester: 'Sam Okafor', team: 'Policy Administration', api: 'Bind API', accessType: 'Write', risk: 'High', reason: 'Automating bind for renewal book.', requestedAt: '2026-09-26', status: 'Pending' },
    { id: 'r3', requester: 'Lena Fischer', team: 'Claims Management', api: 'Claim Reserve API', accessType: 'Write', risk: 'Medium', reason: 'Reserve adjustments from the claims workbench.', requestedAt: '2026-09-27', status: 'Pending' },
  ],
  roles: [
    { role: 'Admin', docs: true, tryIt: true, publish: true, approve: true, admin: true },
    { role: 'API Owner', docs: true, tryIt: true, publish: true, approve: true, admin: false },
    { role: 'Developer', docs: true, tryIt: true, publish: false, approve: false, admin: false },
    { role: 'Analyst', docs: true, tryIt: false, publish: false, approve: false, admin: false },
  ],
  audit: [
    { id: 'a1', when: 'Today 09:12', actor: 'Divya M.', action: 'Ran Try It', target: 'Create Submission API', result: 'Success' },
    { id: 'a2', when: 'Today 08:40', actor: 'Jane Smith', action: 'Published spec', target: 'Quote API', result: 'Success' },
    { id: 'a3', when: 'Yesterday 16:05', actor: 'Divya M.', action: 'Changed user status', target: 'Maria Lopez', result: 'Suspended' },
  ],
}

let auditCounter = accessStore.audit.length

function recordAudit(actor, action, target, result) {
  auditCounter += 1
  accessStore.audit.unshift({ id: `a${auditCounter}`, when: 'Just now', actor, action, target, result })
  accessStore.audit = accessStore.audit.slice(0, 50)
}

function isoDay(value) {
  if (!value) return null
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

function relativeTime(value) {
  if (!value) return '—'
  const diffMs = Date.now() - new Date(value).getTime()
  const minutes = Math.round(diffMs / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

// Walks the submission -> quote -> policy -> claim chain from whichever ID was supplied.
async function resolveChain(query, id) {
  const one = async (sql, params) => (await query(sql, params)).rows[0] || null
  const many = async (sql, params) => (await query(sql, params)).rows

  let submission = null
  let quote = null
  let policy = null
  let anchorClaim = null

  if (id.startsWith('SUB-')) {
    submission = await one('SELECT * FROM workbench_submissions WHERE submission_id = $1', [id])
    if (submission) quote = await one('SELECT * FROM workbench_quotes WHERE submission_id = $1 ORDER BY id DESC LIMIT 1', [id])
    if (quote) policy = await one('SELECT * FROM workbench_policies WHERE quote_id = $1', [quote.quote_id])
  } else if (id.startsWith('QTE-')) {
    quote = await one('SELECT * FROM workbench_quotes WHERE quote_id = $1', [id])
    if (quote?.submission_id) submission = await one('SELECT * FROM workbench_submissions WHERE submission_id = $1', [quote.submission_id])
    if (quote) policy = await one('SELECT * FROM workbench_policies WHERE quote_id = $1', [id])
  } else if (id.startsWith('POL-') || id.startsWith('PK')) {
    policy = await one('SELECT * FROM workbench_policies WHERE policy_number = $1', [id])
    if (policy?.quote_id) quote = await one('SELECT * FROM workbench_quotes WHERE quote_id = $1', [policy.quote_id])
    if (quote?.submission_id) submission = await one('SELECT * FROM workbench_submissions WHERE submission_id = $1', [quote.submission_id])
  } else if (id.startsWith('CLM-')) {
    anchorClaim = await one('SELECT * FROM workbench_claims WHERE claim_number = $1', [id])
    if (anchorClaim) policy = await one('SELECT * FROM workbench_policies WHERE policy_number = $1', [anchorClaim.policy_number])
    if (policy?.quote_id) quote = await one('SELECT * FROM workbench_quotes WHERE quote_id = $1', [policy.quote_id])
    if (quote?.submission_id) submission = await one('SELECT * FROM workbench_submissions WHERE submission_id = $1', [quote.submission_id])
  } else if (id.startsWith('ACC-')) {
    policy = await one('SELECT * FROM workbench_policies WHERE account_id = $1 ORDER BY id DESC LIMIT 1', [id])
    if (policy?.quote_id) quote = await one('SELECT * FROM workbench_quotes WHERE quote_id = $1', [policy.quote_id])
    if (quote?.submission_id) submission = await one('SELECT * FROM workbench_submissions WHERE submission_id = $1', [quote.submission_id])
  }

  const exposures = policy ? await many('SELECT * FROM workbench_policy_exposures WHERE policy_number = $1', [policy.policy_number]) : []
  const claims = anchorClaim
    ? [anchorClaim]
    : policy
      ? await many('SELECT * FROM workbench_claims WHERE policy_number = $1 ORDER BY id', [policy.policy_number])
      : []

  const anchor = anchorClaim || policy || quote || submission
  const kind = anchorClaim ? 'Claim' : id.startsWith('POL-') || id.startsWith('PK') || (policy && !id.startsWith('SUB-') && !id.startsWith('QTE-')) ? 'Policy' : quote && id.startsWith('QTE-') ? 'Quote' : 'Submission'
  const title = submission?.insured_name || policy?.insured_name || anchorClaim?.description || 'Traced object'
  const status = anchorClaim?.status || policy?.status || quote?.status || submission?.status || 'Unknown'

  return { anchor, kind, title, status, submission, quote, policy, exposures, claims }
}

async function callsForIds(query, ids) {
  if (!ids.length) return []
  const patterns = ids.map((value) => `%${value}%`)
  const result = await query(
    `
    SELECT api_name, method, path, status_code, duration_ms, user_email, source, called_at, error_message
    FROM api_call_logs
    WHERE path LIKE ANY($1)
       OR request_body::text LIKE ANY($1)
       OR response_body::text LIKE ANY($1)
    ORDER BY id DESC
    LIMIT 40
    `,
    [patterns],
  )
  return result.rows.map((row) => ({
    rawTime: row.called_at,
    time: new Date(row.called_at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }),
    day: isoDay(row.called_at),
    dayLabel: new Date(row.called_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    method: row.method,
    path: row.path,
    status: row.status_code,
    ms: row.duration_ms,
    actorKind: row.source === 'portal-try-it' ? 'user' : 'system',
    actor: row.user_email || 'system',
    api: row.api_name,
    note: row.error_message || 'Completed',
  }))
}

function findGaps(chain) {
  const gaps = []
  if (chain.policy && chain.exposures.length === 0) gaps.push('Policy has no exposures recorded')
  if (chain.submission && !chain.quote) gaps.push('Submission never became a quote')
  if (chain.quote && chain.quote.status !== 'BOUND' && !chain.policy) gaps.push('Quote has not been bound')
  for (const claim of chain.claims) {
    if (Number(claim.total_reserve) > 0 && Number(claim.total_paid) === 0) {
      gaps.push(`${claim.claim_number} has reserves but no payments`)
    }
  }
  return gaps
}

export function registerUiRoutes(app, { query, evidence = null }) {
  // External callers never receive repository metadata, and see the last approved contract while a change awaits review.
  const scopedApis = async (req) => {
    const external = req.principal?.level === 'external'
    const visible = await visibleApis(query, req.principal, await listCatalogApis())
    const runnable = await executableEnvironments(query, req.principal, visible)
    const execution = (item) => ({ contract: contractStatus(item), tryEnvironments: runnable.get(item.id) || [], tryable: runnable.has(item.id) })
    return visible.map(({ externalVariant, ...item }) => {
      if (!external || !item.discovery) return { ...item, ...execution(item) }
      // A generated draft is only ever shown externally as its approved snapshot.
      if (item.discovery.kind === 'draft' && !externalVariant) return null
      const { discovery, ...rest } = externalVariant ? { ...externalVariant, discovery: null } : item
      return { ...rest, ...execution(item) }
    }).filter(Boolean)
  }

  app.get('/api/apis', async (req, res, next) => {
    try {
      res.json(await scopedApis(req))
    } catch (error) {
      next(error)
    }
  })

  // The assistant only ever receives APIs from scopedApis, so every lookup below is already authorized for the caller.
  async function assistantSpec(req, item) {
    const external = req.principal?.level === 'external'
    try {
      if (!external && item.discovery?.kind === 'draft') {
        if (!item.discovery.generated?.valid) return null
        const { rows } = await query('SELECT generated_spec FROM discovered_apis WHERE id = $1', [item.id])
        return rows[0]?.generated_spec ? { spec: withoutReadmeTemplate(rows[0].generated_spec), origin: 'generated' } : null
      }
      const spec = await specDocument(item.id, { external })
      return { spec, origin: external && item.contract === 'reviewed' ? 'approved' : 'official' }
    } catch {
      return null
    }
  }

  // Internal callers only; base URLs and validation details are deliberately not selected.
  async function assistantEnvironments(req, item) {
    if (req.principal?.level === 'external') return null
    const { rows } = await query(
      'SELECT id, name, tier, verification_status, approved, enabled, external_allowed FROM api_environments WHERE spec_id = $1 ORDER BY tier, name',
      [item.id],
    )
    return rows
  }

  // Integration guide: verified facts only. Repository documents (internal callers only) are read at their synced commit and
  // cached by commit, so the guide always reflects the latest successful synchronization.
  const documentCache = new Map()
  async function guideDocuments(item) {
    if (!evidence || !item.discovery) return { documents: [], requestSamples: [] }
    const row = await evidence.loadRow(item.id).catch(() => null)
    if (!row) return { documents: [], requestSamples: [] }
    const read = async (entry) => {
      const key = `${item.id}|${entry.path}|${entry.commit}`
      if (!documentCache.has(key)) {
        if (documentCache.size > 300) documentCache.delete(documentCache.keys().next().value)
        documentCache.set(key, evidence.readFile(row, entry.path).catch(() => null))
      }
      return documentCache.get(key)
    }
    const documents = (await Promise.all(pickDocuments(row.evidence?.documents || []).map(read))).filter((doc) => doc?.content)
    const samples = row.evidence?.samples || []
    const requestSamples = []
    for (const request of (row.evidence?.requests || []).filter((entry) => entry.bodyFile && samples.some((sample) => sample.path === entry.bodyFile))) {
      const file = await read(samples.find((sample) => sample.path === request.bodyFile))
      try {
        if (file?.content) requestSamples.push({ method: request.method, path: request.path, body: JSON.parse(file.content), document: file.path, commit: String(file.commit || '').slice(0, 7) })
      } catch { /* not JSON: no example */ }
    }
    return { documents: documents.map((doc) => ({ ...doc, commit: String(doc.commit || '').slice(0, 7) })), requestSamples }
  }

  app.get('/api/apis/:specId/integration-guide', async (req, res, next) => {
    try {
      const { guide, definition } = await workflowFor(req.principal, String(req.params.specId))
      res.setHeader('Cache-Control', 'no-store')
      res.json({ ...guide, definition })
    } catch (error) {
      next(error)
    }
  })

  // ---- Workflow service: one definition per API and caller, shared by every phase (guide, walkthrough, tutorial,
  // assistant, guided execution). External callers never get repository documents, inferred suggestions or confirmers.
  let fieldIndexCache = null
  async function fieldIndexFor(apis) {
    if (fieldIndexCache && fieldIndexCache.expires > Date.now()) return fieldIndexCache.value
    const value = (async () => {
      const drafts = apis.filter((item) => item.discovery?.kind === 'draft' && item.discovery.generated?.valid).map((item) => item.id)
      const generated = drafts.length ? (await query('SELECT id, generated_spec FROM discovered_apis WHERE id = ANY($1::text[])', [drafts])).rows : []
      const entries = generated.map((row) => ({ apiId: row.id, spec: row.generated_spec }))
      for (const item of apis.filter((entry) => entry.discovery?.kind !== 'draft')) {
        entries.push({ apiId: item.id, spec: await specDocument(item.id, { external: false }).catch(() => null) })
      }
      return buildFieldIndex(entries)
    })()
    fieldIndexCache = { value, expires: Date.now() + 5 * 60 * 1000 }
    return value.catch((error) => { fieldIndexCache = null; throw error })
  }

  async function workflowFor(principal, specId, { record = true } = {}) {
    const req = { principal }
    const apis = await scopedApis(req)
    const item = apis.find((entry) => entry.id === specId)
    if (!item) throw Object.assign(new Error('API not found.'), { status: 404, expose: true })
    const external = principal?.level === 'external'
    const specInfo = await assistantSpec(req, item)
    const { documents, requestSamples } = external ? { documents: [], requestSamples: [] } : await guideDocuments(item)
    const guide = buildIntegrationGuide({ item, spec: specInfo?.spec || null, origin: specInfo?.origin || null, apis, documents, requestSamples, external })
    const confirmations = await listConfirmations(query, item.id)
    const issuer = guide.authentication.tokenIssuer
    const relatedIds = new Set([...confirmations.map((entry) => entry.related_spec_id), issuer.api?.id, ...(issuer.mentions || []).flatMap((mention) => [mention.api?.id, mention.candidate?.id])].filter(Boolean))
    const related = new Map()
    for (const id of relatedIds) {
      const entry = apis.find((api) => api.id === id)
      if (!entry) continue
      related.set(id, id === item.id ? specInfo?.spec || null : (await assistantSpec(req, entry))?.spec || null)
    }
    const fieldIndex = external ? null : await fieldIndexFor(apis).catch(() => null)
    const definition = buildWorkflow({ guide, item, spec: specInfo?.spec || null, apis, confirmations, related, requestSamples, fieldIndex, external })
    // Versions are kept for the internal view only; external callers see the version number, never other versions.
    const version = !external && record ? await recordVersion(query, definition) : await latestVersion(query, item.id).then((row) => row && { version: row.version, createdAt: row.created_at, breaking: row.breaking })
    if (version?.created) await flagConfirmationsForReview(query, definition)
    definition.version = version?.version || null
    definition.updatedAt = version?.createdAt || null
    definition.breakingChange = Boolean(version?.breaking)
    return { guide, definition, item, apis, spec: specInfo?.spec || null }
  }

  const notFound = () => Object.assign(new Error('API not found.'), { status: 404, expose: true })

  // Operations of a visible API, for the confirm-dependency form (configurators and administrators).
  app.get('/api/apis/:specId/workflow/operations', async (req, res, next) => {
    try {
      const apis = await scopedApis(req)
      const target = apis.find((entry) => entry.id === String(req.query.api || req.params.specId))
      if (!target || !apis.some((entry) => entry.id === String(req.params.specId))) throw notFound()
      const spec = (await assistantSpec(req, target))?.spec || null
      const operations = spec ? operationsOf(spec).map((op) => describeOperation(spec, op)).map(({ key, method, path, summary, secured, inputs, outputs, diagnostic }) => ({ key, method, path, summary, secured, diagnostic, inputs, outputs })) : []
      res.json({ apiId: target.id, name: displayApiName(target.name), operations })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/apis/:specId/workflow/confirmations', async (req, res, next) => {
    try {
      const specId = String(req.params.specId)
      const apis = await scopedApis(req)
      const item = apis.find((entry) => entry.id === specId)
      if (!item) throw notFound()
      const body = req.body || {}
      const relatedItem = body.relatedSpecId ? apis.find((entry) => entry.id === String(body.relatedSpecId)) : null
      const relatedSpec = relatedItem ? (await assistantSpec(req, relatedItem))?.spec || null : null
      const callSpec = (await assistantSpec(req, item))?.spec || null
      const saved = await saveConfirmation(query, { specId, body, actor: req.principal.email, callSpec, relatedSpec, visibleIds: new Set(apis.map((entry) => entry.id)) })
      await recordWorkbenchAudit(query, { actor: req.principal.email, action: 'WORKFLOW_DEPENDENCY_CONFIRMED', targetType: 'api', targetId: specId, details: { specId, kind: saved.confirmation.kind, relatedSpecId: saved.confirmation.related_spec_id, operation: saved.confirmation.related_method ? `${saved.confirmation.related_method} ${saved.confirmation.related_path}` : null, superseded: saved.superseded } }).catch(() => {})
      const { definition } = await workflowFor(req.principal, specId)
      res.status(201).json({ confirmation: { id: saved.confirmation.id, kind: saved.confirmation.kind }, definition })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/apis/:specId/workflow/confirmations/:id', async (req, res, next) => {
    try {
      const specId = String(req.params.specId)
      if (!(await scopedApis(req)).some((entry) => entry.id === specId)) throw notFound()
      await withdrawConfirmation(query, { specId, id: Number(req.params.id), actor: req.principal.email })
      await recordWorkbenchAudit(query, { actor: req.principal.email, action: 'WORKFLOW_DEPENDENCY_WITHDRAWN', targetType: 'api', targetId: specId, details: { specId, confirmationId: Number(req.params.id) } }).catch(() => {})
      const { definition } = await workflowFor(req.principal, specId)
      res.json({ definition })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/apis/:specId/workflow/versions', async (req, res, next) => {
    try {
      const specId = String(req.params.specId)
      if (!(await scopedApis(req)).some((entry) => entry.id === specId)) throw notFound()
      res.json(await listVersions(query, specId))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/assistant/starters', async (req, res, next) => {
    try {
      const apis = await scopedApis(req)
      const focused = req.query.specId ? apis.find((item) => item.id === String(req.query.specId)) || null : null
      const tab = focused ? String(req.query.tab || '') : ''
      res.json({ starters: starterQuestions(apis, focused, { tab }), context: focused ? { specId: focused.id, name: displayApiName(focused.name) } : null, total: apis.length })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assistant', async (req, res, next) => {
    try {
      const { question, context } = req.body || {}
      const apis = await scopedApis(req)
      res.json(await answerQuestion({ question, context }, {
        apis,
        baseUrl: SELF_BASE_URL,
        level: req.principal?.level,
        loadSpec: (item) => assistantSpec(req, item),
        loadEnvironments: (item) => assistantEnvironments(req, item),
        // The caller's own workflow definition (same authorization as the guide); never recorded as a new version here.
        loadWorkflow: (item) => workflowFor(req.principal, item.id, { record: false }).then((result) => result.definition),
      }))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assistant/request-help', async (req, res, next) => {
    try {
      const apis = await scopedApis(req)
      res.json(requestHelp(req.body || {}, { apis, baseUrl: SELF_BASE_URL }))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/tags', async (req, res, next) => {
    try {
      res.json(listCatalogTags(await scopedApis(req)))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/source', async (_req, res, next) => {
    try {
      res.json(await catalogSource())
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/catalog/sync', async (_req, res, next) => {
    try {
      res.json(await syncCatalog())
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/export/postman', async (req, res, next) => {
    try {
      const domain = req.query.domain && req.query.domain !== 'All' ? String(req.query.domain) : null
      const apis = (await listCatalogApis()).filter((item) => !domain || item.domain === domain)
      const items = []
      for (const item of apis) {
        try {
          const collection = await postmanCollection(item.id)
          items.push(...(collection.item || []))
        } catch {
          // Skip specs that cannot be converted rather than failing the whole export.
        }
      }
      res.setHeader('Content-Disposition', 'attachment; filename="coaction-api-catalog.postman_collection.json"')
      res.json({
        info: {
          name: domain ? `CoAction ${domain} APIs` : 'CoAction API Catalog',
          description: `${items.length} endpoints exported from the Developer Workbench.`,
          schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
        },
        item: items,
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/export/openapi', async (req, res, next) => {
    try {
      const domain = req.query.domain && req.query.domain !== 'All' ? String(req.query.domain) : null
      const apis = (await listCatalogApis()).filter((item) => (!domain || item.domain === domain) && item.discovery?.official !== false)
      const specs = []
      for (const item of apis) specs.push({ id: item.id, name: item.name, domain: item.domain, spec: await specDocument(item.id) })
      res.setHeader('Content-Disposition', 'attachment; filename="coaction-openapi-specs.json"')
      res.json({
        exportedAt: new Date().toISOString(),
        count: apis.length,
        specs,
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/:specId/openapi', async (req, res, next) => {
    try {
      await assertSpecVisible(query, req.principal, req.params.specId)
      res.json(await specDocument(req.params.specId, { external: req.principal?.level === 'external' }))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/:specId/postman', async (req, res, next) => {
    try {
      await assertSpecVisible(query, req.principal, req.params.specId)
      const collection = await postmanCollection(req.params.specId, { external: req.principal?.level === 'external' })
      res.setHeader('Content-Disposition', `attachment; filename="${req.params.specId}.postman_collection.json"`)
      res.json(collection)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/dashboard', async (_req, res, next) => {
    try {
      const apis = await listCatalogApis()
      const monthStart = new Date()
      monthStart.setUTCDate(1)

      const series = await query(
        `
        SELECT d.day::date AS usage_dt,
               COUNT(l.id)::int AS calls,
               COALESCE(SUM(CASE WHEN l.status_code >= 400 THEN 1 ELSE 0 END), 0)::int AS errors
        FROM generate_series(CURRENT_DATE - INTERVAL '29 days', CURRENT_DATE, INTERVAL '1 day') AS d(day)
        LEFT JOIN api_call_logs l ON l.called_at::date = d.day::date
        GROUP BY d.day
        ORDER BY d.day
        `,
      )

      const callsByApi = await query(
        `
        SELECT api_name, COUNT(*)::int AS calls
        FROM api_call_logs
        WHERE called_at >= NOW() - INTERVAL '30 days'
        GROUP BY api_name
        `,
      )

      const measured = await query(
        `
        SELECT COUNT(*)::int AS total_calls,
               COUNT(DISTINCT user_email)::int AS consumers,
               COUNT(DISTINCT api_name)::int AS apis_called
        FROM api_call_logs
        WHERE called_at >= NOW() - INTERVAL '30 days'
        `,
      )

      const ownerByApiName = new Map(apis.map((api) => [api.name, api.owner]))
      const domainByApiName = new Map(apis.map((api) => [api.name, api.domain]))
      const ownerTotals = new Map()
      const domainTotals = new Map()
      for (const row of callsByApi.rows) {
        const owner = ownerByApiName.get(row.api_name) || 'Unassigned'
        ownerTotals.set(owner, (ownerTotals.get(owner) || 0) + row.calls)
        const domain = domainByApiName.get(row.api_name) || 'Uncategorized'
        domainTotals.set(domain, (domainTotals.get(domain) || 0) + row.calls)
      }

      const lifecycleTotals = new Map()
      for (const api of apis) {
        lifecycleTotals.set(api.lifecycle, (lifecycleTotals.get(api.lifecycle) || 0) + 1)
      }

      res.json({
        totalApis: apis.length,
        publishedCnt: apis.filter((api) => api.lifecycle === 'Published').length,
        consumersCnt: measured.rows[0].consumers,
        totalCalls: measured.rows[0].total_calls,
        apisCalled: measured.rows[0].apis_called,
        addedThisMonthCnt: apis.filter((api) => api.createdAt && new Date(api.createdAt) >= monthStart).length,
        callsByDay: series.rows.map((row) => ({ date: isoDay(row.usage_dt), calls: row.calls, errors: row.errors })),
        topOwners: [...ownerTotals.entries()]
          .map(([owner, calls]) => ({ owner, calls }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 4),
        topDomains: [...domainTotals.entries()]
          .map(([domain, calls]) => ({ domain, calls }))
          .sort((a, b) => b.calls - a.calls)
          .slice(0, 6),
        lifecycle: [...lifecycleTotals.entries()]
          .map(([lifecycle, count]) => ({ lifecycle, count }))
          .sort((a, b) => a.lifecycle.localeCompare(b.lifecycle)),
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/usage', async (req, res, next) => {
    try {
      const range = req.query.range in RANGE_DAYS ? req.query.range : 'all'
      const days = RANGE_DAYS[range]
      const apis = await listCatalogApis()

      const stats = await query(
        `
        SELECT api_name,
               COUNT(*)::int AS calls,
               COALESCE(SUM(CASE WHEN status_code >= 400 THEN 1 ELSE 0 END), 0)::int AS errors,
               COALESCE(ROUND(AVG(duration_ms)), 0)::int AS latency,
               COUNT(DISTINCT user_email)::int AS consumers
        FROM api_call_logs
        WHERE $1::int IS NULL OR called_at >= NOW() - ($1::int * INTERVAL '1 day')
        GROUP BY api_name
        `,
        [days],
      )

      const distinct = await query(
        `
        SELECT COUNT(DISTINCT user_email)::int AS consumers
        FROM api_call_logs
        WHERE $1::int IS NULL OR called_at >= NOW() - ($1::int * INTERVAL '1 day')
        `,
        [days],
      )

      const statsByName = new Map(stats.rows.map((row) => [row.api_name, row]))
      const rows = apis.map((api) => {
        const stat = statsByName.get(api.name)
        return {
          name: api.name,
          owner: api.owner,
          type: api.type,
          lifecycle: api.lifecycle,
          domain: api.domain,
          consumers: stat?.consumers || 0,
          calls: stat?.calls || 0,
          errors: stat?.errors || 0,
          latency: stat?.latency || 0,
        }
      }).sort((a, b) => b.calls - a.calls)

      const totals = rows.reduce(
        (sum, row) => {
          sum.calls += row.calls
          sum.errors += row.errors
          sum.latencyWeight += row.latency * row.calls
          return sum
        },
        { calls: 0, errors: 0, latencyWeight: 0 },
      )

      res.json({
        range,
        totals: {
          calls: totals.calls,
          errors: totals.errors,
          errorRate: totals.calls ? totals.errors / totals.calls : 0,
          avgLatency: totals.calls ? Math.round(totals.latencyWeight / totals.calls) : 0,
          consumers: distinct.rows[0].consumers,
        },
        apis: rows,
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/access', async (_req, res, next) => {
    try {
      const pending = await query(`SELECT COUNT(*)::int AS count FROM api_access_requests WHERE status = 'PENDING'`)
      res.json({
        summary: {
          activeUsers: accessStore.users.filter((user) => user.status === 'Active').length,
          pendingRequests: pending.rows[0].count,
          privilegedUsers: accessStore.users.filter((user) => user.role === 'Admin' || user.role === 'API Owner').length,
          expiringAccess: accessStore.users.filter((user) => user.expires !== 'None').length,
        },
        users: accessStore.users,
        requests: accessStore.requests,
        roles: accessStore.roles,
        audit: accessStore.audit,
      })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/access/users/:userKey/status', (req, res) => {
    const user = accessStore.users.find((item) => item.id === req.params.userKey)
    const status = String(req.body?.status || '')
    if (!user || !['Active', 'Suspended'].includes(status)) {
      res.status(400).json({ message: 'Check the required fields and try again.' })
      return
    }
    user.status = status
    recordAudit('Divya M.', 'Changed user status', user.name, status)
    res.json({ ok: true, status })
  })

  app.post('/api/access/requests/:requestKey/decision', (req, res) => {
    const request = accessStore.requests.find((item) => item.id === req.params.requestKey)
    const decision = String(req.body?.decision || '')
    if (!request || request.status !== 'Pending' || !['Approved', 'Denied'].includes(decision)) {
      res.status(400).json({ message: 'Check the required fields and try again.' })
      return
    }
    request.status = decision
    recordAudit('Divya M.', 'Decided access request', `${request.api} - ${request.requester}`, decision)
    res.json({ ok: true, status: decision })
  })

  app.get('/api/traces', async (_req, res, next) => {
    try {
      // Sample chips list policies only; the resolver still handles any ID typed in.
      const policies = await query('SELECT policy_number, insured_name, status FROM workbench_policies ORDER BY id DESC LIMIT 8')
      res.json(policies.rows.map((row) => ({ id: row.policy_number, kind: 'Policy', title: row.insured_name, status: row.status })))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/traces/:objectBk', async (req, res, next) => {
    try {
      const id = String(req.params.objectBk).trim().toUpperCase()
      const chain = await resolveChain(query, id)
      if (!chain.anchor) {
        res.status(404).json({ message: `No submission, quote, policy, or claim found for ${id}.` })
        return
      }

      const relatedIds = [
        chain.submission?.submission_id,
        chain.quote?.quote_id,
        chain.policy?.policy_number,
        ...chain.claims.map((claim) => claim.claim_number),
      ].filter(Boolean)

      const events = await callsForIds(query, relatedIds)

      // Demo: surface an automatic error+retry on the default sample policy so
      // the Policy Trace timeline can show its error/retry flow.
      if (id === 'PK202700023245' && events.length) {
        const anchor = events[0]
        const bindPath = `/api/v1/policies/${chain.policy?.policy_number || id}/bind`
        const failedBind = { ...anchor, api: 'Bind API', method: 'POST', path: bindPath, status: 504, ms: 5000, actorKind: 'system', actor: 'system', note: 'Policy Admin didn’t respond within 5 s' }
        const retriedBind = { ...failedBind, status: 200, ms: 640, note: 'Completed on the first retry' }
        events.splice(1, 0, failedBind, retriedBind)
      }

      const money = (value) => Number(value || 0)
      const paid = chain.claims.reduce((sum, claim) => sum + money(claim.total_paid), 0)
      const reserve = chain.claims.reduce((sum, claim) => sum + money(claim.total_reserve), 0)
      const premium = money(chain.policy?.written_premium)

      const fields = {}
      if (chain.submission) fields.Submission = chain.submission.submission_id
      if (chain.quote) fields.Quote = `${chain.quote.quote_id} (${chain.quote.status})`
      if (chain.policy) fields.Policy = `${chain.policy.policy_number} (${chain.policy.status})`
      if (chain.policy?.account_id) fields.Account = chain.policy.account_id
      if (chain.exposures.length) fields.Exposures = `${chain.exposures.length} location(s)`
      if (chain.claims.length) fields.Claims = chain.claims.map((claim) => claim.claim_number).join(', ')
      if (premium) fields['Written premium'] = premium.toLocaleString()
      if (paid || reserve) {
        fields.Paid = paid.toLocaleString()
        fields.Reserve = reserve.toLocaleString()
        fields.Incurred = (paid + reserve).toLocaleString()
      }
      if (premium && paid + reserve) fields['Loss ratio'] = `${Math.round(((paid + reserve) / premium) * 100)}%`

      const warnings = findGaps(chain)

      const first = events[events.length - 1]
      res.json({
        id,
        kind: chain.kind,
        title: chain.title,
        status: chain.status,
        openedAgo: first ? relativeTime(first.rawTime) : '—',
        openedBy: first ? first.actor : '—',
        fields,
        warnings,
        failures: events.filter((event) => event.status >= 400).length,
        events: events.map(({ rawTime, ...event }) => event),
      })
    } catch (error) {
      next(error)
    }
  })

  // Called after a successful repository synchronization: re-evaluates affected workflows (the changed APIs and any API
  // whose confirmed dependencies point at them), stores a new version only when the meaning changed, and flags confirmed
  // dependencies whose operation disappeared. Runs as an internal system view; nothing is returned to a client.
  const SYSTEM = { level: 'internal', userId: 0, email: 'system:workflow-sync', orgId: 'coaction', canConfigure: false }
  async function refreshWorkflows(specIds = []) {
    fieldIndexCache = null
    const ids = new Set(specIds)
    if (ids.size) {
      const { rows } = await query(`SELECT DISTINCT spec_id FROM api_workflow_confirmations WHERE related_spec_id = ANY($1::text[]) AND status <> 'withdrawn'`, [[...ids]])
      for (const row of rows) ids.add(row.spec_id)
    }
    const results = []
    for (const id of ids) {
      try {
        const { definition } = await workflowFor(SYSTEM, id)
        results.push({ specId: id, version: definition.version, status: definition.status, executable: definition.executable })
      } catch (error) {
        results.push({ specId: id, error: error.message })
      }
    }
    return results
  }

  return { workflowFor, refreshWorkflows }
}
