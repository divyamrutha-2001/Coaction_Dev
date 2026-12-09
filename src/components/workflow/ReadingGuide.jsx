import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { BookOpen, CircleAlert, ExternalLink, GraduationCap, Play, PlayCircle, ShieldCheck, Wrench } from 'lucide-react'
import { api } from '../../api/client.js'
import { CodeBlock, StatusBadge } from '../ui.jsx'
import { curlExample, httpExample } from '../../lib/workflow/slides.js'
import WorkflowDiagram from './WorkflowDiagram.jsx'
import { FieldTable, OutputList } from './parts.jsx'

const ROLE_TITLE = { token: 'Get an access token', upstream: 'Get an input from another API', call: 'Call the API' }
const heading = 'text-[11px] font-bold uppercase tracking-wide text-ink-muted'

function Section({ title, icon: Icon, children, id }) {
  return (
    <section id={id} className="space-y-2">
      <h3 className="flex items-center gap-2 text-base font-bold text-ink">{Icon && <Icon className="h-4 w-4 text-ink-muted" aria-hidden="true" />}{title}</h3>
      {children}
    </section>
  )
}

function authText(definition) {
  const auth = definition.authentication
  if (auth.status === 'none') return 'No authentication is required.'
  if (auth.status === 'undeclared') return 'The specification doesn\'t declare authentication. Confirm with the API owner before relying on anonymous access.'
  if (auth.status === 'unknown') return 'Authentication requirements are unknown because no definition is available.'
  const scheme = auth.scheme
  const kind = scheme?.type === 'apiKey' ? `an API key in the ${scheme.headerName || 'header'}` : `a ${scheme?.bearerFormat ? `${scheme.bearerFormat} ` : ''}bearer token in the ${scheme?.headerName || 'Authorization'} header`
  return `${auth.operations.secured} of ${auth.operations.total} operations require ${kind}${scheme?.headerValue ? ` (${scheme.headerName}: ${scheme.headerValue})` : ''}.`
}

