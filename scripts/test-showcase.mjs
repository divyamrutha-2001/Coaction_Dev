// Open showcase checks (AUTH_MODE=demo, DEMO_OPEN=true, read-only) against a running backend. Makes no database changes.
// Run: node scripts/test-showcase.mjs
const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, pass ? '' : detail)
}

async function call(method, path, token, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json = null
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  return { status: res.status, json }
}
const switchTo = async (persona) => (await call('POST', '/api/auth/dev/persona', null, { persona })).json?.token

const config = (await call('GET', '/api/auth/config')).json
check('open showcase, read-only', config?.mode === 'demo' && config?.showcase === true && config?.readOnly === true, JSON.stringify(config))

const visitor = (await call('GET', '/api/auth/me')).json?.user
check('visitor without sign-in = Coaction Administrator', visitor?.level === 'admin' && visitor?.organizationId === 'coaction', JSON.stringify(visitor))
check('visitor reads dashboard', (await call('GET', '/api/dashboard')).status === 200)
check('visitor reads admin pages', (await call('GET', '/api/organizations')).status === 200)
const personas = (await call('GET', '/api/auth/dev/personas')).json || []
check('three profiles offered', personas.map((p) => p.label).join(' | ') === 'Coaction Administrator | Coaction Developer | Stratosure Developer', JSON.stringify(personas))

const developer = await switchTo('employee')
const stratosure = await switchTo('external')
check('switch to Coaction Developer', (await call('GET', '/api/auth/me', developer)).json?.user?.level === 'internal')
check('switch to Stratosure Developer', (await call('GET', '/api/auth/me', stratosure)).json?.user?.organizationId === 'stratosure')
check('another visitor is unaffected', (await call('GET', '/api/auth/me')).json?.user?.level === 'admin')

check('developer: dashboard 200', (await call('GET', '/api/dashboard', developer)).status === 200)
check('developer: admin pages 403', (await call('GET', '/api/organizations', developer)).status === 403)
check('stratosure: dashboard 403', (await call('GET', '/api/dashboard', stratosure)).status === 403)
const grants = new Set(((await call('GET', '/api/organizations')).json || []).find((org) => org.id === 'stratosure')?.grants.map((g) => g.spec_id) || [])
const extApis = (await call('GET', '/api/apis', stratosure)).json || []
check('stratosure sees only granted APIs', extApis.length > 0 && extApis.every((api) => grants.has(api.id)), extApis.map((a) => a.id).join(','))
const hidden = ((await call('GET', '/api/apis')).json || []).find((api) => !grants.has(api.id))
check('stratosure: ungranted spec 404', (await call('GET', `/api/catalog/${hidden.id}/openapi`, stratosure)).status === 404)

const write = await call('POST', '/api/organizations', null, { name: '' })
check('read-only: admin write refused (403, before validation)', write.status === 403 && /read-only/.test(write.json?.message || ''), JSON.stringify(write))
check('read-only: developer write refused', (await call('POST', '/api/organizations', developer, { name: '' })).status === 403)
check('assistant still answers', (await call('POST', '/api/assistant', null, { question: 'What does BookingAPI do?' })).status === 200)

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed')
process.exit(failed ? 1 : 0)
