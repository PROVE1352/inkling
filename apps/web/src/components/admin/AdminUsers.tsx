import { useState } from 'react'
import type { AdminUserDTO } from '@inkling/shared'
import {
  ApiError,
  useAdminDeletePreview,
  useAdminDisableTwoFactor,
  useAdminUsers,
  useAuthMode,
  useDeleteUser,
  useMarkVerified,
  useMe,
  useRevokeSignupKey,
  useSendVerificationMail,
  useSetAdmin,
  useSignupKeys,
} from '../../api'
import { fmtList, t, useT } from '../../i18n'
import { userOriginBadge } from '../../lib/adminUser'
import { askConfirm } from '../../lib/confirm'
import { delegatedDisplayName } from '../../pages/Login'
import { AdminExpiry } from '../account/AdminExpiry'
import { AdminUserTokens } from '../AdminUserTokens'
import { CheckIcon, KeyIcon, LockIcon, PlugIcon, UploadIcon, UserMinusIcon, UsersIcon } from '../Icons'
import type { MenuItem } from '../MenuList'
import { Modal } from '../Modal'
import { Pager, paginate } from '../Pager'
import { useFeatureOff } from '../quota/features'
import { RowMenu } from '../RowMenu'
import { Spinner } from '../Spinner'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'
import { Group } from '../ui/Group'
import { Notice } from '../ui/Notice'
import { WorkspaceAvatar } from '../WorkspaceAvatar'
import { errMsg, fmtDate, Tag } from './adminParts'
import { useIssueCredential } from './useIssueCredential'

const PER_PAGE = 20
/** From here on a list is easier searched than read. */
const FILTER_FROM = 6

/** Workspace names for a confirmation text: the first few, then "+N more". */
function nameList(items: { name: string }[], max = 5): string {
  const names = items.slice(0, max).map((w) => w.name || t('admin.noName'))
  const rest = items.length - names.length
  return fmtList(names) + (rest > 0 ? ` ${t('admin.andMore', { count: rest })}` : '')
}

type SoleOwnerWs = { id: string; name: string }

/** `error.workspaces` of a 409 SOLE_OWNER response (docs/API.md), parsed defensively. */
function soleOwnerList(raw: unknown): SoleOwnerWs[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((w) =>
    w && typeof w === 'object' && typeof (w as SoleOwnerWs).id === 'string'
      ? [{ id: (w as SoleOwnerWs).id, name: String((w as SoleOwnerWs).name ?? '') }]
      : [],
  )
}

