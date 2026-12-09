import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, CircleAlert, Loader2, Lock, Send, Square, XCircle } from 'lucide-react'
import { api } from '../../api/client.js'
import { CodeBlock, StatusBadge } from '../ui.jsx'
import { IDEMPOTENT, buildRequest, isSecretInput, previewRequest, runStep, tokenExpiry } from '../../lib/workflow/execution.js'
import { stepNumber } from '../../lib/workflow/slides.js'
import WorkflowDiagram from './WorkflowDiagram.jsx'
import { WorkflowDialog } from './parts.jsx'

const field = 'h-9 w-full min-w-0 rounded-md border border-line bg-surface px-2 text-sm'

function initialValues(definition) {
  const values = {}
  for (const step of definition.steps) {
    const operation = step.role === 'call' ? definition.operations[0] : step.operation
    const body = operation?.request?.body
    values[step.id] = body !== undefined && body !== null ? { bodyJson: typeof body === 'string' ? body : JSON.stringify(body, null, 2) } : {}
  }
  return values
}

/**
 * Guided execution of a ready workflow through the Workbench proxy. Every call needs an explicit approval; nothing is
 * retried automatically; tokens and credentials exist only in this component's memory and are cleared when the workflow
 * completes, fails, expires, is cancelled or the dialog closes. Production environments are never offered (and the
 * server refuses them for guided calls).
 */
