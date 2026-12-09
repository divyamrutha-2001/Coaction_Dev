// Non-prod demo mode checks (AUTH_MODE=demo) against a running backend. Makes no database changes.
// Run: $env:TEST_DEMO_EMAIL='<demo admin>'; $env:TEST_DEMO_PASSWORD='<its password>'; node scripts/test-demo-mode.mjs
import 'dotenv/config'
import jwt from 'jsonwebtoken'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const EMAIL = process.env.TEST_DEMO_EMAIL
const PASSWORD = process.env.TEST_DEMO_PASSWORD
let failed = 0
let ip = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

async function call(method, path, { token, body, headers = {}, cookies } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-Proto': 'https',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookies ? { Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  const setCookies = res.headers.getSetCookie?.() || []
  return { status: res.status, json, setCookies }
}

async function login(email, password) {
  const from = `203.0.113.${(ip += 1)}`
  const csrf = (await call('GET', '/api/auth/csrf', { headers: { 'X-Forwarded-For': from } })).json.csrfToken
  return call('POST', '/api/auth/demo/login', { body: { email, password }, cookies: { workbench_csrf: csrf }, headers: { 'X-CSRF-Token': csrf, 'X-Forwarded-For': from } })
}

const switchTo = async (token, persona) => (await call('POST', '/api/auth/dev/persona', { token, body: { persona } })).json?.token
const me = async (token) => (await call('GET', '/api/auth/me', { token })).json?.user
const status = async (method, path, token, body) => (await call(method, path, { token, body })).status

if (!EMAIL || !PASSWORD) {
  console.error('Set TEST_DEMO_EMAIL and TEST_DEMO_PASSWORD.')
  process.exit(1)
}

// ---- Mode, and no anonymous access ----
const config = (await call('GET', '/api/auth/config')).json
check('mode is demo with personas', config?.mode === 'demo' && config?.personas === true, JSON.stringify(config))
check('anonymous /me → 401', await status('GET', '/api/auth/me') === 401)
check('anonymous dashboard → 401', await status('GET', '/api/dashboard') === 401)
check('anonymous persona list → 401', await status('GET', '/api/auth/dev/personas') === 401)
check('anonymous switch to admin → 401', await status('POST', '/api/auth/dev/persona', null, { persona: 'admin' }) === 401)
const forgedDev = jwt.sign({ user_id: 1, amr: 'dev' }, process.env.JWT_SECRET, { expiresIn: '1h' })
check('dev-persona token rejected', await status('GET', '/api/auth/me', forgedDev) === 401)
const strangerDemo = jwt.sign({ user_id: 1, amr: 'demo', demo_admin: 'not.listed@coactionspecialty.com', auth_time: Math.floor(Date.now() / 1000) }, process.env.JWT_SECRET, { expiresIn: '1h' })
check('demo token for an unlisted admin rejected', await status('GET', '/api/dashboard', strangerDemo) === 401)
check('stranger demo token cannot switch', await status('POST', '/api/auth/dev/persona', strangerDemo, { persona: 'admin' }) === 401)
check('email-only login endpoint gone', await status('POST', '/api/auth/local/login', null, { email: EMAIL }) === 403)

// ---- Sign-in ----
check('sign-in without CSRF → 403', (await call('POST', '/api/auth/demo/login', { body: { email: EMAIL, password: PASSWORD } })).status === 403)
const httpCsrf = (await call('GET', '/api/auth/csrf')).json.csrfToken
const plain = await call('POST', '/api/auth/demo/login', { body: { email: EMAIL, password: PASSWORD }, cookies: { workbench_csrf: httpCsrf }, headers: { 'X-CSRF-Token': httpCsrf, 'X-Forwarded-Proto': 'http' } })
check('sign-in over plain HTTP refused (production default)', plain.status === 400 && /HTTPS/.test(plain.json?.message || ''), JSON.stringify(plain.json))
const wrong = await login(EMAIL, 'Wrong-Password-123')
const unknown = await login('someone.else@coactionspecialty.com', PASSWORD)
check('wrong password → generic 401', wrong.status === 401 && wrong.json?.message === 'Invalid email or password.')
check('unlisted email → same 401', unknown.status === 401 && unknown.json?.message === wrong.json?.message)
const signedIn = await login(EMAIL.toUpperCase(), PASSWORD)
check('demo administrator signs in', signedIn.status === 200 && Boolean(signedIn.json?.token), JSON.stringify(signedIn.json))
const cookie = signedIn.setCookies.find((line) => line.startsWith('workbench_token=')) || ''
check('session cookie HttpOnly + SameSite', /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie), cookie)
const adminToken = signedIn.json.token

