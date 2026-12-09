// Guided execution and learning content against mock API responses (no server, no network, no real API calls).
// Run: node scripts/test-guided-execution.mjs
import { buildIntegrationGuide } from '../backend/integrationGuide.js'
import { buildWorkflow } from '../backend/workflows.js'
import { buildRequest, explainFailure, previewRequest, runStep, sanitizeForDisplay, tokenExpiry, IDEMPOTENT } from '../src/lib/workflow/execution.js'
import { buildScenes, buildSlides, curlExample, httpExample } from '../src/lib/workflow/slides.js'

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const bearer = { Bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }
const devEnv = { id: 'env-dev', name: 'Development', tier: 'development' }
const authSpec = { openapi: '3.0.1', paths: { '/oauth/token': { post: { security: [], requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['client_id', 'client_secret'], properties: { client_id: { type: 'string' }, client_secret: { type: 'string' } } } } } }, responses: { 200: { description: 'Token', content: { 'application/json': { schema: { type: 'object', properties: { access_token: { type: 'string' }, expires_in: { type: 'integer' } } } } } } } } } } }
const submissionSpec = { openapi: '3.0.1', components: { securitySchemes: bearer }, paths: { '/submissions': { post: { security: [{ Bearer: [] }], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { insured: { type: 'string' } } } } } }, responses: { 201: { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { submissionId: { type: 'string' } } } } } } } } } } }
const quoteSpec = { openapi: '3.0.1', components: { securitySchemes: bearer }, paths: { '/quotes/{submissionId}': { post: { summary: 'Create a quote', security: [{ Bearer: [] }], parameters: [{ name: 'submissionId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'Idempotency-Key', in: 'header', required: true }], requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['premium'], properties: { premium: { type: 'number' } }, example: { premium: 100 } } } } }, responses: { 201: { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { quoteId: { type: 'string' } } } } } } } } } } }
const quote = { id: 'quote-api', name: 'Quote API', path: '/quotes/{submissionId}', desc: 'Creates quotes', tryEnvironments: [devEnv] }
const apis = [quote, { id: 'auth-api', name: 'Auth API', tryEnvironments: [devEnv] }, { id: 'submission-api', name: 'Submission API', tryEnvironments: [devEnv] }]
const guide = buildIntegrationGuide({ item: quote, spec: quoteSpec, origin: 'official', apis })
const definition = buildWorkflow({
  guide, item: quote, spec: quoteSpec, apis,
  related: new Map([['auth-api', authSpec], ['submission-api', submissionSpec]]),
  confirmations: [
    { id: 1, kind: 'token-issuer', status: 'active', related_spec_id: 'auth-api', related_method: 'POST', related_path: '/oauth/token', output_path: 'access_token', confirmed_by: 'admin' },
    { id: 2, kind: 'upstream', status: 'active', related_spec_id: 'submission-api', related_method: 'POST', related_path: '/submissions', output_path: 'submissionId', target_in: 'path', target_name: 'submissionId', confirmed_by: 'admin' },
  ],
})
const [tokenStep, upstreamStep, callStep] = definition.steps
check('fixture workflow is executable with three steps', definition.executable && definition.steps.length === 3, JSON.stringify(definition.blockers))

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0LXVzZXIifQ.c2lnbmF0dXJlLXZhbHVl'
const calls = []
const mock = (responses) => async (request) => {
  calls.push(request)
  const next = responses.shift()
  if (next instanceof Error) throw next
  return { contentType: 'application/json', durationMs: 12, ...next, text: typeof next.text === 'string' ? next.text : JSON.stringify(next.body) }
}

// Step 1: token
const tokenValues = { 'body:client_id': 'workbench-qa', 'body:client_secret': 's3cr3t-value' }
const tokenRequest = buildRequest({ step: tokenStep, values: tokenValues, mappings: definition.mappings })
check('token request carries the entered credentials', tokenRequest.body.client_id === 'workbench-qa' && tokenRequest.body.client_secret === 's3cr3t-value' && !tokenRequest.missing.length, JSON.stringify(tokenRequest))
const tokenPreview = previewRequest(tokenRequest)
check('request preview masks secrets', !tokenPreview.includes('s3cr3t-value') && tokenPreview.includes('workbench-qa'), tokenPreview)
check('missing required credential is reported before sending', buildRequest({ step: tokenStep, values: { 'body:client_id': 'x' }, mappings: definition.mappings }).missing.includes('client_secret'))
const tokenResult = await runStep({ call: mock([{ ok: true, status: 200, body: { access_token: JWT, expires_in: 900, refresh_token: 'r-123' } }]), workflowId: definition.id, step: tokenStep, envId: 'env-dev', request: tokenRequest })
check('access token extracted from the response', tokenResult.ok && tokenResult.outputs.access_token === JWT && tokenResult.outputs.expires_in === 900, JSON.stringify(tokenResult))
check('displayed response redacts the token and refresh token', !JSON.stringify(tokenResult.display).includes(JWT) && !JSON.stringify(tokenResult.display).includes('r-123'), JSON.stringify(tokenResult.display))
check('call carries workflow and step identifiers for server-side checks', calls[0].workflowId === 'wf-quote-api' && calls[0].stepId === 'token' && calls[0].specId === 'auth-api')
const expiresAt = tokenExpiry(tokenResult.outputs, 1000)
check('token expiry derived from expires_in', expiresAt === 1000 + 900 * 1000)

// Step 2: upstream with its own token, output feeds step 3
const outputs = { token: tokenResult.outputs }
const upstreamRequest = buildRequest({ step: upstreamStep, values: { 'manual:authorization': 'manual-upstream-token', bodyJson: '{"insured":"Acme"}' }, outputs, mappings: definition.mappings })
check('upstream step uses its own masked token', upstreamRequest.apiAuthorization === 'Bearer manual-upstream-token' && !previewRequest(upstreamRequest).includes('manual-upstream-token'))
const upstreamResult = await runStep({ call: mock([{ ok: true, status: 201, body: { submissionId: 'SUB-42' } }]), workflowId: definition.id, step: upstreamStep, envId: 'env-dev', request: upstreamRequest })
outputs[upstreamStep.id] = upstreamResult.outputs
check('upstream output captured for the next step', upstreamResult.outputs.value === 'SUB-42')

// Step 3: dependent API gets the token and the submission id
const callRequest = buildRequest({ step: callStep, operation: callStep.operation, values: { 'header:Idempotency-Key': 'idem-1', bodyJson: '{"premium":250}' }, outputs, mappings: definition.mappings })
check('access token propagated to the Authorization header', callRequest.apiAuthorization === `Bearer ${JWT}`)
check('submission id mapped into the path', callRequest.path === '/quotes/SUB-42', callRequest.path)
check('dependent request preview masks the token', !previewRequest(callRequest).includes(JWT) && previewRequest(callRequest).includes('Bearer ••••••••'))
check('missing earlier output blocks the dependent step', buildRequest({ step: callStep, operation: callStep.operation, values: { 'header:Idempotency-Key': 'x', bodyJson: '{"premium":1}' }, outputs: {}, mappings: definition.mappings }).missing.length === 2)
check('invalid JSON body is reported', buildRequest({ step: callStep, operation: callStep.operation, values: { bodyJson: '{oops' }, outputs, mappings: definition.mappings }).errors.length === 1)

// Failures, cancellation, no retries
calls.length = 0
const unauthorized = await runStep({ call: mock([{ ok: false, status: 401, body: { title: 'Unauthorized', detail: `token ${JWT} expired` } }]), workflowId: definition.id, step: callStep, envId: 'env-dev', request: callRequest })
check('401 explained without echoing the token', !unauthorized.ok && /expired/.test(unauthorized.error) && !unauthorized.error.includes(JWT), unauthorized.error)
check('a failed step is sent exactly once (no automatic retry)', calls.length === 1)
const abort = Object.assign(new Error('aborted'), { name: 'AbortError' })
const cancelled = await runStep({ call: mock([abort]), workflowId: definition.id, step: callStep, envId: 'env-dev', request: callRequest })
check('cancellation is reported, not treated as success', cancelled.cancelled && !cancelled.ok)
const noToken = await runStep({ call: mock([{ ok: true, status: 200, body: { token_type: 'bearer' } }]), workflowId: definition.id, step: tokenStep, envId: 'env-dev', request: tokenRequest })
check('token step without the documented token field fails the workflow', !noToken.ok && /access_token/.test(noToken.error), JSON.stringify(noToken))
check('POST is not idempotent (no retry button); GET is', !IDEMPOTENT.has('POST') && IDEMPOTENT.has('GET'))
check('502 explained as an environment problem', /environment/.test(explainFailure(502, null)))
check('nested secrets redacted for display', JSON.stringify(sanitizeForDisplay({ data: { password: 'p', items: [{ api_key: 'k' }] } })) === '{"data":{"password":"<redacted>","items":[{"api_key":"<redacted>"}]}}')

// Learning content from the same definition
const slides = buildSlides(definition)
const kinds = slides.map((slide) => slide.kind)
check('walkthrough covers open, token, pass, upstream, swagger, prepare and summary', ['intro', 'open', 'token', 'pass', 'upstream', 'swagger', 'prepare', 'summary'].every((kind) => kinds.includes(kind)), kinds.join(','))
const example = httpExample(definition, callStep)
check('request example uses placeholders and mapped-value hints', example.includes('Authorization: Bearer <access-token>') && example.includes('<submissionId from step 2>') && example.includes('"premium": 100'), example)
check('token request example never contains values', httpExample(definition, tokenStep).includes('<client_secret>'))
check('curl snippet uses an environment placeholder', curlExample(definition, callStep).startsWith('curl -X POST "<environment-base-url>/quotes/'))
const scenes = buildScenes(definition)
check('tutorial scenes have captions and bounded durations', scenes.length === slides.length && scenes.every((scene) => scene.caption.length > 10 && scene.durationMs >= 4500 && scene.durationMs <= 16000))
check('learning content contains no secrets', !JSON.stringify(slides).includes('s3cr3t') && !JSON.stringify(scenes).includes(JWT))

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
