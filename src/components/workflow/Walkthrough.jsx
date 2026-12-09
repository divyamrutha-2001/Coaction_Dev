import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronLeft, ChevronRight, CircleAlert, ExternalLink } from 'lucide-react'
import { CodeBlock } from '../ui.jsx'
import { buildSlides } from '../../lib/workflow/slides.js'
import WorkflowDiagram from './WorkflowDiagram.jsx'
import { FieldTable, OutputList, WorkflowDialog } from './parts.jsx'

/** Interactive, self-paced walkthrough. Learning mode only: nothing here sends a request. */
export default function Walkthrough({ open, onOpenChange, definition, onOpen }) {
  const slides = useMemo(() => (definition ? buildSlides(definition) : []), [definition])
  const [index, setIndex] = useState(0)
  useEffect(() => { if (open) setIndex(0) }, [open, definition?.id])
  if (!definition) return null
  const slide = slides[Math.min(index, slides.length - 1)]
  const step = definition.steps.find((entry) => slide.focus?.length === 1 && entry.id === slide.focus[0]) || null
  const last = index === slides.length - 1
  const go = (next) => setIndex(Math.max(0, Math.min(slides.length - 1, next)))

  return (
    <WorkflowDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Walkthrough · ${definition.apiName}`}
      description="Learn the workflow step by step. Nothing is sent to any API in this mode."
      footer={(
        <>
          <span className="text-xs text-ink-muted" aria-live="polite">Step {index + 1} of {slides.length}</span>
          <div className="flex gap-2">
            <button type="button" onClick={() => go(index - 1)} disabled={index === 0} className="inline-flex items-center gap-1 rounded-md border border-line px-3 py-1.5 text-xs font-semibold disabled:opacity-50"><ChevronLeft className="h-4 w-4" aria-hidden="true" />Previous</button>
            {last
              ? <button type="button" onClick={() => onOpenChange(false)} className="rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white">Finish</button>
              : <button type="button" onClick={() => go(index + 1)} className="inline-flex items-center gap-1 rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white">Next<ChevronRight className="h-4 w-4" aria-hidden="true" /></button>}
          </div>
        </>
      )}
    >
      <div className="space-y-4">
        <div role="progressbar" aria-label="Walkthrough progress" aria-valuemin={1} aria-valuemax={slides.length} aria-valuenow={index + 1} className="flex gap-1">
          {slides.map((entry, position) => (
            <button key={entry.id} type="button" onClick={() => go(position)} aria-label={`Go to step ${position + 1}: ${entry.title}`} className={`h-1.5 flex-1 rounded-full transition ${position <= index ? 'bg-navy dark:bg-sky-400' : 'bg-surface-muted ring-1 ring-line'}`} />
          ))}
        </div>
        <WorkflowDiagram definition={definition} focus={slide.focus} edge={slide.edge || null} animate={Boolean(slide.edge)} showRelated={slide.kind === 'related' || slide.kind === 'intro'} />
        <div key={slide.id} className="wf-enter space-y-3">
          <h3 className="text-lg font-bold text-ink">{slide.title}</h3>
          <p className="max-w-3xl text-ink">{slide.body}</p>
          {slide.warning && <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100"><CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{slide.warning}</p>}
          {step && slide.inputs?.length > 0 && <FieldTable definition={definition} step={step} inputs={slide.inputs} />}
          {step && slide.outputs?.length > 0 && slide.kind !== 'prepare' && <div><p className="text-[11px] font-bold uppercase tracking-wide text-ink-muted">Expected outputs</p><OutputList definition={definition} step={step} /></div>}
          {(slide.code || slide.response) && (
            <div className="grid gap-3 lg:grid-cols-2">
              {slide.code && <CodeBlock title={slide.code.label} value={slide.code.text} />}
              {slide.response && <CodeBlock title={slide.response.label} value={slide.response.text} />}
            </div>
          )}
          {slide.links?.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {slide.links.map((link) => <Link key={link.to} to={link.to} onClick={() => onOpenChange(false)} className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-semibold hover:bg-surface-muted">{link.label}<ExternalLink className="h-3 w-3" aria-hidden="true" /></Link>)}
            </div>
          )}
          {last && (
            <div className="space-y-2 rounded-md bg-surface-muted px-4 py-3">
              <p className="font-semibold text-ink">You've completed the walkthrough.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={() => onOpen('read')} className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-semibold">Read the full guide</button>
                <button type="button" onClick={() => onOpen('tutorial')} className="rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-semibold">Watch the tutorial</button>
                <button type="button" disabled={!definition.executable} title={definition.executable ? undefined : definition.blockers[0]} onClick={() => onOpen('execute')} className="rounded-md bg-navy px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">Guided execution</button>
              </div>
            </div>
          )}
        </div>
      </div>
    </WorkflowDialog>
  )
}
