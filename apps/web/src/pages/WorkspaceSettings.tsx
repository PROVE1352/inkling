import { useDisabledFeatures } from '../components/quota/features'
import { StorageFullNotice, WorkspaceUsage } from '../components/quota/WorkspaceUsage'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import type {
  AuditEventDTO,
  GuestInvitePolicy,
  ReviewDueItemDTO,
  RolePolicy,
  TwoFactorPolicyDTO,
  WorkspaceCapabilities,
  WorkspaceDTO,
  WorkspaceSettingsDTO,
} from '@inkling/shared'
import {
  AUDIT_RETENTION_DAYS,
  TRASH_RETENTION_DAYS,
} from '@inkling/shared'
import {
  ApiError,
  useAuthMode,
  useAuditLog,
  useBulkUnpublish,
  useMembers,
  useReviewDue,
  useSetTwoFactorPolicy,
  useSharedList,
  useUnshare,
  useUpdateWorkspace,
  useUpdateWorkspaceSettings,
  useWorkspaces,
  useWorkspaceSettings,
  useWorkspaceRestoreDays,
} from '../api'
import { ConfirmPopover } from '../components/ConfirmPopover'
import { EmojiPicker } from '../components/EmojiPicker'
import {
  AgentIcon,
  ClockIcon,
  DownloadIcon,
  FileTextIcon,
  GlobeIcon,
  HistoryIcon,
  LogOutIcon,
  MessageIcon,
  PlugIcon,
  SlidersIcon,
  TrashIcon,
  UsersIcon,
} from '../components/Icons'
import { MembersPanel, RoleBadge } from '../components/MembersPanel'
import { RolesPanel } from '../components/RolesPanel'
import { GuestsPanel } from '../components/GuestsPanel'
import { Modal } from '../components/Modal'
import { useRootSort } from '../sidebarOrderApi'
import { SettingsFrame } from '../components/SettingsFrame'
import { useWide } from '../lib/settingsWindow'
import { Group, Row, Select, Toggle } from '../components/SettingsRows'
import { Spinner } from '../components/Spinner'
import { WorkspaceAgents } from '../components/WorkspaceAgents'
import { WorkspaceFiles } from '../components/WorkspaceFiles'
import { WebhooksPanel } from '../components/WebhooksPanel'
import { SlackPanel } from '../components/SlackPanel'
import { LargePagesPanel } from '../components/LargePagesPanel'
import { WorkspaceAvatar } from '../components/WorkspaceAvatar'
import { Button, buttonClass } from '../components/ui/Button'
import { EmptyState } from '../components/ui/EmptyState'
import { Input, SelectInput } from '../components/ui/Field'
import { Group as ListGroup, RowText } from '../components/ui/Group'
import { HelpButton } from '../components/ui/Help'
import { Notice } from '../components/ui/Notice'
import { DeletedWorkspacesList, WorkspaceDangerDialogs, type DangerAction } from '../components/WorkspaceDanger'
import { askConfirm } from '../lib/confirm'
import { WORKSPACE_ROWS } from '../lib/settingsIndex'
import { capsOf, groupWorkspaceParts, visibleWorkspaceTabs, type WorkspaceTabId } from '../lib/settingsPlaces'
import { fmtDate, fmtDateTime, useT, type TKey } from '../i18n'

// Workspace settings (/w/:wsId/workspace-settings?tab=…) — docs/adr/0945-* .. 0952-*.
// One screen for what used to be spread over the switcher menu and four modals: a list of parts and the open one, in the
// frame of the personal settings (docs/adr/2945-*). The parts follow the caller's role (WorkspaceDTO.can, computed by the
// server); every rule is enforced server-side too.

const PART_ICONS: Record<WorkspaceTabId, ReactNode> = {
  general: <SlidersIcon size={16} />,
  members: <UsersIcon size={16} />,
  files: <DownloadIcon size={16} />,
  sharing: <GlobeIcon size={16} />,
  agents: <AgentIcon size={16} />,
  audit: <HistoryIcon size={16} />,
  review: <ClockIcon size={16} />,
  large: <FileTextIcon size={16} />,
  webhooks: <PlugIcon size={16} />,
  slack: <MessageIcon size={16} />,
  danger: <TrashIcon size={16} />,
}

