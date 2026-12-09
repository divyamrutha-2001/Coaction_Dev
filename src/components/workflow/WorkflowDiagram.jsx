import { Link } from 'react-router-dom'
import { ArrowRight, KeyRound, Lock, Server, Workflow } from 'lucide-react'

const ROLE_LABEL = { token: 'Authenticate', upstream: 'Get input', call: 'Call' }
const ROLE_ICON = { token: KeyRound, upstream: Workflow, call: Server }

function detailOf(step) {
  if (step.operation?.key) return step.operation.key
  if (step.mode === 'manual') return 'Provided by you'
  if (step.status === 'restricted') return 'Not available'
  if (step.mode === 'external-url') return step.url
  if (step.mentions?.length) return `Mentioned: ${step.mentions.map((mention) => mention.name).join(', ')}`
  return 'Not documented'
}

function Node({ step, index, active, dimmed, self }) {
  const Icon = ROLE_ICON[step.role] || Server
  const restricted = step.status === 'restricted'
  const box = `block w-44 shrink-0 rounded-md border border-line px-2.5 py-2 text-left transition ${active ? 'ring-2 ring-sky-400 dark:ring-sky-500' : ''} ${dimmed ? 'opacity-45' : ''} ${restricted ? 'bg-surface-muted' : 'bg-surface'}`
  const detail = detailOf(step)
  const body = (
    <>
      <span className="flex items-center justify-between gap-1 text-[10px] font-bold uppercase tracking-wide text-ink-muted">
        <span className="flex items-center gap-1"><Icon className="h-3 w-3" aria-hidden="true" />{index + 1} · {ROLE_LABEL[step.role] || step.role}</span>
        {restricted && <Lock className="h-3.5 w-3.5" aria-label="Not available" />}
      </span>
      <span className="mt-0.5 block truncate text-sm font-semibold text-ink" title={step.apiName}>{step.apiName}</span>
      <span className="block truncate font-mono text-[11px] text-ink-muted" title={step.explanation || detail}>{detail}</span>
    </>
  )
  return step.apiId && step.apiId !== self && !restricted
    ? <Link to={`/api-library?api=${encodeURIComponent(step.apiId)}`} className={`${box} hover:bg-surface-muted`}>{body}</Link>
    : <div className={box}>{body}</div>
}

function Connector({ mapping, animate, active }) {
  const value = mapping ? (mapping.from.output === 'access_token' ? 'token' : mapping.description.split(' → ')[0]) : null
  return (
    <div className="relative flex w-16 shrink-0 flex-col items-center justify-center" aria-hidden={!mapping}>
      <ArrowRight className={`h-4 w-4 ${active ? 'text-sky-500' : 'text-ink-muted'}`} aria-hidden="true" />
      {mapping && (
        <span className={`mt-0.5 max-w-full truncate rounded px-1 text-[10px] font-semibold ${active ? 'bg-sky-100 text-sky-800 dark:bg-sky-500/20 dark:text-sky-100' : 'text-ink-muted'}`} title={mapping.description}>{value}</span>
      )}
      {mapping && animate && active && (
        <span className="wf-travel pointer-events-none absolute -top-1 rounded-full bg-sky-500 px-1.5 py-0.5 text-[9px] font-bold text-white shadow">{value}</span>
      )}
    </div>
  )
}

/** Visual dependency flow for any number of steps; `focus` highlights steps, `edge` highlights (and animates) a mapping. */
export default function WorkflowDiagram({ definition, focus = null, edge = null, animate = false, showRelated = true }) {
  const steps = definition.steps
  const focused = new Set(focus || [])
  return (
    <ol aria-label="Workflow" className="flex flex-wrap items-center gap-y-2">
      {steps.map((step, index) => {
        const next = steps[index + 1]
        const mapping = next ? definition.mappings.find((entry) => entry.to.step === next.id && entry.from.step === step.id) || definition.mappings.find((entry) => entry.to.step === next.id && entry.from.step !== next.id && steps.findIndex((other) => other.id === entry.from.step) <= index) : null
        return (
          <li key={step.id} className="flex items-center">
            <Node step={step} index={index} active={focused.has(step.id)} dimmed={focus && !focused.has(step.id)} self={definition.specId} />
            {next && <Connector mapping={mapping} animate={animate} active={Boolean(edge && mapping && mapping.id === edge)} />}
          </li>
        )
      })}
      {showRelated && definition.related.map((entry) => (
        <li key={entry.apiId} className="flex items-center">
          <div className="flex w-16 shrink-0 flex-col items-center"><ArrowRight className="h-4 w-4 text-ink-muted" aria-hidden="true" /><span className="text-[10px] text-ink-muted">calls</span></div>
          <Link to={`/api-library?api=${encodeURIComponent(entry.apiId)}`} className={`block w-44 rounded-md border border-dashed border-line px-2.5 py-2 hover:bg-surface-muted ${focus ? 'opacity-45' : ''}`}>
            <span className="text-[10px] font-bold uppercase tracking-wide text-ink-muted">Behind the API</span>
            <span className="block truncate text-sm font-semibold text-ink">{entry.name}</span>
            <span className="block text-[11px] text-ink-muted">Called by {definition.apiName}</span>
          </Link>
        </li>
      ))}
    </ol>
  )
}
