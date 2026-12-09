// Okta (or the temporary non-prod password sign-in) is identity only. Authorization (role) is local, read from workbench_users.
// AUTH_MODE selects okta | password | dev at runtime; see jwtAuth.authMode().
import { Issuer, generators } from 'openid-client'
import jwt from 'jsonwebtoken'
import {
  AUTH_MODES, authMode, getJwtSecret, passwordSessionHours, passwordSessionMaxHours, readToken, requireAuth,
  secureCookies, sessionCookieOptions, signSessionToken, tokenMethodAllowed,
} from './jwtAuth.js'
import { DEV_PERSONAS, devExternalEmail, devPersonasEnabled, recordAudit } from './authz.js'
import { DEMO_ENVIRONMENTS, activeDemoAdmin, demoAdmins, demoProfiles, isDemoAdmin, showcaseAdminEmail, showcaseMode, showcaseReadOnly } from './demo.js'
import { issueCsrf } from './csrf.js'
import {
  PASSWORD_MAX, PASSWORD_MIN, burnPasswordCheck, createRateLimiter, hashPassword, normalizeEmail, passwordProblem, verifyPassword,
} from './passwords.js'

const isProd = () => process.env.NODE_ENV === 'production'
const redirectUri = () => (isProd() ? process.env.OKTA_REDIRECT_URI_PROD : process.env.OKTA_REDIRECT_URI_DEV)
const appBaseUrl = () => process.env.APP_BASE_URL || 'http://localhost:5173'

let oktaClientPromise = null

async function buildOktaClient() {
  const domain = process.env.OKTA_DOMAIN
  const issuerUrl = process.env.OKTA_ISSUER || `https://${domain}`
  const endpointBase = (process.env.OKTA_ISSUER || `https://${domain}/oauth2`).replace(/\/$/, '')
  let issuer
  try {
    issuer = await Issuer.discover(issuerUrl)
  } catch (discoverError) {
    // A discovery outage should not take sign-in down with it.
    console.warn('[auth] Okta discovery failed, using static endpoints:', discoverError.message)
    issuer = new Issuer({
      issuer: issuerUrl,
      authorization_endpoint: `${endpointBase}/v1/authorize`,
      token_endpoint: `${endpointBase}/v1/token`,
      userinfo_endpoint: `${endpointBase}/v1/userinfo`,
      jwks_uri: `${endpointBase}/v1/keys`,
      revocation_endpoint: `${endpointBase}/v1/revoke`,
      end_session_endpoint: `${endpointBase}/v1/logout`,
    })
  }
  return new issuer.Client({
    client_id: process.env.OKTA_CLIENT_ID,
    client_secret: process.env.OKTA_CLIENT_SECRET,
    redirect_uris: [redirectUri()],
    response_types: ['code'],
  })
}

async function getOktaClient() {
  if (authMode() !== 'okta') return null
  if (!process.env.OKTA_CLIENT_ID || !process.env.OKTA_CLIENT_SECRET) {
    console.warn('[auth] Okta enabled but OKTA_CLIENT_ID/SECRET missing; sign-in will fail until set')
    return null
  }
  if (!oktaClientPromise) oktaClientPromise = buildOktaClient()
  return oktaClientPromise
}

export async function ensureAuthSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS workbench_users (
      id SERIAL PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      first_name TEXT,
      last_name TEXT,
      display_name TEXT,
      role TEXT NOT NULL DEFAULT 'VIEWER',
      is_active BOOLEAN NOT NULL DEFAULT true,
      sso_provider TEXT,
      sso_id TEXT,
      last_sso_login TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'divya.m@coactionspecialty.com'
  await query(
    `INSERT INTO workbench_users (email, display_name, role, is_active, sso_provider)
     VALUES ($1, $2, 'ADMIN', true, 'seed')
     ON CONFLICT (email) DO NOTHING`,
    [adminEmail, adminEmail.split('@')[0]],
  )
  console.log('✓ Ensured workbench_users table exists')
}

