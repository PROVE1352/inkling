import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { WorkspaceDTO } from '@inkling/shared'
import { qk, TWO_FACTOR_REQUIRED_EVENT, useTwoFactorState, useWorkspaces } from '../api'
import { fmtDate, useT } from '../i18n'
import { AUTH_LINE, AUTH_LINK, AuthLinks, AuthScreen } from './auth/AuthScreen'
import { LockIcon, XIcon } from './Icons'
import { Button, buttonClass, IconButton } from './ui/Button'
import { TwoFactorSettings } from './TwoFactorSettings'
import { WorkspaceAvatar } from './WorkspaceAvatar'

// Workspace policy "require two-step verification" (docs/adr/1112-*): the banner during the grace
// period and the setup screen once the workspace refuses requests. Both are driven by
// WorkspaceDTO.twoFactor from the workspace list, which the server always answers.

/** Refetch the workspace list when any request answers 403 TWO_FACTOR_REQUIRED (grace ran out while open). */
export function useTwoFactorRequiredListener(): void {
  const qc = useQueryClient()
  useEffect(() => {
    const on = () => void qc.invalidateQueries({ queryKey: qk.workspaces })
    window.addEventListener(TWO_FACTOR_REQUIRED_EVENT, on)
    return () => window.removeEventListener(TWO_FACTOR_REQUIRED_EVENT, on)
  }, [qc])
}

export function useWorkspaceTwoFactor(wsId: string): { ws: WorkspaceDTO | undefined; state: string } {
  const workspaces = useWorkspaces()
  const ws = workspaces.data?.find((w) => w.id === wsId)
  return { ws, state: ws?.twoFactor?.state ?? 'off' }
}

/** Thin banner above the page during the grace period. Dismissable for this visit. */
export function TwoFactorBanner({ wsId }: { wsId: string }) {
  const t = useT()
  const { ws, state } = useWorkspaceTwoFactor(wsId)
  const [hidden, setHidden] = useState<string | null>(null)
  if (state !== 'grace' || !ws?.twoFactor?.deadline || hidden === wsId) return null
  return (
    // pr-14 keeps the dismiss button clear of the fixed notification bell (top right)
    <div role="status" data-tone="warn" className="nd-notice shrink-0 flex-wrap items-center! gap-x-2! gap-y-0! rounded-none! py-1! pl-4! pr-14!">
      <LockIcon size={16} className="mt-0!" />
      <span className="text-[0.8125rem] leading-5">{t('wsTwoFactor.banner', { name: ws.name, date: fmtDate(ws.twoFactor.deadline) })}</span>
      <Link to={`/w/${wsId}/settings#security`} className={buttonClass('default', 'sm')}>
        {t('wsTwoFactor.bannerAction')}
      </Link>
      <span className="ml-auto">
        <IconButton label={t('emailVerify.dismiss')} onClick={() => setHidden(wsId)}>
          <XIcon size={16} />
        </IconButton>
      </span>
    </div>
  )
}

/**
 * Full-screen stand-in for the workspace once its requirement blocks the caller. Renders from the
 * workspace list and the account's own 2FA routes only (no workspace request would succeed), and
 * embeds the regular setup so the person never has to leave.
 */
export function TwoFactorGate({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const qc = useQueryClient()
  const state = useTwoFactorState()
  const workspaces = useWorkspaces()
  const others = (workspaces.data ?? []).filter((w) => w.id !== ws.id && w.twoFactor?.state !== 'blocked')
  return (
    <div className="h-full overflow-y-auto">
      <AuthScreen
        title={t('wsTwoFactor.gateTitle')}
        sub={t('wsTwoFactor.gateBody')}
        below={
          others.length > 0 && (
            <AuthLinks>
              <span className={AUTH_LINE}>
                {t('wsTwoFactor.gateOther')}
                {others.map((w) => (
                  <Link key={w.id} to={`/w/${w.id}`} className={AUTH_LINK}>
                    {w.name}
                  </Link>
                ))}
              </span>
            </AuthLinks>
          )
        }
        width="lg"
      >
        <div className="flex items-center gap-2 px-4 pb-3 text-sm text-ink">
          <WorkspaceAvatar name={ws.name} icon={ws.icon} size={24} />
          <span className="truncate">{ws.name}</span>
        </div>
        <TwoFactorSettings />
        {state.data?.enabled && (
          <Button variant="primary" className="w-full" onClick={() => void qc.invalidateQueries({ queryKey: qk.workspaces })}>
            {t('wsTwoFactor.gateContinue')}
          </Button>
        )}
      </AuthScreen>
    </div>
  )
}
