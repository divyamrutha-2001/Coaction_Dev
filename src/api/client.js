import { getToken, setToken, clearToken } from '../lib/auth/token.js'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function csrfToken() {
  const entry = document.cookie.split('; ').find((part) => part.startsWith('workbench_csrf='))
  return entry ? decodeURIComponent(entry.slice('workbench_csrf='.length)) : ''
}

// Exchanges a still-signed (possibly expired) token for a fresh one. Direct fetch to avoid recursion.
async function refreshOnce() {
  const token = getToken()
  if (!token) return null
  try {
    const res = await fetch('/api/auth/refresh-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    })
    if (!res.ok) {
      clearToken()
      // Lets the sign-in gate show the login screen instead of every page failing on its own.
      window.dispatchEvent(new Event('workbench:signed-out'))
      return null
    }
    const data = await res.json()
    if (data?.token) {
      setToken(data.token)
      return data.token
    }
  } catch {
    /* network error — fall through */
  }
  return null
}

async function request(path, options = {}, retry = true) {
  const token = getToken()
  const csrf = UNSAFE_METHODS.has(String(options.method || 'GET').toUpperCase()) ? csrfToken() : ''
  let response
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        ...(options.headers || {}),
      },
    })
  } catch (error) {
    // A file upload rejected early (e.g. expired session) surfaces as a network error, not a 401.
    if (!(options.body instanceof Blob)) throw error
    if (retry && token && (await refreshOnce())) return request(path, options, false)
    throw new Error('The upload was interrupted. Check that you are still signed in and that the Workbench server is running, then try again.')
  }
  // On a 401, refresh once and replay the original request.
  if (response.status === 401 && retry && getToken()) {
    const fresh = await refreshOnce()
    if (fresh) return request(path, options, false)
  }
  const text = await response.text()
  const body = text ? JSON.parse(text) : null
  if (!response.ok) {
    const error = new Error(body?.message || 'Unable to process request')
    error.status = response.status
    error.code = body?.code
    throw error
  }
  return body
}

