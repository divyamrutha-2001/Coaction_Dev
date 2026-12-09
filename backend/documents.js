// Supporting documents per API. Uploaded files are untrusted: validated by extension + magic bytes,
// always served with nosniff, and only previewed for PDF / plain text.
import { assertSpecVisible, recordAudit } from './authz.js'
import { createHash } from 'node:crypto'
import { listCatalogApis } from './catalog.js'

const MAX_BYTES = 10 * 1024 * 1024
const TYPES = {
  pdf: { mime: 'application/pdf', preview: 'pdf' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', preview: null },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', preview: null },
  md: { mime: 'text/markdown', preview: 'text' },
  txt: { mime: 'text/plain', preview: 'text' },
}
const CATEGORIES = ['Integration Guide', 'Error Reference', 'Security', 'Release Notes', 'Contract / SLA', 'Test Data', 'Other']

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

function cleanName(raw) {
  let name = ''
  try { name = decodeURIComponent(String(raw || '')) } catch { name = String(raw || '') }
  name = name.split(/[\\/]/).pop().replace(/[\u0000-\u001f"<>|:*?]/g, '').trim().slice(0, 200)
  if (!name || name.startsWith('.')) throw fail(400, 'A valid file name is required.')
  return name
}

// Content must match the extension; renamed executables or archives are rejected.
function validContent(ext, buf) {
  if (ext === 'pdf') return buf.subarray(0, 5).toString('latin1') === '%PDF-'
  if (ext === 'docx' || ext === 'xlsx') {
    if (buf.readUInt32LE(0) !== 0x04034b50) return false
    const listing = buf.toString('latin1')
    return listing.includes('[Content_Types].xml') && listing.includes(ext === 'docx' ? 'word/' : 'xl/')
  }
  if (buf.includes(0)) return false
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return true
  } catch {
    return false
  }
}

export function suggestCategory(name) {
  const n = name.toLowerCase()
  if (/error|fault|troubleshoot/.test(n)) return 'Error Reference'
  if (/secur|auth|oauth|token|cert/.test(n)) return 'Security'
  if (/release|changelog|change-log|version/.test(n)) return 'Release Notes'
  if (/contract|agreement|sla|terms/.test(n)) return 'Contract / SLA'
  if (/test|sample|example|mock|data/.test(n)) return 'Test Data'
  if (/guide|onboard|integration|readme|how-?to|manual|spec/.test(n)) return 'Integration Guide'
  return 'Other'
}

export async function ensureDocumentsSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS api_documents (
      id SERIAL PRIMARY KEY,
      spec_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      category TEXT NOT NULL DEFAULT 'Other',
      description TEXT,
      content BYTEA NOT NULL,
      uploaded_by TEXT NOT NULL,
      uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      shared_with TEXT[] NOT NULL DEFAULT '{}',
      scan_status TEXT NOT NULL DEFAULT 'NOT_SCANNED'
    )
  `)
  await query('CREATE INDEX IF NOT EXISTS api_documents_spec_idx ON api_documents (spec_id)')
  // Smart upload metadata (approved 2026-11-18; production via backend/migrations/2026-11-18-document-metadata.sql).
  await query(`
    ALTER TABLE api_documents
      ADD COLUMN IF NOT EXISTS title TEXT,
      ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}',
      ADD COLUMN IF NOT EXISTS doc_version TEXT,
      ADD COLUMN IF NOT EXISTS review_date DATE,
      ADD COLUMN IF NOT EXISTS content_hash TEXT,
      ADD COLUMN IF NOT EXISTS previous_id INTEGER,
      ADD COLUMN IF NOT EXISTS comments JSONB NOT NULL DEFAULT '[]'::jsonb
  `)
  await query('CREATE INDEX IF NOT EXISTS api_documents_hash_idx ON api_documents (spec_id, content_hash)')
  await query(`UPDATE api_documents SET content_hash = encode(sha256(content), 'hex') WHERE content_hash IS NULL`)
  console.log('✓ Ensured api_documents table exists')
}

export const COMMENT_TEMPLATES = ['Initial upload', 'Updated version', 'For reference', 'Ready for review', 'Integration instructions', 'Field mapping updated', 'Requirements updated']

const META = 'id, spec_id, file_name, file_type, size_bytes, category, description, uploaded_by, uploaded_at, shared_with, scan_status, title, tags, doc_version, review_date, content_hash, previous_id, comments'

function header(req, name, max) {
  let value = ''
  try { value = decodeURIComponent(String(req.get(name) || '')) } catch { value = '' }
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
}

function shape(row, internal) {
  const base = {
    id: row.id,
    fileName: row.file_name,
    fileType: row.file_type,
    sizeBytes: row.size_bytes,
    category: row.category,
    description: row.description,
    uploadedAt: row.uploaded_at,
    previewable: Boolean(TYPES[row.file_type]?.preview),
    scanStatus: row.scan_status,
    title: row.title || row.file_name,
    version: row.doc_version,
  }
  // Tags, review dates, hashes, history and comments stay internal.
  return internal
    ? { ...base, uploadedBy: row.uploaded_by, sharedWith: row.shared_with, tags: row.tags || [], reviewDate: row.review_date, contentHash: row.content_hash, previousId: row.previous_id, comments: row.comments || [] }
    : base
}

const isInternal = (principal) => principal.level === 'admin' || principal.level === 'internal'

// External callers need an active API grant AND an explicit share; anything else looks like "not found".
async function loadAuthorized(query, principal, id) {
  const { rows } = await query(`SELECT * FROM api_documents WHERE id = $1`, [id])
  const doc = rows[0]
  if (!doc) throw fail(404, 'Document not found.')
  if (!isInternal(principal)) {
    if (!doc.shared_with.includes(principal.orgId)) throw fail(404, 'Document not found.')
    await assertSpecVisible(query, principal, doc.spec_id)
  }
  // No scanner is wired up yet; DOCUMENT_SCAN_REQUIRED=false lets non-prod serve unscanned files.
  if (process.env.NODE_ENV === 'production' && process.env.DOCUMENT_SCAN_REQUIRED !== 'false' && doc.scan_status !== 'CLEAN') {
    throw fail(423, 'This document is awaiting a malware scan.')
  }
  return doc
}

function sendFile(res, doc, inline) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  res.setHeader('Cache-Control', 'private, no-store')
  const encoded = encodeURIComponent(doc.file_name)
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`)
  const type = inline ? (doc.file_type === 'pdf' ? 'application/pdf' : 'text/plain; charset=utf-8') : 'application/octet-stream'
  res.type(type).send(doc.content)
}

