// API Integration Guide & Workflow Assistant: the single workflow definition that the reading guide, walkthrough, tutorial,
// API Assistant and guided execution all read. Built only from the caller's authorized OpenAPI definitions, verified
// repository documents (via the integration guide) and dependencies an administrator or API configurator confirmed.
// Nothing is guessed: inferred relationships are listed as suggestions and are never executable.
import crypto from 'node:crypto'
import { displayApiName, flatten, resolveRef } from './assistant.js'
import { DIAGNOSTIC, bounded, exampleOf, isTokenOperation, linksFor, mediaOf, operationsOf, primaryOperation, sanitize, templateMatches } from './integrationGuide.js'

export const WORKFLOW_SCHEMA = 1
const MAX_OPERATIONS = 40
const MAX_FIELDS = 40
const TOKEN_FIELD = /^(access_?token|accesstoken|token|jwt|id_?token|bearer_?token)$/i
const EXPIRES_FIELD = /^(expires_?in|expiresin)$/i
const SECRET_NAME = /(password|passwd|pwd|secret|api_?key|apikey|token|credential|private|assertion)/i
// Inputs whose value usually comes from another API's response ("submissionId", "quote_number", "policyNumber").
const LINKABLE_INPUT = /(id|number|no|key|reference|ref|code)$/i
const IGNORED_HEADERS = new Set(['authorization', 'content-type', 'accept', 'content-length'])
export const CONFIRMATION_KINDS = ['token-issuer', 'token-manual', 'upstream']
const RESTRICTED = 'A required step uses an API that isn\'t available to you.'

// --- OpenAPI facts per operation -------------------------------------------------------------------------------------------

function successCode(op) {
  return Object.keys(op.op.responses || {}).filter((code) => /^2\d\d$/.test(code)).sort()[0] || null
}

function schemaFields(spec, schema, prefix = '', depth = 0, out = []) {
  const node = flatten(spec, schema)
  if (!node || depth > 1 || out.length >= MAX_FIELDS) return out
  const required = new Set(node.required || [])
  for (const [name, child] of Object.entries(node.properties || {})) {
    if (out.length >= MAX_FIELDS) break
    const resolved = flatten(spec, child) || {}
    const path = prefix ? `${prefix}.${name}` : name
    out.push({ name, path, type: resolved.type || (resolved.properties ? 'object' : 'string'), format: resolved.format || null, required: required.has(name), description: String(resolved.description || '').slice(0, 200) })
    if (resolved.properties) schemaFields(spec, resolved, path, depth + 1, out)
  }
  return out
}

/** Values a successful response documents, by JSON path. Used for output-to-input mappings. */
export function responseFields(spec, op) {
  const code = successCode(op)
  if (!code) return []
  const response = resolveRef(spec, op.op.responses[code])
  const media = mediaOf(response?.content) || (response?.schema ? { schema: response.schema } : null)
  if (!media?.schema) return []
  return schemaFields(spec, media.schema).map((field) => ({ ...field, secret: SECRET_NAME.test(field.name) }))
}

/** Every value the caller must or may supply for an operation, without credentials for the API's own security scheme. */
export function requestInputs(spec, op) {
  const inputs = []
  for (const param of op.parameters) {
    if (!['path', 'query', 'header'].includes(param.in)) continue
    if (param.in === 'header' && IGNORED_HEADERS.has(String(param.name).toLowerCase())) continue
    const schema = flatten(spec, param.schema) || {}
    inputs.push({
      key: `${param.in}:${param.name}`,
      name: param.name,
      in: param.in,
      required: param.in === 'path' || Boolean(param.required),
      type: schema.type || param.type || 'string',
      description: String(param.description || '').slice(0, 200),
      example: param.example ?? schema.example ?? null,
      secret: SECRET_NAME.test(param.name),
    })
  }
  const body = resolveRef(spec, op.op.requestBody)
  const media = mediaOf(body?.content)
  if (media?.schema) {
    for (const field of schemaFields(spec, media.schema).filter((entry) => !entry.path.includes('.'))) {
      inputs.push({ key: `body:${field.name}`, name: field.name, in: 'body', required: field.required, type: field.type, description: field.description, example: null, secret: SECRET_NAME.test(field.name) })
    }
  }
  return inputs
}

function errorsOf(spec, op) {
  return Object.entries(op.op.responses || {})
    .filter(([code]) => /^[45]\d\d$/.test(code))
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([code, response]) => ({ status: Number(code), description: String(resolveRef(spec, response)?.description || '').slice(0, 200) }))
}

