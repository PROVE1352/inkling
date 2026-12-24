import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'
import { qk } from '../api'
import { useT } from '../i18n'
import { authGate, shouldRetryAuth, type AuthQuery } from '../lib/authGate'
import { FullScreenSpinner } from './Spinner'

// While it is not known whether someone is signed in (docs/adr/2615-*): a spinner for the first
// answer, then a notice with "Retry" while the query keeps asking by itself.
export function AuthWait({ me }: { me: AuthQuery }) {
  const t = useT()
  const qc = useQueryClient()
  if (authGate(me) !== 'unreachable') return <FullScreenSpinner />
  const reason = me.error ?? me.failureReason
  const busy = (reason as { status?: unknown } | null)?.status === 429
  return (
    <div role="alert" data-testid="auth-unreachable" className="flex h-full min-h-dvh w-full items-center justify-center bg-app px-6">
      <div className="max-w-md text-center">
        <p className="text-base font-medium text-ink">{t(busy ? 'authWait.busyTitle' : 'authWait.title')}</p>
        <p className="mt-2 text-sm text-sub">{t('authWait.body')}</p>
        <button
          type="button"
          // reset, not refetch: a query waiting for its next try ignores a refetch until the wait is over
          onClick={() => void qc.resetQueries({ queryKey: qk.me, exact: true })}
          className="mt-4 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:opacity-90"
        >
          {t('common.retry')}
        </button>
        {/* An answer that asking again will not change (another 4xx): leave a way out. */}
        {me.error && !shouldRetryAuth(me.error) ? (
          <p className="mt-3 text-sm">
            <Link to="/login" className="text-accent hover:underline">
              {t('authWait.toLogin')}
            </Link>
          </p>
        ) : null}
      </div>
    </div>
  )
}
