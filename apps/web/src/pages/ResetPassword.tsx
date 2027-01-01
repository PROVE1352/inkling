import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { resetPasswordSchema } from '@inkling/shared'
import { ApiError, useAuthMode, useForgotPassword, useResetPassword, type DisconnectedLogin } from '../api'
import { AUTH_LINE, AUTH_LINK, AUTH_PANEL, AuthLinks, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { Button, buttonClass } from '../components/ui/Button'
import { Field, Input, Segmented } from '../components/ui/Field'
import { Notice } from '../components/ui/Notice'
import { useFeatureOff } from '../components/quota/features'
import type { LoginState } from '../lib/trial'
import { useT } from '../i18n'
import { delegatedDisplayName } from './Login'

// /reset — password reset.
//   "I have a code": email + reset code (issued by an admin / sent by email, or a single-use signup key) + new password.
//   "I don't have a code": ask the admin for a reset (a verified email gets the reset email right away).
// Arriving from the email link (/reset?email=&code=) pre-fills the fields.
export function ResetPassword() {
  const t = useT()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const mode = useAuthMode()
  const reset = useResetPassword()
  const forgot = useForgotPassword()

  const prefilledCode = params.get('code') ?? ''
  const [tab, setTab] = useState<'code' | 'request'>(
    params.get('mode') === 'request' && !prefilledCode ? 'request' : 'code',
  )
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [code, setCode] = useState(prefilledCode)
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [requested, setRequested] = useState(false)
  // Sign-in services the reset disconnected: said before going on to the sign-in screen (docs/adr/2845-*).
  const [disconnected, setDisconnected] = useState<DisconnectedLogin[] | null>(null)

  const resetOff = useFeatureOff('password-reset')
  const delegated = mode.data?.delegated ?? false
  const delegatedName = delegatedDisplayName(mode.data?.delegatedName)

  const toLogin = `/login?reset=1&email=${encodeURIComponent(email.trim())}`
  const submitReset = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (pw !== pw2) {
      setError(t('reset.mismatch'))
      return
    }
    const parsed = resetPasswordSchema.safeParse({ email, code, newPassword: pw })
    if (!parsed.success) {
      const f = parsed.error.issues[0]?.path[0]
      setError(
        f === 'newPassword'
          ? t('reset.newPasswordTooShort')
          : f === 'code'
            ? t('reset.codeRequired')
            : t('reset.emailRequired'),
      )
      return
    }
    reset.mutate(parsed.data, {
      onSuccess: (r) => {
        if (r.disconnected?.length) setDisconnected(r.disconnected)
        else navigate(toLogin, { replace: true })
      },
      onError: (err) =>
        setError(err instanceof ApiError ? err.message : t('reset.failed')),
    })
  }

  const submitRequest = (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    if (email.trim().length < 3) {
      setError(t('reset.emailRequired'))
      return
    }
    forgot.mutate(
      { email: email.trim(), note: note.trim() || undefined },
      {
        onSuccess: () => setRequested(true),
        onError: (err) =>
          setError(err instanceof ApiError ? err.message : t('reset.requestFailed')),
      },
    )
  }

  // DISABLED_FEATURES=password-reset (docs/adr/2507-*): the routes answer 404; a bookmark or an old
  // link to /reset says so instead of a form that cannot work.
  if (resetOff) {
    return (
      <AuthScreen testId="reset-off">
        <AuthMessage
          title={t('reset.title')}
          action={
            <Link to="/login" state={{ form: true } satisfies LoginState} className={buttonClass()}>
              {t('auth.toLogin')}
            </Link>
          }
        >
          {t('limits.featureOff')}
        </AuthMessage>
      </AuthScreen>
    )
  }

  if (disconnected) {
    return (
      <AuthScreen testId="reset-disconnected">
        <AuthMessage
          title={t('reset.doneTitle')}
          action={
            <Link to={toLogin} replace className={buttonClass('primary')}>
              {t('auth.toLogin')}
            </Link>
          }
        >
          <p className="text-ink">{t('reset.disconnected')}</p>
          <ul className="my-2 flex flex-col gap-1 rounded-md bg-hover px-3 py-2 text-ink">
            {disconnected.map((d) => (
              <li key={`${d.name}:${d.email}`}>{d.email ? `${d.name} · ${d.email}` : d.name}</li>
            ))}
          </ul>
          <p>{t('reset.disconnectedHint')}</p>
        </AuthMessage>
      </AuthScreen>
    )
  }

  if (requested) {
    return (
      <AuthScreen>
        <AuthMessage
          title={t('reset.requestedTitle')}
          action={
            <>
              <Button
                onClick={() => {
                  setRequested(false)
                  setTab('code')
                }}
              >
                {t('reset.enterCode')}
              </Button>
              <Link to="/login" state={{ form: true } satisfies LoginState} className={buttonClass('quiet')}>
                {t('auth.toLogin')}
              </Link>
            </>
          }
        >
          {mode.data?.mailEnabled && <p className="mb-1">{t('reset.requested')}</p>}
          <p>{mode.data?.mailEnabled ? t('reset.requestedMail') : t('reset.requestedNoMail')}</p>
        </AuthMessage>
      </AuthScreen>
    )
  }

  return (
    <AuthScreen
      title={t('reset.title')}
      below={
        <AuthLinks>
          <p className={AUTH_LINE}>
            <Link to="/login" state={{ form: true } satisfies LoginState} className={AUTH_LINK}>
              {t('auth.toLogin')}
            </Link>
          </p>
        </AuthLinks>
      }
    >
      <div className={AUTH_PANEL}>
        <Segmented
          label={t('reset.title')}
          value={tab}
          onChange={(v) => {
            setTab(v)
            setError(null)
          }}
          options={[
            { value: 'request', label: t('reset.tabRequest') },
            { value: 'code', label: t('reset.tabCode') },
          ]}
          className="*:flex-1"
        />
        {tab === 'code' ? (
          <form onSubmit={submitReset} className="flex flex-col gap-4">
            <Field label={t('common.email')}>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            </Field>
            <Field label={t('reset.code')} hint={t('reset.codeHint')}>
              <Input
                type="text"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="one-time-code"
                spellCheck={false}
                placeholder="XXXX-XXXX-XXXX-XXXX"
                className="font-mono"
              />
            </Field>
            <Field label={t('reset.newPassword')}>
              <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
            </Field>
            <Field label={t('reset.confirmPassword')}>
              <Input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
            </Field>
            {error && <Notice tone="danger">{error}</Notice>}
            <div className="flex flex-col gap-2">
              <Button type="submit" variant="primary" busy={reset.isPending}>
                {t('reset.submit')}
              </Button>
              <p className="text-center text-xs text-sub">{t('reset.signsOutEverywhere')}</p>
            </div>
          </form>
        ) : (
          <form onSubmit={submitRequest} className="flex flex-col gap-4">
            {/* before asking: who answers and how, which differs between a server with mail and one without */}
            {mode.data && <p className="text-sm leading-relaxed text-sub">{t(mode.data.mailEnabled ? 'reset.askMail' : 'reset.askAdmin')}</p>}
            <Field label={delegated ? t('auth.emailOrId', { name: delegatedName }) : t('common.email')}>
              <Input type="text" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" />
            </Field>
            <Field label={t('reset.note')} hint={<span className="block text-right tabular-nums">{note.length}/300</span>}>
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value.slice(0, 300))}
                rows={3}
                placeholder={t('reset.notePlaceholder')}
                className="nd-field w-full resize-none py-2!"
              />
            </Field>
            {error && <Notice tone="danger">{error}</Notice>}
            <Button type="submit" variant="primary" busy={forgot.isPending}>
              {t('reset.sendRequest')}
            </Button>
            {(mode.data?.signupKeyRequired || delegated) && (
              <div className="flex flex-col gap-1 text-xs leading-relaxed text-sub">
                {mode.data?.signupKeyRequired && <p>{t('reset.ownKeyHint')}</p>}
                {delegated && <p>{t('reset.delegatedHint', { name: delegatedName })}</p>}
              </div>
            )}
          </form>
        )}
      </div>
    </AuthScreen>
  )
}
