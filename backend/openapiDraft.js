// Source-derived OpenAPI 3.0 drafts from verified ASP.NET Core evidence. Nothing is guessed: types not found in the
// repository stay "unresolved" and are reported; auth and responses come only from attributes/registrations in source.
import { attributeStart, clean, scanSource } from './discovery.js'

const lineAt = (text, index) => text.slice(0, index).split('\n').length

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options']

function resolveNode(spec, node, depth = 0) {
  if (typeof node?.$ref === 'string' && node.$ref.startsWith('#/') && depth < 8) {
    return resolveNode(spec, node.$ref.slice(2).split('/').reduce((obj, key) => obj?.[key], spec) || {}, depth + 1)
  }
  return node || {}
}

function fieldMap(spec, schema, prefix = '', out = {}, depth = 0) {
  const node = resolveNode(spec, schema)
  if (depth > 6 || !schema) return out
  for (const part of node.allOf || []) fieldMap(spec, part, prefix, out, depth + 1)
  if (node.items) return fieldMap(spec, node.items, `${prefix}[]`, out, depth + 1)
  const required = new Set(node.required || [])
  for (const [name, child] of Object.entries(node.properties || {})) {
    const key = prefix ? `${prefix}.${name}` : name
    const resolved = resolveNode(spec, child)
    out[key] = { type: resolved.type || (resolved.properties || resolved.allOf ? 'object' : ''), required: required.has(name), enum: resolved.enum }
    if (resolved.properties || resolved.allOf || resolved.items) fieldMap(spec, child, key, out, depth + 1)
  }
  return out
}

function operationsOf(spec) {
  const ops = new Map()
  for (const [path, item] of Object.entries(spec?.paths || {})) for (const method of HTTP_METHODS) if (item?.[method]) ops.set(`${method.toUpperCase()} ${path}`, item[method])
  return ops
}

const bodySchema = (content) => content && (content['application/json'] || Object.values(content)[0])?.schema
const successSchema = (op) => bodySchema(Object.entries(op.responses || {}).find(([code]) => /^2/.test(code))?.[1]?.content)

// Contract diff between two OpenAPI documents. Breaking = removed operation, new/now-required input,
// changed field type, removed request enum value, or removed success-response field.
export function diffSpecs(oldSpec, newSpec) {
  const details = []
  let breaking = false
  const flag = (text, isBreaking) => {
    details.push(isBreaking ? `Breaking: ${text}` : text)
    if (isBreaking) breaking = true
  }
  const before = operationsOf(oldSpec)
  const after = operationsOf(newSpec)
  for (const key of before.keys()) if (!after.has(key)) flag(`removed ${key}`, true)
  for (const key of after.keys()) if (!before.has(key)) flag(`added ${key}`, false)
  for (const [key, op] of after) {
    const old = before.get(key)
    if (!old) continue
    const oldParams = new Map((old.parameters || []).map((param) => [`${param.in}:${param.name}`, resolveNode(oldSpec, param)]))
    for (const raw of op.parameters || []) {
      const param = resolveNode(newSpec, raw)
      const prev = oldParams.get(`${param.in}:${param.name}`)
      if (param.required && !prev?.required) flag(`${key}: parameter "${param.name}" is now required`, true)
    }
    const reqOld = fieldMap(oldSpec, bodySchema(old.requestBody?.content))
    const reqNew = fieldMap(newSpec, bodySchema(op.requestBody?.content))
    for (const [field, now] of Object.entries(reqNew)) {
      const prev = reqOld[field]
      if (!prev && now.required) flag(`${key}: new required request field "${field}"`, true)
      else if (prev && now.required && !prev.required) flag(`${key}: request field "${field}" is now required`, true)
      else if (prev && prev.type && now.type && prev.type !== now.type) flag(`${key}: request field "${field}" changed ${prev.type} → ${now.type}`, true)
      else if (prev?.enum && now.enum && prev.enum.some((value) => !now.enum.includes(value))) flag(`${key}: request field "${field}" no longer accepts some values`, true)
      else if (!prev) flag(`${key}: optional request field "${field}" added`, false)
    }
    const resOld = fieldMap(oldSpec, successSchema(old))
    const resNew = fieldMap(newSpec, successSchema(op))
    for (const field of Object.keys(resOld)) if (!resNew[field]) flag(`${key}: response field "${field}" removed`, true)
    for (const [field, now] of Object.entries(resNew)) {
      const prev = resOld[field]
      if (!prev) flag(`${key}: response field "${field}" added`, false)
      else if (prev.type && now.type && prev.type !== now.type) flag(`${key}: response field "${field}" changed ${prev.type} → ${now.type}`, true)
    }
  }
  const ordered = [...details.filter((line) => line.startsWith('Breaking')), ...details.filter((line) => !line.startsWith('Breaking'))]
  return { changeType: breaking ? 'breaking' : details.length ? 'non-breaking' : 'documentation', breaking, details: ordered.slice(0, 25), total: details.length }
}

