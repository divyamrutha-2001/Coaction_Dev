// Regenerates the Developer Workbench SQL from the live database (read-only):
//   database/workbench-schema.sql  sequences, tables, constraints, indexes, grants (from the system catalog)
//   database/export/workbench-data.sql  INSERTs for every row (needs SELECT on the tables; skipped tables are listed)
// Run: node scripts/export-workbench-sql.mjs
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const OWNER = process.env.WORKBENCH_DB_OWNER || 'cs_esi_shrd_nonprod'
const APP_ROLE = process.env.WORKBENCH_DB_APP_ROLE || 'cs_esi_service'
// Tables created by this application; other objects owned by the same role belong to other projects.
const TABLES = [
  'organizations', 'workbench_users', 'apis', 'api_tags', 'downloads', 'uploads', 'usage_stats', 'api_usage_events', 'api_call_logs',
  'workbench_audit_log', 'api_access_grants', 'api_discoverability', 'api_access_requests',
  'catalog_sources', 'discovered_apis', 'api_documents', 'api_environments', 'workbench_settings',
  'workbench_submissions', 'workbench_submission_documents', 'workbench_quotes', 'workbench_policies', 'workbench_policy_exposures',
  'workbench_claims', 'workbench_claim_reserves', 'workbench_claim_payments', 'workbench_class_codes',
]
const STANDALONE_SEQUENCES = ['workbench_submission_seq', 'workbench_document_seq', 'workbench_quote_seq', 'workbench_policy_seq', 'workbench_claim_seq', 'workbench_reserve_seq', 'workbench_payment_seq']

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = path.join(root, 'database')
fs.mkdirSync(path.join(outDir, 'export'), { recursive: true })

const pool = new pg.Pool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : undefined })
const q = async (sql, params) => (await pool.query(sql, params)).rows
const ident = (name) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`)
const literal = (value) => `'${String(value).replace(/'/g, "''")}'`

const present = new Set((await q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`, [TABLES])).map((r) => r.relname))
const tables = TABLES.filter((name) => present.has(name))
const stamp = new Date().toISOString()

// ---------- schema ----------
const schema = [
  `-- Developer Workbench schema (PolicyODS.public), generated ${stamp} from the live system catalog.`,
  `-- Idempotent: safe to re-run. Owner role: ${OWNER}. App role granted at the end: ${APP_ROLE}.`,
  `-- Missing in this database (not generated): ${TABLES.filter((name) => !present.has(name)).join(', ') || 'none'}`,
  'BEGIN;',
  '',
  '-- Standalone sequences',
]
const seqs = await q(`SELECT c.relname, s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcache, s.seqcycle, format_type(s.seqtypid, NULL) AS type
  FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = ANY($1) ORDER BY c.relname`, [STANDALONE_SEQUENCES])
for (const s of seqs) schema.push(`CREATE SEQUENCE IF NOT EXISTS ${ident(s.relname)} AS ${s.type} START ${s.seqstart} INCREMENT ${s.seqincrement} MINVALUE ${s.seqmin} MAXVALUE ${s.seqmax} CACHE ${s.seqcache}${s.seqcycle ? ' CYCLE' : ''};`)

const foreignKeys = []
for (const table of tables) {
  const cols = await q(`SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS def, a.attidentity, a.attgenerated
    FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, [table])
  const cons = await q(`SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = ('public.' || quote_ident($1))::regclass ORDER BY contype, conname`, [table])
  const lines = cols.map((c) => {
    let line = `  ${ident(c.attname)} ${c.def?.startsWith('nextval(') && /integer|bigint/.test(c.type) ? (c.type === 'bigint' ? 'BIGSERIAL' : 'SERIAL') : c.type}`
    if (c.attidentity) line += ` GENERATED ${c.attidentity === 'a' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`
    else if (c.attgenerated === 's') line += ` GENERATED ALWAYS AS (${c.def}) STORED`
    else if (c.def && !c.def.startsWith('nextval(')) line += ` DEFAULT ${c.def}`
    if (c.attnotnull && !/SERIAL$/.test(line)) line += ' NOT NULL'
    return line
  })
  for (const c of cons) {
    if (c.contype === 'f') foreignKeys.push({ table, ...c })
    else if (['p', 'u', 'c', 'x'].includes(c.contype)) lines.push(`  CONSTRAINT ${ident(c.conname)} ${c.def}`)
  }
  schema.push('', `-- ${table}`, `CREATE TABLE IF NOT EXISTS ${ident(table)} (`, lines.join(',\n'), ');')
  const indexes = await q(`SELECT pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = ('public.' || quote_ident($1))::regclass AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid) ORDER BY c.relname`, [table])
  for (const ix of indexes) schema.push(`${ix.def.replace(/^CREATE (UNIQUE )?INDEX /, 'CREATE $1INDEX IF NOT EXISTS ')};`)
}

