// Answers catalog questions from the caller's authorized catalog and OpenAPI definitions, so every claim is traceable.
// Retrieval and intent matching are deterministic (no model needed); pass `options.generate` to hand the same
// grounded context to a model later without changing callers. Nothing here calls the APIs it describes.

const STOPWORDS = new Set([
  'a', 'about', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'call', 'called', 'can', 'do',
  'does', 'for', 'from', 'get', 'give', 'has', 'have', 'how', 'i', 'in', 'into', 'is', 'it', 'its',
  'me', 'my', 'need', 'of', 'on', 'or', 'our', 'please', 'show', 'tell', 'that', 'the', 'their',
  'there', 'these', 'this', 'those', 'to', 'use', 'used', 'want', 'was', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
])

// Words that say what is being asked rather than which API; kept out of API matching so they can't pull focus.
const INTENT_WORDS = new Set([
  'api', 'apis', 'endpoint', 'endpoints', 'operation', 'operations', 'route', 'routes', 'path', 'paths', 'method', 'methods',
  'field', 'fields', 'required', 'mandatory', 'request', 'requests', 'response', 'responses', 'status', 'code', 'codes',
  'return', 'returns', 'error', 'errors', 'environment', 'environments', 'available', 'configured', 'documented',
  'document', 'documentation', 'body', 'payload', 'parameter', 'parameters', 'param', 'params', 'input', 'inputs',
  'output', 'value', 'values', 'many', 'list', 'category', 'categories', 'domain', 'domains', 'belong', 'belongs',
  'swagger', 'spec', 'specification', 'openapi', 'example', 'sample', 'curl', 'try', 'work', 'works', 'needs',
  'catalog', 'specific', 'supported', 'supports', 'accept', 'accepts', 'send',
])

const MAX_QUESTION = 500
const COMPLEX_QUESTION = /\b(how (do|can|should|would|to)\b|integrat\w*|compare|comparison|differences?|differ|versus|vs|best (way|practice)\w*|recommend\w*|should (i|we)|why|troubleshoot\w*|design|architect\w*|migrat\w*|combine|orchestrat\w*|workflow|end to end|strategy)\b/
const FACTUAL_WORDS = /\b(environments?|envs?|dev|qa|uat|prod|production|status codes?|responses?|returns?|errors?|required|fields?|parameters?|params?|body|payload|endpoints?|operations?|routes?|sample|example|curl|call|invoke|how many|belong|category|domain)\b/
const MAX_LIST = 12
const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace']
const TIER_WORDS = { development: /\b(dev|development)\b/, qa: /\b(qa|test|testing)\b/, uat: /\b(uat|staging)\b/, production: /\b(prod|production|live)\b/ }

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word))
}

function singular(word) {
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2)
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1)
  return word
}

// Mirrors src/lib/apiName.js (deployment bundles ship backend/ without src/lib).
export function displayApiName(name) {
  const raw = String(name || '').trim()
  if (!raw.includes('.')) return raw
  const parts = raw.split('.').filter(Boolean)
  const core = parts.some((part) => /^coreapi$/i.test(part))
  const words = parts.filter((part) => !/^(coaction|prosight)$/i.test(part) && !/^coreapi$/i.test(part)).map((part) => part.replace(/Api$/, 'API'))
  if (!words.length) return raw
  const label = words.join(' ')
  return core && !/API$/.test(label) ? `${label} API` : label
}

function fieldNames(spec) {
  const schema = spec.schema || {}
  return [...(schema.pathParameters || []), ...(schema.request || []), ...(schema.response || [])]
    .map((field) => field.name)
}

// Weighted so a name or domain hit outranks an incidental word in a description.
function scoreSpec(spec, tokens) {
  if (!tokens.length) return 0
  const zones = [
    { weight: 12, text: `${spec.name} ${displayApiName(spec.name)}` },
    { weight: 8, text: spec.domain },
    { weight: 6, text: (spec.tags || []).join(' ') },
    { weight: 5, text: spec.path },
    { weight: 4, text: fieldNames(spec).join(' ') },
    { weight: 3, text: spec.desc },
    { weight: 3, text: spec.document?.whenToUse },
    { weight: 2, text: spec.document?.purpose },
    { weight: 2, text: (spec.document?.notes || []).join(' ') },
    { weight: 2, text: (spec.document?.errors || []).join(' ') },
    { weight: 2, text: summariesOf(spec) },
    { weight: 1, text: spec.owner },
  ]

  let score = 0
  for (const zone of zones) {
    const haystack = String(zone.text || '').toLowerCase()
    if (!haystack) continue
    for (const token of tokens) {
      if (haystack.includes(token) || haystack.includes(singular(token))) score += zone.weight
    }
  }
  return score
}

function summariesOf(spec) {
  return Object.values(spec.explanations || {})
    .map((entry) => [entry?.summary, ...(entry?.evaluates || []), ...(entry?.returns || [])].join(' '))
    .join(' ')
}

