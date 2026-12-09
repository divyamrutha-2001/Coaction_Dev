// Password hashing and policy for the temporary non-production sign-in. Node's scrypt only: no native dependency.
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
// N=2^15, r=8 ≈ 32 MiB per hash (OWASP minimum for scrypt).
const PARAMS = { N: 32768, r: 8, p: 1 }
const MAXMEM = 64 * 1024 * 1024
const KEY_LENGTH = 64

export const PASSWORD_MIN = 12
// Caps hashing work per request.
export const PASSWORD_MAX = 128

const prepare = (password) => String(password).normalize('NFKC')

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const key = await scrypt(prepare(password), salt, KEY_LENGTH, { ...PARAMS, maxmem: MAXMEM })
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64'), key.toString('base64')].join('$')
}

export async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const [, N, r, p, salt, hash] = parts
  const expected = Buffer.from(hash, 'base64')
  const key = await scrypt(prepare(password), Buffer.from(salt, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: MAXMEM })
  return key.length === expected.length && timingSafeEqual(key, expected)
}

let dummyHash = null
// Unknown or locked accounts still pay for one hash, so response time doesn't reveal which emails exist.
export async function burnPasswordCheck(password) {
  dummyHash ||= hashPassword(randomBytes(16).toString('hex'))
  await verifyPassword(password, await dummyHash)
  return false
}

export function passwordProblem(password, email) {
  if (typeof password !== 'string' || password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`
  if (password.length > PASSWORD_MAX) return `Password must be ${PASSWORD_MAX} characters or fewer.`
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length
  if (kinds < 3) return 'Password must mix at least three of: lowercase letters, uppercase letters, numbers, symbols.'
  const name = String(email || '').split('@')[0].toLowerCase()
  if (name.length >= 3 && password.toLowerCase().includes(name)) return 'Password must not contain your email name.'
  return null
}

export function generateTemporaryPassword() {
  for (;;) {
    const candidate = randomBytes(18).toString('base64url')
    if (!passwordProblem(candidate, '')) return candidate
  }
}

export function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase()
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null
}

// Fixed-window counter in process memory. PM2 runs one instance; a restart clears it, the DB lockout persists.
export function createRateLimiter({ windowMs, max }) {
  const buckets = new Map()
  return {
    hit(key) {
      const now = Date.now()
      if (buckets.size > 10000) for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
      let bucket = buckets.get(key)
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + windowMs }
        buckets.set(key, bucket)
      }
      bucket.count += 1
      return { allowed: bucket.count <= max, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) }
    },
    reset(key) {
      buckets.delete(key)
    },
  }
}