export default function GuidedExecution({ open, onOpenChange, definition }) {
  const steps = definition?.steps || []
  const [envs, setEnvs] = useState({})
  const [opKey, setOpKey] = useState('')
  const [values, setValues] = useState({})
  const [approved, setApproved] = useState({})
  const [results, setResults] = useState({})
  const [running, setRunning] = useState(null)
  const [stopped, setStopped] = useState(null)
  const [expiresAt, setExpiresAt] = useState(null)
  const [now, setNow] = useState(Date.now())
  const outputs = useRef({})
  const abort = useRef(null)
  const sending = useRef(false)

  const reset = () => {
    abort.current?.abort()
    outputs.current = {}
    sending.current = false
    setValues(definition ? initialValues(definition) : {})
    setApproved({})
    setResults({})
    setRunning(null)
    setStopped(null)
    setExpiresAt(null)
    setOpKey(definition?.operations[0]?.key || '')
    setEnvs(Object.fromEntries(steps.filter((step) => step.environments?.length).map((step) => [step.id, step.environments.find((env) => env.tier !== 'production')?.id || ''])))
  }
  useEffect(() => { if (open) reset(); else { abort.current?.abort(); outputs.current = {}; setValues({}) } }, [open, definition?.id, definition?.version])
  useEffect(() => () => { abort.current?.abort(); outputs.current = {} }, [])
  useEffect(() => {
    if (!expiresAt) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  const expired = Boolean(expiresAt && now >= expiresAt)
  useEffect(() => {
    // An expired token is discarded immediately; the token step has to run again.
    if (!expired) return
    delete outputs.current.token
    setResults((current) => ({ ...current, token: current.token ? { ...current.token, expired: true } : current.token }))
  }, [expired])

  const operation = useMemo(() => definition?.operations.find((entry) => entry.key === opKey) || definition?.operations[0] || null, [definition, opKey])
  if (!definition) return null
  const done = steps.every((step) => results[step.id]?.ok)
  const currentIndex = steps.findIndex((step) => !results[step.id]?.ok)
  const scheme = definition.authentication.scheme

  const clearSecrets = () => {
    outputs.current = {}
    setValues((current) => Object.fromEntries(Object.entries(current).map(([stepId, entries]) => [stepId, Object.fromEntries(Object.entries(entries).filter(([key]) => {
      const step = steps.find((entry) => entry.id === stepId)
      const input = [...(step?.inputs || []), ...(operation?.inputs || [])].find((entry) => entry.key === key)
      return !input || !isSecretInput(input)
    }))])))
  }

  const stop = (reason) => {
    abort.current?.abort()
    clearSecrets()
    setExpiresAt(null)
    setStopped(reason)
  }

  const setValue = (stepId, key, value) => setValues((current) => ({ ...current, [stepId]: { ...(current[stepId] || {}), [key]: value } }))

  async function send(step, request) {
    if (sending.current || results[step.id]?.ok) return
    sending.current = true
    const controller = new AbortController()
    abort.current = controller
    setRunning(step.id)
    const stepOperation = step.role === 'call' ? operation : step.operation
    const result = await runStep({ call: api.guidedCall, workflowId: definition.id, step, operation: stepOperation, envId: envs[step.id], request, signal: controller.signal })
    sending.current = false
    abort.current = null
    setRunning(null)
    setApproved((current) => ({ ...current, [step.id]: false }))
    const entry = { ...result, method: stepOperation.method, at: new Date().toISOString(), outputKeys: Object.keys(result.outputs || {}) }
    delete entry.outputs
    setResults((current) => ({ ...current, [step.id]: entry }))
    if (result.ok) {
      outputs.current = { ...outputs.current, [step.id]: result.outputs }
      if (step.role === 'token') {
        setExpiresAt(tokenExpiry(result.outputs))
        // Credentials were only needed for the token call.
        setValues((current) => ({ ...current, [step.id]: Object.fromEntries(Object.entries(current[step.id] || {}).filter(([key]) => !isSecretInput(step.inputs.find((input) => input.key === key)))) }))
      }
      if (steps.every((other) => other.id === step.id || results[other.id]?.ok)) {
        // Workflow complete: tokens and credentials are no longer needed.
        clearSecrets()
        setExpiresAt(null)
      }
    } else if (!IDEMPOTENT.has(stepOperation.method) || result.cancelled) {
      stop(result.cancelled ? 'Cancelled. The request may or may not have been processed by the API; check before running it again.' : `Step ${stepNumber(definition, step.id)} failed. The workflow stopped and temporary credentials were cleared. ${stepOperation.method} requests are never retried automatically.`)
    }
  }

  function applyManualToken(step) {
    const value = values[step.id]?.['manual:token']
    if (!value) return
    outputs.current = { ...outputs.current, [step.id]: { access_token: String(value).replace(/^bearer\s+/i, '') } }
    setValues((current) => ({ ...current, [step.id]: {} }))
    setResults((current) => ({ ...current, [step.id]: { ok: true, status: null, manual: true, at: new Date().toISOString(), outputKeys: ['access_token'] } }))
  }

  const renewToken = () => {
    delete outputs.current.token
    setResults((current) => { const next = { ...current }; delete next.token; return next })
    setExpiresAt(null)
  }

  return (
    <WorkflowDialog
      open={open}
      onOpenChange={(next) => { if (!next && running) abort.current?.abort(); onOpenChange(next) }}
      size="max-w-6xl"
      title={`Guided execution · ${definition.apiName}`}
      description="Runs the workflow through the Workbench, one approved call at a time. Production environments are disabled. Tokens and credentials stay in this window only and are cleared when you finish, stop or close."
      footer={(
        <>
          <span className="text-xs text-ink-muted">{done ? 'All steps completed.' : stopped ? 'Stopped.' : `Step ${currentIndex + 1} of ${steps.length}`}{expiresAt && !expired && !done ? ` · token expires in ${Math.max(0, Math.round((expiresAt - now) / 1000))} s` : ''}</span>
          <div className="flex gap-2">
            {running && <button type="button" onClick={() => abort.current?.abort()} className="inline-flex items-center gap-1 rounded-md border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700"><XCircle className="h-4 w-4" aria-hidden="true" />Cancel request</button>}
            {!done && !stopped && <button type="button" onClick={() => stop('Stopped by you. Temporary credentials were cleared.')} className="inline-flex items-center gap-1 rounded-md border border-line px-3 py-1.5 text-xs font-semibold"><Square className="h-3.5 w-3.5" aria-hidden="true" />Stop</button>}
            {(stopped || done) && <button type="button" onClick={reset} className="rounded-md border border-line px-3 py-1.5 text-xs font-semibold">Start over</button>}
            <button type="button" onClick={() => onOpenChange(false)} className="rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white">Close</button>
          </div>
        </>
      )}
    >
      <div className="space-y-4">
        <WorkflowDiagram definition={definition} focus={currentIndex >= 0 && !done ? [steps[currentIndex].id] : null} showRelated={false} />
        {stopped && <p className="flex items-start gap-1.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{stopped}</p>}
        {expired && !done && !stopped && (
          <p className="flex flex-wrap items-center gap-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-100">
            The access token expired and was discarded. <button type="button" onClick={renewToken} className="font-semibold underline">Get a new token</button>
          </p>
        )}

        <ol className="space-y-3">
          {steps.map((step, index) => {
            const result = results[step.id]
            const stepOperation = step.role === 'call' ? operation : step.operation
            const stepValues = values[step.id] || {}
            const request = stepOperation && step.mode === 'api' ? buildRequest({ step, operation: stepOperation, values: stepValues, outputs: outputs.current, mappings: definition.mappings, scheme }) : null
            const inputs = (step.role === 'call' ? stepOperation?.inputs || [] : step.inputs || []).filter((input) => !definition.mappings.some((mapping) => mapping.to.step === step.id && mapping.to.in === input.in && mapping.to.name === input.name))
            const env = step.environments?.find((entry) => entry.id === envs[step.id])
            const blocked = request && (request.missing.length > 0 || request.errors.length > 0)
            const needsToken = definition.mappings.some((mapping) => mapping.to.step === step.id && mapping.from.step === 'token')
            const tokenExpired = needsToken && expired
            const isCurrent = index === currentIndex && !stopped
            return (
              <li key={step.id} className={`rounded-lg border p-3 ${isCurrent ? 'border-sky-300 dark:border-sky-500/50' : 'border-line'} ${index > currentIndex && !stopped ? 'opacity-60' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-ink">Step {index + 1} · {step.apiName}{stepOperation?.key ? <span className="ml-1 font-mono text-xs font-normal text-ink-muted">{stepOperation.key}</span> : null}</p>
                  {result?.ok ? <StatusBadge tone="success">{result.manual ? 'Token ready' : `Done · ${result.status} · ${result.durationMs ?? '—'} ms`}</StatusBadge>
                    : result && !result.ok ? <StatusBadge tone="warning">Failed{result.status ? ` · ${result.status}` : ''}</StatusBadge>
                      : running === step.id ? <span className="inline-flex items-center gap-1 text-xs text-ink-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Waiting for the API…</span> : null}
                </div>

                {step.mode === 'manual' && !result?.ok && isCurrent && (
                  <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                    <label className="text-xs font-semibold">{step.inputs[0].name}
                      <input type="password" autoComplete="off" value={stepValues['manual:token'] || ''} onChange={(event) => setValue(step.id, 'manual:token', event.target.value)} className={`mt-1 ${field}`} />
                    </label>
                    <button type="button" disabled={!stepValues['manual:token']} onClick={() => applyManualToken(step)} className="rounded-md bg-navy px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">Use this token</button>
                    <p className="text-[11px] text-ink-muted sm:col-span-2">{step.inputs[0].description}</p>
                  </div>
                )}

                {step.mode === 'api' && isCurrent && !result?.ok && (
                  <div className="mt-2 space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      <label className="text-xs font-semibold">Environment
                        <select value={envs[step.id] || ''} onChange={(event) => setEnvs((current) => ({ ...current, [step.id]: event.target.value }))} className={`mt-1 ${field}`}>
                          {(step.environments || []).filter((entry) => entry.tier !== 'production').map((entry) => <option key={entry.id} value={entry.id}>{entry.name} ({entry.tier})</option>)}
                        </select>
                      </label>
                      {step.role === 'call' && definition.operations.length > 1 && (
                        <label className="text-xs font-semibold">Operation
                          <select value={operation?.key || ''} onChange={(event) => { setOpKey(event.target.value); const next = definition.operations.find((entry) => entry.key === event.target.value); setValues((current) => ({ ...current, call: next?.request?.body != null ? { bodyJson: typeof next.request.body === 'string' ? next.request.body : JSON.stringify(next.request.body, null, 2) } : {} })) }} className={`mt-1 ${field}`}>
                            {definition.operations.map((entry) => <option key={entry.key} value={entry.key}>{entry.key}{entry.summary ? ` — ${entry.summary.slice(0, 50)}` : ''}</option>)}
                          </select>
                        </label>
                      )}
                    </div>
                    {inputs.filter((input) => input.in !== 'body').length > 0 && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        {inputs.filter((input) => input.in !== 'body').map((input) => (
                          <label key={input.key} className="text-xs font-semibold">
                            <span className="flex items-center gap-1">{input.name}{input.required && <span className="text-red-600" aria-label="required">*</span>}{isSecretInput(input) && <Lock className="h-3 w-3 text-ink-muted" aria-label="secret" />}<span className="font-normal text-ink-muted">({input.in === 'manual' ? 'token' : input.in})</span></span>
                            <input type={isSecretInput(input) ? 'password' : 'text'} autoComplete="off" value={stepValues[input.key] || ''} placeholder={input.example != null ? String(input.example) : ''} onChange={(event) => setValue(step.id, input.key, event.target.value)} className={`mt-1 ${field}`} />
                          </label>
                        ))}
                      </div>
                    )}
                    {definition.mappings.filter((mapping) => mapping.to.step === step.id).map((mapping) => (
                      <p key={mapping.id} className="flex items-center gap-1.5 text-xs text-ink-muted"><Lock className="h-3 w-3" aria-hidden="true" />{mapping.to.name} ({mapping.to.in}) comes from step {stepNumber(definition, mapping.from.step)}{outputs.current[mapping.from.step]?.[mapping.from.output] != null ? ' · ready' : ' · not available yet'}</p>
                    ))}
                    {request?.body !== undefined && (
                      <label className="block text-xs font-semibold">Request body (JSON)
                        <textarea value={stepValues.bodyJson || ''} onChange={(event) => setValue(step.id, 'bodyJson', event.target.value)} rows={Math.min(14, Math.max(4, String(stepValues.bodyJson || '').split('\n').length))} spellCheck={false} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs" />
                        <span className="font-normal text-ink-muted">Prefilled from the documented example. Replace placeholder values like &lt;string&gt;. Secret fields are masked in the preview.</span>
                      </label>
                    )}
                    {request && (
                      <div className="space-y-1">
                        <CodeBlock title={`Request preview${env ? ` · ${env.name}` : ''}`} value={previewRequest(request, { secretHeaders: inputs.filter(isSecretInput).map((input) => input.name) })} />
                        {request.missing.length > 0 && <p className="text-xs text-amber-800 dark:text-amber-200">Missing: {request.missing.join(', ')}</p>}
                        {request.errors.map((error) => <p key={error} className="text-xs text-red-700">{error}</p>)}
                      </div>
                    )}
                    {tokenExpired && <p className="text-xs text-amber-800 dark:text-amber-200">The token expired. Get a new token before sending this request.</p>}
                    <label className="flex items-start gap-2 text-xs">
                      <input type="checkbox" checked={Boolean(approved[step.id])} onChange={(event) => setApproved((current) => ({ ...current, [step.id]: event.target.checked }))} className="mt-0.5" />
                      <span>I approve sending this <span className="font-mono font-semibold">{stepOperation?.method}</span> request to <span className="font-semibold">{env?.name || 'the selected environment'}</span>.{!IDEMPOTENT.has(stepOperation?.method) && <span className="block text-amber-800 dark:text-amber-200">It may create or change data. It won't be retried automatically.</span>}</span>
                    </label>
                    <button type="button" disabled={!approved[step.id] || blocked || !env || running || tokenExpired} onClick={() => send(step, request)} className="inline-flex items-center gap-1.5 rounded-md bg-navy px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"><Send className="h-3.5 w-3.5" aria-hidden="true" />Send request</button>
                  </div>
                )}

                {result && (result.display !== undefined || result.error) && (
                  <div className="mt-2 space-y-2">
                    {result.error && <p className="flex items-start gap-1.5 text-xs text-red-700 dark:text-red-300"><CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />{result.error}</p>}
                    {!result.ok && result.status === 401 && needsToken && !stopped && <button type="button" onClick={renewToken} className="rounded-md border border-line px-2.5 py-1 text-xs font-semibold">Get a new token</button>}
                    {!result.ok && !stopped && IDEMPOTENT.has(result.method) && <p className="text-xs text-ink-muted">{result.method} is safe to repeat: approve the request again above to retry, or stop the workflow.</p>}
                    {result.display !== undefined && result.display !== null && <CodeBlock title={`Response${result.status ? ` · ${result.status}` : ''} (sensitive values redacted)`} value={result.display} />}
                    {result.ok && result.outputKeys?.length > 0 && step.role !== 'call' && <p className="flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />Captured for the next step: {result.outputKeys.join(', ')} (kept in memory only{result.expired ? '; expired and discarded' : ''})</p>}
                  </div>
                )}
              </li>
            )
          })}
        </ol>

        {done && (
          <section className="space-y-2 rounded-md bg-surface-muted px-4 py-3">
            <h3 className="flex items-center gap-2 font-semibold text-ink"><CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />Execution summary</h3>
            <ul className="space-y-0.5 text-xs">
              {steps.map((step, index) => <li key={step.id}>{index + 1}. {step.apiName} — {results[step.id]?.manual ? 'token provided' : `${results[step.id]?.status} in ${results[step.id]?.durationMs ?? '—'} ms`}</li>)}
            </ul>
            <p className="text-xs text-ink-muted">Tokens and credentials were cleared. Calls are recorded in usage with method, path, status and duration only.</p>
          </section>
        )}
      </div>
    </WorkflowDialog>
  )
}
