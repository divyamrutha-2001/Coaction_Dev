// Supporting-document security checks against a running dev backend. Run: node scripts/test-documents.mjs
// Uploads small test files to one existing API; every document and grant created here is removed before exit.
const BASE = process.env.WORKBENCH_URL || 'http://localhost:8787'
const SPEC = 'appetite-check-api'
const OTHER = 'bind-api'
let failed = 0
const check = (name, pass, detail = '') => {
  if (!pass) failed += 1
  console.log(pass ? 'PASS' : 'FAIL', name, detail)
}

async function call(method, path, token, { body, headers = {} } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body,
  })
  const buf = Buffer.from(await res.arrayBuffer())
  let json = null
  try { json = JSON.parse(buf.toString('utf8')) } catch { json = null }
  return { status: res.status, json, buf, headers: res.headers }
}
const upload = (token, spec, name, content, extra = {}) => call('POST', `/api/apis/${spec}/documents`, token, {
  body: content,
  headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(name), ...extra },
})

async function login(persona) {
  const res = await call('POST', '/api/auth/dev/persona', null, { body: JSON.stringify(['admin', 'employee', 'unassigned'].includes(persona) ? { persona } : { persona: 'external', organizationId: persona }), headers: { 'Content-Type': 'application/json' } })
  if (res.status !== 200) throw new Error(`persona ${persona} failed: ${res.status}`)
  return res.json.token
}

const admin = await login('admin')
const employee = await login('employee')
const ext = await login('stratosure')
const unassigned = await login('unassigned')
const created = []
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')

