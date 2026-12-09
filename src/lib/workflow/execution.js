// Guided multi-API execution: pure functions only (no React, no storage), so they can be tested with mock responses.
// Secrets (tokens, passwords, API keys) live only in the caller's in-memory state; nothing here persists anything.

const SENSITIVE_KEY = /^(authorization|password|passwd|pwd|secret|client[-_]?secret|api[-_]?key|x[-_]?api[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token|bearer|private[-_]?key|assertion|credential|ssn|card[-_]?number|cvv)$/i
const TOKEN_VALUE = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g
const MASK = '••••••••'
const MAX_DISPLAY_ARRAY = 20
export const IDEMPOTENT = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])

export const isSecretInput = (input) => Boolean(input?.secret) || SENSITIVE_KEY.test(String(input?.name || ''))

/** Reads a dot path ("data.access_token") from a parsed JSON response. */
export function getPath(value, path) {
  if (!path) return value
  return String(path).split('.').reduce((node, key) => (node == null ? undefined : node[key]), value)
}

function setPath(target, path, value) {
  const keys = String(path).split('.')
  let node = target
  keys.slice(0, -1).forEach((key) => {
    if (node[key] == null || typeof node[key] !== 'object') node[key] = {}
    node = node[key]
  })
  node[keys.at(-1)] = value
}

/** Redacts secrets for display: sensitive keys and JWT-looking strings anywhere in the value. */
export function sanitizeForDisplay(value, depth = 0) {
  if (depth > 12 || value == null) return value
  if (typeof value === 'string') return value.replace(TOKEN_VALUE, '<redacted-token>')
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_DISPLAY_ARRAY).map((child) => sanitizeForDisplay(child, depth + 1))
    return value.length > MAX_DISPLAY_ARRAY ? [...items, `… ${value.length - MAX_DISPLAY_ARRAY} more`] : items
  }
  if (typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, SENSITIVE_KEY.test(key) && child !== null && child !== '' ? '<redacted>' : sanitizeForDisplay(child, depth + 1)]))
}

const applyTemplate = (template, value) => String(template || '{value}').replace('{value}', String(value))

/**
 * Builds one step's request from user-entered values, earlier step outputs and the workflow's mappings.
 * values: { [input.key]: string } plus 'bodyJson' (raw JSON text for the whole body).
 * outputs: { [stepId]: { [outputKey]: value } } captured from earlier successful steps (kept in memory only).
 */
export function buildRequest({ step, operation, values = {}, outputs = {}, mappings = [], scheme = null }) {
  const missing = []
  const errors = []
  const pathValues = {}
  const query = {}
  const headers = {}
  let apiAuthorization = null
  let credentialHeader = null
  let credential = null
  let body
  const op = operation || step.operation
  if (!op) return { missing: ['operation'], errors: ['No operation is documented for this step.'] }

  const inputs = [...(step.role === 'call' ? op.inputs || [] : step.inputs || [])]
  if (op.method !== 'GET' && op.method !== 'HEAD' && (op.contentType || inputs.some((input) => input.in === 'body'))) {
    const raw = values.bodyJson
    if (raw != null && String(raw).trim()) {
      try {
        body = JSON.parse(raw)
      } catch {
        errors.push('The request body isn\'t valid JSON.')
      }
    } else body = {}
  }

  const incoming = mappings.filter((mapping) => mapping.to.step === step.id)
  const mapped = new Set(incoming.map((mapping) => `${mapping.to.in}:${mapping.to.name}`))
  for (const input of inputs) {
    if (input.in === 'manual') continue
    if (mapped.has(input.key)) continue
    const value = values[input.key]
    const empty = value == null || String(value) === ''
    if (empty) {
      if (input.required && !(input.in === 'body' && body && getPath(body, input.name) != null)) missing.push(input.name)
      continue
    }
    if (input.in === 'path') pathValues[input.name] = value
    else if (input.in === 'query') query[input.name] = value
    else if (input.in === 'header') headers[input.name] = value
    else if (input.in === 'body' && body && typeof body === 'object') setPath(body, input.name, input.type === 'number' || input.type === 'integer' ? Number(value) : input.type === 'boolean' ? value === 'true' || value === true : value)
  }

  for (const mapping of incoming) {
    const value = outputs[mapping.from.step]?.[mapping.from.output]
    if (value == null || value === '') { missing.push(`${mapping.to.name} (from an earlier step)`); continue }
    const applied = applyTemplate(mapping.template, value)
    const target = String(mapping.to.name)
    if (mapping.to.in === 'header') {
      if (target.toLowerCase() === 'authorization') apiAuthorization = applied
      else if (scheme?.type === 'apiKey' && scheme.headerName && target.toLowerCase() === String(scheme.headerName).toLowerCase()) { credentialHeader = target; credential = applied }
      else headers[target] = applied
    } else if (mapping.to.in === 'path') pathValues[target] = applied
    else if (mapping.to.in === 'query') query[target] = applied
    else if (mapping.to.in === 'body' && body && typeof body === 'object') setPath(body, target, applied)
  }

  // A step that needs its own token (an upstream API) takes it from a manual, masked input.
  const manualAuth = inputs.find((input) => input.key === 'manual:authorization')
  if (manualAuth) {
    const value = values[manualAuth.key]
    if (!value) missing.push(manualAuth.name)
    else apiAuthorization = /^bearer\s/i.test(value) ? value : `Bearer ${value}`
  }

  let path = op.path
  const mappedPath = new Set(incoming.filter((mapping) => mapping.to.in === 'path').map((mapping) => mapping.to.name))
  for (const name of (op.path.match(/\{([^}]+)\}/g) || []).map((part) => part.slice(1, -1))) {
    const value = pathValues[name]
    if (value == null || value === '') { if (!missing.includes(name) && !mappedPath.has(name)) missing.push(name); continue }
    path = path.replace(`{${name}}`, encodeURIComponent(String(value)))
  }
  return { method: op.method, path, query, headers, body, apiAuthorization, credentialHeader, credential, missing, errors }
}