/** Everything a reader, the walkthrough or guided execution needs about one operation; examples are sanitized. */
export function describeOperation(spec, op, { requestSamples = [] } = {}) {
  if (!op) return null
  const requestBody = resolveRef(spec, op.op.requestBody)
  const media = mediaOf(requestBody?.content)
  let body = exampleOf(spec, media)
  const sample = requestSamples.find((entry) => entry.method === op.method && templateMatches(op.path, entry.path))
  if (sample && (!body || body.source === 'schema-shape')) body = { body: sample.body, source: 'repository-sample', document: sample.document, commit: sample.commit }
  const code = successCode(op)
  const response = code ? resolveRef(spec, op.op.responses[code]) : null
  const responseBody = exampleOf(spec, mediaOf(response?.content))
  return {
    key: `${op.method} ${op.path}`,
    method: op.method,
    path: op.path,
    summary: String(op.op.summary || op.op.description || '').slice(0, 240),
    secured: op.secured,
    anonymous: op.anonymous,
    diagnostic: DIAGNOSTIC.test(op.path),
    idempotent: ['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'].includes(op.method),
    contentType: media ? Object.keys(requestBody.content).find((type) => /json/i.test(type)) || Object.keys(requestBody.content)[0] : null,
    inputs: requestInputs(spec, op),
    outputs: responseFields(spec, op),
    request: body ? { ...bounded(sanitize(body.body)), source: body.source, document: body.document || null, commit: body.commit || null } : null,
    response: { status: code ? Number(code) : null, description: String(response?.description || '').slice(0, 200), body: responseBody ? { ...bounded(sanitize(responseBody.body)), source: responseBody.source } : null },
    errors: errorsOf(spec, op),
  }
}

const findOperation = (spec, method, path) => (spec ? operationsOf(spec).find((op) => op.method === String(method || '').toUpperCase() && op.path === path) || null : null)
const lastSegment = (path) => String(path || '').split('.').pop()

// --- definition ------------------------------------------------------------------------------------------------------------

function troubleshootingFor(call, auth) {
  if (!call) return []
  const documented = new Set(call.errors.map((error) => error.status))
  const required = call.inputs.filter((input) => input.required).map((input) => input.name)
  const tips = []
  if (auth.status === 'required') {
    tips.push({ status: 401, documented: documented.has(401), cause: 'The access token is missing, malformed or expired.', action: 'Get a new token (step 1) and send it exactly as the Authorization header shown in the guide.' })
    tips.push({ status: 403, documented: documented.has(403), cause: 'The token is valid but isn\'t allowed to call this operation (scope, role or client).', action: 'Ask the API owner which scopes or roles the operation requires.' })
  }
  if (call.request || required.length) tips.push({ status: 400, documented: documented.has(400), cause: 'A required value is missing or has the wrong format.', action: required.length ? `Check the required values: ${required.slice(0, 8).join(', ')}.` : 'Compare the request body with the documented example.' })
  if (call.inputs.some((input) => input.in === 'path')) tips.push({ status: 404, documented: documented.has(404), cause: 'A path value doesn\'t match an existing record, or the path is wrong.', action: `Check the path values: ${call.inputs.filter((input) => input.in === 'path').map((input) => input.name).join(', ')}.` })
  if (documented.has(409) || call.inputs.some((input) => /idempotency/i.test(input.name))) tips.push({ status: 409, documented: documented.has(409), cause: 'The request conflicts with one already processed (often a reused idempotency key or duplicate submission).', action: 'Don\'t resend the same request; use a new idempotency key only for a genuinely new submission.' })
  tips.push({ status: 502, documented: false, cause: 'The Workbench couldn\'t reach the selected environment, or it timed out.', action: 'Check the environment status in Configuration → API environments, or try again later.' })
  return tips
}

/**
 * @param {object} input
 * @param {object} input.guide          buildIntegrationGuide output for the same caller.
 * @param {object} input.item           Catalog entry scoped to the caller (with tryEnvironments).
 * @param {object|null} input.spec      The caller's authorized OpenAPI definition.
 * @param {object[]} input.apis         Catalog entries visible to the caller.
 * @param {object[]} input.confirmations Active / needs-review confirmations for this API.
 * @param {Map} input.related           apiId -> authorized spec for APIs referenced by confirmations or the documented issuer.
 * @param {object[]} input.requestSamples Repository request samples (internal callers only).
 * @param {Map|null} input.fieldIndex   lower-cased response field name -> [{apiId, method, path, outputPath}] (internal only).
 * @param {boolean} input.external
 */