try {
  await call('DELETE', `/api/organizations/stratosure/grants/${SPEC}`, admin)

  // Upload rules
  const txt = await upload(employee, SPEC, 'Integration guide.txt', Buffer.from('Hello <script>alert(1)</script>'), { 'X-Description': encodeURIComponent('Test doc') })
  check('employee uploads TXT → 201', txt.status === 201, JSON.stringify(txt.json))
  if (txt.json?.id) created.push(txt.json.id)
  check('category auto-suggested from filename', txt.json?.category === 'Integration Guide', txt.json?.category)
  check('metadata auto-populated', txt.json?.uploadedBy?.startsWith('dev.employee') && txt.json?.sizeBytes > 0 && txt.json?.fileType === 'txt')
  check('new document is internal-only', Array.isArray(txt.json?.sharedWith) && txt.json.sharedWith.length === 0)
  const p = await upload(admin, SPEC, 'errors.pdf', pdf)
  check('admin uploads PDF → 201', p.status === 201)
  if (p.json?.id) created.push(p.json.id)
  const bad = []
  for (const [label, name, content] of [
    ['disallowed extension', 'run.exe', Buffer.from('MZ')],
    ['EXE renamed .pdf', 'fake.pdf', Buffer.from('MZ\x90\x00')],
    ['zip renamed .docx (no word/)', 'fake.docx', Buffer.from('PK\x03\x04[Content_Types].xml')],
    ['binary renamed .txt', 'bin.txt', Buffer.from([0, 1, 2, 3])],
    ['path traversal name', '..%2F..%2Fetc%2Fpasswd.txt', Buffer.from('x')],
  ]) {
    const res = await upload(admin, SPEC, decodeURIComponent(name), content)
    if (res.status === 201) { created.push(res.json.id); bad.push(label) }
    if (label === 'path traversal name' && res.status === 201) check('path traversal name sanitized', !res.json.fileName.includes('/') && !res.json.fileName.includes('..'), res.json.fileName)
    else check(`rejects ${label}`, res.status === 415 || res.status === 400, `status ${res.status}`)
  }
  const big = await upload(admin, SPEC, 'big.txt', Buffer.alloc(10 * 1024 * 1024 + 1, 97))
  check('rejects file over 10 MB → 413', big.status === 413, `status ${big.status}`)
  check('upload to unknown API → 404', (await upload(admin, 'no-such-api', 'a.txt', Buffer.from('x'))).status === 404)
  check('external cannot upload', (await upload(ext, SPEC, 'x.txt', Buffer.from('x'))).status === 403)
  check('unassigned cannot upload', (await upload(unassigned, SPEC, 'x.txt', Buffer.from('x'))).status === 403)

  const docId = txt.json.id
  const pdfId = p.json.id

  // Serving headers
  const dl = await call('GET', `/api/documents/${docId}/download`, employee)
  check('internal download 200 as attachment + nosniff', dl.status === 200 && /attachment/.test(dl.headers.get('content-disposition')) && dl.headers.get('x-content-type-options') === 'nosniff' && dl.headers.get('content-type').startsWith('application/octet-stream'))
  const pv = await call('GET', `/api/documents/${pdfId}/preview`, employee)
  check('PDF preview served as application/pdf with sandbox CSP', pv.status === 200 && pv.headers.get('content-type').startsWith('application/pdf') && /sandbox/.test(pv.headers.get('content-security-policy')))
  const tv = await call('GET', `/api/documents/${docId}/preview`, employee)
  check('TXT preview served as text/plain', tv.status === 200 && tv.headers.get('content-type').startsWith('text/plain'))

  // External access: needs grant AND share
  check('external list without grant → 404', (await call('GET', `/api/apis/${SPEC}/documents`, ext)).status === 404)
  check('external download without grant → 404', (await call('GET', `/api/documents/${docId}/download`, ext)).status === 404)
  check('share without grant → 409', (await call('PUT', `/api/documents/${docId}/shares/stratosure`, admin)).status === 409)
  check('share with internal org → 400', (await call('PUT', `/api/documents/${docId}/shares/coaction`, admin)).status === 400)
  await call('PUT', `/api/organizations/stratosure/grants/${SPEC}`, admin)
  const unshared = await call('GET', `/api/apis/${SPEC}/documents`, ext)
  check('granted but not shared → empty list', unshared.status === 200 && unshared.json.documents.length === 0)
  check('granted but not shared → download 404', (await call('GET', `/api/documents/${docId}/download`, ext)).status === 404)
  check('employee cannot share', (await call('PUT', `/api/documents/${docId}/shares/stratosure`, employee)).status === 403)
  check('external cannot share', (await call('PUT', `/api/documents/${docId}/shares/stratosure`, ext)).status === 403)
  check('admin shares with granted org', (await call('PUT', `/api/documents/${docId}/shares/stratosure`, admin)).status === 200)
  const shared = await call('GET', `/api/apis/${SPEC}/documents`, ext)
  check('external sees only the shared doc', shared.json?.documents?.length === 1 && shared.json.documents[0].id === docId)
  check('external list hides uploader + share list', shared.json?.documents?.every((d) => !('uploadedBy' in d) && !('sharedWith' in d)))
  check('external downloads shared doc', (await call('GET', `/api/documents/${docId}/download`, ext)).status === 200)
  check('external cannot read unshared PDF', (await call('GET', `/api/documents/${pdfId}/preview`, ext)).status === 404)
  check('external cannot list other API docs', (await call('GET', `/api/apis/${OTHER}/documents`, ext)).status === 404)
  check('unassigned cannot download', (await call('GET', `/api/documents/${docId}/download`, unassigned)).status === 403)
  check('anonymous cannot download', (await call('GET', `/api/documents/${docId}/download`)).status === 401)

  // Revoking the API grant cuts document access immediately
  await call('DELETE', `/api/organizations/stratosure/grants/${SPEC}`, admin)
  check('revoked grant → shared doc 404', (await call('GET', `/api/documents/${docId}/download`, ext)).status === 404)

  // Delete rules + audit
  check('employee cannot delete', (await call('DELETE', `/api/documents/${pdfId}`, employee)).status === 403)
  check('external cannot delete', (await call('DELETE', `/api/documents/${pdfId}`, ext)).status === 403)
  const audit = (await call('GET', '/api/audit-log?limit=100', admin)).json
  const actions = new Set(audit.filter((e) => [String(docId), String(pdfId)].includes(e.target_id)).map((e) => e.action))
  for (const action of ['DOC_UPLOADED', 'DOC_SHARED']) check(`audit has ${action}`, actions.has(action))
  check('removed Sandbox execution → 410', (await call('POST', '/api/catalog/try', admin, { body: '{}', headers: { 'Content-Type': 'application/json' } })).status === 410)
} finally {
  for (const id of created) await call('DELETE', `/api/documents/${id}`, admin)
  await call('DELETE', `/api/organizations/stratosure/grants/${SPEC}`, admin)
  const left = await call('GET', `/api/apis/${SPEC}/documents`, admin)
  check('test documents removed', left.json?.documents?.every((d) => !created.includes(d.id)))
  const orgs = (await call('GET', '/api/organizations', admin)).json
  check('no grants left', orgs.every((o) => o.grants.length === 0))
}

console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
