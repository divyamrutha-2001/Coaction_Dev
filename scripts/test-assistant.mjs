// Offline checks for the API Assistant answer engine (no server, no database). Run: node scripts/test-assistant.mjs
import { answerQuestion, starterQuestions } from '../backend/assistant.js'

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const quoteSpec = {
  openapi: '3.0.3',
  info: { title: 'Quote API' },
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
    schemas: {
      QuoteRequest: { type: 'object', required: ['submissionId', 'insured'], properties: { submissionId: { type: 'string' }, insured: { $ref: '#/components/schemas/Insured' }, notes: { type: 'string' } } },
      Insured: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, fein: { type: 'string' } } },
    },
  },
  security: [{ bearer: [] }],
  paths: {
    '/quotes': {
      post: {
        summary: 'Create a quote',
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/QuoteRequest' } } } },
        responses: { 201: { description: 'Quote created' }, 400: { description: 'Invalid request' }, 401: { description: 'Unauthorized' } },
      },
    },
    '/quotes/{quoteId}': {
      parameters: [{ name: 'quoteId', in: 'path', required: true, schema: { type: 'string' } }],
      get: { summary: 'Get a quote', responses: { 200: { description: 'OK' }, 404: { description: 'Not found' } } },
    },
  },
}

const catalog = [
  { id: 'quote-api', name: 'Quote API', desc: 'Prices a submission.', domain: 'Underwriting & Submissions', owner: 'UW Team', version: 'v1', lifecycle: 'Production', tags: ['Quote'], endpoint: 'POST /quotes', contract: 'official', tryEnvironments: [{ id: 'e1', name: 'QA', tier: 'qa' }] },
  { id: 'claim-status-api', name: 'Claim Status API', desc: 'Returns a claim status. Send the request with a claim id.', domain: 'Claims Management', tags: ['Claims'], endpoint: 'GET /claims/{id}', contract: 'official', tryEnvironments: [], schema: { request: [{ name: 'request', required: true }] } },
  { id: 'billing', name: 'Billing', desc: '', domain: 'Finance & Billing', tags: [], endpoint: 'GET /billing/health', contract: 'unreviewed', tryEnvironments: [], discovery: { kind: 'draft', repository: 'EA_Fin', commit: 'abc1234def', generated: { valid: false }, endpoints: [{ method: 'GET', path: '/billing/health' }, { method: 'POST', path: '/billing/push' }] } },
]
const secret = { id: 'secret-internal-api', name: 'Secret Internal API', domain: 'Claims Management', desc: 'Not granted.' }

const loadSpec = async (item) => (item.id === 'quote-api' ? { spec: quoteSpec, origin: 'official' } : null)
const loadEnvironments = async (item) => (item.id === 'quote-api'
  ? [{ id: 'e1', name: 'QA', tier: 'qa', verification_status: 'reachable', approved: true, enabled: true, external_allowed: false }, { id: 'e2', name: 'Dev', tier: 'development', verification_status: 'unreachable', approved: false, enabled: false, external_allowed: false }]
  : [])
const ask = (question, specId, extra = {}) => answerQuestion({ question, context: specId ? { specId } : {} }, { apis: catalog, level: 'internal', loadSpec, loadEnvironments, ...extra })

const count = await ask('How many APIs are available?')
check('count: total and domains', /holds 3 APIs across 3 domains/.test(count.answer), count.answer)

const claims = await ask('Which APIs belong to Claims?')
check('category: partial domain name resolves', /1 API belongs to Claims Management/.test(claims.answer) && claims.sources[0]?.id === 'claim-status-api', claims.answer)

const fields = await ask('What are the required request fields?', 'quote-api')
check('fields: uses the selected API', fields.context?.specId === 'quote-api' && fields.context.fromSelection, JSON.stringify(fields.context))
check('fields: resolves $ref and nested required', /submissionId \(string\)/.test(fields.answer) && /insured\.name/.test(fields.answer) && /quoteId \(string, path\)/.test(fields.answer) && !/notes/.test(fields.answer), fields.answer)
check('fields: generic words do not pull focus to another API', fields.sources[0].id === 'quote-api')

