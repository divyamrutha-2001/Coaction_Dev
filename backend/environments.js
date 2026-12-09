// API execution environments: storage, central network policy, SSRF-safe validation/forwarding, and discovery candidates.
// Destinations are only ever contacted after the admin network policy and a DNS check pass; the checked IP is pinned for the request.
import dns from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { recordAudit } from './authz.js'
import { listCatalogApis, specDocument } from './catalog.js'

export const TIERS = ['development', 'qa', 'uat', 'production', 'custom']
export const TIER_LABEL = { development: 'Development', qa: 'QA', uat: 'UAT', production: 'Production', custom: 'Custom' }
const STATUSES = ['unverified', 'reachable', 'unreachable', 'blocked']
const VALIDATE_TIMEOUT_MS = 5000
export const DEFAULT_POLICY = { allowedHostSuffixes: [], allowLocalhost: true, allowPrivateNetworks: true, allowedPorts: [80, 443], allowProduction: false, autoValidate: true }

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

export async function ensureEnvironmentSchema(query) {
  // Approved 2026-11-18 (dev); production via backend/migrations/2026-11-18-api-environments.sql.
  await query(`
    CREATE TABLE IF NOT EXISTS api_environments (
      id TEXT PRIMARY KEY,
      spec_id TEXT NOT NULL,
      name TEXT NOT NULL,
      tier TEXT NOT NULL CHECK (tier IN ('development', 'qa', 'uat', 'production', 'custom')),
      base_url TEXT NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('discovered', 'manual', 'migrated')),
      source_key TEXT,
      source_detail JSONB NOT NULL DEFAULT '{}'::jsonb,
      verification_status TEXT NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified', 'reachable', 'unreachable', 'blocked')),
      approved BOOLEAN NOT NULL DEFAULT false,
      approved_by TEXT,
      approved_at TIMESTAMPTZ,
      enabled BOOLEAN NOT NULL DEFAULT false,
      external_allowed BOOLEAN NOT NULL DEFAULT false,
      pending_url TEXT,
      last_validated_at TIMESTAMPTZ,
      last_validation JSONB,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ
    )
  `)
  await query('CREATE UNIQUE INDEX IF NOT EXISTS api_environments_url_idx ON api_environments (spec_id, lower(base_url))')
  await query('CREATE UNIQUE INDEX IF NOT EXISTS api_environments_source_idx ON api_environments (spec_id, source_key) WHERE source_key IS NOT NULL')
  await query(`
    CREATE TABLE IF NOT EXISTS workbench_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  console.log('✓ Ensured api_environments / workbench_settings')
}

export async function getPolicy(query) {
  const row = (await query(`SELECT value FROM workbench_settings WHERE key = 'networkPolicy'`)).rows[0]
  return { ...DEFAULT_POLICY, ...(row?.value || {}) }
}

// ---------- Destination checks (SSRF protection) ----------

function ipv4Parts(ip) {
  return ip.split('.').map(Number)
}

export function blockedAddress(ip, { allowLoopback = false, allowPrivate = false } = {}) {
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
  if (mapped) return blockedAddress(mapped[1], { allowLoopback, allowPrivate })
  if (net.isIPv4(ip)) {
    const [a, b] = ipv4Parts(ip)
    if (a === 0 || a >= 224) return 'reserved or multicast address'
    if (a === 169 && b === 254) return 'link-local / cloud metadata address'
    if (a === 100 && b >= 64 && b <= 127) return 'carrier-grade NAT address'
    if (a === 127) return allowLoopback ? '' : 'loopback address'
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return allowPrivate ? '' : 'private network address'
    return ''
  }
  const v6 = ip.toLowerCase()
  if (v6 === '::') return 'unspecified address'
  if (v6 === '::1') return allowLoopback ? '' : 'loopback address'
  if (/^fe[89ab]/.test(v6)) return 'link-local address'
  if (/^ff/.test(v6)) return 'multicast address'
  if (/^f[cd]/.test(v6)) return allowPrivate ? '' : 'private network address'
  return ''
}

const isLocalHost = (host) => ['localhost', '127.0.0.1', '::1'].includes(host)
const devLocalAllowed = (policy) => policy.allowLocalhost && process.env.NODE_ENV !== 'production'

export function hostAllowed(host, policy) {
  return (policy.allowedHostSuffixes || []).some((raw) => {
    const suffix = String(raw).trim().toLowerCase()
    if (!suffix) return false
    return suffix.startsWith('.') ? host.endsWith(suffix) && host.length > suffix.length : host === suffix || host.endsWith(`.${suffix}`)
  })
}

// Returns { ok, reason } or { ok, url, address, family }.
export async function checkDestination(rawUrl, policy, { resolve = true } = {}) {
  let url
  try { url = new URL(rawUrl) } catch { return { ok: false, reason: 'Not a valid URL.' } }
  if (!['http:', 'https:'].includes(url.protocol)) return { ok: false, reason: 'Only http and https are allowed.' }
  if (url.username || url.password) return { ok: false, reason: 'Credentials in URLs are not allowed.' }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const local = isLocalHost(host)
  if (local && !devLocalAllowed(policy)) return { ok: false, reason: 'Local addresses are not allowed by the network policy.' }
  if (!local) {
    if (net.isIP(host)) return { ok: false, reason: 'IP addresses are not allowed; use an approved host name.' }
    if (!hostAllowed(host, policy)) return { ok: false, reason: `${host} is not in the approved network policy. An administrator must add it before it can be used.` }
    if (url.protocol !== 'https:') return { ok: false, reason: 'https is required for non-local hosts.' }
    const port = Number(url.port || 443)
    if (!(policy.allowedPorts || []).map(Number).includes(port)) return { ok: false, reason: `Port ${port} is not allowed by the network policy.` }
  }
  if (!resolve) return { ok: true, url }
  let addresses
  try { addresses = await dns.lookup(host, { all: true }) } catch { return { ok: false, reason: `DNS lookup failed for ${host}.` } }
  if (!addresses.length) return { ok: false, reason: `DNS lookup returned no address for ${host}.` }
  for (const entry of addresses) {
    const reason = blockedAddress(entry.address, { allowLoopback: local, allowPrivate: policy.allowPrivateNetworks })
    if (reason) return { ok: false, reason: `${host} resolves to a blocked ${reason}.` }
  }
  return { ok: true, url, address: addresses[0].address, family: addresses[0].family }
}

// One request to the checked IP (DNS pinned), never following redirects, with size and time limits.
export function pinnedRequest({ url, address, family, method = 'GET', headers = {}, body, timeoutMs = 30000, maxBytes = 2 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    const local = isLocalHost(target.hostname.replace(/^\[|\]$/g, ''))
    const lib = target.protocol === 'https:' ? https : http
    const req = lib.request({
      protocol: target.protocol,
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method,
      headers: { ...headers, host: target.host },
      servername: net.isIP(target.hostname) || local ? undefined : target.hostname,
      lookup: (_host, options, callback) => (options?.all ? callback(null, [{ address, family }]) : callback(null, address, family)),
      // Local dev certificates are self-signed; every other host must present a valid certificate.
      rejectUnauthorized: !local,
      timeout: timeoutMs,
    }, (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > maxBytes) { req.destroy(Object.assign(new Error('Response larger than the allowed size.'), { tooLarge: true })); return }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(Object.assign(new Error('timed out'), { timedOut: true })))
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

// ---------- Validation and approval ----------

// Safe check: one unauthenticated GET to the base URL; any HTTP response counts as reachable. No body is kept.
export async function validateEnvironment(query, env, { actor = null, policy } = {}) {
  policy ||= await getPolicy(query)
  const checked = await checkDestination(env.base_url, policy)
  let status
  let result
  if (!checked.ok) {
    status = 'blocked'
    result = { ok: false, reason: checked.reason }
  } else {
    const started = Date.now()
    try {
      const response = await pinnedRequest({ url: env.base_url, address: checked.address, family: checked.family, timeoutMs: VALIDATE_TIMEOUT_MS, maxBytes: 64 * 1024 })
      status = 'reachable'
      result = { ok: true, httpStatus: response.status, ms: Date.now() - started, redirect: response.status >= 300 && response.status < 400 ? 'not followed' : undefined }
    } catch (error) {
      status = 'unreachable'
      result = { ok: false, reason: error.timedOut ? 'Timed out after 5 s.' : error.tooLarge ? 'Response too large.' : `Connection failed (${error.code || error.message}).`, ms: Date.now() - started }
    }
  }
  // Routine onboarding: inside the admin policy, reachable, and not production → approved and enabled automatically.
  const auto = status === 'reachable' && policy.autoValidate !== false && env.tier !== 'production' && !env.approved && !env.source_detail?.disabledBy
  const { rows } = await query(
    `UPDATE api_environments SET verification_status = $2, last_validation = $3::jsonb, last_validated_at = NOW(), updated_at = NOW(),
       approved = CASE WHEN $4 THEN true ELSE approved END, approved_by = CASE WHEN $4 THEN 'network policy (automatic)' ELSE approved_by END,
       approved_at = CASE WHEN $4 THEN NOW() ELSE approved_at END, enabled = CASE WHEN $4 THEN true ELSE enabled END
     WHERE id = $1 RETURNING *`,
    [env.id, status, JSON.stringify(result), auto],
  )
  if (auto) await recordAudit(query, { actor: actor || 'system', action: 'ENV_AUTO_APPROVED', targetType: 'api', targetId: env.spec_id, details: { environment: env.name, baseUrl: env.base_url } })
  return rows[0]
}

// ---------- Discovery candidates ----------

const IGNORE_HOSTS = /(^|\.)(dev\.azure\.com|visualstudio\.com|github\.com|githubusercontent\.com|microsoft\.com|microsoftonline\.com|windows\.net|azure\.com|aka\.ms|nuget\.org|npmjs\.(org|com)|schemastore\.org|docker\.(com|io)|w3\.org|swagger\.io|openapis\.org|example\.(com|org|net)|sonarcloud\.io|coverity\.com|googleapis\.com|shields\.io|json-schema\.org|xmlsoap\.org|oasis-open\.org|jfrog\.io|atlassian\.net)$/i
const TEMPLATE = /\{\{|\$\(|#\{|\$\{|<|>|%7B|\{|\*|\+/

export function tierOf(text) {
  const value = String(text || '').toLowerCase()
  if (/(^|[^a-z])(prod|production|prd)([^a-z]|$)/.test(value)) return 'production'
  if (/(^|[^a-z])(uat|stag|staging|preprod|pre-prod)([^a-z]|$)/.test(value)) return 'uat'
  if (/(^|[^a-z])(qa|test|tst|sit)([^a-z]|$)/.test(value)) return 'qa'
  if (/(^|[^a-z])(dev|development|local|localhost)([^a-z]|$)/.test(value)) return 'development'
  return 'custom'
}

// Origin plus any path prefix that comes before the API's own routes, Swagger or health endpoints.
export function baseUrlOf(raw, routeHints = []) {
  let url
  try { url = new URL(raw) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null
  const host = url.hostname.toLowerCase()
  if (!host || TEMPLATE.test(raw.split('?')[0]) || ['0.0.0.0', '*', '+'].includes(host) || IGNORE_HOSTS.test(host)) return null
  const segments = url.pathname.split('/').filter(Boolean)
  const kept = []
  for (const segment of segments) {
    const s = segment.toLowerCase()
    if (/^v\d+(\.\d+)?$/.test(s) || /^(swagger|health|healthcheck|api-docs|openapi)/.test(s) || routeHints.includes(s)) break
    kept.push(segment)
  }
  return `${url.protocol}//${url.host}${kept.length ? `/${kept.join('/')}` : ''}`
}

const URL_RE = /https?:\/\/[^\s'"`<>)\]},]+/g
const dirOf = (filePath) => filePath.slice(0, filePath.lastIndexOf('/')) || '/'
const isUnder = (filePath, dir) => dir === '/' || filePath.toLowerCase().startsWith(`${dir.toLowerCase()}/`)
const stripJsonComments = (text) => text.replace(/^\uFEFF/, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

function routeHintsOf(project) {
  const hints = new Set()
  for (const endpoint of project.endpoints || []) {
    const first = String(endpoint.path || '').split('/').filter((segment) => segment && !segment.startsWith('{') && !/^v(\d|\{)/i.test(segment))[0]
    if (first) hints.add(first.toLowerCase())
  }
  return [...hints]
}

function candidate(list, { url, tier, sourceType, file, key, label }) {
  if (!url) return
  const name = label || `${TIER_LABEL[tier]}${sourceType === 'launchSettings' ? ' (local)' : ''}`
  const sourceKey = `${sourceType}:${file}:${key}`.slice(0, 400)
  if (list.some((entry) => entry.url.toLowerCase() === url.toLowerCase())) return
  list.push({ url, tier, name, sourceType, file, key, sourceKey })
}

// Reads only files that state addresses explicitly; never builds hosts from names, never runs repository code.
export async function extractEnvironmentCandidates({ paths, read, apiProjects, maxFiles = 25 }) {
  const byProject = new Map(apiProjects.map((project) => [project.dir, []]))
  const shared = []
  let budget = maxFiles
  const take = async (file) => (budget-- > 0 ? String(await read(file, 256 * 1024) || '') : '')
  for (const project of apiProjects) {
    const list = byProject.get(project.dir)
    const hints = routeHintsOf(project)
    const own = paths.filter((file) => isUnder(file, project.dir))
    const launch = own.find((file) => /\/Properties\/launchSettings\.json$/i.test(file))
    if (launch) {
      try {
        const json = JSON.parse(stripJsonComments(await take(launch)))
        for (const [profile, value] of Object.entries(json.profiles || {})) {
          if (!['Project', 'IISExpress'].includes(value?.commandName)) continue
          for (const [index, raw] of String(value.applicationUrl || '').split(';').entries()) candidate(list, { url: baseUrlOf(raw.trim(), hints), tier: 'development', sourceType: 'launchSettings', file: launch, key: `${profile}[${index}]` })
        }
        const iis = json.iisSettings?.iisExpress?.applicationUrl
        if (iis) candidate(list, { url: baseUrlOf(iis, hints), tier: 'development', sourceType: 'launchSettings', file: launch, key: 'iisExpress' })
      } catch { /* not valid JSON: no candidates */ }
    }
    for (const file of own.filter((path) => /\/appsettings(\.[\w-]+)?\.json$/i.test(path) && dirOf(path).toLowerCase() === project.dir.toLowerCase()).slice(0, 6)) {
      try {
        const json = JSON.parse(stripJsonComments(await take(file)))
        const suffix = file.split('/').pop().replace(/^appsettings\.?/i, '').replace(/\.json$/i, '')
        const tier = suffix ? tierOf(suffix) : 'custom'
        // Only the API's own listening addresses; URLs of other services it calls are ignored.
        const listen = [...String(json.Urls || json.urls || '').split(';'), ...Object.values(json.Kestrel?.Endpoints || {}).map((entry) => entry?.Url)]
        for (const [index, raw] of listen.filter(Boolean).entries()) candidate(list, { url: baseUrlOf(String(raw).trim(), hints), tier, sourceType: 'appsettings', file, key: `Urls[${index}]` })
      } catch { /* not valid JSON: no candidates */ }
    }
  }
  const allHints = apiProjects.map((project) => ({ project, hints: routeHintsOf(project) }))
  const assign = (entry, raw) => {
    let host = ''
    try { host = new URL(raw).hostname.toLowerCase() } catch { return }
    const lower = raw.toLowerCase()
    const matches = allHints.filter(({ hints }) => hints.some((hint) => lower.includes(`/${hint}`) || host.includes(hint)))
    if (matches.length) for (const { project } of matches) candidate(byProject.get(project.dir), { ...entry, url: baseUrlOf(raw, routeHintsOf(project)) })
    else candidate(shared, entry)
  }
  const deployFiles = paths.filter((file) => /\.ya?ml$/i.test(file) && /(pipeline|deploy|release|ingress|k8s|kubernetes|helm|manifest|chart)/i.test(file)).slice(0, 12)
  for (const file of deployFiles) {
    const text = await take(file)
    if (!text) continue
    if (/kind:\s*Ingress/i.test(text)) {
      const tls = /\btls\s*:/i.test(text)
      for (const [index, match] of [...text.matchAll(/^\s*-?\s*host:\s*["']?([a-z0-9][a-z0-9.-]+[a-z0-9])["']?\s*$/gim)].entries()) {
        const raw = `${tls ? 'https' : 'http'}://${match[1]}`
        if (!baseUrlOf(raw)) continue
        assign({ url: baseUrlOf(raw), tier: tierOf(`${file} ${match[1]}`), sourceType: 'kubernetes-ingress', file, key: `host[${index}]` }, raw)
      }
      continue
    }
    const lines = text.split(/\r?\n/)
    for (const [lineNo, line] of lines.entries()) {
      for (const match of line.matchAll(URL_RE)) {
        const base = baseUrlOf(match[0])
        if (!base) continue
        const context = lines.slice(Math.max(0, lineNo - 15), lineNo + 1).reverse().find((l) => /(stage|environment|env|deployment)\s*:/i.test(l)) || ''
        const tier = tierOf(new URL(base).hostname) !== 'custom' ? tierOf(new URL(base).hostname) : tierOf(context)
        assign({ url: base, tier, sourceType: 'pipeline', file, key: `line ${lineNo + 1}` }, match[0])
      }
    }
  }
  const docs = paths.filter((file) => /\.md$/i.test(file) && (/(^|\/)readme\.md$/i.test(file) || /^\/docs\//i.test(file))).slice(0, 8)
  for (const file of docs) {
    const lines = (await take(file)).split(/\r?\n/)
    for (const [lineNo, line] of lines.entries()) {
      for (const match of line.matchAll(URL_RE)) {
        const raw = match[0].replace(/[.;:]+$/, '')
        const documented = /\/swagger|\/health|\/v\d+\//i.test(raw) || allHints.some(({ hints }) => hints.some((hint) => raw.toLowerCase().includes(`/${hint}`)))
        if (!documented) continue
        const base = baseUrlOf(raw)
        if (!base) continue
        const tier = tierOf(new URL(base).hostname) !== 'custom' ? tierOf(new URL(base).hostname) : tierOf(line)
        assign({ url: base, tier, sourceType: 'readme', file, key: `line ${lineNo + 1}` }, raw)
      }
    }
  }
  return { byProject, shared }
}

export function specServerCandidates(spec, file) {
  const list = []
  for (const [index, server] of (spec?.servers || []).entries()) {
    const url = baseUrlOf(String(server?.url || ''))
    if (url) candidate(list, { url, tier: tierOf(`${server.description || ''} ${url}`), sourceType: 'openapi-servers', file: file || 'openapi', key: `servers[${index}]` })
  }
  return list
}

// Idempotent: same source key or same URL never creates a second row; approved targets are never silently replaced.
export async function syncDiscoveredEnvironments(query, specId, candidates, { commit = null } = {}) {
  const touched = []
  for (const entry of candidates) {
    const detail = { sourceType: entry.sourceType, file: entry.file, key: entry.key, commit, seenAt: new Date().toISOString() }
    const bySource = (await query('SELECT * FROM api_environments WHERE spec_id = $1 AND source_key = $2', [specId, entry.sourceKey])).rows[0]
    if (bySource) {
      if (bySource.base_url.toLowerCase() === entry.url.toLowerCase()) {
        await query(`UPDATE api_environments SET source_detail = source_detail || $2::jsonb, pending_url = NULL WHERE id = $1`, [bySource.id, JSON.stringify(detail)])
      } else if (bySource.approved) {
        if (bySource.pending_url !== entry.url) {
          await query('UPDATE api_environments SET pending_url = $2, updated_at = NOW() WHERE id = $1', [bySource.id, entry.url])
          await recordAudit(query, { actor: 'system', action: 'ENV_URL_CHANGED', targetType: 'api', targetId: specId, details: { environment: bySource.name, approvedUrl: bySource.base_url, discoveredUrl: entry.url } })
        }
      } else {
        const clash = (await query('SELECT 1 FROM api_environments WHERE spec_id = $1 AND lower(base_url) = lower($2) AND id <> $3', [specId, entry.url, bySource.id])).rows[0]
        if (!clash) {
          await query(`UPDATE api_environments SET base_url = $2, verification_status = 'unverified', last_validation = NULL, source_detail = source_detail || $3::jsonb, updated_at = NOW() WHERE id = $1`, [bySource.id, entry.url, JSON.stringify(detail)])
          touched.push(bySource.id)
        }
      }
      continue
    }
    const byUrl = (await query('SELECT id FROM api_environments WHERE spec_id = $1 AND lower(base_url) = lower($2)', [specId, entry.url])).rows[0]
    if (byUrl) continue
    const id = randomUUID()
    await query(
      `INSERT INTO api_environments (id, spec_id, name, tier, base_url, source, source_key, source_detail, created_by)
       VALUES ($1, $2, $3, $4, $5, 'discovered', $6, $7::jsonb, 'discovery') ON CONFLICT DO NOTHING`,
      [id, specId, entry.name, entry.tier, entry.url, entry.sourceKey, JSON.stringify(detail)],
    )
    touched.push(id)
  }
  return touched
}

// Validates new/changed candidates that are inside the policy (outside ones are only marked blocked, never contacted).
export async function validateTouched(query, ids) {
  if (!ids.length) return
  const policy = await getPolicy(query)
  if (policy.autoValidate === false) return
  const { rows } = await query('SELECT * FROM api_environments WHERE id = ANY($1::text[])', [ids])
  for (const env of rows) await validateEnvironment(query, env, { policy }).catch((error) => console.error('[environments] validation failed:', error.message))
}

// File-based catalog specs: their declared OpenAPI servers become candidates too (idempotent, run at start-up).
export async function seedCatalogServerCandidates(query) {
  const touched = []
  for (const item of (await listCatalogApis()).filter((entry) => !entry.discovery)) {
    const spec = await specDocument(item.id).catch(() => null)
    touched.push(...await syncDiscoveredEnvironments(query, item.id, specServerCandidates(spec, `${item.id}.openapi.json`)))
  }
  await validateTouched(query, touched)
}

// ---------- Readiness ----------

export function contractStatus(item) {
  if (!item) return 'unknown'
  if (item.discovery?.kind !== 'draft') return 'official'
  const approval = item.discovery.externalApproval
  return approval?.current ? 'reviewed' : approval ? 'review-outdated' : 'unreviewed'
}

// Try it out needs an operation list to check calls against: an official spec, or a valid source-generated draft (no review required).
export const contractCallable = (item) => Boolean(item) && (item.discovery?.kind !== 'draft' || Boolean(item.discovery.generated?.valid))

export function usableEnvironment(env, policy, { external = false } = {}) {
  return env.approved && env.enabled && env.verification_status === 'reachable' && (env.tier !== 'production' || policy.allowProduction) && (!external || env.external_allowed)
}

// ---------- Routes ----------

function shape(env) {
  return {
    id: env.id,
    specId: env.spec_id,
    name: env.name,
    tier: env.tier,
    baseUrl: env.base_url,
    source: env.source,
    sourceDetail: env.source_detail,
    status: env.verification_status,
    approved: env.approved,
    approvedBy: env.approved_by,
    approvedAt: env.approved_at,
    enabled: env.enabled,
    externalAllowed: env.external_allowed,
    pendingUrl: env.pending_url,
    lastValidatedAt: env.last_validated_at,
    lastValidation: env.last_validation,
    createdBy: env.created_by,
  }
}

function cleanBaseUrl(raw) {
  const text = String(raw || '').trim()
  let url
  try { url = new URL(text) } catch { throw fail(400, 'Enter a full URL such as https://claims-api.qa.example.com.') }
  if (url.username || url.password) throw fail(400, 'Do not put credentials in the URL.')
  if (url.search || url.hash) throw fail(400, 'Use the base URL only, without a query string.')
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`
}

export function registerEnvironmentRoutes(app, { query }) {
  const loadEnv = async (id) => {
    const env = (await query('SELECT * FROM api_environments WHERE id = $1', [id])).rows[0]
    if (!env) throw fail(404, 'Environment not found.')
    return env
  }
  const isAdmin = (principal) => principal.level === 'admin'

  app.get('/api/api-environments', async (req, res, next) => {
    try {
      const policy = await getPolicy(query)
      const { rows } = await query('SELECT * FROM api_environments ORDER BY spec_id, tier, name')
      res.json({ policy: { allowProduction: policy.allowProduction, hasHosts: (policy.allowedHostSuffixes || []).length > 0 }, environments: rows.map(shape) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/api-environments', async (req, res, next) => {
    try {
      const specId = String(req.body?.specId || '')
      const item = (await listCatalogApis()).find((entry) => entry.id === specId)
      if (!item) throw fail(404, 'API not found.')
      const tier = TIERS.includes(req.body?.tier) ? req.body.tier : 'custom'
      const baseUrl = cleanBaseUrl(req.body?.baseUrl)
      const name = String(req.body?.name || TIER_LABEL[tier]).trim().slice(0, 60) || TIER_LABEL[tier]
      const clash = (await query('SELECT id FROM api_environments WHERE spec_id = $1 AND lower(base_url) = lower($2)', [specId, baseUrl])).rows[0]
      if (clash) throw fail(409, 'This API already has an environment with that URL.')
      const { rows } = await query(
        `INSERT INTO api_environments (id, spec_id, name, tier, base_url, source, created_by) VALUES ($1, $2, $3, $4, $5, 'manual', $6) RETURNING *`,
        [randomUUID(), specId, name, tier, baseUrl, req.principal.email],
      )
      await recordAudit(query, { actor: req.principal.email, action: 'ENV_CREATED', targetType: 'api', targetId: specId, details: { environment: name, tier, baseUrl } })
      res.status(201).json(shape(await validateEnvironment(query, rows[0], { actor: req.principal.email })))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/api-environments/:id/validate', async (req, res, next) => {
    try {
      res.json(shape(await validateEnvironment(query, await loadEnv(req.params.id), { actor: req.principal.email })))
    } catch (error) {
      next(error)
    }
  })

  // Manual approval: still bounded by the admin policy; production needs an administrator.
  app.post('/api/api-environments/:id/approve', async (req, res, next) => {
    try {
      const env = await loadEnv(req.params.id)
      if (env.tier === 'production' && !isAdmin(req.principal)) throw fail(403, 'Only an administrator can approve a production environment.')
      const checked = await checkDestination(env.base_url, await getPolicy(query))
      if (!checked.ok) throw fail(403, checked.reason)
      const { rows } = await query(
        `UPDATE api_environments SET approved = true, approved_by = $2, approved_at = NOW(), enabled = true, updated_at = NOW(),
           source_detail = source_detail - 'disabledBy' WHERE id = $1 RETURNING *`,
        [env.id, req.principal.email],
      )
      await recordAudit(query, { actor: req.principal.email, action: 'ENV_APPROVED', targetType: 'api', targetId: env.spec_id, details: { environment: env.name, baseUrl: env.base_url, tier: env.tier } })
      res.json(shape(rows[0]))
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/api-environments/:id', async (req, res, next) => {
    try {
      const env = await loadEnv(req.params.id)
      const body = req.body || {}
      const updates = []
      const values = [env.id]
      const set = (column, value) => { values.push(value); updates.push(`${column} = $${values.length}`) }
      if (body.name !== undefined) set('name', String(body.name).trim().slice(0, 60) || env.name)
      if (body.tier !== undefined) {
        if (!TIERS.includes(body.tier)) throw fail(400, 'Unknown environment type.')
        if (body.tier === 'production' && !isAdmin(req.principal)) throw fail(403, 'Only an administrator can mark an environment as production.')
        set('tier', body.tier)
        if (body.tier === 'production' && env.tier !== 'production') { set('approved', false); set('enabled', false) }
      }
      if (body.enabled !== undefined) {
        if (body.enabled && !env.approved) throw fail(409, 'Approve the environment before enabling it.')
        set('enabled', Boolean(body.enabled))
        values.push(JSON.stringify(body.enabled ? {} : { disabledBy: req.principal.email }))
        updates.push(`source_detail = (source_detail - 'disabledBy') || $${values.length}::jsonb`)
      }
      if (body.externalAllowed !== undefined) {
        if (!isAdmin(req.principal)) throw fail(403, 'Only an administrator can allow external organizations to use an environment.')
        set('external_allowed', Boolean(body.externalAllowed))
      }
      let revalidate = false
      if (body.acceptPendingUrl) {
        if (!env.pending_url) throw fail(409, 'No changed URL is waiting for review.')
        set('base_url', env.pending_url)
        set('pending_url', null)
        set('approved', false)
        set('enabled', false)
        set('verification_status', 'unverified')
        revalidate = true
      }
      if (body.dismissPendingUrl) set('pending_url', null)
      if (!updates.length) throw fail(400, 'Nothing to update.')
      const { rows } = await query(`UPDATE api_environments SET ${updates.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING *`, values).catch((error) => {
        if (error.code === '23505') throw fail(409, 'This API already has an environment with that URL.')
        throw error
      })
      await recordAudit(query, { actor: req.principal.email, action: 'ENV_UPDATED', targetType: 'api', targetId: env.spec_id, details: { environment: env.name, changes: Object.keys(body) } })
      res.json(shape(revalidate ? await validateEnvironment(query, rows[0], { actor: req.principal.email }) : rows[0]))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/api-environments/:id', async (req, res, next) => {
    try {
      const env = await loadEnv(req.params.id)
      if (env.tier === 'production' && env.approved && !isAdmin(req.principal)) throw fail(403, 'Only an administrator can remove an approved production environment.')
      await query('DELETE FROM api_environments WHERE id = $1', [env.id])
      await recordAudit(query, { actor: req.principal.email, action: 'ENV_DELETED', targetType: 'api', targetId: env.spec_id, details: { environment: env.name, baseUrl: env.base_url } })
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  // One-time migration of legacy TRY_IT_TARGETS (.env is read, never modified). Imported rows start unverified and unapproved.
  app.post('/api/api-environments/import-env', async (req, res, next) => {
    try {
      let map = {}
      try { map = JSON.parse(process.env.TRY_IT_TARGETS || '{}') } catch { throw fail(400, 'TRY_IT_TARGETS is not valid JSON.') }
      const known = new Set((await listCatalogApis()).map((item) => item.id))
      const result = { imported: 0, skipped: [] }
      for (const [specId, raw] of Object.entries(map)) {
        let baseUrl
        try { baseUrl = cleanBaseUrl(raw) } catch { result.skipped.push({ specId, reason: 'invalid URL' }); continue }
        if (!known.has(specId)) { result.skipped.push({ specId, reason: 'unknown API' }); continue }
        const { rowCount } = await query(
          `INSERT INTO api_environments (id, spec_id, name, tier, base_url, source, source_key, source_detail, created_by)
           VALUES ($1, $2, $3, $4, $5, 'migrated', $6, $7::jsonb, $8) ON CONFLICT DO NOTHING`,
          [randomUUID(), specId, TIER_LABEL[tierOf(baseUrl)], tierOf(baseUrl), baseUrl, `env:TRY_IT_TARGETS:${specId}`, JSON.stringify({ sourceType: 'env', key: 'TRY_IT_TARGETS' }), req.principal.email],
        )
        if (rowCount) result.imported += 1
        else result.skipped.push({ specId, reason: 'already present' })
      }
      await recordAudit(query, { actor: req.principal.email, action: 'ENV_IMPORTED', targetType: 'settings', targetId: 'TRY_IT_TARGETS', details: result })
      res.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/settings/network-policy', async (_req, res, next) => {
    try {
      res.json(await getPolicy(query))
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/settings/network-policy', async (req, res, next) => {
    try {
      const body = req.body || {}
      const suffixes = [...new Set((Array.isArray(body.allowedHostSuffixes) ? body.allowedHostSuffixes : String(body.allowedHostSuffixes || '').split(','))
        .map((value) => String(value).trim().toLowerCase()).filter(Boolean))]
      for (const suffix of suffixes) if (!/^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(suffix) && suffix !== 'localhost') throw fail(400, `"${suffix}" is not a valid host or domain suffix.`)
      const ports = [...new Set((Array.isArray(body.allowedPorts) ? body.allowedPorts : String(body.allowedPorts || '').split(',')).map(Number).filter((port) => Number.isInteger(port) && port > 0 && port < 65536))]
      const policy = {
        allowedHostSuffixes: suffixes,
        allowLocalhost: body.allowLocalhost !== false,
        allowPrivateNetworks: body.allowPrivateNetworks !== false,
        allowedPorts: ports.length ? ports : [443],
        allowProduction: body.allowProduction === true,
        autoValidate: body.autoValidate !== false,
      }
      await query(
        `INSERT INTO workbench_settings (key, value, updated_by, updated_at) VALUES ('networkPolicy', $1::jsonb, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
        [JSON.stringify(policy), req.principal.email],
      )
      await recordAudit(query, { actor: req.principal.email, action: 'NETWORK_POLICY_UPDATED', targetType: 'settings', targetId: 'networkPolicy', details: policy })
      res.json(policy)
    } catch (error) {
      next(error)
    }
  })
}

export { STATUSES }
