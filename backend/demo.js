// Non-production demo mode (AUTH_MODE=demo): authorized demo administrators sign in, then switch between three existing users.
// Permissions always come from the selected user's own role and organization; nothing here grants access.
import { normalizeEmail } from './passwords.js'
import { authMode } from './jwtAuth.js'

export const DEMO_ENVIRONMENTS = ['nonprod', 'dev', 'test', 'qa', 'uat']

// Open showcase (DEMO_OPEN=true): no sign-in; visitors start as DEMO_OPEN_ADMIN and can switch profiles.
export const showcaseMode = () => authMode() === 'demo' && process.env.DEMO_OPEN === 'true'
export const showcaseAdminEmail = () => String(process.env.DEMO_OPEN_ADMIN || process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase()
export const showcaseReadOnly = () => showcaseMode() && process.env.DEMO_ALLOW_WRITES !== 'true'
// Writes that only read or log: the assistant, Try it out and download tracking stay usable in a read-only showcase.
const READ_ONLY_ALLOWED = /^\/api\/(assistant(\/request-help)?|try\/.+|downloads)$/
export const showcaseBlocks = (method, path) => showcaseReadOnly() && !['GET', 'HEAD'].includes(method) && !READ_ONLY_ALLOWED.test(path)

// DEMO_ADMINS=email:scrypt-hash[,email:scrypt-hash]; entries come from scripts/demo-admin.mjs.
export function demoAdmins() {
  const admins = new Map()
  for (const entry of String(process.env.DEMO_ADMINS || '').split(',')) {
    const split = entry.indexOf(':')
    const email = normalizeEmail(entry.slice(0, split))
    const hash = entry.slice(split + 1).trim()
    if (split > 0 && email && hash.startsWith('scrypt$')) admins.set(email, hash)
  }
  return admins
}

export const isDemoAdmin = (email) => {
  const value = String(email || '').toLowerCase()
  return Boolean(value) && (demoAdmins().has(value) || (showcaseMode() && value === showcaseAdminEmail()))
}

// The account behind a demo sign-in must be a real, active Coaction administrator.
export async function activeDemoAdmin(query, email) {
  const { rows } = await query(
    `SELECT u.id, u.email, u.display_name, u.role FROM workbench_users u JOIN organizations o ON o.id = u.organization_id
     WHERE lower(u.email) = lower($1) AND u.is_active AND u.role = 'ADMIN' AND o.type = 'internal' AND o.is_active`,
    [email],
  )
  return rows[0] || null
}

// The three demo profiles, resolved from existing users only.
export async function demoProfiles(query, adminEmail) {
  const developerEmail = (process.env.DEMO_DEVELOPER_EMAIL || 'dev.employee@coactionspecialty.com').toLowerCase()
  const externalOrg = process.env.DEMO_EXTERNAL_ORG || 'stratosure'
  const { rows } = await query(
    `SELECT u.email, u.role, o.id AS org_id, o.name AS org_name, o.type AS org_type
     FROM workbench_users u JOIN organizations o ON o.id = u.organization_id
     WHERE u.is_active AND o.is_active AND (lower(u.email) = ANY($1::text[]) OR (o.id = $2 AND u.role = 'EXTERNAL_DEVELOPER'))
     ORDER BY u.id`,
    [[String(adminEmail).toLowerCase(), developerEmail], externalOrg],
  )
  const admin = rows.find((row) => row.email.toLowerCase() === String(adminEmail).toLowerCase() && row.role === 'ADMIN' && row.org_type === 'internal')
  const developer = rows.find((row) => row.email.toLowerCase() === developerEmail && row.org_type === 'internal' && ['VIEWER', 'CONFIGURATOR'].includes(row.role))
  const external = rows.find((row) => row.org_id === externalOrg && row.org_type === 'external' && row.role === 'EXTERNAL_DEVELOPER')
  return [
    admin && { key: 'admin', label: 'Coaction Administrator', email: admin.email, external: false },
    developer && { key: 'employee', label: 'Coaction Developer', email: developer.email, external: false },
    external && { key: 'external', label: `${external.org_name} Developer`, email: external.email, external: true, organizationId: external.org_id },
  ].filter(Boolean)
}