export const api = {
  dashboard: () => request('/api/dashboard'),
  apis: () => request('/api/apis'),
  catalogSource: () => request('/api/catalog/source'),
  syncCatalog: () => request('/api/catalog/sync', { method: 'POST' }),
  catalogSources: () => request('/api/catalog-sources'),
  createCatalogSource: (payload) => request('/api/catalog-sources', { method: 'POST', body: JSON.stringify(payload) }),
  updateCatalogSource: (id, payload) => request(`/api/catalog-sources/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteCatalogSource: (id) => request(`/api/catalog-sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  syncCatalogSources: () => request('/api/catalog-sources/sync', { method: 'POST' }),
  syncCatalogSource: (id, force = false) => request(`/api/catalog-sources/${encodeURIComponent(id)}/sync`, { method: 'POST', body: JSON.stringify({ force }) }),
  catalogSourceDiscovery: (id) => request(`/api/catalog-sources/${encodeURIComponent(id)}/discovery`),
  catalogRepositories: () => request('/api/catalog-sources/repositories'),
  apiEnvironments: () => request('/api/api-environments'),
  createEnvironment: (payload) => request('/api/api-environments', { method: 'POST', body: JSON.stringify(payload) }),
  updateEnvironment: (id, payload) => request(`/api/api-environments/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  validateEnvironment: (id) => request(`/api/api-environments/${encodeURIComponent(id)}/validate`, { method: 'POST' }),
  approveEnvironment: (id) => request(`/api/api-environments/${encodeURIComponent(id)}/approve`, { method: 'POST' }),
  deleteEnvironment: (id) => request(`/api/api-environments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importEnvTargets: () => request('/api/api-environments/import-env', { method: 'POST' }),
  networkPolicy: () => request('/api/settings/network-policy'),
  saveNetworkPolicy: (payload) => request('/api/settings/network-policy', { method: 'PUT', body: JSON.stringify(payload) }),
  apiDocuments: (specId) => request(`/api/apis/${encodeURIComponent(specId)}/documents`),
  integrationGuide: (specId) => request(`/api/apis/${encodeURIComponent(specId)}/integration-guide`),
  // One guided-execution step through the Try it out proxy. Returns the raw response (no throw on 4xx/5xx) so the step can show it.
  guidedCall: async ({ specId, envId, method, path, query = {}, headers = {}, body, workflowId, stepId, apiAuthorization, credentialHeader, credential, signal }) => {
    const token = getToken()
    const verb = String(method).toUpperCase()
    const csrf = UNSAFE_METHODS.has(verb) ? csrfToken() : ''
    const search = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== '' && value != null)).toString()
    const started = performance.now()
    const response = await fetch(`/api/try/${encodeURIComponent(specId)}/${encodeURIComponent(envId)}${path}${search ? `?${search}` : ''}`, {
      method: verb,
      signal,
      cache: 'no-store',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
        'X-Workbench-Workflow': String(workflowId || '').replace(/^wf-/, ''),
        'X-Workbench-Step': stepId,
        ...(apiAuthorization ? { 'X-API-Authorization': apiAuthorization } : {}),
        ...(credentialHeader && credential ? { 'X-API-Credential-Header': credentialHeader, 'X-API-Credential': credential } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    return { status: response.status, ok: response.ok, contentType: response.headers.get('content-type') || '', text, durationMs: Math.round(performance.now() - started) }
  },
  apiUsage: (specId) => request(`/api/apis/${encodeURIComponent(specId)}/usage`),
  uploadDocument: (specId, file, { category, description, title, tags, version, reviewDate, comment, templates, previousId } = {}) => request(`/api/apis/${encodeURIComponent(specId)}/documents`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
      ...(category ? { 'X-Category': category } : {}),
      ...(description ? { 'X-Description': encodeURIComponent(description) } : {}),
      ...(title ? { 'X-Title': encodeURIComponent(title) } : {}),
      ...(tags?.length ? { 'X-Tags': encodeURIComponent(tags.join(',')) } : {}),
      ...(version ? { 'X-Version': encodeURIComponent(version) } : {}),
      ...(reviewDate ? { 'X-Review-Date': reviewDate } : {}),
      ...(comment ? { 'X-Comment': encodeURIComponent(comment) } : {}),
      ...(templates?.length ? { 'X-Comment-Templates': encodeURIComponent(templates.join(',')) } : {}),
      ...(previousId ? { 'X-Previous-Id': String(previousId) } : {}),
    },
    body: file,
  }),
  deleteDocument: (id) => request(`/api/documents/${id}`, { method: 'DELETE' }),
  shareDocument: (id, orgId) => request(`/api/documents/${id}/shares/${encodeURIComponent(orgId)}`, { method: 'PUT' }),
  unshareDocument: (id, orgId) => request(`/api/documents/${id}/shares/${encodeURIComponent(orgId)}`, { method: 'DELETE' }),
  organizations: () => request('/api/organizations'),
  createOrganization: (name) => request('/api/organizations', { method: 'POST', body: JSON.stringify({ name }) }),
  renameOrganization: (orgId, name) => request(`/api/organizations/${encodeURIComponent(orgId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  deactivateOrganization: (orgId) => request(`/api/organizations/${encodeURIComponent(orgId)}/deactivate`, { method: 'POST' }),
  reactivateOrganization: (orgId) => request(`/api/organizations/${encodeURIComponent(orgId)}/reactivate`, { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  setOrganizationApi: (orgId, specId, payload) => request(`/api/organizations/${encodeURIComponent(orgId)}/apis/${encodeURIComponent(specId)}`, { method: 'PUT', body: JSON.stringify(payload) }),
  workbenchUsers: () => request('/api/workbench-users'),
  updateWorkbenchUser: (id, payload) => request(`/api/workbench-users/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  availableApis: () => request('/api/available-apis'),
  revokeGrant: (orgId, specId) => request(`/api/organizations/${encodeURIComponent(orgId)}/grants/${encodeURIComponent(specId)}`, { method: 'DELETE' }),
  fetchBlob: async (path) => {
    const token = getToken()
    const res = await fetch(path, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    if (!res.ok) {
      const body = await res.json().catch(() => null)
      throw new Error(body?.message || 'Unable to load the file')
    }
    return res.blob()
  },
  tags: () => request('/api/tags'),
  downloads: () => request('/api/downloads'),
  createDownload: (payload) => request('/api/downloads', { method: 'POST', body: JSON.stringify(payload) }),
  access: () => request('/api/access'),
  setUserStatus: (userKey, status) => request(`/api/access/users/${userKey}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  decideRequest: (requestKey, decision) => request(`/api/access/requests/${requestKey}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  accessRequests: (status) => request(`/api/access-requests${status ? `?status=${encodeURIComponent(status)}` : ''}`),
  createAccessRequest: (payload) => request('/api/access-requests', { method: 'POST', body: JSON.stringify(payload) }),
  cancelAccessRequest: (id) => request(`/api/access-requests/${id}/cancel`, { method: 'POST' }),
  approveAccessRequest: (id, payload) => request(`/api/access-requests/${id}/approve`, { method: 'POST', body: JSON.stringify(payload) }),
  rejectAccessRequest: (id, payload) => request(`/api/access-requests/${id}/reject`, { method: 'POST', body: JSON.stringify(payload) }),
  auditLog: (limit = 100) => request(`/api/audit-log?limit=${limit}`),
  usage: (range) => request(`/api/usage?range=${encodeURIComponent(range)}`),
  postmanUrl: (specId) => `/api/catalog/${encodeURIComponent(specId)}/postman`,
  openApiUrl: (specId) => `/api/catalog/${encodeURIComponent(specId)}/openapi`,
  spec: (specId) => request(`/api/catalog/${encodeURIComponent(specId)}/openapi`),
  draftSpec: (specId) => request(`/api/catalog/${encodeURIComponent(specId)}/openapi-draft`),
  approveReview: (specId) => request(`/api/catalog/${encodeURIComponent(specId)}/review/approve`, { method: 'POST' }),
  approveExternalUse: (specId) => request(`/api/catalog/${encodeURIComponent(specId)}/external-approval`, { method: 'POST' }),
  withdrawExternalUse: (specId) => request(`/api/catalog/${encodeURIComponent(specId)}/external-approval`, { method: 'DELETE' }),
  sourceFile: (specId, path) => request(`/api/catalog/${encodeURIComponent(specId)}/source-file?path=${encodeURIComponent(path)}`),
  exportPostmanUrl: (domain) => `/api/catalog/export/postman${domain && domain !== 'All' ? `?domain=${encodeURIComponent(domain)}` : ''}`,
  exportOpenApiUrl: (domain) => `/api/catalog/export/openapi${domain && domain !== 'All' ? `?domain=${encodeURIComponent(domain)}` : ''}`,
  traces: () => request('/api/traces'),
  trace: (id) => request(`/api/traces/${encodeURIComponent(id)}`),
  ask: (question, context) => request('/api/assistant', { method: 'POST', body: JSON.stringify({ question, context }) }),
  assistantStarters: (specId, tab) => {
    const params = new URLSearchParams()
    if (specId) params.set('specId', specId)
    if (specId && tab) params.set('tab', tab)
    return request(`/api/assistant/starters${params.toString() ? `?${params}` : ''}`)
  },
  requestHelp: (payload) => request('/api/assistant/request-help', { method: 'POST', body: JSON.stringify(payload) }),
  authConfig: () => request('/api/auth/config'),
  me: () => request('/api/auth/me'),
  devPersonas: () => request('/api/auth/dev/personas'),
  devPersona: async (persona, organizationId) => {
    const data = await request('/api/auth/dev/persona', { method: 'POST', body: JSON.stringify({ persona, organizationId }) })
    if (data?.token) {
      clearToken()
      setToken(data.token)
    }
    return data
  },
  passwordLogin: async (email, password, path = '/api/auth/password/login') => {
    clearToken()
    await request('/api/auth/csrf')
    const data = await request(path, { method: 'POST', body: JSON.stringify({ email, password }) }, false)
    setToken(data.token)
    return data
  },
  demoLogin: (email, password) => api.passwordLogin(email, password, '/api/auth/demo/login'),
  changePassword: async (currentPassword, newPassword) => {
    const data = await request('/api/auth/password/change', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) })
    setToken(data.token)
    return data
  },
  logout: async () => {
    try {
      await request('/api/auth/logout', { method: 'POST' }, false)
    } finally {
      clearToken()
    }
  },
}

export function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value || 0)
}
