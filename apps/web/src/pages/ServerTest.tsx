import { useEffect, useRef } from 'react'
import { useMutation } from '@tanstack/react-query'
import { api } from '../api'
import { AUTH_PANEL, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { errMsg } from '../components/admin/adminParts'
import { Spinner } from '../components/Spinner'
import { useT, type TKey } from '../i18n'

// /server-test: where the button in a test mail and a trial sign-in end (docs/adr/3214-*). `#mail=<token>` is confirmed
// once on open, on whatever device it is; `#oidc=ok` or `#oidc=<code>` only says how it went. The administrator goes on
// in the window they came from.
export function ServerTest() {
  const t = useT()
  const params = useRef(new URLSearchParams(window.location.hash.slice(1))).current
  const token = params.get('mail')
  const oidc = params.get('oidc')
  const confirm = useMutation({ mutationFn: (value: string) => api('/api/server-test/confirm', { method: 'POST', body: JSON.stringify({ token: value }) }) })
  const { mutate } = confirm
  const sent = useRef(false)
  useEffect(() => {
    if (!token || sent.current) return
    sent.current = true
    mutate(token)
    // the token is used up: not left in the address
    window.history.replaceState(null, '', window.location.pathname)
  }, [token, mutate])

  const good = oidc === 'ok' || confirm.isSuccess
  const why = oidc ? t((/^[A-Z_]+$/.test(oidc) ? `serverSettings.test.${oidc}` : 'serverSettings.testFailed') as TKey) : token ? errMsg(confirm.error, t('serverSettings.testFailed')) : t('serverSettings.testFailed')
  if (token && !confirm.isSuccess && !confirm.isError) {
    return (
      <AuthScreen>
        <div className={`${AUTH_PANEL} items-center`}>
          <Spinner size={20} />
        </div>
      </AuthScreen>
    )
  }
  return (
    <AuthScreen testId="server-test">
      <AuthMessage title={t(good ? (oidc ? 'serverSettings.testPage.signedIn' : 'serverSettings.testPage.arrived') : 'serverSettings.testPage.failed')}>
        {!good && <p>{why}</p>}
        <p className={good ? '' : 'mt-1'}>{t(good ? 'serverSettings.testPage.back' : 'serverSettings.testPage.again')}</p>
      </AuthMessage>
    </AuthScreen>
  )
}
