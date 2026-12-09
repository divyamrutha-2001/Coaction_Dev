import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { nextRunAt } from './azureDevOps.js'

const execFileAsync = promisify(execFile)
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SPEC_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function catalogDir() {
  const configured = process.env.CATALOG_DIR
    ? path.resolve(process.env.CATALOG_DIR)
    : path.join(projectRoot, 'catalog')
  const specDir = path.join(configured, 'openapi')
  if (!specDir.startsWith(configured)) throw new Error('Invalid catalog path')
  return configured
}

function specDir() {
  return path.join(catalogDir(), 'openapi')
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

async function git(args) {
  const { stdout } = await execFileAsync('git', ['-C', catalogDir(), '-c', 'core.hooksPath=/dev/null', ...args], {
    timeout: 20000,
    maxBuffer: 1_000_000,
  })
  return stdout.trim()
}

export async function catalogSource() {
  let commit = ''
  let branch = ''
  let remote = ''
  try {
    commit = await git(['rev-parse', '--short', 'HEAD'])
    branch = await git(['rev-parse', '--abbrev-ref', 'HEAD'])
    remote = await git(['remote', 'get-url', 'origin']).catch(() => '')
  } catch {
    commit = ''
  }
  const files = fs.existsSync(specDir())
    ? fs.readdirSync(specDir()).filter((name) => name.endsWith('.openapi.json'))
    : []
  return {
    path: catalogDir(),
    branch: branch || 'uncommitted',
    commit: commit || 'none',
    remote: remote || '',
    specCount: files.length,
  }
}

function httpsGitUrl(value) {
  return /^https:\/\/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+$/.test(value || '')
}

export async function syncCatalog() {
  let remote = await git(['remote', 'get-url', 'origin']).catch(() => '')
  const configured = process.env.CATALOG_GIT_URL || ''
  if (!remote && configured) {
    if (!httpsGitUrl(configured)) {
      const error = new Error('CATALOG_GIT_URL must be an https git URL.')
      error.status = 400
      error.expose = true
      throw error
    }
    await git(['remote', 'add', 'origin', configured])
    remote = configured
  }
  if (!remote) {
    const source = await catalogSource()
    return { ...source, pulled: false, message: 'This catalog is a local git repo. Add an origin remote when the specs live on a server.' }
  }
  if (!httpsGitUrl(remote)) {
    const error = new Error('Catalog remote must be an https git URL.')
    error.status = 400
    error.expose = true
    throw error
  }
  await git(['pull', '--ff-only'])
  invalidateHistory()
  const source = await catalogSource()
  return { ...source, pulled: true, message: 'Catalog updated from git.' }
}

function fieldsFromSchema(schema, section, prefix = '', placeholders = true) {
  if (!schema || schema.type !== 'object' || !schema.properties) return []
  const required = new Set(schema.required || [])
  return Object.entries(schema.properties).flatMap(([name, child]) => {
    const fieldName = prefix ? `${prefix}.${name}` : name
    const current = {
      name: fieldName,
      type: child.type || (placeholders ? 'string' : child.enum ? 'enum' : 'unspecified'),
      required: section === 'request' ? required.has(name) : true,
      description: child.description || (placeholders ? `Value for ${name}.` : ''),
      example: child.example == null ? '' : typeof child.example === 'string' ? child.example : JSON.stringify(child.example),
    }
    if (child.type === 'object') return [current, ...fieldsFromSchema(child, section, fieldName, placeholders)]
    if (child.type === 'array' && child.items?.type === 'object') {
      return [current, ...fieldsFromSchema(child.items, section, `${fieldName}[]`, placeholders)]
    }
    return [current]
  })
}

// Inlines local component refs and flattens allOf so the Schema tab can list fields (cycle-safe).
function inlineSchemas(spec, node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return node
  if (Array.isArray(node)) return node.map((item) => inlineSchemas(spec, item, depth))
  if (typeof node.$ref === 'string' && node.$ref.startsWith('#/components/schemas/')) {
    const target = spec.components?.schemas?.[node.$ref.split('/').pop()]
    return target ? inlineSchemas(spec, target, depth + 1) : node
  }
  if (Array.isArray(node.allOf)) {
    const parts = node.allOf.map((part) => inlineSchemas(spec, part, depth + 1))
    const merged = { type: 'object', properties: {}, required: [] }
    for (const part of parts) {
      Object.assign(merged.properties, part?.properties || {})
      merged.required.push(...(part?.required || []))
      if (!part?.properties && part?.type) Object.assign(merged, part)
    }
    const { allOf, ...rest } = node
    return { ...merged, ...inlineSchemas(spec, rest, depth), properties: merged.properties, required: merged.required }
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, inlineSchemas(spec, value, depth)]))
}

