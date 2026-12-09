// Automatic API discovery for Azure Repos catalog sources.
// Read-only: repository files are fetched as text and parsed with regular expressions. Nothing from the
// repository is executed, built or sent to any external service; all repository content is treated as untrusted.
import { createHash } from 'node:crypto'
import { parse as parseYaml } from 'yaml'
import { changedPaths, detectSpec, listRepositoryItems, nextRunAt, openRepository, readRepositoryFile, toSource } from './azureDevOps.js'
import { recordAudit } from './authz.js'
import { fileCatalogIds, invalidateDiscovered, isReadmeTemplate, setDiscoveredLoader, specHash, withoutReadmeTemplate } from './catalog.js'
import { buildDraftSpec, diffSpecs, parseModels, parseProjectConfig, splitTopLevel, xmlDoc } from './openapiDraft.js'
import { extractEnvironmentCandidates, specServerCandidates, syncDiscoveredEnvironments, validateTouched } from './environments.js'

const STAGES = [
  ['connect', 'Connecting to repository'],
  ['scan', 'Scanning repository'],
  ['analyze', 'Analyzing API source code'],
  ['specs', 'Discovering OpenAPI specifications'],
  ['generate', 'Generating API information'],
  ['library', 'Creating or updating API Library entries'],
]
const IGNORED_PATH = /(^|\/)(bin|obj|node_modules|packages|\.git|\.vs|\.vscode|\.idea|dist|wwwroot|TestResults|\.github|\.azuredevops)(\/|$)/i
const NON_CURRENT_PATH = /(^|\/)(archive|archived|design-archive|old|deprecated|backup|bak|samples?|examples?|tests?|mocks?)(\/|$)/i
const NON_SPEC_FILE = /(^|\/)(package(-lock)?|appsettings[^/]*|launchsettings|tsconfig[^/]*|global|nuget|packages\.lock|[^/]+\.deps|[^/]+\.runtimeconfig[^/]*|azure-pipelines[^/]*|docker-compose[^/]*|\.?eslintrc[^/]*|\.?prettierrc[^/]*|omnisharp|libman|bundleconfig|stylecop)\.(json|ya?ml)$/i
const SOURCE_FILE = /(^|\/)(Program|Startup)\.cs$|Controller\.cs$|(^|\/)(Controllers|Endpoints|Apis|Routes|Modules)\/[^/]+\.cs$/i
const MAX_READS = 300
const MAX_SOURCE_BYTES = 512 * 1024
const MAX_SPEC_BYTES = 2 * 1024 * 1024
const MAX_SPEC_FILES = 100
const MAX_FILES_PER_PROJECT = 150
const MAX_DOCS = 25
const MAX_SAMPLES = 15
const MAX_SAMPLE_BYTES = 256 * 1024
const MAX_ENDPOINTS = 200
const DOC_FILE = /\.(md|markdown)$/i
const NON_API_DOC = /^(agents|claude|copilot-instructions|contributing|code_of_conduct|license|security|pull_request_template|issue_template)([-_.][^/]*)?\.(md|markdown)$/i
const SAMPLE_PATH = /(^|\/)(samples?|examples?|sample-payloads|payloads)\/([^/]+\/)*[^/]+\.json$/i
const REQUEST_FILE = /\.http$/i
const MAX_REQUEST_FILES = 5
const STATE_KEY = /^(state|statecode|riskstate|governingstate|jurisdiction|jurisdictioncode)$/i
const ARCHIVE_PATH = /(^|\/)(archive|archived|design-archive|old|deprecated|backup|bak)(\/|$)/i
const SENSITIVE_NAME = /(secret|password|passwd|credential|\.env|private[-_]?key|token|cert|\.pfx|\.pem)/i
const SENSITIVE_KEY = /^(password|passwd|pwd|secret|client[-_]?secret|api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|private[-_]?key|authorization|ssn|social[-_]?security(number)?|card[-_]?number|cvv|account[-_]?number|routing[-_]?number)$/i

// Returns why a sample looks sensitive, or ''. Repository samples are only linked when this is empty.
export function sensitiveReason(value, depth = 0) {
  if (depth > 12 || value == null) return ''
  if (typeof value === 'string') {
    if (/eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/.test(value)) return 'token-like value'
    if (/^\d{3}-\d{2}-\d{4}$/.test(value)) return 'SSN-like value'
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)) return 'private key'
    return ''
  }
  if (typeof value !== 'object') return ''
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value) && SENSITIVE_KEY.test(key) && child !== null && child !== '') return `field "${clean(key, 60)}"`
    const nested = sensitiveReason(child, depth + 1)
    if (nested) return nested
  }
  return ''
}

// Two-letter state codes found under state-like keys, e.g. "stateCode": "CA".
export function sampleStates(value, found = new Set(), depth = 0) {
  if (depth > 12 || !value || typeof value !== 'object') return found
  for (const [key, child] of Object.entries(value)) {
    if (!Array.isArray(value) && STATE_KEY.test(key) && typeof child === 'string' && /^[A-Za-z]{2}$/.test(child.trim())) found.add(child.trim().toUpperCase())
    else sampleStates(child, found, depth + 1)
  }
  return found
}

// Request scenarios from a REST Client .http file. Header values are never kept, only names.
export function parseHttpFile(filePath, text) {
  const vars = Object.fromEntries([...text.matchAll(/^@([\w-]+)\s*=\s*(.*)$/gm)].map((m) => [m[1], m[2].trim()]))
  const scenarios = []
  for (const block of text.split(/^###/m).slice(1)) {
    const lines = block.split(/\r?\n/)
    const name = clean(lines[0], 120)
    const at = lines.findIndex((line) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\S/.test(line.trim()))
    if (at < 0) continue
    const [method, rawUrl] = lines[at].trim().split(/\s+/)
    const url = rawUrl.replace(/\{\{baseUrl\}\}/g, '').replace(/\{\{([\w-]+)\}\}/g, (m, key) => (key === 'baseUrl' ? '' : `{${key}}`))
    const headers = []
    let i = at + 1
    for (; i < lines.length && lines[i].trim(); i += 1) {
      const header = lines[i].match(/^([\w-]+)\s*:/)
      if (header) headers.push(clean(header[1], 60))
    }
    const body = lines.slice(i).join('\n').trim()
    const ref = body.match(/^<\s*(\S+)/)?.[1]
    const bodyFile = ref ? resolveRelative(dirOf(filePath), ref) : null
    scenarios.push({ file: filePath, name, method, path: clean(url, 300), headers, auth: headers.some((h) => /^authorization$/i.test(h)), bodyFile, inlineBody: !ref && body ? clean(body, 2000) : null })
  }
  return { baseUrl: vars.baseUrl ? clean(vars.baseUrl, 200) : null, scenarios }
}

function resolveRelative(dir, ref) {
  const parts = (dir === '/' ? [] : dir.split('/').filter(Boolean))
  for (const segment of ref.split('/')) {
    if (segment === '..') parts.pop()
    else if (segment && segment !== '.') parts.push(segment)
  }
  return `/${parts.join('/')}`
}

export const clean = (value, max = 300) => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max)
const lineAt = (text, index) => text.slice(0, index).split('\n').length
const dirOf = (filePath) => filePath.slice(0, filePath.lastIndexOf('/')) || '/'
const baseName = (filePath) => filePath.slice(filePath.lastIndexOf('/') + 1)
const isUnder = (filePath, dir) => dir === '/' || filePath.toLowerCase().startsWith(`${dir.toLowerCase()}/`)
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

export function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 60)
    .replace(/^-+|-+$/g, '') || 'api'
}

