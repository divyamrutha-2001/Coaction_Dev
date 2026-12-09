// Password sign-in checks (AUTH_MODE=password) against a running backend. Run: node scripts/test-password-auth.mjs
// Start the backend first with NODE_ENV=production AUTH_MODE=password (mirrors IIS). Creates temporary zz.pwtest users and
// one temporary external organization, then deletes them (users, credentials, grants, organization). Audit rows are kept.
import 'dotenv/config'
import { spawnSync } from 'node:child_process'
import jwt from 'jsonwebtoken'
import pg from 'pg'
import { createRateLimiter, generateTemporaryPassword, hashPassword, normalizeEmail, passwordProblem, verifyPassword } from '../backend/passwords.js'

const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const stamp = Date.now()
const DOMAIN = 'coactionspecialty.com'
const emails = { admin: `zz.pwtest.admin+${stamp}@${DOMAIN}`, viewer: `zz.pwtest.viewer+${stamp}@${DOMAIN}`, ext: `zz.pwtest.ext+${stamp}@example.com` }
const NEW_PASSWORD = 'Granite-Harbor-73-Lantern'
let failed = 0
let ipCounter = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}
const freshIp = () => `198.51.100.${(ipCounter += 1)}`

// ---- Pure checks ----
const hash = await hashPassword('Sample-Password-123')
check('hash is scrypt with salt', /^scrypt\$32768\$8\$1\$[^$]+\$[^$]+$/.test(hash))
check('hash differs per call (salted)', hash !== (await hashPassword('Sample-Password-123')))
check('verify accepts correct password', await verifyPassword('Sample-Password-123', hash))
check('verify rejects wrong password', !(await verifyPassword('Sample-Password-124', hash)))
check('verify rejects malformed hash', !(await verifyPassword('x', 'plain-text')))
check('policy rejects short', Boolean(passwordProblem('Short-1a', 'a@b.com')))
check('policy rejects single class', Boolean(passwordProblem('aaaaaaaaaaaaaaaa', 'a@b.com')))
check('policy rejects email name', Boolean(passwordProblem('Jane.Doe-Secret-99', 'jane.doe@x.com')))
check('policy accepts strong', passwordProblem(NEW_PASSWORD, 'someone@x.com') === null)
check('temporary passwords meet policy', Array.from({ length: 20 }, generateTemporaryPassword).every((p) => !passwordProblem(p, '')))
check('email normalized exactly', normalizeEmail('  Jane.Doe@Coaction.COM ') === 'jane.doe@coaction.com')
check('wildcard-only email rejected', normalizeEmail('%') === null)
const limiter = createRateLimiter({ windowMs: 60000, max: 2 })
check('limiter allows then blocks', limiter.hit('k').allowed && limiter.hit('k').allowed && !limiter.hit('k').allowed)

// ---- HTTP helpers ----
function cookiesFrom(res) {
  return Object.fromEntries((res.headers.getSetCookie?.() || []).map((line) => line.split(';')[0].split('=')).map(([k, ...v]) => [k, v.join('=')]))
}

async function call(method, path, { token, body, headers = {}, cookies = {} } = {}) {
  const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-Proto': 'https',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json, cookies: cookiesFrom(res), headers: res.headers }
}

async function csrf(ip) {
  const res = await call('GET', '/api/auth/csrf', { headers: { 'X-Forwarded-For': ip } })
  return res.cookies.workbench_csrf
}

async function login(email, password, { ip = freshIp(), headers = {} } = {}) {
  const token = await csrf(ip)
  return call('POST', '/api/auth/password/login', {
    body: { email, password },
    cookies: { workbench_csrf: token },
    headers: { 'X-CSRF-Token': token, 'X-Forwarded-For': ip, ...headers },
  })
}

function cli(...args) {
  const run = spawnSync(process.execPath, ['scripts/workbench-password.mjs', ...args], { encoding: 'utf8' })
  const temporary = (run.stdout.match(/^ {4}(\S+)$/m) || [])[1]
  return { code: run.status, stdout: run.stdout, stderr: run.stderr, temporary }
}

const pool = new pg.Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
})
const db = async (sql, params) => {
  const client = await pool.connect()
  try {
    await client.query(`SET search_path TO ${process.env.DB_SCHEMA || 'public'}`)
    return await client.query(sql, params)
  } finally {
    client.release()
  }
}