export function registerDocumentRoutes(app, { query, express }) {
  app.get('/api/apis/:specId/documents', async (req, res, next) => {
    try {
      const principal = req.principal
      await assertSpecVisible(query, principal, req.params.specId)
      const internal = isInternal(principal)
      const { rows } = internal
        ? await query(`SELECT ${META} FROM api_documents WHERE spec_id = $1 ORDER BY uploaded_at DESC`, [req.params.specId])
        : await query(`SELECT ${META} FROM api_documents WHERE spec_id = $1 AND $2 = ANY(shared_with) ORDER BY uploaded_at DESC`, [req.params.specId, principal.orgId])
      res.json({ categories: CATEGORIES, commentTemplates: COMMENT_TEMPLATES, documents: rows.map((row) => shape(row, internal)) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/apis/:specId/documents', express.raw({ type: 'application/octet-stream', limit: MAX_BYTES }), async (req, res, next) => {
    try {
      const principal = req.principal
      if (!isInternal(principal)) throw fail(403, 'Only Coaction users can upload documents.')
      if (!(await listCatalogApis()).some((item) => item.id === req.params.specId)) throw fail(404, 'API not found.')
      const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
      if (!buf.length) throw fail(400, 'The file is empty.')
      const fileName = cleanName(req.get('x-file-name'))
      const ext = fileName.includes('.') ? fileName.split('.').pop().toLowerCase() : ''
      if (!TYPES[ext]) throw fail(415, 'Allowed file types: PDF, DOCX, XLSX, MD, TXT.')
      if (!validContent(ext, buf)) throw fail(415, `The file content does not match a .${ext} file.`)
      const requested = String(req.get('x-category') || '')
      const category = CATEGORIES.includes(requested) ? requested : suggestCategory(fileName)
      const description = header(req, 'x-description', 500)
      const hash = createHash('sha256').update(buf).digest('hex')
      const duplicate = (await query('SELECT id, title, file_name FROM api_documents WHERE spec_id = $1 AND content_hash = $2 LIMIT 1', [req.params.specId, hash])).rows[0]
      if (duplicate) {
        const error = fail(409, `An identical file is already uploaded as "${duplicate.title || duplicate.file_name}".`)
        error.details = { duplicateOf: duplicate.id }
        throw error
      }
      const previousId = Number.parseInt(req.get('x-previous-id'), 10) || null
      if (previousId) {
        const previous = (await query('SELECT spec_id FROM api_documents WHERE id = $1', [previousId])).rows[0]
        if (!previous || previous.spec_id !== req.params.specId) throw fail(400, 'The previous version must belong to the same API.')
      }
      const title = header(req, 'x-title', 200) || fileName.replace(/\.[^.]+$/, '')
      const tags = [...new Set(header(req, 'x-tags', 600).split(',').map((tag) => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 12)
      const version = header(req, 'x-version', 40) || null
      const reviewRaw = header(req, 'x-review-date', 10)
      const reviewDate = /^\d{4}-\d{2}-\d{2}$/.test(reviewRaw) && !Number.isNaN(Date.parse(reviewRaw)) ? reviewRaw : null
      const templates = header(req, 'x-comment-templates', 400).split(',').map((value) => value.trim()).filter((value) => COMMENT_TEMPLATES.includes(value))
      const commentText = header(req, 'x-comment', 1000)
      const comments = templates.length || commentText ? [{ by: principal.email, at: new Date().toISOString(), templates, text: commentText || null }] : []
      const { rows } = await query(
        `INSERT INTO api_documents (spec_id, file_name, file_type, size_bytes, category, description, content, uploaded_by, title, tags, doc_version, review_date, content_hash, previous_id, comments)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb) RETURNING ${META}`,
        [req.params.specId, fileName, ext, buf.length, category, description || null, buf, principal.email, title, tags, version, reviewDate, hash, previousId, JSON.stringify(comments)],
      )
      await recordAudit(query, { actor: principal.email, action: 'DOC_UPLOADED', targetType: 'document', targetId: rows[0].id, details: { specId: req.params.specId, fileName, previousId } })
      res.status(201).json(shape(rows[0], true))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/documents/:id/download', async (req, res, next) => {
    try {
      sendFile(res, await loadAuthorized(query, req.principal, req.params.id), false)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/documents/:id/preview', async (req, res, next) => {
    try {
      const doc = await loadAuthorized(query, req.principal, req.params.id)
      if (!TYPES[doc.file_type]?.preview) throw fail(415, 'Preview is available for PDF, MD and TXT only. Download the file instead.')
      sendFile(res, doc, true)
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/documents/:id', async (req, res, next) => {
    try {
      const { rows } = await query('DELETE FROM api_documents WHERE id = $1 RETURNING id, spec_id, file_name', [req.params.id])
      if (!rows[0]) throw fail(404, 'Document not found.')
      await recordAudit(query, { actor: req.principal.email, action: 'DOC_DELETED', targetType: 'document', targetId: rows[0].id, details: { specId: rows[0].spec_id, fileName: rows[0].file_name } })
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  // Sharing requires an external org that already holds an active grant for the document's API.
  app.put('/api/documents/:id/shares/:orgId', async (req, res, next) => {
    try {
      const { id, orgId } = req.params
      const doc = (await query('SELECT spec_id FROM api_documents WHERE id = $1', [id])).rows[0]
      if (!doc) throw fail(404, 'Document not found.')
      const org = (await query('SELECT type FROM organizations WHERE id = $1', [orgId])).rows[0]
      if (!org || org.type !== 'external') throw fail(400, 'Documents can only be shared with external organizations.')
      const grant = await query('SELECT 1 FROM api_access_grants WHERE organization_id = $1 AND spec_id = $2', [orgId, doc.spec_id])
      if (!grant.rowCount) throw fail(409, 'The organization needs an active grant for this API before documents can be shared.')
      await query(`UPDATE api_documents SET shared_with = array_append(shared_with, $2) WHERE id = $1 AND NOT ($2 = ANY(shared_with))`, [id, orgId])
      await recordAudit(query, { actor: req.principal.email, action: 'DOC_SHARED', orgId, targetType: 'document', targetId: id })
      res.json({ ok: true })
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/documents/:id/shares/:orgId', async (req, res, next) => {
    try {
      const { rowCount } = await query('UPDATE api_documents SET shared_with = array_remove(shared_with, $2) WHERE id = $1 AND $2 = ANY(shared_with)', [req.params.id, req.params.orgId])
      if (rowCount) await recordAudit(query, { actor: req.principal.email, action: 'DOC_UNSHARED', orgId: req.params.orgId, targetType: 'document', targetId: req.params.id })
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })
}
