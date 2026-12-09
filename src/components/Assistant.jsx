import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, BookOpen, BotMessageSquare, ChevronRight, CircleAlert, ListChecks, Loader2, RotateCw, Search, SendHorizontal, Server, X } from 'lucide-react'
import { api } from '../api/client.js'
import { getApiView } from '../lib/apiView.js'
import { copyText } from './ui.jsx'

const GREETING = { role: 'welcome' }
const EMPTY_STARTERS = { key: null, status: 'idle', list: [], context: null, total: null }

const PROVENANCE_TONES = {
  success: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-200 dark:ring-emerald-500/30',
  warning: 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/30',
  neutral: 'bg-surface-muted text-ink-muted ring-line',
}

// With an API open each action asks about it; otherwise it starts the question so the user only adds the API name.
const QUICK_ACTIONS = [
  { key: 'find', label: 'Find an API', icon: Search, ask: () => 'How many APIs are available?' },
  { key: 'understand', label: 'Understand an API', icon: BookOpen, ask: (name) => (name ? `What does ${name} do?` : null), prefill: 'What does ' },
  { key: 'fields', label: 'Required fields', icon: ListChecks, ask: (name) => (name ? 'What are the required request fields?' : null), prefill: 'Required fields for ' },
  { key: 'environments', label: 'Environments', icon: Server, ask: (name) => (name ? 'Is it available in a configured environment?' : null), prefill: 'Environments for ' },
]