export function buildWorkflow({ guide, item, spec = null, apis = [], confirmations = [], related = new Map(), requestSamples = [], fieldIndex = null, external = false }) {
  const name = guide.name
  const visible = new Map(apis.map((api) => [api.id, api]))
  const nameOf = (id) => displayApiName(visible.get(id)?.name || id)
  const envsFor = (id) => (visible.get(id)?.tryEnvironments || []).filter((env) => env.tier !== 'production').map(({ id: envId, name: envName, tier }) => ({ id: envId, name: envName, tier }))
  const auth = guide.authentication
  const scheme = auth.schemes[0] || null
  const ops = spec ? operationsOf(spec) : []
  const primary = primaryOperation(ops, item.path)
  const describe = (op) => describeOperation(spec, op, { requestSamples })
  const ordered = [primary, ...ops.filter((op) => op !== primary && !DIAGNOSTIC.test(op.path)), ...ops.filter((op) => op !== primary && DIAGNOSTIC.test(op.path))].filter(Boolean)
  const operations = ordered.slice(0, MAX_OPERATIONS).map(describe)
  const callOp = operations[0] || null
  const active = confirmations.filter((entry) => entry.status !== 'withdrawn')
  const steps = []
  const mappings = []
  const inferred = []
  const headerName = scheme?.headerName || 'Authorization'
  const template = scheme?.type === 'apiKey' ? '{value}' : 'Bearer {value}'
  const confirmationMeta = (entry) => (external ? { id: entry.id } : { id: entry.id, confirmedBy: entry.confirmed_by, confirmedAt: entry.confirmed_at, note: entry.note || null, status: entry.status, reviewReason: entry.review_reason || null })

  // ---- authentication step -----------------------------------------------------------------------------------------------
  if (auth.status === 'required') {
    const confirmed = active.find((entry) => entry.kind === 'token-issuer' || entry.kind === 'token-manual')
    const issuer = auth.tokenIssuer
    let token
    if (confirmed?.kind === 'token-manual') {
      token = {
        id: 'token', role: 'token', mode: 'manual', apiId: null, apiName: 'Existing access token', operation: null,
        status: confirmed.status === 'needs-review' ? 'needs-review' : 'confirmed', source: 'confirmation', confirmation: confirmationMeta(confirmed),
        inputs: [{ key: 'manual:token', name: scheme?.type === 'apiKey' ? 'API key' : 'Access token', in: 'manual', required: true, type: 'string', description: 'Paste a token issued to you for this API. It stays in this browser tab only and is cleared when you finish or cancel.', example: null, secret: true }],
        outputs: [{ name: 'access_token', path: null, type: 'string', secret: true, description: 'The token you entered.' }],
        explanation: `An administrator confirmed that callers bring an existing ${scheme?.type === 'apiKey' ? 'API key' : 'access token'} for ${name}; the Workbench doesn't issue it.`,
      }
    } else if (confirmed?.kind === 'token-issuer') {
      const relatedVisible = visible.has(confirmed.related_spec_id)
      const relatedSpec = related.get(confirmed.related_spec_id) || null
      const relatedOp = relatedVisible ? findOperation(relatedSpec, confirmed.related_method, confirmed.related_path) : null
      if (!relatedVisible) {
        token = { id: 'token', role: 'token', mode: 'restricted', apiId: null, apiName: 'Restricted API', operation: null, status: 'restricted', source: 'confirmation', inputs: [], outputs: [], explanation: RESTRICTED }
      } else {
        const outputs = relatedOp ? responseFields(relatedSpec, relatedOp) : []
        const expires = outputs.find((field) => EXPIRES_FIELD.test(field.name))
        token = {
          id: 'token', role: 'token', mode: 'api', apiId: confirmed.related_spec_id, apiName: nameOf(confirmed.related_spec_id),
          operation: relatedOp ? describeOperation(relatedSpec, relatedOp) : { key: `${confirmed.related_method} ${confirmed.related_path}`, method: confirmed.related_method, path: confirmed.related_path, inputs: [], outputs: [], errors: [], request: null, response: null },
          status: !relatedOp ? 'needs-review' : confirmed.status === 'needs-review' ? 'needs-review' : 'confirmed',
          reviewReason: !relatedOp ? `${confirmed.related_method} ${confirmed.related_path} is no longer in ${nameOf(confirmed.related_spec_id)}'s definition.` : confirmed.review_reason || null,
          source: 'confirmation', confirmation: confirmationMeta(confirmed),
          inputs: relatedOp ? requestInputs(relatedSpec, relatedOp) : [],
          outputs: [
            { name: lastSegment(confirmed.output_path), path: confirmed.output_path, type: 'string', secret: true, description: 'The access token.', key: 'access_token' },
            ...(expires ? [{ ...expires, key: 'expires_in' }] : []),
          ],
          explanation: `Call ${nameOf(confirmed.related_spec_id)} ${confirmed.related_method} ${confirmed.related_path} and take ${confirmed.output_path} from the response (confirmed by an administrator or API configurator).`,
        }
      }
    } else if (issuer.status === 'declared' && issuer.operation) {
      const own = findOperation(spec, issuer.operation.method, issuer.operation.path)
      const outputs = own ? responseFields(spec, own) : []
      const field = outputs.find((entry) => TOKEN_FIELD.test(entry.name))
      const expires = outputs.find((entry) => EXPIRES_FIELD.test(entry.name))
      token = {
        id: 'token', role: 'token', mode: 'api', apiId: item.id, apiName: name, operation: own ? describe(own) : null,
        status: field ? 'verified' : 'missing', source: 'openapi', inputs: own ? requestInputs(spec, own) : [],
        outputs: field ? [{ ...field, key: 'access_token', secret: true }, ...(expires ? [{ ...expires, key: 'expires_in' }] : [])] : [],
        explanation: field ? `${name} issues tokens itself through ${issuer.operation.method} ${issuer.operation.path}; the token is in ${field.path}.` : `${name} has a token operation, but its response doesn't document which field holds the token.`,
      }
    } else if (issuer.status === 'declared' && issuer.url) {
      token = { id: 'token', role: 'token', mode: 'external-url', apiId: null, apiName: 'Token endpoint', operation: null, url: issuer.url, status: 'verified', source: 'openapi', inputs: [], outputs: [], explanation: `The specification declares the token URL ${issuer.url}. It isn't a Workbench-approved environment, so guided execution can't call it.` }
    } else if (issuer.status === 'documented' && issuer.api) {
      const relatedSpec = related.get(issuer.api.id) || null
      const candidates = relatedSpec ? operationsOf(relatedSpec).filter(isTokenOperation).map((op) => ({ method: op.method, path: op.path, outputPath: responseFields(relatedSpec, op).find((entry) => TOKEN_FIELD.test(entry.name))?.path || null })) : []
      token = { id: 'token', role: 'token', mode: 'api', apiId: issuer.api.id, apiName: issuer.api.name, operation: null, status: 'inferred', source: 'documentation', inputs: [], outputs: [], explanation: `The repository documentation says tokens come from ${issuer.api.name}, but not which operation issues them.` }
      if (candidates.length) inferred.push({ kind: 'token-issuer', apiId: issuer.api.id, apiName: issuer.api.name, candidates, reason: 'Documented issuer; token-looking operations found in its definition.' })
    } else if (issuer.status === 'unverified') {
      const candidates = issuer.mentions.map((mention) => mention.api || mention.candidate).filter((api, index, all) => api && visible.has(api.id) && all.findIndex((other) => other?.id === api.id) === index)
      const versionNote = issuer.mentions.filter((mention) => !mention.api && mention.candidate && visible.has(mention.candidate.id))
      token = {
        id: 'token', role: 'token', mode: 'unknown', apiId: null, apiName: 'Token issuer', operation: null, status: 'inferred', source: 'documentation',
        mentions: issuer.mentions.map(({ name: mention, api, candidate }) => ({ name: mention, apiId: api?.id || null, candidateId: candidate && visible.has(candidate.id) ? candidate.id : null })),
        inputs: [], outputs: [],
        explanation: `The documentation mentions ${issuer.mentions.map((entry) => entry.name).join(', ')} near authentication but doesn't say which issues the token.${versionNote.length ? ` The catalog has ${versionNote[0].candidate.name}${versionNote[0].candidate.version ? ` (version ${versionNote[0].candidate.version})` : ''}, which is likely the same service but a different version, so it isn't linked automatically.` : ''}`,
      }
      for (const api of candidates) {
        const relatedSpec = related.get(api.id) || null
        const ops = relatedSpec ? operationsOf(relatedSpec).filter(isTokenOperation) : []
        const mismatch = versionNote.some((mention) => mention.candidate.id === api.id)
        if (ops.length) inferred.push({ kind: 'token-issuer', apiId: api.id, apiName: api.name, candidates: ops.map((op) => ({ method: op.method, path: op.path, outputPath: responseFields(relatedSpec, op).find((entry) => TOKEN_FIELD.test(entry.name))?.path || null })), reason: mismatch ? `The documentation names ${versionNote.filter((mention) => mention.candidate.id === api.id).map((mention) => mention.name).join(' / ')}; the catalog has ${api.name}${api.version ? ` ${api.version}` : ''}. Token-looking operations found in its definition.` : 'Mentioned near authentication; token-looking operations found in its definition.' })
      }
    } else {
      token = { id: 'token', role: 'token', mode: 'unknown', apiId: null, apiName: 'Token issuer', operation: null, status: 'missing', source: null, inputs: [], outputs: [], explanation: external ? 'The shared contract doesn\'t say where tokens come from. Ask your Coaction contact how your organization receives credentials.' : 'Neither the specification nor the repository documents say where tokens come from.' }
    }
    steps.push(token)
    mappings.push({
      id: 'map-token',
      from: { step: 'token', output: 'access_token' },
      to: { step: 'call', in: 'header', name: headerName },
      template,
      status: ['verified', 'confirmed'].includes(token.status) ? 'verified' : token.status === 'restricted' ? 'restricted' : 'inferred',
      description: `${scheme?.type === 'apiKey' ? 'API key' : 'Access token'} → ${headerName}: ${template.replace('{value}', scheme?.type === 'apiKey' ? '<api-key>' : '<access-token>')}`,
    })
  }

  // ---- confirmed upstream steps ------------------------------------------------------------------------------------------
  for (const entry of active.filter((confirmation) => confirmation.kind === 'upstream')) {
    const id = `upstream-${entry.id}`
    if (!visible.has(entry.related_spec_id)) {
      steps.push({ id, role: 'upstream', mode: 'restricted', apiId: null, apiName: 'Restricted API', operation: null, status: 'restricted', source: 'confirmation', inputs: [], outputs: [], explanation: RESTRICTED })
      continue
    }
    const relatedSpec = related.get(entry.related_spec_id) || null
    const op = findOperation(relatedSpec, entry.related_method, entry.related_path)
    const targetKnown = !callOp || callOp.inputs.some((input) => input.in === entry.target_in && input.name === entry.target_name) || entry.target_in === 'header'
    const status = !op ? 'needs-review' : !targetKnown ? 'needs-review' : entry.status === 'needs-review' ? 'needs-review' : 'confirmed'
    const inputs = op ? requestInputs(relatedSpec, op) : []
    if (op?.secured) inputs.unshift({ key: 'manual:authorization', name: `Access token for ${nameOf(entry.related_spec_id)}`, in: 'manual', required: true, type: 'string', description: 'This operation requires its own token. It stays in this browser tab only.', example: null, secret: true })
    steps.push({
      id, role: 'upstream', mode: 'api', apiId: entry.related_spec_id, apiName: nameOf(entry.related_spec_id),
      operation: op ? describeOperation(relatedSpec, op) : { key: `${entry.related_method} ${entry.related_path}`, method: entry.related_method, path: entry.related_path, inputs: [], outputs: [], errors: [], request: null, response: null },
      status, source: 'confirmation', confirmation: confirmationMeta(entry),
      reviewReason: !op ? `${entry.related_method} ${entry.related_path} is no longer in ${nameOf(entry.related_spec_id)}'s definition.` : !targetKnown ? `${entry.target_name} (${entry.target_in}) isn't an input of ${callOp.key}.` : entry.review_reason || null,
      inputs,
      outputs: [{ key: 'value', name: lastSegment(entry.output_path), path: entry.output_path, type: 'string', secret: false, description: `Passed to ${name} as ${entry.target_name} (${entry.target_in}).` }],
      explanation: `Call ${nameOf(entry.related_spec_id)} ${entry.related_method} ${entry.related_path} first; its ${entry.output_path} becomes ${entry.target_name} (${entry.target_in}) in the ${name} request.`,
    })
    mappings.push({ id: `map-${id}`, from: { step: id, output: 'value' }, to: { step: 'call', in: entry.target_in, name: entry.target_name }, template: '{value}', status: status === 'confirmed' ? 'verified' : 'inferred', description: `${entry.output_path} → ${entry.target_name} (${entry.target_in})` })
  }

  // ---- the API itself ----------------------------------------------------------------------------------------------------
  const call = {
    id: 'call', role: 'call', mode: 'api', apiId: item.id, apiName: name, operation: callOp,
    status: spec && callOp ? 'verified' : 'missing', source: spec ? 'openapi' : null,
    inputs: callOp?.inputs || [], outputs: callOp?.outputs || [],
    explanation: callOp ? `${callOp.method} ${callOp.path}${callOp.summary ? ` — ${callOp.summary}` : ''}` : 'No operations are documented.',
  }
  steps.push(call)

  // Suggestions only (internal callers): another visible API's response documents a field with the same name as an input.
  if (fieldIndex && callOp && !external) {
    const mapped = new Set(mappings.map((mapping) => `${mapping.to.in}:${mapping.to.name}`))
    for (const input of callOp.inputs.filter((entry) => entry.required && entry.in !== 'header' && entry.name.length >= 4 && LINKABLE_INPUT.test(entry.name) && !mapped.has(`${entry.in}:${entry.name}`))) {
      const candidates = (fieldIndex.get(input.name.toLowerCase()) || []).filter((entry) => entry.apiId !== item.id && visible.has(entry.apiId)).slice(0, 3)
      if (candidates.length) inferred.push({ kind: 'upstream', input: { in: input.in, name: input.name }, candidates: candidates.map((entry) => ({ ...entry, apiName: nameOf(entry.apiId) })), reason: `${candidates.length === 1 ? 'Another API returns' : 'Other APIs return'} a field named ${input.name}.` })
    }
  }

  // ---- executability -----------------------------------------------------------------------------------------------------
  const confirmHint = external ? 'Ask your Coaction contact.' : 'Confirm it with the API owner.'
  for (const step of steps) {
    const blockers = []
    if (step.status === 'restricted') blockers.push(RESTRICTED)
    else if (step.status === 'needs-review') blockers.push(step.reviewReason || 'This confirmed dependency changed in the source and needs to be confirmed again.')
    else if (step.status === 'inferred') blockers.push(`${step.role === 'token' ? 'The token source' : 'This dependency'} isn't clearly documented. ${confirmHint}`)
    else if (step.status === 'missing') blockers.push(step.role === 'token' ? `The token source isn't documented. ${confirmHint}` : step.explanation)
    else if (step.mode === 'external-url') blockers.push('The token URL is outside the Workbench\'s approved environments.')
    if (step.mode === 'api' && step.apiId && !blockers.length) {
      if (!step.operation?.method) blockers.push('The operation isn\'t documented.')
      if (step.role === 'token' && !step.outputs.some((output) => output.key === 'access_token')) blockers.push('The token field in the response isn\'t documented.')
      if (!envsFor(step.apiId).length) blockers.push(`No approved non-production environment is available for ${step.apiName}.`)
    }
    step.environments = step.apiId && step.mode === 'api' && step.status !== 'restricted' ? envsFor(step.apiId) : []
    step.blockers = blockers
    step.executable = blockers.length === 0
    step.links = step.apiId && step.status !== 'restricted' ? linksFor({ id: step.apiId }, { hasSpec: true }) : []
  }
  if (!spec) call.blockers.unshift('No OpenAPI definition is available.')

  const statuses = steps.map((step) => step.status)
  const status = statuses.some((value) => value === 'missing' || value === 'restricted') ? 'incomplete' : statuses.some((value) => value === 'inferred' || value === 'needs-review') ? 'partial' : 'verified'
  const blockers = [...new Set(steps.flatMap((step) => step.blockers.map((text) => (step.role === 'call' ? text : `Step "${step.apiName}": ${text}`))))]
  const executable = Boolean(spec && callOp) && blockers.length === 0
  const involved = [...new Map(steps.filter((step) => step.apiId).map((step) => [step.apiId, { id: step.apiId, name: step.apiName, role: step.role }])).values()]
  const references = external ? [{ label: guide.basis.label, detail: null }] : [
    { label: guide.basis.label, detail: guide.basis.repository ? `${guide.basis.repository}${guide.basis.commit ? ` @ ${guide.basis.commit}` : ''}` : null },
    ...[...new Map(guide.steps.flatMap((step) => step.evidence || []).filter((entry) => entry.document && entry.document !== 'OpenAPI securitySchemes').map((entry) => [entry.document, { label: entry.document, detail: entry.commit ? `@ ${entry.commit}` : null }])).values()],
  ]

  return {
    schema: WORKFLOW_SCHEMA,
    id: `wf-${item.id}`,
    specId: item.id,
    name: `${name} integration`,
    apiName: name,
    description: item.desc || '',
    status,
    executable,
    blockers,
    version: null,
    updatedAt: null,
    basis: guide.basis,
    authentication: {
      status: auth.status,
      scheme: scheme ? { type: scheme.type, scheme: scheme.scheme, bearerFormat: scheme.bearerFormat, headerName, headerValue: scheme.headerValue, location: scheme.location } : null,
      scopes: [...new Set(auth.flows.flatMap((flow) => flow.scopes))],
      flows: auth.flows.map((flow) => ({ type: flow.type, tokenUrl: flow.tokenUrl })),
      operations: auth.operations,
      tokenIssuer: auth.tokenIssuer.status,
    },
    apis: involved,
    steps,
    mappings,
    operations,
    related: guide.dependencies.map((dep) => ({ apiId: dep.api.id, name: dep.api.name, relation: 'calls', status: 'verified', evidence: external ? null : { document: dep.document, commit: dep.commit, excerpt: dep.excerpt } })),
    inferred,
    environments: { required: 'An approved, enabled and reachable non-production environment for every API that guided execution calls. Production is disabled for guided execution.', production: false },
    troubleshooting: troubleshootingFor(callOp, auth),
    gaps: guide.gaps,
    references,
  }
}