function rankSpecs(apis, question, limit = 3) {
  const tokens = tokenize(question).filter((word) => !INTENT_WORDS.has(word))
  return apis
    .map((spec) => ({ spec, score: scoreSpec(spec, tokens) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.spec.name.localeCompare(b.spec.name))
    .slice(0, limit)
}

const normalizeText = (text) => ` ${String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `

function nameVariants(item) {
  const shown = displayApiName(item.name)
  const variants = new Set([shown, item.name, item.id].map(normalizeText))
  const short = normalizeText(shown.replace(/\s+api$/i, ''))
  if (short.trim().length >= 4) variants.add(short)
  return [...variants].filter((variant) => variant.trim().length >= 4)
}

// The API the question names outright (longest name wins), e.g. "what does Quote API do?".
function mentionedApi(apis, question) {
  const text = normalizeText(question)
  let best = null
  for (const item of apis) {
    for (const variant of nameVariants(item)) {
      if (text.includes(variant) && (!best || variant.length > best.length)) best = { item, length: variant.length }
    }
  }
  return best?.item || null
}

const DOMAIN_FILLER = new Set(['and', 'management', 'services', 'service', 'the', 'api', 'apis'])

// Matches "Claims" to "Claims Management"; the domain with the most matched words wins.
function mentionedDomain(apis, question) {
  const lower = question.toLowerCase()
  const words = new Set(tokenize(question).flatMap((word) => [word, singular(word)]))
  const domains = [...new Set(apis.map((item) => item.domain).filter(Boolean))]
  let best = null
  for (const domain of domains) {
    if (lower.includes(domain.toLowerCase())) return domain
    const parts = domain.toLowerCase().split(/[^a-z0-9]+/).filter((part) => part.length > 2 && !DOMAIN_FILLER.has(part))
    const hits = parts.filter((part) => words.has(part) || words.has(singular(part))).length
    if (hits && (!best || hits > best.hits)) best = { domain, hits }
  }
  return best?.domain || null
}

function mentionedTag(apis, question) {
  const text = normalizeText(question)
  const tags = [...new Set(apis.flatMap((item) => item.tags || []))]
  return tags.find((tag) => tag.length > 2 && text.includes(normalizeText(tag))) || null
}

function sourceOf(spec) {
  return { id: spec.id, name: displayApiName(spec.name), endpoint: spec.endpoint, domain: spec.domain }
}

// Specs carry placeholder servers like `sandbox://spec`, so only trust real HTTP URLs.
function baseUrlOf(spec, fallback) {
  const declared = spec.servers?.[0]?.url || ''
  return /^https?:\/\//i.test(declared) ? declared : (fallback || '')
}

function curlFor(spec, baseUrl) {
  const path = String(spec.path || '').replace(/\{(\w+)\}/g, (_match, name) => `<${name}>`)
  const lines = [`curl -X ${spec.method} "${baseUrlOf(spec, baseUrl)}${path}"`, `  -H "Content-Type: application/json"`]
  if (spec.sampleRequest && spec.method !== 'GET') {
    lines.push(`  -d '${JSON.stringify(spec.sampleRequest)}'`)
  }
  return lines.join(' \\\n')
}

function requiredFieldsOf(spec) {
  const schema = spec.schema || {}
  return [
    ...(schema.pathParameters || []).map((field) => ({ ...field, required: true, in: 'path' })),
    ...(schema.request || []).filter((field) => field.required).map((field) => ({ ...field, in: 'body' })),
  ]
}

function bullet(items) {
  return items.map((line) => `• ${line}`).join('\n')
}

function plural(count, word, many = `${word}s`) {
  return `${count} ${count === 1 ? word : many}`
}

function capped(items, render, limit = MAX_LIST) {
  const lines = items.slice(0, limit).map(render)
  if (items.length > limit) lines.push(`…and ${items.length - limit} more`)
  return bullet(lines)
}

// --- OpenAPI facts -----------------------------------------------------------

// Local "#/..." references only; remote references are never fetched.
export function resolveRef(spec, node) {
  let current = node
  for (let hops = 0; current && typeof current.$ref === 'string' && hops < 10; hops += 1) {
    if (!current.$ref.startsWith('#/')) return current
    current = current.$ref.slice(2).split('/').reduce((acc, key) => acc?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], spec)
  }
  return current || null
}

export function flatten(spec, schema, depth = 0) {
  const node = resolveRef(spec, schema)
  if (!node || typeof node !== 'object' || depth > 6) return node
  if (!Array.isArray(node.allOf)) return node
  const merged = { type: 'object', properties: { ...(node.properties || {}) }, required: [...(node.required || [])] }
  for (const part of node.allOf) {
    const resolved = flatten(spec, part, depth + 1) || {}
    Object.assign(merged.properties, resolved.properties || {})
    merged.required.push(...(resolved.required || []))
  }
  return merged
}

function typeOf(spec, schema) {
  if (schema?.$ref) return schema.$ref.split('/').pop()
  const node = flatten(spec, schema) || {}
  if (node.type === 'array') return `array of ${typeOf(spec, node.items)}`
  const base = node.type || (node.enum ? 'enum' : node.properties ? 'object' : 'unspecified')
  return node.format ? `${base} (${node.format})` : base
}

// Top-level fields plus the required fields inside required objects (two levels).
function bodyFields(spec, schema, prefix = '', depth = 0) {
  let node = flatten(spec, schema)
  if (node?.type === 'array' && depth === 0) {
    prefix = `${prefix}[]`
    node = flatten(spec, node.items)
  }
  if (!node?.properties || depth > 2) return []
  const required = new Set(node.required || [])
  return Object.entries(node.properties).flatMap(([name, child]) => {
    const resolved = flatten(spec, child) || {}
    const field = { name: prefix ? `${prefix}.${name}` : name, type: typeOf(spec, child), required: required.has(name), description: resolved.description || '' }
    const nested = field.required && resolved.properties ? bodyFields(spec, child, field.name, depth + 1).filter((entry) => entry.required) : []
    return [field, ...nested]
  })
}

export function operationsOf(spec) {
  const operations = []
  for (const [path, rawItem] of Object.entries(spec?.paths || {})) {
    const pathItem = resolveRef(spec, rawItem) || {}
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method]
      if (!operation || typeof operation !== 'object') continue
      const parameters = new Map()
      let body = null
      for (const raw of [...(pathItem.parameters || []), ...(operation.parameters || [])]) {
        const param = resolveRef(spec, raw)
        if (!param?.name) continue
        // Swagger 2 request bodies are parameters with `in: body`.
        if (param.in === 'body') {
          body = { required: Boolean(param.required), contentType: 'application/json', fields: bodyFields(spec, param.schema), schemaName: param.schema?.$ref?.split('/').pop() || null }
          continue
        }
        parameters.set(`${param.in}:${param.name}`, { name: param.name, in: param.in, required: Boolean(param.required || param.in === 'path'), type: typeOf(spec, param.schema || param), description: param.description || '' })
      }
      const requestBody = resolveRef(spec, operation.requestBody)
      if (requestBody?.content) {
        const [contentType, media] = Object.entries(requestBody.content).find(([type]) => /json/i.test(type)) || Object.entries(requestBody.content)[0] || []
        body = { required: Boolean(requestBody.required), contentType: contentType || null, fields: media?.schema ? bodyFields(spec, media.schema) : [], schemaName: media?.schema?.$ref?.split('/').pop() || null }
      }
      const responses = Object.entries(operation.responses || {})
        .map(([code, raw]) => ({ code, description: resolveRef(spec, raw)?.description || '' }))
        .sort((a, b) => a.code.localeCompare(b.code))
      operations.push({
        method: method.toUpperCase(),
        path,
        summary: operation.summary || String(operation.description || '').split('\n')[0] || '',
        operationId: operation.operationId || '',
        deprecated: Boolean(operation.deprecated),
        parameters: [...parameters.values()],
        body,
        responses,
        security: operation.security ?? spec.security ?? null,
      })
    }
  }
  return operations
}