// Returns `code` (comments blanked) and `masked` (comments and string contents blanked), both index-aligned with the input.
export function scanSource(text) {
  let code = ''
  let masked = ''
  let i = 0
  const n = text.length
  while (i < n) {
    const c = text[i]
    const d = text[i + 1]
    if (c === '/' && (d === '/' || d === '*')) {
      const end = d === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2)
      const stop = end === -1 ? n : d === '/' ? end : end + 2
      const blank = text.slice(i, stop).replace(/[^\n]/g, ' ')
      code += blank
      masked += blank
      i = stop
      continue
    }
    if (c === '"' || c === "'") {
      const verbatim = c === '"' && (text[i - 1] === '@' || (text[i - 1] === '$' && text[i - 2] === '@'))
      let j = i + 1
      while (j < n) {
        if (verbatim) {
          if (text[j] === '"') {
            if (text[j + 1] === '"') { j += 2; continue }
            break
          }
        } else {
          if (text[j] === '\\') { j += 2; continue }
          if (text[j] === c || text[j] === '\n') break
        }
        j += 1
      }
      const literal = text.slice(i, j + 1)
      code += literal
      masked += c + literal.slice(1, -1).replace(/[^\n]/g, '_') + (literal.length > 1 ? literal.slice(-1) : '')
      i = j + 1
      continue
    }
    code += c
    masked += c
    i += 1
  }
  return { code, masked }
}

export function attributeStart(masked, index) {
  let i = index - 1
  while (i >= 0 && !';{}'.includes(masked[i])) i -= 1
  return i + 1
}

function authFrom(block) {
  if (/\bAllowAnonymous\b/.test(block)) return 'anonymous'
  if (/\bAuthorize\b/.test(block)) return 'required'
  return null
}

function normalizeTemplate(template) {
  return String(template).replace(/\{\*{0,2}([A-Za-z_][\w-]*)[^}]*\}/g, '{$1}')
}

export function joinRoute(base, sub) {
  if (sub && /^~?\//.test(sub)) return `/${sub.replace(/^~?\/+/, '').replace(/\/+$/, '')}`
  const parts = [base, sub].filter(Boolean).map((part) => part.replace(/^~?\/+|\/+$/g, '')).filter(Boolean)
  return `/${parts.join('/')}`
}

function responsesFrom(block) {
  const out = []
  for (const match of block.matchAll(/\bProducesResponseType\b([\s\S]{0,300}?)\)\s*\]/g)) {
    const segment = match[1]
    const type = segment.match(/typeof\s*\(\s*([^)]+?)\s*\)/)?.[1] || segment.match(/^\s*<\s*([^>(]+(?:<[^>]*>)?)\s*>/)?.[1] || ''
    const status = segment.match(/Status(\d{3})/)?.[1] || segment.match(/(?:^|[(,\s])(\d{3})(?=\s*[,)]|\s*$)/)?.[1] || ''
    if (status || type) out.push({ status: status ? Number(status) : null, type: clean(type, 120) })
  }
  return out
}

function matchingParen(masked, open) {
  let depth = 0
  for (let i = open; i < masked.length; i += 1) {
    if (masked[i] === '(') depth += 1
    else if (masked[i] === ')' && --depth === 0) return i
  }
  return -1
}

