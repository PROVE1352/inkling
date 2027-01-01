import { useFeatureOff } from './quota/features'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import type { MemberDTO, WorkspaceAccessRole, WorkspaceDTO, WorkspaceRole } from '@inkling/shared'
import {
  ApiError,
  useAddMember,
  useMe,
  useMemberCandidates,
  useMembers,
  useRegenerateInvite,
  useRemoveMember,
  useUpdateMemberRole,
} from '../api'
import { copyText, inviteLink, inviteMessage } from '../lib/clipboard'
import { t, useT } from '../i18n'
import { askConfirm } from '../lib/confirm'
import { ConfirmPopover } from './ConfirmPopover'
import { StatusChip } from './MemberStatus'
import { CheckIcon, CopyIcon, LogOutIcon, PlusIcon, RefreshIcon, UserMinusIcon } from './Icons'
import type { MenuItem } from './MenuList'
import { Modal } from './Modal'
import { RowMenu } from './RowMenu'
import { Spinner } from './Spinner'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { Button } from './ui/Button'
import { Input } from './ui/Field'
import { Group, RowText } from './ui/Group'
import { Notice } from './ui/Notice'
import { useIdMode } from './account/useIdMode'

// Members of the workspace settings (docs/adr/0945-*, 0948-*): the people first, inviting behind one button, and in a
// row one button with what may be done to that person. Owners change roles;
// owners and admins remove people (admins: plain members only) and handle the invite link;
// adding existing users follows the workspace's member-add policy (WorkspaceDTO.can).

export const roleLabel = (role: WorkspaceAccessRole) =>
  role === 'owner'
    ? t('members.roleOwner')
    : role === 'admin'
      ? t('members.roleAdmin')
      : role === 'guest'
        ? t('members.roleGuest')
        : t('members.roleMember')

export function RoleBadge({ role }: { role: WorkspaceAccessRole }) {
  return <span className="shrink-0 rounded-full bg-hover px-2 py-0.5 text-xs text-sub">{roleLabel(role)}</span>
}

const ROLES: WorkspaceRole[] = ['owner', 'admin', 'member']
/** From here on a list is easier searched than read. */
const FILTER_FROM = 9

