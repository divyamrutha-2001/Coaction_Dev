import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { useSearchParams } from 'react-router-dom'
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Download, Eye, FileText, FolderOpen, GraduationCap, Info, KeyRound, Lock, LockOpen, MoreHorizontal, Paperclip, Play, PlayCircle, Rocket, Share2, Trash2, Upload as UploadIcon, X } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '../api/client.js'
import { displayApiName } from '../lib/apiName.js'
import { setApiView } from '../lib/apiView.js'
import { normalizeTitle, suggestMetadata, titleFromName } from '../lib/docMeta.js'
import { CodeBlock, EmptyState, ErrorState, LoadingState, Panel, SearchField, SegmentedControl, StatusBadge, statusToneFor } from '../components/ui.jsx'
import WorkflowDiagram from '../components/workflow/WorkflowDiagram.jsx'
import ReadingGuide from '../components/workflow/ReadingGuide.jsx'
import Walkthrough from '../components/workflow/Walkthrough.jsx'
import TutorialPlayer from '../components/workflow/TutorialPlayer.jsx'
import GuidedExecution from '../components/workflow/GuidedExecution.jsx'

const tabs = ['Overview', 'Schema', 'Examples', 'Document', 'Change Log']
const PAGE_SIZE = 24
const pageCount = (total) => Math.max(1, Math.ceil(total / PAGE_SIZE))

// First, last, current and its neighbours; gaps become an ellipsis.
function pageNumbers(page, count) {
  const wanted = [...new Set([1, count, page - 1, page, page + 1])].filter((n) => n >= 1 && n <= count).sort((a, b) => a - b)
  return wanted.flatMap((n, i) => (i && n - wanted[i - 1] > 1 ? ['gap', n] : [n]))
}

function Pagination({ page, total, onChange }) {
  const count = pageCount(total)
  const first = (page - 1) * PAGE_SIZE + 1
  const last = Math.min(page * PAGE_SIZE, total)
  const button = 'inline-flex h-8 min-w-8 items-center justify-center rounded-md border px-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-40'
  return (
    <nav aria-label="API list pages" className="flex flex-wrap items-center justify-between gap-3">
      <span className="text-xs text-ink-muted">Showing {first}–{last} of {total}</span>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => onChange(page - 1)} disabled={page === 1} aria-label="Previous page" className={`${button} border-line bg-surface hover:bg-surface-muted`}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        {pageNumbers(page, count).map((entry, index) => (entry === 'gap'
          ? <span key={`gap-${index}`} className="px-1 text-sm text-ink-muted" aria-hidden="true">…</span>
          : (
            <button key={entry} type="button" onClick={() => onChange(entry)} aria-current={entry === page ? 'page' : undefined} aria-label={`Page ${entry}`} className={`${button} ${entry === page ? 'border-navy bg-navy text-white' : 'border-line bg-surface hover:bg-surface-muted'}`}>
              {entry}
            </button>
          )))}
        <button type="button" onClick={() => onChange(page + 1)} disabled={page === count} aria-label="Next page" className={`${button} border-line bg-surface hover:bg-surface-muted`}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </nav>
  )
}
const SwaggerPreview = lazy(() => import('../components/SwaggerPreview.jsx'))

const DOMAIN_PALETTE = [
  { bar: 'bg-sky-400 dark:bg-sky-400/80', dot: 'bg-sky-300', border: 'border-sky-400 dark:border-sky-400/70', soft: 'bg-sky-50 dark:bg-sky-500/10', ring: 'ring-sky-600/15 dark:ring-sky-500/25', text: 'text-sky-700 dark:text-sky-200', hex: '#7dd3fc' },
  { bar: 'bg-emerald-400 dark:bg-emerald-400/80', dot: 'bg-emerald-300', border: 'border-emerald-400 dark:border-emerald-400/70', soft: 'bg-emerald-50 dark:bg-emerald-500/10', ring: 'ring-emerald-600/15 dark:ring-emerald-500/25', text: 'text-emerald-700 dark:text-emerald-200', hex: '#6ee7b7' },
  { bar: 'bg-violet-400 dark:bg-violet-400/80', dot: 'bg-violet-300', border: 'border-violet-400 dark:border-violet-400/70', soft: 'bg-violet-50 dark:bg-violet-500/10', ring: 'ring-violet-600/15 dark:ring-violet-500/25', text: 'text-violet-700 dark:text-violet-200', hex: '#c4b5fd' },
  { bar: 'bg-amber-400 dark:bg-amber-400/80', dot: 'bg-amber-300', border: 'border-amber-400 dark:border-amber-400/70', soft: 'bg-amber-50 dark:bg-amber-500/10', ring: 'ring-amber-600/15 dark:ring-amber-500/25', text: 'text-amber-700 dark:text-amber-200', hex: '#fcd34d' },
  { bar: 'bg-cyan-400 dark:bg-cyan-400/80', dot: 'bg-cyan-300', border: 'border-cyan-400 dark:border-cyan-400/70', soft: 'bg-cyan-50 dark:bg-cyan-500/10', ring: 'ring-cyan-600/15 dark:ring-cyan-500/25', text: 'text-cyan-700 dark:text-cyan-200', hex: '#67e8f9' },
  { bar: 'bg-teal-400 dark:bg-teal-400/80', dot: 'bg-teal-300', border: 'border-teal-400 dark:border-teal-400/70', soft: 'bg-teal-50 dark:bg-teal-500/10', ring: 'ring-teal-600/15 dark:ring-teal-500/25', text: 'text-teal-700 dark:text-teal-200', hex: '#5eead4' },
  { bar: 'bg-indigo-400 dark:bg-indigo-400/80', dot: 'bg-indigo-300', border: 'border-indigo-400 dark:border-indigo-400/70', soft: 'bg-indigo-50 dark:bg-indigo-500/10', ring: 'ring-indigo-600/15 dark:ring-indigo-500/25', text: 'text-indigo-700 dark:text-indigo-200', hex: '#a5b4fc' },
  { bar: 'bg-fuchsia-400 dark:bg-fuchsia-400/80', dot: 'bg-fuchsia-300', border: 'border-fuchsia-400 dark:border-fuchsia-400/70', soft: 'bg-fuchsia-50 dark:bg-fuchsia-500/10', ring: 'ring-fuchsia-600/15 dark:ring-fuchsia-500/25', text: 'text-fuchsia-700 dark:text-fuchsia-200', hex: '#f0abfc' },
]

