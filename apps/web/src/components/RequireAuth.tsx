import type { ReactNode } from 'react'
import { Navigate } from 'react-router'
import { useMe } from '../api'
import { authGate } from '../lib/authGate'
import { lastAccount, type LoginState } from '../lib/trial'
import { AuthWait } from './AuthWait'

// Redirects to /login when the server says there is no session (401). While that is not known
// (first answer, request limit, server error, no connection) it waits: docs/adr/2615-*.
export function RequireAuth({ children }: { children: ReactNode }) {
  const me = useMe()
  const gate = authGate(me)

  // a page of the app was asked for: the fields, not the trial button (unless what ended here was a trial account)
  if (gate === 'login') return <Navigate to="/login" state={{ form: lastAccount() === 'trial' ? undefined : true } satisfies LoginState} replace />
  if (gate !== 'ok') return <AuthWait me={me} />
  return <>{children}</>
}
