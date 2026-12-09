// Azure DevOps Repos connector for catalog sources. PAT stays server-side (AZURE_DEVOPS_PAT).
import { randomUUID } from 'node:crypto'

const API_VERSION = '7.1'
const TIMEOUT_MS = 20000
const MAX_FILES = 200
const MAX_FILE_BYTES = 2 * 1024 * 1024
const SPEC_EXT = /\.(json|ya?ml)$/i

function fail(status, message) {
  const error = new Error(message)
  error.status = status
  error.expose = true
  return error
}

// Only Azure DevOps hosts are allowed so the server PAT can't be sent elsewhere.
export function parseOrganizationUrl(value) {
  let url
  try {
    url = new URL(String(value || '').trim())
  } catch {
    throw fail(400, 'Organization URL is not a valid URL.')
  }
  if (url.protocol !== 'https:') throw fail(400, 'Organization URL must use https.')
  const host = url.hostname.toLowerCase()
  if (host === 'dev.azure.com') {
    const org = url.pathname.split('/').filter(Boolean)[0]
    if (!org) throw fail(400, 'Organization URL must include the organization, e.g. https://dev.azure.com/coaction.')
    return `https://dev.azure.com/${encodeURIComponent(decodeURIComponent(org))}`
  }
  if (host.endsWith('.visualstudio.com')) return `https://${host}`
  throw fail(400, 'Organization URL must be an Azure DevOps URL (dev.azure.com or *.visualstudio.com).')
}

