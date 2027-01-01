import { useFeatureOff } from '../components/quota/features'
import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { loginSchema } from '@inkling/shared'
import { ApiError, useAuthMode, useLogin, useLoginTotp, useMe, useResendVerification } from '../api'
import { authGate } from '../lib/authGate'
import { safeNext } from '../lib/nav'
import { AUTH_LINE, AUTH_LINK, AUTH_PANEL, AuthLinks, AuthScreen } from '../components/auth/AuthScreen'
import { Button, buttonClass } from '../components/ui/Button'
import { Field, Input } from '../components/ui/Field'
import { Notice } from '../components/ui/Notice'
import { TrialEnter, TrialFullLine, TrialLink } from '../components/auth/TrialEnter'
import { lastAccount, opensForm, type LoginState } from '../lib/trial'
import { t as tr, tMaybe, useT } from '../i18n'
import { ArrowLeftIcon } from '../components/Icons'

/**
 * Display name of the delegated (external) sign-in service from /auth/mode. The server default is
 * 'External account' (older servers sent '외부 계정'); both, and an empty value, are shown in the
 * UI language. Anything else is the operator's configured name and is shown as-is.
 */
export function delegatedDisplayName(raw: string | null | undefined): string {
  const name = raw?.trim()
  if (!name || name === 'External account' || name === '외부 계정') return tr('auth.externalAccount')
  return name
}

/**
 * Message for `/login?oidc_error=CODE` (docs/adr/1160-*): the server sends a fixed code, never the
 * provider's own text.
 */
export function oidcErrorText(code: string, name: string): string {
  return tMaybe(`oidc.error.${code}`) ?? tr('oidc.error.unknown', { name })
}

/** "Sign in with <name>": a plain link, the server redirects to the provider (a fetch could not follow it). */
function OidcButton({ name, next }: { name: string; next: string }) {
  const t = useT()
  const href = `/api/auth/oidc/start${next !== '/' ? `?returnTo=${encodeURIComponent(next)}` : ''}`
  return (
    <>
      <p className="-my-1.5 text-center text-xs text-sub" aria-hidden>
        {t('login.or')}
      </p>
      <a
        href={href}
        data-testid="oidc-login"
        className={buttonClass()}
      >
        {t('login.oidc', { name })}
      </a>
    </>
  )
}

/** True once `waiting` has lasted long enough to go on without the answer. */
function useWaited(waiting: boolean): boolean {
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const timer = window.setTimeout(() => setWaited(true), 1_000)
    return () => window.clearTimeout(timer)
  }, [waiting])
  return waited
}