function maskBody(value, depth = 0) {
  if (depth > 12 || value == null) return value
  if (typeof value === 'string') return value.replace(TOKEN_VALUE, MASK)
  if (typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((child) => maskBody(child, depth + 1))
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, SENSITIVE_KEY.test(key) && child != null && child !== '' ? MASK : maskBody(child, depth + 1)]))
}

/** What the user reviews before approving: every secret value is masked, nothing else is hidden. */
export function previewRequest(request, { secretHeaders = [] } = {}) {
  const search = Object.keys(request.query || {}).length ? `?${new URLSearchParams(request.query).toString()}` : ''
  const lines = [`${request.method} ${request.path}${search}`]
  if (request.apiAuthorization) {
    const [scheme, ...rest] = String(request.apiAuthorization).split(' ')
    lines.push(`Authorization: ${rest.length ? `${scheme} ${MASK}` : MASK}`)
  }
  if (request.credentialHeader) lines.push(`${request.credentialHeader}: ${MASK}`)
  for (const [name, value] of Object.entries(request.headers || {})) lines.push(`${name}: ${SENSITIVE_KEY.test(name) || secretHeaders.includes(name) ? MASK : value}`)
  if (request.body !== undefined) lines.push('', JSON.stringify(maskBody(request.body), null, 2))
  return lines.join('\n')
}

function parseBody(response) {
  if (!response.text) return null
  if (/json/i.test(response.contentType || '') || /^[[{]/.test(response.text.trim())) {
    try { return JSON.parse(response.text) } catch { return response.text }
  }
  return response.text
}

/** Pulls the step's declared outputs from a successful response. Raw values stay in memory; display is sanitized. */
export function extractOutputs(step, parsed) {
  const values = {}
  const missing = []
  for (const output of step.outputs || []) {
    const key = output.key || output.path
    if (!key || !output.path) continue
    const value = getPath(parsed, output.path)
    if (value == null || value === '') missing.push(output.path)
    else values[key] = value
  }
  return { values, missing }
}

/** When the token expires, from a documented expires_in (seconds); null when the response doesn't say. */
export function tokenExpiry(values, now = Date.now()) {
  const seconds = Number(values?.expires_in)
  return Number.isFinite(seconds) && seconds > 0 ? now + seconds * 1000 : null
}

/** Plain-language, secret-free explanation of a failed step. Never echoes tokens or credentials. */
export function explainFailure(status, parsed) {
  const detail = typeof parsed === 'object' && parsed ? [parsed.title, parsed.detail, parsed.message, parsed.error_description, parsed.error].find((value) => typeof value === 'string' && value.trim()) : null
  const safeDetail = detail ? String(detail).replace(TOKEN_VALUE, '<redacted-token>').slice(0, 300) : null
  const text = status === 401 ? 'The API rejected the credentials: the token is missing, invalid or expired. Get a new token and try again.'
    : status === 403 ? 'The credentials are valid but not allowed to call this operation (scope, role or client), or the Workbench blocked the call.'
      : status === 400 || status === 422 ? 'The API rejected the request values. Check the required fields and their format.'
        : status === 404 ? 'The API or record wasn\'t found. Check the path values.'
          : status === 409 ? 'The request conflicts with one already processed (for example a duplicate submission or reused idempotency key).'
            : status === 429 ? 'Too many calls. Wait a minute before trying again.'
              : status === 502 || status === 504 ? 'The Workbench couldn\'t reach the environment, or it timed out.'
                : status >= 500 ? 'The API failed while processing the request.'
                  : `The call returned status ${status}.`
  return safeDetail ? `${text} Details: ${safeDetail}` : text
}

/**
 * Runs exactly one approved step. `call` performs the HTTP request (the Workbench proxy in the app, a mock in tests).
 * Returns { ok, status, durationMs, display, outputs, missingOutputs, error }. Never retries.
 */
export async function runStep({ call, workflowId, step, operation, envId, request, signal }) {
  const op = operation || step.operation
  let response
  try {
    response = await call({ specId: step.apiId, envId, method: op.method, path: request.path, query: request.query, headers: request.headers, body: request.body, workflowId, stepId: step.id, apiAuthorization: request.apiAuthorization, credentialHeader: request.credentialHeader, credential: request.credential, signal })
  } catch (error) {
    if (error?.name === 'AbortError') return { ok: false, status: 0, cancelled: true, error: 'Cancelled before the API responded. The request may or may not have been processed.' }
    return { ok: false, status: 0, error: 'The request could not be sent. Check your connection and the Workbench server.' }
  }
  const parsed = parseBody(response)
  if (!response.ok) return { ok: false, status: response.status, durationMs: response.durationMs, display: sanitizeForDisplay(parsed), error: explainFailure(response.status, parsed) }
  const { values, missing } = extractOutputs(step, parsed)
  const needed = step.role === 'call' ? [] : missing
  return {
    ok: needed.length === 0,
    status: response.status,
    durationMs: response.durationMs,
    display: sanitizeForDisplay(parsed),
    outputs: values,
    missingOutputs: missing,
    error: needed.length ? `The response didn't contain ${needed.join(', ')}, which the next step needs.` : null,
  }
}