function normalizePath(value) {
  const trimmed = String(value || '/').trim().replace(/\\/g, '/')
  if (trimmed.split('/').includes('..')) throw fail(400, 'API catalog path cannot contain "..".')
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`
}

function authHeader(source) {
  if (source.authMode && source.authMode !== 'Personal access token') {
    throw fail(501, `Auth mode "${source.authMode}" is not configured on the server. Use Personal access token.`)
  }
  const pat = process.env.AZURE_DEVOPS_PAT
  if (!pat) throw fail(503, 'Azure DevOps credentials are not configured on the server (AZURE_DEVOPS_PAT).')
  return `Basic ${Buffer.from(`:${pat}`).toString('base64')}`
}

async function adoGet(url, auth, notFoundMessage) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, { headers: { Authorization: auth, Accept: 'application/json' }, redirect: 'manual', signal: controller.signal })
  } catch (error) {
    throw fail(502, error.name === 'AbortError' ? 'Azure DevOps did not respond in time.' : `Could not reach Azure DevOps: ${error.message}`)
  } finally {
    clearTimeout(timer)
  }
  // ADO answers a bad PAT with 203 + sign-in HTML or a 302 to the login page.
  const contentType = response.headers.get('content-type') || ''
  if (response.status === 401 || response.status === 403 || response.status === 203 || (response.status >= 300 && response.status < 400) || (response.ok && !contentType.includes('json'))) {
    throw fail(401, 'Azure DevOps rejected the credentials. Check that AZURE_DEVOPS_PAT is valid, not expired, and has Code (Read) scope.')
  }
  if (response.status === 404) throw fail(404, notFoundMessage)
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw fail(502, `Azure DevOps error ${response.status}: ${body?.message || response.statusText}`)
  }
  return response.json()
}

export function detectSpec(filePath, content) {
  if (/\.json$/i.test(filePath)) {
    try {
      const doc = JSON.parse(content)
      const version = doc.openapi || doc.swagger
      if (!version) return null
      return { format: doc.openapi ? 'OpenAPI' : 'Swagger', specVersion: String(version), title: doc.info?.title || '', apiVersion: doc.info?.version || '' }
    } catch {
      return null
    }
  }
  const match = content.match(/^(openapi|swagger)\s*:\s*['"]?([^'"\s#]+)/m)
  if (!match) return null
  const title = content.match(/^\s{2}title\s*:\s*['"]?(.+?)['"]?\s*$/m)
  const version = content.match(/^\s{2}version\s*:\s*['"]?(.+?)['"]?\s*$/m)
  return { format: match[1] === 'openapi' ? 'OpenAPI' : 'Swagger', specVersion: match[2], title: title?.[1] || '', apiVersion: version?.[1] || '' }
}

// Read-only: validates org/project/repo/branch and returns the context needed to read files at the branch head.
export async function openRepository(source) {
  for (const field of ['organizationUrl', 'project', 'repository', 'branch', 'catalogPath']) {
    if (!String(source[field] || '').trim()) throw fail(400, `${field} is required.`)
  }
  const org = parseOrganizationUrl(source.organizationUrl)
  const scopePath = normalizePath(source.catalogPath)
  const auth = authHeader(source)
  const project = encodeURIComponent(source.project.trim())
  const repoName = encodeURIComponent(source.repository.trim())
  const branch = source.branch.trim().replace(/^refs\/heads\//, '')

  await adoGet(`${org}/_apis/projects/${project}?api-version=${API_VERSION}`, auth, `Project "${source.project}" was not found in ${org}.`)
  const repo = await adoGet(`${org}/${project}/_apis/git/repositories/${repoName}?api-version=${API_VERSION}`, auth, `Repository "${source.repository}" was not found in project "${source.project}".`)
  const refs = await adoGet(`${org}/${project}/_apis/git/repositories/${repo.id}/refs?filter=${encodeURIComponent(`heads/${branch}`)}&api-version=${API_VERSION}`, auth, `Branch "${branch}" was not found.`)
  const ref = (refs.value || []).find((entry) => entry.name === `refs/heads/${branch}`)
  if (!ref) throw fail(404, `Branch "${branch}" was not found in "${source.repository}".`)
  const version = `versionDescriptor.version=${encodeURIComponent(branch)}&versionDescriptor.versionType=branch`
  return { org, project, auth, branch, version, scopePath, repositoryId: repo.id, defaultBranch: repo.defaultBranch, headCommit: ref.objectId || '' }
}

export async function listRepositoryItems(ctx) {
  const { org, project, auth, branch, version, scopePath, repositoryId } = ctx
  const tree = await adoGet(
    `${org}/${project}/_apis/git/repositories/${repositoryId}/items?scopePath=${encodeURIComponent(scopePath)}&recursionLevel=Full&${version}&api-version=${API_VERSION}`,
    auth,
    `Folder "${scopePath}" was not found on branch "${branch}".`,
  )
  const items = tree.value || []
  const target = scopePath.toLowerCase()
  if (scopePath !== '/' && !items.some((item) => item.isFolder && item.path.replace(/\/+$/, '').toLowerCase() === target)) {
    throw fail(404, `"${scopePath}" is not a folder on branch "${branch}".`)
  }
  return items
}

// Returns '' for files that are too large or not text.
export async function readRepositoryFile(ctx, filePath, maxBytes = MAX_FILE_BYTES) {
  const { org, project, auth, version, repositoryId } = ctx
  const file = await adoGet(
    `${org}/${project}/_apis/git/repositories/${repositoryId}/items?path=${encodeURIComponent(filePath)}&includeContent=true&${version}&api-version=${API_VERSION}`,
    auth,
    `File "${filePath}" disappeared during sync.`,
  )
  const content = typeof file.content === 'string' ? file.content : ''
  return content.length > maxBytes ? '' : content
}

// Validates org/project/repo/branch/path, walks the folder recursively, and returns detected specs with content.
export async function syncAzureSource(source) {
  const ctx = await openRepository(source)
  const items = await listRepositoryItems(ctx)
  const candidates = items.filter((item) => !item.isFolder && item.gitObjectType === 'blob' && SPEC_EXT.test(item.path))

  const files = []
  for (const item of candidates.slice(0, MAX_FILES)) {
    const content = await readRepositoryFile(ctx, item.path)
    if (!content) continue
    const spec = detectSpec(item.path, content)
    if (spec) files.push({ path: item.path, objectId: item.objectId, commitId: item.commitId, ...spec, content })
  }

  return {
    repositoryId: ctx.repositoryId,
    defaultBranch: ctx.defaultBranch,
    headCommit: ctx.headCommit,
    scannedFiles: candidates.length,
    truncated: candidates.length > MAX_FILES,
    files,
  }
}

export async function ensureCatalogSourcesSchema(query) {
  await query(`
    CREATE TABLE IF NOT EXISTS catalog_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'Azure Repos',
      organization_url TEXT NOT NULL,
      project TEXT NOT NULL,
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      catalog_path TEXT NOT NULL,
      auth_mode TEXT NOT NULL,
      sync_mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Needs setup',
      last_sync TIMESTAMPTZ,
      last_error TEXT,
      spec_count INTEGER NOT NULL DEFAULT 0,
      discovered_files JSONB NOT NULL DEFAULT '[]'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  console.log('✓ Ensured catalog_sources table exists')
}