if (foreignKeys.length) {
  schema.push('', '-- Foreign keys (added after all tables exist)')
  for (const fk of foreignKeys) {
    schema.push(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = ${literal(fk.conname)}) THEN ALTER TABLE ${ident(fk.table)} ADD CONSTRAINT ${ident(fk.conname)} ${fk.def}; END IF; END $$;`)
  }
}

schema.push(
  '',
  `-- Ownership and access for the app role (session runs as ${APP_ROLE} in this database)`,
  ...tables.map((t) => `ALTER TABLE ${ident(t)} OWNER TO ${OWNER};`),
  `GRANT USAGE ON SCHEMA public TO ${APP_ROLE};`,
  ...tables.map((t) => `GRANT SELECT, INSERT, UPDATE, DELETE ON ${ident(t)} TO ${APP_ROLE};`),
  `GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE};`,
  `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE};`,
  `ALTER DEFAULT PRIVILEGES FOR ROLE ${OWNER} IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${APP_ROLE};`,
  '',
  'COMMIT;',
  '',
)
fs.writeFileSync(path.join(outDir, 'workbench-schema.sql'), schema.join('\n'))

// ---------- data ----------
const data = [
  `-- Developer Workbench data (PolicyODS.public), generated ${stamp}.`,
  '-- Run after workbench-schema.sql. Rows are inserted via json_populate_record so every type (jsonb, arrays, bytea, timestamps) round-trips exactly.',
  '-- Contains internal data (users, audit log, uploaded documents): keep out of source control.',
  'BEGIN;',
  "SET session_replication_role = replica; -- load in any order without FK checks",
]
const skipped = []
let total = 0
for (const table of tables) {
  try {
    const rows = await q(`SELECT row_to_json(t)::text AS j FROM ${ident(table)} t`)
    data.push('', `-- ${table}: ${rows.length} rows`)
    for (const r of rows) data.push(`INSERT INTO ${ident(table)} SELECT * FROM json_populate_record(NULL::${ident(table)}, ${literal(r.j)}) ON CONFLICT DO NOTHING;`)
    total += rows.length
    const serial = (await q(`SELECT a.attname, pg_get_serial_sequence('public.' || quote_ident($1), a.attname) AS seq FROM pg_attribute a WHERE a.attrelid = ('public.' || quote_ident($1))::regclass AND a.attnum > 0 AND NOT a.attisdropped`, [table])).filter((c) => c.seq)
    for (const c of serial) data.push(`SELECT setval(${literal(c.seq)}, GREATEST(COALESCE((SELECT MAX(${ident(c.attname)}) FROM ${ident(table)}), 0), 1));`)
  } catch (error) {
    skipped.push(`${table} (${error.message})`)
    data.push('', `-- ${table}: NOT EXPORTED - ${error.message}`)
  }
}
data.push('', "SET session_replication_role = origin;", 'COMMIT;', '')
fs.writeFileSync(path.join(outDir, 'export', 'workbench-data.sql'), data.join('\n'))
await pool.end()

console.log(`schema: ${tables.length} tables, ${seqs.length} standalone sequences, ${foreignKeys.length} foreign keys -> database/workbench-schema.sql`)
console.log(`data: ${total} rows from ${tables.length - skipped.length} tables -> database/export/workbench-data.sql`)
if (skipped.length) console.log(`data not exported for ${skipped.length} tables:\n  ${skipped.join('\n  ')}`)