function shapeSpec(fileName, spec, history, { placeholders = true } = {}) {
  const pathName = Object.keys(spec.paths || {})[0]
  const method = Object.keys(spec.paths?.[pathName] || {})[0]
  const operation = spec.paths?.[pathName]?.[method]
  if (!pathName || !method || !operation) return null
  const requestExample = operation.requestBody?.content?.['application/json']?.example ?? null
  const responseCode = Object.keys(operation.responses || {})[0] || '200'
  const responseExample = operation.responses?.[responseCode]?.content?.['application/json']?.example ?? null
  const storedFields = spec.info?.['x-fields']
  const requestSchema = operation.requestBody?.content?.['application/json']?.schema
  const responseSchema = operation.responses?.[responseCode]?.content?.['application/json']?.schema
  const id = fileName.replace(/\.openapi\.json$/, '')
  return {
    id,
    specFile: `openapi/${fileName}`,
    name: spec.info?.title || id,
    desc: spec.info?.description || operation.summary || '',
    endpoint: `${method.toUpperCase()} ${pathName}`,
    method: method.toUpperCase(),
    path: pathName,
    domain: spec.info?.['x-domain'] || 'Uncategorized',
    type: 'REST',
    version: spec.info?.version || 'v1.0',
    lifecycle: spec.info?.['x-lifecycle'] || 'Draft',
    tags: operation.tags || [],
    owner: spec.info?.['x-owner'] || 'Unassigned',
    consumers: Number(spec.info?.['x-consumers'] || 0),
    sampleRequest: requestExample,
    sampleResponse: responseExample,
    responseStatus: Number(responseCode),
    explanations: spec.info?.['x-explanations'] || {},
    document: spec.info?.['x-document'] || null,
    schema: storedFields || {
      pathParameters: (operation.parameters || []).filter((item) => item.in === 'path').map((item) => ({
        name: item.name,
        type: item.schema?.type || 'string',
        required: Boolean(item.required),
        description: item.description || '',
        example: item.schema?.example || '',
      })),
      request: fieldsFromSchema(requestSchema, 'request', '', placeholders),
      response: fieldsFromSchema(responseSchema, 'response', '', placeholders),
    },
    parameters: (operation.parameters || []).map((item) => ({
      name: item.name,
      in: item.in,
      required: Boolean(item.required),
      description: item.description || '',
      example: item.schema?.example ?? '',
    })),
    servers: (spec.servers || []).map((server) => ({ url: server.url, description: server.description || '' })),
    changelog: history,
    createdAt: history[0]?.date || null,
  }
}

// `git log` per spec is slow on large or synced folders and was re-run on every catalog read; history only changes
// when the catalog repo changes, so it is cached briefly and cleared on sync/write.
const HISTORY_TTL_MS = 5 * 60 * 1000
const historyCache = new Map()
export function invalidateHistory() {
  historyCache.clear()
}

function historyFor(fileName) {
  const cached = historyCache.get(fileName)
  if (cached && Date.now() - cached.at < HISTORY_TTL_MS) return cached.value
  const value = readHistory(fileName)
  historyCache.set(fileName, { at: Date.now(), value })
  return value
}