export function Login() {
  const t = useT()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const me = useMe()
  const login = useLogin()
  const mode = useAuthMode()
  // In delegated mode one field accepts either an Inkling email or an external account username.
  // The server checks Inkling's own accounts first and delegates to the external auth server only if none match.
  const delegated = mode.data?.delegated ?? false
  // LOGIN_ID_MODE=username: the field is the sign-in ID (docs/adr/2512-*)
  const idMode = mode.data?.loginId === 'username'
  const delegatedName = delegatedDisplayName(mode.data?.delegatedName)
  const resend = useResendVerification()
  const canReset = !useFeatureOff('password-reset')

  const [email, setEmail] = useState(params.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({})
  const oidcName = mode.data?.oidc?.name ?? null
  const oidcError = params.get('oidc_error')
  const [serverError, setServerError] = useState<string | null>(
    oidcError ? oidcErrorText(oidcError, mode.data?.oidc?.name ?? 'SSO') : null,
  )
  // Unverified account while email verification is enforced — show the resend button
  const [needsVerify, setNeedsVerify] = useState(false)
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null)
  const notice = params.get('reset') === '1' ? t('login.passwordChanged') : null
  // Two-step verification (docs/adr/1061-*): the password was right, the server wants a code.
  const loginTotp = useLoginTotp()
  const [challenge, setChallenge] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [useRecovery, setUseRecovery] = useState(false)
  // Where a trial is to be had, somebody new gets one button instead of the fields (docs/adr/3260-*).
  const at = useLocation()
  const [last] = useState(lastAccount)
  const wantsForm = opensForm({ params, hash: at.hash, state: at.state as LoginState | null, last })
  const waited = useWaited(mode.isPending && !wantsForm)
  // A slow answer does not take the fields away from somebody who is typing in them.
  const [typed, setTyped] = useState(false)
  if (!typed && (email || password)) setTyped(true)

  // After an OpenID Connect sign-in into an account with Inkling's own 2FA, the server sends the
  // challenge in the fragment (#totp=…; never sent to a server or put in a Referer). Take it and drop it.
  useEffect(() => {
    const m = /^#totp=([A-Za-z0-9_-]{20,200})$/.exec(window.location.hash)
    if (!m) return
    setChallenge(m[1])
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }, [])

  // Already signed in: go to next (e.g. an invite link) or home
  // (not when /auth/me just said 401: the last person's data is still there, and home would send back here)
  if (authGate(me) === 'ok') return <Navigate to={next} replace />

  if (!wantsForm && !challenge) {
    if (mode.data?.trial?.available && !typed) return <TrialEnter />
    // which of the two it is comes with the answer: the fields do not show and go away again
    if (mode.isPending && !waited) return null
  }

  const backToPassword = () => {
    setChallenge(null)
    setCode('')
    setUseRecovery(false)
    setPassword('')
  }

  const submitCode = (e: React.FormEvent) => {
    e.preventDefault()
    setServerError(null)
    if (!challenge) return
    if (!code.trim()) return setServerError(t('login.totpRequired'))
    loginTotp.mutate(
      { challenge, code: code.trim() },
      {
        onSuccess: () => navigate(next, { replace: true }),
        onError: (err) => {
          setCode('')
          if (err instanceof ApiError && err.code === 'TOTP_CHALLENGE_EXPIRED') {
            backToPassword()
          }
          setServerError(err instanceof ApiError ? err.message : t('login.failed'))
        },
      },
    )
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setErrors({})
    setServerError(null)
    setNeedsVerify(false)
    setVerifyMsg(null)

    const parsed = loginSchema.safeParse({ email, password })
    if (!parsed.success) {
      const next: { email?: string; password?: string } = {}
      for (const issue of parsed.error.issues) {
        const field = issue.path[0]
        if (field === 'email' && !next.email)
          next.email = idMode
            ? t('accountLifecycle.loginIdRequired')
            : delegated
              ? t('login.emailOrIdRequired', { name: delegatedName })
              : t('auth.emailInvalid')
        if (field === 'password' && !next.password)
          next.password = t('auth.passwordRequired')
      }
      setErrors(next)
      return
    }

    login.mutate(parsed.data, {
      onSuccess: (r) => {
        if ('totpRequired' in r) {
          setChallenge(r.challenge)
          setCode('')
          return
        }
        navigate(next, { replace: true })
      },
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'INVALID_CREDENTIALS') {
          setServerError(idMode ? t('accountLifecycle.invalidCredentials') : t('login.invalidCredentials'))
        } else if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
          setServerError(err.message)
          setNeedsVerify(true)
        } else {
          setServerError(err instanceof ApiError ? err.message : t('login.failed'))
        }
      },
    })
  }

  // Asking comes first: whoever forgot the password has no code yet (/reset still opens on the code).
  const resetTo = `/reset?mode=request${email.includes('@') ? `&email=${encodeURIComponent(email.trim())}` : ''}`

  return (
    <AuthScreen
      sub={challenge ? undefined : t('intro.tagline')}
      instance
      language
      below={
        <>
          {!challenge && <TrialFullLine />}
          <AuthLinks>
            {canReset && !challenge && (
              <p className={AUTH_LINE}>
                <Link to={resetTo} className={AUTH_LINK}>
                  {t('login.forgot')}
                </Link>
              </p>
            )}
            {!challenge && (
              <p className={AUTH_LINE}>
                {t('login.noAccount')}
                <Link to={`/register${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} className={AUTH_LINK}>
                  {mode.data?.signupKeyRequired ? t('login.registerWithKey') : t('login.register')}
                </Link>
              </p>
            )}
            {!challenge && next === '/' && <TrialLink />}
            {mode.data?.setupPending && <p className="mt-2 text-xs leading-relaxed">{t('setup.loginHint')}</p>}
          </AuthLinks>
        </>
      }
    >
      {challenge ? (
        <form onSubmit={submitCode} className={AUTH_PANEL} data-testid="totp-step">
          <div>
            <h2 className="text-base font-semibold text-ink">{t('login.totpTitle')}</h2>
            {!useRecovery && <p className="mt-1 text-sm leading-relaxed text-sub">{t('login.totpDesc')}</p>}
          </div>
          <Field label={useRecovery ? t('twofa.recoveryTitle') : t('twofa.codeLabel')} error={serverError}>
            <Input
              key={useRecovery ? 'recovery' : 'app'}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoFocus
              autoComplete="one-time-code"
              inputMode={useRecovery ? 'text' : 'numeric'}
              maxLength={useRecovery ? 11 : 6}
              placeholder={useRecovery ? 'XXXXX-XXXXX' : '123456'}
              className={`text-center font-mono text-base! ${useRecovery ? 'tracking-[0.15em]' : 'tracking-[0.3em]'}`}
            />
          </Field>
          <Button type="submit" variant="primary" busy={loginTotp.isPending}>
            {t('login.totpVerify')}
          </Button>
          <div className="-mx-2 -mb-2 flex flex-wrap items-center justify-between gap-1">
            <Button variant="quiet" onClick={backToPassword} icon={<ArrowLeftIcon size={14} />}>
              {t('login.totpBack')}
            </Button>
            <Button
              variant="quiet"
              onClick={() => {
                setUseRecovery((v) => !v)
                setCode('')
                setServerError(null)
              }}
            >
              {useRecovery ? t('login.totpUseApp') : t('login.totpUseRecovery')}
            </Button>
          </div>
        </form>
      ) : (
        <form onSubmit={submit} className={AUTH_PANEL}>
          {params.get('deleted') === '1' && <Notice>{t('accountLifecycle.deletedNotice')}</Notice>}
          {notice && !serverError && <Notice>{notice}</Notice>}
          {serverError && (
            <Notice tone={needsVerify ? 'warn' : 'danger'}>
              {serverError}
              {needsVerify && (
                <span className="mt-2 flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    busy={resend.isPending}
                    onClick={() =>
                      resend.mutate(
                        { email: email.trim(), password },
                        {
                          onSuccess: (r) => setVerifyMsg(r.alreadyVerified ? t('login.alreadyVerified') : t('login.verifyResent')),
                          onError: (err) => setVerifyMsg(err instanceof ApiError ? err.message : t('auth.mailFailed')),
                        },
                      )
                    }
                  >
                    {t('login.resendVerify')}
                  </Button>
                  {verifyMsg && <span className="text-xs text-sub">{verifyMsg}</span>}
                </span>
              )}
            </Notice>
          )}
          <Field
            label={idMode ? t('accountLifecycle.loginId') : delegated ? t('auth.emailOrId', { name: delegatedName }) : t('common.email')}
            error={errors.email}
          >
            <Input
              type={delegated || idMode ? 'text' : 'email'}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete={delegated || idMode ? 'username' : 'email'}
              {...(idMode ? { autoCapitalize: 'none', spellCheck: false } : {})}
            />
          </Field>
          <Field label={t('common.password')} error={errors.password}>
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </Field>
          <Button type="submit" variant="primary" busy={login.isPending}>
            {t('auth.signIn')}
          </Button>
          {oidcName && <OidcButton name={oidcName} next={next} />}
        </form>
      )}
    </AuthScreen>
  )
}