export const DEFAULT_SYNC_MINUTES = 15
const MAX_BACKOFF_FACTOR = 8

// Consecutive failed runs (newest first in sync_history) back off exponentially: 1x, 2x, 4x, 8x the interval.
export function nextRunAt(row) {
  if (!row || row.sync_mode === 'Manual') return null
  const interval = (row.sync_interval_minutes || DEFAULT_SYNC_MINUTES) * 60000
  const history = Array.isArray(row.sync_history) ? row.sync_history : []
  let failures = 0
  while (failures < history.length && history[failures].status === 'failed') failures += 1
  const last = row.last_discovery_at ? new Date(row.last_discovery_at).getTime() : 0
  return new Date(last + interval * Math.min(2 ** failures, MAX_BACKOFF_FACTOR))
}

export function toSource(row) {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    organizationUrl: row.organization_url,
    project: row.project,
    repository: row.repository,
    branch: row.branch,
    catalogPath: row.catalog_path,
    authMode: row.auth_mode,
    syncMode: row.sync_mode,
    syncIntervalMinutes: row.sync_interval_minutes || DEFAULT_SYNC_MINUTES,
    status: row.status,
    lastSync: row.last_sync,
    lastError: row.last_error,
    specCount: row.spec_count,
    files: (row.discovered_files || []).map(({ content, ...meta }) => meta),
    lastCommit: row.last_commit || null,
    discovery: row.last_discovery || null,
    syncHistory: (row.sync_history || []).slice(0, 20),
    nextSyncAt: nextRunAt(row),
  }
}

// Paths changed between two commits (read-only diff). Returns null when the diff cannot be listed completely.
export async function changedPaths(ctx, baseCommit) {
  const { org, project, auth, repositoryId, headCommit } = ctx
  const diff = await adoGet(
    `${org}/${project}/_apis/git/repositories/${repositoryId}/diffs/commits?baseVersion=${encodeURIComponent(baseCommit)}&baseVersionType=commit&targetVersion=${encodeURIComponent(headCommit)}&targetVersionType=commit&$top=2000&api-version=${API_VERSION}`,
    auth,
    'Previous commit not found.',
  )
  if (diff.allChangesIncluded === false) return null
  return (diff.changes || []).map((change) => change.item?.path).filter(Boolean)
}

function cleanInput(body) {
  const pick = (key, fallback = '') => String(body?.[key] ?? fallback).trim().slice(0, 500)
  const minutes = Number.parseInt(body?.syncIntervalMinutes, 10)
  return {
    name: pick('name') || pick('repository') || 'Catalog source',
    provider: 'Azure Repos',
    organizationUrl: pick('organizationUrl'),
    project: pick('project'),
    repository: pick('repository'),
    branch: pick('branch', 'main'),
    catalogPath: pick('catalogPath', '/'),
    authMode: pick('authMode', 'Personal access token'),
    syncMode: ['Manual', 'On schedule', 'On repository change'].includes(pick('syncMode')) ? pick('syncMode') : 'On schedule',
    syncIntervalMinutes: Number.isFinite(minutes) ? Math.min(1440, Math.max(5, minutes)) : DEFAULT_SYNC_MINUTES,
  }
}

