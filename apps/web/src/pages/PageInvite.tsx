import { useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { ApiError, useLogout, useMe } from '../api'
import { useAcceptPageInvite, usePageInvite } from '../pageAccessApi'
import { levelLabel } from '../lib/pageAccess'
import { Spinner } from '../components/Spinner'
import { authGate } from '../lib/authGate'
import { AuthWait } from '../components/AuthWait'
import { AUTH_PANEL, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { Button } from '../components/ui/Button'
import { Notice } from '../components/ui/Notice'
import { useT } from '../i18n'

// /invite/page/:token — an invitation to one page tree for an address without an account
// (docs/adr/1253-*). Signed-out visitors go to /login carrying next (sign up from there), then come
// back here; accepting makes them a guest of that page and opens it.
export function PageInvite() {
  const t = useT()
  const { token = '' } = useParams()
  const navigate = useNavigate()
  const me = useMe()
  const preview = usePageInvite(token, !!me.data)
  const accept = useAcceptPageInvite(token)
  const logout = useLogout()
  const [error, setError] = useState<string | null>(null)

  const gate = authGate(me)
  const here = `/invite/page/${token}`
  if (gate === 'login') return <Navigate to={`/login?next=${encodeURIComponent(here)}`} replace />
  if (gate !== 'ok' || !me.data) return <AuthWait me={me} />

  const submit = () => {
    setError(null)
    accept.mutate(undefined, {
      onSuccess: (r) => navigate(`/w/${r.workspaceId}/p/${r.pageId}`, { replace: true }),
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'INVITE_EMAIL_MISMATCH') setError(t('pageInvite.emailMismatch'))
        else setError(err instanceof ApiError ? err.message : t('pageInvite.failed'))
      },
    })
  }
  const switchAccount = () =>
    logout.mutate(undefined, {
      onSettled: () => navigate(`/login?next=${encodeURIComponent(here)}`, { replace: true }),
    })

  const inv = preview.data
  const home = () => navigate('/', { replace: true })
  return (
    <AuthScreen>
      {preview.isLoading ? (
        <div className={`${AUTH_PANEL} items-center`}>
          <Spinner size={24} />
        </div>
      ) : preview.isError || !inv ? (
        <AuthMessage title={t('pageInvite.invalid')} action={<Button onClick={home}>{t('verify.toHome')}</Button>}>
          {t('pageInvite.invalidHint')}
        </AuthMessage>
      ) : (
        <div className={`${AUTH_PANEL} text-center`}>
          <div className="flex flex-col gap-1.5">
            <h2 className="text-base font-semibold text-ink">{t('pageInvite.title')}</h2>
            <p className="text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
              {inv.invitedBy
                ? t('pageInvite.body', { inviter: inv.invitedBy, page: inv.pageTitle || t('common.untitled'), workspace: inv.workspaceName })
                : t('pageInvite.bodyNoInviter', { page: inv.pageTitle || t('common.untitled'), workspace: inv.workspaceName })}
            </p>
          </div>
          <div className="flex flex-col gap-1 text-xs leading-relaxed text-sub">
            <span>{t('pageInvite.level', { level: levelLabel(inv.level) })}</span>
            <span>{t('pageInvite.guestNote')}</span>
          </div>
          {!inv.emailMatches && (
            <div className="text-left">
              <Notice tone="warn">{t('pageInvite.emailMismatch')}</Notice>
            </div>
          )}
          {error && (
            <div className="text-left">
              <Notice tone="danger">{error}</Notice>
            </div>
          )}
          {inv.emailMatches ? (
            <div className="flex gap-2">
              <Button className="flex-1" onClick={home}>
                {t('common.cancel')}
              </Button>
              <Button className="flex-1" variant="primary" busy={accept.isPending} onClick={submit}>
                {t('pageInvite.accept')}
              </Button>
            </div>
          ) : (
            <Button onClick={switchAccount} busy={logout.isPending}>
              {t('pageInvite.signOut')}
            </Button>
          )}
        </div>
      )}
    </AuthScreen>
  )
}
