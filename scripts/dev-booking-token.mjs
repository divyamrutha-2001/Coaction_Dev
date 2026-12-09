// Local-only test token for a BookingAPI instance running on your machine.
// Signs with YOUR local dev key (the same value you set as Jwt:Key in BookingAPI user-secrets); never use a shared/production key.
// Usage (PowerShell): $env:BOOKING_JWT_KEY = '<your local dev key, 32+ chars>'; node scripts/dev-booking-token.mjs [--roles ReadWrite] [--producers 150149] [--minutes 60]
import jwt from 'jsonwebtoken'

const arg = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index > -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to run with NODE_ENV=production.')
  process.exit(1)
}
const key = process.env.BOOKING_JWT_KEY || ''
if (Buffer.byteLength(key, 'utf8') < 32) {
  console.error('Set BOOKING_JWT_KEY to your local BookingAPI dev key (at least 32 characters; HS256 requires 256 bits).')
  process.exit(1)
}

const minutes = Math.min(Math.max(Number(arg('minutes', 60)) || 60, 5), 480)
// Claim names and values from BookingAPI appsettings.json (Jwt) and Common/Authorization/PartnerAuthorization.cs.
const token = jwt.sign(
  {
    sub: 'local-dev-tester',
    'pspartner:Roles': arg('roles', 'ReadWrite'),
    'pspartner:Producers': arg('producers', '150149'),
  },
  key,
  { algorithm: 'HS256', issuer: 'coaction-security-api-v2', audience: 'coaction-partner-booking', expiresIn: `${minutes}m` },
)
console.log(token)
