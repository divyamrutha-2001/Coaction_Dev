// Provisions temporary non-production password sign-in (AUTH_MODE=password). Run on the server from the app root:
//   node scripts/workbench-password.mjs set --email jane.doe@coactionspecialty.com
//   node scripts/workbench-password.mjs set --email new.user@coactionspecialty.com --create --name "New User" --org coaction --role VIEWER
//   node scripts/workbench-password.mjs unlock --email jane.doe@coactionspecialty.com
//   node scripts/workbench-password.mjs disable --email jane.doe@coactionspecialty.com
//   node scripts/workbench-password.mjs list
// `set` prints a one-time temporary password; the user must replace it at first sign-in. Every change ends existing password sessions.
import 'dotenv/config'
import os from 'node:os'
import pg from 'pg'
import { generateTemporaryPassword, hashPassword, normalizeEmail } from '../backend/passwords.js'

// Mirrors ROLES_BY_TYPE in backend/organizations.js.
const ROLES_BY_TYPE = { internal: ['ADMIN', 'CONFIGURATOR', 'VIEWER'], external: ['EXTERNAL_DEVELOPER'] }
const USAGE = 'Usage: node scripts/workbench-password.mjs <set|unlock|disable|list> [--email <email>] [--create --name "<name>" --org <organization id> --role <role>]'

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = {}
  for (let i = 0; i < rest.length; i += 1) {
    const key = rest[i].replace(/^--/, '')
    if (key === 'create') options.create = true
    else options[key] = rest[(i += 1)]
  }
  return { command, options }
}

function die(message) {
  console.error(`Error: ${message}`)
  process.exit(1)
}

const { command, options } = parseArgs(process.argv.slice(2))
if (!['set', 'unlock', 'disable', 'list'].includes(command)) die(USAGE)
const schema = process.env.DB_SCHEMA || 'public'
if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) die('DB_SCHEMA is not a valid identifier.')
const actor = `cli:${os.userInfo().username}@${os.hostname()}`

const client = new pg.Client({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
})

async function audit(action, user, details = {}) {
  await client.query(
    `INSERT INTO workbench_audit_log (actor_email, action, organization_id, target_type, target_id, details) VALUES ($1, $2, $3, 'user', $4, $5::jsonb)`,
    [actor, action, user.organization_id || null, String(user.id), JSON.stringify({ email: user.email, ...details })],
  )
}

async function findUser(email) {
  return (await client.query('SELECT id, email, display_name, role, is_active, organization_id FROM workbench_users WHERE lower(email) = $1', [email])).rows[0]
}

async function createUser(email) {
  const name = String(options.name || '').trim()
  if (!name || name.length > 120) die('--name is required with --create (120 characters max).')
  let role = 'UNASSIGNED'
  let orgId = null
  if (options.org) {
    const org = (await client.query('SELECT id, type, is_active FROM organizations WHERE id = $1', [options.org])).rows[0]
    if (!org || !org.is_active) die(`Organization "${options.org}" not found or inactive.`)
    role = String(options.role || (org.type === 'external' ? 'EXTERNAL_DEVELOPER' : 'VIEWER')).toUpperCase()
    if (!ROLES_BY_TYPE[org.type].includes(role)) die(`Role must be one of ${ROLES_BY_TYPE[org.type].join(', ')} for a ${org.type} organization.`)
    orgId = org.id
  } else if (options.role) {
    die('--role needs --org. Without an organization the user stays UNASSIGNED with no access.')
  }
  const user = (await client.query(
    `INSERT INTO workbench_users (email, display_name, role, is_active, sso_provider, organization_id)
     VALUES ($1, $2, $3, true, 'password', $4) RETURNING id, email, display_name, role, is_active, organization_id`,
    [email, name, role, orgId],
  )).rows[0]
  await audit('USER_CREATED', user, { role, organizationId: orgId, via: 'workbench-password.mjs' })
  return user
}

await client.connect()
try {
  await client.query(`SET search_path TO ${schema}`)
  if (!(await client.query(`SELECT to_regclass('workbench_user_credentials') AS name`)).rows[0].name) {
    die('Table workbench_user_credentials is missing. Run backend/migrations/2026-11-24-password-sign-in.sql first.')
  }

  if (command === 'list') {
    const { rows } = await client.query(
      `SELECT u.email, u.role, u.organization_id, u.is_active, c.must_change_password, c.locked_until, c.last_login_at, c.password_updated_at
       FROM workbench_user_credentials c JOIN workbench_users u ON u.id = c.user_id ORDER BY lower(u.email)`,
    )
    console.table(rows.map((row) => ({
      email: row.email,
      role: row.role,
      organization: row.organization_id || '(none)',
      active: row.is_active,
      mustChange: row.must_change_password,
      locked: Boolean(row.locked_until && new Date(row.locked_until) > new Date()),
      lastLogin: row.last_login_at?.toISOString() || '',
      passwordSet: row.password_updated_at.toISOString(),
    })))
  } else {
    const email = normalizeEmail(options.email)
    if (!email) die('A valid --email is required.')
    await client.query('BEGIN')
    let user = await findUser(email)
    if (options.create) {
      if (user) die(`${email} already exists; drop --create to set its password.`)
      user = await createUser(email)
    }
    if (!user) die(`No Workbench user ${email}. Add --create --name "..." --org <id> --role <role> to provision one.`)

    if (command === 'set') {
      if (!user.is_active) die(`${email} is deactivated. Reactivate the user in Access first.`)
      const temporary = generateTemporaryPassword()
      await client.query(
        `INSERT INTO workbench_user_credentials (user_id, password_hash, must_change_password, password_updated_at, failed_attempts, locked_until, created_by)
         VALUES ($1, $2, true, clock_timestamp(), 0, NULL, $3)
         ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash, must_change_password = true,
           password_updated_at = clock_timestamp(), failed_attempts = 0, locked_until = NULL`,
        [user.id, await hashPassword(temporary), actor],
      )
      await audit('PASSWORD_PROVISIONED', user)
      await client.query('COMMIT')
      console.log(`Temporary password for ${user.email} (role ${user.role}, organization ${user.organization_id || 'none'}):`)
      console.log(`\n    ${temporary}\n`)
      console.log('Share it over a separate secure channel. It is shown only once; the user must change it at first sign-in.')
    } else if (command === 'unlock') {
      const { rowCount } = await client.query('UPDATE workbench_user_credentials SET failed_attempts = 0, locked_until = NULL WHERE user_id = $1', [user.id])
      if (!rowCount) die(`${email} has no password sign-in.`)
      await audit('PASSWORD_UNLOCKED', user)
      await client.query('COMMIT')
      console.log(`Unlocked ${user.email}.`)
    } else {
      const { rowCount } = await client.query('DELETE FROM workbench_user_credentials WHERE user_id = $1', [user.id])
      if (!rowCount) die(`${email} has no password sign-in.`)
      await audit('PASSWORD_DISABLED', user)
      await client.query('COMMIT')
      console.log(`Password sign-in removed for ${user.email}; their sessions have ended.`)
    }
  }
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  die(error.message)
} finally {
  await client.end()
}
