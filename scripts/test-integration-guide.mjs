// Offline checks for the API Integration Guide (no server, no database). Run: node scripts/test-integration-guide.mjs
import { buildIntegrationGuide, pickDocuments, sanitize, scanDocuments } from '../backend/integrationGuide.js'

let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

const booking = { id: 'coaction-booking-api', name: 'Coaction.BookingApi', owner: 'Raja Sethuraman', path: '/v{version}/booking/bordereaux', discovery: { kind: 'draft', repository: 'BookingAPI', commit: '4bc271c0', generated: { commit: '4bc271c0' }, sync: { lastSyncAt: '2026-12-01T10:00:00Z' } } }
const partnerBooking = { id: 'coaction-partner-booking-api', name: 'Coaction.PartnerBookingApi', owner: 'Team', path: '/v{api-version}/partner/bordereaux', discovery: { kind: 'draft' } }
const partnerApi = { id: 'coaction-partner-api', name: 'Coaction.PartnerApi' }
const security = { id: 'pro-sight-core-api-security', name: 'ProSight.CoreAPI.Security' }
const billing = { id: 'billing', name: 'Billing' }
const catalog = [booking, partnerBooking, partnerApi, security, billing]

const bookingSpec = {
  openapi: '3.0.1',
  components: {
    securitySchemes: { Bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'JWT bearer authentication registered in source (AddJwtBearer, /src/Program.cs:36).' } },
    schemas: { Req: { type: 'object', required: ['requestMeta'], properties: { requestMeta: { type: 'object', properties: { clientRequestId: { type: 'string' } } }, accessToken: { type: 'string' } } } },
  },
  paths: {
    '/v{version}/booking/health/healthcheck': { get: { security: [], responses: { 200: { description: 'OK' } } } },
    '/v{version}/booking/bordereaux': {
      post: {
        summary: 'Submit bordereaux',
        security: [{ Bearer: [] }],
        parameters: [{ name: 'version', in: 'path', required: true }, { name: 'Idempotency-Key', in: 'header', required: true }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/Req' } } } },
        responses: { 202: { description: 'Accepted', content: { 'application/json': { schema: { type: 'object', properties: { correlationId: { type: 'string', format: 'uuid' } } } } } }, 400: { description: 'Bad Request' } },
      },
    },
    '/v{version}/booking/bordereaux/{correlationId}/status': { get: { security: [{ Bearer: [] }], responses: { 200: { description: 'OK' } } } },
  },
}