export function WorkspaceSettings() {
  const t = useT()
  const { wsId = '' } = useParams()
  const wide = useWide()
  const [params] = useSearchParams()
  const workspaces = useWorkspaces()
  const ws = workspaces.data?.find((w) => w.id === wsId)
  const requested = params.get('tab') as WorkspaceTabId | null
  // ?tab=danger: the end of the general part. The rows above it arrive one after another, so it is followed for a moment.
  const dangerRef = useRef<HTMLDivElement>(null)
  const toDanger = requested === 'danger' && !!ws
  useEffect(() => {
    const el = dangerRef.current
    if (!toDanger || !el?.parentElement) return
    const show = () => el.scrollIntoView({ block: 'end' })
    const ro = new ResizeObserver(show)
    ro.observe(el.parentElement)
    const stop = () => ro.disconnect()
    const id = window.setTimeout(stop, 1500)
    const events = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const
    for (const e of events) window.addEventListener(e, stop, { once: true, passive: true })
    return () => {
      stop()
      window.clearTimeout(id)
      for (const e of events) window.removeEventListener(e, stop)
    }
  }, [toDanger])
  const off = useDisabledFeatures() // webhooks / slack turned off by the server (docs/adr/2507-*)

  if (!ws) {
    return (
      <div className="nd-ground flex h-full items-center justify-center">
        <Spinner size={20} />
      </div>
    )
  }
  const can = capsOf(ws)
  const visible = visibleWorkspaceTabs(ws, off)
  // A part this person does not have opens the general one, as before; no part at all is the list on a phone.
  const part = requested && visible.some((x) => x.id === requested) ? requested : requested || wide ? 'general' : null
  const active = part === 'danger' ? 'general' : part

  return (
    <SettingsFrame
      title={
        <>
          <WorkspaceAvatar name={ws.name} icon={ws.icon} size={20} />
          <span className="truncate">{t('wsSettings.title', { name: ws.name })}</span>
        </>
      }
      whose={{ icon: <WorkspaceAvatar name={ws.name} icon={ws.icon} size={40} />, name: ws.name, sub: t('wsSettings.menu') }}
      label={t('wsSettings.tabsLabel')}
      groups={groupWorkspaceParts(visible).map((g) => ({
        label: g.label && t(g.label),
        parts: g.parts.map((x) => ({ id: x.id, label: t(x.label), icon: PART_ICONS[x.id], rows: WORKSPACE_ROWS[x.id].map((k) => t(k)) })),
      }))}
      active={active}
      to={(id) => ({ search: `?tab=${id}` })}
      list={{ search: '' }}
      home={`/w/${wsId}`}
    >
      {active === 'general' && (
        <>
          <StorageFullNotice wsId={wsId} />
          <GeneralTab ws={ws} can={can} />
          <div ref={dangerRef}>
            <DangerTab ws={ws} />
          </div>
        </>
      )}
      {active === 'members' && (
        <>
          <MembersPanel wsId={wsId} workspace={ws} />
          <RolesPanel ws={ws} manage={can.manage} />
          {can.manage && <GuestsPanel wsId={wsId} />}
        </>
      )}
      {active === 'files' && <WorkspaceFiles ws={ws} can={can} />}
      {active === 'sharing' && <SharingTab ws={ws} can={can} />}
      {active === 'agents' && <WorkspaceAgents ws={ws} />}
      {active === 'audit' && <AuditTab ws={ws} />}
      {active === 'review' && <ReviewTab ws={ws} can={can} />}
      {active === 'large' && <LargePagesPanel wsId={wsId} />}
      {active === 'webhooks' && <WebhooksPanel wsId={wsId} />}
      {active === 'slack' && <SlackPanel wsId={wsId} />}
    </SettingsFrame>
  )
}

/** A failed save, under the rows it belongs to. */
function SaveError({ text }: { text: string | null }) {
  return text ? (
    <div className="mb-6">
      <Notice tone="danger">{text}</Notice>
    </div>
  ) : null
}

/** The surface while its rows are on the way. */
function Loading() {
  return (
    <div className="flex justify-center py-6">
      <Spinner size={18} />
    </div>
  )
}

function errText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback
}

// ---------------------------------------------------------------------------
// General: name, icon, policies, retention
// ---------------------------------------------------------------------------

function DaysInput({
  value,
  min,
  max,
  disabled,
  label,
  onCommit,
}: {
  value: number
  min: number
  max: number
  disabled: boolean
  label: string
  onCommit: (n: number) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = () => {
    const n = Number(draft)
    if (!Number.isInteger(n) || n < min || n > max) {
      setDraft(String(value))
      return
    }
    if (n !== value) onCommit(n)
  }
  return (
    <label className="flex items-center gap-1.5 text-sm text-sub">
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={draft}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
        }}
        className="nd-field w-20 text-right tabular-nums"
      />
      {t('wsSettings.days')}
    </label>
  )
}