// --- versioning ------------------------------------------------------------------------------------------------------------

const VOLATILE = new Set(['version', 'updatedAt', 'syncedAt', 'lastSyncFailed', 'environments', 'executable', 'blockers', 'confirmedAt'])

function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).filter((key) => !VOLATILE.has(key)).sort().map((key) => [key, stable(value[key])]))
}

/** Hash of the workflow's meaning (steps, operations, mappings, auth); environment availability doesn't create versions. */
export function workflowHash(definition) {
  const { steps, mappings, authentication, related, operations } = definition
  return crypto.createHash('sha256').update(JSON.stringify(stable({ steps, mappings, authentication, related, operations: operations.map((op) => ({ key: op.key, inputs: op.inputs.map((input) => input.key), outputs: op.outputs.map((output) => output.path) })) }))).digest('hex')
}

/** Human-readable changes between two definitions; `breaking` when a step, operation or mapping callers rely on changed. */
export function diffWorkflows(previous, next) {
  if (!previous) return { changes: ['Initial workflow definition.'], breaking: false }
  const changes = []
  let breaking = false
  const before = new Map(previous.steps.map((step) => [step.id, step]))
  const after = new Map(next.steps.map((step) => [step.id, step]))
  for (const [id, step] of before) if (!after.has(id)) { changes.push(`Step removed: ${step.apiName}`); breaking = true }
  for (const [id, step] of after) {
    const old = before.get(id)
    if (!old) { changes.push(`Step added: ${step.apiName}`); continue }
    // Only a step callers could already rely on (verified or confirmed) can break them.
    const relied = ['verified', 'confirmed'].includes(old.status)
    if ((old.operation?.key || null) !== (step.operation?.key || null)) { changes.push(`${step.apiName}: operation ${old.operation?.key || 'none'} → ${step.operation?.key || 'none'}`); if (relied) breaking = true }
    if (old.status !== step.status) {
      changes.push(`${step.apiName}: ${old.status} → ${step.status}`)
      if (relied && !['verified', 'confirmed'].includes(step.status)) breaking = true
    }
    const oldInputs = new Set((old.inputs || []).filter((input) => input.required).map((input) => input.key))
    const added = (step.inputs || []).filter((input) => input.required && !oldInputs.has(input.key))
    if (added.length) { changes.push(`${step.apiName}: new required ${added.map((input) => input.name).join(', ')}`); if (relied) breaking = true }
  }
  const mapKey = (mapping) => `${mapping.from.step}.${mapping.from.output}->${mapping.to.in}:${mapping.to.name}`
  const oldMaps = new Set(previous.mappings.map(mapKey))
  const newMaps = new Set(next.mappings.map(mapKey))
  for (const key of oldMaps) if (!newMaps.has(key)) { changes.push(`Mapping removed: ${key}`); breaking = true }
  for (const key of newMaps) if (!oldMaps.has(key)) changes.push(`Mapping added: ${key}`)
  const oldOps = new Set(previous.operations.map((op) => op.key))
  for (const op of oldOps) if (!next.operations.some((entry) => entry.key === op)) { changes.push(`Operation removed: ${op}`); breaking = true }
  if (previous.authentication.status !== next.authentication.status) { changes.push(`Authentication: ${previous.authentication.status} → ${next.authentication.status}`); breaking = true }
  return { changes: changes.length ? changes : ['Documentation or example changes.'], breaking }
}

