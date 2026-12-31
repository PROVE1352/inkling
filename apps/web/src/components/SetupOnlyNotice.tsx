import { Link } from 'react-router'
import type { AuthModeDTO } from '@inkling/shared'
import { useT } from '../i18n'
import { AuthMessage, AuthScreen } from './auth/AuthScreen'
import { buttonClass } from './ui/Button'

/**
 * "Restricted sign-up" as the server decides it (contract §13): an account cap, a per-address cap, an
 * account lifetime or sign-in IDs. Read from fields /auth/mode already sends for those settings
 * (`signupChecks` is there exactly when one of the two caps is), so no field was added for it.
 */
export function restrictedSignup(mode: Pick<AuthModeDTO, 'loginId' | 'signupChecks' | 'accountLifetimeDays'>): boolean {
  return mode.loginId === 'username' || mode.signupChecks === true || mode.accountLifetimeDays !== undefined
}

/**
 * The sign-up screen of a restricted server whose operator account does not exist yet
 * (docs/adr/2527-*): every sign-up but the setup code's is refused (SETUP_REQUIRED), so instead of the
 * form it says where the setup link is. /setup?code=… still shows the form.
 */
export function SetupOnlyNotice({ next }: { next: string }) {
  const t = useT()
  return (
    <AuthScreen instance language testId="setup-only">
      <AuthMessage
        title={t('setup.restrictedTitle')}
        action={
          <Link to={`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} className={buttonClass()}>
            {t('auth.toLogin')}
          </Link>
        }
      >
        {t('setup.restrictedBody')}
      </AuthMessage>
    </AuthScreen>
  )
}