async function readHistory(fileName) {
  try {
    const log = await git(['log', '-8', '--format=%h%x09%ad%x09%s', '--date=short', '--', `openapi/${fileName}`])
    if (!log) return []
    return log.split('\n').filter(Boolean).map((line) => {
      const [commit, date, ...rest] = line.split('\t')
      return {
        date,
        version: commit,
        type: 'Git',
        title: rest.join('\t') || 'Spec updated',
        description: `Commit ${commit} changed openapi/${fileName}.`,
      }
    })
  } catch {
    return []
  }
}

// Discovered APIs (backend/discovery.js) are stored in the DB; the loader is injected to keep this module DB-free.
let discoveredLoader = null
let discoveredCache = null
const DISCOVERED_TTL_MS = 30000

export function setDiscoveredLoader(loader) {
  discoveredLoader = loader
  discoveredCache = null
}

export function invalidateDiscovered() {
  discoveredCache = null
}

async function discoveredRows() {
  if (!discoveredLoader) return []
  if (!discoveredCache || Date.now() - discoveredCache.at > DISCOVERED_TTL_MS) {
    discoveredCache = { at: Date.now(), rows: await discoveredLoader() }
  }
  return discoveredCache.rows
}

const CURATED_FIELDS = ['name', 'desc', 'domain', 'owner', 'tags', 'lifecycle', 'version']

// Azure DevOps' default README text ("TODO: Give a short introduction…") is a placeholder, not documentation.
export const isReadmeTemplate = (text) => /^\s*(TODO:|If you want to learn more about creating good readme files)/i.test(String(text || ''))

export function withoutReadmeTemplate(spec) {
  if (!spec?.info || !isReadmeTemplate(spec.info.description)) return spec
  const { description, ...info } = spec.info
  return { ...spec, info }
}

export const specHash = (spec) => createHash('sha256').update(JSON.stringify(spec ?? null)).digest('hex')

const SOURCE_REF = /\s*\([^()]*(?:\/src\/|\.csproj|\.cs\b)[^()]*\)|\s*(?:\/[\w.-]+)+\.(?:cs|csproj)(?::\d+)?/g

// External copy of a generated spec: drops vendor extensions (x-source, x-generated-from, ...) and repository file references.
export function externalSpec(node) {
  if (Array.isArray(node)) return node.map(externalSpec)
  if (node && typeof node === 'object') {
    return Object.fromEntries(Object.entries(node).filter(([key]) => !key.startsWith('x-')).map(([key, value]) => [key, externalSpec(value)]))
  }
  return typeof node === 'string' ? node.replace(SOURCE_REF, '').trim() : node
}