// --- storage (approved 2026-12-03; migration backend/migrations/2026-12-03-api-workflows.sql) -------------------------------

export async function ensureWorkflowSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS api_workflow_versions (
      id BIGSERIAL PRIMARY KEY,
      spec_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      source_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('verified', 'partial', 'incomplete')),
      executable BOOLEAN NOT NULL DEFAULT false,
      breaking BOOLEAN NOT NULL DEFAULT false,
      changes JSONB NOT NULL DEFAULT '[]'::jsonb,
      source_commit TEXT,
      definition JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (spec_id, version)
    )
  `)
  await query('CREATE INDEX IF NOT EXISTS api_workflow_versions_spec_idx ON api_workflow_versions (spec_id, version DESC)')
  await query(`
    CREATE TABLE IF NOT EXISTS api_workflow_confirmations (
      id BIGSERIAL PRIMARY KEY,
      spec_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('token-issuer', 'token-manual', 'upstream')),
      related_spec_id TEXT,
      related_method TEXT,
      related_path TEXT,
      output_path TEXT,
      target_in TEXT CHECK (target_in IS NULL OR target_in IN ('header', 'path', 'query', 'body')),
      target_name TEXT,
      note TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs-review', 'withdrawn')),
      review_reason TEXT,
      confirmed_by TEXT NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT,
      updated_at TIMESTAMPTZ
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS api_workflow_confirmations_spec_idx ON api_workflow_confirmations (spec_id) WHERE status <> 'withdrawn'`)
  await query(`CREATE INDEX IF NOT EXISTS api_workflow_confirmations_related_idx ON api_workflow_confirmations (related_spec_id) WHERE status <> 'withdrawn'`)
  console.log('✓ Ensured api_workflow_versions / api_workflow_confirmations')
}

export async function listConfirmations(query, specId) {
  return (await query(`SELECT * FROM api_workflow_confirmations WHERE spec_id = $1 AND status <> 'withdrawn' ORDER BY id`, [specId])).rows
}

function invalid(message) {
  return Object.assign(new Error(message), { status: 400, expose: true })
}

const clean = (value, max = 300) => (value == null ? null : String(value).trim().slice(0, max) || null)

/** Validates a confirmation against the caller's authorized definitions before saving; replaces the one it supersedes. */
export async function saveConfirmation(query, { specId, body, actor, callSpec, relatedSpec, visibleIds }) {
  const kind = clean(body.kind, 20)
  if (!CONFIRMATION_KINDS.includes(kind)) throw invalid('Choose what you are confirming.')
  const entry = { kind, related_spec_id: null, related_method: null, related_path: null, output_path: null, target_in: null, target_name: null, note: clean(body.note, 500) }
  if (kind !== 'token-manual') {
    entry.related_spec_id = clean(body.relatedSpecId, 200)
    if (!entry.related_spec_id || !visibleIds.has(entry.related_spec_id)) throw invalid('Choose an API you can see.')
    if (entry.related_spec_id === specId && kind === 'upstream') throw invalid('An upstream step must be a different API.')
    entry.related_method = clean(body.method, 10)?.toUpperCase() || null
    entry.related_path = clean(body.path, 500)
    if (!findOperation(relatedSpec, entry.related_method, entry.related_path)) throw invalid('That operation isn\'t in the selected API\'s definition.')
    entry.output_path = clean(body.outputPath, 200)
    if (!entry.output_path || !/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(entry.output_path)) throw invalid('Choose the response field that holds the value.')
  }
  if (kind === 'upstream') {
    entry.target_in = clean(body.targetIn, 10)
    entry.target_name = clean(body.targetName, 200)
    if (!['header', 'path', 'query', 'body'].includes(entry.target_in) || !entry.target_name) throw invalid('Choose which input of this API receives the value.')
    const callOps = callSpec ? operationsOf(callSpec) : []
    if (entry.target_in !== 'header' && !callOps.some((op) => requestInputs(callSpec, op).some((input) => input.in === entry.target_in && input.name === entry.target_name))) throw invalid('That input isn\'t in this API\'s definition.')
  }
  // One token source per API; one upstream source per target input.
  const superseded = kind === 'upstream'
    ? await query(`UPDATE api_workflow_confirmations SET status = 'withdrawn', updated_by = $2, updated_at = NOW() WHERE spec_id = $1 AND kind = 'upstream' AND target_in = $3 AND target_name = $4 AND status <> 'withdrawn' RETURNING id`, [specId, actor, entry.target_in, entry.target_name])
    : await query(`UPDATE api_workflow_confirmations SET status = 'withdrawn', updated_by = $2, updated_at = NOW() WHERE spec_id = $1 AND kind IN ('token-issuer', 'token-manual') AND status <> 'withdrawn' RETURNING id`, [specId, actor])
  const { rows } = await query(
    `INSERT INTO api_workflow_confirmations (spec_id, kind, related_spec_id, related_method, related_path, output_path, target_in, target_name, note, confirmed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [specId, entry.kind, entry.related_spec_id, entry.related_method, entry.related_path, entry.output_path, entry.target_in, entry.target_name, entry.note, actor],
  )
  return { confirmation: rows[0], superseded: superseded.rows.map((row) => row.id) }
}