// `discovery` = { start(id, { force, actor }), status(id) } from backend/discovery.js.
export function registerCatalogSourceRoutes(app, { query, discovery }) {
  const loadSource = async (id) => {
    const { rows } = await query('SELECT * FROM catalog_sources WHERE id = $1', [id])
    if (!rows[0]) throw fail(404, 'Catalog source not found.')
    return toSource(rows[0])
  }

  app.get('/api/catalog-sources', async (_req, res, next) => {
    try {
      const { rows } = await query('SELECT * FROM catalog_sources ORDER BY created_at')
      res.json(rows.map(toSource))
    } catch (error) {
      next(error)
    }
  })

  // Read-only picker for the Add source form: repositories (and default branches) in the projects already connected.
  app.get('/api/catalog-sources/repositories', async (_req, res, next) => {
    try {
      const { rows } = await query('SELECT DISTINCT organization_url, project FROM catalog_sources')
      const connected = new Set((await query('SELECT lower(project) AS p, lower(repository) AS r FROM catalog_sources')).rows.map((row) => `${row.p}|${row.r}`))
      const auth = authHeader({ authMode: 'Personal access token' })
      const result = []
      for (const row of rows) {
        const org = parseOrganizationUrl(row.organization_url)
        const repos = (await adoGet(`${org}/${encodeURIComponent(row.project)}/_apis/git/repositories?api-version=${API_VERSION}`, auth, `Project "${row.project}" was not found.`)).value || []
        for (const repo of repos) {
          if (repo.isDisabled) continue
          result.push({ organizationUrl: row.organization_url, project: row.project, repository: repo.name, defaultBranch: String(repo.defaultBranch || '').replace(/^refs\/heads\//, '') || 'main', connected: connected.has(`${row.project.toLowerCase()}|${repo.name.toLowerCase()}`) })
        }
      }
      res.json(result.sort((a, b) => a.repository.localeCompare(b.repository)))
    } catch (error) {
      next(error)
    }
  })

  // Saving starts discovery; its first stage is the real connection check.
  app.post('/api/catalog-sources', async (req, res, next) => {
    try {
      const input = cleanInput(req.body)
      parseOrganizationUrl(input.organizationUrl)
      const id = randomUUID()
      await query(
        `INSERT INTO catalog_sources (id, name, provider, organization_url, project, repository, branch, catalog_path, auth_mode, sync_mode, sync_interval_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, input.name, input.provider, input.organizationUrl, input.project, input.repository, input.branch, input.catalogPath, input.authMode, input.syncMode, input.syncIntervalMinutes],
      )
      const job = await discovery.start(id, { force: true, actor: req.principal?.email, trigger: 'connect' })
      res.status(201).json({ source: await loadSource(id), discovery: job })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/catalog-sources/:id', async (req, res, next) => {
    try {
      const input = cleanInput(req.body)
      parseOrganizationUrl(input.organizationUrl)
      const { rowCount } = await query(
        `UPDATE catalog_sources SET name=$2, organization_url=$3, project=$4, repository=$5, branch=$6, catalog_path=$7,
           auth_mode=$8, sync_mode=$9, sync_interval_minutes=$10, last_commit=NULL, updated_at=NOW() WHERE id=$1`,
        [req.params.id, input.name, input.organizationUrl, input.project, input.repository, input.branch, input.catalogPath, input.authMode, input.syncMode, input.syncIntervalMinutes],
      )
      if (!rowCount) throw fail(404, 'Catalog source not found.')
      const job = await discovery.start(req.params.id, { force: true, actor: req.principal?.email, trigger: 'update' })
      res.json({ source: await loadSource(req.params.id), discovery: job })
    } catch (error) {
      next(error)
    }
  })

  // Discovered API rows are kept (documents, grants and curated metadata stay attached); they are hidden while no source owns them.
  app.delete('/api/catalog-sources/:id', async (req, res, next) => {
    try {
      await query('DELETE FROM catalog_sources WHERE id = $1', [req.params.id])
      discovery.removed(req.params.id)
      res.status(204).end()
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/catalog-sources/:id/discovery', async (req, res, next) => {
    try {
      await loadSource(req.params.id)
      res.json(await discovery.status(req.params.id))
    } catch (error) {
      next(error)
    }
  })

  // Unchanged repositories are skipped unless `force` is set (Retry / re-analyze).
  app.post('/api/catalog-sources/:id/sync', async (req, res, next) => {
    try {
      await loadSource(req.params.id)
      res.json(await discovery.start(req.params.id, { force: req.body?.force === true, actor: req.principal?.email, trigger: req.body?.force === true ? 'reanalyze' : 'manual' }))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/catalog-sources/sync', async (req, res, next) => {
    try {
      const { rows } = await query('SELECT id FROM catalog_sources ORDER BY created_at')
      const jobs = []
      for (const row of rows) jobs.push(await discovery.start(row.id, { force: false, actor: req.principal?.email, trigger: 'manual' }))
      res.json(jobs)
    } catch (error) {
      next(error)
    }
  })
}
