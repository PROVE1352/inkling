import { useState } from 'react'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Navigate, useNavigate, useParams } from 'react-router'
import {
  ApiError,
  useInvitePreview,
  useJoinWorkspace,
  useMe,
} from '../api'
import { Spinner } from '../components/Spinner'
import { authGate } from '../lib/authGate'
import { AuthWait } from '../components/AuthWait'
import { AUTH_PANEL, AuthMessage, AuthScreen } from '../components/auth/AuthScreen'
import { Button } from '../components/ui/Button'
import { Notice } from '../components/ui/Notice'
import { useT } from '../i18n'
import { connectAiPath } from '../onboarding/firstSteps'

// /join/:code — outside RequireAuth. Signed-out visitors go to /login carrying next.
export function JoinWorkspace() {
  const t = useT()
  const { code = '' } = useParams()
  const navigate = useNavigate()
  const me = useMe()
  const preview = useInvitePreview(me.data ? code : '')
  const join = useJoinWorkspace()
  const [error, setError] = useState<string | null>(null)

  const gate = authGate(me)
  // Attach next so sign-in returns to this link.
  if (gate === 'login') {
    return <Navigate to={`/login?next=${encodeURIComponent(`/join/${code}`)}`} replace />
  }
  if (gate !== 'ok') return <AuthWait me={me} />

  const submit = () => {
    setError(null)
    join.mutate(
      { inviteCode: code },
      {
        onSuccess: (ws) => navigate(ws.askAi ? connectAiPath(ws.id) : `/w/${ws.id}`, { replace: true }),
        onError: (err) => {
          if (err instanceof ApiError && err.code === 'INVALID_CODE') {
            setError(t('join.invalidLink'))
          } else {
            setError(err instanceof ApiError ? err.message : t('join.failed'))
          }
        },
      },
    )
  }

  const home = () => navigate('/', { replace: true })
  return (
    <AuthScreen>
      {preview.isLoading ? (
        <div className={`${AUTH_PANEL} items-center`}>
          <Spinner size={24} />
        </div>
      ) : preview.isError || !preview.data ? (
        <AuthMessage title={t('join.invalidLink')} action={<Button onClick={home}>{t('verify.toHome')}</Button>}>
          {t('join.invalidLinkHint')}
        </AuthMessage>
      ) : (
        <div className={`${AUTH_PANEL} items-center text-center`}>
          <WorkspaceAvatar name={preview.data.name} icon={preview.data.icon} size={48} />
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{preview.data.name}</h2>
            <p className="text-sm text-sub">{t('join.members', { count: preview.data.memberCount })}</p>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex w-full gap-2">
            <Button className="flex-1" onClick={home}>
              {t('common.cancel')}
            </Button>
            <Button className="flex-1" variant="primary" busy={join.isPending} onClick={submit}>
              {t('join.submit')}
            </Button>
          </div>
        </div>
      )}
    </AuthScreen>
  )
}
