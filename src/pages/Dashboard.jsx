import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  ArrowRight,
  Boxes,
  FlaskConical,
  GitBranch,
  Network,
} from 'lucide-react'
import { api, formatNumber } from '../api/client.js'
import { ErrorState, LoadingState, shortDate, useNarrow } from '../components/ui.jsx'

const DOMAIN_COLORS = ['#0f766e', '#2563eb', '#7c3aed', '#f59e0b', '#0891b2', '#db2777', '#4f46e5', '#65a30d', '#94a3b8']

export default function Dashboard() {
  const narrow = useNarrow()
  const dashboard = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard })
  const catalog = useQuery({ queryKey: ['apis'], queryFn: api.apis })
  const sourcesQuery = useQuery({ queryKey: ['catalogSources'], queryFn: api.catalogSources })

  useEffect(() => {
    if (window.location.hash === '#attention') {
      document.getElementById('attention')?.scrollIntoView({ block: 'start' })
    }
  }, [dashboard.data])

  if (dashboard.isError) return <ErrorState title="Unable to load the dashboard" onRetry={() => dashboard.refetch()} />
  if (!dashboard.data) return <LoadingState label="Loading workbench dashboard" />

  const data = dashboard.data
  const apis = catalog.data || []
  const days = data.callsByDay || []
  const peakCalls = [...days].sort((a, b) => b.calls - a.calls)[0]
  const peakErrors = [...days].sort((a, b) => (b.errors || 0) - (a.errors || 0))[0]
  const sources = sourcesQuery.data || []
  const scheduledRepos = sources.filter((source) => source.syncMode !== 'Manual').length
  const tryableCount = apis.filter((item) => item.tryable).length
  const tryablePercent = apis.length ? Math.round((tryableCount / apis.length) * 100) : 0
  const domainCounts = new Map()
  for (const item of apis) domainCounts.set(item.domain || 'Uncategorized', (domainCounts.get(item.domain || 'Uncategorized') || 0) + 1)
  const domains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).map(([name, value], index) => ({ name, value, color: DOMAIN_COLORS[index % DOMAIN_COLORS.length] }))

  const demandChart = (data.topDomains || []).map((entry) => ({
    domain: entry.domain,
    calls: entry.calls,
  }))

  return (
    <div className="control-tower flex flex-col gap-3">
      <section className="rounded-lg border border-line bg-surface px-4 py-3 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-md bg-graphite px-2.5 py-1 text-xs font-bold uppercase tracking-[0.18em] text-white">Control tower</span>
        </div>
        <h1 className="mt-2 text-2xl font-bold text-ink">API Developer Workbench</h1>
        <p className="mt-1 max-w-2xl text-sm text-ink-muted">
          One place to browse the catalog, review discovered APIs, and trace a policy across the services that touched it.
        </p>
      </section>

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <Kpi icon={Boxes} label="Total APIs" value={formatNumber(data.totalApis)} detail={`${domains.length} domains · ${formatNumber(data.apisCalled || 0)} called`} />
        <Kpi icon={FlaskConical} label="Try it out ready" value={formatNumber(tryableCount)} detail={`${tryablePercent}% of APIs have an approved environment`} tone={tryableCount ? 'cyan' : 'amber'} />
        <Kpi icon={GitBranch} label="Connected repos" value={formatNumber(sources.length)} detail={`Azure DevOps · ${scheduledRepos} auto-sync`} tone="violet" />
        <PeakCallsKpi days={days} peakCalls={peakCalls} />
      </section>

      <section className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(340px,1fr)]">
        <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <div className="mb-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-xl font-black text-ink">Traffic quality</h2>
              <p className="mt-1 text-sm text-ink-muted">Call volume and error pressure across the current 30-day window.</p>
            </div>
            <div className="flex flex-wrap gap-2 text-xs font-bold">
              {peakCalls && <span className="rounded-md bg-cyan-50 px-2.5 py-1.5 text-cyan-950 ring-1 ring-cyan-200 dark:bg-cyan-500/10 dark:text-cyan-200 dark:ring-cyan-500/30">Peak {shortDate(peakCalls.date)} · {formatNumber(peakCalls.calls)}</span>}
              {peakErrors?.errors > 0 && <span className="rounded-md bg-amber-50 px-2.5 py-1.5 text-amber-950 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30">Errors {shortDate(peakErrors.date)} · {formatNumber(peakErrors.errors)}</span>}
            </div>
          </div>
          <div className="h-56 min-w-0">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={days} margin={{ left: 0, right: 8, top: 12 }}>
                <defs>
                  <linearGradient id="callsFill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#2563eb" stopOpacity="0.24" />
                    <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
                  </linearGradient>
                  <linearGradient id="errorsFill" x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#f97316" stopOpacity="0.2" />
                    <stop offset="100%" stopColor="#f97316" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 7" vertical={false} />
                <XAxis dataKey="date" tickFormatter={shortDate} interval={narrow ? 6 : 3} tick={{ fontSize: 12, fill: 'var(--text-muted)' }} tickLine={false} axisLine={false} />
                <YAxis tick={{ fontSize: 12, fill: 'var(--text-muted)' }} width={56} tickFormatter={(value) => formatNumber(value)} tickLine={false} axisLine={false} />
                <Tooltip
                  contentStyle={{ borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', boxShadow: '0 18px 45px rgba(15, 23, 42, 0.12)' }}
                  formatter={(value, name) => [formatNumber(value), name === 'calls' ? 'Calls' : 'Errors']}
                  labelFormatter={(label) => `Date ${label}`}
                />
                <Area type="monotone" dataKey="calls" name="calls" stroke="#2563eb" strokeWidth={2.5} fill="url(#callsFill)" />
                <Area type="monotone" dataKey="errors" name="errors" stroke="#f97316" strokeWidth={2.25} fill="url(#errorsFill)" strokeDasharray="5 4" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-lg border border-line bg-surface p-4 shadow-sm">
          <h2 className="text-xl font-black text-ink">APIs by domain</h2>
          <div className="mt-2 flex items-center gap-4">
            <div className="relative h-36 w-36 shrink-0">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={domains} dataKey="value" innerRadius="72%" outerRadius="100%" startAngle={90} endAngle={-270} stroke="none">
                    {domains.map((entry) => <Cell key={entry.name} fill={entry.color} />)}
                  </Pie>
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-2xl font-black text-ink">{domains.length}</span>
                <span className="text-xs font-medium text-ink-muted">Domains</span>
              </div>
            </div>
            <ul className="min-w-0 flex-1 divide-y divide-line text-sm">
              {domains.map((entry) => (
                <li key={entry.name} className="flex items-center justify-between gap-2 py-1">
                  <span className="flex min-w-0 items-center gap-2 text-ink"><span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: entry.color }} /><span className="truncate">{entry.name}</span></span>
                  <span className="font-bold text-ink">{entry.value}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-line bg-surface p-4 shadow-sm">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-black text-ink">Consumer demand</h2>
            <p className="mt-1 text-sm text-ink-muted">Domains ranked by call volume (last 30 days).</p>
          </div>
          <Link to="/usage" className="inline-flex items-center gap-1 text-sm font-bold text-cyan-700 hover:text-cyan-900">
            Usage <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
        <div className="h-56 min-w-0">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={demandChart} layout="vertical" margin={{ left: 8, right: 8, top: 4, bottom: 4 }}>
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 7" horizontal={false} />
              <XAxis type="number" tickFormatter={(value) => formatNumber(value)} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
              <YAxis type="category" dataKey="domain" width={168} tick={{ fontSize: 11, fill: 'var(--text-muted)' }} axisLine={false} tickLine={false} />
              <Tooltip formatter={(value) => [formatNumber(value), 'Calls']} />
              <Bar dataKey="calls" fill="#2563eb" radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>
    </div>
  )
}

function Kpi({ icon: Icon, label, value, detail, tone = 'cyan' }) {
  return (
    <article className={`kpi-tile kpi-${tone}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.16em] text-ink-muted">{label}</p>
          <p className="mt-2 text-3xl font-black text-ink">{value}</p>
        </div>
        <span className="rounded-lg p-2.5">
          <Icon className="h-5 w-5" aria-hidden="true" />
        </span>
      </div>
      <p className="mt-3 text-sm font-medium text-ink-muted">{detail}</p>
    </article>
  )
}

function PeakCallsKpi({ days, peakCalls }) {
  const [hover, setHover] = useState(null)
  const W = 200
  const H = 36
  const BASE = 26
  const beats = days
  const values = beats.map((day) => Number(day.calls || 0))
  const max = Math.max(1, peakCalls?.calls || 0, ...values)
  const seg = values.length ? W / values.length : W
  const center = (i) => i * seg + seg * 0.5
  const points = [`0,${BASE}`]
  values.forEach((v, i) => {
    // Days with no calls stay flat; spikes scale against the peak day.
    if (v <= 0) return
    const s = i * seg
    const a = v / max
    const r = 3 + a * 21
    points.push(
      `${s + seg * 0.2},${BASE}`,
      `${s + seg * 0.28},${BASE - r * 0.12}`,
      `${s + seg * 0.36},${BASE}`,
      `${s + seg * 0.42},${BASE + r * 0.1}`,
      `${s + seg * 0.5},${BASE - r}`,
      `${s + seg * 0.58},${BASE + Math.min(8, r * 0.3)}`,
      `${s + seg * 0.64},${BASE}`,
      `${s + seg * 0.76},${BASE - r * 0.15}`,
      `${s + seg * 0.88},${BASE}`,
    )
  })
  points.push(`${W},${BASE}`)
  const active = hover == null ? null : beats[hover]
  const shown = active ? active.calls : peakCalls?.calls || 0

  function onMove(event) {
    if (!values.length) return
    const rect = event.currentTarget.getBoundingClientRect()
    const ratio = Math.min(0.9999, Math.max(0, (event.clientX - rect.left) / rect.width))
    setHover(Math.floor(ratio * values.length))
  }

  return (
    <article className="kpi-tile kpi-cyan">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.16em] text-ink-muted">{active ? 'Calls that day' : 'Peak calls'}</p>
          <p className="mt-2 text-3xl font-black text-ink">{formatNumber(shown)}</p>
          <p className={`mt-0.5 text-xs font-medium text-ink-muted ${active ? 'invisible' : ''}`}>
            {peakCalls ? `Peak on ${formatLongDay(peakCalls.date)}` : 'No calls yet'}
          </p>
        </div>
        <span className="rounded-lg p-2.5">
          <Network className="h-5 w-5" aria-hidden="true" />
        </span>
      </div>
      <div className="relative mt-2 h-9 cursor-crosshair" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-hidden="true">
          {active && <rect x={hover * seg} y="0" width={seg} height={H} fill="#2563eb" opacity="0.12" />}
          <polyline points={points.join(' ')} fill="none" stroke="#2563eb" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
        {values.length > 0 && <span className="pulse-end-dot" />}
        {active && (
          <span
            className="pointer-events-none absolute -top-7 -translate-x-1/2 whitespace-nowrap rounded-md bg-graphite px-2 py-1 text-[11px] font-semibold text-white shadow"
            style={{ left: `${Math.min(80, Math.max(20, (center(hover) / W) * 100))}%` }}
          >
            {formatLongDay(active.date)} · {formatNumber(active.calls)} calls
          </span>
        )}
      </div>
    </article>
  )
}

function formatLongDay(value) {
  // Parse YYYY-MM-DD as a local date so it doesn't shift a day in US time zones.
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value))
  const date = match ? new Date(+match[1], +match[2] - 1, +match[3]) : new Date(value)
  if (Number.isNaN(date.getTime())) return shortDate(value)
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}