function securityOf(spec, operations) {
  const schemes = spec?.components?.securitySchemes || spec?.securityDefinitions || {}
  const names = new Set(operations.flatMap((op) => (op.security || []).flatMap((entry) => Object.keys(entry || {}))))
  return [...names].map((name) => {
    const scheme = resolveRef(spec, schemes[name]) || {}
    return `${name}${scheme.type ? ` (${scheme.type}${scheme.scheme ? ` ${scheme.scheme}` : ''}${scheme.in ? ` in ${scheme.in}` : ''})` : ''}`
  })
}

const normalizePath = (value) => String(value || '').toLowerCase().replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '')

// Narrows multi-operation APIs to what the question names (method, path or operation words).
function pickOperations(operations, question, target) {
  if (operations.length <= 1) return { operations, narrowed: false }
  const lower = question.toLowerCase()
  const method = lower.match(/\b(get|post|put|patch|delete)\b/)?.[1]?.toUpperCase()
  const path = lower.match(/\/[a-z0-9/{}._-]+/)?.[0]
  if (method || path) {
    const hits = operations.filter((op) => (!method || op.method === method) && (!path || normalizePath(op.path).includes(normalizePath(path))))
    if (hits.length) return { operations: hits, narrowed: true }
  }
  const nameWords = new Set(tokenize(`${target.name} ${displayApiName(target.name)} ${target.id}`))
  const words = tokenize(question).filter((word) => !INTENT_WORDS.has(word) && !nameWords.has(word))
  if (!words.length) return { operations, narrowed: false }
  const scored = operations.map((op) => {
    const hay = `${op.operationId} ${op.summary} ${op.path}`.toLowerCase()
    return { op, score: words.filter((word) => hay.includes(word) || hay.includes(singular(word))).length }
  })
  const top = Math.max(...scored.map((entry) => entry.score))
  if (!top) return { operations, narrowed: false }
  const hits = scored.filter((entry) => entry.score === top).map((entry) => entry.op)
  return hits.length < operations.length ? { operations: hits, narrowed: true } : { operations, narrowed: false }
}

// --- provenance and links ------------------------------------------------------

function provenanceOf(target, specInfo) {
  const discovery = target.discovery
  if (specInfo?.origin === 'generated') {
    const commit = String(discovery?.generated?.commit || discovery?.commit || '').slice(0, 7)
    return { tone: 'warning', label: 'Generated from source code', detail: discovery?.repository ? `${discovery.repository}${commit ? ` @ ${commit}` : ''}` : '' }
  }
  if (specInfo?.origin === 'approved') return { tone: 'success', label: 'Approved contract shared with your organization', detail: '' }
  if (specInfo?.origin === 'official') {
    const detail = discovery?.repository ? `${discovery.repository}${discovery.specPath ? ` · ${discovery.specPath}` : ''}` : 'Workbench catalog'
    return { tone: 'success', label: 'Official OpenAPI specification', detail }
  }
  if (discovery?.kind === 'draft') return { tone: 'neutral', label: 'No OpenAPI definition available', detail: 'Only what discovery found in source code is known.' }
  return { tone: 'neutral', label: 'Catalog metadata only', detail: 'The OpenAPI definition could not be loaded.' }
}

function linksFor(target, kinds, { hasSpec, level, executable = false }) {
  const base = `/api-library?api=${encodeURIComponent(target.id)}`
  const all = {
    details: { label: 'API details', to: `${base}&tab=Overview` },
    schema: { label: 'Schema', to: `${base}&tab=Schema` },
    docs: { label: 'Documentation', to: `${base}&tab=Document` },
    swagger: hasSpec ? { label: 'Swagger', to: `${base}&tryit=1` } : null,
    environments: level === 'admin' || level === 'internal' ? { label: 'API environments', to: '/settings' } : null,
    guide: { label: 'Read Integration Guide', to: `${base}&guide=read` },
    walkthrough: { label: 'Start Walkthrough', to: `${base}&guide=walkthrough` },
    tutorial: { label: 'Watch Tutorial', to: `${base}&guide=tutorial` },
    // Opens the review screen only; nothing runs until the user approves each call there.
    execute: executable ? { label: 'Start Guided Execution', to: `${base}&guide=execute` } : null,
  }
  return kinds.map((kind) => all[kind]).filter(Boolean)
}

const CONTEXT_QUESTIONS = {
  describe: (name) => `What does ${name} do?`,
  endpoints: () => 'What endpoints are available?',
  fields: () => 'What are the required request fields?',
  responses: () => 'What responses and status codes are documented?',
  environment: () => 'Is it available in a configured environment?',
  integrate: (name) => `How do I integrate ${name}?`,
}

function contextFollowUps(target, asked) {
  const name = displayApiName(target.name)
  return Object.entries(CONTEXT_QUESTIONS).filter(([intent]) => intent !== asked).map(([, make]) => make(name)).slice(0, 3)
}

// --- intent handlers ------------------------------------------------------------

