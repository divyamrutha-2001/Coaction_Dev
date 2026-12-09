// Double-submit CSRF protection. Bearer-token calls can't be forged cross-site, so only cookie-carried
// sessions and the password endpoints (which run before a bearer token exists) need the header.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { secureCookies } from './jwtAuth.js'

export const CSRF_COOKIE = 'workbench_csrf'
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const ALWAYS_CHECKED = /^\/api\/auth\/(password\/(login|change)|demo\/login)$/
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/

export function issueCsrf(req, res) {
  const existing = req.cookies?.[CSRF_COOKIE]
  const token = TOKEN_SHAPE.test(existing || '') ? existing : randomBytes(32).toString('base64url')
  // Readable by the page on purpose: the page echoes it in X-CSRF-Token, which a cross-site form can't do.
  res.cookie(CSRF_COOKIE, token, { httpOnly: false, secure: secureCookies(), sameSite: 'strict', path: '/' })
  return token
}

function matches(a, b) {
  const left = Buffer.from(String(a || ''))
  const right = Buffer.from(String(b || ''))
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right)
}

export function csrfProtection(req, res, next) {
  if (!UNSAFE.has(req.method)) return next()
  if ((req.headers.authorization || '').startsWith('Bearer ')) return next()
  const path = `${req.baseUrl}${req.path}`.replace(/\/+$/, '')
  if (!req.cookies?.workbench_token && !ALWAYS_CHECKED.test(path)) return next()
  if (matches(req.cookies?.[CSRF_COOKIE], req.get('x-csrf-token'))) return next()
  res.status(403).json({ message: 'Your security token is missing or expired. Refresh the page and try again.', code: 'CSRF' })
}
