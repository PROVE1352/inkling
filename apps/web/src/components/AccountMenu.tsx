import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useLogout, useMe, useWorkspaces } from '../api'
import { useT } from '../i18n'
import { copyText, inviteMessage } from '../lib/clipboard'
import { askConfirm } from '../lib/confirm'
import { offlineStatus } from '../lib/offline/runtime'
import { CopyIcon, KeyIcon, KeyboardIcon, LogOutIcon, MoreHorizontalIcon, UserIcon } from './Icons'
import { LegalSidebarLinks } from './legal/LegalLinks'
import { MenuShortcut, ariaKeys } from './MenuShortcut'
import { Popover } from './Popover'

// The person's name at the foot of the sidebar. It opens what is needed now and then: admin, the shortcut
// list, the invite link and logging out. Trash and settings stay in the sidebar itself (Sidebar.tsx).
// `compact`: one icon in the footer row of a short sidebar (docs/adr/1640-*).
export function AccountMenu({ wsId, guest, onOpenHelp, compact = false }: { wsId: string; guest: boolean; onOpenHelp: () => void; compact?: boolean }) {
  const t = useT()
  const navigate = useNavigate()
  const me = useMe()
  const current = useWorkspaces().data?.find((w) => w.id === wsId)
  const logout = useLogout()
  const btnRef = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null)

  const name = me.data?.name ?? t('sidebar.userFallback')
  // someone waits for an admin: said on the closed menu too
  const resets = (me.data?.isAdmin && me.data.pendingResetRequests) || 0

  const copyLink = async () => {
    if (!current) return
    const ok = await copyText(inviteMessage(t('members.inviteMessage', { name: current.name }), current.inviteCode))
    setCopied(ok ? 'ok' : 'fail')
    window.setTimeout(() => setCopied(null), 1500)
  }

  const doLogout = async () => {
    // logging out deletes this device's offline copies, unsent edits included (docs/adr/2203-*)
    const pending = offlineStatus().pendingPages
    if (pending > 0 && !(await askConfirm(t('offline.logoutPending', { count: pending }), t('sidebar.logout')))) return
    logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    const at = items.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'ArrowDown') items[(at + 1) % items.length]?.focus()
    else if (e.key === 'ArrowUp') items[at <= 0 ? items.length - 1 : at - 1]?.focus()
    else if (e.key === 'Home') items[0]?.focus()
    else if (e.key === 'End') items[items.length - 1]?.focus()
    else return
    e.preventDefault()
  }

  const row =
    'nd-menu-row flex min-h-8 w-full items-center gap-2 text-left text-sm text-ink hover:bg-hover focus-visible:bg-hover focus-visible:outline-none'
  const item = (icon: ReactNode, label: ReactNode, onSelect: () => void, extra?: { end?: ReactNode; keepOpen?: boolean; shortcut?: string }) => (
    <button
      type="button"
      role="menuitem"
      aria-keyshortcuts={extra?.shortcut ? ariaKeys(extra.shortcut) : undefined}
      onClick={() => {
        if (!extra?.keepOpen) setOpen(false)
        onSelect()
      }}
      className={row}
    >
      <span className="flex w-5 shrink-0 justify-center text-sub">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {extra?.end}
      {extra?.shortcut && <MenuShortcut id={extra.shortcut} />}
    </button>
  )
  const resetCount = resets > 0 && (
    <span className="shrink-0 rounded-full bg-red-600 px-1.5 py-0.5 text-xs font-medium leading-none text-white" title={t('sidebar.pendingResets')}>
      {resets}
    </span>
  )

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('sidebar.account')}: ${name}`}
        title={compact ? [me.data?.name, me.data?.email].filter(Boolean).join('\n') || t('sidebar.account') : undefined}
        data-testid="sidebar-account"
        className={
          compact
            ? `relative flex items-center justify-center rounded-md p-1.5 transition-colors duration-150 hover:bg-hover hover:text-ink pointer-coarse:size-11 ${open ? 'bg-hover text-ink' : 'text-sub'}`
            : 'nd-side-row'
        }
      >
        <span className={compact ? undefined : 'nd-side-icon'}>
          <UserIcon size={16} />
        </span>
        {compact ? (
          resets > 0 && <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-red-600" title={t('sidebar.pendingResets')} />
        ) : (
          <>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            {resetCount}
            <MoreHorizontalIcon size={15} className="shrink-0 text-sub" />
          </>
        )}
      </button>
      {open && (
        <Popover anchorRef={btnRef} align={compact ? 'end' : 'start'} onClose={() => setOpen(false)} autoFocus className="w-60">
          <div role="menu" aria-label={t('sidebar.account')} onKeyDown={onKeyDown}>
            <div className="px-2 pt-1">
              <div className="truncate text-sm font-medium text-ink">{name}</div>
              {me.data?.email && <div className="truncate text-xs text-sub">{me.data.email}</div>}
            </div>
            <div role="separator" className="nd-menu-sep mt-2" />
            <div>
              {me.data?.isAdmin && item(<KeyIcon size={16} />, t('sidebar.admin'), () => navigate(`/w/${wsId}/admin`), { end: resetCount })}
              {!guest &&
                // empty for those who may not invite: there is no link to copy
                !!current?.inviteCode &&
                item(
                  <CopyIcon size={15} />,
                  <span key={copied ?? 'idle'} className="nd-fade">
                    {copied === 'ok' ? t('members.copied') : copied === 'fail' ? t('members.copyFailed') : t('members.copyInvite')}
                  </span>,
                  () => void copyLink(),
                  { keepOpen: true },
                )}
              {item(<KeyboardIcon size={16} />, t('sidebar.shortcuts'), onOpenHelp, { shortcut: 'app.help' })}
            </div>
            <div role="separator" className="nd-menu-sep" />
            <div>{item(<LogOutIcon size={16} />, t('sidebar.logout'), () => void doLogout())}</div>
            {/* the taller footer shows them itself */}
            {compact && (
              <div className="px-2">
                <LegalSidebarLinks />
              </div>
            )}
          </div>
        </Popover>
      )}
    </>
  )
}