function answerDescribe(target, facts) {
  const name = displayApiName(target.name)
  const lines = [`${name} — ${target.document?.purpose || target.desc || facts.spec?.info?.description || 'No description is documented for this API.'}`]
  if (target.document?.whenToUse) lines.push(`\nWhen to use: ${target.document.whenToUse}`)
  const business = target.explanations?.Business?.summary
  if (business && business !== target.desc && business !== target.document?.purpose) lines.push(`\n${business}`)
  const meta = [target.domain && `Domain: ${target.domain}`, target.owner && target.owner !== 'Unassigned' && `Owner: ${target.owner}`, target.version && `Version: ${target.version}`, target.lifecycle && `Lifecycle: ${target.lifecycle}`].filter(Boolean)
  if (meta.length) lines.push(`\n${meta.join(' · ')}`)
  if (facts.operations) {
    lines.push(`\nIt documents ${plural(facts.operations.length, 'operation')}${facts.operations.length ? `, e.g. ${facts.operations.slice(0, 3).map((op) => `${op.method} ${op.path}`).join(', ')}` : ''}.`)
    const auth = securityOf(facts.spec, facts.operations)
    lines.push(auth.length ? `Authentication: ${auth.join(', ')}.` : 'The specification does not declare authentication.')
  } else if (target.discovery?.endpoints?.length) {
    lines.push(`\nDiscovery found ${plural(target.discovery.endpoints.length, 'endpoint')} in source code, but no OpenAPI definition is available.`)
  }
  return lines.join('\n')
}

function answerEndpoints(target, facts) {
  const name = displayApiName(target.name)
  if (facts.operations) {
    if (!facts.operations.length) return `${name}'s specification does not document any endpoints.`
    return `${name} documents ${plural(facts.operations.length, 'endpoint')}:\n\n${capped(facts.operations, (op) => `${op.method} ${op.path}${op.summary ? ` — ${op.summary}` : ''}${op.deprecated ? ' (deprecated)' : ''}`)}`
  }
  const found = target.discovery?.endpoints || []
  if (found.length) return `No OpenAPI definition is available for ${name}. Discovery found ${plural(found.length, 'endpoint')} in source code (may be incomplete):\n\n${capped(found, (ep) => `${ep.method} ${ep.path}`)}`
  if (target.endpoint) return `Only the catalog entry is available for ${name}: ${target.endpoint}. Its full definition could not be loaded.`
  return `No endpoints are documented for ${name}.`
}

function describeInputs(op) {
  const lines = []
  const required = op.parameters.filter((param) => param.required)
  if (required.length) lines.push(`  Required parameters: ${required.map((param) => `${param.name} (${param.type}, ${param.in})`).join(', ')}`)
  if (op.body) {
    const requiredFields = op.body.fields.filter((field) => field.required)
    const label = `${op.body.required ? 'required' : 'optional'} ${op.body.contentType || ''} body${op.body.schemaName ? ` · ${op.body.schemaName}` : ''}`.replace(/\s+/g, ' ')
    if (requiredFields.length) lines.push(`  Required body fields (${label}): ${requiredFields.slice(0, 15).map((field) => `${field.name} (${field.type})`).join(', ')}${requiredFields.length > 15 ? `, …${requiredFields.length - 15} more` : ''}`)
    else if (op.body.fields.length) lines.push(`  Body (${label}) has ${plural(op.body.fields.length, 'field')}; none are marked required.`)
    else lines.push(`  Body (${label}): the schema lists no fields.`)
  }
  return lines
}

function answerFields(target, facts, question) {
  const name = displayApiName(target.name)
  if (!facts.operations) {
    const required = requiredFieldsOf(target)
    if (required.length) return `${name} (catalog metadata) requires:\n\n${bullet(required.map((field) => `${field.name} (${field.type}, ${field.in})${field.description ? ` — ${field.description}` : ''}`))}`
    return `No OpenAPI definition is available for ${name}, so its required request fields are unknown.`
  }
  const { operations, narrowed } = pickOperations(facts.operations, question, target)
  const withInputs = operations.filter((op) => describeInputs(op).length)
  if (!withInputs.length) {
    const label = narrowed ? operations.map((op) => `${op.method} ${op.path}`).join(', ') : name
    return `The specification declares no required parameters or request body for ${label}.`
  }
  const shown = withInputs.slice(0, 6)
  const head = narrowed ? `Required inputs for ${name}:` : `${plural(withInputs.length, 'operation')} of ${name} ${withInputs.length === 1 ? 'takes' : 'take'} inputs${withInputs.length < operations.length ? ` (the other ${operations.length - withInputs.length} take none)` : ''}:`
  const blocks = shown.map((op) => [`${op.method} ${op.path}`, ...describeInputs(op)].join('\n'))
  if (withInputs.length > shown.length) blocks.push(`…and ${withInputs.length - shown.length} more. Name an endpoint (e.g. "required fields for POST ${withInputs[shown.length].path}") or open Swagger.`)
  return `${head}\n\n${blocks.join('\n\n')}`
}

function answerResponses(target, facts, question) {
  const name = displayApiName(target.name)
  const curated = target.document?.errors || []
  const curatedText = curated.length ? `\n\nDocumented failure cases:\n${bullet(curated)}` : ''
  if (!facts.operations) {
    if (target.responseStatus) return `${name} (catalog metadata) returns ${target.responseStatus}.${curatedText}`
    return `No OpenAPI definition is available for ${name}, so its responses and status codes are unknown.${curatedText}`
  }
  const { operations, narrowed } = pickOperations(facts.operations, question, target)
  const shown = operations.slice(0, 8)
  const blocks = shown.map((op) => `${op.method} ${op.path}\n${op.responses.length ? op.responses.map((r) => `  ${r.code}${r.description ? ` — ${r.description}` : ''}`).join('\n') : '  No responses documented.'}`)
  if (operations.length > shown.length) blocks.push(`…and ${operations.length - shown.length} more operations. Name an endpoint or open Swagger.`)
  return `${narrowed ? 'Documented responses' : `Documented responses for ${name}`}:\n\n${blocks.join('\n\n')}${curatedText}`
}

function environmentReason(env) {
  if (!env.approved) return 'not approved'
  if (!env.enabled) return 'disabled'
  if (env.verification_status !== 'reachable') return env.verification_status === 'unverified' ? 'not checked yet' : env.verification_status
  return null
}