function shapeDiscovered(row) {
  const evidence = row.evidence || {}
  const toChange = (entry) => ({
    date: String(entry.date || '').slice(0, 10),
    version: String(entry.commit || '').slice(0, 7),
    type: 'Discovery',
    title: entry.title,
    description: entry.description,
    changeType: entry.changeType || null,
    details: entry.details || [],
  })
  const changelog = (row.history || []).map(toChange)
  const pendingReview = row.review?.status === 'pending' ? row.review : null
  const approval = row.kind === 'draft' ? row.curated?.externalApproval || null : null
  const readme = isReadmeTemplate(evidence.readme?.excerpt) ? '' : evidence.readme?.excerpt || ''
  const discovery = {
    kind: row.kind,
    official: row.kind === 'spec',
    sourceName: row.source_name,
    repository: row.repository,
    branch: row.branch,
    commit: row.commit_id,
    projectPath: row.project_path,
    specPath: row.spec_path,
    discoveredAt: row.discovered_at,
    firstDiscoveredAt: row.first_discovered_at,
    project: evidence.project || null,
    swagger: evidence.swagger || null,
    readme: evidence.readme || null,
    endpoints: (evidence.endpoints || []).slice(0, 100),
    documents: (evidence.documents || []).map((doc) => (isReadmeTemplate(doc.excerpt) ? { ...doc, excerpt: '' } : doc)),
    samples: evidence.samples || [],
    sampleScan: evidence.sampleScan || null,
    requests: evidence.requests || [],
    generated: evidence.generated ? { valid: evidence.generated.valid, errors: evidence.generated.errors, operations: evidence.generated.operations, schemas: evidence.generated.schemas, unresolved: evidence.generated.unresolved, generatedAt: evidence.generated.generatedAt, commit: evidence.generated.commit, auth: evidence.generated.auth, lastFailure: evidence.generated.lastFailure || null } : null,
    sync: { mode: row.sync_mode, status: row.sync_status || null, lastSyncAt: row.sync_finished_at || row.last_discovery_at || null, nextSyncAt: nextRunAt(row) },
    review: row.review ? { status: row.review.status, detectedAt: row.review.detectedAt, commit: row.review.commit, changes: row.review.changes || [], approvedBy: row.review.approvedBy || null, approvedAt: row.review.approvedAt || null } : null,
    externalApproval: approval ? { approvedBy: approval.approvedBy, approvedAt: approval.approvedAt, commit: approval.commit, current: approval.specHash === specHash(row.generated_spec) } : null,
  }
  let shaped = row.kind === 'spec' && row.spec ? shapeSpec(`${row.id}.openapi.json`, row.spec, changelog) : null
  if (shaped) {
    shaped.specFile = null
    if (!shaped.desc && readme) {
      shaped.desc = readme
      discovery.descSource = 'README'
    }
  } else {
    const first = discovery.endpoints[0]
    const generated = discovery.generated?.valid && row.generated_spec
      ? shapeSpec(`${row.id}.openapi.json`, { ...row.generated_spec, paths: inlineSchemas(row.generated_spec, row.generated_spec.paths) }, changelog, { placeholders: false })
      : null
    shaped = {
      id: row.id,
      specFile: null,
      name: row.name,
      desc: readme || evidence.swagger?.description || '',
      endpoint: first ? `${first.method} ${first.path}` : '',
      method: first?.method || '',
      path: first?.path || '',
      domain: 'Uncategorized',
      type: 'REST',
      version: evidence.swagger?.version || (evidence.generated?.versions?.length ? evidence.generated.versions.join(', ') : 'Unversioned'),
      lifecycle: 'Draft',
      tags: [],
      owner: 'Unassigned',
      consumers: 0,
      sampleRequest: null,
      sampleResponse: null,
      responseStatus: null,
      explanations: {},
      document: null,
      schema: generated?.schema || { pathParameters: [], request: [], response: [] },
      parameters: generated?.parameters || [],
      servers: [],
      changelog,
      createdAt: changelog[changelog.length - 1]?.date || null,
    }
    if (shaped.desc) discovery.descSource = readme ? 'README' : 'Swagger configuration'
  }
  for (const field of CURATED_FIELDS) {
    if (row.curated?.[field] != null) shaped[field] = row.curated[field]
  }
  // What external clients see while a breaking change waits for review: the last approved contract, no repository metadata.
  let externalVariant = null
  if (approval?.spec) {
    // Approved generated draft: external clients only ever get the pinned snapshot, even after the source changes.
    const approvedHistory = (row.history || []).filter((entry) => String(entry.date) <= String(approval.approvedAt)).map(toChange)
    const spec = externalSpec(approval.spec)
    externalVariant = shapeSpec(`${row.id}.openapi.json`, { ...spec, paths: inlineSchemas(spec, spec.paths) }, approvedHistory, { placeholders: false })
  } else if (pendingReview?.approvedSpec) {
    const approvedHistory = (row.history || []).filter((entry) => String(entry.date) < String(pendingReview.detectedAt)).map(toChange)
    externalVariant = shapeSpec(`${row.id}.openapi.json`, pendingReview.approvedSpec, approvedHistory)
  }
  if (externalVariant) {
    externalVariant.specFile = null
    for (const field of CURATED_FIELDS) if (row.curated?.[field] != null) externalVariant[field] = row.curated[field]
  }
  return { ...shaped, discovery, externalVariant }
}

export async function listCatalogApis() {
  const dir = specDir()
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name.endsWith('.openapi.json')).sort() : []
  const histories = await Promise.all(files.map((fileName) => historyFor(fileName)))
  const apis = []
  for (const [index, fileName] of files.entries()) {
    const spec = readJson(path.join(dir, fileName))
    const shaped = shapeSpec(fileName, spec, histories[index])
    if (shaped) apis.push(shaped)
  }
  const ids = new Set(apis.map((item) => item.id))
  for (const row of await discoveredRows()) {
    if (!ids.has(row.id)) apis.push(shapeDiscovered(row))
  }
  return apis
}

