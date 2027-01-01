import { useState } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { registerSchema } from '@inkling/shared'
import { ApiError, useAuthMode, useMe, useRegister } from '../api'
import { authGate } from '../lib/authGate'
import { safeNext } from '../lib/nav'
import { FullScreenSpinner } from '../components/Spinner'
import { AUTH_LINE, AUTH_LINK, AUTH_PANEL, AuthLinks, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { Button, buttonClass } from '../components/ui/Button'
import { Field, Input } from '../components/ui/Field'
import { Notice } from '../components/ui/Notice'
import { SignupAgreementLine, SignupConsent, useSignupSubmitKey, type SignupConsentState } from '../components/legal/SignupConsent'
import { BotCheckField, SignupFullNotice, signupBody, useSignupShownAt } from '../components/account/SignupExtras'
import { restrictedSignup, SetupOnlyNotice } from '../components/SetupOnlyNotice'
import { useT } from '../i18n'
import { TrialFullLine, TrialLink } from '../components/auth/TrialEnter'
import type { LoginState } from '../lib/trial'

export function Register() {
  const t = useT()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const next = safeNext(params.get('next'))
  const me = useMe()
  const register = useRegister()
  const mode = useAuthMode()
  // First-admin setup (/setup?code=…, docs/adr/2160-*): the code from the server log replaces the
  // signup key for the server's first account, which becomes its admin.
  const setupMode = useLocation().pathname === '/setup'
  const [setupCode, setSetupCode] = useState(params.get('code') ?? '')

  const [email, setEmail] = useState('')
  // LOGIN_ID_MODE=username: a sign-in ID instead of the email (docs/adr/2512-*)
  const [loginId, setLoginId] = useState('')
  const [website, setWebsite] = useState('')
  const shownAt = useSignupShownAt()
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  // Coming from an invite email / signup link (/register?key=) pre-fills the key
  const [signupKey, setSignupKey] = useState(params.get('key') ?? '')
  const [sentTo, setSentTo] = useState<{ email: string; mailSent: boolean } | null>(null)
  const [errors, setErrors] = useState<{
    email?: string
    loginId?: string
    name?: string
    password?: string
    signupKey?: string
  }>({})
  const [serverError, setServerError] = useState<string | null>(null)
  // Sign-up consent (restricted mode, LEGAL_DIR): ready unless the block asks for ticks.
  const [consent, setConsent] = useState<SignupConsentState>({ ready: true, consents: [] })
  // "Continue" while the one-line agreement shows under the button (docs/adr/2553-*)
  const submitKey = useSignupSubmitKey(setupMode ? 'setup.submit' : 'register.submit')

  // (not when /auth/me just said 401: the last person's data is still there, and home would send back here)
  if (authGate(me) === 'ok') return <Navigate to={next} replace />

  // Sign-up only creates Inkling's own accounts — unrelated to external accounts used for delegated sign-in.
  if (mode.isLoading) return <FullScreenSpinner />
  const keyRequired = !setupMode && (mode.data?.signupKeyRequired ?? false)
  const idMode = mode.data?.loginId === 'username'
  // Restricted sign-up on a server without its operator yet (contract §13, docs/adr/2527-*): the server
  // refuses every sign-up but the setup code's (SETUP_REQUIRED), so the form points at the setup link only.
  if (!setupMode && mode.data?.setupPending && restrictedSignup(mode.data)) return <SetupOnlyNotice next={next} />
  // SIGNUP_MAX_USERS reached: a notice instead of the form (the setup link still works)
  if (mode.data?.signupFull && !setupMode) return <SignupFullNotice next={next} />

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setErrors({})
    setServerError(null)

    if (keyRequired && !signupKey.trim()) {
      setErrors({ signupKey: t('register.signupKeyRequired') })
      return
    }
    if (setupMode && !setupCode.trim()) {
      setErrors({ signupKey: t('setup.codeRequired') })
      return
    }

    if (!consent.ready) return

    const parsed = (idMode ? registerSchema.omit({ email: true }) : registerSchema).safeParse({
      ...(idMode ? { loginId: loginId.trim() } : { email }),
      name,
      password,
      ...(setupMode
        ? { setupCode: setupCode.trim() || undefined }
        : { signupKey: signupKey.trim() || undefined }),
      // only when the consent block asked for them, so the body is unchanged otherwise
      ...(consent.legalVersion || consent.consents.length > 0 ? { consents: consent.consents } : {}),
      ...(consent.legalVersion ? { legalVersion: consent.legalVersion } : {}),
    })
    if (!parsed.success) {
      const next: {
        email?: string
        loginId?: string
        name?: string
        password?: string
        signupKey?: string
      } = {}
      for (const issue of parsed.error.issues) {
        const field = issue.path[0]
        if (field === 'email' && !next.email) next.email = t('auth.emailInvalid')
        if (field === 'loginId' && !next.loginId) next.loginId = t('errors.LOGIN_ID_INVALID')
        if (field === 'name' && !next.name) next.name = t('register.nameInvalid')
        if (field === 'password' && !next.password)
          next.password = t('auth.passwordTooShort')
        if ((field === 'signupKey' || field === 'setupCode') && !next.signupKey)
          next.signupKey = setupMode ? t('setup.invalidCode') : t('register.checkSignupKey')
      }
      setErrors(next)
      return
    }

    register.mutate(signupBody(parsed.data, { checks: !!mode.data?.signupChecks, shownAt, website }), {
      onSuccess: (r) => {
        // Email verification enforced — no session; show the "check your inbox" screen
        if (r.verificationRequired) setSentTo({ email: r.user.email, mailSent: r.mailSent !== false })
        else navigate(next, { replace: true })
      },
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') {
          setServerError(t('register.emailTaken'))
        } else if (err instanceof ApiError && (err.code === 'LOGIN_ID_INVALID' || err.code === 'LOGIN_ID_TAKEN')) {
          setErrors({ loginId: err.message })
        } else if (
          err instanceof ApiError &&
          (err.code === 'INVALID_SIGNUP_KEY' || err.code === 'SIGNUP_KEY_REQUIRED')
        ) {
          setErrors({ signupKey: t('register.invalidKey') })
        } else if (err instanceof ApiError && err.code === 'INVALID_SETUP_CODE') {
          setErrors({ signupKey: t('setup.invalidCode') })
        } else if (err instanceof ApiError && err.code === 'SETUP_CLOSED') {
          setServerError(t('setup.closed'))
        } else if (err instanceof ApiError && err.code === 'EMAIL_RESERVED') {
          setErrors({ email: t('register.emailReserved') })
        } else {
          setServerError(err instanceof ApiError ? err.message : t('register.failed'))
        }
      },
    })
  }

  const loginTo = `/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`

  if (sentTo) {
    return (
      <AuthScreen>
        <AuthMessage
          title={t('register.checkInbox')}
          action={
            <Link to={`/login?email=${encodeURIComponent(sentTo.email)}`} className={buttonClass('primary')}>
              {t('auth.toLogin')}
            </Link>
          }
        >
          {sentTo.mailSent ? t('register.mailSent', { email: sentTo.email }) : t('register.mailNotSent')}
        </AuthMessage>
      </AuthScreen>
    )
  }

  const codeField = (label: string, value: string, set: (v: string) => void, hint: string) => (
    <Field label={label} hint={hint} error={errors.signupKey}>
      <Input type="text" value={value} onChange={(e) => set(e.target.value)} autoComplete="off" spellCheck={false} className="font-mono" />
    </Field>
  )

  return (
    <AuthScreen
      title={setupMode ? t('setup.title') : t('register.title')}
      sub={setupMode ? t('setup.hint') : undefined}
      instance
      language
      below={
        <>
          {!setupMode && <TrialFullLine />}
          <AuthLinks>
            <p className={AUTH_LINE}>
              {t('register.haveAccount')}
              <Link to={loginTo} state={{ form: true } satisfies LoginState} className={AUTH_LINK}>
                {t('auth.signIn')}
              </Link>
            </p>
            {!setupMode && next === '/' && <TrialLink />}
          </AuthLinks>
        </>
      }
    >
      {/* our own checks below say what is wrong, in the language of the screen */}
      <form onSubmit={submit} className={AUTH_PANEL} noValidate>
        {/* The key first: without it nothing else on this form is of use. */}
        {keyRequired && codeField(t('register.signupKey'), signupKey, setSignupKey, t('register.signupKeyHint'))}
        {setupMode && codeField(t('setup.code'), setupCode, setSetupCode, t('setup.codeHint'))}
        {idMode ? (
          <Field label={t('accountLifecycle.loginId')} hint={t('accountLifecycle.loginIdHint')} error={errors.loginId}>
            <Input
              type="text"
              value={loginId}
              onChange={(e) => setLoginId(e.target.value)}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
            />
          </Field>
        ) : (
          <Field label={t('common.email')} error={errors.email}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          </Field>
        )}
        <Field
          label={idMode ? t('accountLifecycle.nickname') : t('common.name')}
          error={errors.name}
          hint={idMode ? t('accountLifecycle.noRealNames') : undefined}
        >
          <Input type="text" value={name} onChange={(e) => setName(e.target.value)} autoComplete={idMode ? 'nickname' : 'name'} />
        </Field>
        <Field label={t('common.password')} hint={t('register.passwordHint')} error={errors.password}>
          <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
        </Field>

        {mode.data?.signupChecks && <BotCheckField value={website} onChange={setWebsite} />}
        <SignupConsent onChange={setConsent} />
        {serverError && <Notice tone="danger">{serverError}</Notice>}
        <Button type="submit" variant="primary" busy={register.isPending} disabled={!consent.ready}>
          {t(submitKey)}
        </Button>
        <SignupAgreementLine />
      </form>
    </AuthScreen>
  )
}