const bookingDocs = [
  { path: '/README.md', commit: '4bc271c', content: '- `GET /v1/booking/health/repocheck` - JWT required\n- Existing **Security API V2** is used **without modification**. `requestMeta.requestClientId` is not matched to a JWT request-client claim.\n- No PartnerAPI modifications.' },
  { path: '/docs/Architecture-Alignment.md', commit: '4bc271c', content: 'CoreAPI integration remains a typed client boundary. BookingAPI forwards bearer/correlation context to CoreAPI and treats timeouts as unknown.' },
]
const sample = { method: 'POST', path: '/v1/booking/bordereaux', body: { requestMeta: { clientRequestId: 'abc' }, access_token: 'should-not-show', note: 'Bearer abc.def.ghi', jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2ln' }, document: '/samples/Stratosure.json', commit: '4bc271c' }

const guide = buildIntegrationGuide({ item: booking, spec: bookingSpec, origin: 'generated', apis: catalog, documents: bookingDocs, requestSamples: [sample] })
check('bearer authentication detected from OpenAPI', guide.authentication.status === 'required' && guide.authentication.schemes[0].headerValue === 'Bearer <access-token>' && guide.authentication.operations.secured === 2 && guide.authentication.operations.anonymous === 1, JSON.stringify(guide.authentication.operations))
check('documented issuer not in catalog stays unverified (no guessed link)', guide.authentication.tokenIssuer.status === 'unverified' && guide.authentication.tokenIssuer.mentions.some((m) => m.name === 'Security API V2' && m.api === null && m.candidate?.id === 'pro-sight-core-api-security'), JSON.stringify(guide.authentication.tokenIssuer))
check('workflow orders token before the call', guide.workflow[0].kind === 'token' && guide.workflow[0].status === 'unverified' && guide.workflow[1].id === 'call' && guide.workflow[1].detail === 'POST /v{version}/booking/bordereaux', JSON.stringify(guide.workflow))
const twoOnOneLine = buildIntegrationGuide({ item: booking, spec: bookingSpec, origin: 'generated', apis: catalog, documents: [{ path: '/README.md', commit: 'abc', content: '- Existing Security API V2 JWT is used; trust binding is deferred to Security API 2.1.' }] })
const tokenStep = twoOnOneLine.steps.find((step) => step.id === 'token')
check('two mentions on one line quote the evidence once', twoOnOneLine.authentication.tokenIssuer.mentions.length === 2 && tokenStep.evidence.length === 1, JSON.stringify(tokenStep.evidence))
check('missing token URL and scopes reported', ['token-url', 'scopes'].every((id) => guide.gaps.some((gap) => gap.id === id)))
check('unlinked downstream mention reported, not linked', guide.gaps.some((gap) => /CoreAPI/.test(gap.message)) && !guide.dependencies.length, JSON.stringify(guide.dependencies))
check('repository sample paired via request scenario', guide.examples.request.body?.source === 'repository-sample' && guide.examples.request.headers['Idempotency-Key'] === '<Idempotency-Key>', JSON.stringify(guide.examples.request))
const requestText = JSON.stringify(guide.examples.request)
check('examples never carry tokens or secrets', !/should-not-show|eyJhbGci|Bearer abc/.test(requestText) && /<redacted>/.test(requestText) && guide.examples.request.headers.Authorization === 'Bearer <access-token>', requestText)
check('response example comes from the schema shape', guide.examples.response.status === '202' && guide.examples.response.body?.source === 'schema-shape', JSON.stringify(guide.examples.response))
check('basis reflects the synchronized generated definition', guide.basis.origin === 'generated' && guide.basis.commit === '4bc271c' && guide.gaps.some((gap) => gap.id === 'generated'))

const partnerDocs = [
  { path: '/README.md', commit: 'd37a335', content: 'PartnerBookingAPI is the external facade. It exposes the public partner routes and forwards them to **BookingAPI**, which remains the authority.\n- `POST /v1/partner/bordereaux` — Preview (→ BookingAPI `/v1/booking/bordereaux/validate`)' },
  { path: '/docs/ai-context/notes.md', commit: 'd37a335', content: 'PartnerAPI forwards bearer/correlation according to the Build 08 architecture.' },
]
const partnerGuide = buildIntegrationGuide({ item: partnerBooking, spec: { paths: { '/v{api-version}/partner/bordereaux': { post: { security: [{ Bearer: [] }], responses: { 200: { description: 'OK' } } } } }, components: { securitySchemes: { Bearer: { type: 'http', scheme: 'bearer' } } } }, origin: 'generated', apis: catalog, documents: partnerDocs })
check('documented downstream dependency linked by exact catalog name', partnerGuide.dependencies.length === 1 && partnerGuide.dependencies[0].api.id === 'coaction-booking-api' && partnerGuide.workflow.at(-1).kind === 'downstream', JSON.stringify(partnerGuide.dependencies))
check('another API\'s relation sentence is not attributed to this API', !partnerGuide.dependencies.some((dep) => dep.api.id === 'coaction-partner-api'))
const hidden = buildIntegrationGuide({ item: partnerBooking, spec: null, origin: null, apis: [partnerBooking], documents: partnerDocs })
check('dependencies on APIs the caller cannot see are not shown', !hidden.dependencies.length && !JSON.stringify(hidden.workflow).includes('coaction-booking-api'))

const oauth = buildIntegrationGuide({ item: { id: 'x', name: 'Rates API', path: '/rates' }, spec: { components: { securitySchemes: { oauth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: 'https://login.example.com/oauth2/token', scopes: { 'rates.read': 'Read rates' } } } } } }, security: [{ oauth: ['rates.read'] }], paths: { '/rates': { get: { responses: { 200: { description: 'OK' } } } } } }, origin: 'official', apis: [] })
check('declared OAuth token URL and scopes are used verbatim', oauth.authentication.tokenIssuer.status === 'declared' && oauth.authentication.tokenIssuer.url === 'https://login.example.com/oauth2/token' && oauth.authentication.flows[0].scopes[0] === 'rates.read' && oauth.workflow[0].status === 'verified')