export function fileCatalogIds() {
  const dir = specDir()
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((name) => name.endsWith('.openapi.json')).map((name) => name.replace(/\.openapi\.json$/, ''))
}

export function listCatalogTags(apis) {
  const file = path.join(catalogDir(), 'tags.json')
  const definitions = fs.existsSync(file) ? readJson(file) : []
  const byName = new Map(definitions.map((tag) => [tag.tag, tag]))
  const used = new Map()
  for (const api of apis) {
    for (const tagName of api.tags || []) {
      if (!used.has(tagName)) used.set(tagName, [])
      used.get(tagName).push(api.name)
    }
  }
  const names = new Set([...byName.keys(), ...used.keys()])
  return [...names].map((tagName) => {
    const defined = byName.get(tagName)
    const apisUsing = used.get(tagName) || []
    return {
      tag: tagName,
      category: defined?.category || 'Uncategorized',
      description: defined?.description || 'Tag found on an OpenAPI spec.',
      owner: defined?.owner || 'Needs owner',
      rules: defined?.rules || [],
      color: defined?.color || '',
      background: defined?.background || '',
      apis: apisUsing,
      count: apisUsing.length,
    }
  }).sort((a, b) => a.category.localeCompare(b.category) || a.tag.localeCompare(b.tag))
}

async function loadSpec(specId, { external = false } = {}) {
  const unknown = (status, message) => Object.assign(new Error(message), { status, expose: true })
  if (!SPEC_ID.test(specId)) throw unknown(400, 'Unknown API spec.')
  const fileName = `${specId}.openapi.json`
  const file = path.join(specDir(), fileName)
  if (file.startsWith(specDir() + path.sep) && fs.existsSync(file)) return { spec: readJson(file), fileName }
  const row = (await discoveredRows()).find((entry) => entry.id === specId)
  if (external && row?.kind === 'draft') {
    if (row.curated?.externalApproval?.spec) return { spec: externalSpec(row.curated.externalApproval.spec), fileName }
    throw unknown(404, 'API not found.')
  }
  if (external && row?.review?.status === 'pending' && row.review.approvedSpec) return { spec: row.review.approvedSpec, fileName }
  if (row?.kind === 'spec' && row.spec) return { spec: row.spec, fileName }
  if (row) throw unknown(404, 'No official OpenAPI specification is available for this API. Its draft entry was derived from source code.')
  throw unknown(400, 'Unknown API spec.')
}

async function loadOperation(specId, options) {
  const { spec, fileName } = await loadSpec(specId, options)
  const pathName = Object.keys(spec.paths || {})[0]
  const method = Object.keys(spec.paths?.[pathName] || {})[0]
  const operation = spec.paths?.[pathName]?.[method]
  return { spec, pathName, method, operation, fileName }
}

export async function specDocument(specId, options) {
  const { spec } = await loadSpec(specId, options)
  return spec
}

export async function postmanCollection(specId, options) {
  const { spec, pathName, method, operation } = await loadOperation(specId, options)
  const example = operation.requestBody?.content?.['application/json']?.example
  return {
    info: {
      name: spec.info?.title || specId,
      schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
    },
    variable: [{ key: 'baseUrl', value: 'sandbox://spec' }],
    item: [
      {
        name: spec.info?.title || specId,
        request: {
          method: method.toUpperCase(),
          header: [{ key: 'Content-Type', value: 'application/json' }],
          url: `{{baseUrl}}${pathName}`,
          description: spec.info?.description || '',
          body: example ? { mode: 'raw', raw: JSON.stringify(example, null, 2) } : undefined,
        },
      },
    ],
  }
}