/** The full reading guide (Document tab). Same definition as the walkthrough, tutorial and guided execution. */
export default function ReadingGuide({ item, usage = [], onOpen }) {
  const guide = useQuery({ queryKey: ['integrationGuide', item.id], queryFn: () => api.integrationGuide(item.id), retry: false, staleTime: 5 * 60 * 1000 })
  if (guide.isLoading) return <p className="text-sm text-ink-muted">Building the guide…</p>
  if (guide.isError || !guide.data?.definition) return <p className="text-sm text-ink-muted">The guide couldn't be loaded{guide.error?.message ? `: ${guide.error.message}` : '.'}</p>
  const definition = guide.data.definition
  const call = definition.steps.find((step) => step.role === 'call')
  const whatItDoes = [definition.description, item.document?.whenToUse, ...usage].filter((text, index, all) => text && all.indexOf(text) === index)
  const missing = [...definition.gaps.map((gap) => gap.message), ...definition.blockers.filter((text) => !definition.gaps.some((gap) => gap.message === text))]

  return (
    <article className="space-y-6 text-sm">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-black text-ink">{definition.name}</h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span>{definition.basis.label}{definition.basis.commit ? ` @ ${definition.basis.commit}` : ''}</span>
            {definition.basis.lastSyncFailed && <StatusBadge tone="warning">Last sync failed · this guide may be outdated</StatusBadge>}
          </p>
        </div>
        {onOpen && (
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => onOpen('walkthrough')} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold hover:bg-surface-muted"><GraduationCap className="h-3.5 w-3.5" aria-hidden="true" />Walkthrough</button>
            <button type="button" onClick={() => onOpen('tutorial')} className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold hover:bg-surface-muted"><PlayCircle className="h-3.5 w-3.5" aria-hidden="true" />Tutorial</button>
          </div>
        )}
      </header>

      <Section title="What it does" icon={BookOpen}>
        {whatItDoes.length ? whatItDoes.map((text) => <p key={text} className="max-w-3xl text-ink">{text}</p>) : <p className="text-ink-muted">No description is documented.</p>}
      </Section>

      <Section title="Prerequisites" icon={ShieldCheck}>
        <ul className="list-disc space-y-1 pl-5 text-ink">
          <li>{authText(definition)}</li>
          {definition.steps.filter((step) => step.role !== 'call').map((step) => <li key={step.id}>{step.role === 'token' ? 'Access token: ' : `${step.apiName}: `}{step.explanation}</li>)}
          <li>{definition.environments.required}</li>
          {definition.authentication.scopes.length > 0 && <li>Scopes: {definition.authentication.scopes.join(', ')}</li>}
        </ul>
      </Section>

      <Section title="Related APIs and execution order">
        <WorkflowDiagram definition={definition} />
        <ol className="list-decimal space-y-0.5 pl-5 text-ink">
          {definition.steps.map((step) => <li key={step.id}>{step.apiName}{step.operation?.key ? ` — ${step.operation.key}` : ''} <span className="text-ink-muted">({ROLE_TITLE[step.role]})</span></li>)}
        </ol>
      </Section>

      {definition.steps.map((step, index) => {
        const operation = step.operation
        return (
          <Section key={step.id} id={`guide-step-${step.id}`} title={`Step ${index + 1}: ${ROLE_TITLE[step.role]}${step.apiName && step.role !== 'call' ? ` · ${step.apiName}` : ''}`}>
            <p className="text-ink">{step.explanation}</p>
            {step.blockers?.length > 0 && <p className="text-xs text-amber-800 dark:text-amber-200">{step.blockers.join(' ')}</p>}
            {(step.inputs?.length > 0 || operation?.inputs?.length > 0) && (
              <div className="space-y-1">
                <p className={heading}>Required fields and headers</p>
                <FieldTable definition={definition} step={step} inputs={step.role === 'call' ? operation?.inputs : step.inputs} />
              </div>
            )}
            {operation?.method && (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <CodeBlock title="Sample request" value={httpExample(definition, step)} />
                  <p className="text-[11px] text-ink-muted">{operation.request ? `${operation.request.source === 'repository-sample' ? `Repository sample${operation.request.document ? ` · ${operation.request.document}` : ''}` : operation.request.source === 'spec-example' ? 'Example from the specification' : 'Shape from the schema · placeholder values'}. ` : ''}Placeholders only; secrets are never shown.</p>
                </div>
                <CodeBlock title={`Expected response${operation.response?.status ? ` · ${operation.response.status}` : ''}`} value={operation.response?.body ? operation.response.body.body : ''} empty={operation.response?.status ? operation.response.description || 'No body documented.' : 'No success response is documented.'} />
              </div>
            )}
            {operation?.method && (
              <details className="text-xs">
                <summary className="cursor-pointer font-semibold text-ink-muted">curl</summary>
                <div className="mt-2"><CodeBlock title="curl" value={curlExample(definition, step)} /></div>
              </details>
            )}
            {step.role !== 'call' && step.outputs?.length > 0 && (
              <div className="space-y-1">
                <p className={heading}>Use the response in the next step</p>
                <OutputList definition={definition} step={step} />
              </div>
            )}
            {operation?.errors?.length > 0 && (
              <div className="space-y-1">
                <p className={heading}>Documented errors</p>
                <ul className="divide-y divide-line rounded-md text-xs ring-1 ring-line">
                  {operation.errors.map((error) => <li key={error.status} className="flex gap-3 px-3 py-1.5"><span className="w-10 shrink-0 font-mono font-semibold">{error.status}</span><span className="text-ink-muted">{error.description || '—'}</span></li>)}
                </ul>
              </div>
            )}
            {step.links?.length > 0 && (
              <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                {step.links.map((link) => <Link key={link.to} to={link.to} className="inline-flex items-center gap-1 font-semibold text-ink underline decoration-line underline-offset-2 hover:decoration-ink">{link.label}<ExternalLink className="h-3 w-3" aria-hidden="true" /></Link>)}
              </div>
            )}
          </Section>
        )
      })}

      {definition.related.length > 0 && (
        <Section title="Behind the API">
          <ul className="list-disc space-y-1 pl-5">
            {definition.related.map((entry) => <li key={entry.apiId}><Link to={`/api-library?api=${encodeURIComponent(entry.apiId)}`} className="font-semibold underline decoration-line underline-offset-2">{entry.name}</Link> is called by {definition.apiName}; its validation errors can appear in the response.{entry.evidence?.excerpt ? <span className="block text-xs text-ink-muted">“{entry.evidence.excerpt}” — {entry.evidence.document}</span> : null}</li>)}
          </ul>
        </Section>
      )}

      <Section title="Troubleshooting" icon={Wrench}>
        <ul className="divide-y divide-line rounded-md text-xs ring-1 ring-line">
          {definition.troubleshooting.map((tip) => (
            <li key={tip.status} className="grid gap-1 px-3 py-2 sm:grid-cols-[3rem_minmax(0,1fr)]">
              <span className="font-mono font-semibold">{tip.status}</span>
              <span><span className="text-ink">{tip.cause}</span> <span className="text-ink-muted">{tip.action}</span>{tip.documented && <span className="ml-1 text-[10px] font-semibold uppercase text-ink-muted">· documented</span>}</span>
            </li>
          ))}
        </ul>
      </Section>

      {missing.length > 0 && (
        <Section title="Missing information" icon={CircleAlert}>
          <ul className="list-disc space-y-0.5 pl-5 text-xs text-ink-muted">{missing.map((text) => <li key={text}>{text}</li>)}</ul>
        </Section>
      )}

      <Section title="Sources">
        <ul className="space-y-0.5 text-xs text-ink-muted">{definition.references.map((ref) => <li key={`${ref.label}-${ref.detail}`}><span className="font-semibold text-ink">{ref.label}</span>{ref.detail ? ` ${ref.detail}` : ''}</li>)}</ul>
      </Section>

      {onOpen && call?.operation && (
        <p className="flex flex-wrap items-center gap-2 border-t border-line pt-3 text-xs text-ink-muted">
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          {definition.executable ? <>Ready for guided execution. <button type="button" onClick={() => onOpen('execute')} className="font-semibold text-ink underline">Open guided execution</button> (nothing runs until you approve each call).</> : <>Guided execution isn't available: {definition.blockers[0] || 'information is missing'}.</>}
        </p>
      )}
    </article>
  )
}