function answerEnvironment(target, environments, question, level) {
  const name = displayApiName(target.name)
  const lower = question.toLowerCase()
  const tier = Object.entries(TIER_WORDS).find(([, pattern]) => pattern.test(lower))?.[0] || null
  const ready = target.tryEnvironments || []
  const readyIds = new Set(ready.map((env) => env.id))
  const contractNote = target.contract && !['official', 'reviewed'].includes(target.contract)
    ? '\n\nTry it out stays off because the contract was generated from source and hasn\'t been reviewed.'
    : ''

  // External callers only ever see environments approved for their organization.
  if (level === 'external' || !environments) {
    const scoped = tier ? ready.filter((env) => env.tier === tier) : ready
    if (scoped.length) return `${name} is available for Try it out in: ${scoped.map((env) => `${env.name} (${env.tier})`).join(', ')}.`
    return `${name} is not available in ${tier ? `a ${tier} environment` : 'any environment'} approved for your organization.`
  }

  const configured = tier ? environments.filter((env) => env.tier === tier) : environments
  if (!environments.length) return `No environments are configured for ${name}. An administrator or API configurator can add one in Configuration → API environments.${contractNote}`
  if (!configured.length) return `${name} has no ${tier} environment configured. Configured: ${environments.map((env) => `${env.name} (${env.tier})`).join(', ')}.${contractNote}`
  const lines = configured.map((env) => {
    const usable = readyIds.has(env.id)
    const reason = environmentReason(env)
    const status = usable ? 'ready for Try it out' : reason ? `not usable — ${reason}` : env.tier === 'production' ? 'not usable — production calls are disabled by policy' : 'not usable for Try it out'
    return `${env.name} (${env.tier}) — ${status}${env.external_allowed ? ' · open to external organizations' : ''}`
  })
  const usableCount = configured.filter((env) => readyIds.has(env.id)).length
  return `${name} has ${plural(configured.length, `${tier ? `${tier} ` : ''}environment`)} configured; ${usableCount} ${usableCount === 1 ? 'is' : 'are'} usable now:\n\n${bullet(lines)}${contractNote}`
}

function answerHowToCall(spec, baseUrl) {
  const required = requiredFieldsOf(spec)
  const lines = [`Call ${spec.endpoint}.`]
  if (spec.document?.whenToUse) lines.push(spec.document.whenToUse)
  if (required.length) lines.push(`\nYou must supply: ${required.map((f) => f.name).join(', ')}.`)
  lines.push('\nThe assistant never sends requests; use Try it out to call it from an approved environment.')
  return { answer: lines.join('\n'), code: { label: 'curl', body: curlFor(spec, baseUrl) } }
}

function answerSample(spec) {
  const payload = spec.method === 'GET' ? spec.sampleResponse : spec.sampleRequest
  const label = spec.method === 'GET' ? 'Example response' : 'Example request body'
  const name = displayApiName(spec.name)
  if (!payload) return { answer: `${name} has no stored example payload. Repository samples, if any, are on the Examples tab.` }
  return {
    answer: `${label} for ${name}, taken from its spec.`,
    code: { label, body: JSON.stringify(payload, null, 2) },
  }
}

function answerCatalogOverview(apis, level) {
  const byDomain = apis.reduce((acc, spec) => {
    const domain = spec.domain || 'Uncategorized'
    acc[domain] = (acc[domain] || 0) + 1
    return acc
  }, {})
  const domains = Object.entries(byDomain)
    .sort((a, b) => b[1] - a[1])
    .map(([domain, count]) => `${domain} — ${plural(count, 'API')}`)
  const lead = level === 'external' ? `Your organization has access to ${plural(apis.length, 'API')}` : `The catalog holds ${plural(apis.length, 'API')}`
  if (!apis.length) return level === 'external' ? 'Your organization does not have access to any APIs yet. Request access from the API Library.' : 'The catalog is empty.'
  const generated = apis.filter((spec) => spec.discovery?.kind === 'draft').length
  const origin = generated ? `\n\n${apis.length - generated} have an official OpenAPI specification; ${generated} were generated from source code.` : ''
  return `${lead} across ${plural(Object.keys(byDomain).length, 'domain')}.\n\n${bullet(domains)}${origin}`
}

function answerGroup(apis, label, matches) {
  const sorted = [...matches].sort((a, b) => displayApiName(a.name).localeCompare(displayApiName(b.name)))
  return {
    answer: matches.length
      ? `${plural(matches.length, 'API')} ${matches.length === 1 ? 'belongs' : 'belong'} to ${label}:\n\n${capped(sorted, (spec) => `${displayApiName(spec.name)}${spec.desc ? ` — ${String(spec.desc).slice(0, 90)}${String(spec.desc).length > 90 ? '…' : ''}` : ''}`, 25)}`
      : `No APIs belong to ${label}.`,
    sources: sorted.slice(0, 25).map(sourceOf),
  }
}

// --- main ------------------------------------------------------------------------

/**
 * @param {{ question: string, context?: { specId?: string } }} input
 * @param {{ apis: object[], baseUrl?: string, level?: string, loadSpec?: Function, loadEnvironments?: Function, generate?: Function }} options
 *   `apis` must already be scoped to the caller; anything outside it is treated as unknown.
 */
// --- integration workflow (structured retrieval from the authorized workflow definition) ------------------------

const WORKFLOW_QUESTION = /\b(authenticat\w*|bearer|tokens?|oauth\w*|api keys?|credentials?|integrat\w*|workflows?|end to end|walk ?through|prerequisites?|depend\w*|before (this|calling|i call|it|using)|call(ed)? first|pass(ing)? (the )?(response|output|value|token|ids?)|each step|every step|401|403|unauthori[sz]ed|forbidden)\b/
const WORKFLOW_STATUS_TEXT = { missing: 'not documented', restricted: 'not available to you', 'needs-review': 'needs review' }

export function workflowIntentOf(lower) {
  if (!WORKFLOW_QUESTION.test(lower)) return null
  if (/\b(401|403|unauthori[sz]ed|forbidden|auth(entication)? (error|fail\w*|problem)|invalid token|token (expired|invalid|rejected))\b/.test(lower)) return 'auth-error'
  if (/\b(which|what) (api|service)\b[^?]*\b(token|bearer|jwt)\b|\b(generates?|issues?|provides?|creates?) (the |a )?(bearer |access )?(token|jwt)/.test(lower)) return 'issuer'
  if (/\bpass(ing)?\b[^?]*\b(response|output|value|token|id)\b|\b(use|map)\b[^?]*\b(response|output)\b[^?]*\b(another|next|other|following)\b/.test(lower)) return 'pass'
  if (/\b(each|every) step\b|\bfields?\b[^?]*\bsteps?\b/.test(lower)) return 'step-fields'
  if (/\b(before|first|prerequisites?|depend\w*)\b/.test(lower)) return 'before'
  if (/\b(authenticat\w*|bearer|tokens?|oauth\w*|api keys?|credentials?)\b/.test(lower)) return 'auth'
  return 'workflow'
}