function fillPath(apiPath, pathParams) {
  return String(apiPath).replace(/\{([^}]+)\}/g, (_match, name) => {
    const value = pathParams?.[name]
    if (value == null || value === '') {
      const error = new Error('Check the required fields and try again.')
      error.status = 400
    error.expose = true
      throw error
    }
    return encodeURIComponent(String(value))
  })
}

function explainStatus(status) {
  if (status >= 200 && status < 300) return 'The API accepted the request.'
  if (status === 400) return 'The API rejected the request because something was missing or invalid.'
  if (status === 401 || status === 403) return 'The API refused the request because this caller is not allowed.'
  if (status === 404) return 'The API could not find that record.'
  if (status >= 500) return 'The API server had a problem and did not finish the request.'
  return `The API returned status ${status}.`
}

function assertLiveUrl(target) {
  let url
  try {
    url = new URL(target)
  } catch {
    const error = new Error('This spec does not have a live server URL yet.')
    error.status = 400
    error.expose = true
    throw error
  }
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) {
    const error = new Error('Live tests only allow http and https servers from the spec.')
    error.status = 400
    error.expose = true
    throw error
  }
  const allow = (process.env.API_TEST_ALLOWLIST || '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean)
  if (!allow.includes(url.hostname.toLowerCase())) {
    const error = new Error('This server is not on the test allowlist. Use the sandbox, or add the host to API_TEST_ALLOWLIST.')
    error.status = 400
    error.expose = true
    throw error
  }
  return url
}

function typeMatches(value, type) {
  if (type === 'string') return typeof value === 'string'
  if (type === 'integer') return Number.isInteger(value)
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value)
  if (type === 'boolean') return typeof value === 'boolean'
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  return true
}

function validateRequest(operation, input) {
  const checks = []
  for (const parameter of operation.parameters || []) {
    if (parameter.in !== 'path') continue
    const value = input.pathParams?.[parameter.name]
    const ok = value != null && String(value).trim() !== ''
    checks.push({
      name: parameter.name,
      ok,
      message: ok ? `${parameter.name} is filled in.` : `${parameter.name} is required in the path.`,
    })
  }
  const schema = operation.requestBody?.content?.['application/json']?.schema
  if (schema?.type === 'object') {
    const body = input.body
    const isObject = Boolean(body) && typeof body === 'object' && !Array.isArray(body)
    if (!isObject) {
      checks.push({ name: 'body', ok: false, message: 'The request body must be a JSON object.' })
    } else {
      for (const [name, property] of Object.entries(schema.properties || {})) {
        const required = (schema.required || []).includes(name)
        const value = body[name]
        const missing = value == null || value === ''
        if (missing && required) {
          checks.push({ name, ok: false, message: `${name} is required.` })
        } else if (!missing && property.type && !typeMatches(value, property.type)) {
          checks.push({ name, ok: false, message: `${name} should be a ${property.type}.` })
        } else if (!missing) {
          checks.push({ name, ok: true, message: `${name} looks right.` })
        }
      }
    }
  }
  return checks
}

