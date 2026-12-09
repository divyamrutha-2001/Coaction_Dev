// Sign-in gate for the password and non-prod demo modes. Okta and local dev modes pass straight through.
import { useEffect, useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { LoaderCircle, LockKeyhole } from 'lucide-react'
import { api } from '../api/client.js'
import logo from '../../Coaction_Developer_Workbench_Transparent.png'

export default function AuthGate({ children }) {
  const queryClient = useQueryClient()
  const config = useQuery({ queryKey: ['authConfig'], queryFn: api.authConfig, staleTime: Infinity, retry: 1 })
  const mode = config.data?.mode
  const passwordMode = mode === 'password' || (mode === 'demo' && !config.data?.showcase)
  const me = useQuery({ queryKey: ['me'], queryFn: api.me, retry: false, enabled: passwordMode })
  const [changing, setChanging] = useState(false)

  useEffect(() => {
    const signedOut = () => queryClient.invalidateQueries({ queryKey: ['me'] })
    const changePassword = () => setChanging(true)
    window.addEventListener('workbench:signed-out', signedOut)
    window.addEventListener('workbench:change-password', changePassword)
    return () => {
      window.removeEventListener('workbench:signed-out', signedOut)
      window.removeEventListener('workbench:change-password', changePassword)
    }
  }, [queryClient])

  if (config.isPending) return <Busy />
  if (!passwordMode) return children
  if (me.isPending) return <Busy />
  const minLength = config.data.passwordMinLength || 12
  if (me.isError) return <SignIn demo={mode === 'demo'} />
  const forced = Boolean(me.data?.user?.mustChangePassword)
  if (forced || changing) return <ChangePassword forced={forced} minLength={minLength} email={me.data?.user?.email} onCancel={() => setChanging(false)} />
  return children
}

function Busy() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-page text-sm font-semibold text-ink-muted" role="status" aria-live="polite">
      <LoaderCircle className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> Loading
    </div>
  )
}

function Card({ title, description, children }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-page px-4 py-10 text-ink">
      <section className="w-full max-w-sm rounded-xl border border-line bg-surface p-6 shadow-[0_18px_40px_rgba(15,23,42,0.08)]">
        <img src={logo} alt="Coaction Developer Workbench" className="mx-auto mb-5 h-12 w-auto" />
        <h1 className="flex items-center gap-2 text-lg font-black"><LockKeyhole className="h-4 w-4" aria-hidden="true" />{title}</h1>
        {description && <p className="mt-1 text-sm text-ink-muted">{description}</p>}
        <div className="mt-5">{children}</div>
      </section>
    </main>
  )
}

function Field({ label, ...props }) {
  const id = useId()
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-xs font-bold uppercase tracking-wide text-ink-muted">{label}</label>
      <input id={id} required className="h-10 rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-navy focus:ring-2 focus:ring-navy/20" {...props} />
    </div>
  )
}

function Submit({ busy, children }) {
  return (
    <button type="submit" disabled={busy} className="inline-flex h-10 items-center justify-center gap-2 rounded-md bg-navy px-4 text-sm font-semibold text-white transition disabled:opacity-60">
      {busy && <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  )
}

function Problem({ message }) {
  return message ? <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200">{message}</p> : null
}

function SignIn({ demo }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await (demo ? api.demoLogin : api.passwordLogin)(email.trim(), password)
      // A full load starts every page from the new identity.
      window.location.reload()
    } catch (err) {
      setError(err.message || 'Unable to sign in.')
      setPassword('')
      setBusy(false)
    }
  }

  return (
    <Card title={demo ? 'Demo sign-in' : 'Sign in'} description={demo ? 'Non-production demo. Authorized demo administrators only.' : 'Use the email and password issued by a Workbench administrator.'}>
      <form onSubmit={submit} className="grid gap-4">
        <Field label="Email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} autoFocus />
        <Field label="Password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} maxLength={128} />
        <Problem message={error} />
        <Submit busy={busy}>Sign in</Submit>
      </form>
      <p className="mt-4 text-xs text-ink-muted">{demo ? 'Demo access is issued by the Workbench team. Sessions end after a few hours.' : 'Temporary non-production sign-in. Forgotten or locked out? Ask a Workbench administrator to reset your password.'}</p>
    </Card>
  )
}

function ChangePassword({ forced, minLength, email, onCancel }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (next.length < minLength) return setError(`New password must be at least ${minLength} characters.`)
    if (next !== confirm) return setError('New passwords do not match.')
    setBusy(true)
    setError('')
    try {
      await api.changePassword(current, next)
      window.location.reload()
    } catch (err) {
      setError(err.message || 'Unable to change the password.')
      setBusy(false)
    }
  }

  async function signOut() {
    await api.logout().catch(() => {})
    window.location.assign('/')
  }

  return (
    <Card
      title={forced ? 'Set a new password' : 'Change password'}
      description={forced ? `Signed in as ${email || 'you'}. Replace your temporary password before continuing.` : 'Other signed-in sessions will end.'}
    >
      <form onSubmit={submit} className="grid gap-4">
        <Field label="Current password" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} maxLength={128} autoFocus />
        <Field label="New password" type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} minLength={minLength} maxLength={128} />
        <Field label="Confirm new password" type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} maxLength={128} />
        <p className="text-xs text-ink-muted">At least {minLength} characters, mixing three of: lowercase, uppercase, numbers, symbols.</p>
        <Problem message={error} />
        <Submit busy={busy}>Save password</Submit>
        {forced ? (
          <button type="button" onClick={signOut} className="text-sm font-semibold text-ink-muted hover:text-ink">Sign out</button>
        ) : (
          <button type="button" onClick={onCancel} className="text-sm font-semibold text-ink-muted hover:text-ink">Cancel</button>
        )}
      </form>
    </Card>
  )
}