let orgId = null
try {
  // ---- Mode and removed paths ----
  const config = await call('GET', '/api/auth/config')
  check('auth mode is password', config.json?.mode === 'password', JSON.stringify(config.json))
  if (config.json?.mode !== 'password') throw new Error('Start the backend with AUTH_MODE=password first.')
  check('dev persona sign-in refused', (await call('POST', '/api/auth/dev/persona', { body: { persona: 'admin' } })).status === 403)
  check('dev persona list hidden', (await call('GET', '/api/auth/dev/personas')).status === 404)
  check('email-only /api/auth/local/login removed', (await call('POST', '/api/auth/local/login', { body: { email: emails.admin } })).status === 403)
  check('anonymous dashboard → 401', (await call('GET', '/api/dashboard')).status === 401)

  // ---- Provisioning (CLI) ----
  const adminCli = cli('set', '--email', emails.admin, '--create', '--name', 'ZZ PwTest Admin', '--org', 'coaction', '--role', 'ADMIN')
  check('CLI creates admin with temporary password', adminCli.code === 0 && Boolean(adminCli.temporary), adminCli.stderr)
  const viewerCli = cli('set', '--email', emails.viewer, '--create', '--name', 'ZZ PwTest Viewer', '--org', 'coaction', '--role', 'VIEWER')
  check('CLI creates viewer', viewerCli.code === 0 && Boolean(viewerCli.temporary), viewerCli.stderr)
  check('CLI rejects role/org mismatch', cli('set', '--email', `zz.pwtest.bad+${stamp}@${DOMAIN}`, '--create', '--name', 'Bad', '--org', 'coaction', '--role', 'EXTERNAL_DEVELOPER').code !== 0)
  check('CLI rejects unknown user without --create', cli('set', '--email', `zz.pwtest.none+${stamp}@${DOMAIN}`).code !== 0)
  const stored = (await db('SELECT c.password_hash, c.must_change_password FROM workbench_user_credentials c JOIN workbench_users u ON u.id = c.user_id WHERE lower(u.email) = $1', [emails.admin])).rows[0]
  check('stored value is a scrypt hash, not the password', stored?.password_hash.startsWith('scrypt$') && !stored.password_hash.includes(adminCli.temporary))
  check('new account must change password', stored?.must_change_password === true)

  // ---- Transport and CSRF ----
  const ip = freshIp()
  const plain = await call('POST', '/api/auth/password/login', { body: { email: emails.admin, password: adminCli.temporary }, headers: { 'X-Forwarded-Proto': 'http', 'X-Forwarded-For': ip } })
  check('sign-in over plain HTTP refused', plain.status === 400 && /HTTPS/.test(plain.json?.message), JSON.stringify(plain.json))
  const noCsrf = await call('POST', '/api/auth/password/login', { body: { email: emails.admin, password: adminCli.temporary }, headers: { 'X-Forwarded-For': ip } })
  check('sign-in without CSRF token → 403', noCsrf.status === 403 && noCsrf.json?.code === 'CSRF')
  const csrfToken = await csrf(ip)
  const badCsrf = await call('POST', '/api/auth/password/login', { body: { email: emails.admin, password: adminCli.temporary }, cookies: { workbench_csrf: csrfToken }, headers: { 'X-CSRF-Token': 'x'.repeat(43), 'X-Forwarded-For': ip } })
  check('sign-in with mismatched CSRF token → 403', badCsrf.status === 403)
  const arr = await login(emails.admin, 'wrong-password-value', { headers: { 'X-Forwarded-Proto': 'http', 'X-ARR-SSL': '2048|256|CN=test' } })
  check('IIS ARR HTTPS header accepted (reaches password check)', arr.status === 401)

  // ---- Credentials and enumeration ----
  const wrong = await login(emails.admin, 'Wrong-Password-000')
  const unknown = await login(`nobody+${stamp}@${DOMAIN}`, 'Wrong-Password-000')
  check('wrong password → 401 generic', wrong.status === 401 && wrong.json?.message === 'Invalid email or password.')
  check('unknown email → same 401 message', unknown.status === 401 && unknown.json?.message === wrong.json?.message)
  check('wildcard email does not match', (await login(`zz.pwtest.admin%@${DOMAIN}`, adminCli.temporary)).status === 401)

  // ---- First sign-in and forced change ----
  const first = await login(emails.admin.toUpperCase(), adminCli.temporary)
  check('sign-in is case-insensitive exact match', first.status === 200 && Boolean(first.json?.token), JSON.stringify(first.json))
  check('first sign-in flags password change', first.json?.mustChangePassword === true)
  const cookieFlags = (first.headers.getSetCookie?.() || []).find((line) => line.startsWith('workbench_token=')) || ''
  check('session cookie is HttpOnly + Secure + SameSite', /HttpOnly/i.test(cookieFlags) && /Secure/i.test(cookieFlags) && /SameSite=Lax/i.test(cookieFlags), cookieFlags)
  const temp = first.json.token
  const gated = await call('GET', '/api/dashboard', { token: temp })
  check('temporary password blocks the app', gated.status === 403 && gated.json?.code === 'PASSWORD_CHANGE_REQUIRED')
  const meTemp = await call('GET', '/api/auth/me', { token: temp })
  check('/me works and reports mustChangePassword', meTemp.status === 200 && meTemp.json?.user?.mustChangePassword === true && meTemp.json?.user?.authMethod === 'pwd')
  check('weak new password rejected', (await call('POST', '/api/auth/password/change', { token: temp, body: { currentPassword: adminCli.temporary, newPassword: 'short' } })).status === 400)
  check('wrong current password rejected (400)', (await call('POST', '/api/auth/password/change', { token: temp, body: { currentPassword: 'Nope-Nope-123', newPassword: NEW_PASSWORD } })).status === 400)
  const changed = await call('POST', '/api/auth/password/change', { token: temp, body: { currentPassword: adminCli.temporary, newPassword: NEW_PASSWORD } })
  check('password change succeeds', changed.status === 200 && Boolean(changed.json?.token), JSON.stringify(changed.json))
  const admin = changed.json.token
  check('old session ends after password change', (await call('GET', '/api/auth/me', { token: temp })).status === 401)
  check('temporary password no longer works', (await login(emails.admin, adminCli.temporary)).status === 401)
  const meAdmin = await call('GET', '/api/auth/me', { token: admin })
  check('admin level preserved', meAdmin.json?.user?.level === 'admin' && meAdmin.json?.user?.mustChangePassword === false, JSON.stringify(meAdmin.json?.user))
  check('admin reads dashboard', (await call('GET', '/api/dashboard', { token: admin })).status === 200)
  check('admin reads organizations (admin-only)', (await call('GET', '/api/organizations', { token: admin })).status === 200)

  // ---- Cookie-carried session needs CSRF on writes ----
  const signIn = await login(emails.admin, NEW_PASSWORD)
  const sessionCookie = signIn.cookies.workbench_token
  check('sign-in with new password', signIn.status === 200 && Boolean(sessionCookie))
  const cookieNoCsrf = await call('POST', '/api/organizations', { cookies: { workbench_token: sessionCookie }, body: { name: `ZZ PwTest Org ${stamp}` } })
  check('cookie-auth write without CSRF → 403', cookieNoCsrf.status === 403 && cookieNoCsrf.json?.code === 'CSRF')
  const cookieCsrf = await csrf(freshIp())
  const created = await call('POST', '/api/organizations', { cookies: { workbench_token: sessionCookie, workbench_csrf: cookieCsrf }, headers: { 'X-CSRF-Token': cookieCsrf }, body: { name: `ZZ PwTest Org ${stamp}` } })
  check('cookie-auth write with CSRF succeeds', created.status === 201, JSON.stringify(created.json))
  orgId = created.json?.id
  check('cookie-auth GET works without CSRF', (await call('GET', '/api/dashboard', { cookies: { workbench_token: sessionCookie } })).status === 200)

  // ---- Role-based access and organization isolation ----
  const extCli = cli('set', '--email', emails.ext, '--create', '--name', 'ZZ PwTest External', '--org', orgId, '--role', 'EXTERNAL_DEVELOPER')
  check('CLI creates external developer in temp org', extCli.code === 0 && Boolean(extCli.temporary), extCli.stderr)
  const extFirst = await login(emails.ext, extCli.temporary)
  const extChanged = await call('POST', '/api/auth/password/change', { token: extFirst.json?.token, body: { currentPassword: extCli.temporary, newPassword: NEW_PASSWORD } })
  const ext = extChanged.json?.token
  check('external signs in and sets password', Boolean(ext))
  check('external sees 0 APIs before a grant', (await call('GET', '/api/apis', { token: ext })).json?.length === 0)
  check('external cannot read dashboard', (await call('GET', '/api/dashboard', { token: ext })).status === 403)
  check('external cannot read organizations', (await call('GET', '/api/organizations', { token: ext })).status === 403)
  const catalog = (await call('GET', '/api/apis', { token: admin })).json || []
  const target = catalog.find((item) => item.discovery?.kind !== 'draft')
  const grant = await call('PUT', `/api/organizations/${orgId}/apis/${target.id}`, { token: admin, body: { state: 'granted' } })
  check('admin grants one API to temp org', grant.status === 200, JSON.stringify(grant.json))
  const extApis = (await call('GET', '/api/apis', { token: ext })).json || []
  check('external sees exactly the granted API', extApis.length === 1 && extApis[0].id === target.id, extApis.map((a) => a.id).join(','))
  const other = catalog.find((item) => item.id !== target.id && item.discovery?.kind !== 'draft')
  check('external cannot open an ungranted spec', (await call('GET', `/api/catalog/${other.id}/openapi`, { token: ext })).status === 404)

  const viewerFirst = await login(emails.viewer, viewerCli.temporary)
  const viewer = (await call('POST', '/api/auth/password/change', { token: viewerFirst.json?.token, body: { currentPassword: viewerCli.temporary, newPassword: NEW_PASSWORD } })).json?.token
  check('viewer reads dashboard', (await call('GET', '/api/dashboard', { token: viewer })).status === 200)
  check('viewer cannot manage organizations', (await call('POST', '/api/organizations', { token: viewer, body: { name: `x ${stamp}` } })).status === 403)

  // ---- Lockout ----
  for (let i = 0; i < 5; i += 1) await login(emails.viewer, `Wrong-Password-${i}xx`)
  check('account locks after 5 failures (correct password refused)', (await login(emails.viewer, NEW_PASSWORD)).status === 401)
  check('lock recorded', Boolean((await db('SELECT locked_until FROM workbench_user_credentials c JOIN workbench_users u ON u.id = c.user_id WHERE lower(u.email) = $1', [emails.viewer])).rows[0]?.locked_until))
  check('CLI unlock', cli('unlock', '--email', emails.viewer).code === 0)
  check('sign-in works after unlock', (await login(emails.viewer, NEW_PASSWORD)).status === 200)

  // ---- Rate limiting ----
  const limitedEmail = `nobody.limit+${stamp}@${DOMAIN}`
  let accountStatus = 0
  for (let i = 0; i < 11; i += 1) accountStatus = (await login(limitedEmail, 'Wrong-Password-000')).status
  check('per-account rate limit → 429 after 10', accountStatus === 429)
  const sameIp = freshIp()
  let ipStatus = 0
  let retryAfter = null
  for (let i = 0; i < 31; i += 1) {
    const res = await login(`nobody.ip${i}+${stamp}@${DOMAIN}`, 'Wrong-Password-000', { ip: sameIp })
    ipStatus = res.status
    retryAfter = res.headers.get('retry-after')
  }
  check('per-IP rate limit → 429 after 30 with Retry-After', ipStatus === 429 && Number(retryAfter) > 0)

  // ---- Session handling ----
  const refreshed = await call('POST', '/api/auth/refresh-token', { token: admin })
  check('refresh keeps a password session alive', refreshed.status === 200 && jwt.decode(refreshed.json?.token)?.amr === 'pwd')
  const decoded = jwt.decode(admin)
  const stale = jwt.sign({ ...decoded, iat: undefined, exp: undefined, auth_time: Math.floor(Date.now() / 1000) - 13 * 3600 }, process.env.JWT_SECRET, { expiresIn: '1h' })
  check('refresh refused past AUTH_SESSION_MAX_HOURS', (await call('POST', '/api/auth/refresh-token', { token: stale })).status === 401)
  const devToken = jwt.sign({ user_id: decoded.user_id, email: decoded.email, role: 'ADMIN', amr: 'dev' }, process.env.JWT_SECRET, { expiresIn: '1h' })
  check('dev-persona token rejected in password mode', (await call('GET', '/api/auth/me', { token: devToken })).status === 401)
  const legacy = jwt.sign({ user_id: decoded.user_id, email: decoded.email, role: 'ADMIN' }, process.env.JWT_SECRET, { expiresIn: '1h' })
  check('legacy token without amr rejected', (await call('GET', '/api/dashboard', { token: legacy })).status === 401)
  const logout = await call('POST', '/api/auth/logout', { token: admin })
  check('logout clears the session cookie', logout.status === 200 && (logout.headers.getSetCookie?.() || []).some((line) => /^workbench_token=;/.test(line)))
  check('CLI disable ends sessions', cli('disable', '--email', emails.viewer).code === 0 && (await call('GET', '/api/auth/me', { token: viewer })).status === 401)
  check('disabled account cannot sign in', (await login(emails.viewer, NEW_PASSWORD)).status === 401)
} catch (error) {
  failed += 1
  console.log('FAIL', 'unexpected error', error.message)
} finally {
  const users = (await db('SELECT id FROM workbench_users WHERE email = ANY($1::text[])', [Object.values(emails)])).rows.map((row) => row.id)
  if (users.length) {
    await db('DELETE FROM workbench_user_credentials WHERE user_id = ANY($1::int[])', [users])
    await db('DELETE FROM workbench_users WHERE id = ANY($1::int[])', [users])
  }
  if (orgId) {
    await db('DELETE FROM api_access_grants WHERE organization_id = $1', [orgId])
    await db('DELETE FROM api_discoverability WHERE organization_id = $1', [orgId])
    await db('DELETE FROM organizations WHERE id = $1', [orgId])
  }
  const leftovers = (await db(`SELECT COUNT(*)::int AS n FROM workbench_users WHERE email LIKE 'zz.pwtest.%+${stamp}@%'`)).rows[0].n
  check('cleanup removed temporary users and organization', leftovers === 0)
  await pool.end()
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