export async function withdrawConfirmation(query, { specId, id, actor }) {
  const { rows } = await query(`UPDATE api_workflow_confirmations SET status = 'withdrawn', updated_by = $3, updated_at = NOW() WHERE id = $1 AND spec_id = $2 AND status <> 'withdrawn' RETURNING id`, [id, specId, actor])
  if (!rows[0]) throw Object.assign(new Error('Confirmation not found.'), { status: 404, expose: true })
  return rows[0]
}

/** After a source change, confirmations whose operation or target disappeared are flagged instead of silently kept. */
export async function flagConfirmationsForReview(query, definition) {
  const flagged = []
  for (const step of definition.steps) {
    if (step.status !== 'needs-review' || !step.confirmation?.id) continue
    const { rows } = await query(`UPDATE api_workflow_confirmations SET status = 'needs-review', review_reason = $2, updated_at = NOW() WHERE id = $1 AND status = 'active' RETURNING id`, [step.confirmation.id, step.reviewReason || 'Source changed.'])
    if (rows[0]) flagged.push(rows[0].id)
  }
  return flagged
}

/** Stores a new version only when the definition's meaning changed; returns the current version either way. */
export async function recordVersion(query, definition) {
  const hash = workflowHash(definition)
  const latest = (await query('SELECT version, source_hash, definition, breaking, created_at FROM api_workflow_versions WHERE spec_id = $1 ORDER BY version DESC LIMIT 1', [definition.specId])).rows[0]
  if (latest?.source_hash === hash) return { version: latest.version, createdAt: latest.created_at, breaking: latest.breaking, created: false }
  const { changes, breaking } = diffWorkflows(latest?.definition || null, definition)
  const version = (latest?.version || 0) + 1
  const stored = { ...definition, version, updatedAt: new Date().toISOString() }
  const { rows } = await query(
    `INSERT INTO api_workflow_versions (spec_id, version, source_hash, status, executable, breaking, changes, source_commit, definition)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb) ON CONFLICT (spec_id, version) DO NOTHING RETURNING version, created_at`,
    [definition.specId, version, hash, definition.status, definition.executable, breaking, JSON.stringify(changes), definition.basis?.commit || null, JSON.stringify(stored)],
  )
  if (!rows[0]) {
    const current = (await query('SELECT version, created_at, breaking FROM api_workflow_versions WHERE spec_id = $1 ORDER BY version DESC LIMIT 1', [definition.specId])).rows[0]
    return { version: current.version, createdAt: current.created_at, breaking: current.breaking, created: false }
  }
  return { version: rows[0].version, createdAt: rows[0].created_at, breaking, created: true, changes }
}