export default function Library() {
  const catalog = useQuery({ queryKey: ['apis'], queryFn: api.apis })
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false })
  const external = me.data?.user?.level === 'external'
  // External only: locked (discoverable) APIs and the organization's requests; same component for every organization.
  const lockedApis = useQuery({ queryKey: ['availableApis'], queryFn: api.availableApis, enabled: external, retry: false })
  const myRequests = useQuery({ queryKey: ['accessRequests'], queryFn: () => api.accessRequests(), enabled: external, retry: false })
  const [requestOpen, setRequestOpen] = useState(false)
  const [externalTab, setExternalTab] = useState('Available APIs')
  const [params, setParams] = useSearchParams()
  const qParam = params.get('q')
  const apiParam = params.get('api')
  const [query, setQuery] = useState(() => qParam || '')
  const [domain, setDomain] = useState('')
  const [owner, setOwner] = useState('')
  const [page, setPage] = useState(1)
  const [tab, setTab] = useState('Overview')
  const [docView, setDocView] = useState('guide')
  const [experience, setExperience] = useState(null)
  const [hoveredDomain, setHoveredDomain] = useState(null)
  const listScroll = useRef(null)

  useEffect(() => { setQuery(qParam || '') }, [qParam])
  useEffect(() => { setPage(1) }, [query, domain, owner, externalTab])

  // Deep links (e.g. from the assistant) can open a tab or Swagger; the param is consumed so the same link works again.
  const tabParam = params.get('tab')
  const tryParam = params.get('tryit') === '1'
  const guideParam = params.get('guide')
  const domainParam = params.get('domain')
  const dropParam = (name) => setParams((current) => { const next = new URLSearchParams(current); next.delete(name); return next }, { replace: true })
  useEffect(() => {
    if (!tabParam) return
    if (tabs.includes(tabParam)) setTab(tabParam)
    dropParam('tab')
  }, [tabParam])

  // Category results from the global search open the list filtered to that domain.
  useEffect(() => {
    if (!domainParam) return
    setDomain(domainParam)
    dropParam('domain')
  }, [domainParam])

  // Integration Guide experiences. Assistant links can open one (?guide=read|walkthrough|tutorial|execute); opening guided
  // execution only shows the workflow for review, it never sends anything.
  function openExperience(key) {
    if (key === 'read') {
      setExperience(null)
      setDocView('guide')
      setTab('Document')
      return
    }
    setExperience(key)
  }
  useEffect(() => {
    if (!guideParam) return
    if (['read', 'walkthrough', 'tutorial', 'execute'].includes(guideParam)) openExperience(guideParam)
    dropParam('guide')
  }, [guideParam])
  const shownApi = useRef(apiParam)
  useEffect(() => {
    if (shownApi.current !== apiParam) setExperience(null)
    shownApi.current = apiParam
  }, [apiParam])
  const workflowGuide = useQuery({ queryKey: ['integrationGuide', apiParam], queryFn: () => api.integrationGuide(apiParam), enabled: Boolean(apiParam && experience), retry: false, staleTime: CACHE_MS })
  const workflowDefinition = workflowGuide.data?.definition || null

  useEffect(() => {
    setApiView(apiParam ? { specId: apiParam, tab } : null)
  }, [apiParam, tab])
  useEffect(() => () => setApiView(null), [])

  // Opening an API is a history entry, so the browser Back button returns to the list.
  function openApi(id) {
    listScroll.current = window.scrollY
    setParams((current) => { const next = new URLSearchParams(current); next.set('api', id); return next })
    window.scrollTo({ top: 0 })
  }

  function backToList() {
    setParams((current) => { const next = new URLSearchParams(current); next.delete('api'); return next })
  }

  useEffect(() => {
    if (apiParam || listScroll.current === null) return
    const top = listScroll.current
    listScroll.current = null
    requestAnimationFrame(() => window.scrollTo({ top }))
  }, [apiParam])

  const items = catalog.data || []
  const options = useMemo(() => ({
    domains: unique(items.map((item) => item.domain)),
    owners: unique(items.flatMap(ownersOf)),
  }), [items])

  const domainBreakdown = useMemo(() => {
    const map = new Map()
    for (const item of items) {
      const key = item.domain || 'Uncategorized'
      map.set(key, (map.get(key) || 0) + 1)
    }
    return [...map.entries()]
      .map(([name, count]) => {
        const share = (count / items.length) * 100
        return { name, count, percent: share < 1 ? '<1%' : `${Math.round(share)}%` }
      })
      .sort((a, b) => b.count - a.count)
  }, [items])

  const visible = useMemo(() => items.filter((item) => {
    const haystack = `${item.name} ${displayApiName(item.name)} ${item.desc} ${item.endpoint} ${item.owner}`.toLowerCase()
    return (!domain || item.domain === domain)
      && (!owner || ownersOf(item).includes(owner))
      && haystack.includes(query.toLowerCase())
  }), [items, query, domain, owner])

  const locked = lockedApis.data || []
  // Locked entries carry only a public name and summary, so attribute filters exclude them.
  const lockedVisible = domain || owner ? [] : locked.filter((item) => `${item.name} ${displayApiName(item.name)} ${item.summary}`.toLowerCase().includes(query.toLowerCase()))
  const showUnlocked = !external || externalTab !== 'Locked APIs'
  const showLocked = external && (externalTab === 'Available APIs' || externalTab === 'Locked APIs')
  const shownCount = (showUnlocked ? visible.length : 0) + (showLocked ? lockedVisible.length : 0)
  const pendingRequests = (myRequests.data || []).filter((request) => request.status === 'PENDING').length
  const clearFilters = () => { setQuery(''); setDomain(''); setOwner('') }

  const selected = apiParam ? items.find((item) => item.id === apiParam) || null : null

  if (catalog.isLoading) return <LoadingState label="Loading API library" />
  if (catalog.isError) return <ErrorState title="Unable to load the API library" onRetry={() => catalog.refetch()} />

  if (selected) {
    const title = displayApiName(selected.name)
    return (
      <div className="flex min-w-0 flex-col gap-3">
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 text-sm">
          <button type="button" onClick={backToList} className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 font-semibold text-ink-muted hover:bg-surface-muted hover:text-ink">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            API Library
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
          <span className="truncate font-semibold text-ink" aria-current="page">{title}</span>
        </nav>
        <Panel>
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-2xl font-black text-ink" title={title === selected.name ? undefined : selected.name}>{title}</h1>
              {selected.desc
                ? <p className="mt-1 line-clamp-2 max-w-3xl text-sm text-ink-muted" title={selected.desc}>{selected.desc}</p>
                : <p className="mt-1 text-sm italic text-ink-muted">No description in the specification or repository.</p>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="break-anywhere rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs text-ink">{selected.endpoint}</code>
                {selected.discovery && <SpecInfo discovery={selected.discovery} />}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <TryItOutButton item={selected} user={me.data?.user} title={title} autoOpen={tryParam} onAutoOpened={() => dropParam('tryit')} />
            </div>
          </div>
          <div className="z-10 -mx-5 mb-4 flex flex-wrap items-center gap-2 border-y border-line bg-surface px-5 py-2 md:sticky md:top-[4.75rem]">
            <div role="tablist" aria-label="API details" className="flex min-w-0 flex-1 flex-wrap gap-1">
              {tabs.map((name) => (
                <button
                  key={name}
                  id={`api-tab-${name}`}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  aria-controls={`api-panel-${name}`}
                  onClick={() => { setTab(name); setDocView('guide') }}
                  className={`rounded-md px-3 py-1.5 text-sm font-semibold ${tab === name ? 'bg-navy text-white' : 'bg-surface-muted text-ink'}`}
                >
                  {name}
                </button>
              ))}
            </div>
            <span className="hidden max-w-[16rem] truncate text-xs font-semibold text-ink-muted lg:inline">{title}</span>
            <button type="button" onClick={backToList} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs font-semibold">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              All APIs
            </button>
          </div>
          <div role="tabpanel" id={`api-panel-${tab}`} aria-labelledby={`api-tab-${tab}`} className="min-w-0">
            {tab === 'Overview' && <Overview item={selected} onOpenAttachments={() => { setDocView('files'); setTab('Document') }} onOpenExperience={openExperience} />}
            {tab === 'Schema' && <Schema schema={selected.schema} draft={selected.discovery?.kind === 'draft'} />}
            {tab === 'Examples' && <Examples key={selected.id} item={selected} />}
            {tab === 'Document' && <Document key={`${selected.id}-${docView}`} item={selected} user={me.data?.user} initialView={docView} onOpenExperience={openExperience} />}
            {tab === 'Change Log' && <ChangeLog key={selected.id} item={selected} user={me.data?.user} />}
          </div>
        </Panel>
        <Walkthrough open={experience === 'walkthrough'} onOpenChange={(next) => !next && setExperience(null)} definition={workflowDefinition} onOpen={openExperience} />
        <TutorialPlayer open={experience === 'tutorial'} onOpenChange={(next) => !next && setExperience(null)} definition={workflowDefinition} />
        <GuidedExecution open={experience === 'execute'} onOpenChange={(next) => !next && setExperience(null)} definition={workflowDefinition?.executable ? workflowDefinition : null} />
        {experience === 'execute' && workflowDefinition && !workflowDefinition.executable && (
          <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">Guided execution isn't available for {title}: {workflowDefinition.blockers[0] || 'information is missing'} <button type="button" onClick={() => setExperience(null)} className="ml-1 font-semibold underline">Dismiss</button></p>
        )}
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <header className="rounded-lg border border-line bg-surface px-5 py-3 shadow-sm">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-10">
          <div className="min-w-0 lg:shrink-0">
            <h1 className="text-2xl font-black text-ink sm:text-3xl">API Library</h1>
            <p className="mt-1 max-w-xl text-sm text-ink-muted">{external ? `APIs available to ${me.data.user.organizationName}. Open an unlocked API to review its spec and documents, or request access to a locked one.` : 'Open an API to review its spec, examples, and supporting documents.'}</p>
          </div>
          <div className="w-full min-w-0 lg:flex-1" onMouseLeave={() => setHoveredDomain(null)}>
            <div className="flex items-center gap-3">
              <div className="flex shrink-0 items-baseline gap-2">
                <span className="text-2xl font-black leading-none text-ink">{items.length}</span>
                <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{external ? 'Unlocked APIs' : 'Total APIs'}</span>
              </div>
              <div className="flex h-2.5 min-w-0 flex-1 items-stretch overflow-hidden rounded-full">
                {domainBreakdown.map((entry, index) => {
                  const tone = DOMAIN_PALETTE[index % DOMAIN_PALETTE.length]
                  const dimmed = hoveredDomain && hoveredDomain !== entry.name
                  return (
                    <div
                      key={entry.name}
                      className={`h-full transition-opacity ${tone.bar} ${dimmed ? 'opacity-30' : ''}`}
                      style={{ flexGrow: entry.count, flexBasis: 0 }}
                      onMouseEnter={() => setHoveredDomain(entry.name)}
                    />
                  )
                })}
              </div>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
              {domainBreakdown.map((entry, index) => {
                const tone = DOMAIN_PALETTE[index % DOMAIN_PALETTE.length]
                const isTop = index === 0
                const active = hoveredDomain === entry.name
                return (
                  <div
                    key={entry.name}
                    tabIndex={0}
                    aria-label={`${entry.name}: ${entry.percent} of APIs`}
                    className={`relative flex cursor-default items-center gap-1.5 whitespace-nowrap rounded outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-sky-400 ${hoveredDomain && !active ? 'opacity-50' : ''}`}
                    onMouseEnter={() => setHoveredDomain(entry.name)}
                    onFocus={() => setHoveredDomain(entry.name)}
                    onBlur={() => setHoveredDomain(null)}
                  >
                    <span className={`h-2 w-2 shrink-0 rounded-full ${tone.bar}`} />
                    <span className={isTop || active ? 'font-bold text-ink' : 'text-ink-muted'}>{entry.name}</span>
                    {isTop && <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ring-1 ring-inset ${tone.soft} ${tone.text} ${tone.ring}`}>Most used</span>}
                    {active && (
                      <span role="tooltip" className="pointer-events-none absolute bottom-full left-0 z-20 mb-1.5 whitespace-nowrap rounded-md bg-navy px-2 py-1 text-[11px] font-semibold text-white shadow-lg">
                        {entry.percent} of APIs
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </header>
      {external && (
        <SegmentedControl
          label="View"
          value={externalTab}
          onChange={setExternalTab}
          options={[
            { value: 'Available APIs', label: `Available APIs · ${items.length + locked.length}` },
            { value: 'My APIs', label: `My APIs · ${items.length}` },
            { value: 'Locked APIs', label: `Locked APIs · ${locked.length}` },
            { value: 'My Requests', label: pendingRequests ? `My Requests · ${pendingRequests} pending` : 'My Requests' },
          ]}
        />
      )}
      {external && externalTab === 'My Requests' && (
        <div className="grid gap-3">
          {!requestOpen && <button type="button" className="self-start rounded-md border bg-surface px-3 py-2 text-sm font-semibold" onClick={() => setRequestOpen(true)}>Request an integration that isn't listed</button>}
          <ExternalRequests open={requestOpen} onClose={() => setRequestOpen(false)} />
        </div>
      )}
      {(!external || externalTab !== 'My Requests') && (<>
      <section aria-label="Find APIs" className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(220px,1.6fr)_repeat(2,minmax(0,1fr))]">
        <div className="min-w-0 sm:col-span-2 lg:col-span-1"><SearchField id="api-search" label="Search APIs" hideLabel value={query} onChange={setQuery} placeholder="Search by name, path or owner" /></div>
        <Filter label="Domain" value={domain} onChange={setDomain} options={options.domains} />
        <Filter label="Owner" value={owner} onChange={setOwner} options={options.owners} />
      </section>
      {(query || domain || owner) && showUnlocked && (
        <p className="-mt-2 flex items-center gap-2 text-xs text-ink-muted">
          {visible.length} of {items.length} APIs
          <button type="button" onClick={clearFilters} className="font-semibold text-ink underline">Clear</button>
        </p>
      )}
      <div className="grid min-w-0 gap-2 sm:grid-cols-2 2xl:grid-cols-3">
            {external && shownCount === 0 && (items.length + locked.length === 0 ? (
              <EmptyState title="No APIs are available to your organization yet" description="Describe the integration you need and Coaction will review the request." action={<button type="button" className="rounded-md border bg-surface px-3 py-2 text-sm font-semibold" onClick={() => { setExternalTab('My Requests'); setRequestOpen(true) }}>Request an integration</button>} />
            ) : externalTab === 'My APIs' && items.length === 0 ? (
              <EmptyState title="No unlocked APIs yet" description="Request access to a locked API to unlock its documentation." action={<button type="button" className="rounded-md border bg-surface px-3 py-2 text-sm font-semibold" onClick={() => setExternalTab('Locked APIs')}>View locked APIs</button>} />
            ) : externalTab === 'Locked APIs' && locked.length === 0 ? (
              <EmptyState title="No locked APIs" description="Every API listed for your organization is already unlocked." />
            ) : (
              <EmptyState title="No APIs match" description="Clear a filter or try a shorter search." action={<button type="button" className="rounded-md border bg-surface px-3 py-2 text-sm font-semibold" onClick={clearFilters}>Clear filters</button>} />
            ))}
            {!external && visible.length === 0 && (
              <EmptyState title="No APIs match" description="Clear a filter or try a shorter search." action={<button type="button" className="rounded-md border bg-surface px-3 py-2 text-sm font-semibold" onClick={clearFilters}>Clear filters</button>} />
            )}
            {showUnlocked && visible.slice((Math.min(page, pageCount(visible.length)) - 1) * PAGE_SIZE, Math.min(page, pageCount(visible.length)) * PAGE_SIZE).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openApi(item.id)}
                title={item.desc || item.endpoint}
                className="flex min-w-0 items-center gap-3 rounded-lg bg-surface px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(18,32,51,0.04)] ring-1 ring-line/80 transition hover:bg-surface-muted hover:ring-navy"
              >
                <span className="min-w-0 flex-1">
                  <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-bold">
                    {external && <LockOpen className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-label="Unlocked" />}
                    <span className="truncate">{displayApiName(item.name)}</span>
                  </h2>
                  <span className="mt-0.5 block truncate text-xs text-ink-muted">{item.domain || 'Uncategorized'}</span>
                </span>
              </button>
            ))}
            {showLocked && lockedVisible.map((item) => <LockedApiCard key={item.id} item={item} />)}
            {showLocked && lockedApis.isError && <p className="text-sm text-red-700">Unable to load locked APIs.</p>}
      </div>
      {showUnlocked && visible.length > PAGE_SIZE && (
        <Pagination page={Math.min(page, pageCount(visible.length))} total={visible.length} onChange={(next) => { setPage(next); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
      )}
      </>)}
    </div>
  )
}

function Overview({ item, onOpenAttachments, onOpenExperience }) {
  const docs = useQuery({ queryKey: ['documents', item.id], queryFn: () => api.apiDocuments(item.id), retry: false, staleTime: CACHE_MS })
  const replaced = new Set((docs.data?.documents || []).map((doc) => doc.previousId).filter(Boolean))
  const attachmentCount = docs.data ? (docs.data.documents || []).filter((doc) => !replaced.has(doc.id)).length + (item.discovery?.documents?.length || 0) : null
  const facts = [
    ['Owner', item.owner],
    ['Domain', item.domain],
    ['Version', [item.type, item.version].filter(Boolean).join(' ')],
  ].filter(([, value]) => value)
  return (
    <div className="space-y-6 text-sm">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">{label}</dt>
            <dd className="mt-0.5 break-anywhere font-semibold text-ink">{value}</dd>
          </div>
        ))}
        <div className="min-w-0">
          <dt className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">Attachments</dt>
          <dd className="mt-0.5">
            {attachmentCount === null
              ? <span className="text-ink-muted">…</span>
              : <button type="button" onClick={onOpenAttachments} className="inline-flex items-center gap-1 font-semibold text-ink underline decoration-line underline-offset-2 hover:decoration-ink"><Paperclip className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />{attachmentCount ? `${attachmentCount} ${attachmentCount === 1 ? 'file' : 'files'}` : 'None yet'}</button>}
          </dd>
        </div>
      </dl>
      {item.document?.whenToUse && (
        <section>
          <h3 className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">When to use</h3>
          <p className="mt-1 max-w-3xl text-ink">{item.document.whenToUse}</p>
        </section>
      )}
      <GettingStarted item={item} onOpen={onOpenExperience} />
      <TechnicalInformation item={item} />
    </div>
  )
}

// Collapsed by default; the summary line says what is inside so nothing has to be opened to find out.
function Disclosure({ title, hint, icon: Icon, children, className = '' }) {
  return (
    <details className={`group/disclosure ${className}`}>
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1.5 text-sm font-semibold text-ink hover:text-navy dark:hover:text-white [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open/disclosure:rotate-90" aria-hidden="true" />
        {Icon && <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />}
        {title}
        {hint && <span className="min-w-0 truncate text-xs font-normal text-ink-muted">{hint}</span>}
      </summary>
      <div className="pb-2 pl-6 pt-2">{children}</div>
    </details>
  )
}

function TechnicalInformation({ item }) {
  const discovery = item.discovery
  const endpointCount = discovery?.kind === 'draft' ? discovery.endpoints?.length || 0 : 0
  const rows = [
    ['Endpoint', <code key="endpoint" className="font-mono text-xs">{item.endpoint}</code>],
    ['Environment', item.environment || item.servers?.[0]?.description || <span key="env" className="text-ink-muted">Not recorded on this spec</span>],
    ['Tags', item.tags?.length ? item.tags.join(', ') : <span key="tags" className="text-ink-muted">None</span>],
  ]
  const hint = ['endpoint', 'environment', 'tags', discovery && 'source', endpointCount && `${endpointCount} source endpoints`].filter(Boolean).join(' · ')
  return (
    <Disclosure title="Technical information" hint={hint} icon={Info} className="border-t border-line pt-3">
      <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-bold uppercase text-ink-muted">{label}</dt>
            <dd className="break-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      {discovery && <SourceProvenance discovery={discovery} />}
    </Disclosure>
  )
}

const EXPERIENCES = [
  { key: 'read', label: 'Read guide', icon: BookOpen },
  { key: 'walkthrough', label: 'Start walkthrough', icon: GraduationCap },
  { key: 'tutorial', label: 'Watch tutorial', icon: PlayCircle },
  { key: 'execute', label: 'Guided execution', icon: Play },
]

// Compact Getting started: the dependency flow, a one-line authentication summary and four entry points. Every experience
// reads the same server-built workflow definition and opens only when requested.
function GettingStarted({ item, onOpen }) {
  const guide = useQuery({ queryKey: ['integrationGuide', item.id], queryFn: () => api.integrationGuide(item.id), retry: false, staleTime: CACHE_MS })
  const titleId = `getting-started-${item.id}`
  const data = guide.data
  const definition = data?.definition
  const header = (
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 id={titleId} className="flex items-center gap-2 text-base font-bold text-ink"><Rocket className="h-4 w-4 text-ink-muted" aria-hidden="true" />Getting started</h3>
      {definition && (
        <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
          {data.basis.label}{data.basis.commit ? ` · ${data.basis.commit}` : ''}{data.basis.syncedAt ? ` · synced ${timeAgo(data.basis.syncedAt)}` : ''}
          {data.basis.lastSyncFailed && <StatusBadge tone="warning">Last sync failed · may be outdated</StatusBadge>}
        </span>
      )}
    </div>
  )

  if (guide.isLoading) return <section aria-labelledby={titleId} className="space-y-3 rounded-lg border border-line p-4">{header}<LoadingState label="Building the guide" /></section>
  if (guide.isError || !definition) return <section aria-labelledby={titleId} className="space-y-2 rounded-lg border border-line p-4">{header}<p className="text-xs text-ink-muted">The guide couldn't be loaded{guide.error?.message ? `: ${guide.error.message}` : '.'}</p></section>
  const unavailable = { execute: definition.executable ? null : definition.blockers[0] || 'Information is missing.' }

  return (
    <section aria-labelledby={titleId} className="space-y-4 rounded-lg border border-line p-4">
      {header}
      <WorkflowDiagram definition={definition} />
      <p className="flex items-start gap-2 text-ink">
        <KeyRound className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
        <span>{authSummary(data.authentication)}</span>
      </p>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        {EXPERIENCES.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            disabled={Boolean(unavailable[key])}
            title={unavailable[key] || undefined}
            onClick={() => onOpen(key)}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${key === 'read' ? 'bg-navy text-white hover:opacity-90' : 'border border-line bg-surface text-ink hover:bg-surface-muted'}`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      {unavailable.execute && <p className="-mt-2 text-[11px] text-ink-muted">Guided execution is unavailable: {unavailable.execute}</p>}
    </section>
  )
}
function authSummary(auth) {
  const scheme = auth.schemes?.[0]
  const kind = !scheme ? 'Authentication'
    : scheme.type === 'http' && /bearer/i.test(scheme.scheme || '') ? `Bearer token${scheme.bearerFormat ? ` (${scheme.bearerFormat})` : ''}`
      : scheme.type === 'apiKey' ? `API key${scheme.location ? ` in ${scheme.location}` : ''}`
        : scheme.type === 'oauth2' ? 'OAuth 2.0' : scheme.type === 'openIdConnect' ? 'OpenID Connect' : `${scheme.type} ${scheme.scheme || ''}`.trim()
  const ops = auth.operations || {}
  const base = auth.status === 'required' ? `${kind} required${ops.total ? ` on ${ops.secured} of ${ops.total} operations` : ''}`
    : auth.status === 'none' ? 'No authentication required.'
      : auth.status === 'undeclared' ? 'Authentication isn\'t declared in the specification.'
        : 'Authentication requirements are unknown.'
  if (auth.status !== 'required') return base
  const issuer = auth.tokenIssuer || {}
  const source = issuer.status === 'declared' ? (issuer.url ? `token URL ${issuer.url}` : issuer.operation ? `token from ${issuer.operation.method} ${issuer.operation.path}` : 'token source declared')
    : issuer.status === 'documented' ? `token from ${issuer.api?.name}`
      : issuer.status === 'unverified' ? 'token issuer not stated in the documentation'
        : 'token issuer not documented'
  return `${base}; ${source}.`
}

// Everything below comes from static analysis of the repository; nothing is AI-generated or inferred.
const METHOD_TONES = {
  GET: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-200 dark:ring-sky-500/25',
  POST: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/25',
  PUT: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/25',
  PATCH: 'bg-teal-50 text-teal-700 ring-teal-600/20 dark:bg-teal-500/10 dark:text-teal-200 dark:ring-teal-500/25',
  DELETE: 'bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-500/10 dark:text-red-200 dark:ring-red-500/25',
}
const VERSION_SEGMENT = /^(api|v\d+(\.\d+)?|v?\{[^}]*version[^}]*\})$/i
const DIAGNOSTIC_SEGMENT = /^(health|healthz|healthcheck|ready|readiness|live|liveness|ping|diagnostics?|metrics)$/i
const AUTH_LABELS = { required: '[Authorize]', anonymous: '[AllowAnonymous]' }

// Groups by the first two static route segments after any api/version prefix.
function groupEndpoints(endpoints) {
  const groups = new Map()
  for (const endpoint of endpoints) {
    const segments = endpoint.path.split('/').filter(Boolean)
    while (segments.length > 1 && VERSION_SEGMENT.test(segments[0])) segments.shift()
    const prefix = []
    for (const segment of segments) {
      if (segment.startsWith('{') || prefix.length === 2) break
      prefix.push(segment)
    }
    const key = `/${prefix.join('/')}`
    if (!groups.has(key)) groups.set(key, { key, diagnostic: prefix.some((segment) => DIAGNOSTIC_SEGMENT.test(segment)), endpoints: [] })
    groups.get(key).endpoints.push(endpoint)
  }
  return [...groups.values()].sort((a, b) => Number(a.diagnostic) - Number(b.diagnostic))
}

function AuthIndicator({ auth }) {
  const label = AUTH_LABELS[auth] || 'No authorization attribute found'
  const Icon = auth === 'anonymous' ? LockOpen : Lock
  return (
    <span title={`${label} (source attribute)`} className={`inline-flex shrink-0 items-center ${auth ? 'text-ink' : 'text-ink-muted/50'}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  )
}

function EndpointRow({ endpoint }) {
  const fileName = endpoint.file?.split('/').pop()
  return (
    <details className="group rounded-md ring-1 ring-line open:bg-surface-muted/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-2.5 py-1.5 [&::-webkit-details-marker]:hidden">
        <span className={`inline-flex w-16 shrink-0 justify-center rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ring-1 ring-inset ${METHOD_TONES[endpoint.method] || 'bg-surface-muted text-ink ring-line'}`}>{endpoint.method}</span>
        <span className="min-w-0 flex-1 break-anywhere font-mono text-xs">{endpoint.path}</span>
        <AuthIndicator auth={endpoint.auth} />
        <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted transition-transform group-open:rotate-90" aria-hidden="true" />
      </summary>
      <dl className="grid gap-x-4 gap-y-2 border-t border-line px-3 py-2.5 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]">
        <dt className="font-bold uppercase text-ink-muted">Request body</dt>
        <dd className="break-anywhere font-mono">{endpoint.requestType || <span className="font-sans text-ink-muted">Not declared in source</span>}</dd>
        <dt className="font-bold uppercase text-ink-muted">Responses</dt>
        <dd>
          {endpoint.responses?.length ? (
            <ul className="grid gap-1">
              {endpoint.responses.map((response, index) => (
                <li key={`${response.status}-${index}`} className="flex flex-wrap gap-2 font-mono">
                  <span className="w-8 font-bold">{response.status ?? '—'}</span>
                  <span className="min-w-0 break-anywhere">{response.type || <span className="font-sans text-ink-muted">No model declared</span>}</span>
                </li>
              ))}
            </ul>
          ) : <span className="text-ink-muted">No ProducesResponseType attributes</span>}
        </dd>
        <dt className="font-bold uppercase text-ink-muted">Authorization</dt>
        <dd>{AUTH_LABELS[endpoint.auth] ? <span className="font-mono">{AUTH_LABELS[endpoint.auth]}</span> : <span className="text-ink-muted">No attribute on the action or controller</span>}</dd>
        <dt className="font-bold uppercase text-ink-muted">Source</dt>
        <dd className="min-w-0">
          <span className="font-mono">{fileName}:{endpoint.line}</span>
          <details className="mt-1">
            <summary className="cursor-pointer text-ink-muted underline">Full path</summary>
            <code className="mt-1 block break-anywhere">{endpoint.file}:{endpoint.line}</code>
          </details>
        </dd>
      </dl>
    </details>
  )
}

function SourceProvenance({ discovery }) {
  const draft = discovery.kind === 'draft'
  const endpoints = discovery.endpoints || []
  const groups = groupEndpoints(endpoints)
  const count = (auth) => endpoints.filter((endpoint) => (endpoint.auth || null) === auth).length
  const summary = [
    [endpoints.length, endpoints.length === 1 ? 'endpoint' : 'endpoints'],
    [count('required'), '[Authorize]'],
    [count('anonymous'), '[AllowAnonymous]'],
    [count(null), 'no attribute'],
  ].filter(([value], index) => index === 0 || value > 0)
  const details = [
    ['Repository', discovery.repository],
    ['Branch', discovery.branch],
    [draft ? 'Project' : 'Specification file', draft ? discovery.projectPath : discovery.specPath],
    ['Commit', String(discovery.commit || '').slice(0, 7)],
    ['Discovered', discovery.discoveredAt ? new Date(discovery.discoveredAt).toLocaleString() : ''],
    ['Swagger configuration', discovery.swagger ? `Generated at runtime · ${discovery.swagger.file}:${discovery.swagger.line}${discovery.swagger.title ? ` · “${discovery.swagger.title}” ${discovery.swagger.version || ''}` : ''}` : 'None found in source'],
    ...(discovery.descSource ? [['Purpose text', discovery.descSource === 'README' ? discovery.readme?.path : 'Swagger configuration']] : []),
  ]
  return (
    <section className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-xs font-bold uppercase tracking-wide text-ink-muted">Source</h4>
          <StatusBadge tone={draft ? 'warning' : 'success'}>{draft ? 'Draft from source' : 'Official specification imported'}</StatusBadge>
        </div>
        {draft && (
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-muted">
            {summary.map(([value, label]) => <span key={label}><span className="font-bold text-ink">{value}</span> {label}</span>)}
          </p>
        )}
      </div>
      {draft && <p className="text-xs text-ink-muted">Derived from source code, not an official OpenAPI definition; schemas and effective authentication aren't inferred.</p>}
      {draft && groups.map((group) => (
        <details key={group.key} open={!group.diagnostic} className="group/section">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-1 text-xs font-bold uppercase tracking-wide text-ink-muted [&::-webkit-details-marker]:hidden">
            <ChevronRight className="h-3.5 w-3.5 transition-transform group-open/section:rotate-90" aria-hidden="true" />
            <span className="font-mono normal-case tracking-normal text-ink">{group.key}</span>
            {group.diagnostic && <span>Health &amp; diagnostics</span>}
            <span className="font-normal normal-case">· {group.endpoints.length}</span>
          </summary>
          <div className="mt-1 grid gap-1.5">
            {group.endpoints.map((endpoint) => <EndpointRow key={`${endpoint.method} ${endpoint.path}`} endpoint={endpoint} />)}
          </div>
        </details>
      ))}
      <dl className="grid gap-x-4 gap-y-2 text-xs sm:grid-cols-[8rem_minmax(0,1fr)]">
        {details.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="font-bold uppercase text-ink-muted">{label}</dt>
            <dd className="break-anywhere font-mono">{value || '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const useSpec = (id, enabled = true) => useQuery({ queryKey: ['spec', id], queryFn: () => api.spec(id), retry: false, staleTime: 5 * 60 * 1000, enabled })

// Official spec first; for source-derived drafts, the validated generated spec (labelled unverified wherever shown).
function useEffectiveSpec(item) {
  const isDraft = item.discovery?.kind === 'draft'
  const official = useSpec(item.id, !isDraft)
  const draft = useQuery({ queryKey: ['draftSpec', item.id], queryFn: () => api.draftSpec(item.id), retry: false, staleTime: 5 * 60 * 1000, enabled: Boolean(isDraft && item.discovery?.generated?.valid) })
  if (!isDraft) return { ...official, draft: false }
  if (!item.discovery?.generated?.valid) return { data: undefined, isLoading: false, isError: true, error: new Error('No official specification, and no valid source-derived draft could be generated.'), draft: true }
  return { data: draft.data, isLoading: draft.isLoading, isError: draft.isError, error: draft.error, draft: true }
}

const CHANGE_TYPES = { breaking: 'Breaking', 'non-breaking': 'Non-breaking', documentation: 'Documentation', 'specification-origin': 'Spec source changed' }

function timeAgo(value) {
  if (!value) return ''
  const minutes = Math.round((Date.now() - new Date(value).getTime()) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`
  return new Date(value).toLocaleDateString()
}

// One compact indicator for specification origin, verification and sync status.
function SpecInfo({ discovery }) {
  const generated = discovery.kind === 'draft'
  const sync = discovery.sync || {}
  const failed = sync.status === 'failed'
  const review = discovery.review?.status === 'pending'
  const commit = String(discovery.generated?.commit || discovery.commit || '').slice(0, 7)
  const title = [
    generated ? `Generated from repository source code (${discovery.repository} @ ${commit}). Internal only until reviewed and approved.` : `Official OpenAPI specification imported from ${discovery.repository} (${discovery.specPath}).`,
    discovery.generated?.lastFailure ? `Latest regeneration failed (${String(discovery.generated.lastFailure.commit || '').slice(0, 7)}); showing the last valid version.` : '',
    sync.mode === 'Manual' ? 'Sync: manual.' : sync.nextSyncAt ? `Next sync ${new Date(sync.nextSyncAt).toLocaleString()}.` : '',
  ].filter(Boolean).join(' ')
  return (
    <span title={title} className="inline-flex items-center gap-1.5 rounded-md bg-surface-muted px-2 py-0.5 text-xs font-semibold text-ink ring-1 ring-inset ring-line">
      <Info className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
      {generated ? 'Generated from source' : 'Official OpenAPI'}
      <span className="font-normal text-ink-muted">· {failed ? 'Sync failed' : 'Synced'} {timeAgo(sync.lastSyncAt || discovery.discoveredAt)}</span>
      {review && <span className="rounded bg-amber-100 px-1 text-amber-900 dark:bg-amber-500/20 dark:text-amber-100">Review required</span>}
      <span className="sr-only">{title}</span>
    </span>
  )
}

function useSourceFile(item, path) {
  return useQuery({ queryKey: ['sourceFile', item.id, path], queryFn: () => api.sourceFile(item.id, path), enabled: Boolean(path), retry: false, staleTime: 5 * 60 * 1000 })
}

function RepositorySamples({ item }) {
  const samples = item.discovery?.samples || []
  const requests = item.discovery?.requests || []
  const [path, setPath] = useState(samples[0]?.path || '')
  const file = useSourceFile(item, path)
  const value = useMemo(() => {
    try { return file.data ? JSON.parse(file.data.content) : undefined } catch { return file.data?.content }
  }, [file.data])
  if (!samples.length && !requests.length) return null
  return (
    <div className="space-y-5">
    {samples.length > 0 && (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">Repository samples</h3>
        <StatusBadge tone="neutral">From source</StatusBadge>
        {samples.length > 1 && (
          <select aria-label="Repository sample" value={path} onChange={(event) => setPath(event.target.value)} className={selectClass}>
            {samples.map((sample) => <option key={sample.path} value={sample.path}>{sample.title}{sample.states?.length ? ` (${sample.states.join(', ')})` : ''}</option>)}
          </select>
        )}
      </div>
      <p className="break-anywhere text-xs text-ink-muted">Documented sample committed at <span className="font-mono">{path}</span> @ {String(samples.find((sample) => sample.path === path)?.commit || '').slice(0, 7)}. Not validated against the API; internal only.</p>
      {file.isLoading ? <LoadingState label="Loading sample" /> : file.isError ? <p className="text-xs text-red-700">{file.error?.message}</p> : (
        <CodeBlock title={samples.find((sample) => sample.path === path)?.title || 'Sample'} value={value} actions={value !== undefined && (
          <button type="button" onClick={() => saveBlob(new Blob([file.data.content], { type: 'application/json' }), path.split('/').pop())} className="rounded-md border border-line bg-surface px-2 py-1 text-xs font-semibold">Download</button>
        )} />
      )}
    </section>
    )}
    {requests.length > 0 && (
      <section className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">Request scenarios</h3>
          <StatusBadge tone="neutral">From source</StatusBadge>
        </div>
        <p className="break-anywhere text-xs text-ink-muted">Documented in <span className="font-mono">{[...new Set(requests.map((entry) => entry.file))].join(', ')}</span>{requests[0]?.baseUrl ? ` (local base URL ${requests[0].baseUrl})` : ''}. Header values are not stored.</p>
        <ul className="grid gap-1.5">
          {requests.map((entry, index) => {
            const linked = samples.find((sample) => sample.path === entry.bodyFile)
            return (
              <li key={`${entry.file}-${index}`} className="rounded-md px-3 py-2 text-xs ring-1 ring-line">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{entry.name}</span>
                  {entry.auth ? <StatusBadge tone="warning">Bearer token</StatusBadge> : <StatusBadge tone="success">Anonymous</StatusBadge>}
                </div>
                <p className="mt-1 break-anywhere font-mono">{entry.method} {entry.path}</p>
                {entry.headers.length > 0 && <p className="mt-1 text-ink-muted">Headers: {entry.headers.join(', ')}</p>}
                {entry.bodyFile && (
                  <p className="mt-1 text-ink-muted">Body: {linked ? <button type="button" onClick={() => setPath(linked.path)} className="font-semibold underline">{linked.title}</button> : <span className="font-mono">{entry.bodyFile} (not linked)</span>}</p>
                )}
                {entry.inlineBody && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-surface-muted p-2">{entry.inlineBody}</pre>}
              </li>
            )
          })}
        </ul>
      </section>
    )}
    </div>
  )
}

function RepositoryDocuments({ item }) {
  const documents = item.discovery?.documents || []
  const [open, setOpen] = useState('')
  const file = useSourceFile(item, open)
  if (!documents.length) return null
  return (
    <section>
      <ul className="divide-y divide-line rounded-md border border-line">
        {documents.map((doc) => (
          <li key={doc.path}>
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="min-w-0 flex-1" title={doc.excerpt || undefined}>
                <span className="flex items-center gap-2 font-semibold">
                  <span title="Found in the connected repository · internal only"><FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-label="Repository document" /></span>
                  <span className="min-w-0 truncate">{doc.title}</span>
                </span>
                <span className="block truncate font-mono text-xs text-ink-muted">{doc.path}</span>
                {doc.excerpt && open !== doc.path && <span className="mt-0.5 block truncate text-xs text-ink-muted">{doc.excerpt}</span>}
              </span>
              <button type="button" onClick={() => setOpen(open === doc.path ? '' : doc.path)} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs font-semibold">
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                {open === doc.path ? 'Hide' : 'Preview'}
              </button>
            </div>
            {open === doc.path && (
              <div className="border-t border-line px-3 py-2">
                {file.isLoading ? <LoadingState label="Loading document" /> : file.isError ? <p className="text-xs text-red-700">{file.error?.message}</p> : (
                  <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-xs">{file.data?.content}</pre>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

// Resolves local "#/..." references only; remote references are never fetched.
function resolveRef(spec, node) {
  let current = node
  for (let i = 0; i < 5 && typeof current?.$ref === 'string' && current.$ref.startsWith('#/'); i += 1) {
    current = current.$ref.slice(2).split('/').reduce((obj, key) => obj?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], spec)
  }
  return current
}

function mediaExamples(spec, holder) {
  const out = []
  const content = holder?.content
  const media = content?.['application/json'] || Object.values(content || {})[0]
  if (media?.example !== undefined) out.push({ label: 'Example', value: media.example })
  for (const [name, entry] of Object.entries(media?.examples || {})) {
    const resolved = resolveRef(spec, entry)
    if (resolved?.value !== undefined) out.push({ label: resolved.summary || name, value: resolved.value })
  }
  if (holder?.examples?.['application/json'] !== undefined) out.push({ label: 'Example', value: holder.examples['application/json'] })
  if (!out.length) {
    const schema = resolveRef(spec, media?.schema || holder?.schema)
    if (schema?.example !== undefined) out.push({ label: 'Schema example', value: schema.example })
  }
  return out
}

function specOperations(spec) {
  const ops = []
  for (const [path, pathItem] of Object.entries(spec?.paths || {})) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      const op = pathItem?.[method]
      if (!op) continue
      const bodyParam = (op.parameters || []).map((p) => resolveRef(spec, p)).find((p) => p?.in === 'body')
      ops.push({
        key: `${method.toUpperCase()} ${path}`,
        operation: op,
        requests: mediaExamples(spec, resolveRef(spec, op.requestBody) || bodyParam),
        responses: Object.entries(op.responses || {}).flatMap(([code, response]) => mediaExamples(spec, resolveRef(spec, response)).map((entry) => ({ ...entry, label: `${code} · ${entry.label}` }))),
      })
    }
  }
  return ops
}

const selectClass = 'h-8 rounded-md border border-line bg-surface px-2 text-xs'

function Examples({ item }) {
  const spec = useEffectiveSpec(item)
  const ops = useMemo(() => {
    if (spec.data) return specOperations(spec.data)
    // Spec fetch failed: fall back to the examples the catalog already extracted from the same spec.
    return [{ key: item.endpoint, requests: item.sampleRequest ? [{ label: 'Example', value: item.sampleRequest }] : [], responses: item.sampleResponse ? [{ label: `${item.responseStatus} · Example`, value: item.sampleResponse }] : [] }]
  }, [spec.data, item])
  const [opKey, setOpKey] = useState('')
  const [reqIndex, setReqIndex] = useState(0)
  const [resIndex, setResIndex] = useState(0)
  if (spec.isLoading) return <LoadingState label="Loading examples" />
  const op = ops.find((entry) => entry.key === opKey) || ops.find((entry) => entry.requests.length || entry.responses.length) || ops[0]
  const request = op?.requests[Math.min(reqIndex, op.requests.length - 1)]
  const response = op?.responses[Math.min(resIndex, op.responses.length - 1)]
  if (!request && !response) {
    if (item.discovery?.samples?.length || item.discovery?.requests?.length) return <RepositorySamples item={item} />
    return <EmptyState title="No documented examples" description={item.discovery?.kind === 'draft' ? 'No examples were found in the specification or repository samples. Examples are never generated.' : 'The specification does not include request or response examples for this API.'} />
  }
  const download = (value, suffix) => (
    <button type="button" onClick={() => { saveBlob(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }), `${item.id}-${suffix}.json`); toast.success('Sample JSON downloaded') }} className="rounded-md border border-line bg-surface px-2 py-1 text-xs font-semibold">Download</button>
  )
  return (
    <div className="space-y-3">
      {(ops.length > 1 || op.requests.length > 1 || op.responses.length > 1) && (
        <div className="flex flex-wrap gap-2">
          {ops.length > 1 && (
            <select aria-label="Operation" value={op.key} onChange={(event) => { setOpKey(event.target.value); setReqIndex(0); setResIndex(0) }} className={selectClass}>
              {ops.map((entry) => <option key={entry.key} value={entry.key}>{entry.key}</option>)}
            </select>
          )}
          {op.requests.length > 1 && (
            <select aria-label="Request example" value={reqIndex} onChange={(event) => setReqIndex(Number(event.target.value))} className={selectClass}>
              {op.requests.map((entry, index) => <option key={entry.label} value={index}>Request: {entry.label}</option>)}
            </select>
          )}
          {op.responses.length > 1 && (
            <select aria-label="Response example" value={resIndex} onChange={(event) => setResIndex(Number(event.target.value))} className={selectClass}>
              {op.responses.map((entry, index) => <option key={entry.label} value={index}>Response: {entry.label}</option>)}
            </select>
          )}
        </div>
      )}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <CodeBlock title="Request" value={request?.value} empty="No request example documented." actions={request && download(request.value, 'request')} />
        <CodeBlock title={response ? `Response · ${response.label.split(' · ')[0]}` : 'Response'} value={response?.value} empty="No response example documented." actions={response && download(response.value, 'response')} />
      </div>
    </div>
  )
}

const DOC_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'md', 'txt']
const MAX_DOC_BYTES = 10 * 1024 * 1024
const CACHE_MS = 5 * 60 * 1000

function suggestCategory(name) {
  const n = name.toLowerCase()
  if (/error|fault|troubleshoot/.test(n)) return 'Error Reference'
  if (/secur|auth|oauth|token|cert/.test(n)) return 'Security'
  if (/release|changelog|change-log|version/.test(n)) return 'Release Notes'
  if (/contract|agreement|sla|terms/.test(n)) return 'Contract / SLA'
  if (/test|sample|example|mock|data/.test(n)) return 'Test Data'
  if (/guide|onboard|integration|readme|how-?to|manual|spec/.test(n)) return 'Integration Guide'
  return 'Other'
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function saveBlob(blob, fileName) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const CONTRACT_LABELS = { official: ['success', 'Official contract'], reviewed: ['success', 'Reviewed contract'], 'review-outdated': ['warning', 'Review outdated'], unreviewed: ['neutral', 'Generated contract'] }

const DOC_VIEWS = [
  { key: 'guide', label: 'Guide', icon: BookOpen },
  { key: 'files', label: 'Attachments', icon: FolderOpen },
]

function TryItOutButton({ item, user, title, autoOpen = false, onAutoOpened }) {
  const [open, setOpen] = useState(false)
  const spec = useEffectiveSpec(item)
  const envs = item.tryEnvironments || []
  const tryText = tryMessage(item, user)
  const unavailable = spec.isLoading ? 'Loading specification…' : !spec.data ? (spec.error?.message || 'Specification unavailable.') : ''

  useEffect(() => {
    if (!autoOpen || spec.isLoading) return
    if (spec.data) setOpen(true)
    onAutoOpened?.()
  }, [autoOpen, spec.isLoading, spec.data])
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button type="button" disabled={Boolean(unavailable)} title={unavailable || (envs.length ? `Ready: ${envs.map((env) => env.name).join(', ')}` : tryText)} className="inline-flex items-center gap-1.5 rounded-md bg-navy px-3 py-1.5 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-60">
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          Try it out
          <span className={`h-1.5 w-1.5 rounded-full ${envs.length ? 'bg-emerald-400' : 'bg-amber-300'}`} aria-hidden="true" />
          <span className="sr-only">{envs.length ? '(environment ready)' : '(no approved environment)'}</span>
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex h-[90vh] w-[96vw] max-w-6xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-surface text-sm text-ink shadow-xl">
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3">
            <div className="min-w-0">
              <Dialog.Title className="text-lg font-bold">Try it out · {title}</Dialog.Title>
              <Dialog.Description className={`mt-1 text-xs ${envs.length ? 'text-ink-muted' : 'text-amber-800 dark:text-amber-200'}`}>{tryText}</Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" aria-label="Close" className="rounded p-1 text-ink-muted hover:text-ink"><X className="h-5 w-5" aria-hidden="true" /></button></Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-3">
            {spec.data && (
              <Suspense fallback={<LoadingState label="Loading Try it out" />}>
                <SwaggerPreview spec={spec.data} specId={item.id} environments={envs} unavailableReason={envs.length ? '' : tryText.replace(/^Try it out is off: /, '')} />
              </Suspense>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Document({ item, user, initialView = 'guide', onOpenExperience }) {
  const [view, setView] = useState(initialView)
  const [fileFilter, setFileFilter] = useState('all')
  const [uploadOpen, setUploadOpen] = useState(false)
  const spec = useEffectiveSpec(item)
  const internal = user?.level === 'admin' || user?.level === 'internal'
  const docs = useQuery({ queryKey: ['documents', item.id], queryFn: () => api.apiDocuments(item.id), retry: false, staleTime: CACHE_MS })
  const replaced = new Set((docs.data?.documents || []).map((doc) => doc.previousId).filter(Boolean))
  const docCount = (docs.data?.documents || []).filter((doc) => !replaced.has(doc.id)).length
  const repoCount = item.discovery?.documents?.length || 0
  const fileCount = docCount + repoCount
  const contract = CONTRACT_LABELS[item.contract]
  const counts = { files: docs.data ? fileCount : null }
  const filters = [['all', 'All', fileCount], ['uploaded', 'Uploaded', docCount], ['repository', 'Repository', repoCount]]

  // Uses the already-loaded spec, so the download costs no extra request.
  function downloadSpec() {
    saveBlob(new Blob([JSON.stringify(spec.data, null, 2)], { type: 'application/json' }), spec.draft ? `${item.id}.source-draft.openapi.json` : `${item.id}.openapi.json`)
    toast.success(spec.draft ? 'Source-derived draft OpenAPI downloaded' : 'OpenAPI definition downloaded')
  }

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface-muted/60 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          {contract && <StatusBadge tone={contract[0]}>{contract[1]}</StatusBadge>}
          {spec.isLoading && <span className="text-xs text-ink-muted">Loading specification…</span>}
          {spec.isError && <span className="text-xs text-red-700">{spec.error?.message || 'Specification unavailable.'}</span>}
        </div>
        <button type="button" onClick={downloadSpec} disabled={!spec.data} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-xs font-semibold disabled:opacity-60">
          <Download className="h-3.5 w-3.5" aria-hidden="true" />
          Download OpenAPI
        </button>
      </div>

      <div className="grid gap-4 md:grid-cols-[11rem_minmax(0,1fr)]">
        <nav aria-label="Documentation" className="flex gap-1 overflow-x-auto md:flex-col md:self-start md:overflow-visible">
          {DOC_VIEWS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              aria-current={view === key ? 'page' : undefined}
              onClick={() => setView(key)}
              className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-left text-sm font-semibold transition ${view === key ? 'bg-navy text-white' : 'text-ink hover:bg-surface-muted'}`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="flex-1">{label}</span>
              {counts[key] != null && <span className={`rounded-full px-1.5 text-[11px] font-bold ${view === key ? 'bg-white/20' : 'bg-surface-muted text-ink-muted'}`}>{counts[key]}</span>}
            </button>
          ))}
        </nav>

        <div className="min-w-0">
          {view === 'guide' && <ReadingGuide item={item} usage={usageNotes(item, spec.data)} onOpen={onOpenExperience} />}

          {view === 'files' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                {docCount > 0 && repoCount > 0 ? (
                  <div role="group" aria-label="Filter attachments" className="flex flex-wrap gap-1">
                    {filters.map(([key, label, count]) => (
                      <button key={key} type="button" aria-pressed={fileFilter === key} onClick={() => setFileFilter(key)} className={`rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset ${fileFilter === key ? 'bg-navy text-white ring-navy' : 'bg-surface text-ink ring-line hover:bg-surface-muted'}`}>
                        {label} <span className="opacity-70">{count}</span>
                      </button>
                    ))}
                  </div>
                ) : <span />}
                {internal && (
                  <button type="button" onClick={() => setUploadOpen(true)} className="inline-flex items-center gap-1.5 rounded-md bg-navy px-3 py-1.5 text-xs font-bold text-white transition hover:opacity-90">
                    <UploadIcon className="h-3.5 w-3.5" aria-hidden="true" />
                    Upload documents
                  </button>
                )}
              </div>
              <SupportingDocuments item={item} user={user} uploadOpen={uploadOpen} setUploadOpen={setUploadOpen} showList={fileFilter !== 'repository'} />
              {fileFilter !== 'uploaded' && <RepositoryDocuments item={item} />}
              {docs.data && fileCount === 0 && (
                <div className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-ink-muted">
                  <FolderOpen className="mx-auto h-6 w-6" aria-hidden="true" />
                  <p className="mt-2">{internal ? 'No attachments yet. Upload guides, runbooks or sample payloads for this API.' : 'No documents have been shared with your organization for this API.'}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const menuItemClass = 'flex cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-surface-muted'

// Usage notes the specification or repository documents state beyond the short description (reading guide "What it does").
function usageNotes(item, spec) {
  const operations = spec ? Object.values(spec.paths || {}).flatMap((pathItem) => Object.values(pathItem || {}).filter((op) => op && typeof op === 'object' && op.responses)) : []
  return [spec?.info?.description, operations[0]?.description, ...(item.discovery?.documents || []).map((doc) => doc.excerpt).slice(0, 2)].filter((text) => text && text !== item.desc)
}

function SupportingDocuments({ item, user, uploadOpen, setUploadOpen, showList = true }) {
  const queryClient = useQueryClient()
  const level = user?.level
  const internal = level === 'admin' || level === 'internal'
  const admin = level === 'admin'
  const docs = useQuery({ queryKey: ['documents', item.id], queryFn: () => api.apiDocuments(item.id), retry: false, staleTime: CACHE_MS })
  const orgs = useQuery({ queryKey: ['organizations'], queryFn: api.organizations, enabled: admin, staleTime: CACHE_MS })
  const [staged, setStaged] = useState([])
  const [uploading, setUploading] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [preview, setPreview] = useState(null)
  const inputRef = useRef(null)
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['documents', item.id] })
  const categories = docs.data?.categories || []
  const commentTemplates = docs.data?.commentTemplates || []
  const allDocs = docs.data?.documents || []
  const replacedIds = new Set(allDocs.map((doc) => doc.previousId).filter(Boolean))
  const latestDocs = allDocs.filter((doc) => !replacedIds.has(doc.id))
  const olderDocs = allDocs.filter((doc) => replacedIds.has(doc.id))
  const historyOf = (doc) => {
    const chain = []
    for (let prev = allDocs.find((d) => d.id === doc.previousId); prev && chain.length < 20; prev = allDocs.find((d) => d.id === prev.previousId)) chain.push(prev)
    return chain
  }
  const [bulk, setBulk] = useState({ category: '', tags: '', templates: [], comment: '' })
  const [expanded, setExpanded] = useState({})
  const shareTargets = (orgs.data || []).filter((org) => org.type === 'external' && org.grants.some((grant) => grant.spec_id === item.id))

  useEffect(() => () => { if (preview?.url) URL.revokeObjectURL(preview.url) }, [preview])

  function stage(fileList) {
    const next = [...fileList].map((file) => {
      const ext = file.name.split('.').pop().toLowerCase()
      const error = !DOC_EXTENSIONS.includes(ext) ? 'Unsupported type' : file.size > MAX_DOC_BYTES ? 'Over 10 MB' : ''
      return { key: `${file.name}-${file.size}-${file.lastModified}`, file, ext, error, analyzing: !error, title: titleFromName(file.name), category: suggestCategory(file.name), tags: [], version: '', reviewDate: '', description: '', templates: [], comment: '', open: false, versionOf: null, useVersion: false, duplicateOf: null, hash: '' }
    })
    const fresh = next.filter((entry) => !staged.some((c) => c.key === entry.key))
    setStaged((current) => [...current, ...fresh.filter((entry) => !current.some((c) => c.key === entry.key))])
    for (const entry of fresh.filter((e) => !e.error)) {
      suggestMetadata(entry.file, { apiTags: item.tags || [] })
        .then((suggestion) => setStaged((current) => current.map((c) => (c.key === entry.key ? withSuggestion(c, suggestion, current) : c))))
        .catch(() => setStaged((current) => current.map((c) => (c.key === entry.key ? { ...c, analyzing: false } : c))))
    }
  }

  // Suggestions only fill fields the user hasn't touched; a matching existing document becomes a version offer.
  function withSuggestion(entry, s, current) {
    const duplicate = latestDocs.concat(olderDocs).find((doc) => doc.contentHash && doc.contentHash === s.hash)
    const stagedTwin = current.find((c) => c.key !== entry.key && c.hash && c.hash === s.hash)
    const versionOf = duplicate ? null : latestDocs.find((doc) => normalizeTitle(doc.title) === normalizeTitle(s.title) || normalizeTitle(titleFromName(doc.fileName)) === normalizeTitle(titleFromName(entry.file.name))) || null
    const base = { ...entry, analyzing: false, hash: s.hash, titleSource: s.titleSource, duplicateOf: duplicate || (stagedTwin ? { title: stagedTwin.title, staged: true } : null), versionOf }
    if (entry.touched) return base
    const merged = { ...base, title: s.title, category: s.category, tags: s.tags, version: s.version, description: s.description }
    return versionOf ? reuseVersion(merged, versionOf, true) : merged
  }

  function reuseVersion(entry, prev, on) {
    if (!on) return { ...entry, useVersion: false, templates: entry.templates.filter((t) => t !== 'Updated version') }
    return { ...entry, useVersion: true, title: prev.title, category: prev.category, tags: [...new Set([...(prev.tags || []), ...entry.tags])], description: entry.description || prev.description || '', templates: [...new Set([...entry.templates, 'Updated version'])] }
  }

  const update = (key, patch) => setStaged((current) => current.map((c) => (c.key === key ? { ...c, ...patch, touched: true } : c)))
  const uploadable = staged.filter((s) => !s.error && !s.analyzing && !s.duplicateOf)

  function applyToAll() {
    setStaged((current) => current.map((c) => ({
      ...c,
      touched: true,
      ...(bulk.category ? { category: bulk.category } : {}),
      ...(bulk.tags.trim() ? { tags: [...new Set([...c.tags, ...splitTags(bulk.tags)])] } : {}),
      ...(bulk.templates.length ? { templates: [...new Set([...c.templates, ...bulk.templates])] } : {}),
      ...(bulk.comment.trim() ? { comment: bulk.comment.trim() } : {}),
    })))
    toast.success('Applied to all selected files')
  }

  async function uploadAll() {
    const queue = uploadable
    let done = 0
    for (const [index, entry] of queue.entries()) {
      setUploading(`Uploading ${index + 1} of ${queue.length}…`)
      setStaged((current) => current.map((c) => (c.key === entry.key ? { ...c, uploadError: '' } : c)))
      try {
        await api.uploadDocument(item.id, entry.file, {
          category: entry.category,
          description: entry.description,
          title: entry.title,
          tags: entry.tags,
          version: entry.version,
          reviewDate: entry.reviewDate,
          comment: entry.comment,
          templates: entry.templates,
          previousId: entry.useVersion ? entry.versionOf?.id : null,
        })
        done += 1
        setStaged((current) => current.filter((c) => c.key !== entry.key))
      } catch (error) {
        setStaged((current) => current.map((c) => (c.key === entry.key ? { ...c, uploadError: error.message } : c)))
      }
    }
    setUploading(null)
    if (done) toast.success(`${done} ${done === 1 ? 'document' : 'documents'} uploaded`)
    if (done < queue.length) toast.error(`${queue.length - done} ${queue.length - done === 1 ? 'file' : 'files'} could not be uploaded`)
    else setUploadOpen(false)
    if (done) refresh()
  }

  // File contents are fetched only here, on explicit preview/download.
  async function openPreview(doc) {
    if (preview?.id === doc.id) return setPreview(null)
    setBusyId(doc.id)
    try {
      const blob = await api.fetchBlob(`/api/documents/${doc.id}/preview`)
      setPreview(doc.fileType === 'pdf'
        ? { id: doc.id, kind: 'pdf', url: URL.createObjectURL(new Blob([blob], { type: 'application/pdf' })) }
        : { id: doc.id, kind: 'text', text: await blob.text() })
    } catch (error) {
      toast.error(error.message)
    } finally {
      setBusyId(null)
    }
  }

  async function download(doc) {
    setBusyId(doc.id)
    try {
      saveBlob(await api.fetchBlob(`/api/documents/${doc.id}/download`), doc.fileName)
    } catch (error) {
      toast.error(error.message)
    } finally {
      setBusyId(null)
    }
  }

  const action = useMutation({
    mutationFn: ({ kind, doc, orgId }) => (kind === 'delete' ? api.deleteDocument(doc.id) : kind === 'share' ? api.shareDocument(doc.id, orgId) : api.unshareDocument(doc.id, orgId)),
    onSuccess: (_data, { kind }) => { toast.success(kind === 'delete' ? 'Document deleted' : kind === 'share' ? 'Document shared' : 'Sharing removed'); refresh() },
    onError: (error) => toast.error(error.message),
  })

  return (
    <section className="space-y-2">
      {internal && (
      <Dialog.Root open={uploadOpen} onOpenChange={(open) => { if (!uploading) setUploadOpen(open) }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[94vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-surface text-sm text-ink shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
              <div>
                <Dialog.Title className="text-lg font-bold">Upload documents</Dialog.Title>
                <Dialog.Description className="text-xs text-ink-muted">{displayApiName(item.name)} · details are filled in from each file; everything stays editable and internal until shared.</Dialog.Description>
              </div>
              <Dialog.Close asChild><button type="button" aria-label="Close" disabled={Boolean(uploading)} className="rounded p-1 text-ink-muted hover:text-ink disabled:opacity-50"><X className="h-4 w-4" aria-hidden="true" /></button></Dialog.Close>
            </div>
            <div className="space-y-3 overflow-y-auto px-5 py-4">
        <div
          onDragOver={(event) => { event.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); stage(event.dataTransfer.files) }}
          className={`rounded-lg border border-dashed p-4 text-center ${dragging ? 'border-navy bg-surface-muted' : 'border-line'}`}
        >
          <UploadIcon className="mx-auto h-5 w-5 text-ink-muted" aria-hidden="true" />
          <p className="mt-1 text-ink-muted">Drop files here or <button type="button" onClick={() => inputRef.current?.click()} className="font-semibold text-ink underline">browse</button></p>
          <p className="text-xs text-ink-muted">PDF, DOCX, XLSX, MD, TXT · up to 10 MB each · internal only until shared</p>
          <input ref={inputRef} type="file" multiple accept=".pdf,.docx,.xlsx,.md,.txt" className="hidden" onChange={(event) => { stage(event.target.files); event.target.value = '' }} />
        </div>
      {staged.length > 0 && (
        <div className="space-y-2">
          {staged.length > 1 && (
            <div className="flex flex-wrap items-end gap-2 rounded-md bg-surface-muted p-2 text-xs">
              <span className="font-semibold">Apply to all {staged.length} files</span>
              <select aria-label="Category for all files" value={bulk.category} onChange={(event) => setBulk({ ...bulk, category: event.target.value })} className="h-8 rounded-md border border-line bg-surface px-2">
                <option value="">Category…</option>
                {categories.map((name) => <option key={name}>{name}</option>)}
              </select>
              <input aria-label="Tags for all files" placeholder="Tags, comma separated" value={bulk.tags} onChange={(event) => setBulk({ ...bulk, tags: event.target.value })} className="h-8 w-48 rounded-md border border-line bg-surface px-2" />
              <TemplateChips templates={commentTemplates} selected={bulk.templates} onChange={(templates) => setBulk({ ...bulk, templates })} />
              <input aria-label="Comment for all files" placeholder="Comment (optional)" value={bulk.comment} onChange={(event) => setBulk({ ...bulk, comment: event.target.value })} className="h-8 w-48 rounded-md border border-line bg-surface px-2" />
              <button type="button" onClick={applyToAll} className="h-8 rounded-md border border-line bg-surface px-3 font-semibold">Apply</button>
            </div>
          )}
          {staged.map((entry) => (
            <div key={entry.key} className="rounded-md border border-line p-2">
              <div className="flex flex-wrap items-center gap-2">
                <FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <input aria-label={`Title for ${entry.file.name}`} value={entry.title} onChange={(event) => update(entry.key, { title: event.target.value })} className="h-8 min-w-[12rem] flex-1 rounded-md border border-line bg-surface px-2 text-sm font-semibold" />
                <select aria-label="Category" value={entry.category} onChange={(event) => update(entry.key, { category: event.target.value })} className="h-8 rounded-md border border-line bg-surface px-2 text-xs">
                  {(categories.length ? categories : [entry.category]).map((name) => <option key={name}>{name}</option>)}
                </select>
                <button type="button" onClick={() => setStaged((current) => current.map((c) => (c.key === entry.key ? { ...c, open: !c.open } : c)))} className="rounded-md border border-line px-2 py-1 text-xs font-semibold">{entry.open ? 'Fewer details' : 'More details'}</button>
                <button type="button" aria-label={`Remove ${entry.file.name}`} onClick={() => setStaged((current) => current.filter((c) => c.key !== entry.key))} className="rounded p-1 text-ink-muted hover:text-ink"><X className="h-4 w-4" aria-hidden="true" /></button>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-2 pl-6 text-xs text-ink-muted">
                <span className="break-anywhere">{entry.file.name} · {entry.ext?.toUpperCase()} · {formatBytes(entry.file.size)}</span>
                {entry.analyzing && <span>Reading file…</span>}
                {!entry.analyzing && !entry.error && entry.titleSource && <span>Title from {entry.titleSource}</span>}
                {entry.version && <StatusBadge tone="neutral">v{entry.version}</StatusBadge>}
                {entry.tags.map((tag) => <StatusBadge key={tag} tone="info">{tag}</StatusBadge>)}
                {entry.duplicateOf && <StatusBadge tone="danger">{entry.duplicateOf.staged ? 'Same file as another selected file' : `Identical to "${entry.duplicateOf.title}"`} — won't upload</StatusBadge>}
                {entry.versionOf && (
                  <label className="inline-flex items-center gap-1 font-semibold text-ink">
                    <input type="checkbox" checked={entry.useVersion} onChange={(event) => setStaged((current) => current.map((c) => (c.key === entry.key ? reuseVersion({ ...c, touched: true }, entry.versionOf, event.target.checked) : c)))} />
                    New version of "{entry.versionOf.title}"{entry.versionOf.version ? ` (v${entry.versionOf.version})` : ''} — reuse its details
                  </label>
                )}
                {entry.error && <span className="text-red-700">{entry.error}</span>}
                {entry.uploadError && <span className="text-red-700">Upload failed: {entry.uploadError} Select Upload to try again.</span>}
              </div>
              {!entry.error && (
                <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-xs">
                  <span className="font-semibold">Comment</span>
                  <TemplateChips templates={commentTemplates} selected={entry.templates} onChange={(templates) => update(entry.key, { templates })} />
                  <input aria-label={`Comment for ${entry.file.name}`} value={entry.comment} onChange={(event) => update(entry.key, { comment: event.target.value })} maxLength={1000} placeholder="Add a note (optional)" className="h-8 min-w-[12rem] flex-1 rounded-md border border-line bg-surface px-2" />
                </div>
              )}
              {entry.open && (
                <div className="mt-2 grid gap-2 pl-6 text-xs sm:grid-cols-2">
                  <label className="font-semibold">Tags
                    <input value={entry.tags.join(', ')} onChange={(event) => update(entry.key, { tags: splitTags(event.target.value) })} placeholder="Comma separated" className="mt-1 h-8 w-full rounded-md border border-line bg-surface px-2 font-normal" />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="font-semibold">Version
                      <input value={entry.version} onChange={(event) => update(entry.key, { version: event.target.value })} placeholder="Only if stated" className="mt-1 h-8 w-full rounded-md border border-line bg-surface px-2 font-normal" />
                    </label>
                    <label className="font-semibold">Review date
                      <input type="date" value={entry.reviewDate} onChange={(event) => update(entry.key, { reviewDate: event.target.value })} className="mt-1 h-8 w-full rounded-md border border-line bg-surface px-2 font-normal" />
                    </label>
                  </div>
                  <label className="font-semibold sm:col-span-2">Description
                    <textarea value={entry.description} onChange={(event) => update(entry.key, { description: event.target.value })} maxLength={500} rows={2} placeholder={entry.description ? '' : 'Optional — nothing suggested from this file'} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1 font-normal" />
                  </label>
                </div>
              )}
            </div>
          ))}
          <button type="button" disabled={Boolean(uploading) || !uploadable.length || staged.some((s) => s.analyzing)} onClick={uploadAll} className="rounded-md bg-navy px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60">
            {uploading || (staged.some((s) => s.analyzing) ? 'Reading files…' : `Upload ${uploadable.length} ${uploadable.length === 1 ? 'file' : 'files'}`)}
          </button>
        </div>
      )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      )}
      {showList && docs.isLoading && <p className="text-ink-muted">Loading documents…</p>}
      {showList && docs.isError && <p className="text-ink-muted">{docs.error?.message}</p>}
      {showList && latestDocs.length > 0 && (
      <ul className="space-y-2">
        {latestDocs.map((doc) => {
          const shareable = shareTargets.filter((org) => !doc.sharedWith?.includes(org.id))
          return (
          <li key={doc.id} className="rounded-md border border-line p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 break-anywhere font-semibold">
                  <FileText className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                  {doc.title || doc.fileName}
                  {doc.version && <StatusBadge tone="neutral">v{doc.version}</StatusBadge>}
                  <StatusBadge tone="info">Uploaded</StatusBadge>
                </p>
                <p className="text-xs text-ink-muted">
                  {doc.title && doc.title !== doc.fileName ? `${doc.fileName} · ` : ''}{doc.category} · {doc.fileType.toUpperCase()} · {formatBytes(doc.sizeBytes)} · {doc.uploadedBy ? `${doc.uploadedBy} · ` : ''}{new Date(doc.uploadedAt).toLocaleDateString()}{doc.reviewDate ? ` · Review by ${new Date(doc.reviewDate).toLocaleDateString()}` : ''}
                </p>
                {doc.description && <p className="mt-1 text-xs">{doc.description}</p>}
                {doc.tags?.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{doc.tags.map((tag) => <StatusBadge key={tag} tone="info">{tag}</StatusBadge>)}</div>}
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  {doc.scanStatus !== 'CLEAN' && <StatusBadge tone="warning">Not scanned</StatusBadge>}
                  {internal && (doc.sharedWith?.length ? doc.sharedWith : ['Internal only']).map((org) => (
                    <span key={org} className="inline-flex items-center gap-1 rounded-md bg-surface-muted px-2 py-0.5 text-[11px] font-semibold ring-1 ring-line">
                      {org}
                      {admin && org !== 'Internal only' && <button type="button" aria-label={`Stop sharing with ${org}`} onClick={() => action.mutate({ kind: 'unshare', doc, orgId: org })}><X className="h-3 w-3" aria-hidden="true" /></button>}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {doc.previewable && <button type="button" disabled={busyId === doc.id} onClick={() => openPreview(doc)} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs font-semibold disabled:opacity-60"><Eye className="h-3.5 w-3.5" aria-hidden="true" />{preview?.id === doc.id ? 'Close' : 'Preview'}</button>}
                <button type="button" disabled={busyId === doc.id} onClick={() => download(doc)} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs font-semibold disabled:opacity-60"><Download className="h-3.5 w-3.5" aria-hidden="true" />{busyId === doc.id ? 'Loading…' : 'Download'}</button>
                {admin && (
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button type="button" aria-label={`More actions for ${doc.title || doc.fileName}`} className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-line bg-surface text-ink hover:bg-surface-muted">
                        <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content align="end" sideOffset={6} className="z-50 w-56 rounded-lg border border-line bg-surface p-1 text-ink shadow-xl">
                        {shareable.length > 0 && <DropdownMenu.Label className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Share with</DropdownMenu.Label>}
                        {shareable.map((org) => (
                          <DropdownMenu.Item key={org.id} onSelect={() => action.mutate({ kind: 'share', doc, orgId: org.id })} className={menuItemClass}>
                            <Share2 className="h-4 w-4" aria-hidden="true" />
                            {org.name}
                          </DropdownMenu.Item>
                        ))}
                        {shareable.length > 0 && <DropdownMenu.Separator className="my-1 h-px bg-line" />}
                        <DropdownMenu.Item onSelect={() => window.confirm(`Delete ${doc.fileName}?`) && action.mutate({ kind: 'delete', doc })} className={`${menuItemClass} text-red-700 dark:text-red-300`}>
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          Delete
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                )}
              </div>
            </div>
            {preview?.id === doc.id && (preview.kind === 'pdf'
              ? <iframe title={`Preview of ${doc.fileName}`} src={preview.url} className="mt-3 h-96 w-full rounded-md border border-line" />
              : <pre className="mt-3 max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-surface-muted p-3 text-xs">{preview.text}</pre>)}
            {internal && (doc.comments?.length > 0 || historyOf(doc).length > 0) && (
              <div className="mt-2 flex flex-wrap gap-3 text-xs">
                {doc.comments?.length > 0 && <button type="button" onClick={() => setExpanded((e) => ({ ...e, [`c${doc.id}`]: !e[`c${doc.id}`] }))} className="font-semibold underline">{doc.comments.length + historyOf(doc).reduce((n, d) => n + (d.comments?.length || 0), 0)} {doc.comments.length === 1 ? 'comment' : 'comments'}</button>}
                {historyOf(doc).length > 0 && <button type="button" onClick={() => setExpanded((e) => ({ ...e, [`h${doc.id}`]: !e[`h${doc.id}`] }))} className="font-semibold underline">History ({historyOf(doc).length} earlier {historyOf(doc).length === 1 ? 'version' : 'versions'})</button>}
              </div>
            )}
            {expanded[`c${doc.id}`] && (
              <ul className="mt-2 space-y-1 text-xs">
                {[doc, ...historyOf(doc)].flatMap((version) => (version.comments || []).map((comment, index) => (
                  <li key={`${version.id}-${index}`} className="rounded-md bg-surface-muted px-2 py-1">
                    <span className="font-semibold">{comment.by}</span> <span className="text-ink-muted">· {new Date(comment.at).toLocaleString()}{version.id !== doc.id ? ` · on ${version.version ? `v${version.version}` : 'an earlier version'}` : ''}</span>
                    <div>{[...(comment.templates || []), comment.text].filter(Boolean).join(' — ')}</div>
                  </li>
                )))}
              </ul>
            )}
            {expanded[`h${doc.id}`] && (
              <ul className="mt-2 space-y-1 text-xs">
                {historyOf(doc).map((old) => (
                  <li key={old.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface-muted px-2 py-1">
                    <span>{old.title || old.fileName}{old.version ? ` · v${old.version}` : ''} · {old.uploadedBy} · {new Date(old.uploadedAt).toLocaleDateString()}</span>
                    <button type="button" disabled={busyId === old.id} onClick={() => download(old)} className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-semibold disabled:opacity-60"><Download className="h-3 w-3" aria-hidden="true" />Download</button>
                  </li>
                ))}
              </ul>
            )}
          </li>
          )
        })}
      </ul>
      )}
      {showList && admin && shareTargets.length === 0 && docs.data?.documents.length > 0 && (
        <p className="flex items-center gap-1 text-xs text-ink-muted"><Share2 className="h-3.5 w-3.5" aria-hidden="true" />Sharing becomes available once an external organization has access to this API.</p>
      )}
    </section>
  )
}

function tryMessage(item, user) {
  if (item.tryEnvironments?.length) return 'Choose an environment in the Servers list, then use Try it out. Calls go through the Workbench and are counted in usage; add the API\'s own token with Authorize (it is never stored).'
  if (item.discovery?.kind === 'draft' && !item.discovery.generated?.valid) return 'Try it out is off: no valid OpenAPI could be generated from this API\'s source code.'
  return `Try it out is off: no approved, reachable environment yet.${user?.canConfigure ? ' Configure one in Configuration → API environments.' : ''}`
}

const splitTags = (value) => [...new Set(String(value).split(',').map((tag) => tag.trim()).filter(Boolean))].slice(0, 12)

function TemplateChips({ templates, selected, onChange }) {
  return (
    <span className="flex flex-wrap gap-1" role="group" aria-label="Comment templates">
      {templates.map((template) => {
        const on = selected.includes(template)
        return (
          <button key={template} type="button" aria-pressed={on} onClick={() => onChange(on ? selected.filter((t) => t !== template) : [...selected, template])} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ${on ? 'bg-navy text-white ring-navy' : 'bg-surface text-ink ring-line hover:bg-surface-muted'}`}>
            {template}
          </button>
        )
      })}
    </span>
  )
}
function ChangeLog({ item, user }) {
  const level = user?.level
  const internal = level === 'admin' || level === 'internal'
  const discovered = item.discovery
  const queryClient = useQueryClient()
  const approve = useMutation({
    mutationFn: () => api.approveReview(item.id),
    onSuccess: () => {
      toast.success('Change approved; external clients now receive the current contract')
      for (const key of ['apis', 'auditLog', 'spec']) queryClient.invalidateQueries({ queryKey: [key] })
    },
    onError: (error) => toast.error(error.message),
  })
  const review = discovered?.review
  const source = useQuery({ queryKey: ['catalog-source'], queryFn: api.catalogSource, enabled: internal && !discovered, staleTime: CACHE_MS })
  const audit = useQuery({ queryKey: ['auditLog'], queryFn: () => api.auditLog(), enabled: level === 'admin', staleTime: CACHE_MS })
  const changelog = item.changelog || []
  const latest = changelog[0]
  const events = (audit.data || []).filter((event) => event.target_id === item.id || event.details?.specId === item.id).slice(0, 10)
  const catalogSource = discovered
    ? `${discovered.repository} / ${discovered.branch} @ ${String(discovered.commit || '').slice(0, 7)} · ${discovered.specPath || discovered.projectPath}`
    : source.data ? `${source.data.branch} @ ${source.data.commit}${source.data.remote ? '' : ' (local, no remote)'}` : source.isLoading ? 'Loading…' : 'Not recorded'
  const summary = [
    ['Current version', item.version || 'Not recorded'],
    ['Last spec change', latest?.date || 'Not recorded'],
    ['Source revision', latest?.version || 'Not recorded'],
    ...(internal ? [['Catalog source', catalogSource]] : []),
  ]
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid gap-3 sm:grid-cols-2">
        {summary.map(([label, value]) => (
          <div key={label}><dt className="text-xs font-bold uppercase text-ink">{label}</dt><dd className="mt-1 break-anywhere font-mono text-xs">{value}</dd></div>
        ))}
      </dl>
      {review?.status === 'pending' && (
        <section className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold">Breaking change detected at {String(review.commit || '').slice(0, 7)} — review required before external clients see it.</span>
            {level === 'admin' && <button type="button" disabled={approve.isPending} onClick={() => window.confirm(`Approve the contract change for ${displayApiName(item.name)}? External clients with access will receive it.`) && approve.mutate()} className="rounded-md border border-amber-300 bg-surface px-2 py-1 font-semibold text-ink disabled:opacity-60">Approve change</button>}
          </div>
          <ul className="mt-1 list-disc pl-5">{review.changes.slice(0, 8).map((line) => <li key={line}>{line.replace(/^Breaking: /, '')}</li>)}</ul>
        </section>
      )}
      {changelog.length === 0 ? <EmptyState title="No change history" description="No historical versions are recorded for this spec." /> : (
        <ol className="relative space-y-4 border-l border-line pl-4">
          {changelog.map((change, index) => (
            <li key={`${change.date}-${change.version}-${index}`}>
              <span className={`absolute -left-1.5 mt-1.5 h-3 w-3 rounded-full ${change.changeType === 'breaking' ? 'bg-amber-500' : 'bg-navy'}`} aria-hidden="true" />
              <div className="flex flex-wrap items-center gap-2 font-semibold">
                <span>{change.date} · {change.version} · {change.type}</span>
                {change.changeType && <StatusBadge tone={change.changeType === 'breaking' ? 'warning' : 'neutral'}>{CHANGE_TYPES[change.changeType] || change.changeType}</StatusBadge>}
              </div>
              <div className="mt-1">{change.title}</div>
              <p className="mt-1 text-ink-muted">{change.description}</p>
              {change.details?.length > 0 && (
                <details className="mt-1 text-xs">
                  <summary className="cursor-pointer text-ink-muted">{change.details.length} contract {change.details.length === 1 ? 'change' : 'changes'}</summary>
                  <ul className="mt-1 list-disc pl-5">{change.details.map((line) => <li key={line} className={line.startsWith('Breaking') ? 'text-amber-800 dark:text-amber-200' : ''}>{line}</li>)}</ul>
                </details>
              )}
            </li>
          ))}
        </ol>
      )}
      {level === 'admin' && events.length > 0 && (
        <section>
          <h3 className="font-semibold">Access and document activity</h3>
          <ul className="mt-1 space-y-1 text-xs text-ink-muted">
            {events.map((event) => <li key={event.id}>{new Date(event.occurred_at).toLocaleString()} · {event.action.replace(/_/g, ' ').toLowerCase()} · {event.actor_email}{event.organization_id ? ` · ${event.organization_id}` : ''}</li>)}
          </ul>
        </section>
      )}
    </div>
  )
}

function Schema({ schema, draft }) {
  const sections = [
    ['Path parameters', schema?.pathParameters || []],
    ['Request', schema?.request || []],
    ['Response', schema?.response || []],
  ]
  return (
    <div className="space-y-5">
      {draft && <p className="rounded-md bg-surface-muted px-3 py-2 text-sm text-ink-muted">{schema?.request?.length || schema?.response?.length ? 'Source-derived from C# models. Only declared properties and validation attributes are shown.' : 'No official specification is available, and no models could be resolved from source.'}</p>}
      {sections.map(([title, fields]) => (
        <section key={title}>
          <h3 className="mb-2 font-semibold">{title}</h3>
          {fields.length === 0 ? <p className="text-sm text-ink-muted">No fields stored.</p> : (
            <>
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full min-w-[640px] text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs uppercase text-ink-muted">
                      <th className="sticky left-0 bg-surface py-2">Field</th>
                      <th>Type</th>
                      <th>Requirement</th>
                      <th>Description</th>
                      <th>Example</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fields.map((field) => (
                      <tr key={field.name} className="border-b border-line">
                        <td className="sticky left-0 bg-surface py-2 font-mono text-xs">{field.name}</td>
                        <td>{field.type}</td>
                        <td><StatusBadge tone={field.required ? 'warning' : 'neutral'}>{field.required ? 'Required' : 'Optional'}</StatusBadge></td>
                        <td>{field.description}</td>
                        <td className="break-anywhere font-mono text-xs">{field.example}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid gap-2 md:hidden">
                {fields.map((field) => (
                  <article key={field.name} className="rounded-md border border-line p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-bold">{field.name}</span>
                      <StatusBadge tone={field.required ? 'warning' : 'neutral'}>{field.required ? 'Required' : 'Optional'}</StatusBadge>
                    </div>
                    <p className="mt-1 text-xs text-ink-muted">{field.type}</p>
                    <p className="mt-1">{field.description}</p>
                    <p className="mt-1 break-anywhere font-mono text-xs">{field.example}</p>
                  </article>
                ))}
              </div>
            </>
          )}
        </section>
      ))}
    </div>
  )
}

function Filter({ label, value, onChange, options }) {
  const id = label.toLowerCase().replace(/\s+/g, '-')
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="sr-only">{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)} className={`h-11 w-full min-w-0 rounded-lg border border-line bg-surface-muted px-2.5 text-sm ${value ? 'font-semibold text-ink' : 'text-ink-muted'}`}>
        <option value="">All {label.toLowerCase()}s</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </div>
  )
}

const REQUEST_STATUS = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Denied', CANCELLED: 'Cancelled' }

// A discoverable API: only the approved public name and summary are known here.
function LockedApiCard({ item }) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const submit = useMutation({
    mutationFn: () => api.createAccessRequest({ specId: item.id, justification: note }),
    onSuccess: () => {
      toast.success('Access request submitted')
      setOpen(false)
      setNote('')
      for (const key of ['availableApis', 'accessRequests']) queryClient.invalidateQueries({ queryKey: [key] })
    },
    onError: (error) => toast.error(error.message || 'Unable to submit the request'),
  })
  return (
    <article className="rounded-lg bg-surface-muted p-3 text-sm shadow-[0_1px_2px_rgba(18,32,51,0.04)] ring-1 ring-line/80">
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-bold">{displayApiName(item.name)}</h2>
        <StatusBadge tone="neutral"><Lock className="h-3 w-3" aria-hidden="true" />Locked</StatusBadge>
      </div>
      <p className="mt-1 line-clamp-2 text-xs text-ink-muted">{item.summary || 'No summary provided.'}</p>
      {item.pendingRequestId ? (
        <div className="mt-2"><StatusBadge tone={statusToneFor('Pending')}>Request pending</StatusBadge></div>
      ) : open ? (
        <form className="mt-2 grid gap-2" onSubmit={(event) => { event.preventDefault(); submit.mutate() }}>
          <label className="text-xs font-semibold text-ink">Note for Coaction (optional)
            <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={2000} rows={2} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 font-normal" />
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={submit.isPending} className="rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60">{submit.isPending ? 'Submitting…' : 'Submit request'}</button>
            <button type="button" onClick={() => { setOpen(false); setNote('') }} className="rounded-md border bg-surface px-3 py-1.5 text-xs font-semibold">Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="mt-2 rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white">Request Access</button>
      )}
    </article>
  )
}

function ExternalRequests({ open, onClose }) {
  const queryClient = useQueryClient()
  const requests = useQuery({ queryKey: ['accessRequests'], queryFn: () => api.accessRequests(), retry: false })
  const [integrationName, setIntegrationName] = useState('')
  const [justification, setJustification] = useState('')
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['accessRequests'] })
  const submit = useMutation({
    mutationFn: () => api.createAccessRequest({ integrationName, justification }),
    onSuccess: () => {
      toast.success('Access request submitted')
      setIntegrationName('')
      setJustification('')
      onClose()
      refresh()
    },
    onError: (error) => toast.error(error.message || 'Unable to submit the request'),
  })
  const cancel = useMutation({
    mutationFn: (id) => api.cancelAccessRequest(id),
    onSuccess: () => { toast.success('Request cancelled'); refresh() },
    onError: (error) => toast.error(error.message || 'Unable to cancel the request'),
  })
  const rows = requests.data || []
  if (!open && requests.data && rows.length === 0) return <EmptyState title="No requests yet" description="Request access from Available APIs, or describe an integration that isn't listed." />

  return (
    <Panel title="My organization's requests" description="Coaction reviews each request before an API is shared.">
      {open && (
        <form className="mb-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); submit.mutate() }}>
          <label className="block text-sm font-semibold text-ink">Integration needed
            <input value={integrationName} onChange={(event) => setIntegrationName(event.target.value)} maxLength={200} required placeholder="e.g. Workers' comp booking" className="mt-1 h-10 w-full rounded-md border border-line bg-surface px-3 font-normal" />
          </label>
          <label className="block text-sm font-semibold text-ink">Business justification
            <textarea value={justification} onChange={(event) => setJustification(event.target.value)} maxLength={2000} required rows={3} className="mt-1 w-full rounded-md border border-line bg-surface px-3 py-2 font-normal" />
          </label>
          <div className="flex gap-2">
            <button type="submit" disabled={submit.isPending} className="rounded-md bg-navy px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-60">{submit.isPending ? 'Submitting…' : 'Submit request'}</button>
            <button type="button" onClick={onClose} className="rounded-md border px-3 py-1.5 text-sm font-semibold">Cancel</button>
          </div>
        </form>
      )}
      {requests.isError && <p className="text-sm text-red-700">{requests.error?.message}</p>}
      <div className="grid gap-2">
        {rows.map((request) => (
          <article key={request.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold">{request.integrationName}</div>
                <div className="text-xs text-ink-muted">{request.requestedBy} · {new Date(request.requestedAt).toLocaleDateString()}</div>
                {request.decisionComment && <div className="mt-1 text-xs text-ink-muted">“{request.decisionComment}”</div>}
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone={statusToneFor(REQUEST_STATUS[request.status])}>{REQUEST_STATUS[request.status] || request.status}</StatusBadge>
                {request.status === 'PENDING' && (
                  <button type="button" disabled={cancel.isPending} onClick={() => cancel.mutate(request.id)} className="rounded-md border px-2 py-1 text-xs font-semibold disabled:opacity-60">Cancel</button>
                )}
              </div>
            </div>
          </article>
        ))}
      </div>
    </Panel>
  )
}

function unique(values) {
  return [...new Set(values.filter(Boolean))].sort()
}

// Some APIs list several owners in one field ("Raja Sethuraman, Charlene Fletcher").
function ownersOf(item) {
  return String(item.owner || '').split(/[,;]/).map((name) => name.trim()).filter((name) => name && name !== 'Unassigned')
}