export async function tryOperation(input, options = {}) {
  const { spec, pathName, method, operation } = await loadOperation(input.specId)
  const mode = input.mode === 'live' ? 'live' : 'sandbox'
  const responseCode = Object.keys(operation.responses || {})[0] || '200'
  const example = operation.responses?.[responseCode]?.content?.['application/json']?.example ?? {}
  const checks = validateRequest(operation, input)
  const failed = checks.filter((check) => !check.ok)
  if (failed.length) {
    return {
      mode,
      status: 400,
      ok: false,
      summary: `This request does not match the spec. ${failed[0].message}`,
      checks,
      body: null,
    }
  }
  if (mode === 'sandbox') {
    if (typeof options.execute === 'function') {
      const executed = await options.execute({
        specId: input.specId,
        name: spec.info?.title || input.specId,
        method: method.toUpperCase(),
        path: fillPath(pathName, input.pathParams || {}),
        pathParams: input.pathParams || {},
        body: input.body ?? null,
      })
      return {
        mode,
        status: executed.status,
        ok: executed.ok,
        summary: `Request matches the spec. ${explainStatus(executed.status)} This response came from the workbench API.`,
        checks,
        body: executed.body,
      }
    }
    const status = Number(responseCode)
    return {
      mode,
      status,
      ok: status >= 200 && status < 300,
      summary: `Request matches the spec. ${explainStatus(status)} This is the sample response from the OpenAPI file.`,
      checks,
      body: example,
    }
  }
  const server = (spec.servers || []).find((item) => /^https?:\/\//.test(item.url || ''))
  if (!server) {
    const error = new Error('This spec only has a sandbox server. Add an https server URL to the OpenAPI file to call a real API.')
    error.status = 400
    error.expose = true
    throw error
  }
  const pathValue = fillPath(pathName, input.pathParams || {})
  const url = assertLiveUrl(new URL(pathValue, server.url.endsWith('/') ? server.url : `${server.url}/`).toString())
  const headers = { accept: 'application/json' }
  let body
  if (input.body != null && !['get', 'head'].includes(method)) {
    body = JSON.stringify(input.body)
    headers['content-type'] = 'application/json'
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetch(url, { method: method.toUpperCase(), headers, body, redirect: 'manual', signal: controller.signal })
    const text = await response.text()
    const trimmed = text.slice(0, 100_000)
    let parsed = trimmed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      parsed = trimmed
    }
    return {
      mode,
      status: response.status,
      ok: response.ok,
      summary: explainStatus(response.status),
      checks,
      body: parsed,
    }
  } catch {
    const error = new Error('The live API did not respond.')
    error.status = 502
    error.expose = true
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function writeSpec(payload) {
  invalidateHistory()
  const id = payload.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  if (!SPEC_ID.test(id)) {
    const error = new Error('Check the required fields and try again.')
    error.status = 400
    error.expose = true
    throw error
  }
  const endpoint = String(payload.endpoint || '').trim().match(/^(GET|POST|PUT|PATCH|DELETE)\s+(\/\S+)$/i)
  const method = endpoint ? endpoint[1].toLowerCase() : 'get'
  const apiPath = endpoint ? endpoint[2] : `/${id}`
  const spec = {
    openapi: '3.0.3',
    info: {
      title: payload.name,
      version: payload.version || 'v1.0',
      description: payload.desc || payload.name,
      'x-domain': payload.domain,
      'x-owner': payload.owner,
      'x-lifecycle': payload.lifecycle || 'Draft',
      'x-explanations': {
        Business: { summary: payload.desc || payload.name, evaluates: [], returns: [] },
        Developer: { summary: payload.desc || payload.name, evaluates: [], returns: [] },
        Partner: { summary: payload.desc || payload.name, evaluates: [], returns: [] },
      },
    },
    servers: [{ url: 'sandbox://spec', description: 'Sandbox. Try It returns the example saved in this file.' }],
    paths: {
      [apiPath]: {
        [method]: {
          operationId: id,
          summary: payload.desc || payload.name,
          tags: payload.tags || [],
          responses: {
            '200': {
              description: payload.desc || 'Example response',
              content: { 'application/json': { example: payload.sampleResponse || { ok: true } } },
            },
          },
          ...(payload.sampleRequest
            ? { requestBody: { required: true, content: { 'application/json': { example: payload.sampleRequest } } } }
            : {}),
        },
      },
    },
  }
  const dir = specDir()
  fs.mkdirSync(dir, { recursive: true })
  const fileName = `${id}.openapi.json`
  const file = path.join(dir, fileName)
  if (!file.startsWith(dir + path.sep)) {
    const error = new Error('Check the required fields and try again.')
    error.status = 400
    error.expose = true
    throw error
  }
  fs.writeFileSync(file, `${JSON.stringify(spec, null, 2)}\n`)
  await git(['add', '--', `openapi/${fileName}`])
  await git(['-c', 'user.name=CoAction Workbench', '-c', 'user.email=workbench@local', 'commit', '-m', `Add ${payload.name} spec`]).catch((error) => {
    if (!/nothing to commit/i.test(String(error.stderr || error.stdout || error.message))) throw error
  })
  invalidateHistory()
  const apis = await listCatalogApis()
  return apis.find((api) => api.id === id)
}
