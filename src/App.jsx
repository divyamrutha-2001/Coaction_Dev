import { Component, useEffect, useId, useMemo, useRef, useState } from 'react'
import { NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import * as DropdownMenu from '@radix-ui/react-dropdown-menu'
import { Toaster, toast } from 'sonner'
import { useTheme } from 'next-themes'
import {
  BarChart3,
  BotMessageSquare,
  Building2,
  Check,
  ChevronsLeft,
  ChevronsRight,
  CornerDownLeft,
  GitBranch,
  KeyRound,
  LayoutDashboard,
  Layers,
  Library,
  Loader2,
  LogOut,
  Menu,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Tags,
  UserRound,
  X,
} from 'lucide-react'
import { api } from './api/client.js'
import { useApiView } from './lib/apiView.js'
import logo from '../Coaction_Developer_Workbench_Transparent.png'
import Dashboard from './pages/Dashboard.jsx'
import ApiLibrary from './pages/Library.jsx'
import TagsPage from './pages/Tags.jsx'
import Access from './pages/Access.jsx'
import Usage from './pages/Usage.jsx'
import Trace from './pages/Trace.jsx'
import Direction from './pages/Direction.jsx'
import SettingsPage from './pages/Settings.jsx'
import Assistant from './components/Assistant.jsx'
import { resolveIntent } from './lib/search/intent.js'

const links = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true, internal: true },
  { to: '/api-library', label: 'API Library', icon: Library },
  { to: '/tags', label: 'Context Tags', icon: Tags },
  { to: '/usage', label: 'Usage & KPIs', icon: BarChart3, internal: true },
  { to: '/trace', label: 'Policy Trace', icon: GitBranch, internal: true },
  { to: '/settings', label: 'Configuration', icon: Settings, internal: true },
]

const INTERNAL_ROUTES = ['/', '/usage', '/trace', '/settings', '/access', '/direction2']
const ROLE_LABELS = { ADMIN: 'Administrator', CONFIGURATOR: 'API Configurator', VIEWER: 'Employee', EXTERNAL_DEVELOPER: 'External Developer', UNASSIGNED: 'Unassigned' }
const AVATAR_CLASS = 'inline-flex h-11 w-11 items-center justify-center rounded-full bg-navy text-sm font-black text-white shadow-[0_10px_22px_rgba(26,58,82,0.18)]'
const PERSONA_ICONS = { admin: ShieldCheck, employee: UserRound, external: Building2 }

const PAGE_ICONS = {
  '/': LayoutDashboard,
  '/api-library': Library,
  '/tags': Tags,
  '/usage': BarChart3,
  '/trace': GitBranch,
  '/settings': Settings,
  '/access': ShieldCheck,
}

function iconForSuggestion(suggestion) {
  if (suggestion.kind === 'ask') return Sparkles
  if (suggestion.kind === 'assistant') return BotMessageSquare
  if (suggestion.kind === 'trace') return GitBranch
  if (suggestion.kind === 'category') return Layers
  if (suggestion.kind === 'page') return PAGE_ICONS[suggestion.route] || LayoutDashboard
  return Library
}

const RESULT_ORDER = ['library', 'category', 'page', 'trace', 'search']
const RESULT_SECTIONS = { library: 'APIs', category: 'Categories', page: 'Pages', trace: 'Trace', search: 'Search' }
// Assistant replies that mean "no catalog answer" aren't worth showing inline.
const NO_ANSWER = /^(Which API do you mean|Nothing in the catalog|There are no APIs|Ask about an API)/i

function isQuestion(text) {
  if (!text) return false
  if (/\?$/.test(text) || /^(what|how|why|which|who|whose|where|when|does|do|is|are|can|could|should|list|show|explain|tell|describe|give|find)\b/i.test(text)) return true
  return /\b(required|fields?|endpoints?|status codes?|responses?|environments?|available)\b/i.test(text) && text.split(/\s+/).length >= 3
}

class PageBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="rounded-lg bg-surface p-4 text-sm text-red-800 ring-1 ring-red-200">
          <p className="font-semibold">Unable to show this page.</p>
          <button type="button" className="mt-3 rounded-md bg-navy px-3 py-2 text-sm font-semibold text-white" onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      )
    }
    return this.props.children
  }
}

function navClass(isActive, collapsed) {
  return `group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition ${collapsed ? 'lg:gap-0 lg:justify-center lg:px-0' : ''} ${isActive ? 'bg-graphite text-white shadow-[0_12px_26px_rgba(15,23,42,0.18)]' : 'text-ink-muted hover:bg-surface-muted hover:text-ink'}`
}

export default function App() {
  const location = useLocation()
  const navigate = useNavigate()
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('nav-collapsed') === '1' } catch { return false }
  })
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [answer, setAnswer] = useState(null)
  const [answerLoading, setAnswerLoading] = useState(false)
  const searchRef = useRef(null)
  const { resolvedTheme, setTheme } = useTheme()
  const catalog = useQuery({ queryKey: ['apis'], queryFn: api.apis })
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false })
  // Display only; the backend enforces access.
  const external = me.data?.user?.level === 'external'
  // Local dev, or the signed-in non-prod demo (AUTH_MODE=demo); the backend refuses otherwise.
  const authConfig = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, staleTime: Infinity, retry: 1 })
  const personas = useQuery({ queryKey: ['devPersonas'], queryFn: api.devPersonas, enabled: import.meta.env.DEV || authConfig.data?.personas === true, retry: false })

  useEffect(() => {
    if (external && INTERNAL_ROUTES.includes(location.pathname)) navigate('/api-library', { replace: true })
  }, [external, location.pathname, navigate])

  useEffect(() => { setMenuOpen(false); setSearchOpen(false) }, [location.pathname])

  useEffect(() => {
    try { localStorage.setItem('nav-collapsed', collapsed ? '1' : '0') } catch { /* storage unavailable */ }
  }, [collapsed])

  useEffect(() => {
    function onKey(event) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const { suggestions, exact } = useMemo(
    () => resolveIntent(search, { apis: catalog.data || [] }),
    [search, catalog.data],
  )

  // The open API (and its tab) scopes suggested questions and answers.
  const apiView = useApiView()
  const openSpecId = location.pathname === '/api-library' ? new URLSearchParams(location.search).get('api') : null
  const openTab = openSpecId && apiView?.specId === openSpecId ? apiView.tab : null
  const term = search.trim()
  const asking = isQuestion(term)
  const routeAllowed = (route) => !external || !INTERNAL_ROUTES.includes(String(route).split('?')[0])
  const starters = useQuery({
    queryKey: ['assistantStarters', me.data?.user?.email, me.data?.user?.organizationId, openSpecId, openTab],
    queryFn: () => api.assistantStarters(openSpecId, openTab),
    enabled: searchOpen && !term && me.isSuccess,
    staleTime: 60 * 1000,
  })

  const options = useMemo(() => {
    if (!term) {
      const context = starters.data?.context
      return [
        ...(starters.data?.starters || []).slice(0, 4).map((question) => ({ kind: 'ask', question, label: question, section: context ? `Ask about ${context.name}` : 'Suggested questions' })),
        { kind: 'assistant', label: 'Open API Assistant', sublabel: 'Continue a conversation or ask a follow-up', section: 'Assistant' },
      ]
    }
    const results = suggestions
      .filter((entry) => (entry.kind === 'trace' ? !external : entry.kind === 'page' ? routeAllowed(entry.route) : true))
      .map((entry) => ({ ...entry, section: RESULT_SECTIONS[entry.kind] || 'Results' }))
      .sort((a, b) => RESULT_ORDER.indexOf(a.kind) - RESULT_ORDER.indexOf(b.kind))
    const ask = { kind: 'ask', question: term, label: `Ask API Assistant: “${term}”`, section: 'Ask' }
    return asking ? [ask, ...results] : [...results, ask]
  }, [term, asking, suggestions, starters.data, external])

  // Question-like queries get an inline grounded answer from the assistant engine.
  useEffect(() => {
    const hasId = /\b(PK\d{4,}|(?:POL|SUB|QTE|CLM|ACC)-[A-Z0-9-]+)\b/i.test(term)
    if (!searchOpen || !asking || hasId) { setAnswer(null); setAnswerLoading(false); return }
    setAnswerLoading(true)
    const timer = setTimeout(async () => {
      try {
        const res = await api.ask(term, { page: location.pathname, specId: openSpecId || undefined })
        setAnswer({ question: term, ...res })
      } catch {
        setAnswer(null)
      } finally {
        setAnswerLoading(false)
      }
    }, 350)
    return () => clearTimeout(timer)
  }, [term, asking, searchOpen, location.pathname, openSpecId])
  const inlineAnswer = answer && answer.question === term && !answer.unsupported && !NO_ANSWER.test(answer.answer) ? answer : null

  // Exact, unambiguous hits jump on their own; questions and everything else wait for Enter.
  useEffect(() => {
    if (!exact || !searchOpen || asking || !routeAllowed(exact.route)) return
    if (exact.route === `${location.pathname}${location.search}`) return
    const timer = setTimeout(() => {
      setSearch('')
      setSearchOpen(false)
      setActiveIndex(0)
      navigate(exact.route)
    }, 600)
    return () => clearTimeout(timer)
  }, [exact, searchOpen, asking, location.pathname, location.search, navigate])

  function openAssistant(question) {
    window.dispatchEvent(new CustomEvent('open-assistant', { detail: question ? { question } : {} }))
  }

  function pickSuggestion(option) {
    if (!option) return
    setSearch('')
    setSearchOpen(false)
    setActiveIndex(0)
    if (option.kind === 'ask') return openAssistant(option.question)
    if (option.kind === 'assistant') return openAssistant()
    searchRef.current?.blur()
    navigate(option.route)
  }

  function submitSearch(event) {
    event.preventDefault()
    const choice = options[activeIndex] || options[0]
    if (choice) return pickSuggestion(choice)
    setSearchOpen(false)
    navigate(term ? `/api-library?q=${encodeURIComponent(term)}` : '/api-library')
  }

  function onSearchKeyDown(event) {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setSearchOpen(true)
      setActiveIndex((index) => Math.min(index + 1, options.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Escape') {
      event.preventDefault()
      if (searchOpen) setSearchOpen(false)
      else searchRef.current?.blur()
      setActiveIndex(0)
    }
  }

  return (
    <div className="workbench-shell min-h-screen text-ink">
      <Toaster position="top-right" closeButton theme={resolvedTheme === 'dark' ? 'dark' : 'light'} />
      <header className="sticky top-0 z-30 border-b border-line bg-surface/90 backdrop-blur-xl dark:bg-surface-muted/90">
        <div className="flex h-[4.75rem] items-center gap-3 px-4 sm:px-6">
          <button
            type="button"
            className="rounded-lg p-2 text-ink-muted hover:bg-surface-muted lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="app-nav"
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X className="h-4 w-4" aria-hidden="true" /> : <Menu className="h-4 w-4" aria-hidden="true" />}
            <span className="sr-only">{menuOpen ? 'Close navigation' : 'Open navigation'}</span>
          </button>
          <NavLink to="/" className="flex shrink-0 items-center lg:hidden" aria-label="CoAction Developer Workbench home">
            <img src={logo} alt="CoAction Developer Workbench" className="h-14 w-auto contrast-125 saturate-125" />
          </NavLink>
          <NavLink to="/" className="absolute left-0 top-0 hidden h-full w-64 items-center justify-center lg:flex" aria-label="CoAction Developer Workbench home">
            <img src={logo} alt="CoAction Developer Workbench" className="h-16 w-auto contrast-125 saturate-125" />
          </NavLink>
          <div className="hidden w-64 shrink-0 lg:block" aria-hidden="true" />
          <form role="search" onSubmit={submitSearch} className="mx-auto hidden min-w-0 max-w-2xl flex-1 sm:block">
            <label htmlFor="global-search" className="sr-only">Search or ask anything about APIs</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden="true" />
              <input
                id="global-search"
                ref={searchRef}
                value={search}
                onChange={(event) => { setSearch(event.target.value); setSearchOpen(true); setActiveIndex(0) }}
                onFocus={() => { setSearchOpen(true); setActiveIndex(0) }}
                onClick={() => setSearchOpen(true)}
                onBlur={() => window.setTimeout(() => setSearchOpen(false), 120)}
                onKeyDown={onSearchKeyDown}
                placeholder="Search or ask anything about APIs..."
                role="combobox"
                aria-expanded={searchOpen}
                aria-controls="global-search-results"
                aria-activedescendant={searchOpen && options[activeIndex] ? `search-option-${activeIndex}` : undefined}
                aria-autocomplete="list"
                autoComplete="off"
                className="h-11 w-full rounded-lg border border-line bg-surface-muted pl-11 pr-24 text-sm text-ink placeholder:text-ink-muted outline-none transition focus:border-navy/60 focus:bg-surface focus:ring-2 focus:ring-navy/10 dark:focus:border-white/50 dark:focus:ring-white/10"
              />
              <span className="pointer-events-none absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-2" aria-hidden="true">
                <Sparkles className="h-4 w-4 text-cyan-600 dark:text-cyan-300" />
                <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-sans text-[10px] font-semibold text-ink-muted">Ctrl K</kbd>
              </span>
              {searchOpen && (options.length > 0 || answerLoading || inlineAnswer) && (
                <div id="global-search-results" role="listbox" aria-label="Search results" className="absolute left-0 right-0 top-[calc(100%+6px)] z-40 max-h-[min(32rem,calc(100vh-7rem))] overflow-y-auto rounded-lg border border-line bg-surface py-1 shadow-xl">
                  {!term && starters.isLoading && (
                    <p className="flex items-center gap-2 px-3 py-2 text-xs text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Loading suggestions…</p>
                  )}
                  {options.map((option, index) => {
                    const Icon = iconForSuggestion(option)
                    const newSection = index === 0 || options[index - 1].section !== option.section
                    const showAnswer = inlineAnswer && option.kind === 'ask' && option.question === term
                    return (
                      <div key={`${option.kind}:${option.route || option.question || option.label}`}>
                        {newSection && <p role="presentation" className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{option.section}</p>}
                        <button
                          id={`search-option-${index}`}
                          type="button"
                          role="option"
                          aria-selected={index === activeIndex}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseEnter={() => setActiveIndex(index)}
                          onClick={() => pickSuggestion(option)}
                          className={`flex w-full items-center gap-2.5 px-3 py-2 text-left transition ${index === activeIndex ? 'bg-surface-muted' : 'hover:bg-surface-muted'}`}
                        >
                          <Icon className={`h-4 w-4 shrink-0 ${option.kind === 'ask' || option.kind === 'assistant' ? 'text-cyan-600 dark:text-cyan-300' : 'text-ink-muted'}`} aria-hidden="true" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-semibold text-ink">{option.label}</span>
                            {option.sublabel && <span className={`block truncate text-[11px] text-ink-muted ${option.kind === 'library' ? 'font-mono' : ''}`}>{option.sublabel}</span>}
                          </span>
                          {option.badge && <span className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-ink-muted">{option.badge}</span>}
                          {index === activeIndex && <CornerDownLeft className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />}
                        </button>
                        {option.kind === 'ask' && option.question === term && answerLoading && (
                          <p className="flex items-center gap-2 px-3 pb-2 pl-9 text-xs text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Searching the catalog…</p>
                        )}
                        {showAnswer && !answerLoading && (
                          <div className="mx-3 mb-2 ml-9 rounded-md border border-line bg-surface-muted/60 px-3 py-2">
                            <p className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">From the API catalog{inlineAnswer.provenance?.label ? ` · ${inlineAnswer.provenance.label}` : ''}</p>
                            <p className="mt-1 line-clamp-4 whitespace-pre-line text-sm leading-6 text-ink">{inlineAnswer.answer}</p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              {(inlineAnswer.sources || []).slice(0, 3).map((source) => (
                                <button key={source.id} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => pickSuggestion({ kind: 'library', route: `/api-library?api=${encodeURIComponent(source.id)}` })} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-ink-muted transition hover:text-ink">{source.name}</button>
                              ))}
                              <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => pickSuggestion(option)} className="ml-auto inline-flex items-center gap-1 text-[11px] font-bold text-cyan-700 transition hover:text-cyan-900 dark:text-cyan-300">
                                <BotMessageSquare className="h-3 w-3" aria-hidden="true" /> Open in API Assistant
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                  <p className="border-t border-line px-3 py-1.5 text-[10px] text-ink-muted">↑↓ to move · Enter to open · Esc to close</p>
                </div>
              )}
            </div>
          </form>
          <button
            type="button"
            onClick={() => openAssistant()}
            aria-label="Open the API Assistant"
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line bg-surface text-ink transition hover:bg-surface-muted sm:hidden"
          >
            <BotMessageSquare className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            title={resolvedTheme === 'dark' ? 'Light mode' : 'Dark mode'}
            className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-lg border border-line bg-surface text-ink transition hover:bg-surface-muted"
          >
            {resolvedTheme === 'dark' ? <Sun className="h-4 w-4" aria-hidden="true" /> : <Moon className="h-4 w-4" aria-hidden="true" />}
          </button>
          {authConfig.data?.mode === 'demo' && (
            <span className="hidden rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-amber-900 ring-1 ring-amber-300 sm:inline-flex" title="Non-production demo environment">
              Non-prod demo{authConfig.data?.readOnly ? ' · read-only' : ''}
            </span>
          )}
          {personas.data?.length ? (
            <PersonaMenu
              personas={personas.data}
              user={me.data?.user}
              onSignOut={authConfig.data?.mode === 'demo' && !authConfig.data?.showcase ? async () => { await api.logout().catch(() => {}); window.location.assign('/') } : undefined}
            />
          ) : me.data?.user ? (
            <AccountMenu user={me.data.user} />
          ) : (
          <div className={AVATAR_CLASS} aria-label={me.data?.user ? `${me.data.user.name} · ${me.data.user.organizationName}` : 'Admin'} title={me.data?.user ? `${me.data.user.name} · ${me.data.user.organizationName}` : 'Admin'}>
            A
          </div>
          )}
        </div>
      </header>
      <div className="flex w-full">
        <aside id="app-nav" className={`${menuOpen ? 'fixed inset-x-0 top-[7.85rem] z-20 max-h-[calc(100vh-7.85rem)] overflow-y-auto bg-surface p-3 shadow-2xl md:top-[4.75rem] md:max-h-[calc(100vh-4.75rem)] lg:static lg:max-h-none lg:shadow-none' : 'hidden'} w-full shrink-0 lg:sticky lg:top-[4.75rem] lg:block lg:h-[calc(100vh-4.75rem-1px)] lg:overflow-y-auto lg:border-r lg:border-line lg:bg-surface/70 lg:transition-[width] lg:duration-200 ${collapsed ? 'lg:w-[4.75rem] lg:px-2 lg:py-4' : 'lg:w-64 lg:p-4'}`}>
          <div className={`mb-2 hidden lg:flex ${collapsed ? 'lg:justify-center' : 'lg:justify-end'}`}>
            <button
              type="button"
              onClick={() => setCollapsed((value) => !value)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted transition hover:bg-surface-muted hover:text-ink"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <ChevronsRight className="h-4 w-4" aria-hidden="true" /> : <ChevronsLeft className="h-4 w-4" aria-hidden="true" />}
            </button>
          </div>
          <nav aria-label="Primary" className="flex flex-col gap-1">
            {links.filter((item) => !(external && item.internal)).map((item) => {
              const Icon = item.icon
              return (
                <NavLink key={item.to} to={item.to} end={item.end} title={item.label} className={({ isActive }) => navClass(isActive, collapsed)}>
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className={collapsed ? 'lg:hidden' : ''}>{item.label}</span>
                </NavLink>
              )
            })}
          </nav>
        </aside>
        <main className="min-w-0 flex-1 px-0 py-3 text-ink sm:px-3 lg:px-4">
          <PageBoundary>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/api-library" element={<ApiLibrary />} />
            <Route path="/tags" element={<TagsPage />} />
            <Route path="/access" element={<Access />} />
            <Route path="/usage" element={<Usage />} />
            <Route path="/trace" element={<Trace />} />
            <Route path="/settings" element={<SettingsPage />} />
            {/* Hidden demo route. Intentionally omitted from the primary navigation. */}
            <Route path="/direction2" element={<Direction />} />
          </Routes>
          </PageBoundary>
        </main>
      </div>
      <Assistant />
    </div>
  )
}

// Suggests existing active organizations only; typed text never creates one.
function OrgAutocomplete({ organizations, activeOrg, disabled, onSelect }) {
  const current = organizations.find((org) => org.id === activeOrg)
  const [text, setText] = useState(current?.name || '')
  const [typed, setTyped] = useState(false)
  const [open, setOpen] = useState(false)
  const [index, setIndex] = useState(0)
  const listId = useId()
  const term = typed ? text.trim().toLowerCase() : ''
  const matches = organizations.filter((org) => org.name.toLowerCase().includes(term)).slice(0, 8)

  function show() {
    setOpen(true)
    setIndex(Math.max(0, matches.findIndex((org) => org.id === activeOrg)))
  }
  function choose(org) {
    setText(org.name)
    setTyped(false)
    setOpen(false)
    if (org.id !== activeOrg) onSelect(org)
  }
  function onKeyDown(event) {
    // Escape with the list closed is left to the menu so it can close.
    if (event.key === 'Escape' && !open) return
    event.stopPropagation()
    if (event.key === 'Escape') setOpen(false)
    else if (event.key === 'ArrowDown') { event.preventDefault(); if (!open) show(); else setIndex((i) => Math.min(i + 1, matches.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((i) => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter') { event.preventDefault(); if (open && matches[index]) choose(matches[index]) }
  }

  return (
    <div className="relative px-3 pb-2">
      <input
        role="combobox"
        aria-label="External organization"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && matches[index] ? `${listId}-${index}` : undefined}
        value={text}
        disabled={disabled}
        placeholder="Type an organization name"
        onFocus={show}
        onBlur={() => setOpen(false)}
        onChange={(event) => { setText(event.target.value); setTyped(true); setOpen(true); setIndex(0) }}
        onKeyDown={onKeyDown}
        className="h-8 w-full rounded-md border border-line bg-surface px-2 text-xs disabled:opacity-60"
      />
      {open && (
        <ul id={listId} role="listbox" className="absolute left-3 right-3 z-10 mt-1 max-h-44 overflow-y-auto rounded-md border border-line bg-surface py-1 shadow-lg">
          {matches.length === 0 && <li className="px-2 py-1.5 text-xs text-ink-muted">No matching active organization</li>}
          {matches.map((org, i) => (
            <li
              key={org.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === index}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setIndex(i)}
              onClick={() => choose(org)}
              className={`flex cursor-pointer items-center justify-between gap-2 px-2 py-1.5 text-xs ${i === index ? 'bg-surface-muted' : ''} ${org.id === activeOrg ? 'font-semibold' : ''}`}
            >
              <span className="truncate">{org.name}</span>
              {org.id === activeOrg && <Check className="h-3.5 w-3.5 shrink-0" aria-label="Current" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// Signed-in identity with sign-out; password sessions can also change their password.
function AccountMenu({ user }) {
  const label = `${user.name} · ${user.organizationName || 'No organization'}`
  async function signOut() {
    await api.logout().catch(() => {})
    window.location.assign('/')
  }
  const itemClass = 'flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 outline-none data-[highlighted]:bg-surface-muted'
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className={AVATAR_CLASS} aria-label={label} title={label}>{(user.name || 'A').charAt(0).toUpperCase()}</button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className="z-50 w-64 rounded-lg border border-line bg-surface p-1 text-sm text-ink shadow-xl">
          <div className="border-b border-line px-3 py-2.5">
            <p className="truncate font-semibold">{user.name}</p>
            <p className="truncate text-xs text-ink-muted">{user.organizationName || 'No organization'} · {ROLE_LABELS[user.role] || user.role}</p>
          </div>
          {user.authMethod === 'pwd' && (
            <DropdownMenu.Item className={itemClass} onSelect={() => window.dispatchEvent(new Event('workbench:change-password'))}>
              <KeyRound className="h-4 w-4" aria-hidden="true" /> Change password
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item className={itemClass} onSelect={signOut}>
            <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

// Persona switcher on the existing avatar (local development, or the non-prod demo).
function PersonaMenu({ personas, user, onSignOut }) {
  const [switching, setSwitching] = useState(false)
  const activeEmail = user?.email?.toLowerCase()
  const activeOrg = user?.organizationType === 'external' ? user.organizationId : null
  const label = user ? `${user.name} · ${user.organizationName || 'No organization'}` : 'Switch persona'

  async function switchTo(persona, org) {
    if (switching || (org ? org.id === activeOrg : persona.email?.toLowerCase() === activeEmail)) return
    setSwitching(true)
    try {
      await api.devPersona(persona.key, org?.id)
      const path = window.location.pathname
      const target = persona.external ? '/api-library' : persona.key !== 'admin' && path === '/access' ? '/' : path
      // Full navigation drops cached queries, assistant conversation, and page state from the previous persona.
      window.location.assign(target)
    } catch (error) {
      toast.error(error.message || 'Unable to switch persona')
      setSwitching(false)
    }
  }

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" className={AVATAR_CLASS} aria-label={label} title={label}>A</button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className="z-50 w-72 rounded-lg border border-line bg-surface p-1 text-sm text-ink shadow-xl">
          {user && (
            <div className="border-b border-line px-3 py-2.5">
              <p className="truncate font-semibold">{user.name}</p>
              <p className="truncate text-xs text-ink-muted">{user.organizationName || 'No organization'} · {ROLE_LABELS[user.role] || user.role}</p>
            </div>
          )}
          <DropdownMenu.Label className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">Switch</DropdownMenu.Label>
          {personas.map((persona) => {
            const Icon = PERSONA_ICONS[persona.key] || UserRound
            // Demo profiles name one fixed organization; local dev picks any organization.
            if (persona.key === 'external' && !persona.organizationId) {
              return (
                <div key={persona.key} className="mt-1 border-t border-line pt-1">
                  <div className="flex items-center gap-2.5 px-3 py-2">
                    <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${activeOrg ? 'bg-navy text-white' : 'bg-surface-muted text-ink-muted ring-1 ring-line'}`}>
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className={`flex-1 ${activeOrg ? 'font-semibold' : ''}`}>{persona.label}</span>
                  </div>
                  <OrgAutocomplete organizations={persona.organizations || []} activeOrg={activeOrg} disabled={switching} onSelect={(org) => switchTo(persona, org)} />
                </div>
              )
            }
            const active = persona.email.toLowerCase() === activeEmail
            return (
              <DropdownMenu.Item
                key={persona.key}
                disabled={switching}
                onSelect={() => switchTo(persona)}
                className={`flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 outline-none data-[disabled]:opacity-60 data-[highlighted]:bg-surface-muted ${active ? 'bg-surface-muted' : ''}`}
              >
                <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${active ? 'bg-navy text-white' : 'bg-surface-muted text-ink-muted ring-1 ring-line'}`}>
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
                <span className={`flex-1 ${active ? 'font-semibold' : ''}`}>{persona.label}</span>
                {active && <Check className="h-4 w-4 shrink-0 text-ink" aria-label="Active" />}
              </DropdownMenu.Item>
            )
          })}
          {onSignOut && (
            <DropdownMenu.Item
              onSelect={onSignOut}
              className="mt-1 flex cursor-pointer items-center gap-2.5 rounded-md border-t border-line px-3 py-2 outline-none data-[highlighted]:bg-surface-muted"
            >
              <LogOut className="h-4 w-4" aria-hidden="true" /> Sign out
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