export function splitTopLevel(text, separator = ',') {
  const parts = []
  let depth = 0
  let current = ''
  for (const ch of text) {
    if ('<([{'.includes(ch)) depth += 1
    else if ('>)]}'.includes(ch)) depth -= 1
    if (ch === separator && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else current += ch
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function matchingBrace(masked, open) {
  let depth = 0
  for (let i = open; i < masked.length; i += 1) {
    if (masked[i] === '{') depth += 1
    else if (masked[i] === '}' && --depth === 0) return i
  }
  return masked.length - 1
}

// Parses `///` XML documentation that precedes a declaration.
export function xmlDoc(rawBlock) {
  const text = String(rawBlock).split('\n').map((line) => line.trim()).filter((line) => line.startsWith('///')).map((line) => line.slice(3).trim()).join(' ')
  if (!text) return null
  const plain = (value) => clean(String(value || '')
    .replace(/<see\s+(?:cref|langword|href)="(?:[A-Z]:)?([^"]+)"\s*\/>/g, '$1')
    .replace(/<(?:paramref|typeparamref)\s+name="([^"]+)"\s*\/>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' '), 1000)
  const tag = (name) => plain(text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1])
  const params = {}
  for (const match of text.matchAll(/<param\s+name="([^"]+)">([\s\S]*?)<\/param>/g)) params[match[1]] = plain(match[2])
  const responses = {}
  for (const match of text.matchAll(/<response\s+code="(\d{3})">([\s\S]*?)<\/response>/g)) responses[match[1]] = plain(match[2])
  return { summary: tag('summary'), remarks: tag('remarks'), returns: tag('returns'), params, responses }
}

const PRIMITIVES = {
  string: { type: 'string' }, String: { type: 'string' }, char: { type: 'string' }, Char: { type: 'string' },
  bool: { type: 'boolean' }, Boolean: { type: 'boolean' },
  byte: { type: 'integer', format: 'int32' }, sbyte: { type: 'integer', format: 'int32' }, short: { type: 'integer', format: 'int32' }, ushort: { type: 'integer', format: 'int32' },
  int: { type: 'integer', format: 'int32' }, Int32: { type: 'integer', format: 'int32' }, uint: { type: 'integer', format: 'int64' },
  long: { type: 'integer', format: 'int64' }, Int64: { type: 'integer', format: 'int64' }, ulong: { type: 'integer', format: 'int64' },
  float: { type: 'number', format: 'float' }, Single: { type: 'number', format: 'float' }, double: { type: 'number', format: 'double' }, Double: { type: 'number', format: 'double' },
  decimal: { type: 'number' }, Decimal: { type: 'number' },
  DateTime: { type: 'string', format: 'date-time' }, DateTimeOffset: { type: 'string', format: 'date-time' }, DateOnly: { type: 'string', format: 'date' },
  TimeOnly: { type: 'string', format: 'time' }, TimeSpan: { type: 'string' }, Guid: { type: 'string', format: 'uuid' }, Uri: { type: 'string', format: 'uri' },
  object: {}, Object: {}, dynamic: {}, JsonElement: {}, JsonNode: {}, JsonDocument: {}, JsonObject: { type: 'object' }, JsonArray: { type: 'array', items: {} },
}
const COLLECTIONS = new Set(['List', 'IList', 'IEnumerable', 'ICollection', 'IReadOnlyList', 'IReadOnlyCollection', 'HashSet', 'ISet', 'Collection', 'ReadOnlyCollection', 'ImmutableArray', 'ImmutableList'])
const DICTIONARIES = new Set(['Dictionary', 'IDictionary', 'IReadOnlyDictionary', 'ImmutableDictionary', 'SortedDictionary', 'ConcurrentDictionary'])
const WRAPPERS = new Set(['Task', 'ValueTask', 'ActionResult'])
const PROBLEM_TYPES = new Set(['ProblemDetails', 'ValidationProblemDetails'])

// Framework types with a documented JSON shape (Microsoft.AspNetCore.Mvc, RFC 7807).
const BUILTIN_SCHEMAS = {
  ProblemDetails: {
    type: 'object',
    description: 'RFC 7807 problem details (Microsoft.AspNetCore.Mvc.ProblemDetails).',
    properties: { type: { type: 'string', nullable: true }, title: { type: 'string', nullable: true }, status: { type: 'integer', format: 'int32', nullable: true }, detail: { type: 'string', nullable: true }, instance: { type: 'string', nullable: true } },
    additionalProperties: {},
  },
  ValidationProblemDetails: {
    allOf: [{ $ref: '#/components/schemas/ProblemDetails' }, { type: 'object', properties: { errors: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } } } }],
  },
}

