import { useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router'
import { ApiError, useMe, useVerifyEmail } from '../api'
import { Spinner } from '../components/Spinner'
import { AUTH_PANEL, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { buttonClass } from '../components/ui/Button'
import { useT } from '../i18n'

// /verify?token= — the link in the verification email. Sends the confirm request once on open.
export function VerifyEmail() {
  const t = useT()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const verify = useVerifyEmail()
  const me = useMe()
  const sent = useRef(false)

  useEffect(() => {
    if (sent.current || !token) return
    sent.current = true
    verify.mutate(token)
  }, [token, verify])

  const failed = !token || verify.isError
  const message = !token
    ? t('verify.noToken')
    : verify.error instanceof ApiError
      ? verify.error.message
      : t('verify.failed')

  const on = (
    <Link to={me.data ? '/' : '/login'} className={buttonClass(verify.isSuccess ? 'primary' : 'default')}>
      {me.data ? t('verify.toHome') : t('auth.toLogin')}
    </Link>
  )
  return (
    <AuthScreen>
      {verify.isSuccess ? (
        <AuthMessage title={t('verify.doneTitle')} action={on}>
          {t('verify.done', { email: verify.data.email })}
        </AuthMessage>
      ) : failed ? (
        <AuthMessage title={t('verify.failedTitle')} action={on}>
          <p>{message}</p>
          <p className="mt-1">{t('verify.resendHint')}</p>
        </AuthMessage>
      ) : (
        <div className={`${AUTH_PANEL} items-center`}>
          <Spinner size={20} />
        </div>
      )}
    </AuthScreen>
  )
}