const linked = scanDocuments([{ path: '/README.md', commit: 'abc', content: 'Get a JWT from PartnerAPI before calling this service.' }], { self: booking, apis: catalog })
check('auth mention linked only on exact catalog name', linked.authMentions[0]?.api?.id === 'coaction-partner-api' && linked.authMentions[0].issuer, JSON.stringify(linked.authMentions))
const versioned = scanDocuments([{ path: '/README.md', commit: 'abc', content: '- That trust binding is deferred to Security API 2.1 (JWT claims).' }], { self: booking, apis: [...catalog, { id: 'sec', name: 'Security API' }] })
check('versioned name does not match an unversioned catalog API', versioned.authMentions[0]?.name === 'Security API 2.1' && !versioned.authMentions[0].api, JSON.stringify(versioned.authMentions))
const noise = scanDocuments([{ path: '/docs/a.md', commit: 'abc', content: 'CoreAPI integration remains a typed client boundary. BookingAPI forwards bearer context.\nBuild BookingAPI 003/08g forwards bearer tokens to PartnerAPI.' }], { self: partnerBooking, apis: catalog })
check('non-auth service in a bearer line is not a token-issuer candidate', !noise.authMentions.some((m) => m.name === 'CoreAPI'), JSON.stringify(noise.authMentions))
check('build numbers are not read as versions', !noise.unlinkedDependencies.some((m) => /003/.test(m.name)) && !noise.authMentions.some((m) => /003/.test(m.name)), JSON.stringify(noise))
const notIssuer = buildIntegrationGuide({ item: partnerBooking, spec: { paths: { '/x': { post: { security: [{ Bearer: [] }], responses: { 200: { description: 'OK' } } } } }, components: { securitySchemes: { Bearer: { type: 'http', scheme: 'bearer' } } } }, origin: 'generated', apis: catalog, documents: [{ path: '/README.md', commit: 'abc', content: '- Existing PartnerAPI JWT authentication remains the external gate.\n- Invoke-PartnerApiE2E.ps1 is an optional diagnostic, not a current PartnerAPI release gate.' }] })
check('naming a catalog API near "JWT" does not make it the token issuer', notIssuer.authentication.tokenIssuer.status === 'unverified' && notIssuer.workflow[0].status === 'unverified', JSON.stringify(notIssuer.authentication.tokenIssuer))
check('script names are not relation verbs', !notIssuer.dependencies.length, JSON.stringify(notIssuer.dependencies))

const official = buildIntegrationGuide({ item: { id: 'quote-api', name: 'Quote API', path: '/api/v1/quotes' }, spec: { paths: { '/api/v1/quotes': { post: { requestBody: { content: { 'application/json': { example: { submissionId: 'SUB-1', password: 'p@ss' } } } }, responses: { 201: { description: 'Created', content: { 'application/json': { example: { quoteId: 'Q-1' } } } } } } } } }, origin: 'official', apis: [] })
check('undeclared authentication is reported, not assumed', official.authentication.status === 'undeclared' && official.workflow.length === 1 && official.gaps.some((gap) => gap.id === 'auth-undeclared'))
check('spec examples used and sanitized', official.examples.request.body.source === 'spec-example' && official.examples.request.body.body.password === '<redacted>' && official.examples.response.body.body.quoteId === 'Q-1')

const external = buildIntegrationGuide({ item: booking, spec: bookingSpec, origin: 'approved', apis: [booking], external: true })
check('external guide uses only the approved contract', external.authentication.tokenIssuer.status === 'missing' && external.gaps.some((gap) => gap.id === 'external-docs') && /Coaction contact/.test(external.steps[0].body))

check('tooling folders are skipped and README comes first', pickDocuments([{ path: '/.claude/skills/x.md' }, { path: '/docs/a.md' }, { path: '/README.md' }]).map((d) => d.path).join(',') === '/README.md,/docs/a.md')
check('sanitize keeps structure and caps arrays', JSON.stringify(sanitize({ items: [1, 2, 3], token: 'x' })) === '{"items":[1,2],"token":"<redacted>"}')

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