export default function Assistant() {
  const [open, setOpen] = useState(false)
  const [question, setQuestion] = useState('')
  const [hint, setHint] = useState('')
  const [messages, setMessages] = useState([GREETING])
  const [pending, setPending] = useState(false)
  const [starters, setStarters] = useState(EMPTY_STARTERS)
  const [pendingAsk, setPendingAsk] = useState(null)
  const [ignoreContext, setIgnoreContext] = useState(false)
  const [apiView, setApiViewState] = useState(getApiView)
  const location = useLocation()
  const [params] = useSearchParams()
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const panelRef = useRef(null)
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false })
  const identity = me.data?.user ? `${me.data.user.email}|${me.data.user.organizationId || ''}|${me.data.user.level || ''}` : null
  const identityRef = useRef(identity)
  // undefined until the first context loads, so only a real change of API adds a divider.
  const contextRef = useRef(undefined)

  // The open API (and its Library tab) becomes context, so "what does it need?" resolves without naming it.
  const selectedSpecId = location.pathname === '/api-library' ? params.get('api') || null : null
  const specId = ignoreContext ? null : selectedSpecId
  const tab = specId && apiView?.specId === specId ? apiView.tab : null
  const context = useMemo(() => ({
    page: location.pathname,
    specId: specId || undefined,
  }), [location.pathname, specId])
  const starterKey = `${identity || ''}:${specId || ''}:${tab || ''}`
  const apiName = starters.context?.name || null
  const noApis = starters.total === 0

  useEffect(() => setIgnoreContext(false), [selectedSpecId])

  useEffect(() => {
    const onView = (event) => setApiViewState(event.detail)
    window.addEventListener('workbench:api-view', onView)
    // The Library may have reported its view before this listener existed.
    setApiViewState(getApiView())
    return () => window.removeEventListener('workbench:api-view', onView)
  }, [])

  // A different user or persona must never see the previous one's conversation.
  useEffect(() => {
    if (identityRef.current && identity && identityRef.current !== identity) {
      setMessages([GREETING])
      setStarters(EMPTY_STARTERS)
      contextRef.current = undefined
    }
    identityRef.current = identity
  }, [identity])

  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
  }, [open])

  // Suggestions and the context chip come from the server, so an API the caller can't see never appears.
  const [reloadStarters, setReloadStarters] = useState(0)
  const requestedKey = useRef(null)
  useEffect(() => {
    const key = `${starterKey}#${reloadStarters}`
    if (!open || requestedKey.current === key) return
    requestedKey.current = key
    let cancelled = false
    setStarters((prev) => ({ ...prev, key: starterKey, status: 'loading' }))
    api.assistantStarters(specId, tab).then((data) => {
      if (cancelled) return
      setStarters({ key: starterKey, status: 'ready', list: data.starters || [], context: data.context || null, total: data.total ?? null })
      const nextContext = data.context?.specId || null
      if (contextRef.current !== undefined && contextRef.current !== nextContext) {
        setMessages((prev) => (prev.some((message) => message.role === 'user')
          ? [...prev, { role: 'context', answer: data.context ? `Switched to ${data.context.name}` : 'Switched to the whole catalog' }]
          : prev))
      }
      contextRef.current = nextContext
    }).catch(() => {
      if (!cancelled) setStarters({ ...EMPTY_STARTERS, key: starterKey, status: 'error' })
    })
    return () => {
      cancelled = true
      // Lets the same request run again if this one was abandoned (e.g. the panel closed mid-flight).
      if (requestedKey.current === key) requestedKey.current = null
    }
  }, [open, starterKey, specId, tab, reloadStarters])

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages, pending])

  useEffect(() => {
    function onKey(event) {
      // Only when focus is in the panel, so Esc in a dialog opened from an answer (e.g. Swagger) doesn't close the assistant too.
      if (event.key === 'Escape' && open && panelRef.current?.contains(document.activeElement)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Any surface can open the assistant, optionally with a question to auto-send.
  useEffect(() => {
    function openIt(event) {
      setOpen(true)
      if (event.detail?.question) setPendingAsk(event.detail.question)
    }
    window.addEventListener('open-assistant', openIt)
    return () => window.removeEventListener('open-assistant', openIt)
  }, [])

  useEffect(() => {
    if (open && pendingAsk) {
      send(pendingAsk)
      setPendingAsk(null)
    }
  }, [open, pendingAsk])

  async function send(text, { echo = true } = {}) {
    const asked = (text ?? question).trim()
    if (!asked || pending) return
    if (echo) setMessages((prev) => [...prev, { role: 'user', answer: asked }])
    setQuestion('')
    setHint('')
    setPending(true)
    try {
      const reply = await api.ask(asked, context)
      setMessages((prev) => [...prev, { role: 'assistant', ...reply }])
    } catch {
      setMessages((prev) => [...prev, { role: 'error', answer: 'Couldn\'t reach the catalog. Check your connection and try again.', retry: asked }])
    } finally {
      setPending(false)
    }
  }

  function retry(index, text) {
    setMessages((prev) => prev.filter((_message, position) => position !== index))
    send(text, { echo: false })
  }

  function quickAction(action) {
    const asked = action.ask(apiName)
    if (asked) return send(asked)
    setQuestion(action.prefill)
    setHint('Add the API name, then press Enter.')
    requestAnimationFrame(() => {
      const input = inputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(action.prefill.length, action.prefill.length)
    })
  }

  // Opened from the global search (or its mobile button); there is no separate floating launcher.
  if (!open) return null

  const lastRole = messages[messages.length - 1]?.role
  const showChips = !pending && ['assistant', 'context'].includes(lastRole) && !messages[messages.length - 1]?.followUps?.length && starters.status === 'ready' && starters.list.length > 0

  return (
    <aside
      ref={panelRef}
      role="dialog"
      aria-label="API Assistant"
      className="fixed bottom-4 right-4 top-[5.5rem] z-40 flex w-[min(26rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
    >
      <header className="flex items-center justify-between gap-2 bg-navy px-4 py-3 text-white">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15">
            <BotMessageSquare className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 className="text-sm font-bold">API Assistant</h2>
            <p className="text-[11px] text-white/75">Answers from the Coaction API catalog</p>
          </div>
        </div>
        <button type="button" onClick={() => setOpen(false)} aria-label="Close the API Assistant" className="rounded-md p-1.5 text-white/80 transition hover:bg-white/10 hover:text-white">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </header>

      {(apiName || (ignoreContext && selectedSpecId)) && (
        <div className="flex items-center gap-2 border-b border-line bg-surface-muted px-4 py-1.5 text-[11px]">
          {apiName ? (
            <>
              <span className="font-semibold uppercase tracking-wide text-ink-muted">Viewing</span>
              <span className="min-w-0 flex-1 truncate text-ink" title={tab ? `${apiName} · ${tab} tab` : apiName}>
                <span className="font-semibold">{apiName}</span>
                {tab && <span className="text-ink-muted"> · {tab} tab</span>}
              </span>
              <button type="button" onClick={() => setIgnoreContext(true)} aria-label={`Stop using ${apiName} as context`} className="rounded p-0.5 text-ink-muted transition hover:bg-surface hover:text-ink">
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setIgnoreContext(false)} className="font-semibold text-ink-muted underline transition hover:text-ink">Answer about the open API</button>
          )}
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3" aria-live="polite">
        {messages.map((message, index) => (message.role === 'welcome'
          ? (
            <Welcome
              key={index}
              apiName={apiName}
              tab={tab}
              starters={starters}
              external={me.data?.user?.level === 'external'}
              showQuestions={messages.length === 1}
              onAsk={send}
              onRetry={() => setReloadStarters((count) => count + 1)}
            />
          )
          : <Message key={index} message={message} onAsk={send} onRetry={() => retry(index, message.retry)} />
        ))}
        {pending && (
          <p className="flex items-center gap-2 text-xs text-ink-muted" role="status">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Searching the catalog…
          </p>
        )}
        {showChips && (
          <div className="flex flex-wrap gap-1.5 pt-1">
            {starters.list.map((item) => (
              <button key={item} type="button" onClick={() => send(item)} className="rounded-full border border-line bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-ink transition hover:bg-surface">
                {item}
              </button>
            ))}
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="border-t border-line bg-surface-muted px-3 pb-2.5 pt-2">
        <div role="group" aria-label="Quick actions" className="mb-2 grid grid-cols-2 gap-1.5">
          {QUICK_ACTIONS.map((action) => {
            const Icon = action.icon
            const asks = action.ask(apiName)
            return (
              <button
                key={action.key}
                type="button"
                disabled={pending || noApis}
                onClick={() => quickAction(action)}
                title={asks || `Starts “${action.prefill.trim()} …” for you to finish`}
                className="inline-flex min-w-0 items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-semibold text-ink transition hover:bg-surface-muted disabled:opacity-50"
              >
                <Icon className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                {action.label}
              </button>
            )
          })}
        </div>
        <form onSubmit={(event) => { event.preventDefault(); send() }} className="flex items-center gap-2">
          <label htmlFor="assistant-input" className="sr-only">Ask about an API</label>
          <input
            id="assistant-input"
            ref={inputRef}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            aria-describedby={hint ? 'assistant-hint' : undefined}
            placeholder={apiName ? `Ask about ${apiName}…` : 'Ask about an API…'}
            className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm text-ink placeholder:text-ink-muted outline-none transition focus:border-navy/60 focus:ring-2 focus:ring-navy/10 dark:focus:border-white/50 dark:focus:ring-white/10"
          />
          <button
            type="submit"
            disabled={pending || !question.trim()}
            aria-label="Send question"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-navy text-white transition hover:opacity-90 disabled:opacity-40"
          >
            <SendHorizontal className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
        {hint && <p id="assistant-hint" className="mt-1 text-[11px] text-ink-muted">{hint}</p>}
      </div>
    </aside>
  )
}

function Welcome({ apiName, tab, starters, external, showQuestions, onAsk, onRetry }) {
  if (starters.status === 'ready' && starters.total === 0) {
    return (
      <div className="rounded-lg border border-dashed border-line px-3 py-4 text-center">
        <p className="text-sm font-semibold text-ink">No APIs available yet</p>
        <p className="mt-1 text-xs text-ink-muted">{external ? 'Your organization doesn\'t have access to any APIs. Request access from the API Library.' : 'The catalog has no APIs yet.'}</p>
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      <div>
        <p className="text-sm font-bold text-ink">{apiName ? `Ask about ${apiName}` : 'Ask about the API catalog'}</p>
        {!apiName && <p className="mt-0.5 text-xs text-ink-muted">Open an API in the Library to ask about it directly.</p>}
      </div>
      {showQuestions && starters.status === 'loading' && (
        <ul className="space-y-1.5" aria-label="Loading suggestions">
          {[0, 1, 2].map((row) => <li key={row} className="h-8 animate-pulse rounded-md bg-surface-muted" />)}
        </ul>
      )}
      {showQuestions && starters.status === 'error' && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-muted px-3 py-2 text-xs text-ink-muted">
          <span className="flex items-center gap-1.5"><CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />Suggestions couldn't be loaded.</span>
          <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 font-semibold text-ink underline"><RotateCw className="h-3 w-3" aria-hidden="true" />Retry</button>
        </div>
      )}
      {showQuestions && starters.status === 'ready' && starters.list.length > 0 && (
        <div>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{tab ? `Suggested for the ${tab} tab` : 'Suggested'}</p>
          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
            {starters.list.map((item) => (
              <li key={item}>
                <button type="button" onClick={() => onAsk(item)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm text-ink transition hover:bg-surface-muted">
                  <span>{item}</span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

function Message({ message, onAsk, onRetry }) {
  if (message.role === 'error') {
    return (
      <div role="alert" className="flex items-start justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200">
        <span className="flex items-start gap-1.5"><CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />{message.answer}</span>
        {message.retry && (
          <button type="button" onClick={onRetry} className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold underline">
            <RotateCw className="h-3 w-3" aria-hidden="true" />Retry
          </button>
        )}
      </div>
    )
  }

  if (message.role === 'context') {
    return (
      <div className="flex items-center gap-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-ink-muted" role="status">
        <span className="h-px flex-1 bg-line" />
        <span className="max-w-[80%] truncate">{message.answer}</span>
        <span className="h-px flex-1 bg-line" />
      </div>
    )
  }

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <p className="max-w-[85%] break-anywhere rounded-lg rounded-br-sm bg-navy px-3 py-2 text-sm text-white">{message.answer}</p>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <p className="whitespace-pre-wrap break-anywhere rounded-lg rounded-bl-sm bg-surface-muted px-3 py-2 text-sm text-ink">{message.answer}</p>

      {message.code && (
        <div className="overflow-hidden rounded-lg border border-line">
          <div className="flex items-center justify-between gap-2 bg-surface-muted px-3 py-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted">{message.code.label}</span>
            <button type="button" onClick={() => copyText(message.code.body, message.code.label)} className="text-[11px] font-semibold text-ink-muted transition hover:text-ink">Copy</button>
          </div>
          <pre className="max-h-44 overflow-auto bg-graphite px-3 py-2 text-[11px] leading-relaxed text-white"><code>{message.code.body}</code></pre>
        </div>
      )}

      {message.provenance && (
        <p className="flex flex-wrap items-center gap-1.5 text-[10px]">
          <span className="font-semibold uppercase tracking-wide text-ink-muted">Source</span>
          <span className={`rounded px-1.5 py-0.5 font-semibold ring-1 ring-inset ${PROVENANCE_TONES[message.provenance.tone] || PROVENANCE_TONES.neutral}`}>{message.provenance.label}</span>
          {message.provenance.detail && <span className="break-anywhere text-ink-muted">{message.provenance.detail}</span>}
        </p>
      )}

      {message.sources?.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">From</span>
          {message.sources.map((source) => (
            <Link key={source.id} to={`/api-library?api=${encodeURIComponent(source.id)}`} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ink transition hover:bg-surface-muted">
              {source.name}
            </Link>
          ))}
        </div>
      )}

      {message.links?.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">Open</span>
          {message.links.map((link) => (
            <Link key={link.to} to={link.to} className="inline-flex items-center gap-0.5 rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ink transition hover:bg-surface-muted">
              {link.label}
              <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          ))}
        </div>
      )}

      {message.followUps?.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {message.followUps.map((item) => (
            <button key={item} type="button" onClick={() => onAsk(item)} className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-ink transition hover:bg-surface-muted">
              {item}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
