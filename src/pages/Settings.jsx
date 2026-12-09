import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { AlertTriangle, CheckCircle2, ChevronRight, Circle, GitBranch, Globe, KeyRound, Loader2, MinusCircle, MoreHorizontal, Pencil, Plus, RefreshCw, RotateCcw, Save, ServerCog, ShieldCheck, Trash2, Users, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../api/client.js'
import { displayApiName } from '../lib/apiName.js'
import { PageHeader, StatusBadge } from '../components/ui.jsx'

const emptySource = {
  id: '',
  name: '',
  provider: 'Azure Repos',
  organizationUrl: '',
  project: '',
  repository: '',
  branch: 'main',
  catalogPath: '/',
  authMode: 'Personal access token',
  syncMode: 'On schedule',
  syncIntervalMinutes: 15,
  status: 'Needs setup',
  lastSync: '',
}

export default function Settings() {
  const queryClient = useQueryClient()
  const sourcesQuery = useQuery({ queryKey: ['catalogSources'], queryFn: api.catalogSources, refetchInterval: 60000 })
  const sources = useMemo(() => sourcesQuery.data || [], [sourcesQuery.data])
  const [editingId, setEditingId] = useState('')
  const [form, setForm] = useState(emptySource)
  const access = useQuery({ queryKey: ['access'], queryFn: api.access })
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false })
  const admin = me.data?.user?.level === 'admin'
  const canConfigure = Boolean(me.data?.user?.canConfigure)
  const catalog = useQuery({ queryKey: ['apis'], queryFn: api.apis })
  const environments = useQuery({ queryKey: ['apiEnvironments'], queryFn: api.apiEnvironments, refetchInterval: 60000 })
  const repositories = useQuery({ queryKey: ['catalogRepositories'], queryFn: api.catalogRepositories, enabled: canConfigure && !editingId, staleTime: 5 * 60 * 1000, retry: false })
  const [focusApi, setFocusApi] = useState(null)
  const envsBySpec = useMemo(() => {
    const map = new Map()
    for (const env of environments.data?.environments || []) map.set(env.specId, [...(map.get(env.specId) || []), env])
    return map
  }, [environments.data])
  const apisById = useMemo(() => new Map((catalog.data || []).map((item) => [item.id, item])), [catalog.data])
  function configureApi(specId) {
    setFocusApi(specId)
    setTimeout(() => document.getElementById('api-environments')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }
  function pickRepository(value) {
    const repo = (repositories.data || []).find((entry) => `${entry.project}|${entry.repository}` === value)
    if (repo) setForm((current) => ({ ...current, name: repo.repository, organizationUrl: repo.organizationUrl, project: repo.project, repository: repo.repository, branch: repo.defaultBranch, catalogPath: '/' }))
  }
  const refreshSources = () => queryClient.invalidateQueries({ queryKey: ['catalogSources'] })
  const trackDiscovery = (job) => job?.sourceId && queryClient.setQueryData(['discovery', job.sourceId], job)

  const saveMutation = useMutation({
    mutationFn: ({ id, payload }) => (id ? api.updateCatalogSource(id, payload) : api.createCatalogSource(payload)),
    onSuccess: (result, { id }) => {
      trackDiscovery(result?.discovery)
      refreshSources()
      resetForm()
      toast.success(`${id ? 'Catalog source updated' : 'Catalog source added'} · API discovery started`)
    },
    onError: (error) => toast.error(error.message),
  })

  const configuredCount = useMemo(() => sources.filter(isConfigured).length, [sources])
  const editing = Boolean(editingId)
  const formConfigured = isConfigured(form)

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
  }

  function resetForm() {
    setEditingId('')
    setForm(emptySource)
  }

  function saveSource(event) {
    event.preventDefault()
    saveMutation.mutate({ id: editingId, payload: { ...form, name: form.name || form.repository || 'Catalog source' } })
  }

  function editSource(source) {
    setEditingId(source.id)
    setForm(source)
  }

  async function removeSource(id) {
    try {
      await api.deleteCatalogSource(id)
      refreshSources()
      if (editingId === id) resetForm()
      toast.success('Catalog source removed')
    } catch (error) {
      toast.error(error.message)
    }
  }

  async function syncAll() {
    if (configuredCount === 0) {
      toast.error('Add a configured source before syncing')
      return
    }
    try {
      const jobs = await api.syncCatalogSources()
      jobs.forEach(trackDiscovery)
      refreshSources()
      toast.success(`API discovery started for ${jobs.length} ${jobs.length === 1 ? 'source' : 'sources'}`)
    } catch (error) {
      toast.error(error.message)
    }
  }

  return (
    <div className="control-tower flex min-w-0 flex-col gap-5">
      <PageHeader
        title="Configuration"
        description="Configure catalog source sync and workbench preferences."
        actions={(
          <button type="button" onClick={syncAll} className="inline-flex items-center gap-2 rounded-lg bg-[#101827] px-4 py-2 text-sm font-bold text-white shadow-[0_14px_28px_rgba(15,23,42,0.16)]">
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Sync all sources
          </button>
        )}
      />

      <section className="grid gap-3 md:grid-cols-2">
        <Link to="/access" className="group rounded-lg border border-line bg-surface p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-cyan-200 hover:shadow-lg">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Users className="h-5 w-5 text-navy" aria-hidden="true" />
                <h2 className="text-xl font-black text-ink">User access</h2>
              </div>
              <p className="mt-1 text-sm text-ink-muted">Manage users, approval requests, roles, and audit events.</p>
            </div>
            <StatusBadge tone={access.data?.summary?.pendingRequests ? 'warning' : 'success'}>
              {access.data?.summary?.pendingRequests || 0} pending
            </StatusBadge>
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <MiniStat label="Active users" value={access.data?.summary?.activeUsers ?? '-'} />
            <MiniStat label="Privileged" value={access.data?.summary?.privilegedUsers ?? '-'} />
            <MiniStat label="Expiring" value={access.data?.summary?.expiringAccess ?? '-'} />
          </div>
        </Link>

        <div className="rounded-lg border border-line bg-surface p-5 shadow-sm">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-navy" aria-hidden="true" />
            <h2 className="text-xl font-black text-ink">Workbench controls</h2>
          </div>
          <p className="mt-1 text-sm text-ink-muted">Catalog sources and sync behavior are configured below.</p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <MiniStat label="Catalog sources" value={sources.length} />
            <MiniStat label="Ready to sync" value={configuredCount} />
          </div>
        </div>
      </section>

      <section className="grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_420px]">
        <div className="rounded-lg border border-line bg-surface p-5 shadow-sm">
          <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <ServerCog className="h-5 w-5 text-navy" aria-hidden="true" />
                <h2 className="text-xl font-black text-ink">Catalog sources</h2>
              </div>
              <p className="mt-1 text-sm text-ink-muted">Connect Azure repositories to automatically discover and synchronize APIs.</p>
            </div>
            <StatusBadge tone={configuredCount ? 'success' : 'warning'}>{configuredCount} configured</StatusBadge>
          </div>

          {sources.length === 0 ? (
            <div className="rounded-lg border border-dashed border-line bg-surface-muted p-6 text-sm text-ink-muted">
              No catalog sources yet. Add one repo source to begin syncing API catalog files.
            </div>
          ) : (
            <div className="grid gap-3">
              {sources.map((source) => (
                <SourceCard key={source.id} source={source} admin={admin} canConfigure={canConfigure} apisById={apisById} envsBySpec={envsBySpec} onConfigure={configureApi} onEdit={() => editSource(source)} onRemove={() => removeSource(source.id)} />
              ))}
            </div>
          )}
        </div>

        {!canConfigure ? (
          <div className="rounded-lg border border-line bg-surface p-5 text-sm text-ink-muted shadow-sm">
            <div className="mb-2 flex items-center gap-2"><GitBranch className="h-5 w-5 text-navy" aria-hidden="true" /><h2 className="text-lg font-black text-ink">Add source</h2></div>
            Connecting repositories and configuring API environments needs the API Configurator role. Ask an administrator to grant it in User Access.
          </div>
        ) : (
        <form onSubmit={saveSource} className="rounded-lg border border-line bg-surface p-5 shadow-sm">
          <div className="mb-5 flex items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <GitBranch className="h-5 w-5 text-navy" aria-hidden="true" />
                <h2 className="text-lg font-black text-ink">{editing ? 'Edit source' : 'Add source'}</h2>
              </div>
              <p className="mt-1 text-sm text-ink-muted">Each source maps one repo, branch, and catalog path.</p>
            </div>
            <StatusBadge tone={formConfigured ? 'success' : 'warning'}>{formConfigured ? 'Ready' : 'Draft'}</StatusBadge>
          </div>

          <div className="grid gap-4">
            {!editing && (repositories.data?.length > 0) && (
              <label className="block text-sm font-semibold text-ink">Repository
                <select value={form.repository ? `${form.project}|${form.repository}` : ''} onChange={(event) => pickRepository(event.target.value)} className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal">
                  <option value="">Choose a repository…</option>
                  {repositories.data.map((repo) => (
                    <option key={`${repo.project}|${repo.repository}`} value={`${repo.project}|${repo.repository}`} disabled={repo.connected}>{repo.repository} · {repo.project}{repo.connected ? ' (already connected)' : ''}</option>
                  ))}
                </select>
                <span className="mt-1 block text-xs font-normal text-ink-muted">Fills in the organization, project, repository and default branch.</span>
              </label>
            )}
            {!editing && repositories.isLoading && <p className="text-xs text-ink-muted">Loading repositories…</p>}
            <details open={editing || !repositories.data?.length} className="group/conn">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-bold text-ink-muted [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/conn:rotate-90" aria-hidden="true" />
                Connection details
              </summary>
              <div className="mt-3 grid gap-4">
            <Field label="Source name" value={form.name} onChange={(value) => update('name', value)} placeholder="Claims API catalog" />
            <Field label="Provider" value={form.provider} onChange={(value) => update('provider', value)} disabled />
            <Field label="Organization URL" value={form.organizationUrl} onChange={(value) => update('organizationUrl', value)} placeholder="https://dev.azure.com/coaction" />
            <Field label="Project" value={form.project} onChange={(value) => update('project', value)} placeholder="Developer Workbench" />
            <Field label="Repository" value={form.repository} onChange={(value) => update('repository', value)} placeholder="claims-api-catalog" />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Branch" value={form.branch} onChange={(value) => update('branch', value)} placeholder="main" />
              <Field label="API catalog path" value={form.catalogPath} onChange={(value) => update('catalogPath', value)} placeholder="/catalog/apis" />
            </div>
            <label className="block text-sm font-semibold text-ink">Auth mode
              <select value={form.authMode} onChange={(event) => update('authMode', event.target.value)} className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal">
                <option>Personal access token</option>
                <option>Managed identity</option>
                <option>OAuth app</option>
              </select>
            </label>
            <label className="block text-sm font-semibold text-ink">Sync mode
              <select value={form.syncMode} onChange={(event) => update('syncMode', event.target.value)} className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal">
                <option>Manual</option>
                <option>On schedule</option>
                <option value="On repository change">On repository change (webhooks not enabled yet; uses schedule)</option>
              </select>
            </label>
            {form.syncMode !== 'Manual' && (
              <label className="block text-sm font-semibold text-ink">Sync interval (minutes)
                <input type="number" min={5} max={1440} value={form.syncIntervalMinutes ?? 15} onChange={(event) => update('syncIntervalMinutes', event.target.value)} className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal" />
              </label>
            )}
              </div>
            </details>
            {!editing && (
              <div className="rounded-md bg-surface-muted p-3 text-xs text-ink">
                <p className="font-bold">Automatic onboarding</p>
                <ul className="mt-1 grid gap-0.5 text-ink-muted">
                  {['Scan the repository and discover every API project', 'Create or update API Library entries (stable IDs, no duplicates)', 'Import official OpenAPI files or generate drafts from source', 'Link documentation, samples and request scenarios', 'Discover environment URLs stated in the repository', 'Validate environments allowed by the network policy; ready ones enable Try it out', `Keep in sync ${form.syncMode === 'Manual' ? 'manually' : `every ${form.syncIntervalMinutes || 15} minutes`}`].map((step) => (
                    <li key={step} className="flex items-start gap-1.5"><CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-hidden="true" />{step}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" disabled={saveMutation.isPending} className="inline-flex items-center gap-2 rounded-lg bg-[#101827] px-4 py-2 text-sm font-bold text-white">
              {editing ? <Save className="h-4 w-4" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
              {editing ? 'Update source' : 'Add source'}
            </button>
            {editing && (
              <button type="button" onClick={resetForm} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-bold text-ink">
                Cancel
              </button>
            )}
          </div>
        </form>
        )}
      </section>

      <ApiEnvironments id="api-environments" catalog={catalog} environments={environments} envsBySpec={envsBySpec} canConfigure={canConfigure} admin={admin} focusApi={focusApi} onFocus={setFocusApi} />
      <NetworkPolicy admin={admin} />

      <section className="rounded-lg border border-line bg-surface p-5 shadow-sm">
        <div className="mb-4 flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-navy" aria-hidden="true" />
          <h2 className="text-xl font-black text-ink">Backend requirements</h2>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <PreviewItem icon={CheckCircle2} label="Source model" value="Many repos per workbench" />
          <PreviewItem icon={GitBranch} label="API identity" value="sourceId + apiId + version" />
          <PreviewItem icon={RefreshCw} label="Sync actions" value="Sync one source or all sources" />
        </div>
      </section>
    </div>
  )
}

function isConfigured(source) {
  return Boolean(source.organizationUrl && source.project && source.repository && source.branch && (source.catalogPath || source.folderPath))
}

const STAGE_ICONS = {
  done: <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />,
  running: <Loader2 className="h-4 w-4 animate-spin text-navy" aria-hidden="true" />,
  failed: <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />,
  skipped: <MinusCircle className="h-4 w-4 text-ink-muted" aria-hidden="true" />,
  pending: <Circle className="h-4 w-4 text-ink-muted/50" aria-hidden="true" />,
}

const UP_TO_DATE = 'Up to date — No new commits since the last analysis.'
const menuItemClass = 'flex cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-surface-muted'

function StageList({ stages }) {
  return (
    <ol className="grid gap-1">
      {stages.map((stage) => (
        <li key={stage.key} className="flex items-start gap-2">
          <span className="mt-0.5 shrink-0">{STAGE_ICONS[stage.status] || STAGE_ICONS.pending}</span>
          <span className={stage.status === 'pending' ? 'text-ink-muted' : 'text-ink'}>
            <span className="font-semibold">{stage.label}</span>
            {stage.detail && <span className={`text-xs ${stage.status === 'failed' ? 'text-red-700 dark:text-red-300' : 'text-ink-muted'}`}> · {stage.detail}</span>}
          </span>
        </li>
      ))}
    </ol>
  )
}

function SourceActions({ name, admin, canConfigure, running, onReanalyze, onEdit, onRemove }) {
  if (!canConfigure) return null
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={`Actions for ${name}`} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-line bg-surface text-ink hover:bg-surface-muted">
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className="z-50 w-44 rounded-lg border border-line bg-surface p-1 text-ink shadow-xl">
          <DropdownMenu.Item disabled={running} onSelect={onReanalyze} className={menuItemClass}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            Re-analyze
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={onEdit} className={menuItemClass}>
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </DropdownMenu.Item>
          {admin && (
            <DropdownMenu.Item onSelect={onRemove} className={`${menuItemClass} text-red-700 dark:text-red-300`}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// Real backend progress (polled while running); the job keeps running server-side if the user leaves this page.
function SourceCard({ source, admin, canConfigure, apisById, envsBySpec, onConfigure, onEdit, onRemove }) {
  const queryClient = useQueryClient()
  const live = useQuery({
    queryKey: ['discovery', source.id],
    queryFn: () => api.catalogSourceDiscovery(source.id),
    enabled: canConfigure,
    initialData: source.discovery || undefined,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 1500 : false),
  })
  const rerun = useMutation({
    mutationFn: (force = true) => api.syncCatalogSource(source.id, force),
    onSuccess: (job) => queryClient.setQueryData(['discovery', source.id], job),
    onError: (error) => toast.error(error.message),
  })
  const job = canConfigure ? live.data : source.discovery
  // Scheduled runs start server-side; adopt them when the periodic source refresh reports a newer run.
  useEffect(() => {
    if (canConfigure && source.discovery?.startedAt && source.discovery.startedAt > (live.data?.startedAt || '')) queryClient.setQueryData(['discovery', source.id], source.discovery)
  }, [canConfigure, source.discovery, source.id, live.data?.startedAt, queryClient])
  const previous = useRef(job?.status)
  useEffect(() => {
    if (previous.current === 'running' && job?.status && job.status !== 'running') {
      for (const key of ['apis', 'dashboard', 'tags', 'catalogSources', 'apiEnvironments']) queryClient.invalidateQueries({ queryKey: [key] })
      if (job.status === 'completed') toast.success(`${source.name}: ${job.unchanged ? 'up to date' : `${job.apis?.length || 0} ${job.apis?.length === 1 ? 'API' : 'APIs'} discovered`}`)
      else toast.error(`${source.name}: discovery failed`)
    }
    previous.current = job?.status
  }, [job?.status, job?.unchanged, job?.apis?.length, source.name, queryClient])

  const running = job?.status === 'running'
  const failed = job?.status === 'failed'
  const completed = job?.status === 'completed'
  const counts = job?.counts || {}
  const apis = job?.apis || []
  const drafts = apis.filter((entry) => entry.kind === 'draft').length
  const warnings = job?.warnings || []
  // Older unchanged runs carried no analysis counts; only show endpoints when they come from a real analysis.
  const analyzed = completed && (!job.unchanged || Boolean(job.analyzedAt))
  const discoveryTone = completed ? 'success' : failed ? 'danger' : 'warning'
  const discoveryLabel = !job ? 'Not analyzed' : running ? 'Discovering APIs' : failed ? 'Discovery failed' : job.unchanged ? 'Up to date' : 'Discovery complete'
  const checkedAt = job?.finishedAt || source.lastSync
  const history = source.syncHistory || []
  const lastSuccess = history.find((entry) => entry.status === 'completed')?.at
  const scheduled = source.syncMode !== 'Manual'
  const autoSync = scheduled ? `Auto-sync every ${source.syncIntervalMinutes || 15} min` : 'Manual sync'
  const metadata = [
    ['Organization', source.organizationUrl],
    ['Project', source.project],
    ['Repository', source.repository],
    ['Branch', source.branch],
    ['Catalog path', source.catalogPath],
    ['Auth mode', source.authMode],
    ['Sync mode', `${source.syncMode}${scheduled ? ` · every ${source.syncIntervalMinutes || 15} min` : ''}`],
    ['Last successful sync', lastSuccess ? new Date(lastSuccess).toLocaleString() : ''],
    ['Next scheduled sync', scheduled && source.nextSyncAt ? new Date(source.nextSyncAt).toLocaleString() : scheduled ? '' : 'Not scheduled (manual)'],
    ...(job?.analyzedAt ? [['Last full analysis', new Date(job.analyzedAt).toLocaleString()]] : []),
    ...(source.lastError ? [['Last error', source.lastError]] : []),
  ]

  return (
    <article aria-label={source.name} className="rounded-lg border border-line bg-surface-muted p-4 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-black text-ink">{source.name}</h3>
            <StatusBadge tone={source.status === 'Connected' ? 'success' : source.status === 'Error' ? 'danger' : 'warning'}>
              <span title={source.lastError || ''}>{source.status || 'Needs setup'}</span>
            </StatusBadge>
            <StatusBadge tone={job ? discoveryTone : 'neutral'}>{discoveryLabel}</StatusBadge>
          </div>
          <p className="mt-1 break-anywhere font-mono text-xs text-ink-muted">{source.repository || 'No repo'} · {source.branch || 'main'} · {source.catalogPath || '/'}</p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-ink-muted">
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="font-semibold text-ink">{autoSync}</span>
            {scheduled && source.nextSyncAt && !running && <span>· Next {new Date(source.nextSyncAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>}
            {lastSuccess && <span>· Last success {new Date(lastSuccess).toLocaleString()}</span>}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {canConfigure && failed && (
            <button type="button" disabled={rerun.isPending} onClick={() => rerun.mutate(true)} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-bold text-ink hover:bg-surface-muted disabled:opacity-60">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              Retry
            </button>
          )}
          {canConfigure && !failed && (
            <button type="button" disabled={running || rerun.isPending} onClick={() => rerun.mutate(false)} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-bold text-ink hover:bg-surface-muted disabled:opacity-60">
              <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} aria-hidden="true" />
              Sync now
            </button>
          )}
          <SourceActions name={source.name} admin={admin} canConfigure={canConfigure} running={running || rerun.isPending} onReanalyze={() => rerun.mutate(true)} onEdit={onEdit} onRemove={onRemove} />
        </div>
      </div>

      {job && !running && (
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
          <span><span className="font-bold text-ink">{apis.length}</span> {apis.length === 1 ? 'API' : 'APIs'}</span>
          <span><span className="font-bold text-ink">{drafts}</span> discovered from source</span>
          {analyzed && <span><span className="font-bold text-ink">{counts.endpoints ?? 0}</span> endpoints</span>}
          {warnings.length > 0 && (
            <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
              {warnings.length} {warnings.length === 1 ? 'warning' : 'warnings'}
            </span>
          )}
          {checkedAt && <span>Checked {new Date(checkedAt).toLocaleString()}</span>}
          {job.commit && <span className="font-mono">@ {job.commit.slice(0, 7)}</span>}
        </p>
      )}
      {job?.unchanged && !running && <p className="mt-1 text-xs text-ink">{job.skipReason && !/^No new commits/.test(job.skipReason) ? `Up to date — ${job.skipReason}` : UP_TO_DATE}</p>}
      {failed && job.error && <p className="mt-2 rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-200">{job.error}</p>}

      {running && (
        <section aria-label={`API discovery progress for ${source.name}`} aria-live="polite" className="mt-3 border-t border-line pt-3">
          <StageList stages={job.stages} />
        </section>
      )}

      {!running && apis.length > 0 && (
        <ul className="mt-3 grid gap-1">
          {apis.map((entry) => {
            const item = apisById.get(entry.id)
            const envs = envsBySpec.get(entry.id) || []
            const state = readiness(item, envs)
            const docs = (item?.discovery?.documents?.length || 0) + (item?.discovery?.samples?.length || 0)
            return (
              <li key={entry.id} className="rounded-md bg-surface px-3 py-1.5 ring-1 ring-line">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="font-semibold">{displayApiName(entry.name)}</span>
                    <span className="ml-2 text-xs text-ink-muted">{entry.kind === 'spec' ? 'Official OpenAPI' : 'Generated from source'}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                    {canConfigure && !item?.tryable && <button type="button" onClick={() => onConfigure(entry.id)} className="text-xs font-bold text-navy underline dark:text-ink">Complete configuration</button>}
                    <Link to={`/api-library?api=${encodeURIComponent(entry.id)}`} className="text-xs font-bold text-navy underline dark:text-ink">View API</Link>
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Documentation: {item?.contract === 'official' ? 'official OpenAPI' : item?.contract === 'reviewed' ? 'generated, reviewed' : 'generated, not reviewed'}{docs ? ` · ${docs} docs/examples` : ''} · Environments: {envs.length ? envs.map((env) => `${env.name} (${STATUS_LABEL[env.status]})`).join(', ') : 'none found'}
                </p>
              </li>
            )
          })}
        </ul>
      )}

      <details className="group/scan mt-3 border-t border-line pt-2">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs font-bold text-ink-muted [&::-webkit-details-marker]:hidden">
          <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/scan:rotate-90" aria-hidden="true" />
          Scan details
        </summary>
        <div className="mt-2 grid gap-3">
          <dl className="grid gap-x-4 gap-y-1.5 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]">
            {metadata.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="font-bold uppercase text-ink-muted">{label}</dt>
                <dd className="break-anywhere font-mono text-ink">{value || '—'}</dd>
              </div>
            ))}
          </dl>
          {job && !running && (job.unchanged
            ? <StageList stages={job.stages.filter((stage) => stage.status !== 'skipped')} />
            : <StageList stages={job.stages} />)}
          {analyzed && (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
              {[['Discovered', counts.discovered], ['Imported', counts.imported], ['Drafts', counts.drafts], ['Updated', counts.updated], ['Unchanged', counts.unchanged], ['Skipped', counts.skipped]].map(([name, value]) => (
                <MiniStat key={name} label={name} value={value ?? 0} />
              ))}
            </div>
          )}
          {analyzed && job.unchanged && <p className="text-xs text-ink-muted">Counts and warnings are from the last full analysis.</p>}
          {warnings.length > 0 && (
            <ul className="grid gap-1 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">
              {warnings.map((warning, index) => (
                <li key={`${warning.subject}-${index}`}><span className="break-anywhere font-semibold">{warning.subject}</span>: {warning.message}</li>
              ))}
            </ul>
          )}
          {history.length > 0 && (
            <div>
              <h4 className="text-xs font-bold uppercase text-ink-muted">Sync history</h4>
              <ul className="mt-1 grid gap-1 text-xs">
                {history.slice(0, 10).map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <i className={`inline-block h-2 w-2 rounded-full ${entry.status === 'failed' ? 'bg-red-500' : entry.breaking ? 'bg-amber-500' : 'bg-emerald-500'}`} aria-hidden="true" />
                    <span className="text-ink">{new Date(entry.at).toLocaleString()}</span>
                    <span className="text-ink-muted">{entry.trigger}</span>
                    <span className="text-ink-muted">· {entry.status === 'failed' ? `Failed: ${entry.error || 'unknown error'}` : entry.unchanged ? 'Up to date' : `${entry.updated} updated${entry.breaking ? ` · ${entry.breaking} breaking` : ''}`}</span>
                    {entry.commit && <span className="font-mono text-ink-muted">@ {entry.commit.slice(0, 7)}</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </details>
    </article>
  )
}

const STATUS_LABEL = { unverified: 'not checked', reachable: 'reachable', unreachable: 'unreachable', blocked: 'blocked by policy' }
const STATUS_TONE = { unverified: 'neutral', reachable: 'success', unreachable: 'warning', blocked: 'danger' }
const TIER_OPTIONS = [['development', 'Development'], ['qa', 'QA'], ['uat', 'UAT'], ['production', 'Production'], ['custom', 'Custom']]
const CONTRACT_LABEL = { official: 'Official OpenAPI', reviewed: 'Generated · reviewed', 'review-outdated': 'Generated · review outdated', unreviewed: 'Generated · not reviewed' }

// The server decides executability (item.tryable); this only explains what is missing.
function readiness(item, envs) {
  if (!item) return { tone: 'neutral', label: 'Not in library' }
  if (item.tryable) return { tone: 'success', label: 'Try it out ready' }
  if (item.discovery?.kind === 'draft' && !item.discovery.generated?.valid) return { tone: 'warning', label: 'No valid OpenAPI' }
  if (!envs.length) return { tone: 'warning', label: 'Needs environment' }
  if (envs.some((env) => env.pendingUrl)) return { tone: 'warning', label: 'URL change to review' }
  if (envs.every((env) => env.status === 'blocked')) return { tone: 'danger', label: 'Blocked by network policy' }
  if (envs.some((env) => env.approved && env.enabled && env.tier === 'production')) return { tone: 'warning', label: 'Production execution off' }
  return { tone: 'warning', label: 'No reachable approved environment' }
}

function ApiEnvironments({ id, catalog, environments, envsBySpec, canConfigure, admin, focusApi, onFocus }) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('All')
  const items = catalog.data || []
  const rows = items.map((item) => ({ item, envs: envsBySpec.get(item.id) || [] })).map((row) => ({ ...row, state: readiness(row.item, row.envs) }))
  const term = search.trim().toLowerCase()
  const shown = rows.filter(({ item, state, envs }) => (!term || `${item.name} ${displayApiName(item.name)} ${item.id}`.toLowerCase().includes(term))
    && (filter === 'All'
      || (filter === 'Ready' && item.tryable)
      || (filter === 'Needs configuration' && !item.tryable && !envs.some((env) => env.pendingUrl))
      || (filter === 'Review needed' && (envs.some((env) => env.pendingUrl) || state.label === 'Contract review needed'))
      || (filter === 'Blocked' && envs.some((env) => env.status === 'blocked'))))
  const counts = { ready: rows.filter((row) => row.item.tryable).length, withEnv: rows.filter((row) => row.envs.length).length }
  return (
    <section id={id} className="rounded-lg border border-line bg-surface p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Globe className="h-5 w-5 text-navy" aria-hidden="true" />
            <h2 className="text-xl font-black text-ink">API environments</h2>
          </div>
          <p className="mt-1 text-sm text-ink-muted">Base URLs used by Swagger Try it out. Discovered from repositories, validated against the network policy, stored per API.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <StatusBadge tone="success">{counts.ready} ready</StatusBadge>
          <StatusBadge tone="neutral">{counts.withEnv} of {rows.length} with environments</StatusBadge>
        </div>
      </div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <label className="text-xs font-semibold text-ink-muted">Search APIs
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Name or ID" className="mt-1 block h-9 w-64 rounded-md border border-line bg-surface px-3 text-sm text-ink" />
        </label>
        <label className="text-xs font-semibold text-ink-muted">Show
          <select value={filter} onChange={(event) => setFilter(event.target.value)} className="mt-1 block h-9 rounded-md border border-line bg-surface px-2 text-sm text-ink">
            {['All', 'Ready', 'Needs configuration', 'Review needed', 'Blocked'].map((value) => <option key={value}>{value}</option>)}
          </select>
        </label>
      </div>
      {catalog.isLoading || environments.isLoading ? <p className="text-sm text-ink-muted">Loading environments…</p> : (
        <ul className="grid gap-1.5">
          {shown.map(({ item, envs, state }) => (
            <li key={item.id} className="rounded-md ring-1 ring-line">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="font-semibold">{displayApiName(item.name)}</span>
                  <span className="ml-2 text-xs text-ink-muted">{CONTRACT_LABEL[item.contract] || ''}</span>
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  {envs.slice(0, 4).map((env) => <StatusBadge key={env.id} tone={env.approved && env.enabled && env.status === 'reachable' ? 'success' : STATUS_TONE[env.status]}>{env.name}</StatusBadge>)}
                  {envs.length > 4 && <span className="text-xs text-ink-muted">+{envs.length - 4}</span>}
                  <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                  <button type="button" onClick={() => onFocus(focusApi === item.id ? null : item.id)} className="rounded-md border border-line px-2 py-1 text-xs font-semibold">{focusApi === item.id ? 'Close' : canConfigure && !item.tryable ? 'Complete configuration' : 'Details'}</button>
                  <Link to={`/api-library?api=${encodeURIComponent(item.id)}`} className="text-xs font-bold text-navy underline dark:text-ink">View API</Link>
                </span>
              </div>
              {focusApi === item.id && <EnvironmentEditor item={item} envs={envs} canConfigure={canConfigure} admin={admin} />}
            </li>
          ))}
          {!shown.length && <li className="text-sm text-ink-muted">No APIs match.</li>}
        </ul>
      )}
    </section>
  )
}

function EnvironmentEditor({ item, envs, canConfigure, admin }) {
  const queryClient = useQueryClient()
  const missing = ['development', 'qa', 'uat'].find((tier) => !envs.some((env) => env.tier === tier)) || 'custom'
  const [tier, setTier] = useState(missing)
  const [baseUrl, setBaseUrl] = useState('')
  const refresh = () => { for (const key of ['apiEnvironments', 'apis', 'auditLog']) queryClient.invalidateQueries({ queryKey: [key] }) }
  const action = useMutation({
    mutationFn: ({ kind, env, payload }) => ({
      validate: () => api.validateEnvironment(env.id),
      approve: () => api.approveEnvironment(env.id),
      update: () => api.updateEnvironment(env.id, payload),
      remove: () => api.deleteEnvironment(env.id),
      create: () => api.createEnvironment(payload),
    })[kind](),
    onSuccess: (result, { kind }) => {
      if (kind === 'create') { setBaseUrl(''); toast.success(result?.approved ? 'Environment added and ready' : `Environment added · ${STATUS_LABEL[result?.status] || 'saved'}`) }
      else if (kind === 'validate') toast[result?.status === 'reachable' ? 'success' : 'error'](`Connection check: ${STATUS_LABEL[result?.status]}${result?.lastValidation?.reason ? ` — ${result.lastValidation.reason}` : ''}`)
      else toast.success('Environment updated')
      refresh()
    },
    onError: (error) => toast.error(error.message),
  })
  const busy = action.isPending
  const button = 'rounded-md border border-line px-2 py-0.5 text-xs font-semibold disabled:opacity-60'
  const suggestions = [...new Set(envs.map((env) => env.pendingUrl).filter(Boolean))]
  return (
    <div className="border-t border-line px-3 py-3 text-sm">
      {item.discovery?.kind === 'draft' && !item.discovery.generated?.valid && (
        <p className="mb-2 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-950 dark:bg-amber-500/10 dark:text-amber-200">No valid OpenAPI could be generated from this API's source code, so Try it out can't run.</p>
      )}
      {envs.length === 0 && <p className="mb-2 text-xs text-ink-muted">No environment URL was found in the repository. Add one below.</p>}
      <ul className="grid gap-1.5">
        {envs.map((env) => (
          <li key={env.id} className="rounded-md bg-surface-muted px-2 py-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">
                <span className="font-semibold">{env.name}</span>
                <span className="ml-2 break-anywhere font-mono">{env.baseUrl}</span>
              </span>
              <span className="flex flex-wrap items-center gap-1.5">
                <StatusBadge tone={STATUS_TONE[env.status]}>{STATUS_LABEL[env.status]}</StatusBadge>
                <StatusBadge tone={env.approved ? 'success' : 'neutral'}>{env.approved ? 'Approved' : 'Not approved'}</StatusBadge>
                <StatusBadge tone={env.enabled ? 'success' : 'neutral'}>{env.enabled ? 'Enabled' : 'Disabled'}</StatusBadge>
                {env.externalAllowed && <StatusBadge tone="info">External</StatusBadge>}
              </span>
            </div>
            <p className="mt-0.5 text-ink-muted">
              {env.source === 'discovered' ? `Found in ${env.sourceDetail?.file || 'repository'}${env.sourceDetail?.key ? ` (${env.sourceDetail.key})` : ''}` : env.source === 'migrated' ? 'Imported from .env' : `Added by ${env.createdBy}`}
              {env.approvedBy ? ` · approved by ${env.approvedBy}` : ''}
              {env.lastValidatedAt ? ` · checked ${new Date(env.lastValidatedAt).toLocaleString()}${env.lastValidation?.httpStatus ? ` (HTTP ${env.lastValidation.httpStatus}, ${env.lastValidation.ms} ms)` : env.lastValidation?.reason ? ` — ${env.lastValidation.reason}` : ''}` : ''}
            </p>
            {env.pendingUrl && (
              <p className="mt-1 rounded bg-amber-50 px-2 py-1 text-amber-950 dark:bg-amber-500/10 dark:text-amber-200">
                The repository now states <span className="font-mono">{env.pendingUrl}</span>. The approved URL stays in use until this change is reviewed.
                {canConfigure && <> <button type="button" disabled={busy} onClick={() => action.mutate({ kind: 'update', env, payload: { acceptPendingUrl: true } })} className="ml-1 font-semibold underline">Use new URL</button> · <button type="button" disabled={busy} onClick={() => action.mutate({ kind: 'update', env, payload: { dismissPendingUrl: true } })} className="font-semibold underline">Keep current</button></>}
              </p>
            )}
            {canConfigure && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <button type="button" disabled={busy} onClick={() => action.mutate({ kind: 'validate', env })} className={button}>Check connection</button>
                {!env.approved && <button type="button" disabled={busy || env.status === 'blocked' || (env.tier === 'production' && !admin)} title={env.tier === 'production' && !admin ? 'Production needs an administrator' : env.status === 'blocked' ? 'Outside the network policy' : ''} onClick={() => action.mutate({ kind: 'approve', env })} className={button}>Approve</button>}
                {env.approved && <button type="button" disabled={busy} onClick={() => action.mutate({ kind: 'update', env, payload: { enabled: !env.enabled } })} className={button}>{env.enabled ? 'Disable' : 'Enable'}</button>}
                {admin && <button type="button" disabled={busy} onClick={() => action.mutate({ kind: 'update', env, payload: { externalAllowed: !env.externalAllowed } })} className={button}>{env.externalAllowed ? 'Block external' : 'Allow external'}</button>}
                <button type="button" disabled={busy} onClick={() => window.confirm(`Remove ${env.name} (${env.baseUrl})?`) && action.mutate({ kind: 'remove', env })} className={`${button} text-red-700 dark:text-red-300`}>Remove</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {canConfigure && (
        <form className="mt-3 flex flex-wrap items-end gap-2 text-xs" onSubmit={(event) => { event.preventDefault(); action.mutate({ kind: 'create', payload: { specId: item.id, tier, name: TIER_OPTIONS.find(([value]) => value === tier)[1], baseUrl } }) }}>
          <label className="font-semibold">Environment
            <select value={tier} onChange={(event) => setTier(event.target.value)} className="mt-1 block h-8 rounded-md border border-line bg-surface px-2 font-normal">
              {TIER_OPTIONS.filter(([value]) => value !== 'production' || admin).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="min-w-[18rem] flex-1 font-semibold">Base URL
            <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} list={`env-suggest-${item.id}`} required placeholder="https://api-host.example.com" className="mt-1 block h-8 w-full rounded-md border border-line bg-surface px-2 font-mono font-normal" />
            <datalist id={`env-suggest-${item.id}`}>{suggestions.map((url) => <option key={url} value={url} />)}</datalist>
          </label>
          <button type="submit" disabled={busy || !baseUrl.trim()} className="h-8 rounded-md bg-navy px-3 font-semibold text-white disabled:opacity-60">Add and check</button>
        </form>
      )}
    </div>
  )
}

function NetworkPolicy({ admin }) {
  const queryClient = useQueryClient()
  const policy = useQuery({ queryKey: ['networkPolicy'], queryFn: api.networkPolicy })
  const [draft, setDraft] = useState(null)
  useEffect(() => {
    if (policy.data) setDraft({ ...policy.data, allowedHostSuffixes: policy.data.allowedHostSuffixes.join(', '), allowedPorts: policy.data.allowedPorts.join(', ') })
  }, [policy.data])
  const save = useMutation({
    mutationFn: () => api.saveNetworkPolicy(draft),
    onSuccess: () => { toast.success('Network policy saved'); for (const key of ['networkPolicy', 'apiEnvironments', 'apis']) queryClient.invalidateQueries({ queryKey: [key] }) },
    onError: (error) => toast.error(error.message),
  })
  const importEnv = useMutation({
    mutationFn: api.importEnvTargets,
    onSuccess: (result) => { toast.success(`${result.imported} imported from .env as candidates (not checked yet)${result.skipped.length ? ` · ${result.skipped.length} skipped` : ''}`); queryClient.invalidateQueries({ queryKey: ['apiEnvironments'] }) },
    onError: (error) => toast.error(error.message),
  })
  if (!draft) return null
  const toggle = (key, label, help) => (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" disabled={!admin} checked={Boolean(draft[key])} onChange={(event) => setDraft({ ...draft, [key]: event.target.checked })} className="mt-1 h-4 w-4" />
      <span><span className="font-semibold">{label}</span><span className="block text-xs text-ink-muted">{help}</span></span>
    </label>
  )
  return (
    <section className="rounded-lg border border-line bg-surface p-5 shadow-sm">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-navy" aria-hidden="true" />
            <h2 className="text-xl font-black text-ink">Network policy</h2>
          </div>
          <p className="mt-1 text-sm text-ink-muted">Where Try it out may send calls. Environments inside this policy are approved automatically once reachable; anything else stays blocked. {admin ? '' : 'Managed by administrators.'}</p>
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm font-semibold">Approved host suffixes
          <input disabled={!admin} value={draft.allowedHostSuffixes} onChange={(event) => setDraft({ ...draft, allowedHostSuffixes: event.target.value })} placeholder=".coactionspecialty.com, .prosightspecialty.com" className="mt-1 block h-9 w-full rounded-md border border-line bg-surface px-2 font-mono font-normal disabled:bg-surface-muted" />
          <span className="text-xs font-normal text-ink-muted">Comma separated. Empty means no remote host is allowed.</span>
        </label>
        <label className="text-sm font-semibold">Allowed ports (remote hosts)
          <input disabled={!admin} value={draft.allowedPorts} onChange={(event) => setDraft({ ...draft, allowedPorts: event.target.value })} className="mt-1 block h-9 w-full rounded-md border border-line bg-surface px-2 font-mono font-normal disabled:bg-surface-muted" />
          <span className="text-xs font-normal text-ink-muted">Remote hosts must use https.</span>
        </label>
        {toggle('allowPrivateNetworks', 'Allow private network addresses', 'Internal APIs on 10.x / 172.16–31.x / 192.168.x. Metadata and link-local addresses are always blocked.')}
        {toggle('allowLocalhost', 'Allow localhost in development', 'Never applies when the Workbench runs in production.')}
        {toggle('autoValidate', 'Validate and approve automatically', 'Discovered or added environments inside the policy are checked and, when reachable, approved (except production).')}
        {toggle('allowProduction', 'Allow production execution', 'Off by default. Production environments also need an administrator\'s approval.')}
      </div>
      {admin && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" disabled={save.isPending} onClick={() => save.mutate()} className="inline-flex items-center gap-2 rounded-lg bg-[#101827] px-4 py-2 text-sm font-bold text-white disabled:opacity-60"><Save className="h-4 w-4" aria-hidden="true" />Save policy</button>
          <button type="button" disabled={importEnv.isPending} onClick={() => importEnv.mutate()} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-bold text-ink disabled:opacity-60">Import TRY_IT_TARGETS from .env</button>
        </div>
      )}
    </section>
  )
}

function Field({ label, value, onChange, placeholder, disabled }) {
  return (
    <label className="block text-sm font-semibold text-ink">{label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal disabled:bg-surface-muted disabled:text-ink-muted"
      />
    </label>
  )
}

function PreviewItem({ icon: Icon, label, value }) {
  return (
    <div className="rounded-lg bg-surface-muted p-3 ring-1 ring-slate-200">
      <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-ink-muted">
        <Icon className="h-4 w-4" aria-hidden="true" />
        {label}
      </div>
      <p className="mt-2 break-anywhere text-sm font-bold text-ink">{value}</p>
    </div>
  )
}

function MiniStat({ label, value }) {
  return (
    <div className="rounded-lg bg-surface-muted p-3 ring-1 ring-slate-200">
      <div className="text-xs font-bold uppercase tracking-[0.14em] text-ink-muted">{label}</div>
      <div className="mt-1 text-lg font-black text-ink">{value}</div>
    </div>
  )
}
