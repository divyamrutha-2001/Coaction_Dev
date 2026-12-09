import * as Dialog from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { stepNumber } from '../../lib/workflow/slides.js'

/** Same frame as the Try it out dialog: title bar, one scrolling body, optional footer. */
export function WorkflowDialog({ open, onOpenChange, title, description, children, footer, size = 'max-w-5xl', onEscapeKeyDown }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40" />
        <Dialog.Content onEscapeKeyDown={onEscapeKeyDown} className={`fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[96vw] ${size} -translate-x-1/2 -translate-y-1/2 flex-col rounded-lg border border-line bg-surface text-sm text-ink shadow-xl`}>
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3">
            <div className="min-w-0">
              <Dialog.Title className="text-lg font-bold">{title}</Dialog.Title>
              <Dialog.Description className="mt-0.5 text-xs text-ink-muted">{description}</Dialog.Description>
            </div>
            <Dialog.Close asChild><button type="button" aria-label="Close" className="rounded p-1 text-ink-muted hover:text-ink"><X className="h-5 w-5" aria-hidden="true" /></button></Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** Where each input comes from: typed by you, masked secret, or an earlier step's output. */
export function FieldTable({ definition, step, inputs }) {
  const list = inputs || step.inputs || []
  if (!list.length) return <p className="text-xs text-ink-muted">No inputs are documented.</p>
  const incoming = definition.mappings.filter((mapping) => mapping.to.step === step.id)
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] text-left text-xs">
        <thead>
          <tr className="border-b border-line text-[10px] uppercase tracking-wide text-ink-muted">
            <th className="py-1.5 pr-3 font-bold">Field</th><th className="pr-3 font-bold">In</th><th className="pr-3 font-bold">Required</th><th className="pr-3 font-bold">Value comes from</th><th className="font-bold">Description</th>
          </tr>
        </thead>
        <tbody>
          {list.map((input) => {
            const mapping = incoming.find((entry) => entry.to.in === input.in && entry.to.name === input.name)
            return (
              <tr key={input.key} className="border-b border-line/60 align-top">
                <td className="py-1.5 pr-3 font-mono">{input.name}</td>
                <td className="pr-3">{input.in === 'manual' ? 'you' : input.in}</td>
                <td className="pr-3">{input.required ? 'Yes' : 'No'}</td>
                <td className="pr-3">{mapping ? `Step ${stepNumber(definition, mapping.from.step)} output` : input.secret ? 'You (secret, masked)' : 'You'}</td>
                <td className="text-ink-muted">{input.description || '—'}</td>
              </tr>
            )
          })}
          {incoming.filter((mapping) => mapping.to.in === 'header' && !list.some((input) => input.in === 'header' && input.name === mapping.to.name)).map((mapping) => (
            <tr key={mapping.id} className="border-b border-line/60 align-top">
              <td className="py-1.5 pr-3 font-mono">{mapping.to.name}</td><td className="pr-3">header</td><td className="pr-3">Yes</td>
              <td className="pr-3">Step {stepNumber(definition, mapping.from.step)} output</td>
              <td className="text-ink-muted">{mapping.template.replace('{value}', mapping.from.output === 'access_token' ? '<access-token>' : `<${mapping.from.output}>`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function OutputList({ definition, step }) {
  if (!step.outputs?.length) return <p className="text-xs text-ink-muted">No response fields are documented.</p>
  const outgoing = definition.mappings.filter((mapping) => mapping.from.step === step.id)
  return (
    <ul className="space-y-1 text-xs">
      {step.outputs.slice(0, 12).map((output) => {
        const used = outgoing.find((mapping) => mapping.from.output === (output.key || output.path))
        return (
          <li key={output.path || output.name} className="flex flex-wrap gap-x-2">
            <span className="font-mono font-semibold">{output.path || output.name}</span>
            {output.secret && <span className="text-ink-muted">(secret)</span>}
            {used && <span className="text-sky-700 dark:text-sky-300">→ step {stepNumber(definition, used.to.step)} {used.to.name} ({used.to.in})</span>}
          </li>
        )
      })}
      {step.outputs.length > 12 && <li className="text-ink-muted">… {step.outputs.length - 12} more</li>}
    </ul>
  )
}