const stepLabel = (definition, step, index) => `${index + 1}. ${step.apiName}${step.operation?.key ? ` — ${step.operation.key}` : ''}${WORKFLOW_STATUS_TEXT[step.status] ? ` (${WORKFLOW_STATUS_TEXT[step.status]})` : ''}`

function authLine(definition) {
  const auth = definition.authentication
  if (auth.status === 'none') return 'No authentication is required.'
  if (auth.status === 'undeclared') return 'The specification doesn\'t declare authentication; confirm with the API owner before relying on anonymous access.'
  if (auth.status === 'unknown') return 'Authentication is unknown because no definition is available.'
  const scheme = auth.scheme
  return `${auth.operations.secured} of ${auth.operations.total} operations require ${scheme?.type === 'apiKey' ? 'an API key' : `a ${scheme?.bearerFormat ? `${scheme.bearerFormat} ` : ''}bearer token`}, sent as ${scheme?.headerName || 'Authorization'}: ${scheme?.headerValue || 'Bearer <access-token>'}.${auth.scopes.length ? ` Scopes: ${auth.scopes.join(', ')}.` : ' No scopes are documented.'}`
}

function issuerLine(definition) {
  const token = definition.steps.find((step) => step.role === 'token')
  if (!token) return definition.authentication.status === 'required' ? 'The token source isn\'t documented.' : 'This API doesn\'t require a token.'
  if (token.status === 'restricted') return token.explanation
  if (token.mode === 'api' && token.operation?.method && ['verified', 'confirmed'].includes(token.status)) return `The token comes from ${token.apiName}: ${token.operation.method} ${token.operation.path}. Take ${token.outputs.find((output) => output.key === 'access_token')?.path || 'the token'} from its response.`
  return token.explanation
}

export function answerWorkflow(intent, definition, { hasSpec, level }) {
  const steps = definition.steps
  const call = steps.find((step) => step.role === 'call')
  const before = steps.filter((step) => step.role !== 'call')
  const unclear = steps.filter((step) => !['verified', 'confirmed'].includes(step.status))
  const caveat = unclear.length ? `\n\n${unclear.map((step) => step.apiName).join(', ')} ${unclear.length === 1 ? 'isn\'t' : 'aren\'t'} clearly documented. ${level === 'external' ? 'Ask your Coaction contact before relying on it.' : 'Confirm with the API owner before relying on it.'}` : ''
  let answer
  if (intent === 'auth') answer = `${authLine(definition)}\n\n${issuerLine(definition)}`
  else if (intent === 'issuer') answer = issuerLine(definition)
  else if (intent === 'before') {
    answer = before.length
      ? `Before ${call.apiName}, complete:\n${bullet(before.map((step) => stepLabel(definition, step, steps.indexOf(step))))}`
      : `No other API needs to be called before ${call.apiName}${definition.authentication.status === 'required' ? ', apart from getting a token' : ''}.`
  } else if (intent === 'pass') {
    answer = definition.mappings.length
      ? `Values passed between steps:\n${bullet(definition.mappings.map((mapping) => {
        const from = steps.find((step) => step.id === mapping.from.step)
        const to = steps.find((step) => step.id === mapping.to.step)
        return `${from?.apiName || 'Earlier step'} ${mapping.from.output === 'access_token' ? 'access token' : from?.outputs?.find((output) => (output.key || output.path) === mapping.from.output)?.path || mapping.from.output} → ${to?.apiName || 'next step'} ${mapping.to.name} (${mapping.to.in})${mapping.template !== '{value}' ? ` as "${mapping.template.replace('{value}', '<value>')}"` : ''}`
      }))}`
      : 'No values are passed between APIs in this workflow.'
  } else if (intent === 'step-fields') {
    answer = steps.map((step, index) => {
      const inputs = (step.role === 'call' ? call.operation?.inputs : step.inputs) || []
      const required = inputs.filter((input) => input.required)
      const mapped = definition.mappings.filter((mapping) => mapping.to.step === step.id).map((mapping) => `${mapping.to.name} (from step ${steps.findIndex((other) => other.id === mapping.from.step) + 1})`)
      return `${stepLabel(definition, step, index)}\n${required.length || mapped.length ? bullet([...required.map((input) => `${input.name} (${input.in === 'manual' ? 'you provide' : input.in}${input.secret ? ', secret' : ''})`), ...mapped]) : '- No required fields documented'}`
    }).join('\n\n')
  } else if (intent === 'auth-error') {
    const tips = definition.troubleshooting.filter((tip) => tip.status === 401 || tip.status === 403)
    answer = tips.length
      ? `${tips.map((tip) => `${tip.status}: ${tip.cause} ${tip.action}`).join('\n\n')}\n\n${issuerLine(definition)}`
      : `${call.apiName} doesn't document authentication, so a 401/403 most likely comes from the environment or gateway. ${authLine(definition)}`
  } else {
    answer = [
      `To integrate ${call.apiName}:`,
      bullet(steps.map((step, index) => stepLabel(definition, step, index))),
      '',
      authLine(definition),
      definition.related.length ? `\n${call.apiName} calls ${definition.related.map((entry) => entry.name).join(', ')} behind the scenes.` : '',
      definition.executable ? '\nAn approved environment is available, so you can run it with Guided execution (nothing is sent until you approve each call).' : `\nGuided execution isn't available: ${definition.blockers[0] || 'information is missing'}`,
    ].filter((line) => line !== null).join('\n')
  }
  return {
    answer: `${answer}${intent === 'workflow' ? '' : caveat}`,
    provenance: { tone: definition.status === 'verified' ? 'success' : 'neutral', label: `Integration workflow${definition.version ? ` · v${definition.version}` : ''}`, detail: definition.basis.label },
    links: linksFor({ id: definition.specId }, ['guide', 'walkthrough', 'tutorial', 'swagger', 'execute'], { hasSpec, level, executable: definition.executable }),
    followUps: [
      intent !== 'workflow' ? `Show me the complete integration workflow for ${call.apiName}` : null,
      intent !== 'before' ? 'What APIs must I call before this API?' : null,
      intent !== 'step-fields' ? 'What fields are required at each step?' : null,
      intent !== 'auth-error' ? 'Why am I receiving an authentication error?' : null,
    ].filter(Boolean).slice(0, 3),
  }
}