/** Shown when a forced deletion is refused because the user is the only owner somewhere. */
function SoleOwnerModal({ state, onClose }: { state: { user: AdminUserDTO; workspaces: SoleOwnerWs[] } | null; onClose: () => void }) {
  return (
    <Modal open={!!state} onClose={onClose} title={t('admin.soleOwnerTitle')}>
      {state && (
        <div className="space-y-3 text-sm text-ink">
          <p>{t('admin.soleOwnerBody', { name: state.user.name, email: state.user.email })}</p>
          {state.workspaces.length > 0 && (
            <ul className="max-h-48 list-disc space-y-1 overflow-y-auto pl-5">
              {state.workspaces.map((w) => (
                <li key={w.id}>{w.name || t('admin.noName')}</li>
              ))}
            </ul>
          )}
          <p className="text-sub">{t('admin.soleOwnerHint')}</p>
          <div className="flex justify-end">
            <Button onClick={onClose}>{t('common.ok')}</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

/** Everybody with an account here. What may be done to one of them is behind the button at the end of the row. */
export function AdminUsers() {
  useT()
  const me = useMe()
  const mode = useAuthMode()
  const users = useAdminUsers(true)
  const keys = useSignupKeys(true)
  // password reset turned off by the server (DISABLED_FEATURES, docs/adr/2507-*)
  const resetOff = useFeatureOff('password-reset')
  const revokeKey = useRevokeSignupKey()
  const setAdmin = useSetAdmin()
  const disableTwoFactor = useAdminDisableTwoFactor()
  const deleteUser = useDeleteUser()
  const fetchDeletePreview = useAdminDeletePreview()
  const markVerified = useMarkVerified()
  const sendVerify = useSendVerificationMail()
  const cred = useIssueCredential()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [tokensOf, setTokensOf] = useState<string | null>(null)
  const [soleOwner, setSoleOwner] = useState<{ user: AdminUserDTO; workspaces: SoleOwnerWs[] } | null>(null)

  const mailEnabled = mode.data?.mailEnabled ?? false
  // sign-in IDs (docs/adr/2512-*): no address to verify
  const idMode = mode.data?.loginId === 'username'
  const delegatedName = delegatedDisplayName(mode.data?.delegatedName)
  const ssoName = mode.data?.oidc?.name ?? 'SSO'

  const all = users.data ?? []
  const q = query.trim().toLowerCase()
  const view = paginate(
    all.filter((u) => !q || u.email.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)),
    page,
    PER_PAGE,
  )

  // Down to one admin (another was demoted, removed or left): their signup key now resets the password
  // without an end, so they are asked whether to keep it (docs/adr/2840-*).
  const admins = all.filter((u) => u.isAdmin)
  const onlyMe = admins.length === 1 && admins[0].id === me.data?.id && admins[0].signupKeyRecovery ? admins[0] : null
  const myOldKey = onlyMe && keys.data?.find((k) => k.id && k.maxUses === 1 && k.usedBy.some((u) => u.email === onlyMe.email))
  const afterRevoking = mailEnabled && onlyMe?.emailVerifiedAt ? 'admin.onlyAdminKeyMail' : 'admin.onlyAdminKeyServer'

  const removeUser = async (u: AdminUserDTO, slot: string) => {
    cred.setMsg(null)
    // What the deletion would take with it; on failure the dialog falls back to the generic text.
    const preview = await fetchDeletePreview(u.id).catch(() => null)
    const parts = [t('admin.confirmRemoveUser', { name: u.name, email: u.email })]
    if (preview && preview.personalWorkspaces > 0) {
      parts.push(t('admin.deletePersonal', { count: preview.personalWorkspaces, names: nameList(preview.personal) }))
    }
    if (preview && preview.soleOwnedShared.length > 0) parts.push(t('admin.deleteSoleOwned', { names: nameList(preview.soleOwnedShared) }))
    if (!(await askConfirm(parts.join('\n\n'), t('admin.removeUser')))) return
    deleteUser.mutate(u.id, {
      onError: (err) => {
        // 409 SOLE_OWNER: list the workspaces that would be left without an owner (docs/API.md).
        if (err instanceof ApiError && err.code === 'SOLE_OWNER') {
          setSoleOwner({ user: u, workspaces: soleOwnerList(err.details.workspaces) })
          return
        }
        cred.setMsg({ slot, text: errMsg(err, t('admin.removeUserFailed')), error: true })
      },
    })
  }

  const row = (u: AdminUserDTO) => {
    const slot = `user:${u.id}`
    const isMe = u.id === me.data?.id
    const local = u.origin === 'local'
    const origin = userOriginBadge(u)
    const unverified = local && !idMode && !u.emailVerifiedAt
    const failed = (fallback: string) => (err: unknown) => cred.setMsg({ slot, text: errMsg(err, fallback), error: true })
    const signIn: MenuItem[] = []
    if (local && !isMe && !resetOff) {
      signIn.push(
        { id: 'code', label: t('admin.issueResetCode'), icon: <KeyIcon size={16} />, onSelect: () => void cred.issue(u, 'reset-code', slot) },
        { id: 'temp', label: t('admin.issueTempPassword'), icon: <LockIcon size={16} />, onSelect: () => void cred.issue(u, 'temp-password', slot) },
      )
    }
    if (u.twoFactor && !isMe) {
      signIn.push({
        id: 'twofa',
        label: t('admin.twofaOff'),
        icon: <LockIcon size={16} />,
        onSelect: () =>
          void askConfirm(t('admin.confirmTwofaOff', { name: u.name, email: u.email }), t('admin.twofaOff')).then((ok) => {
            if (!ok) return
            disableTwoFactor.mutate(u.id, {
              onSuccess: () => cred.setMsg({ slot, text: t('admin.twofaTurnedOff') }),
              onError: failed(t('admin.actionFailed')),
            })
          }),
      })
    }
    signIn.push({ id: 'tokens', label: t('admin.tokens'), icon: <PlugIcon size={16} />, testId: 'admin-user-tokens', onSelect: () => setTokensOf(u.id) })

    const verify: MenuItem[] = []
    if (unverified) {
      if (mailEnabled) {
        verify.push({
          id: 'verify-mail',
          label: t('admin.verifyMail'),
          icon: <UploadIcon size={16} />,
          onSelect: () =>
            sendVerify.mutate(u.id, {
              onSuccess: () => cred.setMsg({ slot, text: t('emailVerify.sent', { email: u.email }) }),
              onError: failed(t('auth.mailFailed')),
            }),
        })
      }
      verify.push({
        id: 'verified',
        label: t('admin.markVerified'),
        icon: <CheckIcon size={16} />,
        onSelect: () => markVerified.mutate({ id: u.id, verified: true }, { onError: failed(t('admin.actionFailed')) }),
      })
    }
    const account: MenuItem[] = isMe
      ? []
      : [
          {
            id: 'admin',
            label: t(u.isAdmin ? 'admin.revokeAdmin' : 'admin.makeAdmin'),
            icon: <UsersIcon size={16} />,
            onSelect: () => {
              cred.setMsg(null)
              setAdmin.mutate({ id: u.id, isAdmin: !u.isAdmin }, { onError: failed(t('admin.setAdminFailed')) })
            },
          },
          { id: 'remove', label: t('admin.removeUser'), icon: <UserMinusIcon size={16} />, danger: true, onSelect: () => void removeUser(u, slot) },
        ]

    const facts = [
      origin === 'signupKey' ? t('register.signupKey') : origin === 'local' ? t('admin.originLocal') : origin === 'oidc' ? ssoName : delegatedName,
      local ? !idMode && t(unverified ? 'admin.unverified' : 'admin.verified') : t('admin.external'),
      u.twoFactor && t('admin.twofaOn'),
      t('admin.joined', { date: fmtDate(u.createdAt) }),
    ].filter(Boolean)

    return (
      <li key={u.id} data-user={u.id}>
        <div className="nd-row py-2!">
          <WorkspaceAvatar name={u.name || u.email} size={28} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{u.name}</span>
              {isMe && <span className="shrink-0 text-sub">{t('members.you')}</span>}
              {u.isAdmin && <Tag>{t('admin.adminBadge')}</Tag>}
              {/* a server that cannot send mail has nothing to ask of anybody here */}
              {unverified && mailEnabled && <Tag tone="warn">{t('admin.unverified')}</Tag>}
            </span>
            <span className="truncate text-xs leading-5 text-sub">{u.email}</span>
            <span className="text-xs leading-5 text-sub">{facts.join(' · ')}</span>
            {u.expiresAt && <AdminExpiry userId={u.id} expiresAt={u.expiresAt} />}
          </span>
          <RowMenu label={t('admin.manageUser', { name: u.name })} groups={[signIn, verify, account]} disabled={cred.busy} />
        </div>
        {tokensOf === u.id && <AdminUserTokens userId={u.id} name={u.name} onClose={() => setTokensOf(null)} />}
        {cred.under(slot)}
      </li>
    )
  }

  return (
    <>
      {myOldKey && (
        <div className="mb-4" data-testid="only-admin-key">
          <Notice>
            {t('admin.onlyAdminKey', { key: `••••-${myOldKey.keyHint ?? '••••'}` })} {t(afterRevoking)}
            <span className="mt-2 block">
              <Button
                size="sm"
                busy={revokeKey.isPending}
                onClick={() => void askConfirm(t(afterRevoking), t('admin.onlyAdminKeyRevoke')).then((ok) => ok && revokeKey.mutate(myOldKey.id ?? ''))}
              >
                {t('admin.onlyAdminKeyRevoke')}
              </Button>
            </span>
          </Notice>
        </div>
      )}
      <Group title={t('admin.users')} count={users.data ? all.length : undefined} testId="admin-users">
        {all.length >= FILTER_FROM && (
          <Input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            placeholder={idMode ? t('accountLifecycle.searchUsers') : t('admin.searchUsers')}
            aria-label={idMode ? t('accountLifecycle.searchUsers') : t('admin.searchUsers')}
            className="mb-1"
          />
        )}
        {users.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner size={18} />
          </div>
        ) : view.items.length ? (
          <ul>{view.items.map(row)}</ul>
        ) : (
          <p className="px-2 py-4 text-center text-sm text-sub">{t(q ? 'admin.noSearchResults' : 'admin.noUsers')}</p>
        )}
      </Group>
      <Pager page={view.page} pageCount={view.pageCount} onChange={setPage} />
      {mode.data?.delegated && <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{t('admin.introDelegated', { name: delegatedName })}</p>}
      <SoleOwnerModal state={soleOwner} onClose={() => setSoleOwner(null)} />
    </>
  )
}
