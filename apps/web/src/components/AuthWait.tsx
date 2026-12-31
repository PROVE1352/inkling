import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { qk } from '../api'
import { useT } from '../i18n'
import { authGate, shouldRetryAuth, type AuthQuery } from '../lib/authGate'
import { AuthMessage, AuthScreen } from './auth/AuthScreen'
import { FullScreenSpinner } from './Spinner'
import { Button, buttonClass } from './ui/Button'

// While it is not known whether someone is signed in (docs/adr/2615-*): a spinner for the first
// answer, then a notice with "Retry" while the query keeps asking by itself.
export function AuthWait({ me }: { me: AuthQuery }) {
  const t = useT()
  const qc = useQueryClient()
  if (authGate(me) !== 'unreachable') return <FullScreenSpinner />
  const reason = me.error ?? me.failureReason
  const busy = (reason as { status?: unknown } | null)?.status === 429
  return (
    <div role="alert" data-testid="auth-unreachable" className="h-full min-h-dvh w-full">
      <AuthScreen>
        <AuthMessage
          title={t(busy ? 'authWait.busyTitle' : 'authWait.title')}
          action={
            <>
              {/* reset, not refetch: a query waiting for its next try ignores a refetch until the wait is over */}
              <Button variant="primary" onClick={() => void qc.resetQueries({ queryKey: qk.me, exact: true })}>
                {t('common.retry')}
              </Button>
              {/* An answer that asking again will not change (another 4xx): leave a way out. */}
              {me.error && !shouldRetryAuth(me.error) ? (
                <Link to="/login" className={buttonClass('quiet')}>
                  {t('authWait.toLogin')}
                </Link>
              ) : null}
            </>
          }
        >
          {t('authWait.body')}
        </AuthMessage>
      </AuthScreen>
    </div>
  )
}