export async function answerQuestion({ question, context = {} }, { apis, baseUrl, generate, level, loadSpec, loadEnvironments, loadWorkflow } = {}) {
  const asked = String(question || '').slice(0, MAX_QUESTION).trim()
  const catalog = apis || []
  const focused = context?.specId ? catalog.find((spec) => spec.id === context.specId) || null : null
  if (!asked) {
    return { answer: 'Ask about an API, the values it needs, or what it returns.', sources: [], followUps: starterQuestions(catalog, focused) }
  }

  const lower = asked.toLowerCase()
  const ranked = rankSpecs(catalog, asked)
  const named = mentionedApi(catalog, asked)

  if (typeof generate === 'function') {
    // An approved LLM (if configured) receives only authorized context; it can retrieve the caller's workflow definition.
    const produced = await generate({ question: asked, focusedSpecId: focused?.id || null, candidates: ranked.map((entry) => entry.spec.id), specs: ranked.map((entry) => entry.spec), focused, loadWorkflow })
    if (produced) return { ...produced, sources: produced.sources || ranked.map((entry) => sourceOf(entry.spec)) }
  }

  const asksAboutOperations = /\b(endpoint|endpoints|operation|operations|route|routes|field|fields|status|code|codes|response|responses)\b/.test(lower)
  const asksCount = /\bhow many\b/.test(lower) && !asksAboutOperations
  const asksGroup = /\b(belong|belongs|category|categories|domain|domains)\b/.test(lower) || /\b(which|what|list|show|any|all)\b[^?]*\bapis\b/.test(lower) || /\bapis (in|for|under|about)\b/.test(lower)

  if ((asksCount || asksGroup) && !(named && !/\bapis\b/.test(lower))) {
    const domain = mentionedDomain(catalog, asked)
    const tag = domain ? null : mentionedTag(catalog, asked)
    if (domain) {
      const result = answerGroup(catalog, `${domain}`, catalog.filter((spec) => (spec.domain || 'Uncategorized') === domain))
      return { ...result, followUps: result.sources[0] ? [`What does ${result.sources[0].name} do?`, 'How many APIs are available?'] : starterQuestions(catalog) }
    }
    if (tag) {
      const result = answerGroup(catalog, `the "${tag}" tag`, catalog.filter((spec) => (spec.tags || []).includes(tag)))
      return { ...result, followUps: starterQuestions(catalog) }
    }
    if (asksCount || /\b(categor|domain)/.test(lower) || /\b(all|list)\b/.test(lower) || !focused) {
      const domains = [...new Set(catalog.map((spec) => spec.domain || 'Uncategorized'))]
      return {
        answer: answerCatalogOverview(catalog, level) + (asksGroup && !asksCount ? '\n\nAsk "Which APIs belong to <domain>?" to list one.' : ''),
        sources: [],
        followUps: domains.slice(0, 2).map((name) => `Which APIs belong to ${name}?`),
      }
    }
  }

  // Integration, authentication and dependency questions are answered from the caller's authorized workflow definition
  // (structured retrieval and templates; no AI service needed).
  const workflowIntent = typeof loadWorkflow === 'function' ? workflowIntentOf(lower) : null
  if (workflowIntent) {
    const strongMatch = ranked[0] && ranked[0].score >= 12 ? ranked[0].spec : null
    const subject = named || focused || strongMatch
    if (!subject) {
      return {
        answer: `Which API do you mean? Open one in the API Library or include its name, and I'll show its integration workflow.${ranked.length ? `\n\nClosest matches: ${ranked.map((entry) => displayApiName(entry.spec.name)).join(', ')}.` : ''}`,
        sources: ranked.map((entry) => sourceOf(entry.spec)),
        followUps: ranked.slice(0, 3).map((entry) => `How do I integrate ${displayApiName(entry.spec.name)}?`),
      }
    }
    const definition = await loadWorkflow(subject).catch(() => null)
    if (definition) {
      const hasSpec = subject.discovery?.kind !== 'draft' || Boolean(subject.discovery?.generated?.valid)
      return {
        ...answerWorkflow(workflowIntent, definition, { hasSpec, level }),
        sources: [sourceOf(subject)],
        context: { specId: subject.id, name: displayApiName(subject.name), fromSelection: !named && focused?.id === subject.id },
      }
    }
  }

  // Integration, comparison and design questions need generated prose. Without an approved AI service (the `generate`
  // hook) the assistant says so instead of passing off an unrelated catalog fact as the answer.
  if (COMPLEX_QUESTION.test(lower) && !FACTUAL_WORDS.test(lower)) {
    const related = [...new Map([named, focused, ...ranked.map((entry) => entry.spec)].filter(Boolean).map((spec) => [spec.id, spec])).values()].slice(0, 3)
    const names = related.map((spec) => displayApiName(spec.name))
    return {
      answer: `That needs a written explanation. No AI service is configured for the API Assistant, so it only answers factual questions from the API catalog.${names.length ? `\n\nRelated APIs: ${names.join(', ')}.` : ''}\n\nAsk what an API does, or about its endpoints, required fields, responses or environments.`,
      sources: related.map(sourceOf),
      followUps: names.length ? [...names.slice(0, 2).map((name) => `What does ${name} do?`), `Required fields for ${names[0]}`] : starterQuestions(catalog),
      unsupported: true,
    }
  }

  // An API named in the question wins; otherwise the API open in the Library; otherwise a strong catalog match.
  const strong = ranked[0] && ranked[0].score >= 12 ? ranked[0].spec : null
  const target = named || focused || strong
  if (!target) {
    const suggestions = ranked.length ? ranked.map((entry) => `What does ${displayApiName(entry.spec.name)} do?`) : starterQuestions(catalog)
    return {
      answer: catalog.length
        ? `Which API do you mean? Open one in the API Library and I'll answer about it, or include its name in the question.${ranked.length ? `\n\nClosest matches: ${ranked.map((entry) => displayApiName(entry.spec.name)).join(', ')}.` : ''}`
        : 'There are no APIs available to you yet.',
      sources: ranked.map((entry) => sourceOf(entry.spec)),
      followUps: suggestions.slice(0, 3),
    }
  }

  const intent = /\b(environment|environments|env|envs|dev|development|qa|uat|staging|prod|production|try it out|tryable)\b/.test(lower) ? 'environment'
    : /\b(status|code|codes|response|responses|return|returns|error|errors|fail|failure|failures|[45]\d\d)\b/.test(lower) ? 'responses'
      : /\b(required|mandatory|field|fields|parameter|parameters|param|params|body|payload|input|inputs|needs?)\b/.test(lower) && !/\b(example|sample)\b/.test(lower) ? 'fields'
        : /\b(endpoint|endpoints|operation|operations|route|routes|paths|methods)\b/.test(lower) ? 'endpoints'
          : /\b(sample|example|json)\b/.test(lower) ? 'sample'
            : /\b(curl|invoke|how (do|can) i call|how to call)\b/.test(lower) ? 'call'
              : 'describe'

  let specInfo = null
  if (intent !== 'sample' && intent !== 'call' && typeof loadSpec === 'function') {
    specInfo = await loadSpec(target).catch(() => null)
  }
  const facts = specInfo?.spec ? { spec: specInfo.spec, operations: operationsOf(specInfo.spec) } : {}
  const hasSpec = Boolean(specInfo?.spec) || target.discovery?.kind !== 'draft' || Boolean(target.discovery?.generated?.valid)
  const shared = {
    sources: [sourceOf(target)],
    alternates: ranked.filter((entry) => entry.spec.id !== target.id).map((entry) => sourceOf(entry.spec)),
    context: { specId: target.id, name: displayApiName(target.name), fromSelection: !named && focused?.id === target.id },
    provenance: provenanceOf(target, specInfo),
    followUps: contextFollowUps(target, intent),
  }

  if (intent === 'environment') {
    const environments = level !== 'external' && typeof loadEnvironments === 'function' ? await loadEnvironments(target).catch(() => null) : null
    return { ...shared, provenance: { tone: 'neutral', label: level === 'external' ? 'Environments approved for your organization' : 'API environments configuration', detail: '' }, answer: answerEnvironment(target, environments, asked, level), links: linksFor(target, ['swagger', 'environments'], { hasSpec, level }) }
  }
  if (intent === 'responses') return { ...shared, answer: answerResponses(target, facts, asked), links: linksFor(target, ['swagger', 'docs'], { hasSpec, level }) }
  if (intent === 'fields') return { ...shared, answer: answerFields(target, facts, asked), links: linksFor(target, ['swagger', 'schema'], { hasSpec, level }) }
  if (intent === 'endpoints') return { ...shared, answer: answerEndpoints(target, facts), links: linksFor(target, ['swagger', 'details'], { hasSpec, level }) }
  if (intent === 'sample') return { ...shared, provenance: null, ...answerSample(target), links: linksFor(target, ['details', 'swagger'], { hasSpec, level }) }
  if (intent === 'call') return { ...shared, provenance: null, ...answerHowToCall(target, baseUrl), links: linksFor(target, ['swagger', 'docs'], { hasSpec, level }) }
  return { ...shared, answer: answerDescribe(target, facts), links: linksFor(target, ['details', 'docs', 'swagger'], { hasSpec, level }) }
}