export function unwrapReturnType(type) {
  let current = String(type || '').trim()
  for (;;) {
    const generic = current.match(/^([\w.]+)\s*<(.+)>$/)
    if (!generic || !WRAPPERS.has(generic[1].split('.').pop())) break
    current = generic[2].trim()
  }
  return /^(I?ActionResult|IResult|Task|ValueTask|void|IAsyncResult|Results<.*>)$/.test(current.split('.').pop()) ? '' : current
}

function withMeta(schema, meta) {
  const entries = Object.entries(meta).filter(([, value]) => value !== undefined && value !== '')
  if (!entries.length) return schema
  return schema.$ref ? { allOf: [schema], ...Object.fromEntries(entries) } : { ...schema, ...Object.fromEntries(entries) }
}

export function schemaForType(input, env) {
  let type = String(input || '').replace(/\s+/g, ' ').trim()
  let nullable = false
  if (type.endsWith('?')) {
    nullable = true
    type = type.slice(0, -1).trim()
  }
  let schema
  if (type.endsWith('[]')) schema = { type: 'array', items: schemaForType(type.slice(0, -2), env) }
  else {
    const generic = type.match(/^([\w.]+)\s*<(.+)>$/)
    if (generic) {
      const name = generic[1].split('.').pop()
      const args = splitTopLevel(generic[2])
      if (name === 'Nullable') return withMeta(schemaForType(args[0], env), { nullable: true })
      if (COLLECTIONS.has(name)) schema = { type: 'array', items: schemaForType(args[0], env) }
      else if (DICTIONARIES.has(name)) schema = { type: 'object', additionalProperties: schemaForType(args[1] || 'object', env) }
      else {
        env.unresolved.add(type)
        schema = { description: `Unresolved generic type "${type}" (not modeled from source).` }
      }
    } else {
      const name = type.split('.').pop()
      if (PRIMITIVES[name]) schema = { ...PRIMITIVES[name] }
      else if (env.models.has(name) || env.enums.has(name) || BUILTIN_SCHEMAS[name]) {
        env.refs.add(name)
        schema = { $ref: `#/components/schemas/${name}` }
      } else {
        env.unresolved.add(name)
        schema = { description: `Unresolved type "${name}" (not found in repository source).` }
      }
    }
  }
  return nullable ? withMeta(schema, { nullable: true }) : schema
}

