// Offline checks for the workflow definition (no server, no database). Run: node scripts/test-workflows.mjs
import { buildIntegrationGuide } from '../backend/integrationGuide.js'
import { buildFieldIndex, buildWorkflow, diffWorkflows, saveConfirmation, workflowHash } from '../backend/workflows.js'

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const bearer = { Bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } }
const devEnv = { id: 'env-dev', name: 'Development', tier: 'development' }
const prodEnv = { id: 'env-prod', name: 'Production', tier: 'production' }

const authSpec = {
  openapi: '3.0.1',
  paths: {
    '/oauth/token': {
      post: {
        security: [],
        requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['client_id', 'client_secret'], properties: { client_id: { type: 'string' }, client_secret: { type: 'string' }, grant_type: { type: 'string' } } } } } },
        responses: { 200: { description: 'Token', content: { 'application/json': { schema: { type: 'object', properties: { access_token: { type: 'string' }, expires_in: { type: 'integer' }, token_type: { type: 'string' } } } } } } },
      },
    },
  },
}
const submissionSpec = {
  openapi: '3.0.1',
  components: { securitySchemes: bearer },
  paths: { '/submissions': { post: { security: [{ Bearer: [] }], responses: { 201: { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { submissionId: { type: 'string' }, status: { type: 'string' } } } } } } } } } },
}
const quoteSpec = {
  openapi: '3.0.1',
  components: { securitySchemes: bearer },
  paths: {
    '/quotes/{submissionId}': {
      post: {
        summary: 'Create a quote',
        security: [{ Bearer: [] }],
        parameters: [{ name: 'submissionId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'Idempotency-Key', in: 'header', required: true }],
        requestBody: { content: { 'application/json': { schema: { type: 'object', required: ['premium'], properties: { premium: { type: 'number' } }, example: { premium: 100 } } } } },
        responses: { 201: { description: 'Created', content: { 'application/json': { schema: { type: 'object', properties: { quoteId: { type: 'string' } } } } } }, 401: { description: 'Unauthorized' }, 409: { description: 'Duplicate' } },
      },
    },
    '/quotes/health': { get: { security: [], responses: { 200: { description: 'OK' } } } },
  },
}

const quote = { id: 'quote-api', name: 'Quote API', path: '/quotes/{submissionId}', desc: 'Creates quotes', tryEnvironments: [devEnv, prodEnv] }
const authApi = { id: 'auth-api', name: 'Identity Auth API', tryEnvironments: [devEnv] }
const submission = { id: 'submission-api', name: 'Submission API', tryEnvironments: [devEnv] }
const all = [quote, authApi, submission]
const docs = [{ path: '/README.md', commit: 'abc1234', content: '- Callers authenticate with a JWT; the Identity Auth API is mentioned in our security notes.' }]

function make({ apis = all, confirmations = [], related = new Map([['auth-api', authSpec], ['submission-api', submissionSpec]]), external = false, fieldIndex = null, item = quote, spec = quoteSpec, documents = docs } = {}) {
  const guide = buildIntegrationGuide({ item, spec, origin: 'official', apis, documents: external ? [] : documents, external })
  return buildWorkflow({ guide, item, spec, apis, confirmations, related, fieldIndex, external })
}
const conf = (fields) => ({ id: 1, status: 'active', confirmed_by: 'admin@coactionspecialty.com', confirmed_at: '2026-12-03T10:00:00Z', note: 'Confirmed with owner', ...fields })

// Phase 1 — detection, verification states, executability
const unverified = make()
check('mentioned issuer is inferred, not verified', unverified.steps[0].role === 'token' && unverified.steps[0].status === 'inferred', JSON.stringify(unverified.steps[0]))
check('inferred dependency is never executable', !unverified.executable && unverified.status === 'partial' && unverified.blockers.some((text) => /isn't clearly documented/.test(text)), JSON.stringify(unverified.blockers))
check('token-looking operation on the mentioned API offered as a suggestion', unverified.inferred.some((entry) => entry.kind === 'token-issuer' && entry.apiId === 'auth-api' && entry.candidates[0]?.outputPath === 'access_token'), JSON.stringify(unverified.inferred))
check('bearer mapping to Authorization header is described', unverified.mappings[0].to.name === 'Authorization' && unverified.mappings[0].template === 'Bearer {value}' && unverified.mappings[0].status === 'inferred')
check('call step lists required inputs and documented outputs', unverified.steps.at(-1).inputs.some((input) => input.key === 'path:submissionId' && input.required) && unverified.steps.at(-1).inputs.some((input) => input.key === 'header:Idempotency-Key') && unverified.steps.at(-1).outputs.some((output) => output.path === 'quoteId'))
check('troubleshooting marks documented errors', unverified.troubleshooting.some((tip) => tip.status === 401 && tip.documented) && unverified.troubleshooting.some((tip) => tip.status === 409 && tip.documented))

const manual = make({ confirmations: [conf({ kind: 'token-manual' })] })
check('manual token confirmation makes the workflow executable', manual.executable && manual.status === 'verified' && manual.steps[0].mode === 'manual' && manual.steps[0].inputs[0].secret, JSON.stringify(manual.blockers))
check('production environments are excluded', manual.steps.at(-1).environments.every((env) => env.tier !== 'production') && manual.steps.at(-1).environments.length === 1)
const noEnv = make({ apis: [{ ...quote, tryEnvironments: [prodEnv] }, authApi, submission], confirmations: [conf({ kind: 'token-manual' })] })
check('no non-production environment blocks execution', !noEnv.executable && noEnv.blockers.some((text) => /non-production environment/.test(text)), JSON.stringify(noEnv.blockers))

const issuer = make({ confirmations: [conf({ kind: 'token-issuer', related_spec_id: 'auth-api', related_method: 'POST', related_path: '/oauth/token', output_path: 'access_token' })] })
const tokenStep = issuer.steps[0]
check('confirmed issuer becomes an executable token step', issuer.executable && tokenStep.status === 'confirmed' && tokenStep.apiId === 'auth-api' && tokenStep.operation.method === 'POST', JSON.stringify(issuer.blockers))
check('token step outputs access_token and expires_in', tokenStep.outputs.some((output) => output.key === 'access_token' && output.path === 'access_token' && output.secret) && tokenStep.outputs.some((output) => output.key === 'expires_in'))
check('credential inputs are marked secret', tokenStep.inputs.find((input) => input.name === 'client_secret')?.secret === true && tokenStep.inputs.find((input) => input.name === 'client_id')?.secret === false)

// Only external callers can lack access to an API; they never receive repository documents.
const restricted = make({ external: true, apis: [quote, submission], confirmations: [conf({ kind: 'token-issuer', related_spec_id: 'auth-api', related_method: 'POST', related_path: '/oauth/token', output_path: 'access_token' })] })
const restrictedText = JSON.stringify(restricted)
check('unauthorized dependency is blocked with a generic message', !restricted.executable && restricted.steps[0].status === 'restricted' && /isn't available to you/.test(restricted.steps[0].explanation))
check('unauthorized dependency name and operation are not revealed', !restrictedText.includes('auth-api') && !restrictedText.includes('Identity Auth') && !restrictedText.includes('/oauth/token'))

const upstream = make({ confirmations: [conf({ kind: 'token-manual' }), conf({ id: 2, kind: 'upstream', related_spec_id: 'submission-api', related_method: 'POST', related_path: '/submissions', output_path: 'submissionId', target_in: 'path', target_name: 'submissionId' })] })
check('upstream step is ordered before the call', upstream.steps.map((step) => step.role).join('>') === 'token>upstream>call', upstream.steps.map((step) => step.role).join('>'))
check('upstream output maps to the call input', upstream.mappings.some((mapping) => mapping.from.step === 'upstream-2' && mapping.to.in === 'path' && mapping.to.name === 'submissionId' && mapping.status === 'verified'))
check('secured upstream step asks for its own token', upstream.steps[1].inputs[0].in === 'manual' && upstream.steps[1].inputs[0].secret)
check('multi-API workflow is executable when every step is verified', upstream.executable && upstream.apis.length === 2, JSON.stringify(upstream.blockers))

const moved = make({ related: new Map([['submission-api', { ...submissionSpec, paths: {} }]]), confirmations: [conf({ kind: 'token-manual' }), conf({ id: 2, kind: 'upstream', related_spec_id: 'submission-api', related_method: 'POST', related_path: '/submissions', output_path: 'submissionId', target_in: 'path', target_name: 'submissionId' })] })
check('removed operation puts a confirmed dependency into review', moved.steps[1].status === 'needs-review' && !moved.executable && /no longer/.test(moved.steps[1].reviewReason), JSON.stringify(moved.steps[1]))

const index = buildFieldIndex([{ apiId: 'submission-api', spec: submissionSpec }, { apiId: 'quote-api', spec: quoteSpec }])
const suggested = make({ fieldIndex: index, confirmations: [conf({ kind: 'token-manual' })] })
check('input/output relationship suggested from another API response', suggested.inferred.some((entry) => entry.kind === 'upstream' && entry.input.name === 'submissionId' && entry.candidates[0].apiId === 'submission-api'), JSON.stringify(suggested.inferred))
check('suggestions do not block a verified workflow', suggested.executable)

const external = make({ external: true, fieldIndex: index, confirmations: [conf({ kind: 'token-manual' })] })
check('external definition has no suggestions, confirmers or repository references', !external.inferred.length && !JSON.stringify(external).includes('admin@coactionspecialty.com') && !JSON.stringify(external).includes('README'), JSON.stringify(external.references))

// Versioning
check('hash ignores environment availability', workflowHash(manual) === workflowHash(noEnv))
check('hash changes when a dependency is confirmed', workflowHash(unverified) !== workflowHash(issuer))
const removedOp = make({ spec: { ...quoteSpec, paths: { '/quotes/{submissionId}': quoteSpec.paths['/quotes/{submissionId}'] } }, confirmations: [conf({ kind: 'token-manual' })] })
check('removing an operation is a breaking change', diffWorkflows(manual, removedOp).breaking && diffWorkflows(manual, removedOp).changes.some((line) => /Operation removed/.test(line)))
check('confirming a dependency is not breaking', !diffWorkflows(unverified, issuer).breaking)
check('first version is labelled initial', diffWorkflows(null, manual).changes[0] === 'Initial workflow definition.')

// Confirmation validation (runs before any database write)
const neverQuery = () => { throw new Error('database should not be touched') }
const rejects = async (body, message) => {
  try {
    await saveConfirmation(neverQuery, { specId: 'quote-api', body, actor: 'admin', callSpec: quoteSpec, relatedSpec: authSpec, visibleIds: new Set(['quote-api', 'auth-api']) })
    return false
  } catch (error) {
    return error.status === 400 && message.test(error.message)
  }
}
check('confirmation rejects an API the caller cannot see', await rejects({ kind: 'token-issuer', relatedSpecId: 'secret-api', method: 'POST', path: '/oauth/token', outputPath: 'access_token' }, /can see/))
check('confirmation rejects an operation not in the definition', await rejects({ kind: 'token-issuer', relatedSpecId: 'auth-api', method: 'POST', path: '/made-up', outputPath: 'access_token' }, /operation/))
check('confirmation rejects a malformed output path', await rejects({ kind: 'token-issuer', relatedSpecId: 'auth-api', method: 'POST', path: '/oauth/token', outputPath: 'access token; drop' }, /response field/))
check('upstream confirmation rejects an unknown target input', await rejects({ kind: 'upstream', relatedSpecId: 'auth-api', method: 'POST', path: '/oauth/token', outputPath: 'access_token', targetIn: 'path', targetName: 'nope' }, /input/))

// Phase 4 — API Assistant answers from the workflow definition (structured retrieval, no AI service)
const { answerQuestion } = await import('../backend/assistant.js')
const catalogApis = [{ ...quote, domain: 'Underwriting' }, { ...authApi, domain: 'Platform' }, { ...submission, domain: 'Underwriting' }]
const ask = (question, definitionFor, { level = 'internal', focus = 'quote-api', apis = catalogApis } = {}) => answerQuestion({ question, context: { specId: focus } }, { apis, level, loadWorkflow: async (item) => definitionFor(item) })
const full = () => upstream
const authAnswer = await ask('How do I authenticate this API?', () => issuer)
check('assistant: authentication answer uses the definition', /bearer token/i.test(authAnswer.answer) && /Identity Auth API: POST \/oauth\/token/.test(authAnswer.answer) && authAnswer.links.some((link) => link.label === 'Read Integration Guide'), authAnswer.answer)
const issuerAnswer = await ask('Which API generates the Bearer token?', () => issuer)
check('assistant: token issuer identified', /comes from Identity Auth API/.test(issuerAnswer.answer) && /access_token/.test(issuerAnswer.answer), issuerAnswer.answer)
const beforeAnswer = await ask('What APIs must I call before this API?', full)
check('assistant: prerequisites listed in order', /1\. Existing access token/.test(beforeAnswer.answer) && /2\. Submission API/.test(beforeAnswer.answer), beforeAnswer.answer)
const integrate = await ask('How do I integrate Quote API?', full)
check('assistant: complete workflow with all action links', integrate.answer.includes('To integrate Quote API') && ['Read Integration Guide', 'Start Walkthrough', 'Watch Tutorial', 'Swagger', 'Start Guided Execution'].every((label) => integrate.links.some((link) => link.label === label)), JSON.stringify(integrate.links))
check('assistant: guided execution link only opens the review screen', integrate.links.find((link) => link.label === 'Start Guided Execution').to.endsWith('&guide=execute'))
const partialAnswer = await ask('Show me the complete integration workflow', () => unverified)
check('assistant: no guided execution link for an unverified workflow', !partialAnswer.links.some((link) => link.label === 'Start Guided Execution') && /isn't available/.test(partialAnswer.answer), partialAnswer.answer)
const fieldsAnswer = await ask('What fields are required at each step?', () => issuer)
check('assistant: required fields per step, secrets flagged', /client_secret \(body, secret\)/.test(fieldsAnswer.answer) && /Authorization \(from step 1\)/.test(fieldsAnswer.answer), fieldsAnswer.answer)
const errorAnswer = await ask('Why am I receiving an authentication error?', () => issuer)
check('assistant: authentication error troubleshooting', /^401:/.test(errorAnswer.answer) && /403:/.test(errorAnswer.answer), errorAnswer.answer)
const passAnswer = await ask('How do I pass the response from one API to another?', full)
check('assistant: output-to-input mappings explained', /Submission API submissionId → Quote API submissionId \(path\)/.test(passAnswer.answer) && /access token → Quote API Authorization \(header\)/.test(passAnswer.answer), passAnswer.answer)
const factual = await ask('What are the required request fields?', full)
check('assistant: plain factual questions keep their existing intent', !factual.provenance?.label?.startsWith('Integration workflow'), JSON.stringify(factual.provenance))
const externalAnswer = await ask('Which API generates the Bearer token?', () => restricted, { level: 'external', apis: [quote, submission] })
check('assistant: unauthorized dependency stays generic for external users', /isn't available to you/.test(externalAnswer.answer) && !JSON.stringify(externalAnswer).includes('Identity Auth') && !JSON.stringify(externalAnswer).includes('oauth'), externalAnswer.answer)
const noSubject = await answerQuestion({ question: 'How do I integrate this?' }, { apis: catalogApis, loadWorkflow: async () => manual })
check('assistant: asks which API when none is selected', /Which API do you mean/.test(noSubject.answer))

// Versioned mention ("Security API V2") vs the catalog's Security API (v1.0): a suggestion, never an automatic link.
const securityApi = { id: 'pro-sight-core-api-security', name: 'ProSight.CoreAPI.Security', version: '1.0', tryEnvironments: [] }
const securitySpec = { openapi: '3.0.1', paths: { '/v{api-version}/security/createtoken': { post: { responses: { 200: { description: 'OK' } } } }, '/v{api-version}/security/trustedtoken': { get: { responses: { 200: { description: 'OK' } } } }, '/v{api-version}/security/isvalid': { post: { responses: { 200: { description: 'OK' } } } } } }
const securityDocs = [{ path: '/README.md', commit: '4bc271c', content: '- Existing Security API V2 is used without modification. requestClientId is not matched to a JWT request-client claim. That trust binding is deferred to Security API 2.1.' }]
const withSecurity = make({ apis: [...all, securityApi], documents: securityDocs, related: new Map([['pro-sight-core-api-security', securitySpec]]) })
const securityGap = buildIntegrationGuide({ item: quote, spec: quoteSpec, origin: 'official', apis: [...all, securityApi], documents: securityDocs }).gaps.find((gap) => gap.id === 'mention-Security API V2')
check('version-mismatched catalog API is named as a candidate, not linked', withSecurity.steps[0].status === 'inferred' && /catalog has Security API \(version 1\.0\)/.test(withSecurity.steps[0].explanation) && !withSecurity.steps[0].apiId, withSecurity.steps[0].explanation)
check('candidate token operations offered as suggestions (createtoken, trustedtoken)', withSecurity.inferred.some((entry) => entry.apiId === 'pro-sight-core-api-security' && entry.candidates.map((op) => op.path).join(',') === '/v{api-version}/security/createtoken,/v{api-version}/security/trustedtoken' && /Security API V2/.test(entry.reason)), JSON.stringify(withSecurity.inferred))
check('gap explains the version difference', /versions differ/.test(securityGap?.message || ''), securityGap?.message)
check('candidate stays non-executable until confirmed', !withSecurity.executable)

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
