import { useState } from 'react'
import { ApiError, useAuthMode, useMe, useResendVerification } from '../api'
import { WarningIcon, XIcon } from './Icons'
import { Button, IconButton } from './ui/Button'
import { useT } from '../i18n'

// Unverified-email warning banner — only for a local account not yet verified, on a server with mail on.
// (In the default mode with REQUIRE_EMAIL_VERIFICATION off, sign-in works and only this banner shows.)
export function EmailVerifyBanner() {
  const t = useT()
  const me = useMe()
  const mode = useAuthMode()
  const resend = useResendVerification()
  const [hidden, setHidden] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  if (hidden || !mode.data?.mailEnabled) return null
  if (!me.data || me.data.origin !== 'local' || me.data.emailVerified !== false) return null

  const send = () => {
    setMsg(null)
    resend.mutate(undefined, {
      onSuccess: (r) =>
        setMsg(
          r.alreadyVerified
            ? t('emailVerify.already')
            : t('emailVerify.sent', { email: me.data?.email ?? '' }),
        ),
      onError: (err) => setMsg(err instanceof ApiError ? err.message : t('auth.mailFailed')),
    })
  }

  return (
    <div role="status" data-tone="warn" className="nd-notice shrink-0 flex-wrap items-center! gap-x-2! gap-y-0! rounded-none! py-1! pl-4! pr-2!">
      <WarningIcon size={16} className="mt-0!" />
      <span className="text-[0.8125rem] leading-5">{t('emailVerify.message')}</span>
      <Button size="sm" onClick={send} busy={resend.isPending}>
        {t('login.resendVerify')}
      </Button>
      {msg && <span className="text-xs text-sub">{msg}</span>}
      <span className="ml-auto">
        <IconButton label={t('emailVerify.dismiss')} onClick={() => setHidden(true)}>
          <XIcon size={16} />
        </IconButton>
      </span>
    </div>
  )
}
