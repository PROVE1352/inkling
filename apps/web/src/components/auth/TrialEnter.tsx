import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { UserDTO } from '@inkling/shared'
import { api, ApiError, qk, signedIn, useAuthMode } from '../../api'
import { getLocale, LOCALES, setLocaleChoice, tMaybe, useT } from '../../i18n'
import { LOCALE_NAMES } from '../../i18n/names'
import { trialDelayMs, trialErrorKey, trialFormMs, trialTime, type LoginState } from '../../lib/trial'
import { useSignupShownAt } from '../account/SignupExtras'
import { SignupAgreementLine } from '../legal/SignupConsent'
import { Button } from '../ui/Button'
import { Notice } from '../ui/Notice'
import { AUTH_LINE, AUTH_LINK, AuthScreen } from './AuthScreen'

interface TrialResult {
  user: UserDTO
  workspaceId: string
}

/**
 * The sign-in screen for somebody new on a server with trial accounts (TRIAL_ACCOUNTS, docs/adr/2555-*, 3260-*): one button, what pressing it means,
 * and the ways to an account of one's own, which open the fields. `Login` decides when (lib/trial `opensForm`) and only draws it while the button
 * can be pressed. A press before the screen has been up 2 s waits for the rest before sending (the server's bot check), then lands on the first
 * screen of the new workspace. With documents but no tick boxes the press agrees to them, and the version shown is sent.
 */
export function TrialEnter() {
  const t = useT()
  const mode = useAuthMode()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const shownAt = useSignupShownAt()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const trial = mode.data?.trial
  if (!trial) return null
  const life = trialTime(trial.hours)

  const start = async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    const wait = trialDelayMs(shownAt, Date.now())
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    try {
      const legalVersion = mode.data?.legal?.version
      const r = await api<TrialResult>('/api/auth/trial', {
        method: 'POST',
        body: JSON.stringify({ formMs: trialFormMs(shownAt, Date.now()), website: '', ...(legalVersion ? { legalVersion } : {}) }),
      })
      signedIn(qc, r.user)
      await qc.refetchQueries({ queryKey: qk.me }, { cancelRefetch: false })
      navigate(`/w/${r.workspaceId}`, { replace: true })
    } catch (err) {
      if (err instanceof ApiError) {
        const key = trialErrorKey(err.code)
        setError((key && tMaybe(key)) || err.message)
        // the seats or the terms changed since the screen loaded: show what the server says now
        if (err.code === 'TRIAL_FULL' || err.code === 'TRIAL_NEEDS_CONSENT' || err.code === 'SETUP_REQUIRED') {
          void qc.invalidateQueries({ queryKey: qk.authMode })
        }
      } else setError(t('login.failed'))
      setBusy(false)
    }
  }

  return (
    <AuthScreen
      instance
      below={
        <>
          <div className="mt-6 flex items-center justify-center gap-5 text-sm">
            {/* replace: a link to the address one is at would take its place in the history, and Back would leave the app */}
            <Link to="/login" replace={false} state={{ form: true } satisfies LoginState} className={WAY} data-testid="trial-sign-in">
              {t('auth.signIn')}
            </Link>
            {!mode.data?.signupFull && !mode.data?.signupKeyRequired && (
              <Link to="/register" className={WAY} data-testid="trial-sign-up">
                {t('register.submit')}
              </Link>
            )}
          </div>
          <div className="mt-8 flex justify-center">
            {LOCALES.filter((l) => l !== getLocale()).map((l) => (
              <button key={l} type="button" lang={l} onClick={() => setLocaleChoice(l)} className={`${WAY} text-sm text-sub!`}>
                {LOCALE_NAMES[l]}
              </button>
            ))}
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-testid="trial-enter">
        <Button variant="primary" busy={busy} onClick={() => void start()} className="min-h-12! w-full text-base!" data-testid="trial-button">
          {t('trial.button')}
        </Button>
        {error && <Notice tone="danger">{error}</Notice>}
        <div>
          <SignupAgreementLine />
          <p className="break-keep text-center text-xs leading-relaxed text-sub">{t('trial.hint', { time: t(life.key, { count: life.count }) })}</p>
        </div>
      </div>
    </AuthScreen>
  )
}

const WAY = 'inline-flex min-h-8 items-center font-medium text-ink hover:underline underline-offset-4 pointer-coarse:min-h-11 pointer-coarse:px-2'

/** Under the fields, for somebody who came to them from the button, or never saw it. */
export function TrialLink() {
  const t = useT()
  if (!useAuthMode().data?.trial?.available) return null
  return (
    <p className={AUTH_LINE}>
      <Link to="/login" replace={false} state={{ form: false } satisfies LoginState} className={AUTH_LINK} data-testid="trial-link">
        {t('trial.button')}
      </Link>
    </p>
  )
}

/** Under the fields: every trial seat is taken, so signing up is the way in. */
export function TrialFullLine() {
  const t = useT()
  const trial = useAuthMode().data?.trial
  if (!trial || trial.available || trial.reason !== 'full') return null
  return (
    <p className="mt-4 break-keep text-center text-sm text-sub" data-testid="trial-full">
      {t('trial.full')}
    </p>
  )
}