export async function listVersions(query, specId) {
  return (await query('SELECT version, status, executable, breaking, changes, source_commit, created_at FROM api_workflow_versions WHERE spec_id = $1 ORDER BY version DESC LIMIT 20', [specId])).rows
}

export async function latestVersion(query, specId) {
  return (await query('SELECT version, created_at, breaking FROM api_workflow_versions WHERE spec_id = $1 ORDER BY version DESC LIMIT 1', [specId])).rows[0] || null
}

// --- response field index (internal suggestions only) ---------------------------------------------------------------------

/** lower-cased field name -> operations whose success response documents it (top level and one level deep). */
export function buildFieldIndex(entries) {
  const index = new Map()
  for (const { apiId, spec } of entries) {
    if (!spec) continue
    for (const op of operationsOf(spec)) {
      if (DIAGNOSTIC.test(op.path)) continue
      for (const field of responseFields(spec, op)) {
        if (field.name.length < 4 || !LINKABLE_INPUT.test(field.name)) continue
        const key = field.name.toLowerCase()
        if (!index.has(key)) index.set(key, [])
        const list = index.get(key)
        if (list.length < 10 && !list.some((entry) => entry.apiId === apiId && entry.method === op.method && entry.path === op.path)) list.push({ apiId, method: op.method, path: op.path, outputPath: field.path })
      }
    }
  }
  return index
}
