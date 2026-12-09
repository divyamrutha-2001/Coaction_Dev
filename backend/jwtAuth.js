// Portal-minted session tokens. Okta proves identity once; this JWT carries the session after.
import jwt from 'jsonwebtoken'

// One place to read the secret so a missing value fails loudly rather than silently signing with undefined.
export function getJwtSecret() {
  const secret = process.env.JWT_SECRET
  if (!secret) throw new Error('JWT_SECRET is not set')
  return secret
}

export const AUTH_MODES = ['okta', 'password', 'dev', 'demo']

// AUTH_MODE wins; without it the legacy DISABLE_OKTA flag picks between Okta and local dev personas.
export function authMode() {
  const configured = String(process.env.AUTH_MODE || '').trim().toLowerCase()
  if (configured) return configured
  return process.env.DISABLE_OKTA === 'true' ? 'dev' : 'okta'
}

// amr = how the session was proven: 'okta', 'pwd' (temporary password sign-in), 'demo' (non-prod demo administrator) or 'dev' (local persona).
// A token minted under one mode never works under another, so local dev tokens can't reach a deployed server.
export function tokenMethodAllowed(amr) {
  const mode = authMode()
  if (mode === 'password') return amr === 'pwd'
  if (mode === 'okta') return amr === 'okta'
  if (mode === 'demo') return amr === 'demo'
  return amr !== 'pwd' && amr !== 'demo'
}

export const passwordSessionHours = () => Number(process.env.AUTH_SESSION_HOURS || 8)
export const passwordSessionMaxHours = () => Number(process.env.AUTH_SESSION_MAX_HOURS || 12)

export const secureCookies = () => process.env.NODE_ENV === 'production' && process.env.AUTH_COOKIE_SECURE !== 'false'

export function sessionCookieOptions(maxAgeMs) {
  return { httpOnly: true, secure: secureCookies(), sameSite: 'lax', path: '/', ...(maxAgeMs ? { maxAge: maxAgeMs } : {}) }
}

// authTime = original sign-in (seconds) so refreshes and profile switches can't extend a session; pv pins the password version;
// demoAdmin = the signed-in demo administrator, kept across profile switches.
export function signSessionToken({ email, name, role, user_id }, { amr, authTime, pv, demoAdmin } = {}) {
  const timed = amr === 'pwd' || amr === 'demo'
  return jwt.sign(
    {
      username: email, name, role: role || 'VIEWER', email, user_id, amr,
      ...(timed ? { auth_time: authTime || Math.floor(Date.now() / 1000) } : {}),
      ...(amr === 'pwd' ? { pv } : {}),
      ...(amr === 'demo' ? { demo_admin: demoAdmin } : {}),
    },
    getJwtSecret(),
    { expiresIn: timed ? `${passwordSessionHours()}h` : '7d' },
  )
}

export function readToken(req) {
  const header = req.headers.authorization || ''
  if (header.startsWith('Bearer ')) return header.slice(7)
  return req.cookies?.workbench_token || null
}

// The only auth gate the API has. Not applied globally yet — mounted per route as needed.
export function requireAuth(req, res, next) {
  // authorize() already validated the session (or the open-showcase default profile).
  if (req.principal) {
    req.user = { user_id: req.principal.userId, email: req.principal.email, name: req.principal.name, role: req.principal.role }
    return next()
  }
  const token = readToken(req)
  if (!token) return res.status(401).json({ message: 'Authentication required' })
  try {
    const decoded = jwt.verify(token, getJwtSecret())
    if (!tokenMethodAllowed(decoded.amr)) return res.status(401).json({ message: 'Invalid or expired session' })
    req.user = { user_id: decoded.user_id, email: decoded.email, name: decoded.name, role: decoded.role }
    next()
  } catch {
    res.status(401).json({ message: 'Invalid or expired session' })
  }
}