export function MembersPanel({ wsId, workspace }: { wsId: string; workspace: WorkspaceDTO }) {
  useT()
  const navigate = useNavigate()
  const me = useMe()
  const members = useMembers(wsId)
  const updateRole = useUpdateMemberRole(wsId)
  const removeMember = useRemoveMember(wsId)
  // adding existing users directly turned off by the server (member-direct-add, docs/adr/2507-*): invite link only
  const directOff = useFeatureOff('member-direct-add')
  const [filter, setFilter] = useState('')
  const [inviting, setInviting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isOwner = workspace.role === 'owner'
  const isManager = workspace.can?.manage ?? isOwner
  const canAdd = (workspace.can?.addMembers ?? true) && !directOff
  const canInvite = workspace.can?.inviteLink ?? isOwner
  const list = members.data ?? []
  const ownerCount = list.filter((m) => m.role === 'owner').length
  const q = filter.trim().toLowerCase()
  const shown = q ? list.filter((m) => m.name.toLowerCase().includes(q) || m.email.toLowerCase().includes(q)) : list
  const busy = updateRole.isPending || removeMember.isPending

  const changeRole = (userId: string, role: WorkspaceRole) => {
    setError(null)
    updateRole.mutate(
      { userId, role },
      { onError: (err) => setError(err instanceof ApiError ? err.message : t('members.roleChangeFailed')) },
    )
  }

  const remove = async (m: MemberDTO, isSelf: boolean) => {
    const ok = await askConfirm(
      isSelf ? t('members.leaveConfirm') : t('members.removeConfirm', { name: m.name || t('members.thisMember') }),
      t(isSelf ? 'members.leave' : 'members.removeMember'),
    )
    if (!ok) return
    setError(null)
    removeMember.mutate(m.id, {
      onSuccess: () => {
        // Once I leave I can no longer access this workspace → go home.
        if (isSelf) navigate('/', { replace: true })
      },
      onError: (err) => setError(err instanceof ApiError ? err.message : t('members.actionFailed')),
    })
  }

  const row = (m: MemberDTO) => {
    const isSelf = m.id === me.data?.id
    const name = m.name || t('members.noName')
    const isLastOwner = m.role === 'owner' && ownerCount <= 1
    // admins may remove plain members (and themselves); owners anyone but the last owner
    const canRemove = !isLastOwner && (isSelf || isOwner || (isManager && m.role === 'member'))
    const roles: MenuItem[] =
      isOwner && !isLastOwner
        ? ROLES.map((role) => ({
            id: role,
            label: roleLabel(role),
            icon: m.role === role ? <CheckIcon size={16} /> : null,
            checked: m.role === role,
            state: '',
            onSelect: () => role !== m.role && changeRole(m.id, role),
          }))
        : []
    const out: MenuItem[] = canRemove
      ? [
          {
            id: 'remove',
            label: t(isSelf ? 'members.leave' : 'members.removeMember'),
            icon: isSelf ? <LogOutIcon size={16} /> : <UserMinusIcon size={16} />,
            danger: true,
            onSelect: () => void remove(m, isSelf),
          },
        ]
      : []
    return (
      <li key={m.id} className="nd-row py-1.5!" data-member={m.id}>
        <WorkspaceAvatar name={m.name || m.email} size={28} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate">{name}</span>
            {isSelf && <span className="shrink-0 text-sub">{t('members.you')}</span>}
            {/* status message (docs/adr/1845-*) */}
            {m.status && <StatusChip status={m.status} />}
          </span>
          <span className="truncate text-xs leading-4 text-sub">{m.email}</span>
        </span>
        <RowMenu label={t('members.manage', { name })} groups={[roles, out]} disabled={busy}>
          {roleLabel(m.role)}
        </RowMenu>
      </li>
    )
  }

  return (
    <>
      <Group
        title={t('wsSettings.tabMembers')}
        count={members.data ? list.length : undefined}
        testId="members"
        action={
          (canAdd || isManager) && (
            <Button size="sm" variant="primary" icon={<PlusIcon size={14} />} onClick={() => setInviting(true)} data-testid="members-invite">
              {t('members.invite')}
            </Button>
          )
        }
      >
        {list.length >= FILTER_FROM && (
          <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('members.find')} aria-label={t('members.find')} className="mb-1" />
        )}
        {members.isLoading ? (
          <div className="flex justify-center py-8">
            <Spinner size={20} />
          </div>
        ) : shown.length === 0 ? (
          <p className="px-2 py-6 text-center text-sm text-sub">{t(q ? 'members.noMatch' : 'members.empty')}</p>
        ) : (
          <ul>{shown.map(row)}</ul>
        )}
      </Group>
      {error && (
        <div className="mt-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      <InviteDialog open={inviting} onClose={() => setInviting(false)} wsId={wsId} workspace={workspace} canAdd={canAdd} canInvite={canInvite} />
    </>
  )
}

/** One dialog for the ways a person gets in: the link, and by name for someone from another workspace of yours. */
function InviteDialog({
  open,
  onClose,
  wsId,
  workspace,
  canAdd,
  canInvite,
}: {
  open: boolean
  onClose: () => void
  wsId: string
  workspace: WorkspaceDTO
  canAdd: boolean
  canInvite: boolean
}) {
  const idMode = useIdMode()
  const regenerate = useRegenerateInvite(wsId)
  const addMember = useAddMember(wsId)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<{ what: 'message' | 'link'; ok: boolean } | null>(null)
  const [confirmRegen, setConfirmRegen] = useState(false)
  // Search existing users — input debounced by 250ms
  const [query, setQuery] = useState('')
  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [query])
  const candidates = useMemberCandidates(open && canAdd ? wsId : '', debounced)
  const found = candidates.data ?? []

  const copy = async (what: 'message' | 'link') => {
    const code = workspace.inviteCode
    const ok = await copyText(what === 'link' ? inviteLink(code) : inviteMessage(t('members.inviteMessage', { name: workspace.name }), code))
    setCopied({ what, ok })
    window.setTimeout(() => setCopied(null), 1500)
  }
  const copyLabel = (what: 'message' | 'link') => (
    <span key={copied?.what === what ? String(copied.ok) : 'idle'} className="nd-fade">
      {copied?.what === what ? t(copied.ok ? 'members.copied' : 'members.copyFailed') : t(what === 'link' ? 'members.copyLinkOnly' : 'members.copyInvite')}
    </span>
  )
  const regen = () => {
    setConfirmRegen(false)
    setError(null)
    regenerate.mutate(undefined, { onError: (err) => setError(err instanceof ApiError ? err.message : t('members.regenFailed')) })
  }
  const add = (userId: string) => {
    setError(null)
    addMember.mutate(userId, {
      onSuccess: () => setQuery(''),
      onError: (err) => setError(err instanceof ApiError ? err.message : t('members.addFailed')),
    })
  }

  return (
    <Modal open={open} onClose={onClose} title={t('members.inviteTitle')} size="md">
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-sub">{t('wsSettings.inviteLink')}</h3>
          {canInvite ? (
            <>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="nd-code min-w-0 flex-1 select-all truncate">{inviteLink(workspace.inviteCode)}</code>
                <Button onClick={() => void copy('link')}>{copyLabel('link')}</Button>
                <Button variant="primary" icon={<CopyIcon size={14} />} onClick={() => void copy('message')}>
                  {copyLabel('message')}
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-xs leading-relaxed text-sub">{t('wsSettings.inviteLinkDesc')}</p>
                <ConfirmPopover
                  open={confirmRegen}
                  onCancel={() => setConfirmRegen(false)}
                  onConfirm={regen}
                  message={t('members.regenConfirm')}
                  confirmLabel={t('members.regenerate')}
                >
                  <Button size="sm" variant="quiet" busy={regenerate.isPending} icon={<RefreshIcon size={14} />} title={t('members.regenTitle')} onClick={() => setConfirmRegen(true)}>
                    {t('members.regenCode')}
                  </Button>
                </ConfirmPopover>
              </div>
            </>
          ) : (
            <p className="text-sm text-sub">{t(workspace.can?.manage ? 'members.inviteOff' : 'members.inviteByOwners')}</p>
          )}
        </section>

        {canAdd && (
          <section className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-sub">{t('members.addByName')}</h3>
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={idMode ? t('accountLifecycle.membersSearch') : t('members.searchPlaceholder')}
              aria-label={t('members.searchLabel')}
            />
            {debounced &&
              (candidates.isLoading ? (
                <div className="flex justify-center py-2">
                  <Spinner size={16} />
                </div>
              ) : found.length === 0 ? (
                <p className="text-xs leading-relaxed text-sub">{t('members.noCandidates')}</p>
              ) : (
                <ul className="-mx-2">
                  {found.map((c) => (
                    <li key={c.id} className="nd-row">
                      <WorkspaceAvatar name={c.name || c.email} size={28} />
                      <RowText title={c.name || t('members.noName')} sub={c.email} />
                      <Button size="sm" icon={<PlusIcon size={13} />} onClick={() => add(c.id)} disabled={addMember.isPending} aria-label={`${t('common.add')}: ${c.name || c.email}`}>
                        {t('common.add')}
                      </Button>
                    </li>
                  ))}
                </ul>
              ))}
          </section>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  )
}
