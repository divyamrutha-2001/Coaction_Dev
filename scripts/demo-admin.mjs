// Creates a non-production demo administrator credential for AUTH_MODE=demo. No database access.
//   node scripts/demo-admin.mjs --email jane.doe@coactionspecialty.com
// Prints a one-time password and the DEMO_ADMINS entry (email:scrypt-hash) to add to the server .env.
// The email must belong to an active Coaction administrator in the Workbench, or sign-in is refused.
import { generateTemporaryPassword, hashPassword, normalizeEmail } from '../backend/passwords.js'

const index = process.argv.indexOf('--email')
const email = normalizeEmail(index > -1 ? process.argv[index + 1] : '')
if (!email) {
  console.error('Usage: node scripts/demo-admin.mjs --email <administrator email>')
  process.exit(1)
}
const password = generateTemporaryPassword()
const entry = `${email}:${await hashPassword(password)}`
console.log(`Demo password for ${email} (shown once; share over a secure channel):\n\n    ${password}\n`)
console.log('Add to DEMO_ADMINS in the server .env (comma-separate several entries):\n')
console.log(`    DEMO_ADMINS=${entry}\n`)