function GeneralTab({ ws, can }: { ws: WorkspaceDTO; can: WorkspaceCapabilities }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const update = useUpdateWorkspaceSettings(ws.id)
  const rename = useUpdateWorkspace(ws.id)
  const [name, setName] = useState(ws.name)
  const [pickerOpen, setPickerOpen] = useState(false)
  const iconRef = useRef<HTMLButtonElement>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setName(ws.name), [ws.name])
  const owner = can.editSettings
  // LIMIT_TRASH_DAYS (docs/adr/2525-*): the retention in effect is min(this setting, the server's cap)
  const trashCap = useAuthMode().data?.limits?.trashDays

  const save = (patch: Parameters<typeof update.mutate>[0]) => {
    setError(null)
    update.mutate(patch, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
  }
  const saveWs = (patch: { name?: string; icon?: string | null }) => {
    setError(null)
    rename.mutate(patch, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
  }
  const policyOptions: { value: RolePolicy; label: string }[] = [
    { value: 'owners', label: t('wsSettings.policyOwners') },
    { value: 'admins', label: t('wsSettings.policyAdmins') },
    { value: 'members', label: t('wsSettings.policyMembers') },
  ]
  // Who may add people from outside the workspace to a page (docs/adr/1252-*); owners change it.
  const guestPolicyOptions: { value: GuestInvitePolicy; label: string }[] = [
    { value: 'off', label: t('wsSettings.guestPolicyOff') },
    { value: 'owners', label: t('wsSettings.policyOwners') },
    { value: 'admins', label: t('wsSettings.policyAdmins') },
    { value: 'members', label: t('wsSettings.guestPolicyMembers') },
  ]
  const s: WorkspaceSettingsDTO | undefined = settings.data?.settings
  const reviewOptions = [
    { value: 'off', label: t('wsSettings.reviewOff') },
    ...[30, 60, 90, 180, 365].map((d) => ({ value: String(d), label: t('wsSettings.everyDays', { count: d }) })),
  ]
  if (s?.reviewIntervalDays && !reviewOptions.some((o) => o.value === String(s.reviewIntervalDays))) {
    reviewOptions.push({ value: String(s.reviewIntervalDays), label: t('wsSettings.everyDays', { count: s.reviewIntervalDays }) })
  }

  return (
    <>
      {!owner && (
        <div className="mb-6">
          <Notice>{t('wsSettings.readOnlyNote')}</Notice>
        </div>
      )}
      {/* Its face and its name on one line, as everywhere else in the app. */}
      <Group title={t('wsSettings.groupWorkspace')}>
        <form
          className="flex items-center gap-2 px-4 py-2.5"
          onSubmit={(e) => {
            e.preventDefault()
            const v = name.trim()
            if (v && v !== ws.name) saveWs({ name: v })
          }}
        >
          <button
            ref={iconRef}
            type="button"
            disabled={!owner}
            onClick={() => setPickerOpen(true)}
            aria-label={t('wsSettings.icon')}
            title={t('wsSettings.icon')}
            className="nd-tap grid size-[var(--nd-control-h)] shrink-0 place-items-center rounded-md transition-colors duration-150 enabled:hover:bg-hover"
          >
            <WorkspaceAvatar name={ws.name} icon={ws.icon} size={28} />
          </button>
          <Input
            value={name}
            maxLength={60}
            disabled={!owner}
            aria-label={t('wsSettings.name')}
            onChange={(e) => setName(e.target.value)}
            className="min-w-0 flex-1"
          />
          {owner && name.trim() !== ws.name && (
            <Button type="submit" variant="primary" busy={rename.isPending} disabled={!name.trim()}>
              {t('common.save')}
            </Button>
          )}
          {pickerOpen && (
            <EmojiPicker
              anchorRef={iconRef}
              hasIcon={!!ws.icon}
              onSelect={(emoji) => {
                setPickerOpen(false)
                saveWs({ icon: emoji })
              }}
              onRemove={() => {
                setPickerOpen(false)
                saveWs({ icon: null })
              }}
              onClose={() => setPickerOpen(false)}
            />
          )}
        </form>
      </Group>
      <SaveError text={error} />

      {settings.isLoading || !s ? (
        <Loading />
      ) : (
        <>
          <Group title={t('wsSettings.groupPeople')}>
            <Row title={t('wsSettings.inviteLink')} desc={t('wsSettings.inviteLinkDesc')}>
              <Toggle
                checked={s.inviteLinkEnabled}
                disabled={!owner || update.isPending}
                label={t('wsSettings.inviteLink')}
                onChange={(v) => save({ inviteLinkEnabled: v })}
              />
            </Row>
            <Row title={t('wsSettings.memberAdd')} desc={t('wsSettings.memberAddDesc')} stack>
              <Select
                value={s.memberAddPolicy}
                options={policyOptions}
                disabled={!owner || update.isPending}
                label={t('wsSettings.memberAdd')}
                onChange={(v) => save({ memberAddPolicy: v })}
              />
            </Row>
            <Row title={t('wsSettings.guestPolicy')} desc={t('wsSettings.guestPolicyDesc')} stack>
              <Select
                value={s.guestInvitePolicy ?? 'admins'}
                options={guestPolicyOptions}
                disabled={ws.role !== 'owner' || update.isPending}
                label={t('wsSettings.guestPolicy')}
                onChange={(v) => save({ guestInvitePolicy: v })}
              />
            </Row>
          </Group>

          {settings.data?.twoFactor && <TwoFactorPolicyGroup ws={ws} can={can} policy={settings.data.twoFactor} />}
          <Group title={t('wsSettings.groupContent')}>
            <Row
              title={t('wsSettings.trashRetention')}
              desc={
                trashCap !== undefined
                  ? t('limits.trashCapped', { min: TRASH_RETENTION_DAYS.min, cap: trashCap })
                  : t('wsSettings.trashRetentionDesc', { min: TRASH_RETENTION_DAYS.min, max: TRASH_RETENTION_DAYS.max })
              }
            >
              <DaysInput
                value={trashCap !== undefined ? Math.min(s.trashRetentionDays, trashCap) : s.trashRetentionDays}
                min={TRASH_RETENTION_DAYS.min}
                max={trashCap !== undefined ? Math.min(TRASH_RETENTION_DAYS.max, trashCap) : TRASH_RETENTION_DAYS.max}
                disabled={!owner || update.isPending}
                label={t('wsSettings.trashRetention')}
                onCommit={(n) => save({ trashRetentionDays: n })}
              />
            </Row>
            <Row title={t('wsSettings.reviewInterval')} help={t('wsSettings.reviewIntervalDesc')} stack>
              <Select
                value={s.reviewIntervalDays ? String(s.reviewIntervalDays) : 'off'}
                options={reviewOptions}
                disabled={!owner || update.isPending}
                label={t('wsSettings.reviewInterval')}
                onChange={(v) => save({ reviewIntervalDays: v === 'off' ? null : Number(v) })}
              />
            </Row>
          </Group>

          {can.manage && (
            <Group title={t('wsSettings.groupAudit')}>
              <Row
                title={t('wsSettings.auditRetention')}
                desc={t('wsSettings.auditRetentionDesc', { min: AUDIT_RETENTION_DAYS.min, max: AUDIT_RETENTION_DAYS.max })}
              >
                <DaysInput
                  value={s.auditRetentionDays}
                  min={AUDIT_RETENTION_DAYS.min}
                  max={AUDIT_RETENTION_DAYS.max}
                  disabled={!owner || update.isPending}
                  label={t('wsSettings.auditRetention')}
                  onCommit={(n) => save({ auditRetentionDays: n })}
                />
              </Row>
            </Group>
          )}
        </>
      )}
      {ws.role !== 'guest' && <SidebarOrderGroup ws={ws} />}
      <WorkspaceUsage wsId={ws.id} />
    </>
  )
}

// ---------------------------------------------------------------------------
// Sharing: "no public links" switch + the list of public pages
// ---------------------------------------------------------------------------

/** "Require two-step verification" (docs/adr/1112-*): owners and admins switch it; members see it. */
function TwoFactorPolicyGroup({ ws, can, policy }: { ws: WorkspaceDTO; can: WorkspaceCapabilities; policy: TwoFactorPolicyDTO }) {
  const t = useT()
  const set = useSetTwoFactorPolicy(ws.id)
  const [error, setError] = useState<string | null>(null)
  const manage = can.manage
  const canTurnOn = policy.available && policy.selfSatisfied
  const save = (input: { required: boolean; graceDays?: number }) => {
    setError(null)
    set.mutate(input, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
  }
  const graceOptions = [0, 1, 3, 7, 14, 30].map((d) => ({
    value: String(d),
    label: d === 0 ? t('wsTwoFactor.graceNone') : t('wsTwoFactor.graceDays', { count: d }),
  }))
  if (!graceOptions.some((o) => o.value === String(policy.graceDays))) {
    graceOptions.push({ value: String(policy.graceDays), label: t('wsTwoFactor.graceDays', { count: policy.graceDays }) })
  }
  const without = policy.membersWithout
  return (
    <Group title={t('wsTwoFactor.group')}>
      <Row
        id="twoFactorRequired"
        title={t('wsTwoFactor.title')}
        help={t('wsTwoFactor.desc')}
        desc={
          <>
            {t('wsTwoFactor.effect')}
            {!policy.available && <span className="mt-1 block">{t('wsTwoFactor.unavailable')}</span>}
            {policy.available && !policy.selfSatisfied && !policy.required && manage && (
              <span className="mt-1 block text-ink">
                {t('wsTwoFactor.selfFirst')}{' '}
                <Link to={`/w/${ws.id}/settings#security`} className="nd-tap inline-block font-medium underline underline-offset-2">
                  {t('wsTwoFactor.selfFirstLink')}
                </Link>
              </span>
            )}
            {policy.required && policy.deadline && (
              <span className="mt-1 block">
                {new Date(policy.deadline).getTime() > Date.now()
                  ? t('wsTwoFactor.deadlineFuture', { date: fmtDateTime(policy.deadline) })
                  : t('wsTwoFactor.deadlinePast', { date: fmtDateTime(policy.deadline) })}
              </span>
            )}
          </>
        }
      >
        <Toggle
          checked={policy.required}
          disabled={!manage || set.isPending || (!policy.required && !canTurnOn)}
          label={t('wsTwoFactor.title')}
          onChange={(v) => save({ required: v, graceDays: policy.graceDays })}
        />
      </Row>
      <Row title={t('wsTwoFactor.grace')} help={t('wsTwoFactor.graceDesc')} stack>
        <Select
          value={String(policy.graceDays)}
          options={graceOptions}
          disabled={!manage || set.isPending}
          label={t('wsTwoFactor.grace')}
          onChange={(v) => save({ required: policy.required, graceDays: Number(v) })}
        />
      </Row>
      {manage && without && (
        <Row
          title={t('wsTwoFactor.withoutTitle', { count: without.count })}
          desc={
            without.count === 0
              ? t('wsTwoFactor.withoutNone')
              : without.members.map((m) => m.name).join(', ') + (without.count > without.members.length ? ' …' : '')
          }
        />
      )}
      {error && (
        <p role="alert" className="px-4 pb-2 text-xs text-red-600">
          {error}
        </p>
      )}
    </Group>
  )
}

function SharingTab({ ws, can }: { ws: WorkspaceDTO; can: WorkspaceCapabilities }) {
  const t = useT()
  const settings = useWorkspaceSettings(ws.id)
  const update = useUpdateWorkspaceSettings(ws.id)
  const shared = useSharedList(ws.id)
  const bulk = useBulkUnpublish(ws.id)
  const [confirmOff, setConfirmOff] = useState(false)
  const [alsoUnpublish, setAlsoUnpublish] = useState(true)
  const [confirmAll, setConfirmAll] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const disabled = settings.data?.settings.publicSharingDisabled ?? false
  const items = shared.data?.items ?? []
  // Rules for new links (docs/adr/1172-*): default expiry and "password required".
  const defaultDays = settings.data?.settings.shareDefaultExpiryDays ?? null
  const expiryOptions = [
    { value: 'off', label: t('shareLink.never') },
    ...[1, 7, 30, 90].map((d) => ({ value: String(d), label: t('shareLink.days', { count: d }) })),
  ]
  if (defaultDays && !expiryOptions.some((o) => o.value === String(defaultDays))) {
    expiryOptions.push({ value: String(defaultDays), label: t('shareLink.days', { count: defaultDays }) })
  }
  const savePolicy = (patch: { shareDefaultExpiryDays?: number | null; sharePasswordRequired?: boolean }) => {
    setError(null)
    update.mutate(patch, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
  }

  return (
    <>
      {/* What is open to the web now, then the rules for what comes. */}
      <ListGroup
        title={t('wsSettings.publicPages', { count: items.length })}
        testId="public-pages"
        action={
          items.length > 0 && (
            <ConfirmPopover
              open={confirmAll}
              onCancel={() => setConfirmAll(false)}
              onConfirm={() => {
                setConfirmAll(false)
                bulk.mutate(undefined, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
              }}
              message={t('wsSettings.unpublishAllConfirm', { count: items.length })}
              confirmLabel={t('wsSettings.unpublishAll')}
            >
              <Button size="sm" variant="danger" busy={bulk.isPending} onClick={() => setConfirmAll(true)}>
                {t('wsSettings.unpublishAll')}
              </Button>
            </ConfirmPopover>
          )
        }
      >
        {shared.isLoading ? (
          <Loading />
        ) : items.length === 0 ? (
          <p className="px-2 py-2 text-sm text-sub">{t('wsSettings.noPublicPages')}</p>
        ) : (
          items.map((it) => <PublicRow key={it.id} wsId={ws.id} item={it} />)
        )}
      </ListGroup>
      <p className="mb-6 mt-2 px-4 text-xs leading-relaxed text-sub">{t('wsSettings.publicListNote')}</p>
      <SaveError text={error} />

      <Group title={t('wsSettings.groupPublicRules')}>
        <Row title={t('wsSettings.publicOff')} desc={t('wsSettings.publicOffDesc')}>
          <Toggle
            checked={disabled}
            disabled={!can.editSettings || update.isPending}
            label={t('wsSettings.publicOff')}
            onChange={(v) => {
              setError(null)
              if (v) setConfirmOff(true)
              else update.mutate({ publicSharingDisabled: false }, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
            }}
          />
        </Row>
        <Row title={t('wsSettings.shareDefaultExpiry')} desc={t('wsSettings.shareDefaultExpiryDesc')} stack>
          <Select
            value={defaultDays ? String(defaultDays) : 'off'}
            options={expiryOptions}
            disabled={!can.editSettings || update.isPending || !settings.data}
            label={t('wsSettings.shareDefaultExpiry')}
            onChange={(v) => savePolicy({ shareDefaultExpiryDays: v === 'off' ? null : Number(v) })}
          />
        </Row>
        <Row title={t('wsSettings.sharePasswordRequired')} desc={t('wsSettings.sharePasswordRequiredDesc')}>
          <Toggle
            checked={settings.data?.settings.sharePasswordRequired ?? false}
            disabled={!can.editSettings || update.isPending || !settings.data}
            label={t('wsSettings.sharePasswordRequired')}
            onChange={(v) => savePolicy({ sharePasswordRequired: v })}
          />
        </Row>
      </Group>

      <Modal open={confirmOff} onClose={() => setConfirmOff(false)} title={t('wsSettings.publicOffTitle')}>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-sub">{t('wsSettings.publicOffBody')}</p>
          {items.length > 0 && (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" checked={alsoUnpublish} onChange={(e) => setAlsoUnpublish(e.target.checked)} />
              {t('wsSettings.publicOffAlso', { count: items.length })}
            </label>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmOff(false)}>{t('common.cancel')}</Button>
            <Button
              variant="dangerFill"
              busy={update.isPending}
              onClick={() =>
                update.mutate(
                  { publicSharingDisabled: true, ...(alsoUnpublish && items.length > 0 ? { unpublishExisting: true } : {}) },
                  {
                    onSuccess: () => setConfirmOff(false),
                    onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))),
                  },
                )
              }
            >
              {t('wsSettings.publicOffConfirm')}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}

function PublicRow({ wsId, item }: { wsId: string; item: { id: string; title: string; icon: string | null; updatedAt: string; exposedCount?: number } }) {
  const t = useT()
  const unshare = useUnshare(item.id)
  const name = item.title || t('common.untitled')
  const remove = async () => {
    if (await askConfirm(t('wsSettings.unpublishConfirm', { name }), t('wsSettings.unpublish'))) unshare.mutate()
  }
  return (
    <div className="nd-row nd-row-press">
      <Link to={`/w/${wsId}/p/${item.id}`} className="nd-row-main gap-2.5">
        <span className="flex w-5 shrink-0 justify-center text-[0.9375rem] leading-none text-sub">{item.icon ?? <GlobeIcon size={16} />}</span>
        <RowText
          title={name}
          sub={item.exposedCount !== undefined ? t('wsSettings.exposedCount', { count: item.exposedCount }) : undefined}
        />
      </Link>
      <Button size="sm" variant="danger" busy={unshare.isPending} onClick={() => void remove()} aria-label={`${t('wsSettings.unpublish')}: ${name}`} className="relative">
        {t('wsSettings.unpublish')}
      </Button>
    </div>
  )
}

/**
 * Sidebar order (docs/adr/2591-*): the shared section's top level by title (the workspace's, any member)
 * and the caller's private section (their own).
 */
function SidebarOrderGroup({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const set = useRootSort(ws.id)
  const [error, setError] = useState<string | null>(null)
  const change = (section: 'shared' | 'private', on: boolean) => {
    setError(null)
    set.mutate({ section, childSort: on ? 'title' : 'manual' }, { onError: (e) => setError(errText(e, t('wsSettings.saveFailed'))) })
  }
  return (
    <Group title={t('sidebarOrder.group')}>
      <Row id="rootSortShared" title={t('sidebarOrder.sharedTitle')} help={t('sidebarOrder.sharedDesc')}>
        <Toggle
          checked={ws.rootSort?.shared === 'title'}
          disabled={set.isPending}
          label={t('sidebarOrder.sharedTitle')}
          onChange={(v) => change('shared', v)}
        />
      </Row>
      <Row id="rootSortPrivate" title={t('sidebarOrder.privateTitle')} help={t('sidebarOrder.privateDesc')}>
        <Toggle
          checked={ws.rootSort?.private === 'title'}
          disabled={set.isPending}
          label={t('sidebarOrder.privateTitle')}
          onChange={(v) => change('private', v)}
        />
      </Row>
      {error && (
        <p role="alert" className="px-4 pb-2 text-xs text-red-600">
          {error}
        </p>
      )}
    </Group>
  )
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

const AUDIT_GROUPS = [
  '',
  'member',
  'invite',
  'share',
  'page',
  'instructions',
  'content',
  'export',
  'workspace',
  'agent',
  'settings',
  'webhook',
  'guests',
] as const

function summarize(v: Record<string, unknown> | null): string {
  if (!v) return ''
  return Object.entries(v)
    .map(([k, x]) => `${k}: ${Array.isArray(x) ? x.join(', ') : x === null ? '—' : String(x)}`)
    .join(' · ')
}

function AuditRow({ e }: { e: AuditEventDTO }) {
  const t = useT()
  const change = [summarize(e.before), summarize(e.after)].filter(Boolean)
  return (
    <li className="nd-row items-start! py-2!">
      <span className="flex min-w-0 flex-1 flex-col [overflow-wrap:anywhere]">
        <span>
          {t(`audit.action.${e.action}` as TKey)}
          {e.target?.label && <span className="text-sub"> · {e.target.label}</span>}
        </span>
        <span className="text-xs leading-relaxed text-sub">
          {e.actor.name || t('audit.unknownActor')}
          {e.viaClient && ` ${t('audit.via', { client: e.viaClient })}`}
          {change.length > 0 && <span> · {change.join(' → ')}</span>}
        </span>
      </span>
      <time dateTime={e.createdAt} title={fmtDateTime(e.createdAt)} className="shrink-0 text-xs leading-5 tabular-nums text-sub">
        {fmtDate(e.createdAt, { timeStyle: 'short' })}
      </time>
    </li>
  )
}

function AuditTab({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const members = useMembers(ws.id)
  const [action, setAction] = useState('')
  const [actorId, setActorId] = useState('')
  const log = useAuditLog(ws.id, { action, actorId })
  const events = log.data?.pages.flatMap((p) => p.events) ?? []
  const retention = log.data?.pages[0]?.retentionDays
  // one surface per day: the date is said once instead of in every row
  const days: { day: string; events: AuditEventDTO[] }[] = []
  for (const e of events) {
    const day = fmtDate(e.createdAt, { dateStyle: 'long' })
    if (days.at(-1)?.day === day) days.at(-1)!.events.push(e)
    else days.push({ day, events: [e] })
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2 px-4">
        <SelectInput value={action} aria-label={t('audit.filterAction')} onChange={(e) => setAction(e.target.value)}>
          {AUDIT_GROUPS.map((g) => (
            <option key={g} value={g}>
              {t(`audit.group.${g || 'all'}` as TKey)}
            </option>
          ))}
        </SelectInput>
        <SelectInput value={actorId} aria-label={t('audit.filterActor')} onChange={(e) => setActorId(e.target.value)}>
          <option value="">{t('audit.everyone')}</option>
          {(members.data ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </SelectInput>
      </div>
      {log.isLoading ? (
        <Loading />
      ) : log.isError ? (
        <Notice tone="danger">{errText(log.error, t('common.unknownError'))}</Notice>
      ) : events.length === 0 ? (
        <EmptyState icon={<HistoryIcon size={20} />} title={t('audit.empty')} />
      ) : (
        days.map((d) => (
          <ListGroup key={d.day} title={d.day}>
            <ul>
              {d.events.map((e) => (
                <AuditRow key={e.id} e={e} />
              ))}
            </ul>
          </ListGroup>
        ))
      )}
      {log.hasNextPage && (
        <Button className="self-center" busy={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>
          {t('audit.more')}
        </Button>
      )}
      <p className="px-4 text-xs leading-relaxed text-sub">
        {t('audit.contentNote')} {retention && t('audit.retention', { count: retention })}
      </p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Review: documents past their review date
// ---------------------------------------------------------------------------

function ReviewList({ wsId, title, items, empty, note, kind }: { wsId: string; title: ReactNode; items: ReviewDueItemDTO[]; empty: string; note?: string; kind: 'stale' | 'archive' | 'living' }) {
  const t = useT()
  return (
    <div>
      <ListGroup title={title}>
        {items.length === 0 ? (
          <p className="px-2 py-2 text-sm text-sub">{empty}</p>
        ) : (
          items.map((it) => (
            <Link key={it.id} to={`/w/${wsId}/p/${it.id}`} className="nd-row">
              <span className="flex w-5 shrink-0 justify-center text-[0.9375rem] leading-none text-sub">{it.icon ?? <FileTextIcon size={16} />}</span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{it.title || t('common.untitled')}</span>
                <span className="text-xs leading-4 text-sub">
                  {it.owner ? t('review.ownerIs', { name: it.owner.name }) : t('review.noOwner')} ·{' '}
                  {it.reviewedAt ? t('review.lastReviewed', { date: fmtDate(it.reviewedAt) }) : t('review.neverReviewed')} ·{' '}
                  {t('review.reads', { count: it.reads30 })}
                  {kind === 'stale' && <> · {t('review.minutes', { count: it.estMinutes })}</>}
                </span>
              </span>
              {kind === 'stale' && (
                <span className="shrink-0 text-xs tabular-nums text-sub" title={t('review.scoreTitle', { p: `${Math.round(it.pStale * 100)}%`, date: it.dueOn })}>
                  {t('review.score', { score: it.score.toFixed(2) })}
                </span>
              )}
            </Link>
          ))
        )}
      </ListGroup>
      {note && <p className="mt-2 px-4 text-xs leading-relaxed text-sub">{note}</p>}
    </div>
  )
}

function ReviewTab({ ws, can }: { ws: WorkspaceDTO; can: WorkspaceCapabilities }) {
  const t = useT()
  const [mine, setMine] = useState(false)
  const [help, setHelp] = useState(false)
  const due = useReviewDue(ws.id, mine)
  const interval = due.data?.intervalDays ?? null

  if (due.isLoading) return <Loading />
  if (interval == null) {
    return (
      <EmptyState
        icon={<ClockIcon size={20} />}
        title={t('review.off')}
        hint={t('wsSettings.reviewIntervalDesc')}
        action={
          can.editSettings && (
            <Link to={{ search: '?tab=general' }} className={buttonClass()}>
              {t('review.turnOn')}
            </Link>
          )
        }
      />
    )
  }
  const items = due.data?.items ?? []
  const totalMinutes = items.reduce((n, i) => n + i.estMinutes, 0)
  return (
    <div className="flex flex-col gap-2">
      <div>
        <div className="flex items-center gap-2 px-4 text-sm text-ink">
          <span className="flex flex-1 items-center gap-1">
            {t('review.onlyMine')}
            <HelpButton open={help} onToggle={() => setHelp((v) => !v)} about={t('wsSettings.tabReview')} />
          </span>
          <Toggle checked={mine} onChange={setMine} label={t('review.onlyMine')} />
        </div>
        {help && (
          <div className="mt-2 flex flex-col gap-1 px-4 text-xs leading-relaxed text-sub">
            <p>{t('review.intro', { count: interval })}</p>
            <p>{t('review.webhookNote')}</p>
          </div>
        )}
      </div>
      <ReviewList
        wsId={ws.id}
        title={
          <>
            {t('review.priority', { count: items.length })}
            {items.length > 0 && <span className="ml-2 font-normal">{t('review.totalMinutes', { count: totalMinutes })}</span>}
          </>
        }
        items={items}
        empty={t('review.empty')}
        kind="stale"
      />
      <ReviewList wsId={ws.id} title={t('review.archive')} items={due.data?.archive ?? []} empty={t('review.archiveEmpty')} note={t('review.archiveNote')} kind="archive" />
      <ReviewList wsId={ws.id} title={t('review.living')} items={due.data?.living ?? []} empty={t('review.livingEmpty')} note={t('review.livingNote')} kind="living" />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Danger zone
// ---------------------------------------------------------------------------

function DangerTab({ ws }: { ws: WorkspaceDTO }) {
  const t = useT()
  const restoreDays = useWorkspaceRestoreDays()
  const [danger, setDanger] = useState<DangerAction>(null)
  const owner = ws.role === 'owner'
  return (
    <>
      <Group title={t('wsDanger.section')}>
        <Row title={t('wsDanger.leave')} desc={t('wsSettings.leaveDesc')}>
          <Button size="sm" icon={<LogOutIcon size={14} />} onClick={() => setDanger('leave')}>
            {t('wsDanger.leave')}
          </Button>
        </Row>
        {owner && (
          <Row title={t('wsSettings.transferTitle')} desc={t('wsSettings.transferDesc')}>
            <Button size="sm" icon={<UsersIcon size={14} />} onClick={() => setDanger('transfer')}>
              {t('wsDanger.transfer')}
            </Button>
          </Row>
        )}
        {owner && (
          <Row title={t('wsSettings.deleteTitle')} desc={t('wsSettings.deleteDesc', { days: restoreDays })}>
            <Button size="sm" variant="danger" icon={<TrashIcon size={14} />} onClick={() => setDanger('delete')}>
              {t('wsDanger.delete')}
            </Button>
          </Row>
        )}
      </Group>
      {!owner && (
        <p className="mb-6 flex items-center gap-1.5 px-4 text-xs text-sub">
          <RoleBadge role={ws.role} /> {t('wsSettings.dangerOwnerOnly')}
        </p>
      )}
      <DeletedWorkspacesList />
      <WorkspaceDangerDialogs action={danger} onAction={setDanger} wsId={ws.id} workspace={ws} />
    </>
  )
}
