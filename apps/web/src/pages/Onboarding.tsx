import { useState } from 'react'
import { useNavigate } from 'react-router'
import {
  createWorkspaceSchema,
  joinWorkspaceSchema,
} from '@inkling/shared'
import {
  ApiError,
  useCreateWorkspace,
  useJoinWorkspace,
  useLogout,
  useNotifications,
  useWorkspaceRestoreDays,
} from '../api'
import { AUTH_PANEL, AuthScreen } from '../components/auth/AuthScreen'
import { Button } from '../components/ui/Button'
import { Field, Input } from '../components/ui/Field'
import { DeletedWorkspacesList } from '../components/WorkspaceDanger'
import { useT } from '../i18n'

// With zero workspaces: create or join the first one.
export function Onboarding() {
  const t = useT()
  const navigate = useNavigate()
  const logout = useLogout()

  const create = useCreateWorkspace()
  const join = useJoinWorkspace()

  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [codeError, setCodeError] = useState<string | null>(null)

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault()
    setNameError(null)
    const parsed = createWorkspaceSchema.safeParse({ name })
    if (!parsed.success) {
      setNameError(t('onboarding.nameRequired'))
      return
    }
    create.mutate(parsed.data, {
      onSuccess: (ws) => navigate(`/w/${ws.id}`, { replace: true }),
      onError: (err) =>
        setNameError(err instanceof ApiError ? err.message : t('onboarding.createFailed')),
    })
  }

  const submitJoin = (e: React.FormEvent) => {
    e.preventDefault()
    setCodeError(null)
    const parsed = joinWorkspaceSchema.safeParse({ inviteCode: code })
    if (!parsed.success) {
      setCodeError(t('onboarding.codeRequired'))
      return
    }
    join.mutate(parsed.data, {
      onSuccess: (ws) => navigate(`/w/${ws.id}`, { replace: true }),
      onError: (err) => {
        if (err instanceof ApiError && err.code === 'INVALID_CODE') {
          setCodeError(t('onboarding.invalidCode'))
        } else {
          setCodeError(err instanceof ApiError ? err.message : t('join.failed'))
        }
      },
    })
  }

  return (
    <AuthScreen
      width="lg"
      title={t('onboarding.title')}
      sub={t('onboarding.subtitle')}
      below={
        <div className="mt-6 flex flex-col items-center gap-6">
          {/* Owners who deleted their last workspace can bring it back from here (docs/adr/0910-*). */}
          <DeletedWorkspacesList compact />
          <DeletedForYou />
          <Button variant="quiet" onClick={() => logout.mutate(undefined, { onSuccess: () => navigate('/login') })}>
            {t('onboarding.logout')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <form onSubmit={submitCreate} className={AUTH_PANEL}>
          <h2 className="text-base font-semibold text-ink">{t('onboarding.createTitle')}</h2>
          <Field label={t('onboarding.namePlaceholder')} error={nameError}>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Button type="submit" variant="primary" busy={create.isPending} className="mt-auto">
            {t('common.create')}
          </Button>
        </form>

        <form onSubmit={submitJoin} className={AUTH_PANEL}>
          <h2 className="text-base font-semibold text-ink">{t('onboarding.joinTitle')}</h2>
          <Field label={t('onboarding.codePlaceholder')} error={codeError}>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              autoComplete="off"
              spellCheck={false}
              className="uppercase tracking-wider"
            />
          </Field>
          <Button type="submit" busy={join.isPending} className="mt-auto">
            {t('join.submit')}
          </Button>
        </form>
      </div>
    </AuthScreen>
  )
}

/**
 * Members whose last workspace was deleted by its owner land here, where there is no bell: the same
 * line the bell has, so they know what happened and whom to ask (docs/adr/2810-*).
 */
function DeletedForYou() {
  const t = useT()
  const days = useWorkspaceRestoreDays()
  const notices = (useNotifications().data?.notifications ?? []).filter((n) => n.type === 'workspace_deleted').slice(0, 5)
  if (notices.length === 0) return null
  return (
    <ul className="flex w-full max-w-2xl flex-col gap-1 text-sm text-sub" data-testid="deleted-for-you">
      {notices.map((n) => (
        <li key={n.id}>
          {t('notifications.workspaceDeleted', {
            actor: n.actorName ?? t('notifications.someone'),
            workspace: n.workspaceName ?? t('notifications.workspaceFallback'),
            days,
          })}
        </li>
      ))}
    </ul>
  )
}