// System.Text.Json naming policies (JsonCamelCaseNamingPolicy / snake / kebab lower).
export function applyNaming(name, policy) {
  if (policy === 'none') return name
  if (policy === 'snake' || policy === 'kebab') {
    const sep = policy === 'snake' ? '_' : '-'
    return name.replace(/([a-z0-9])([A-Z])/g, `$1${sep}$2`).replace(/([A-Z]+)([A-Z][a-z])/g, `$1${sep}$2`).toLowerCase()
  }
  const chars = [...name]
  if (!chars.length || chars[0] !== chars[0].toUpperCase() || chars[0] === chars[0].toLowerCase()) return name
  for (let i = 0; i < chars.length; i += 1) {
    const upper = (ch) => ch !== ch.toLowerCase()
    if (i === 1 && !upper(chars[i])) break
    if (i > 0 && i + 1 < chars.length && !upper(chars[i + 1])) {
      if (chars[i + 1] === ' ') chars[i] = chars[i].toLowerCase()
      break
    }
    chars[i] = chars[i].toLowerCase()
  }
  return chars.join('')
}

const TYPE_DECL_RE = /\b(class|record|struct)\s+([A-Za-z_]\w*)(\s*<[^>{;(]*>)?([^{;]*?)(\{|;)/g
const ENUM_RE = /\benum\s+([A-Za-z_]\w*)\s*(?::\s*\w+)?\s*\{/g
const PROP_RE = /\bpublic\s+((?:(?:required|virtual|override|new|sealed)\s+)*)([A-Za-z_][\w.]*(?:\s*<[^;{}=()]*?>)?(?:\[\])?\??)\s+([A-Za-z_]\w*)\s*(\{\s*(?:get|init|set)|=>)/g

function propertyFrom({ type, name, attrs, raw, modifiers = '' }) {
  return {
    name,
    type: clean(type, 200),
    attrs: clean(attrs, 2000),
    summary: xmlDoc(raw)?.summary || '',
    required: /\brequired\b/.test(modifiers) || /\b(Required|JsonRequired)\b/.test(attrs),
    jsonName: attrs.match(/\bJsonPropertyName\s*\(\s*"([^"]+)"/)?.[1] || '',
    ignore: /\bJsonIgnore\b(?!\s*\(\s*Condition\s*=\s*JsonIgnoreCondition\.(?:WhenWritingNull|WhenWritingDefault|Never))/.test(attrs),
  }
}

// Classes, records (incl. positional), structs and enums declared in one C# file.
export function parseModels(filePath, raw) {
  const { code, masked } = scanSource(raw)
  const decls = [...masked.matchAll(TYPE_DECL_RE)].map((match) => ({ match, open: match[5] === '{' ? match.index + match[0].length - 1 : -1 }))
  const ranges = decls.filter((decl) => decl.open >= 0).map((decl) => [decl.open, matchingBrace(masked, decl.open)])
  const models = []
  for (const { match, open } of decls) {
    const [, kind, name, generic, rest] = match
    if (generic) continue
    const attrStart = attributeStart(masked, match.index)
    const header = rest || ''
    const parenAt = header.indexOf('(')
    const baseText = (parenAt >= 0 ? header.slice(header.lastIndexOf(')') + 1) : header).split(':')[1] || ''
    const base = baseText.split(',')[0]?.trim().replace(/<.*$/, '').split('.').pop() || ''
    const props = []
    if (kind === 'record' && parenAt >= 0) {
      const start = match.index + match[0].indexOf('(', match[0].indexOf(name))
      const close = (() => { let depth = 0; for (let i = start; i < masked.length; i += 1) { if (masked[i] === '(') depth += 1; else if (masked[i] === ')' && --depth === 0) return i } return -1 })()
      for (const param of splitTopLevel(code.slice(start + 1, close))) {
        const attrs = (param.match(/\[[^\]]*\]/g) || []).join(' ')
        const bare = param.replace(/\[[^\]]*\]/g, '').replace(/=.*$/, '').trim()
        const m = bare.match(/^(.+?)\s+([A-Za-z_]\w*)$/)
        if (m) props.push(propertyFrom({ type: m[1], name: m[2], attrs, raw: '' }))
      }
    }
    if (open >= 0) {
      const close = matchingBrace(masked, open)
      const nested = ranges.filter(([s, e]) => s > open && e < close)
      const body = masked.slice(open + 1, close)
      for (const prop of body.matchAll(PROP_RE)) {
        const at = open + 1 + prop.index
        if (nested.some(([s, e]) => at > s && at < e)) continue
        const pStart = attributeStart(masked, at)
        props.push(propertyFrom({ type: prop[2], name: prop[3], attrs: code.slice(pStart, at), raw: raw.slice(pStart, at), modifiers: prop[1] }))
      }
    }
    models.push({ kind, name, base, file: filePath, line: lineAt(code, match.index), summary: xmlDoc(raw.slice(attrStart, match.index))?.summary || '', attrs: clean(code.slice(attrStart, match.index), 1000), props })
  }
  const enums = []
  for (const match of masked.matchAll(ENUM_RE)) {
    const open = match.index + match[0].length - 1
    const close = matchingBrace(masked, open)
    const attrStart = attributeStart(masked, match.index)
    let next = 0
    const members = splitTopLevel(code.slice(open + 1, close)).map((entry) => {
      const jsonName = entry.match(/\b(?:EnumMember\s*\(\s*Value\s*=|JsonStringEnumMemberName\s*\()\s*"([^"]+)"/)?.[1] || ''
      const bare = entry.replace(/\[[^\]]*\]/g, '').trim()
      const m = bare.match(/^([A-Za-z_]\w*)\s*(?:=\s*(.+))?$/)
      if (!m) return null
      const explicit = m[2] !== undefined ? Number(m[2].trim()) : null
      const value = m[2] === undefined ? next : Number.isInteger(explicit) ? explicit : null
      if (value !== null) next = value + 1
      return { name: m[1], value, jsonName }
    }).filter(Boolean)
    enums.push({ name: match[1], file: filePath, line: lineAt(code, match.index), summary: xmlDoc(raw.slice(attrStart, match.index))?.summary || '', stringConverter: /JsonStringEnumConverter/.test(code.slice(attrStart, match.index)), members })
  }
  return { models, enums }
}

// Project-wide registrations that change the wire contract.
export function parseProjectConfig(files) {
  const config = { jwt: null, naming: null, enumStrings: false, enumNaming: 'none', defaultVersion: '', versioning: false }
  for (const { path, raw } of files) {
    const { code } = scanSource(raw)
    const jwt = code.search(/\bAddJwtBearer\s*\(/)
    if (jwt >= 0 && !config.jwt) config.jwt = { file: path, line: lineAt(code, jwt) }
    const naming = code.match(/PropertyNamingPolicy\s*=\s*(?:JsonNamingPolicy\.(\w+)|null)/)
    if (naming && !config.naming) config.naming = !naming[1] ? 'none' : /Snake/i.test(naming[1]) ? 'snake' : /Kebab/i.test(naming[1]) ? 'kebab' : 'camel'
    if (/\bJsonStringEnumConverter\b/.test(code) && /Converters\s*\.\s*Add\s*\(\s*new\s+JsonStringEnumConverter/.test(code)) config.enumStrings = true
    const enumPolicy = code.match(/new\s+JsonStringEnumConverter\s*\(\s*JsonNamingPolicy\.(\w+)/)?.[1]
    if (enumPolicy) config.enumNaming = /Snake/i.test(enumPolicy) ? 'snake' : /Kebab/i.test(enumPolicy) ? 'kebab' : 'camel'
    if (/\bAddApiVersioning\s*\(/.test(code)) config.versioning = true
    const version = code.match(/DefaultApiVersion\s*=\s*new\s+ApiVersion\s*\(\s*(\d+)\s*(?:,\s*(\d+))?\s*\)/) || code.match(/DefaultApiVersion\s*=\s*ApiVersion\.Parse\s*\(\s*"([^"]+)"/)
    if (version && !config.defaultVersion) config.defaultVersion = version[2] !== undefined ? `${version[1]}.${version[2]}` : version[1]
  }
  return config
}

const REASONS = { 200: 'OK', 201: 'Created', 202: 'Accepted', 204: 'No Content', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 412: 'Precondition Failed', 415: 'Unsupported Media Type', 422: 'Unprocessable Entity', 423: 'Locked', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout' }
const CONSTRAINTS = { int: { type: 'integer', format: 'int32' }, long: { type: 'integer', format: 'int64' }, guid: { type: 'string', format: 'uuid' }, bool: { type: 'boolean' }, datetime: { type: 'string', format: 'date-time' }, decimal: { type: 'number' }, double: { type: 'number', format: 'double' }, float: { type: 'number', format: 'float' }, alpha: { type: 'string', pattern: '^[a-zA-Z]+$' } }

function propertySchema(prop, env) {
  const schema = schemaForType(prop.type, env)
  const a = prop.attrs
  const target = schema.$ref || schema.allOf ? null : schema
  if (target) {
    const isArray = target.type === 'array'
    const length = a.match(/\bStringLength\s*\(\s*(\d+)(?:[^)]*MinimumLength\s*=\s*(\d+))?/)
    if (length) { target.maxLength = Number(length[1]); if (length[2]) target.minLength = Number(length[2]) }
    const max = a.match(/\bMaxLength\s*\(\s*(\d+)/)
    if (max) target[isArray ? 'maxItems' : 'maxLength'] = Number(max[1])
    const min = a.match(/\bMinLength\s*\(\s*(\d+)/)
    if (min) target[isArray ? 'minItems' : 'minLength'] = Number(min[1])
    const range = a.match(/\bRange\s*\(\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\)/)
    if (range) { target.minimum = Number(range[1]); target.maximum = Number(range[2]) }
    const pattern = a.match(/\bRegularExpression\s*\(\s*@"((?:[^"]|"")*)"/) || a.match(/\bRegularExpression\s*\(\s*"((?:[^"\\]|\\.)*)"/)
    if (pattern) target.pattern = pattern[0].includes('@"') ? pattern[1].replace(/""/g, '"') : pattern[1].replace(/\\\\/g, '\\')
    if (/\bEmailAddress\b/.test(a)) target.format = 'email'
    if (/\bUrl\b/.test(a)) target.format = 'uri'
  }
  return withMeta(schema, { description: prop.summary || undefined })
}

function modelSchema(def, env) {
  const properties = {}
  const required = []
  for (const prop of def.props) {
    if (prop.ignore) continue
    const name = prop.jsonName || applyNaming(prop.name, env.naming)
    properties[name] = propertySchema(prop, env)
    if (prop.required) required.push(name)
  }
  const own = { type: 'object', properties, ...(required.length ? { required } : {}) }
  const base = def.base && (env.models.has(def.base) || BUILTIN_SCHEMAS[def.base]) ? def.base : ''
  if (base) env.refs.add(base)
  const schema = base ? { allOf: [{ $ref: `#/components/schemas/${base}` }, own] } : own
  return { ...schema, ...(def.summary ? { description: def.summary } : {}), 'x-source': `${def.file}:${def.line}` }
}

function enumSchema(def, env) {
  const strings = env.enumStrings || def.stringConverter
  const described = def.members.map((member) => `${member.value ?? '?'} = ${member.name}`).join(', ')
  return strings
    ? { type: 'string', enum: def.members.map((member) => member.jsonName || applyNaming(member.name, env.enumNaming)), ...(def.summary ? { description: def.summary } : {}), 'x-source': `${def.file}:${def.line}` }
    : { type: 'integer', format: 'int32', enum: def.members.map((member) => member.value).filter((value) => value !== null), description: [def.summary, described].filter(Boolean).join(' · '), 'x-source': `${def.file}:${def.line}` }
}

function pathParams(template) {
  return [...String(template).matchAll(/\{\*{0,2}([A-Za-z_][\w-]*)(?::([^}?=]+))?\??(?:=[^}]*)?\}/g)].map((m) => ({ name: m[1], constraint: (m[2] || '').split(':')[0].replace(/\(.*$/, '') }))
}

// Builds and returns { spec, validation, stats }. `endpoints` come from parseControllers / parseMinimalApis.
export function buildDraftSpec({ title, endpoints, modelList, enumList, config, swagger, readme, provenance }) {
  const env = { models: new Map(), enums: new Map(), refs: new Set(), unresolved: new Set(), naming: config.naming || 'camel', enumStrings: config.enumStrings, enumNaming: config.enumNaming || 'none' }
  const duplicates = new Set()
  for (const model of modelList) env.models.has(model.name) ? duplicates.add(model.name) : env.models.set(model.name, model)
  for (const entry of enumList) env.enums.has(entry.name) ? duplicates.add(entry.name) : env.enums.set(entry.name, entry)
  const versions = [...new Set(endpoints.flatMap((endpoint) => endpoint.versions || []).concat(config.defaultVersion ? [config.defaultVersion] : []))]
  const paths = {}
  const operationIds = new Set()
  for (const endpoint of endpoints) {
    const method = endpoint.method.toLowerCase()
    const doc = endpoint.doc || {}
    const parameters = []
    for (const { name, constraint } of pathParams(endpoint.routeTemplate || endpoint.path)) {
      if (constraint === 'apiVersion') {
        const supported = endpoint.versions?.length ? endpoint.versions : config.defaultVersion ? [config.defaultVersion] : []
        parameters.push({ name, in: 'path', required: true, schema: supported.length ? { type: 'string', enum: supported } : { type: 'string' }, description: supported.length ? 'API version declared in source ([ApiVersion] / DefaultApiVersion).' : 'API version; supported values are not declared in source.' })
        continue
      }
      const fromSignature = (endpoint.parameters || []).find((param) => param.in === 'path' && param.name.toLowerCase() === name.toLowerCase())
      const schema = fromSignature ? schemaForType(fromSignature.type, env) : CONSTRAINTS[constraint] ? { ...CONSTRAINTS[constraint] } : { type: 'string' }
      parameters.push({ name, in: 'path', required: true, schema, description: doc.params?.[name] || (fromSignature || CONSTRAINTS[constraint] ? undefined : 'Type not declared in source.') })
    }
    for (const param of (endpoint.parameters || []).filter((entry) => entry.in === 'query' || entry.in === 'header')) {
      parameters.push({ name: param.wireName || param.name, in: param.in, required: param.required, schema: schemaForType(param.type, env), description: doc.params?.[param.name] || undefined })
    }
    const operation = {
      tags: [endpoint.controller || title],
      summary: doc.summary || undefined,
      description: doc.remarks || undefined,
      operationId: undefined,
      parameters: parameters.map((param) => Object.fromEntries(Object.entries(param).filter(([, value]) => value !== undefined))),
      responses: {},
      'x-source': { file: endpoint.file, line: endpoint.line, authorization: endpoint.auth === 'required' ? '[Authorize]' : endpoint.auth === 'anonymous' ? '[AllowAnonymous]' : null, policies: endpoint.policies || [] },
    }
    let id = `${endpoint.controller || 'Api'}_${endpoint.action || method}`.replace(/[^\w]/g, '_')
    for (let n = 2; operationIds.has(id); n += 1) id = `${endpoint.controller || 'Api'}_${endpoint.action || method}_${n}`
    operationIds.add(id)
    operation.operationId = id
    if (endpoint.requestType) {
      operation.requestBody = { required: true, content: { [endpoint.consumes || 'application/json']: { schema: schemaForType(endpoint.requestType, env) } } }
    }
    const declared = endpoint.responses?.length ? endpoint.responses : unwrapReturnType(endpoint.returnType) ? [{ status: 200, type: unwrapReturnType(endpoint.returnType) }] : []
    for (const response of declared) {
      const code = String(response.status || 200)
      const typeName = String(response.type || '').split('.').pop()
      const problem = PROBLEM_TYPES.has(typeName) || env.models.get(typeName)?.base === 'ProblemDetails'
      operation.responses[code] = {
        description: doc.responses?.[code] || REASONS[code] || 'Declared in source.',
        ...(response.type ? { content: { [endpoint.produces || (problem ? 'application/problem+json' : 'application/json')]: { schema: schemaForType(response.type, env) } } } : {}),
      }
    }
    if (!Object.keys(operation.responses).length) operation.responses.default = { description: 'Responses are not declared in source.' }
    if (endpoint.auth === 'required' && config.jwt) operation.security = [{ Bearer: [] }]
    if (endpoint.auth === 'anonymous') operation.security = []
    const key = endpoint.path
    paths[key] ||= {}
    if (!paths[key][method]) paths[key][method] = Object.fromEntries(Object.entries(operation).filter(([, value]) => value !== undefined))
  }
  const schemas = {}
  for (let pending = [...env.refs]; pending.length; pending = [...env.refs].filter((name) => !schemas[name])) {
    for (const name of pending) {
      schemas[name] = BUILTIN_SCHEMAS[name] && !env.models.has(name) ? BUILTIN_SCHEMAS[name] : env.enums.has(name) ? enumSchema(env.enums.get(name), env) : modelSchema(env.models.get(name), env)
      // Built-in schemas can reference each other (ValidationProblemDetails → ProblemDetails).
      if (schemas[name] === BUILTIN_SCHEMAS[name]) for (const m of JSON.stringify(schemas[name]).matchAll(/#\/components\/schemas\/(\w+)/g)) env.refs.add(m[1])
    }
  }
  const spec = {
    openapi: '3.0.3',
    info: {
      title: swagger?.title || title,
      version: swagger?.version || (versions.length ? versions.join(', ') : 'unversioned'),
      ...(swagger?.description || readme ? { description: swagger?.description || readme } : {}),
      'x-source-derived': true,
      'x-unverified': true,
      'x-generated-from': provenance,
    },
    paths,
    components: {
      schemas: Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => a.localeCompare(b))),
      ...(config.jwt ? { securitySchemes: { Bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: `JWT bearer authentication registered in source (AddJwtBearer, ${config.jwt.file}:${config.jwt.line}).` } } } : {}),
    },
  }
  return {
    spec,
    validation: validateOpenApi(spec),
    stats: { operations: operationIds.size, schemas: Object.keys(schemas).length, unresolved: [...env.unresolved].slice(0, 50), duplicates: [...duplicates].slice(0, 20), versions },
  }
}

// Structural checks for OpenAPI 3.0 documents (no network, no external refs).
export function validateOpenApi(spec) {
  const errors = []
  if (!/^3\.0\.\d+$/.test(String(spec?.openapi))) errors.push('openapi must be 3.0.x')
  if (!spec?.info?.title || typeof spec.info.version !== 'string') errors.push('info.title and info.version are required')
  const paths = spec?.paths || {}
  if (!Object.keys(paths).length) errors.push('paths must contain at least one operation')
  const schemes = spec?.components?.securitySchemes || {}
  const ids = new Set()
  for (const [path, item] of Object.entries(paths)) {
    if (!path.startsWith('/')) errors.push(`path "${path}" must start with /`)
    const templated = [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1])
    for (const [method, op] of Object.entries(item)) {
      const where = `${method.toUpperCase()} ${path}`
      if (!op.responses || !Object.keys(op.responses).length) errors.push(`${where}: no responses`)
      for (const [code, response] of Object.entries(op.responses || {})) {
        if (!/^([1-5]\d\d|default)$/.test(code)) errors.push(`${where}: invalid response code ${code}`)
        if (typeof response.description !== 'string') errors.push(`${where}: response ${code} needs a description`)
      }
      const params = op.parameters || []
      for (const param of params) {
        if (!param.name || !['query', 'header', 'path', 'cookie'].includes(param.in) || !param.schema) errors.push(`${where}: invalid parameter ${param.name || '?'}`)
        if (param.in === 'path' && (!param.required || !templated.includes(param.name))) errors.push(`${where}: path parameter ${param.name} must be required and in the template`)
      }
      for (const name of templated) if (!params.some((param) => param.in === 'path' && param.name === name)) errors.push(`${where}: missing path parameter ${name}`)
      if (op.operationId) {
        if (ids.has(op.operationId)) errors.push(`${where}: duplicate operationId ${op.operationId}`)
        ids.add(op.operationId)
      }
      for (const requirement of op.security || []) for (const name of Object.keys(requirement)) if (!schemes[name]) errors.push(`${where}: unknown security scheme ${name}`)
    }
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return
    if (typeof node.$ref === 'string') {
      const target = node.$ref.startsWith('#/') ? node.$ref.slice(2).split('/').reduce((obj, key) => obj?.[key], spec) : undefined
      if (!target) errors.push(`unresolved $ref ${node.$ref}`)
    }
    for (const value of Object.values(node)) walk(value)
  }
  walk(spec)
  return { valid: errors.length === 0, errors: [...new Set(errors)].slice(0, 25) }
}