// Fails start-up on a misconfigured mode rather than serving a site nobody can sign in to. Never creates tables.
export async function assertAuthReady(query) {
  const mode = authMode()
  if (!AUTH_MODES.includes(mode)) throw new Error(`AUTH_MODE must be one of: ${AUTH_MODES.join(', ')}`)
  if (mode === 'password') {
    if (getJwtSecret().length < 32) throw new Error('JWT_SECRET must be at least 32 characters when AUTH_MODE=password')
    const { rows } = await query(`SELECT to_regclass('workbench_user_credentials') AS name`)
    if (!rows[0]?.name) throw new Error('AUTH_MODE=password needs table workbench_user_credentials. Run backend/migrations/2026-11-24-password-sign-in.sql first.')
  }
  if (mode === 'dev' && isProd()) console.warn('[auth] Authentication mode is "dev" in production, so nobody can sign in. Set AUTH_MODE=password or AUTH_MODE=okta.')
  if (mode === 'demo') {
    const environment = String(process.env.WORKBENCH_ENV || '').trim().toLowerCase()
    if (!DEMO_ENVIRONMENTS.includes(environment)) throw new Error(`AUTH_MODE=demo is for non-production only. Set WORKBENCH_ENV to one of: ${DEMO_ENVIRONMENTS.join(', ')}.`)
    if (getJwtSecret().length < 32) throw new Error('JWT_SECRET must be at least 32 characters when AUTH_MODE=demo')
    if (showcaseMode()) {
      const admin = await activeDemoAdmin(query, showcaseAdminEmail())
      if (!admin) throw new Error('DEMO_OPEN=true needs DEMO_OPEN_ADMIN (or SEED_ADMIN_EMAIL) set to an active Coaction administrator.')
      console.warn(`[auth] Open non-production showcase (WORKBENCH_ENV=${environment}): no sign-in; visitors start as ${admin.email} and can switch profiles. ${showcaseReadOnly() ? 'Read-only.' : 'WRITES ENABLED.'}`)
      console.log(`✓ Authentication mode: ${mode} (open showcase)`)
      return
    }
    const admins = [...demoAdmins().keys()]
    if (!admins.length) throw new Error('AUTH_MODE=demo needs DEMO_ADMINS. Generate an entry with: node scripts/demo-admin.mjs --email <administrator email>')
    for (const email of admins) {
      if (!(await activeDemoAdmin(query, email))) console.warn(`[demo] ${email} is not an active Coaction administrator; that demo sign-in is refused.`)
    }
    console.warn(`[auth] Non-production demo mode (WORKBENCH_ENV=${environment}): ${admins.length} demo administrator(s) can sign in and switch profiles.`)
  }
  console.log(`✓ Authentication mode: ${mode}`)
}

async function findActiveUser(query, email) {
  const { rows } = await query(
    `SELECT id, email, first_name, last_name, display_name, role, is_active
     FROM workbench_users WHERE lower(email) = lower($1) AND is_active = true LIMIT 1`,
    [email],
  )
  return rows[0] || null
}

// First-time users are provisioned UNASSIGNED with no organization, so they get no access until an admin assigns them.
async function resolveUser(query, userInfo) {
  const firstName = userInfo.given_name || (userInfo.name || '').split(' ')[0] || ''
  const lastName = userInfo.family_name || (userInfo.name || '').split(' ').slice(1).join(' ') || ''
  const displayName = userInfo.name || `${firstName} ${lastName}`.trim() || userInfo.email

  let dbUser = await findActiveUser(query, userInfo.email)
  if (!dbUser) {
    await query(
      `INSERT INTO workbench_users
         (email, first_name, last_name, display_name, role, is_active, sso_provider, sso_id, last_sso_login, organization_id)
       VALUES ($1, $2, $3, $4, 'UNASSIGNED', true, 'okta', $5, NOW(), NULL)
       ON CONFLICT (email) DO UPDATE
         SET sso_provider = 'okta',
             sso_id = COALESCE(workbench_users.sso_id, EXCLUDED.sso_id),
             last_sso_login = NOW()`,
      [userInfo.email, firstName, lastName, displayName, userInfo.sub],
    )
    dbUser = await findActiveUser(query, userInfo.email)
  } else {
    await query('UPDATE workbench_users SET last_sso_login = NOW(), sso_id = COALESCE(sso_id, $2) WHERE id = $1', [dbUser.id, userInfo.sub])
  }
  return dbUser
}