// Group 2 covers generics, primary-constructor parameters and the base list (run on masked text, so no strings/comments).
const CLASS_RE = /\bclass\s+([A-Za-z_]\w*)([^{;]*)\{/g
const ROUTE_RE = /\bRoute\s*\(\s*(?:template\s*:\s*)?@?"([^"]*)"/g
const HTTP_RE = /\bHttp(Get|Post|Put|Patch|Delete)(?:Attribute)?\b(?:\s*\(\s*(?:template\s*:\s*)?@?"([^"]*)")?/g
const SIGNATURE_RE = /\b(?:public|internal|protected)\b[^;{=]*?\b([A-Za-z_]\w*)\s*\(/

// ASP.NET Core attribute-routed controllers.
export function parseControllers(filePath, raw) {
  const { code, masked } = scanSource(raw)
  const classes = [...masked.matchAll(CLASS_RE)]
  const endpoints = []
  classes.forEach((match, index) => {
    const name = match[1]
    const start = match.index
    const end = classes[index + 1]?.index ?? masked.length
    const prelude = code.slice(attributeStart(masked, start), start)
    if (!(/Controller$/.test(name) || /\bApiController\b/.test(prelude) || /:\s*[^:]*\bController(Base)?\b/.test(match[2]))) return
    const controller = name.replace(/Controller$/, '')
    const classRoutes = [...prelude.matchAll(ROUTE_RE)].map((route) => route[1]).slice(0, 3)
    const classAuth = authFrom(prelude)
    const classVersions = [...prelude.matchAll(/\bApiVersion\s*\(\s*"?([\d.]+)/g)].map((m) => m[1])
    const body = code.slice(start, end)
    for (const http of body.matchAll(HTTP_RE)) {
      const at = start + http.index
      if (masked[at] !== 'H' || !/[[,]\s*$/.test(masked.slice(Math.max(0, at - 80), at))) continue
      const signature = SIGNATURE_RE.exec(masked.slice(at, at + 3000))
      const blockEnd = signature ? at + signature.index : at
      const block = code.slice(attributeStart(masked, at), blockEnd)
      const action = signature?.[1] || ''
      const template = http[2] ?? [...block.matchAll(ROUTE_RE)][0]?.[1] ?? ''
      let requestType = ''
      let returnType = ''
      const parameters = []
      if (signature) {
        const open = at + signature.index + signature[0].length - 1
        const close = matchingParen(masked, open)
        const params = close > open ? code.slice(open + 1, close) : ''
        requestType = params.match(/\[\s*FromBody[^\]]*\]\s*([\w.<>[\]?, ]+?)\s+[A-Za-z_]\w*\s*(?:=|,|$)/)?.[1] || ''
        returnType = code.slice(at + signature.index, open).replace(/^\s*(?:(?:public|internal|protected|async|virtual|override|static|new|sealed)\s+)*/, '').replace(/\s*[A-Za-z_]\w*\s*$/, '').trim()
        for (const param of splitTopLevel(params)) {
          const attrs = (param.match(/\[[^\]]*\]/g) || []).join(' ')
          const bare = param.replace(/\[[^\]]*\]/g, '').trim()
          const m = bare.match(/^(.+?)\s+([A-Za-z_]\w*)\s*(=.*)?$/)
          if (!m || /\b(FromServices|FromBody|FromForm)\b/.test(attrs) || /\b(CancellationToken|HttpContext|HttpRequest)$/.test(m[1])) continue
          const wireName = attrs.match(/\bName\s*=\s*"([^"]+)"/)?.[1] || ''
          const kind = /\bFromHeader\b/.test(attrs) ? 'header' : /\bFromQuery\b/.test(attrs) ? 'query' : /\bFromRoute\b/.test(attrs) || new RegExp(`\\{\\*{0,2}${m[2]}(?::|\\?|\\}|=)`, 'i').test(template) ? 'path' : /^[\w.]+\??$/.test(m[1]) && /^(string|bool|byte|short|int|long|decimal|double|float|Guid|DateTime|DateTimeOffset|DateOnly)\??$/.test(m[1].split('.').pop()) ? 'query' : ''
          if (kind) parameters.push({ name: m[2], wireName, in: kind, type: clean(m[1], 120), required: kind === 'path' || (!m[3] && !m[1].endsWith('?') && /\b(Required|BindRequired)\b/.test(attrs)) })
        }
      }
      const auth = authFrom(block) || classAuth
      const versions = [...block.matchAll(/\bMapToApiVersion\s*\(\s*"?([\d.]+)/g)].map((m) => m[1])
      const policies = [...`${prelude} ${block}`.matchAll(/\bAuthorize\s*\(\s*([^)\]]+)\)/g)].map((m) => clean(m[1], 120))
      const blockStart = attributeStart(masked, at)
      for (const base of classRoutes.length ? classRoutes : ['']) {
        const route = joinRoute(base, template).replace(/\[controller\]/gi, controller).replace(/\[action\]/gi, action)
        endpoints.push({
          method: http[1].toUpperCase(),
          path: clean(normalizeTemplate(route), 300),
          routeTemplate: clean(route, 300),
          controller: clean(controller, 120),
          action: clean(action, 120),
          file: filePath,
          line: lineAt(code, at),
          auth,
          policies,
          requestType: clean(requestType, 120),
          responses: responsesFrom(block).slice(0, 10),
          parameters,
          returnType: clean(returnType, 200),
          versions: versions.length ? versions : classVersions,
          produces: clean(`${prelude} ${block}`.match(/\bProduces\s*\(\s*"([^"]+)"/)?.[1] || '', 80),
          consumes: clean(`${prelude} ${block}`.match(/\bConsumes\s*\(\s*"([^"]+)"/)?.[1] || '', 80),
          doc: xmlDoc(raw.slice(blockStart, blockEnd)),
        })
      }
    }
  })
  return endpoints
}

// Minimal APIs: app.MapGet("/x", ...) and group.MapPost(...) where group = app.MapGroup("/prefix").
export function parseMinimalApis(filePath, raw) {
  const { code, masked } = scanSource(raw)
  const groups = new Map()
  for (const match of code.matchAll(/\b([A-Za-z_]\w*)\s*=\s*[\w.]+\s*\.\s*MapGroup\s*\(\s*@?"([^"]*)"/g)) {
    if (masked[match.index] === match[0][0]) groups.set(match[1], match[2])
  }
  const endpoints = []
  for (const match of code.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*Map(Get|Post|Put|Patch|Delete)\s*\(\s*@?"([^"]*)"/g)) {
    if (masked[match.index] !== match[0][0]) continue
    const statementEnd = masked.indexOf(';', match.index)
    const statement = code.slice(match.index, statementEnd === -1 ? undefined : statementEnd)
    const auth = /\bAllowAnonymous\b/.test(statement) ? 'anonymous' : /\bRequireAuthorization\b/.test(statement) ? 'required' : null
    endpoints.push({
      method: match[2].toUpperCase(),
      path: clean(normalizeTemplate(joinRoute(groups.get(match[1]) || '', match[3].replace(/^\/+/, ''))), 300),
      controller: '',
      action: '',
      file: filePath,
      line: lineAt(code, match.index),
      auth,
      requestType: '',
      responses: [],
    })
  }
  return endpoints
}

// Records runtime Swagger generation (Swashbuckle / NSwag / Microsoft.AspNetCore.OpenApi) and the declared doc info.
export function parseSwaggerConfig(filePath, raw) {
  const { code, masked } = scanSource(raw)
  const marker = masked.search(/\b(AddSwaggerGen|AddOpenApiDocument|AddSwaggerDocument|AddOpenApi)\s*\(/)
  if (marker === -1) return null
  const doc = code.match(/SwaggerDoc\s*\(\s*@?"([^"]+)"\s*,\s*new\s+(?:[\w.]+\.)?OpenApiInfo\s*(?:\(\s*\))?\s*\{([\s\S]{0,2000}?)\}\s*\)/)
  const info = doc?.[2] || ''
  const field = (name) => clean(info.match(new RegExp(`\\b${name}\\s*=\\s*@?\\$?"((?:[^"\\\\]|\\\\.)*)"`))?.[1], 600)
  return {
    configured: true,
    file: filePath,
    line: lineAt(code, marker),
    docName: clean(doc?.[1], 60),
    title: field('Title'),
    version: field('Version'),
    description: field('Description'),
    uiEndpoint: clean(code.match(/SwaggerEndpoint\s*\(\s*@?"([^"]+)"/)?.[1], 200),
  }
}

export function analyzeProjectFile(filePath, content) {
  const name = baseName(filePath).replace(/\.csproj$/i, '')
  const test = /(^|[.\-_])(unit|integration|functional)?tests?([.\-_]|$)/i.test(name)
    || /Include="(xunit|nunit|MSTest\.TestFramework|Microsoft\.NET\.Test\.Sdk)"/i.test(content)
  const web = /Sdk\s*=\s*"Microsoft\.NET\.Sdk\.Web"/i.test(content)
    || /Include="(Microsoft\.AspNetCore\.(App|Mvc[\w.]*|OpenApi)|Swashbuckle[\w.]*|NSwag[\w.]*)"/i.test(content)
  return {
    name: clean(name, 120),
    path: filePath,
    dir: dirOf(filePath),
    api: web && !test,
    test,
    swaggerPackage: /Include="(Swashbuckle[\w.]*|NSwag[\w.]*|Microsoft\.AspNetCore\.OpenApi)"/i.test(content),
    targetFramework: clean(content.match(/<TargetFrameworks?>([^<]+)<\/TargetFrameworks?>/i)?.[1], 60),
  }
}

export function readmeExcerpt(markdown) {
  const paragraphs = []
  let current = []
  let inCode = false
  const flush = () => {
    if (current.length) paragraphs.push(current.join(' '))
    current = []
  }
  for (const line of String(markdown).replace(/\r/g, '').split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { inCode = !inCode; flush(); continue }
    if (inCode) continue
    const text = line.trim()
    if (!text || /^(#|!\[|\[!\[|<|\||-{3,}|={3,}|>)/.test(text)) { flush(); continue }
    current.push(text)
  }
  flush()
  const chosen = paragraphs.find((p) => p.length >= 30 && !/^([-*+]|\d+\.)\s/.test(p) && !isReadmeTemplate(p)) || ''
  return clean(chosen.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, ''), 600)
}

function countOperations(doc) {
  let count = 0
  for (const item of Object.values(doc.paths || {})) {
    for (const method of ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace']) if (item?.[method]) count += 1
  }
  return count
}

// Only valid, current JSON OpenAPI 3.x / Swagger 2.0 documents with operations are importable.
export function evaluateSpecFile(filePath, content) {
  const text = content.replace(/^\uFEFF/, '')
  const detected = detectSpec(filePath, text)
  if (!detected) return null
  const base = { path: filePath, format: detected.format, specVersion: clean(detected.specVersion, 20), title: clean(detected.title, 200), apiVersion: clean(detected.apiVersion, 60) }
  let doc
  try {
    doc = /\.json$/i.test(filePath) ? JSON.parse(text) : parseYaml(text, { maxAliasCount: 50 })
  } catch {
    return { ...base, valid: false, reason: 'Specification could not be parsed.' }
  }
  const version = String(doc.openapi || doc.swagger || '')
  let reason = ''
  if (!/^(3\.\d|2\.0)/.test(version)) reason = `Unsupported specification version "${clean(version, 20)}".`
  else if (!doc.info?.title) reason = 'Specification has no info.title.'
  else if (!countOperations(doc)) reason = 'Specification declares no operations.'
  else if (NON_CURRENT_PATH.test(dirOf(filePath))) reason = 'Stored in an archive, sample or test folder; not treated as a current definition.'
  return reason ? { ...base, valid: false, reason } : { ...base, valid: true, operations: countOperations(doc), doc }
}

function dedupe(endpoints) {
  const seen = new Set()
  return endpoints.filter((endpoint) => {
    const key = `${endpoint.method} ${endpoint.path.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Maps analyzed projects + spec files to API records. Never invents endpoints: drafts list only routes read from source.
export function buildRecords({ projects, specs }) {
  const records = []
  const warnings = []
  let skipped = 0
  const used = new Set()
  for (const project of projects.filter((entry) => entry.api)) {
    const title = project.swagger?.title
    const inside = specs.filter((spec) => spec.valid && !used.has(spec.path) && isUnder(spec.path, project.dir))
    const preferred = inside.find((spec) => title && spec.doc.info.title === title)
      || inside[0]
      || specs.find((spec) => spec.valid && !used.has(spec.path) && title && spec.doc.info.title === title)
    if (inside.length > 1) warnings.push({ subject: project.name, message: `${inside.length} specifications found under the project; imported ${preferred.path}.` })
    const evidence = {
      project: { name: project.name, path: project.path, targetFramework: project.targetFramework, swaggerPackage: project.swaggerPackage, analyzedFiles: project.analyzedFiles || 0 },
      swagger: project.swagger || null,
      readme: project.readme || null,
      endpoints: project.endpoints || [],
    }
    if (preferred) {
      used.add(preferred.path)
      records.push({ key: project.path, kind: 'spec', name: clean(preferred.doc.info.title, 200), projectPath: project.path, specPath: preferred.path, spec: preferred.doc, evidence })
      continue
    }
    const count = evidence.endpoints.length
    if (!count) {
      skipped += 1
      warnings.push({ subject: project.name, message: 'Web project with no attribute-routed controllers or minimal API routes found; no Library entry created.' })
      continue
    }
    records.push({ key: project.path, kind: 'draft', name: clean(title || project.name, 200), projectPath: project.path, specPath: null, spec: null, evidence })
    warnings.push({
      subject: project.name,
      message: project.swagger
        ? `No OpenAPI file is committed; Swagger is generated at runtime (${project.swagger.file}). Commit the generated swagger.json (for example with the Swashbuckle CLI "dotnet swagger tofile") to import the official definition. An internal draft was created from ${plural(count, 'source endpoint')}.`
        : `No OpenAPI specification found. An internal draft was created from ${plural(count, 'source endpoint')}. Add an OpenAPI document to the repository to import the official definition.`,
    })
  }
  for (const spec of specs) {
    if (used.has(spec.path)) continue
    if (!spec.valid) {
      skipped += 1
      warnings.push({ subject: spec.path, message: spec.reason })
      continue
    }
    used.add(spec.path)
    records.push({ key: spec.path, kind: 'spec', name: clean(spec.doc.info.title, 200), projectPath: null, specPath: spec.path, spec: spec.doc, evidence: { project: null, swagger: null, readme: null, endpoints: [] } })
  }
  return { records, warnings, skipped }
}

function contentHash(record) {
  const { evidence } = record
  const generated = record.generatedSpec ? { ...record.generatedSpec, info: { ...record.generatedSpec.info, 'x-generated-from': undefined } } : null
  return sha256(JSON.stringify({
    kind: record.kind,
    name: record.name,
    spec: record.spec,
    generated,
    endpoints: (evidence.endpoints || []).map(({ file, line, ...rest }) => rest),
    swagger: evidence.swagger ? { title: evidence.swagger.title, version: evidence.swagger.version, description: evidence.swagger.description } : null,
    readme: evidence.readme?.excerpt || '',
    documents: (evidence.documents || []).map((entry) => [entry.path, entry.excerpt || '']),
    samples: (evidence.samples || []).map((entry) => [entry.path, entry.bytes]),
    sampleScan: evidence.sampleScan ? [evidence.sampleScan.candidates, evidence.sampleScan.skipped] : null,
    requests: (evidence.requests || []).map((entry) => [entry.file, entry.method, entry.path, entry.bodyFile]),
  }))
}

// A failed regeneration never replaces the last valid source-derived spec.
export function resolveGeneratedSpec(record, old, { at, commit }) {
  if (record.kind !== 'draft' || !record.generationFailed || !old?.generated_spec || !old.generated?.valid) return { preserved: false }
  return {
    preserved: true,
    json: JSON.stringify(old.generated_spec),
    evidence: { ...old.generated, lastFailure: { at, commit, errors: record.evidence?.generated?.errors || [] } },
  }
}

function uniqueId(name, repository, taken) {
  const candidates = [slugify(name), slugify(`${name} ${repository}`)]
  for (const id of candidates) if (!taken.has(id)) return id
  for (let n = 2; ; n += 1) if (!taken.has(`${candidates[0]}-${n}`)) return `${candidates[0]}-${n}`
}

export async function ensureDiscoverySchema(query) {
  await query(`
    ALTER TABLE catalog_sources
      ADD COLUMN IF NOT EXISTS last_commit TEXT,
      ADD COLUMN IF NOT EXISTS last_discovery JSONB,
      ADD COLUMN IF NOT EXISTS last_discovery_at TIMESTAMPTZ
  `)
  await query(`
    CREATE TABLE IF NOT EXISTS discovered_apis (
      id TEXT PRIMARY KEY,
      source_key TEXT NOT NULL UNIQUE,
      source_id TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('spec', 'draft')),
      name TEXT NOT NULL,
      project_path TEXT,
      spec_path TEXT,
      spec JSONB,
      evidence JSONB NOT NULL DEFAULT '{}'::jsonb,
      content_hash TEXT NOT NULL,
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      commit_id TEXT NOT NULL,
      last_seen_commit TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      curated JSONB NOT NULL DEFAULT '{}'::jsonb,
      history JSONB NOT NULL DEFAULT '[]'::jsonb,
      first_discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await query('CREATE INDEX IF NOT EXISTS discovered_apis_source_idx ON discovered_apis (source_id)')
  // Source-derived draft, kept apart from the official `spec` column (approved 2026-11-17, dev DB).
  await query('ALTER TABLE discovered_apis ADD COLUMN IF NOT EXISTS generated_spec JSONB')
  // Scheduled sync + breaking-change review (approved 2026-11-17, dev DB; production via approved migration).
  await query(`
    ALTER TABLE catalog_sources
      ADD COLUMN IF NOT EXISTS sync_interval_minutes INT DEFAULT 15,
      ADD COLUMN IF NOT EXISTS sync_history JSONB DEFAULT '[]'::jsonb
  `)
  await query('ALTER TABLE discovered_apis ADD COLUMN IF NOT EXISTS review JSONB')
  console.log('✓ Ensured discovered_apis table and catalog_sources discovery columns')
}

function newJob(sourceId, force, trigger) {
  return {
    sourceId,
    status: 'running',
    force,
    trigger,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    commit: null,
    unchanged: false,
    stages: STAGES.map(([key, label]) => ({ key, label, status: 'pending', detail: '' })),
    counts: { files: 0, projects: 0, apiProjects: 0, endpoints: 0, specFiles: 0, validSpecs: 0, discovered: 0, imported: 0, drafts: 0, updated: 0, unchanged: 0, skipped: 0, missing: 0 },
    apis: [],
    warnings: [],
    error: null,
  }
}

export function createDiscovery(query, { onCompleted = null } = {}) {
  const jobs = new Map()
  setDiscoveredLoader(async () => (await query(
    `SELECT d.*, s.name AS source_name, s.sync_mode, s.sync_interval_minutes, s.sync_history, s.last_discovery_at,
       s.last_discovery->>'status' AS sync_status, s.last_discovery->>'finishedAt' AS sync_finished_at
     FROM discovered_apis d JOIN catalog_sources s ON s.id = d.source_id
     WHERE d.status = 'active' ORDER BY d.name`,
  )).rows)

  const persist = (job) => query(
    'UPDATE catalog_sources SET last_discovery = $2::jsonb, last_discovery_at = NOW() WHERE id = $1',
    [job.sourceId, JSON.stringify(job)],
  ).catch((error) => console.error('[discovery] could not save progress:', error.message))

  // Newest first, capped at 20 runs.
  const recordRun = (sourceId, entry) => query(
    `UPDATE catalog_sources SET sync_history = (
       SELECT COALESCE(jsonb_agg(e ORDER BY i), '[]'::jsonb) FROM (
         SELECT e, i FROM jsonb_array_elements(jsonb_build_array($2::jsonb) || COALESCE(sync_history, '[]'::jsonb)) WITH ORDINALITY AS t(e, i) ORDER BY i LIMIT 20
       ) s)
     WHERE id = $1`,
    [sourceId, JSON.stringify(entry)],
  ).catch((error) => console.error('[discovery] could not save sync history:', error.message))

  async function upsert(job, source, ctx, records) {
    const existing = (await query(
      'SELECT id, source_key, source_id, kind, status, content_hash, history, generated_spec IS NOT NULL AS has_generated FROM discovered_apis WHERE source_key = ANY($1::text[]) OR source_id = $2',
      [records.map((record) => record.key), source.id],
    )).rows
    const byKey = new Map(existing.map((row) => [row.source_key, row]))
    const taken = new Set([...fileCatalogIds(), ...(await query('SELECT id FROM discovered_apis')).rows.map((row) => row.id)])
    const now = new Date().toISOString()
    const at = `${source.repository}/${ctx.branch} @ ${ctx.headCommit.slice(0, 7)}`
    for (const record of records) {
      const hash = contentHash(record)
      const where = record.specPath || record.projectPath
      const spec = record.spec ? JSON.stringify(record.spec) : null
      let generatedSpec = record.generatedSpec ? JSON.stringify(record.generatedSpec) : null
      const prev = byKey.get(record.key)
      if (prev && prev.content_hash === hash && prev.status === 'active') {
        await query('UPDATE discovered_apis SET source_id = $2, last_seen_commit = $3 WHERE id = $1', [prev.id, source.id, ctx.headCommit])
        job.counts.unchanged += 1
        job.apis.push({ id: prev.id, name: record.name, kind: record.kind, action: 'unchanged', environments: record.evidence.environments })
        continue
      }
      if (prev) {
        const old = (await query(`SELECT spec, generated_spec, review, evidence->'generated' AS generated FROM discovered_apis WHERE id = $1`, [prev.id])).rows[0]
        const kept = resolveGeneratedSpec(record, old, { at: now, commit: ctx.headCommit })
        if (kept.preserved) {
          generatedSpec = kept.json
          record.evidence.generated = kept.evidence
          job.counts.preserved = (job.counts.preserved || 0) + 1
          job.warnings.push({ subject: record.name, message: 'Regenerated OpenAPI draft failed validation; the last valid version is kept.' })
        }
        const oldContract = prev.kind === 'spec' ? old.spec : old.generated?.valid ? old.generated_spec : null
        const newContract = record.kind === 'spec' ? record.spec : record.evidence.generated?.valid ? JSON.parse(generatedSpec || 'null') : null
        const diff = oldContract && newContract ? diffSpecs(oldContract, newContract) : null
        const title = prev.kind !== record.kind
          ? (record.kind === 'spec' ? 'Official specification imported' : 'Specification no longer found; source-derived draft')
          : prev.status !== 'active' ? 'Found again in repository'
            : diff?.breaking ? 'Breaking contract change detected'
              : diff?.details.length ? 'Contract updated'
                : record.kind === 'spec' ? 'Specification updated' : record.generatedSpec && !prev.has_generated ? 'Source-derived OpenAPI draft generated' : 'Documentation and source evidence updated'
        const changeType = prev.kind !== record.kind ? 'specification-origin' : diff?.changeType || 'documentation'
        const history = [{ date: now, commit: ctx.headCommit, title, description: `${at} · ${where}`, changeType, details: diff?.details || [] }, ...(prev.history || [])].slice(0, 20)
        let review = old.review
        if (diff?.breaking) {
          const pending = old.review?.status === 'pending'
          // External clients keep the last approved official contract until an admin approves.
          review = { status: 'pending', detectedAt: pending ? old.review.detectedAt : now, commit: ctx.headCommit, changes: diff.details.filter((line) => line.startsWith('Breaking')), approvedSpec: pending ? old.review.approvedSpec || null : prev.kind === 'spec' ? old.spec : null }
          job.counts.breaking = (job.counts.breaking || 0) + 1
          job.warnings.push({ subject: record.name, message: `Breaking contract change detected (${review.changes.length}). Review required before external clients see it.` })
        }
        await query(
          `UPDATE discovered_apis SET source_id=$2, kind=$3, name=$4, project_path=$5, spec_path=$6, spec=$7::jsonb, evidence=$8::jsonb,
             content_hash=$9, repository=$10, branch=$11, commit_id=$12, last_seen_commit=$12, status='active', history=$13::jsonb, discovered_at=NOW(),
             generated_spec=$14::jsonb, review=$15::jsonb
           WHERE id=$1`,
          [prev.id, source.id, record.kind, record.name, record.projectPath, record.specPath, spec, JSON.stringify(record.evidence), hash, source.repository, ctx.branch, ctx.headCommit, JSON.stringify(history), generatedSpec, review ? JSON.stringify(review) : null],
        )
        job.counts.updated += 1
        job.apis.push({ id: prev.id, name: record.name, kind: record.kind, action: 'updated', changeType, environments: record.evidence.environments })
        continue
      }
      const id = uniqueId(record.name, source.repository, taken)
      taken.add(id)
      const history = [{ date: now, commit: ctx.headCommit, title: record.kind === 'spec' ? 'Imported official specification' : 'Draft created from source code', description: `${at} · ${where}` }]
      await query(
        `INSERT INTO discovered_apis (id, source_key, source_id, kind, name, project_path, spec_path, spec, evidence, content_hash, repository, branch, commit_id, last_seen_commit, history, generated_spec)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$13,$14::jsonb,$15::jsonb)`,
        [id, record.key, source.id, record.kind, record.name, record.projectPath, record.specPath, spec, JSON.stringify(record.evidence), hash, source.repository, ctx.branch, ctx.headCommit, JSON.stringify(history), generatedSpec],
      )
      job.counts[record.kind === 'spec' ? 'imported' : 'drafts'] += 1
      job.apis.push({ id, name: record.name, kind: record.kind, action: 'created', environments: record.evidence.environments })
    }
    // Rows are never deleted, so documents, grants and curated metadata stay attached if the API returns.
    const seen = new Set(records.map((record) => record.key))
    for (const row of existing) {
      if (seen.has(row.source_key) || row.source_id !== source.id || row.status !== 'active') continue
      const history = [{ date: now, commit: ctx.headCommit, title: 'No longer found in repository', description: at }, ...(row.history || [])].slice(0, 20)
      await query(`UPDATE discovered_apis SET status = 'missing', history = $2::jsonb WHERE id = $1`, [row.id, JSON.stringify(history)])
      job.counts.missing += 1
      job.warnings.push({ subject: row.id, message: 'Previously discovered API no longer found; hidden from the Library. Its documents and grants are kept.' })
    }
    // Same API name discovered from another connected source is reported, never merged automatically.
    const duplicates = (await query(
      `SELECT d.id, d.name, s.name AS source_name FROM discovered_apis d JOIN catalog_sources s ON s.id = d.source_id
       WHERE d.status = 'active' AND d.source_id <> $1 AND lower(d.name) = ANY($2::text[])`,
      [source.id, records.map((record) => record.name.toLowerCase())],
    )).rows
    for (const dup of duplicates) job.warnings.push({ subject: dup.name, message: `Possible duplicate API identity: also discovered as "${dup.id}" from source "${dup.source_name}". Review before granting access.` })
  }

  async function run(job) {
    let current = null
    const begin = async (key) => {
      current = job.stages.find((stage) => stage.key === key)
      current.status = 'running'
      await persist(job)
    }
    const done = (detail) => {
      current.status = 'done'
      current.detail = detail
    }
    const finish = async (status) => {
      job.status = status
      job.finishedAt = new Date().toISOString()
      if (status === 'completed' && !job.unchanged) job.analyzedAt = job.finishedAt
      delete job.prior
      await persist(job)
      await recordRun(job.sourceId, {
        at: job.finishedAt,
        trigger: job.trigger || 'manual',
        status,
        unchanged: job.unchanged,
        skipReason: job.skipReason || null,
        commit: job.commit,
        apis: job.apis.length,
        updated: job.counts.updated + job.counts.imported + job.counts.drafts,
        breaking: job.counts.breaking || 0,
        warnings: job.warnings.length,
        error: job.error,
        durationMs: Date.now() - new Date(job.startedAt).getTime(),
      })
    }
    const retry = async (fn) => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await fn()
        } catch (error) {
          if (error.status !== 502 || attempt >= 2) throw error
          await new Promise((resolve) => setTimeout(resolve, 2000 * 3 ** attempt))
        }
      }
    }
    try {
      const { rows } = await query('SELECT * FROM catalog_sources WHERE id = $1', [job.sourceId])
      if (!rows[0]) throw Object.assign(new Error('Catalog source not found.'), { expose: true })
      const source = toSource(rows[0])

      await begin('connect')
      const ctx = await retry(() => openRepository(source))
      job.commit = ctx.headCommit
      done(`${source.repository} · ${ctx.branch} @ ${ctx.headCommit.slice(0, 7)}`)
      const lastCommit = rows[0].last_commit
      let skipReason = !job.force && lastCommit && lastCommit === ctx.headCommit ? 'No new commits since the last analysis.' : ''
      if (!skipReason && !job.force && lastCommit) {
        // Only scan when a changed file can affect API projects, specs, docs or samples.
        const paths = await retry(() => changedPaths(ctx, lastCommit)).catch(() => null)
        const relevant = (path) => isUnder(path, ctx.scopePath) || /^\/docs\//i.test(path) || SAMPLE_PATH.test(path) || (dirOf(path) === '/' && DOC_FILE.test(path)) || /(pipeline|deploy|release|ingress|k8s|kubernetes|helm|manifest|chart)[^/]*\.ya?ml$|launchsettings\.json$|appsettings[^/]*\.json$/i.test(path)
        if (paths && paths.length && !paths.some(relevant)) skipReason = `${plural(paths.length, 'changed file')} since the last analysis; none affect APIs, specs, docs or samples.`
      }
      if (skipReason) {
        job.unchanged = true
        job.skipReason = skipReason
        for (const stage of job.stages) if (stage.status === 'pending') Object.assign(stage, { status: 'skipped', detail: skipReason })
        const known = (await query(`SELECT id, name, kind FROM discovered_apis WHERE source_id = $1 AND status = 'active' ORDER BY name`, [job.sourceId])).rows
        job.apis = known.map((row) => ({ id: row.id, name: row.name, kind: row.kind, action: 'unchanged' }))
        if (job.prior) {
          Object.assign(job.counts, job.prior.counts)
          job.warnings = job.prior.warnings
          job.analyzedAt = job.prior.analyzedAt
        } else {
          Object.assign(job.counts, { discovered: known.length, unchanged: known.length })
        }
        await query(`UPDATE catalog_sources SET status = 'Connected', last_sync = NOW(), last_error = NULL, last_commit = $2, updated_at = NOW() WHERE id = $1`, [job.sourceId, ctx.headCommit])
        return await finish('completed')
      }

      await begin('scan')
      const items = await retry(() => listRepositoryItems(ctx))
      const blobs = items.filter((item) => !item.isFolder && item.gitObjectType === 'blob' && !IGNORED_PATH.test(item.path))
      const csprojs = blobs.filter((item) => /\.csproj$/i.test(item.path))
      const specCandidates = blobs.filter((item) => /\.(json|ya?ml)$/i.test(item.path) && !NON_SPEC_FILE.test(item.path))
      Object.assign(job.counts, { files: blobs.length, projects: csprojs.length, specFiles: specCandidates.length })
      done(`${plural(blobs.length, 'file')} · ${plural(csprojs.length, 'project')} · ${plural(specCandidates.length, 'JSON/YAML candidate')}`)

      let reads = 0
      let truncated = false
      const read = async (filePath, maxBytes) => {
        if (reads >= MAX_READS) { truncated = true; return '' }
        reads += 1
        return retry(() => readRepositoryFile(ctx, filePath, maxBytes))
      }

      await begin('analyze')
      const projects = []
      for (const item of csprojs) projects.push(analyzeProjectFile(item.path, await read(item.path, MAX_SOURCE_BYTES)))
      const apiProjects = projects.filter((project) => project.api)
      const readmes = blobs.filter((item) => /(^|\/)readme(\.md)?$/i.test(item.path))
      const readmeCache = new Map()
      const nearestReadme = async (dir) => {
        for (let folder = dir; ; folder = dirOf(folder)) {
          const file = readmes.find((item) => dirOf(item.path).toLowerCase() === folder.toLowerCase())
          if (file) {
            if (!readmeCache.has(file.path)) readmeCache.set(file.path, { path: file.path, excerpt: readmeExcerpt(await read(file.path, MAX_SOURCE_BYTES)) })
            return readmeCache.get(file.path).excerpt ? readmeCache.get(file.path) : null
          }
          if (folder === '/' || folder.toLowerCase() === ctx.scopePath.toLowerCase()) return null
        }
      }
      for (const project of apiProjects) {
        const nested = projects.filter((other) => other !== project && other.dir !== project.dir && isUnder(other.dir, project.dir))
        // All C# files: controllers first so the cap never drops them; models and config come from the rest.
        const files = blobs
          .filter((item) => isUnder(item.path, project.dir) && !nested.some((other) => isUnder(item.path, other.dir)) && /\.cs$/i.test(item.path))
          .sort((a, b) => Number(!SOURCE_FILE.test(a.path)) - Number(!SOURCE_FILE.test(b.path)))
          .slice(0, MAX_FILES_PER_PROJECT)
        project.endpoints = []
        project.swagger = null
        project.models = []
        project.enums = []
        project.analyzedFiles = files.length
        const sources = []
        for (const file of files) {
          const content = await read(file.path, MAX_SOURCE_BYTES)
          if (!content) continue
          project.endpoints.push(...parseControllers(file.path, content), ...parseMinimalApis(file.path, content))
          project.swagger ||= parseSwaggerConfig(file.path, content)
          const parsed = parseModels(file.path, content)
          project.models.push(...parsed.models)
          project.enums.push(...parsed.enums)
          sources.push({ path: file.path, raw: content })
        }
        project.config = parseProjectConfig(sources)
        project.endpoints = dedupe(project.endpoints).slice(0, MAX_ENDPOINTS)
        project.readme = await nearestReadme(project.dir)
      }
      // Repository documentation and documented samples, also outside the source path (same repository, read-only).
      const repoItems = ctx.scopePath === '/' ? items : await listRepositoryItems({ ...ctx, scopePath: '/' }).catch(() => items)
      const repoBlobs = repoItems.filter((item) => !item.isFolder && item.gitObjectType === 'blob' && !IGNORED_PATH.test(item.path) && !SENSITIVE_NAME.test(baseName(item.path)))
      const docFiles = repoBlobs
        .filter((item) => DOC_FILE.test(item.path) && !NON_API_DOC.test(baseName(item.path)) && !ARCHIVE_PATH.test(item.path) && (dirOf(item.path) === '/' || /^\/docs\//i.test(item.path) || isUnder(item.path, ctx.scopePath)))
        .sort((a, b) => Number(!/readme/i.test(baseName(a.path))) - Number(!/readme/i.test(baseName(b.path))) || a.path.localeCompare(b.path))
        .slice(0, MAX_DOCS)
      const documents = []
      for (const [index, item] of docFiles.entries()) {
        const entry = { path: item.path, commit: ctx.headCommit, title: baseName(item.path) }
        if (index < 6) {
          const text = await read(item.path, MAX_SOURCE_BYTES)
          entry.title = clean(text.match(/^#\s+(.+)$/m)?.[1] || entry.title, 200)
          entry.excerpt = readmeExcerpt(text)
        }
        documents.push(entry)
      }
      const samples = []
      const sampleFiles = repoBlobs.filter((entry) => SAMPLE_PATH.test(entry.path))
      const sampleScan = { candidates: sampleFiles.length, skipped: sampleFiles.slice(MAX_SAMPLES).map((entry) => ({ path: entry.path, reason: `Not read: only the first ${MAX_SAMPLES} sample files are linked.` })) }
      for (const item of sampleFiles.slice(0, MAX_SAMPLES)) {
        const text = (await read(item.path, MAX_SAMPLE_BYTES)).replace(/^\uFEFF/, '')
        let value
        try {
          value = JSON.parse(text)
        } catch {
          const reason = text.length >= MAX_SAMPLE_BYTES ? 'Larger than 256 KB.' : 'Not valid JSON.'
          sampleScan.skipped.push({ path: item.path, reason })
          job.warnings.push({ subject: item.path, message: `Sample not linked: ${reason}` })
          continue
        }
        const reason = sensitiveReason(value)
        if (reason) {
          sampleScan.skipped.push({ path: item.path, reason: `Possible sensitive data (${reason}).` })
          job.warnings.push({ subject: item.path, message: `Sample not linked: possible sensitive data (${reason}).` })
          continue
        }
        const name = baseName(item.path)
        samples.push({ path: item.path, commit: ctx.headCommit, title: name, bytes: text.length, role: /response/i.test(name) ? 'response' : /request/i.test(name) ? 'request' : 'sample', states: [...sampleStates(value)].sort(), keys: value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value).slice(0, 20).map((key) => clean(key, 80)) : [] })
      }
      const requests = []
      const requestFiles = repoBlobs.filter((entry) => REQUEST_FILE.test(entry.path) && !ARCHIVE_PATH.test(entry.path)).slice(0, MAX_REQUEST_FILES)
      for (const item of requestFiles) {
        const parsed = parseHttpFile(item.path, await read(item.path, MAX_SOURCE_BYTES))
        requests.push(...parsed.scenarios.map((scenario) => ({ ...scenario, baseUrl: parsed.baseUrl, commit: ctx.headCommit })))
      }
      sampleScan.requestFiles = requestFiles.map((entry) => entry.path)
      // Candidate base URLs stated in the repository (launch/app settings, pipelines, ingress, docs); unverified until validated.
      const envCandidates = await extractEnvironmentCandidates({
        paths: repoItems.filter((item) => !item.isFolder && item.gitObjectType === 'blob' && !/(^|\/)(bin|obj|node_modules|\.git)\//i.test(item.path)).map((item) => item.path),
        read,
        apiProjects,
      })
      Object.assign(job.counts, { documents: documents.length, samples: samples.length })
      job.counts.apiProjects = apiProjects.length
      job.counts.endpoints = apiProjects.reduce((sum, project) => sum + project.endpoints.length, 0)
      done(`${plural(apiProjects.length, 'API project')} · ${plural(job.counts.endpoints, 'endpoint')} · ${plural(documents.length, 'document')} · ${plural(samples.length, 'sample')} · ${projects.length - apiProjects.length} non-API projects skipped`)

      await begin('specs')
      const specs = []
      for (const item of specCandidates.slice(0, MAX_SPEC_FILES)) {
        const content = await read(item.path, MAX_SPEC_BYTES)
        const spec = content ? evaluateSpecFile(item.path, content) : null
        if (spec) specs.push({ ...spec, commitId: item.commitId })
      }
      if (specCandidates.length > MAX_SPEC_FILES) truncated = true
      job.counts.validSpecs = specs.filter((spec) => spec.valid).length
      await query(
        `UPDATE catalog_sources SET status = 'Connected', last_sync = NOW(), last_error = NULL, spec_count = $2, discovered_files = $3::jsonb, updated_at = NOW() WHERE id = $1`,
        [job.sourceId, specs.length, JSON.stringify(specs.map(({ doc, ...meta }) => meta))],
      )
      done(`${plural(specs.length, 'specification')} found · ${job.counts.validSpecs} importable`)

      await begin('generate')
      const prefix = `${ctx.org}|${source.project}|${source.repository}|`.toLowerCase()
      const { records, warnings, skipped } = buildRecords({ projects: apiProjects, specs })
      for (const record of records) record.key = prefix + record.key.toLowerCase()
      const projectDirs = apiProjects.map((project) => project.dir)
      let generatedCount = 0
      for (const record of records) {
        const project = apiProjects.find((entry) => entry.path === record.projectPath)
        // Docs inside an API project belong to that project; repository-level docs and samples apply to every API.
        record.evidence.documents = documents.filter((doc) => (project && isUnder(doc.path, project.dir)) || !projectDirs.some((dir) => dir !== '/' && isUnder(doc.path, dir)))
        record.evidence.samples = samples
        record.evidence.sampleScan = sampleScan
        record.evidence.requests = requests
        record.evidence.environments = [...(project ? envCandidates.byProject.get(project.dir) || [] : []), ...envCandidates.shared, ...specServerCandidates(record.spec, record.specPath)]
          .filter((entry, index, all) => all.findIndex((other) => other.url.toLowerCase() === entry.url.toLowerCase()) === index)
        if (record.kind !== 'draft' || !project) continue
        const built = buildDraftSpec({
          title: record.name,
          endpoints: project.endpoints,
          modelList: project.models,
          enumList: project.enums,
          config: project.config,
          swagger: project.swagger,
          readme: project.readme?.excerpt || record.evidence.documents.find((doc) => doc.excerpt)?.excerpt || '',
          provenance: { repository: source.repository, branch: ctx.branch, commit: ctx.headCommit, project: project.path },
        })
        record.generatedSpec = built.spec
        record.generationFailed = !built.validation.valid
        record.evidence.generated = { ...built.validation, ...built.stats, generatedAt: new Date().toISOString(), commit: ctx.headCommit, auth: project.config.jwt ? 'jwt-bearer' : null }
        if (built.validation.valid) generatedCount += 1
        else job.warnings.push({ subject: record.name, message: `Source-derived OpenAPI draft failed validation: ${built.validation.errors.slice(0, 3).join('; ')}` })
        if (built.stats.unresolved.length) job.warnings.push({ subject: record.name, message: `Types not found in repository source (left unresolved in the draft): ${built.stats.unresolved.slice(0, 8).join(', ')}` })
      }
      job.warnings.push(...warnings)
      if (truncated) job.warnings.push({ subject: source.repository, message: `Read limit reached (${MAX_READS} files / ${MAX_SPEC_FILES} spec candidates). Narrow the API catalog path to analyze the rest.` })
      job.counts.skipped = skipped
      job.counts.discovered = records.length
      const drafts = records.filter((record) => record.kind === 'draft').length
      done(`${plural(records.length, 'API')} · ${records.length - drafts} with official specifications · ${plural(drafts, 'draft')} · ${generatedCount} source-derived OpenAPI ${generatedCount === 1 ? 'draft' : 'drafts'}`)

      await begin('library')
      await upsert(job, source, ctx, records)
      const touched = []
      for (const entry of job.apis) {
        if (entry.environments) touched.push(...await syncDiscoveredEnvironments(query, entry.id, entry.environments, { commit: ctx.headCommit }))
        delete entry.environments
      }
      job.counts.environments = (await query('SELECT COUNT(*)::int AS n FROM api_environments WHERE spec_id = ANY($1::text[])', [job.apis.map((entry) => entry.id)])).rows[0].n
      await validateTouched(query, touched)
      await query('UPDATE catalog_sources SET last_commit = $2 WHERE id = $1', [job.sourceId, ctx.headCommit])
      invalidateDiscovered()
      done(`${job.counts.imported + job.counts.drafts} new · ${job.counts.updated} updated · ${job.counts.unchanged} unchanged`)
      // Integration workflows are re-evaluated in the background; a failure there never fails the sync.
      if (onCompleted) Promise.resolve().then(() => onCompleted({ sourceId: job.sourceId, specIds: job.apis.map((entry) => entry.id).filter(Boolean) })).catch(() => {})
      return await finish('completed')
    } catch (error) {
      const message = error.expose ? error.message : 'Discovery failed unexpectedly.'
      if (!error.expose) console.error('[discovery] failed:', error)
      if (current) Object.assign(current, { status: 'failed', detail: message })
      job.error = message
      const connection = !current || current.key === 'connect' || current.key === 'scan'
      await query(
        `UPDATE catalog_sources SET status = CASE WHEN $3 THEN 'Error' ELSE status END, last_error = $2, updated_at = NOW() WHERE id = $1`,
        [job.sourceId, message, connection],
      ).catch(() => {})
      return finish('failed')
    }
  }

  async function start(sourceId, { force = false, trigger = 'manual' } = {}) {
    const running = jobs.get(sourceId)
    if (running?.status === 'running') return running
    const job = newJob(sourceId, force, trigger)
    // An unchanged-commit skip reuses the last successful analysis (counts, unresolved warnings) for display.
    const prior = (await query('SELECT last_discovery FROM catalog_sources WHERE id = $1', [sourceId])).rows[0]?.last_discovery
    if (prior?.status === 'completed' && (prior.analyzedAt || !prior.unchanged)) {
      job.prior = { counts: prior.counts, warnings: prior.warnings || [], analyzedAt: prior.analyzedAt || prior.finishedAt }
    }
    jobs.set(sourceId, job)
    await persist(job)
    run(job).catch((error) => console.error('[discovery] unexpected:', error))
    return job
  }

  async function status(sourceId) {
    const live = jobs.get(sourceId)
    if (live) return live
    const { rows } = await query('SELECT last_discovery FROM catalog_sources WHERE id = $1', [sourceId])
    const saved = rows[0]?.last_discovery || null
    if (saved?.status === 'running') return { ...saved, status: 'failed', error: 'Discovery was interrupted because the server restarted. Retry to run it again.' }
    return saved
  }

  // Runs due sources (sync mode other than Manual) with bounded concurrency; one job per source at a time.
  async function tick(concurrency) {
    try {
      const { rows } = await query(`SELECT id, sync_mode, sync_interval_minutes, sync_history, last_discovery_at FROM catalog_sources WHERE sync_mode <> 'Manual'`)
      let slots = concurrency - [...jobs.values()].filter((job) => job.status === 'running').length
      const now = Date.now()
      const due = rows.filter((row) => jobs.get(row.id)?.status !== 'running' && nextRunAt(row).getTime() <= now).sort((a, b) => nextRunAt(a) - nextRunAt(b))
      for (const row of due) {
        if (slots <= 0) break
        slots -= 1
        await start(row.id, { force: false, trigger: 'schedule' })
      }
      return due.length
    } catch (error) {
      console.error('[discovery] scheduler tick failed:', error.message)
      return 0
    }
  }

  // Runs left "running" by a previous process are closed as failed so the schedule (with backoff) resumes.
  async function recover() {
    const { rows } = await query(`SELECT id, last_discovery FROM catalog_sources WHERE last_discovery->>'status' = 'running'`)
    for (const row of rows) {
      if (jobs.get(row.id)?.status === 'running') continue
      const job = { ...row.last_discovery, status: 'failed', error: 'Interrupted by a server restart.', finishedAt: new Date().toISOString() }
      await persist(job)
      await recordRun(row.id, { at: job.finishedAt, trigger: job.trigger || 'unknown', status: 'failed', commit: job.commit || null, apis: 0, updated: 0, breaking: 0, warnings: 0, error: job.error })
    }
  }

  let timer = null
  function startScheduler({ tickMs = Number(process.env.DISCOVERY_TICK_MS) || 60000, concurrency = Number(process.env.DISCOVERY_CONCURRENCY) || 2 } = {}) {
    if (timer || process.env.DISCOVERY_SCHEDULER === 'off') return
    recover().catch((error) => console.error('[discovery] recovery failed:', error.message)).finally(() => {
      tick(concurrency)
      timer = setInterval(() => tick(concurrency), tickMs)
      timer.unref?.()
      console.log(`✓ Discovery scheduler running (tick ${Math.round(tickMs / 1000)}s, concurrency ${concurrency})`)
    })
  }

  return {
    start,
    status,
    tick,
    startScheduler,
    removed: (sourceId) => {
      jobs.delete(sourceId)
      invalidateDiscovered()
    },
  }
}

const MAX_SERVED_FILE_BYTES = 512 * 1024
const CONTEXT_TTL_MS = 10 * 60 * 1000

// Reads a file recorded as discovery evidence, always at its recorded (last synced) commit. Internal callers only.
export function createEvidenceReader(query) {
  const contexts = new Map()
  const notFound = (message = 'Not found.') => Object.assign(new Error(message), { status: 404, expose: true })
  async function loadRow(specId) {
    const { rows } = await query(
      `SELECT d.id, d.kind, d.evidence, d.generated_spec, d.source_id FROM discovered_apis d JOIN catalog_sources s ON s.id = d.source_id
       WHERE d.id = $1 AND d.status = 'active'`,
      [String(specId)],
    )
    if (!rows[0]) throw notFound('API not found.')
    return rows[0]
  }
  async function readFile(row, path) {
    const entry = [...(row.evidence?.documents || []), ...(row.evidence?.samples || [])].find((item) => item.path === path)
    if (!entry) throw notFound('This file is not part of the discovered documentation.')
    const { rows } = await query('SELECT * FROM catalog_sources WHERE id = $1', [row.source_id])
    let cached = contexts.get(row.source_id)
    if (!cached || Date.now() - cached.at > CONTEXT_TTL_MS) {
      cached = { at: Date.now(), ctx: await openRepository(toSource(rows[0])) }
      contexts.set(row.source_id, cached)
    }
    const atCommit = { ...cached.ctx, version: `versionDescriptor.version=${encodeURIComponent(entry.commit)}&versionDescriptor.versionType=commit` }
    return { path, commit: entry.commit, content: await readRepositoryFile(atCommit, path, MAX_SERVED_FILE_BYTES) }
  }
  return { loadRow, readFile, notFound }
}

// Internal-only (see authz POLICY). Only paths recorded as evidence can be read, always at the recorded commit.
export function registerDiscoveredContentRoutes(app, { query, evidence = createEvidenceReader(query) }) {
  const { loadRow, notFound } = evidence

  app.get('/api/catalog/:specId/openapi-draft', async (req, res, next) => {
    try {
      const row = await loadRow(req.params.specId)
      if (row.kind !== 'draft' || !row.generated_spec || !row.evidence?.generated?.valid) throw notFound('No valid source-derived OpenAPI draft is available for this API.')
      res.setHeader('X-Source-Derived', 'true')
      res.setHeader('Cache-Control', 'no-store')
      res.json(withoutReadmeTemplate(row.generated_spec))
    } catch (error) {
      next(error)
    }
  })

  // Admin approval of a breaking change; external clients then receive the current contract.
  app.post('/api/catalog/:specId/review/approve', async (req, res, next) => {
    try {
      const row = await loadRow(req.params.specId)
      const { rows } = await query('SELECT review FROM discovered_apis WHERE id = $1', [row.id])
      if (rows[0]?.review?.status !== 'pending') throw Object.assign(new Error('No change is waiting for review.'), { status: 409, expose: true })
      const review = { status: 'approved', commit: rows[0].review.commit, changes: rows[0].review.changes, detectedAt: rows[0].review.detectedAt, approvedBy: req.principal?.email || null, approvedAt: new Date().toISOString() }
      await query('UPDATE discovered_apis SET review = $2::jsonb WHERE id = $1', [row.id, JSON.stringify(review)])
      await recordAudit(query, { actor: req.principal?.email, action: 'API_CHANGE_APPROVED', targetType: 'api', targetId: row.id, details: { commit: review.commit, changes: review.changes.length } })
      invalidateDiscovered()
      res.json({ review })
    } catch (error) {
      next(error)
    }
  })

  // Pins the current valid generated spec as the only version external clients may see; source changes need re-approval.
  app.post('/api/catalog/:specId/external-approval', async (req, res, next) => {
    try {
      const row = await loadRow(req.params.specId)
      if (row.kind !== 'draft') throw Object.assign(new Error('Only APIs generated from source need approval for external use.'), { status: 400, expose: true })
      if (!row.generated_spec || !row.evidence?.generated?.valid) throw Object.assign(new Error('No valid generated OpenAPI is available to approve.'), { status: 409, expose: true })
      const approval = {
        spec: row.generated_spec,
        specHash: specHash(row.generated_spec),
        commit: row.evidence.generated.commit || null,
        approvedBy: req.principal?.email || null,
        approvedAt: new Date().toISOString(),
      }
      await query(`UPDATE discovered_apis SET curated = jsonb_set(coalesce(curated, '{}'::jsonb), '{externalApproval}', $2::jsonb) WHERE id = $1`, [row.id, JSON.stringify(approval)])
      await recordAudit(query, { actor: approval.approvedBy, action: 'API_EXTERNAL_APPROVED', targetType: 'api', targetId: row.id, details: { commit: approval.commit, specHash: approval.specHash } })
      invalidateDiscovered()
      res.json({ approvedAt: approval.approvedAt, commit: approval.commit })
    } catch (error) {
      next(error)
    }
  })

  // Withdrawal is refused while any organization can still see the API, so access never silently changes.
  app.delete('/api/catalog/:specId/external-approval', async (req, res, next) => {
    try {
      const row = await loadRow(req.params.specId)
      const used = await query(
        'SELECT (SELECT COUNT(*) FROM api_access_grants WHERE spec_id = $1)::int + (SELECT COUNT(*) FROM api_discoverability WHERE spec_id = $1)::int AS n',
        [row.id],
      )
      if (used.rows[0].n > 0) throw Object.assign(new Error('Set this API to Internal only for every organization before withdrawing approval.'), { status: 409, expose: true })
      const { rowCount } = await query(`UPDATE discovered_apis SET curated = curated - 'externalApproval' WHERE id = $1 AND curated ? 'externalApproval'`, [row.id])
      if (rowCount) await recordAudit(query, { actor: req.principal?.email, action: 'API_EXTERNAL_WITHDRAWN', targetType: 'api', targetId: row.id })
      invalidateDiscovered()
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog/:specId/source-file', async (req, res, next) => {
    try {
      const row = await loadRow(req.params.specId)
      const path = String(req.query.path || '')
      const { commit, content } = await evidence.readFile(row, path)
      if (!content) throw Object.assign(new Error('File is empty or larger than 512 KB.'), { status: 413, expose: true })
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cache-Control', 'no-store')
      res.json({ path, commit, content })
    } catch (error) {
      next(error)
    }
  })
}