// Which suggestions fit each API Library tab; every entry maps to a supported intent.
const TAB_QUESTIONS = {
  Overview: ['describe', 'integrate', 'fields', 'environment'],
  Schema: ['fields', 'responses', 'endpoints'],
  Examples: ['sample', 'fields', 'responses'],
  Document: ['integrate', 'describe', 'responses'],
  Access: ['environment', 'describe', 'endpoints'],
  'Change Log': ['endpoints', 'responses', 'describe'],
}
const SAMPLE_QUESTION = 'Show an example payload'

export function starterQuestions(apis = [], focused = null, { tab } = {}) {
  if (focused) {
    const name = displayApiName(focused.name)
    const order = TAB_QUESTIONS[tab] || ['describe', 'endpoints', 'fields', 'responses', 'environment']
    return order.map((intent) => (intent === 'sample' ? SAMPLE_QUESTION : CONTEXT_QUESTIONS[intent](name)))
  }
  if (!apis.length) return ['How many APIs are available?']
  const counts = apis.reduce((acc, spec) => acc.set(spec.domain || 'Uncategorized', (acc.get(spec.domain || 'Uncategorized') || 0) + 1), new Map())
  const topDomain = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return [
    'How many APIs are available?',
    topDomain ? `Which APIs belong to ${topDomain}?` : null,
    `What does ${displayApiName(apis[0].name)} do?`,
  ].filter(Boolean)
}

export function requestHelp({ specId, status, error }, { apis, baseUrl } = {}) {
  const spec = (apis || []).find((item) => item.id === specId)
  if (!spec) return { answer: 'Pick an API first and I can check the request against its spec.', sources: [] }

  const required = requiredFieldsOf(spec)
  const parts = []

  if (status && Number(status) >= 400) {
    parts.push(`Status ${status} means the call reached the API but was refused.`)
  }
  if (error) parts.push(`Reported problem: ${String(error).slice(0, 300)}`)

  parts.push(required.length
    ? `${spec.name} needs these before it will pass:\n${bullet(required.map((f) => `${f.name} (${f.type}, ${f.in})`))}`
    : `${spec.name} needs no required values.`)

  const documented = spec.document?.errors || []
  if (documented.length) parts.push(`\nKnown failure cases:\n${bullet(documented)}`)

  return {
    answer: parts.join('\n\n'),
    code: spec.sampleRequest && spec.method !== 'GET'
      ? { label: 'Known-good body', body: JSON.stringify(spec.sampleRequest, null, 2) }
      : { label: 'curl', body: curlFor(spec, baseUrl) },
    sources: [sourceOf(spec)],
    followUps: ['What can go wrong?', 'What does it return?'],
  }
}