// ---- Profiles ----
const personas = (await call('GET', '/api/auth/dev/personas', { token: adminToken })).json || []
check('three demo profiles', personas.map((p) => p.label).join(' | ') === 'Coaction Administrator | Coaction Developer | Stratosure Developer', JSON.stringify(personas))
const admin = await me(adminToken)
check('starts as the demo administrator (admin level)', admin?.email?.toLowerCase() === EMAIL.toLowerCase() && admin?.level === 'admin', JSON.stringify(admin))
const developerToken = await switchTo(adminToken, 'employee')
const stratosureToken = await switchTo(adminToken, 'external')
const developer = await me(developerToken)
const stratosure = await me(stratosureToken)
check('Coaction Developer = internal, VIEWER', developer?.level === 'internal' && developer?.organizationId === 'coaction', JSON.stringify(developer))
check('Stratosure Developer = external, stratosure', stratosure?.level === 'external' && stratosure?.organizationId === 'stratosure', JSON.stringify(stratosure))
check('switching keeps the original sign-in time', jwt.decode(stratosureToken)?.auth_time === jwt.decode(adminToken)?.auth_time)
check('Stratosure session can switch back to admin', (await me(await switchTo(stratosureToken, 'admin')))?.level === 'admin')
check('unknown profile refused', await status('POST', '/api/auth/dev/persona', adminToken, { persona: 'unassigned' }) === 400)

// ---- Separate sessions per browser ----
const second = (await login(EMAIL, PASSWORD)).json?.token
await switchTo(second, 'external')
check('another browser switching does not change this session', (await me(adminToken))?.level === 'admin' && (await me(second))?.level === 'admin')

// ---- Each profile's real permissions ----
check('admin: dashboard 200', await status('GET', '/api/dashboard', adminToken) === 200)
check('admin: organizations 200', await status('GET', '/api/organizations', adminToken) === 200)
check('admin: write reaches validation (400, nothing saved)', await status('POST', '/api/organizations', adminToken, { name: '' }) === 400)
check('developer: dashboard 200', await status('GET', '/api/dashboard', developerToken) === 200)
check('developer: organizations 403', await status('GET', '/api/organizations', developerToken) === 403)
check('developer: create organization 403', await status('POST', '/api/organizations', developerToken, { name: 'x' }) === 403)
check('developer: audit log 403', await status('GET', '/api/audit-log', developerToken) === 403)
check('developer: change user 403', await status('PATCH', '/api/workbench-users/1', developerToken, { role: 'ADMIN' }) === 403)
check('stratosure: dashboard 403', await status('GET', '/api/dashboard', stratosureToken) === 403)
check('stratosure: usage 403', await status('GET', '/api/usage?range=30d', stratosureToken) === 403)
check('stratosure: create organization 403', await status('POST', '/api/organizations', stratosureToken, { name: 'x' }) === 403)

// ---- Stratosure sees only granted APIs and shared documents ----
const orgs = (await call('GET', '/api/organizations', { token: adminToken })).json || []
const granted = new Set((orgs.find((org) => org.id === 'stratosure')?.grants || []).map((grant) => grant.spec_id))
const allApis = (await call('GET', '/api/apis', { token: adminToken })).json || []
const extApis = (await call('GET', '/api/apis', { token: stratosureToken })).json || []
check('Stratosure API list ⊆ its grants', extApis.length > 0 && extApis.every((api) => granted.has(api.id)), `${extApis.map((a) => a.id)} vs ${[...granted]}`)
const hidden = allApis.find((api) => !granted.has(api.id))
check('ungranted spec → 404', await status('GET', `/api/catalog/${hidden.id}/openapi`, stratosureToken) === 404)
check('ungranted spec documents → 404', await status('GET', `/api/apis/${hidden.id}/documents`, stratosureToken) === 404)
for (const specId of granted) {
  const adminDocs = (await call('GET', `/api/apis/${specId}/documents`, { token: adminToken })).json?.documents || []
  const extDocs = (await call('GET', `/api/apis/${specId}/documents`, { token: stratosureToken })).json?.documents || []
  const shared = new Set(adminDocs.filter((doc) => (doc.sharedWith || []).includes('stratosure')).map((doc) => doc.id))
  check(`granted ${specId}: Stratosure sees only shared documents (${extDocs.length}/${adminDocs.length})`, extDocs.every((doc) => shared.has(doc.id)))
  const unshared = adminDocs.find((doc) => !shared.has(doc.id))
  if (unshared) check(`granted ${specId}: unshared document download → 404`, await status('GET', `/api/documents/${unshared.id}/download`, stratosureToken) === 404)
}

// ---- Session handling ----
const refreshed = jwt.decode((await call('POST', '/api/auth/refresh-token', { token: stratosureToken })).json?.token || '')
check('refresh keeps profile and demo administrator', refreshed?.amr === 'demo' && refreshed?.demo_admin?.toLowerCase() === EMAIL.toLowerCase() && refreshed?.user_id === jwt.decode(stratosureToken).user_id)
const { iat: _iat, exp: _exp, ...claims } = jwt.decode(adminToken)
const stale = jwt.sign({ ...claims, auth_time: Math.floor(Date.now() / 1000) - 13 * 3600 }, process.env.JWT_SECRET, { expiresIn: '1h' })
check('refresh refused after the session limit', await status('POST', '/api/auth/refresh-token', stale) === 401)
const logout = await call('POST', '/api/auth/logout', { token: adminToken })
check('sign-out clears the session cookie', logout.setCookies.some((line) => /^workbench_token=;/.test(line)))

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