function issueSession(res, dbUser, { amr, authTime, pv, demoAdmin } = {}) {
  const token = signSessionToken({
    email: dbUser.email,
    name: dbUser.display_name || dbUser.email,
    role: dbUser.role,
    user_id: dbUser.id,
  }, { amr, authTime, pv, demoAdmin })
  const hours = amr === 'pwd' || amr === 'demo' ? passwordSessionHours() : 24
  res.cookie('workbench_token', token, sessionCookieOptions(hours * 60 * 60 * 1000))
  return token
}

// The caller's demo session, or null. In an open showcase a visitor without one gets the default showcase session.
function demoSession(req) {
  const token = readToken(req)
  if (token) {
    try {
      const decoded = jwt.verify(token, getJwtSecret())
      if (decoded.amr === 'demo' && isDemoAdmin(decoded.demo_admin)) return decoded
    } catch {
      /* fall through */
    }
  }
  return showcaseMode() ? { demo_admin: showcaseAdminEmail(), auth_time: Math.floor(Date.now() / 1000) } : null
}

const passwordVersion = (value) => new Date(value).getTime()
const LOCK_THRESHOLD = 5
const LOCK_MINUTES = 15
const ipLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 30 })
const accountLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 10 })
const INVALID_LOGIN = { message: 'Invalid email or password.' }
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const requireHttps = () => (process.env.AUTH_REQUIRE_HTTPS ? process.env.AUTH_REQUIRE_HTTPS === 'true' : isProd())

// IIS ARR terminates TLS and forwards over loopback, marking HTTPS requests with X-ARR-SSL (or X-Forwarded-Proto via trust proxy).
function isHttps(req) {
  return req.secure || (LOOPBACK.has(req.socket?.remoteAddress) && Boolean(req.get('x-arr-ssl')))
}

function tooMany(res, retryAfterSeconds) {
  res.set('Retry-After', String(retryAfterSeconds))
  return res.status(429).json({ message: 'Too many sign-in attempts. Wait a few minutes and try again.' })
}

