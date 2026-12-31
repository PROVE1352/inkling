import { useState } from 'react'
import { Link } from 'react-router'
import { NOTIFICATION_LEVELS, type EmailDigestMode, type NotificationLevel, type SubscriptionDTO } from '@inkling/shared'
import { ApiError } from '../api'
import {
  useNotificationSettings,
  useSetPageSubscription,
  useSetWorkspaceNotificationLevel,
  useUpdateNotificationSettings,
} from '../notificationsApi'
import { useT } from '../i18n'
import { CheckIcon, RestoreIcon, XIcon } from './Icons'
import { RowMenu } from './RowMenu'
import { Group, Row, Select, Toggle } from './SettingsRows'
import { levelDesc, levelLabel, levelOptions } from './notifLevel'
import { Spinner } from './Spinner'
import { RowText } from './ui/Group'
import { Notice } from './ui/Notice'

// Settings → Notifications (docs/adr/1000-*, 1001-*): mail choices (stored on the server) and the
// list of pages/workspaces I set a notification level on.
export function NotificationSettings() {
  const t = useT()
  const settings = useNotificationSettings()
  const update = useUpdateNotificationSettings()
  const [error, setError] = useState<string | null>(null)

  const onError = (err: unknown) => setError(err instanceof ApiError ? err.message : t('notifSettings.saveFailed'))
  const patch = (input: { emailInstant?: boolean; emailDigest?: EmailDigestMode; threadAutoFollow?: boolean; threadReplies?: boolean; agentHandoffCopy?: boolean }) => {
    setError(null)
    update.mutate(input, { onError })
  }

  const data = settings.data
  if (settings.isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Spinner size={18} />
      </div>
    )
  }
  if (!data) {
    return (
      <div className="mb-6">
        <Notice tone="danger">{t('notifSettings.loadFailed')}</Notice>
      </div>
    )
  }
  return (
    <>
      {error && (
        <div className="mb-6">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {/* nothing to choose on a server without mail: one line instead of two dead controls */}
      <Group title={t('notifSettings.groupMail')} empty={data.mailAvailable ? undefined : t('notifSettings.noMail')}>
        {data.mailAvailable && (
          <>
            <Row id="emailInstant" title={t('notifSettings.emailInstant')} help={t('notifSettings.emailInstantDesc')}>
              <Toggle label={t('notifSettings.emailInstant')} checked={data.emailInstant} onChange={(v) => patch({ emailInstant: v })} />
            </Row>
            <Row id="emailDigest" title={t('notifSettings.emailDigest')} help={t('notifSettings.emailDigestDesc')} stack>
              <Select<EmailDigestMode>
                label={t('notifSettings.emailDigest')}
                value={data.emailDigest}
                onChange={(v) => patch({ emailDigest: v })}
                options={[
                  { value: 'off', label: t('notifSettings.digestOff') },
                  { value: 'daily', label: t('notifSettings.digestDaily') },
                  { value: 'weekly', label: t('notifSettings.digestWeekly') },
                ]}
              />
            </Row>
          </>
        )}
      </Group>
      <Group title={t('notifSettings.groupThreads')}>
        {/* Followed comment threads (docs/adr/1412-*) */}
        <Row id="threadAutoFollow" title={t('notifSettings.threadAutoFollow')} help={t('notifSettings.threadAutoFollowDesc')}>
          <Toggle label={t('notifSettings.threadAutoFollow')} checked={data.threadAutoFollow} onChange={(v) => patch({ threadAutoFollow: v })} />
        </Row>
        <Row id="threadReplies" title={t('notifSettings.threadReplies')} help={t('notifSettings.threadRepliesDesc')}>
          <Toggle label={t('notifSettings.threadReplies')} checked={data.threadReplies} onChange={(v) => patch({ threadReplies: v })} />
        </Row>
        {/* copies of hand-offs to my agent connections (docs/adr/1863-*) */}
        <Row id="agentHandoffCopy" title={t('notifSettings.agentHandoffCopy')} help={t('notifSettings.agentHandoffCopyDesc')}>
          <Toggle label={t('notifSettings.agentHandoffCopy')} checked={data.agentHandoffCopy === true} onChange={(v) => patch({ agentHandoffCopy: v })} />
        </Row>
      </Group>
      <Group
        title={t('notifSettings.subscriptions')}
        empty={data.subscriptions.length === 0 ? t('notifSettings.noSubscriptions') : undefined}
        help={
          <>
            <p>{t('notifSettings.subscriptionsDesc')}</p>
            <dl className="mt-2 flex flex-col gap-1.5">
              {NOTIFICATION_LEVELS.map((l) => (
                <div key={l}>
                  <dt className="font-medium text-ink">{levelLabel(l)}</dt>
                  <dd>{levelDesc(l)}</dd>
                </div>
              ))}
            </dl>
          </>
        }
      >
        {data.subscriptions.length > 0 && (
          <ul className="px-2 py-0.5" data-testid="notif-subscriptions">
            {data.subscriptions.map((s) => (
              <SubscriptionRow key={`${s.workspaceId}:${s.rootPageId ?? ''}`} sub={s} onError={onError} />
            ))}
          </ul>
        )}
      </Group>
    </>
  )
}

function SubscriptionRow({ sub, onError }: { sub: SubscriptionDTO; onError: (err: unknown) => void }) {
  const t = useT()
  const setPage = useSetPageSubscription()
  const setWs = useSetWorkspaceNotificationLevel()
  const busy = setPage.isPending || setWs.isPending
  const isWorkspace = sub.rootPageId === null

  const changeLevel = (level: NotificationLevel) => {
    if (sub.rootPageId === null) {
      setWs.mutate({ workspaceId: sub.workspaceId, level, agentDigest: sub.agentDigest }, { onError })
    } else {
      // Resend subtree/agentDigest so changing the level keeps the rest of the row.
      setPage.mutate(
        { pageId: sub.rootPageId, input: { level, subtree: sub.subtree, agentDigest: sub.agentDigest } },
        { onError },
      )
    }
  }

  // Remove = inherit again for a page; a workspace row goes back to the default level.
  const remove = () => {
    if (sub.rootPageId === null) setWs.mutate({ workspaceId: sub.workspaceId, level: 'mentions', agentDigest: false }, { onError })
    else setPage.mutate({ pageId: sub.rootPageId, input: { level: null } }, { onError })
  }

  const details = [
    sub.workspaceName,
    isWorkspace ? null : sub.subtree ? t('notifSettings.pageAndSubpages') : t('notifSettings.pageOnly'),
    sub.agentDigest ? t('notifSettings.agentDigest') : null,
  ].filter(Boolean)

  const name = isWorkspace ? t('notifSettings.wholeWorkspace') : sub.rootTitle || t('common.untitled')
  const canRemove = !(isWorkspace && sub.level === 'mentions' && !sub.agentDigest)
  const text = <RowText title={name} sub={<span className="truncate">{details.join(' · ')}</span>} />
  return (
    <li className="nd-row nd-row-press py-1.5!">
      {isWorkspace ? (
        text
      ) : (
        <Link to={`/w/${sub.workspaceId}/p/${sub.rootPageId}`} className="nd-row-main">
          {text}
        </Link>
      )}
      <span className="relative">
        <RowMenu
          label={`${t('notifSettings.level')}: ${name}`}
          disabled={busy}
          groups={[
            levelOptions().map((o) => ({
              id: o.value,
              label: o.label,
              icon: o.value === sub.level ? <CheckIcon size={16} /> : null,
              checked: o.value === sub.level,
              state: '',
              onSelect: () => o.value !== sub.level && changeLevel(o.value),
            })),
            canRemove
              ? [{ id: 'remove', label: t(isWorkspace ? 'notifSettings.resetDefault' : 'common.remove'), icon: isWorkspace ? <RestoreIcon size={16} /> : <XIcon size={16} />, onSelect: remove }]
              : [],
          ]}
        >
          {levelLabel(sub.level)}
        </RowMenu>
      </span>
    </li>
  )
}
