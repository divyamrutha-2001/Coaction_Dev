// Deterministic document metadata suggestions, computed in the browser. Nothing leaves the machine and nothing is invented:
// values come only from the file name, the API's own tags, and text that is actually in the file.

const CATEGORY_RULES = [
  ['Error Reference', /error|fault|troubleshoot/],
  ['Security', /secur|auth|oauth|token|cert/],
  ['Release Notes', /release|changelog|change-log/],
  ['Contract / SLA', /contract|agreement|\bsla\b|terms/],
  ['Test Data', /test|sample|example|mock|\bdata\b/],
  ['Integration Guide', /guide|onboard|integration|readme|how-?to|manual|spec|mapping/],
]

const TAG_RULES = [
  ['Field mapping', /mapping|field[\s_-]?map/],
  ['Errors', /error|fault/],
  ['Security', /secur|auth|oauth|token/],
  ['Test data', /sample|test[\s_-]?data|mock/],
  ['Release notes', /release|changelog/],
  ['Requirements', /requirement|\bbrd\b|\bfrd\b/],
  ['Onboarding', /onboard|getting[\s_-]?started/],
]

const VERSION_IN_NAME = /(?:^|[\s_.-])v(?:er(?:sion)?)?[\s_.-]?(\d+(?:\.\d+){0,2})(?=$|[\s_.-])/i
const VERSION_IN_TEXT = /^\s*(?:document\s+)?version\s*[:#-]\s*v?(\d+(?:\.\d+){0,3})\b/im

export function sha256Hex(buffer) {
  return crypto.subtle.digest('SHA-256', buffer).then((digest) => [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join(''))
}

export function titleFromName(fileName) {
  const base = fileName.replace(/\.[^.]+$/, '').replace(VERSION_IN_NAME, ' ').replace(/[_.-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return base ? base.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : fileName
}

export const normalizeTitle = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

// Minimal ZIP reader for DOCX/XLSX parts; inflates with the browser's built-in DecompressionStream.
async function zipEntry(buffer, wanted) {
  const view = new DataView(buffer)
  let eocd = -1
  for (let i = buffer.byteLength - 22; i >= Math.max(0, buffer.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return null
  const count = view.getUint16(eocd + 10, true)
  let at = view.getUint32(eocd + 16, true)
  const decoder = new TextDecoder()
  for (let n = 0; n < count && at + 46 <= buffer.byteLength; n += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) return null
    const method = view.getUint16(at + 10, true)
    const size = view.getUint32(at + 20, true)
    const nameLength = view.getUint16(at + 28, true)
    const extraLength = view.getUint16(at + 30, true)
    const commentLength = view.getUint16(at + 32, true)
    const local = view.getUint32(at + 42, true)
    const name = decoder.decode(new Uint8Array(buffer, at + 46, nameLength))
    if (name === wanted) {
      const dataStart = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const data = new Uint8Array(buffer, dataStart, size)
      if (method === 0) return decoder.decode(data)
      if (method !== 8 || typeof DecompressionStream === 'undefined') return null
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
      return new Response(stream).text()
    }
    at += 46 + nameLength + extraLength + commentLength
  }
  return null
}

const xmlText = (xml, tag) => {
  const match = String(xml || '').match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`))
  return match ? decodeXml(match[1]).trim() : ''
}
const decodeXml = (value) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

function docxParagraphs(xml) {
  return [...String(xml || '').matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((p) => decodeXml([...p[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join('')).trim())
    .filter(Boolean)
}

function firstParagraph(lines, skip) {
  for (const line of lines) {
    const text = line.replace(/^#+\s*/, '').replace(/[*_`>]/g, '').trim()
    if (text.length < 25 || normalizeTitle(text) === normalizeTitle(skip) || /^version\s*[:#-]/i.test(text)) continue
    return text.length > 220 ? `${text.slice(0, 217).replace(/\s+\S*$/, '')}…` : text
  }
  return ''
}

// Reads only what the file states. PDFs: title/version from the document info dictionary when stored uncompressed.
async function readContent(file, ext) {
  const out = { title: '', version: '', description: '', text: '' }
  if (file.size > 10 * 1024 * 1024) return out
  if (ext === 'md' || ext === 'txt') {
    const text = (await file.text()).slice(0, 200000)
    out.text = text
    const heading = ext === 'md' ? text.match(/^#\s+(.+)$/m)?.[1]?.trim() : ''
    out.title = heading || ''
    out.version = text.match(VERSION_IN_TEXT)?.[1] || ''
    out.description = firstParagraph(text.split(/\r?\n\s*\r?\n|\r?\n/), out.title)
    return out
  }
  const buffer = await file.arrayBuffer()
  if (ext === 'docx' || ext === 'xlsx') {
    const core = await zipEntry(buffer, 'docProps/core.xml').catch(() => null)
    out.title = xmlText(core, 'dc:title')
    out.version = xmlText(core, 'cp:version')
    if (ext === 'docx') {
      const paragraphs = docxParagraphs(await zipEntry(buffer, 'word/document.xml').catch(() => null))
      out.text = paragraphs.join('\n').slice(0, 200000)
      out.version ||= out.text.match(VERSION_IN_TEXT)?.[1] || ''
      out.description = firstParagraph(paragraphs, out.title || paragraphs[0])
    }
    return out
  }
  if (ext === 'pdf') {
    const head = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 65536)))
    const tail = new TextDecoder('latin1').decode(new Uint8Array(buffer, Math.max(0, buffer.byteLength - 65536)))
    const info = `${head}\n${tail}`
    const title = info.match(/\/Title\s*\(((?:\\.|[^\\)])*)\)/)?.[1]
    if (title && /^[\x20-\x7e]+$/.test(title)) out.title = title.replace(/\\(.)/g, '$1').trim()
  }
  return out
}

function suggestCategory(haystack) {
  return CATEGORY_RULES.find(([, rule]) => rule.test(haystack))?.[0] || 'Other'
}

export async function suggestMetadata(file, { apiTags = [] } = {}) {
  const ext = file.name.split('.').pop().toLowerCase()
  const content = await readContent(file, ext).catch(() => ({ title: '', version: '', description: '', text: '' }))
  const nameText = file.name.toLowerCase().replace(/[_.-]+/g, ' ')
  const haystack = `${nameText} ${content.title.toLowerCase()}`
  const fullText = `${haystack} ${content.text.slice(0, 50000).toLowerCase()}`
  const tags = [
    ...apiTags.filter((tag) => tag && new RegExp(`\\b${tag.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(fullText)),
    ...TAG_RULES.filter(([, rule]) => rule.test(haystack)).map(([tag]) => tag),
  ]
  return {
    title: content.title || titleFromName(file.name),
    titleSource: content.title ? 'document' : 'file name',
    category: suggestCategory(haystack),
    tags: [...new Set(tags)].slice(0, 8),
    version: file.name.match(VERSION_IN_NAME)?.[1] || content.version || '',
    description: content.description,
    hash: await sha256Hex(await file.arrayBuffer()),
  }
}