const endpoints = await ask('What endpoints are available?', 'quote-api')
check('endpoints: lists every operation', /2 endpoints/.test(endpoints.answer) && /POST \/quotes — Create a quote/.test(endpoints.answer) && /GET \/quotes\/\{quoteId\}/.test(endpoints.answer), endpoints.answer)

const responses = await ask('What responses and status codes are documented for GET /quotes/{quoteId}?', 'quote-api')
check('responses: narrowed to the named operation', /404 — Not found/.test(responses.answer) && !/201/.test(responses.answer), responses.answer)

const env = await ask('Is it available in a configured environment?', 'quote-api')
check('environment: internal sees configured environments with reasons', /QA \(qa\) — ready for Try it out/.test(env.answer) && /Dev \(development\) — not usable — not approved/.test(env.answer), env.answer)
const extEnv = await ask('Is it available in production?', 'quote-api', { level: 'external' })
check('environment: external only sees approved environments', /not available in a production environment approved for your organization/.test(extEnv.answer) && !/Dev/.test(extEnv.answer), extEnv.answer)

const named = await ask('What does Claim Status API do?', 'quote-api')
check('explicit API name overrides the selection', named.sources[0].id === 'claim-status-api' && !named.context.fromSelection)

const describe = await ask('What does it do?', 'quote-api')
check('describe: official provenance and auth', describe.provenance?.tone === 'success' && /Authentication: bearer \(http bearer\)/.test(describe.answer), JSON.stringify(describe.provenance))
check('links: details, documentation and swagger', ['tab=Overview', 'tab=Document', 'tryit=1'].every((part) => describe.links.some((link) => link.to.includes(part))), JSON.stringify(describe.links))

const draft = await ask('What endpoints are available?', 'billing')
check('missing spec: says so and uses discovered endpoints', /No OpenAPI definition is available for Billing/.test(draft.answer) && /POST \/billing\/push/.test(draft.answer) && draft.provenance.label === 'No OpenAPI definition available', draft.answer)
const draftFields = await ask('What are the required request fields?', 'billing')
check('missing spec: required fields reported unknown', /required request fields are unknown/.test(draftFields.answer), draftFields.answer)
check('missing spec: no Swagger link', !draftFields.links.some((link) => link.label === 'Swagger'))

const leak = await ask('What does it do?', secret.id)
check('unauthorized context is ignored', !leak.context && !JSON.stringify(leak).includes('Secret Internal'), leak.answer)
const leakNamed = await ask('What does Secret Internal API do?')
check('unauthorized API name is not resolved', !JSON.stringify(leakNamed).includes('secret-internal-api'), leakNamed.answer)

const starters = starterQuestions(catalog, catalog[0])
check('starters follow the selected API', starters[0] === 'What does Quote API do?' && starters.length === 5, JSON.stringify(starters))
const schemaStarters = starterQuestions(catalog, catalog[0], { tab: 'Schema' })
check('starters follow the current tab', schemaStarters[0] === 'What are the required request fields?' && !schemaStarters.includes('Is it available in a configured environment?'), JSON.stringify(schemaStarters))
const exampleStarters = starterQuestions(catalog, catalog[0], { tab: 'Examples' })
const sample = await ask(exampleStarters[0], 'quote-api')
check('Examples-tab suggestion is a supported question', exampleStarters[0] === 'Show an example payload' && /no stored example payload/.test(sample.answer), sample.answer)

const prefilled = await Promise.all(['What does Claim Status API', 'Required fields for Quote API', 'Environments for Quote API'].map((q) => ask(q)))
check('completed quick-action questions resolve the named API', prefilled[0].sources[0]?.id === 'claim-status-api' && /submissionId/.test(prefilled[1].answer) && /QA \(qa\)/.test(prefilled[2].answer), prefilled.map((r) => r.answer.slice(0, 60)).join(' | '))

const complex = await ask('How do I integrate Quote API with billing reconciliation?')
check('complex question is not answered with an unrelated fact', complex.unsupported && /No AI service is configured/.test(complex.answer) && complex.sources.some((s) => s.id === 'quote-api') && !complex.provenance, complex.answer)
const howToFields = await ask('How do I find the required fields?', 'quote-api')
check('factual how-to question still answers from the spec', !howToFields.unsupported && /submissionId/.test(howToFields.answer), howToFields.answer)

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
