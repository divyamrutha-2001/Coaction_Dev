import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import { ThemeProvider } from 'next-themes'
import App from './App.jsx'
import AuthGate from './components/AuthGate.jsx'
import { api } from './api/client.js'
import { getToken, setToken } from './lib/auth/token.js'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, staleTime: 60 * 1000 } },
})

// Development only: ?persona=admin|employee|external&org=<organization id> signs in as a test persona; default is admin.
async function devSession() {
  if (!import.meta.env.DEV) return
  const params = new URLSearchParams(window.location.search)
  const persona = params.get('persona')
  if (!persona && getToken()) return
  try {
    await api.devPersona(persona || 'admin', params.get('org') || undefined)
  } catch {
    /* persona switching unavailable on this backend */
  }
  if (persona) {
    params.delete('persona')
    params.delete('org')
    window.history.replaceState({}, '', window.location.pathname + (params.toString() ? `?${params}` : '') + window.location.hash)
  }
}

// Take the session token Okta's callback hands back before any API call fires, then clean the URL.
function captureReturnedToken() {
  const params = new URLSearchParams(window.location.search)
  if (!params.has('token')) return
  setToken(params.get('token'), params.get('id_token'))
  params.delete('token')
  params.delete('id_token')
  window.history.replaceState({}, '', window.location.pathname + (params.toString() ? `?${params}` : '') + window.location.hash)
}

// Deployed builds: a signed-out user goes to Okta when that is the mode; password mode shows the sign-in screen (AuthGate).
async function deployedSession() {
  if (getToken()) return
  let config
  try {
    config = await api.authConfig()
  } catch {
    return
  }
  if (config?.mode !== 'okta' || !config.loginUrl) return
  window.location.assign(config.loginUrl)
  // Hold rendering while the browser leaves for Okta.
  await new Promise(() => {})
}

captureReturnedToken()
const sessionReady = import.meta.env.DEV ? devSession() : deployedSession()

sessionReady.finally(() => ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
        <BrowserRouter>
          <AuthGate>
            <App />
          </AuthGate>
        </BrowserRouter>
      </ThemeProvider>
    </QueryClientProvider>
  </React.StrictMode>,
))