export function registerAuthRoutes(app, { query }) {
  // Frontend asks how to sign in.
  app.get('/api/auth/config', (_req, res) => {
    const mode = authMode()
    res.json({ mode, loginUrl: mode === 'okta' ? '/api/auth/okta/login' : null, passwordMinLength: PASSWORD_MIN, personas: devPersonasEnabled(), showcase: showcaseMode(), readOnly: showcaseReadOnly() })
  })

  app.get('/api/auth/csrf', (req, res) => {
    res.set('Cache-Control', 'no-store')
    res.json({ csrfToken: issueCsrf(req, res) })
  })

  app.post('/api/auth/logout', (_req, res) => {
    res.clearCookie('workbench_token', sessionCookieOptions())
    res.json({ ok: true })
  })

  app.get('/api/auth/okta/config', (_req, res) => {
    if (authMode() !== 'okta') return res.json({ disabled: true, mode: authMode() })
    res.json({
      disabled: false,
      clientId: process.env.OKTA_CLIENT_ID,
      domain: process.env.OKTA_DOMAIN,
      issuer: process.env.OKTA_ISSUER,
      redirectUri: redirectUri(),
      loginUrl: '/api/auth/okta/login',
    })
  })

  // Starts the Authorization Code + PKCE flow.
  app.get('/api/auth/okta/login', async (req, res, next) => {
    try {
      const client = await getOktaClient()
      if (!client) return res.status(503).json({ message: 'Okta is not configured' })
      const state = generators.state()
      const nonce = generators.nonce()
      const codeVerifier = generators.codeVerifier()
      const codeChallenge = generators.codeChallenge(codeVerifier)
      res.cookie('okta_tx', JSON.stringify({ state, nonce, codeVerifier }), {
        httpOnly: true,
        secure: secureCookies(),
        sameSite: 'lax',
        maxAge: 10 * 60 * 1000,
      })
      res.redirect(client.authorizationUrl({
        scope: 'openid profile email',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      }))
    } catch (error) {
      next(error)
    }
  })

  // Where Okta sends the user back.
  app.get('/api/auth/okta/callback', async (req, res, next) => {
    try {
      const client = await getOktaClient()
      if (!client) return res.status(503).json({ message: 'Okta is not configured' })
      const params = client.callbackParams(req)
      // IdP-initiated launch arrives with no code — start a proper SP-initiated flow.
      if (!params.code) return res.redirect('/api/auth/okta/login')

      const tx = req.cookies?.okta_tx ? JSON.parse(req.cookies.okta_tx) : {}
      res.clearCookie('okta_tx')
      const tokenSet = await client.callback(redirectUri(), params, {
        state: tx.state,
        nonce: tx.nonce,
        code_verifier: tx.codeVerifier,
      })
      const userInfo = await client.userinfo(tokenSet.access_token)
      const dbUser = await resolveUser(query, userInfo)
      if (!dbUser) return res.status(403).json({ message: 'This account is deactivated.' })
      const token = issueSession(res, dbUser, { amr: 'okta' })
      const idToken = tokenSet.id_token || ''
      res.redirect(`${appBaseUrl()}/?token=${encodeURIComponent(token)}&id_token=${encodeURIComponent(idToken)}`)
    } catch (error) {
      next(error)
    }
  })

  // Decodes the session and returns the caller, re-read from the database.
  app.get('/api/auth/me', requireAuth, async (req, res, next) => {
    try {
      const { rows } = await query(
        'SELECT id AS user_id, email, display_name AS name, role FROM workbench_users WHERE id = $1 AND is_active = true',
        [req.user.user_id],
      )
      if (!rows[0]) return res.status(401).json({ message: 'User not found or inactive' })
      const principal = req.principal || {}
      res.json({ user: { ...rows[0], organizationId: principal.orgId, organizationName: principal.orgName, organizationType: principal.orgType, level: principal.level, canConfigure: Boolean(principal.canConfigure), authMethod: principal.authMethod || null, mustChangePassword: Boolean(principal.mustChangePassword) } })
    } catch (error) {
      next(error)
    }
  })

  // Personas offered by the header avatar menu: local development, or the signed-in non-prod demo.
  app.get('/api/auth/dev/personas', async (req, res, next) => {
    try {
      if (!devPersonasEnabled()) return res.status(404).json({ message: 'Not found' })
      if (authMode() === 'demo') {
        const session = demoSession(req)
        if (!session) return res.status(401).json({ message: 'Authentication required' })
        return res.json(await demoProfiles(query, session.demo_admin))
      }
      const menu = [['admin', 'Coaction Administrator'], ['employee', 'Coaction Employee']]
      const { rows } = await query(
        `SELECT u.email, u.display_name, u.role, o.name AS organization, o.type AS organization_type
         FROM workbench_users u LEFT JOIN organizations o ON o.id = u.organization_id
         WHERE lower(u.email) = ANY($1::text[]) AND u.is_active = true`,
        [menu.map(([key]) => DEV_PERSONAS[key]().toLowerCase())],
      )
      const orgs = await query(`SELECT id, name FROM organizations WHERE type = 'external' AND is_active ORDER BY lower(name)`)
      const byEmail = new Map(rows.map((row) => [row.email.toLowerCase(), row]))
      res.json([
        ...menu
          .map(([key, label]) => ({ key, label, user: byEmail.get(DEV_PERSONAS[key]().toLowerCase()) }))
          .filter((item) => item.user)
          .map(({ key, label, user }) => ({ key, label, email: user.email, external: false })),
        { key: 'external', label: 'External Developer', external: true, organizations: orgs.rows },
      ])
    } catch (error) {
      next(error)
    }
  })

  // Switch persona: local development, or a signed-in demo administrator choosing one of the three demo profiles.
  app.post('/api/auth/dev/persona', async (req, res, next) => {
    try {
      if (!devPersonasEnabled()) return res.status(403).json({ message: 'Persona switching is disabled' })
      const key = String(req.body?.persona || '')
      if (authMode() === 'demo') {
        const session = demoSession(req)
        if (!session) return res.status(401).json({ message: 'Authentication required' })
        const profile = (await demoProfiles(query, session.demo_admin)).find((item) => item.key === key)
        const target = profile && await findActiveUser(query, profile.email)
        if (!target) return res.status(400).json({ message: 'That demo profile is not available.' })
        // Same browser session, new identity; the sign-in time carries over so switching can't extend it.
        const token = issueSession(res, target, { amr: 'demo', demoAdmin: session.demo_admin, authTime: session.auth_time })
        console.log(`[demo] ${session.demo_admin} switched to ${target.email}`)
        return res.json({ token, user: { user_id: target.id, email: target.email, name: target.display_name || target.email, role: target.role } })
      }
      let dbUser
      if (key === 'external') {
        const org = (await query(`SELECT id, name FROM organizations WHERE id = $1 AND type = 'external' AND is_active`, [String(req.body?.organizationId || '')])).rows[0]
        if (!org) return res.status(400).json({ message: 'organizationId must be an active external organization' })
        // Reuse an existing dev identity in that organization, else create one (development only).
        const existing = await query(
          `SELECT id FROM workbench_users WHERE organization_id = $1 AND sso_provider = 'dev' AND role = 'EXTERNAL_DEVELOPER' AND is_active ORDER BY id LIMIT 1`,
          [org.id],
        )
        if (!existing.rows[0]) {
          await query(
            `INSERT INTO workbench_users (email, display_name, role, is_active, sso_provider, organization_id)
             VALUES ($1, $2, 'EXTERNAL_DEVELOPER', true, 'dev', $3) ON CONFLICT (email) DO NOTHING`,
            [devExternalEmail(org.id), `Dev External Developer (${org.name})`, org.id],
          )
        }
        const found = await query(
          `SELECT id, email, display_name, role FROM workbench_users WHERE organization_id = $1 AND sso_provider = 'dev' AND role = 'EXTERNAL_DEVELOPER' AND is_active ORDER BY id LIMIT 1`,
          [org.id],
        )
        dbUser = found.rows[0]
      } else {
        const persona = DEV_PERSONAS[key]
        if (!persona) return res.status(400).json({ message: `persona must be one of: ${[...Object.keys(DEV_PERSONAS), 'external'].join(', ')}` })
        dbUser = await findActiveUser(query, persona())
      }
      if (!dbUser) return res.status(404).json({ message: 'Persona user is not available' })
      const token = issueSession(res, dbUser, { amr: 'dev' })
      res.json({ token, user: { user_id: dbUser.id, email: dbUser.email, name: dbUser.display_name || dbUser.email, role: dbUser.role } })
    } catch (error) {
      next(error)
    }
  })

  // Re-reads the row and reissues, so a role change lands without a fresh Okta login.
  app.post('/api/auth/refresh-token', async (req, res, next) => {
    try {
      const header = req.headers.authorization || ''
      const token = header.startsWith('Bearer ') ? header.slice(7) : req.cookies?.workbench_token
      if (!token) return res.status(401).json({ message: 'No token supplied' })
      let decoded
      try {
        // Expired is fine to refresh; a forged signature is not.
        decoded = jwt.verify(token, getJwtSecret(), { ignoreExpiration: true })
      } catch {
        return res.status(401).json({ message: 'Invalid token' })
      }
      if (!tokenMethodAllowed(decoded.amr)) return res.status(401).json({ message: 'Invalid token' })
      const { rows } = await query(
        'SELECT id, email, display_name, role FROM workbench_users WHERE id = $1 AND is_active = true',
        [decoded.user_id],
      )
      if (!rows[0]) return res.status(401).json({ message: 'User not found or inactive' })
      let options = { amr: decoded.amr }
      if (decoded.amr === 'pwd') {
        // Password sessions end AUTH_SESSION_MAX_HOURS after sign-in, or as soon as the password is reset or removed.
        const credential = (await query('SELECT password_updated_at FROM workbench_user_credentials WHERE user_id = $1', [decoded.user_id])).rows[0]
        const tooOld = !decoded.auth_time || Date.now() / 1000 - decoded.auth_time > passwordSessionMaxHours() * 60 * 60
        if (!credential || passwordVersion(credential.password_updated_at) !== decoded.pv || tooOld) return res.status(401).json({ message: 'Your session has ended. Sign in again.' })
        options = { amr: 'pwd', authTime: decoded.auth_time, pv: decoded.pv }
      }
      if (decoded.amr === 'demo') {
        const tooOld = !decoded.auth_time || Date.now() / 1000 - decoded.auth_time > passwordSessionMaxHours() * 60 * 60
        if (tooOld || !isDemoAdmin(decoded.demo_admin) || !(await activeDemoAdmin(query, decoded.demo_admin))) return res.status(401).json({ message: 'Your session has ended. Sign in again.' })
        options = { amr: 'demo', authTime: decoded.auth_time, demoAdmin: decoded.demo_admin }
      }
      const fresh = issueSession(res, rows[0], options)
      res.json({ token: fresh, user: { user_id: rows[0].id, email: rows[0].email, name: rows[0].display_name, role: rows[0].role } })
    } catch (error) {
      next(error)
    }
  })

  // Non-production demo sign-in (AUTH_MODE=demo). Credentials live in DEMO_ADMINS; the account must be an active Coaction administrator.
  app.post('/api/auth/demo/login', async (req, res, next) => {
    try {
      if (authMode() !== 'demo') return res.status(404).json({ message: 'Not found' })
      if (requireHttps() && !isHttps(req)) return res.status(400).json({ message: 'Sign-in requires HTTPS.' })
      const email = normalizeEmail(req.body?.email)
      const password = req.body?.password
      if (!email || typeof password !== 'string' || !password || password.length > PASSWORD_MAX) return res.status(400).json({ message: 'Enter a valid email address and password.' })
      const byIp = ipLimiter.hit(req.ip)
      if (!byIp.allowed) return tooMany(res, byIp.retryAfterSeconds)
      const byAccount = accountLimiter.hit(email)
      if (!byAccount.allowed) return tooMany(res, byAccount.retryAfterSeconds)

      const hash = demoAdmins().get(email)
      const valid = hash ? await verifyPassword(password, hash) : await burnPasswordCheck(password)
      const admin = valid ? await activeDemoAdmin(query, email) : null
      if (!admin) {
        console.warn(`[demo] refused sign-in for ${email} from ${req.ip}`)
        return res.status(401).json(INVALID_LOGIN)
      }
      accountLimiter.reset(email)
      console.log(`[demo] ${admin.email} signed in from ${req.ip}`)
      const token = issueSession(res, admin, { amr: 'demo', demoAdmin: admin.email })
      res.json({ token, user: { user_id: admin.id, email: admin.email, name: admin.display_name || admin.email, role: admin.role } })
    } catch (error) {
      next(error)
    }
  })

  // Temporary non-production sign-in (AUTH_MODE=password). Accounts are provisioned by scripts/workbench-password.mjs only.
  app.post('/api/auth/password/login', async (req, res, next) => {
    try {
      if (authMode() !== 'password') return res.status(404).json({ message: 'Not found' })
      if (requireHttps() && !isHttps(req)) return res.status(400).json({ message: 'Sign-in requires HTTPS.' })
      const email = normalizeEmail(req.body?.email)
      const password = req.body?.password
      if (!email || typeof password !== 'string' || !password || password.length > PASSWORD_MAX) return res.status(400).json({ message: 'Enter a valid email address and password.' })
      const byIp = ipLimiter.hit(req.ip)
      if (!byIp.allowed) return tooMany(res, byIp.retryAfterSeconds)
      const byAccount = accountLimiter.hit(email)
      if (!byAccount.allowed) return tooMany(res, byAccount.retryAfterSeconds)

      const account = (await query(
        `SELECT u.id, u.email, u.display_name, u.role,
                c.password_hash, c.must_change_password, c.failed_attempts, c.locked_until, c.password_updated_at
         FROM workbench_users u JOIN workbench_user_credentials c ON c.user_id = u.id
         WHERE lower(u.email) = $1 AND u.is_active = true`,
        [email],
      )).rows[0]
      const locked = Boolean(account?.locked_until) && new Date(account.locked_until).getTime() > Date.now()
      // Same answer for unknown, locked and wrong-password, so the response never confirms an account exists.
      if (!account || locked) {
        await burnPasswordCheck(password)
        return res.status(401).json(INVALID_LOGIN)
      }
      if (!(await verifyPassword(password, account.password_hash))) {
        const failures = (account.locked_until ? 0 : account.failed_attempts) + 1
        const lockNow = failures >= LOCK_THRESHOLD
        await query(
          `UPDATE workbench_user_credentials
           SET failed_attempts = $2, locked_until = CASE WHEN $3::boolean THEN NOW() + make_interval(mins => $4::int) ELSE NULL END
           WHERE user_id = $1`,
          [account.id, failures, lockNow, LOCK_MINUTES],
        )
        if (lockNow) await recordAudit(query, { actor: account.email, action: 'PASSWORD_LOCKED', targetType: 'user', targetId: account.id, details: { ip: req.ip, minutes: LOCK_MINUTES } })
        return res.status(401).json(INVALID_LOGIN)
      }

      await query('UPDATE workbench_user_credentials SET failed_attempts = 0, locked_until = NULL, last_login_at = NOW() WHERE user_id = $1', [account.id])
      await query('UPDATE workbench_users SET last_sso_login = NOW() WHERE id = $1', [account.id])
      accountLimiter.reset(email)
      await recordAudit(query, { actor: account.email, action: 'PASSWORD_SIGN_IN', targetType: 'user', targetId: account.id, details: { ip: req.ip } })
      const token = issueSession(res, account, { amr: 'pwd', pv: passwordVersion(account.password_updated_at) })
      res.json({
        token,
        mustChangePassword: account.must_change_password,
        user: { user_id: account.id, email: account.email, name: account.display_name || account.email, role: account.role },
      })
    } catch (error) {
      next(error)
    }
  })

  // 400 (not 401) on a wrong current password so the client doesn't treat it as an expired session.
  app.post('/api/auth/password/change', async (req, res, next) => {
    try {
      const principal = req.principal
      if (authMode() !== 'password' || principal?.authMethod !== 'pwd') return res.status(400).json({ message: 'Password sign-in is not enabled for this session.' })
      if (requireHttps() && !isHttps(req)) return res.status(400).json({ message: 'Changing a password requires HTTPS.' })
      const { currentPassword, newPassword } = req.body || {}
      if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || currentPassword.length > PASSWORD_MAX) {
        return res.status(400).json({ message: 'Enter your current password and a new password.' })
      }
      const attempt = accountLimiter.hit(principal.email.toLowerCase())
      if (!attempt.allowed) return tooMany(res, attempt.retryAfterSeconds)
      const credential = (await query('SELECT password_hash FROM workbench_user_credentials WHERE user_id = $1', [principal.userId])).rows[0]
      if (!credential || !(await verifyPassword(currentPassword, credential.password_hash))) return res.status(400).json({ message: 'Current password is incorrect.' })
      const problem = passwordProblem(newPassword, principal.email) || (newPassword === currentPassword ? 'New password must be different from the current one.' : null)
      if (problem) return res.status(400).json({ message: problem })

      const updated = (await query(
        `UPDATE workbench_user_credentials
         SET password_hash = $2, must_change_password = false, password_updated_at = clock_timestamp(), failed_attempts = 0, locked_until = NULL
         WHERE user_id = $1 RETURNING password_updated_at`,
        [principal.userId, await hashPassword(newPassword)],
      )).rows[0]
      accountLimiter.reset(principal.email.toLowerCase())
      await recordAudit(query, { actor: principal.email, action: 'PASSWORD_CHANGED', targetType: 'user', targetId: principal.userId })
      // Other sessions carry the old password version and stop working; this one is reissued.
      const token = issueSession(res, { id: principal.userId, email: principal.email, display_name: principal.name, role: principal.role }, { amr: 'pwd', pv: passwordVersion(updated.password_updated_at) })
      res.json({ token })
    } catch (error) {
      next(error)
    }
  })
}
