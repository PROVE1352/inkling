import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useMatch, useNavigate } from 'react-router'
import type { NotificationDTO } from '@inkling/shared'
import { useMarkRead, useWorkspaceRestoreDays } from '../api'
import { useBellItems, useClearNotifications, useReadOpenPage } from '../notificationsApi'
import { useDismiss } from '../lib/useDismiss'
import { relativeTime } from '../lib/time'
import { COMMENT_TYPES, commentPreview } from '../lib/commentMarkup'
import { focusAfter, isDueToday, isUnread, notificationPath } from '../lib/notificationItems'
import { fmtDate, t, useT } from '../i18n'
import { AgentIcon, AlarmIcon, BellIcon, ClockIcon, DatabaseIcon, EditIcon, PlugIcon, SplitIcon, TrashIcon, UsersIcon, XIcon } from './Icons'
import { useSaveLater } from '../laterApi'
import { toast } from '../lib/toast'
import { AgentPendingLine } from './AgentPendingLine'
import { WorkspaceAvatar } from './WorkspaceAvatar'
import { IconButton } from './ui/Button'
import { EmptyState } from './ui/EmptyState'

/** The bold line: the page, else the workspace the item is about. */
function titleOf(n: NotificationDTO): string {
  if (n.type === 'backup_failed') return t('notifications.backupTitle')
  if (n.pageId) return n.pageTitle === null ? t('notifications.deletedPage') : n.pageTitle.trim() || t('common.untitled')
  return n.workspaceName ?? t('notifications.workspaceFallback')
}

// The line under it: what happened. The switch is exhaustive over NotificationType, so a new type fails
// typecheck until it has a line.
function describe(n: NotificationDTO, restoreDays: number): string {
  const actor = n.actorName ?? t('notifications.someone')
  switch (n.type) {
    case 'workspace_added':
      return t('notifications.workspaceAdded', { actor })
    case 'webhook_disabled':
      return t('notifications.webhookDisabled')
    case 'workspace_deleted':
      // no navigation target: the workspace is gone for members (owners restore it in Settings)
      return t('notifications.workspaceDeleted', { actor, days: restoreDays })
    case 'workspace_owner':
      return t('accountLifecycle.notifOwner')
    case 'agent_workspace':
      // one of the person's own agent connections made it (create_workspace, docs/adr/2596-*)
      // (the "via <client>" suffix below names the connection)
      return t('notifications.agentWorkspace')
    case 'backup_failed':
      return t('notifications.backupFailed')
    case 'reminder':
      // written on the day it was due: "due today" would be wrong tomorrow
      return isDueToday(n)
        ? t('notifications.reminderDue')
        : t('notifications.reminderWas', { date: fmtDate(n.createdAt, { month: 'long', day: 'numeric' }) })
    case 'comment_mention':
    case 'doc_mention':
      return t('notifications.mentioned', { actor })
    case 'comment':
      return t('notifications.commented', { actor })
    case 'comment_reply':
      return t('notifications.replied', { actor })
    case 'page_owner':
      return t('notifications.pageOwner', { actor })
    case 'task_assigned':
      return t('notifications.taskAssigned', { actor })
    case 'page_update':
      // Repeated edits collapse into one item: "3 updates" instead of one actor.
      return (n.count ?? 1) > 1 ? t('notifications.pageUpdates', { count: n.count ?? 1 }) : t('notifications.pageUpdate', { actor })
    case 'agent_digest':
      return t('notifications.agentDigest')
    case 'approval_request':
      return n.ownAgent && n.via ? t('notifications.approvalOwnAgent', { client: n.via }) : t('notifications.approvalRequest', { actor })
    case 'approval_result':
      // no actor: the person decided on their own agent's suggestion, or a rule did
      return n.actorName ? t('notifications.approvalResult', { actor }) : t('notifications.approvalResultOwn')
    case 'large_page':
      return t('notifications.largePage')
    case 'later_reminder':
      return t('notifications.laterReminder')
    case 'agent_question':
      return n.via ? t('notifications.agentQuestion', { client: n.via }) : t('notifications.agentQuestionUnnamed')
    case 'question_answer':
      // mine, kept because the connection that asked is gone (docs/adr/3073-*)
      return n.ownAgent ? t('notifications.questionAnswerKept') : t('notifications.questionAnswer', { actor })
    case 'task_ended': {
      const outcome = n.ended ? t(`taskEnd.${n.ended.outcome}`) : ''
      if (n.ended?.why === 'joined') return t('notifications.taskEndedNext', { outcome })
      if (n.ended?.outcome === 'done') return n.ownAgent ? t('notifications.taskDoneOwn', { client: n.via ?? t('rowClaim.agent') }) : t('notifications.taskDone', { actor })
      return n.ownAgent ? t('notifications.taskEndedOwn', { client: n.via ?? t('rowClaim.agent'), outcome }) : t('notifications.taskEnded', { actor, outcome })
    }
    default: {
      const never: never = n.type
      return String(never)
    }
  }
}

const AMBER = 'text-amber-700 dark:text-amber-400'
const RED = 'text-red-600 dark:text-red-400'

/** `via` markers that are not an agent connection (apps/server/src/agentVia.ts). */
const NOT_AGENTS = /^(public form$|automation: )/

/** Written through an agent connection, or by an agent of my own. */
const byAgent = (n: NotificationDTO): boolean =>
  n.type === 'agent_digest' || n.type === 'agent_workspace' || (!!n.via && !NOT_AGENTS.test(n.via)) || (n.type === 'approval_result' && !n.actorName)

/** Three looks: the letter tile of a person (as on the activity screen), the agents' sign, a line icon for the app's own news. */
function ItemIcon({ n }: { n: NotificationDTO }): ReactNode {
  const tile = (icon: ReactNode, look = 'bg-hover text-sub') => <span className={`grid size-5 place-items-center rounded-[28%] ${look}`}>{icon}</span>
  switch (n.type) {
    case 'reminder':
      return tile(<AlarmIcon size={14} />, `bg-hover ${AMBER}`)
    case 'later_reminder':
      return tile(<ClockIcon size={14} />, `bg-hover ${AMBER}`)
    case 'webhook_disabled':
      return tile(<PlugIcon size={14} />, `bg-hover ${RED}`)
    case 'backup_failed':
      return tile(<DatabaseIcon size={14} />, `bg-hover ${RED}`)
    case 'workspace_deleted':
      return tile(<TrashIcon size={14} />, `bg-hover ${RED}`)
    case 'large_page':
      return tile(<SplitIcon size={14} />)
    case 'workspace_owner':
      return tile(<UsersIcon size={14} />)
    default:
      if (byAgent(n)) return tile(<AgentIcon size={14} />, 'bg-accent-soft text-accent')
      return n.actorName ? <WorkspaceAvatar name={n.actorName} size={20} /> : tile(<EditIcon size={14} />)
  }
}

/** "×3" for collapsed repeats (page_update already says "3 updates" in its text). */
function repeatSuffix(n: NotificationDTO): string | null {
  const c = n.count ?? 1
  if (c <= 1 || n.type === 'page_update') return null
  return t('notifications.times', { count: c })
}

/** "Mark all read", "Clear read". */
const HEAD_ACTION =
  'nd-tap shrink-0 rounded-md px-2 py-1 text-xs font-medium text-sub transition-colors enabled:hover:bg-hover enabled:hover:text-ink disabled:opacity-40'

// Global notification bell (M13) — all my notifications regardless of workspace. Placed by AppLayout over the
// screen below the banners, in the space every top bar leaves at its right end (pr-14).
export function NotificationBell({ wsId }: { wsId: string }) {
  useT()
  const navigate = useNavigate()
  const { notifications: list, unread } = useBellItems()
  const restoreDays = useWorkspaceRestoreDays()
  const markRead = useMarkRead()
  const saveLater = useSaveLater()
  const clear = useClearNotifications()
  useReadOpenPage(useMatch('/w/:wsId/p/:pageId')?.params.pageId)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useDismiss(ref, open, () => setOpen(false))

  const openItem = (n: NotificationDTO) => {
    if (!n.read) markRead.mutate([n.id])
    setOpen(false)
    const to = notificationPath(n, wsId)
    if (to) navigate(to)
  }

  // Clearing an item with the keyboard on it: the next item has the focus, so Delete can be pressed again.
  const listRef = useRef<HTMLUListElement>(null)
  const focusNext = useRef<string | null>(null)
  useEffect(() => {
    const id = focusNext.current
    if (id === null) return
    focusNext.current = null
    const row = listRef.current?.querySelector<HTMLElement>(`[data-notif="${CSS.escape(id)}"] [data-notif-open]`)
    ;(row ?? ref.current?.querySelector<HTMLElement>('[aria-expanded]'))?.focus()
  }, [list])
  const clearItem = (n: NotificationDTO, focus: boolean) => {
    if (focus) focusNext.current = focusAfter(list.map((x) => x.id), n.id) ?? ''
    clear({ ids: [n.id] })
  }
  const onItemKey = (e: KeyboardEvent, n: NotificationDTO) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return
    e.preventDefault()
    clearItem(n, true)
  }
  const hasRead = list.some((n) => !isUnread(n))

  return (
    <div
      ref={ref}
      className="absolute right-3 top-0 z-30 flex h-12 items-center"
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={t('notifications.title')}
        aria-expanded={open}
        title={t('notifications.title')}
        className={`nd-tap relative rounded-md p-1.5 transition-colors duration-150 hover:bg-hover hover:text-ink ${
          open ? 'bg-hover text-ink' : 'text-sub'
        }`}
      >
        <BellIcon size={18} />
        {unread > 0 && (
          <span className="nd-pop absolute -right-0.5 -top-0.5 flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full bg-red-600 px-1 text-xs font-semibold leading-none text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="nd-pop nd-menu absolute right-0 top-full w-96 max-w-[calc(100vw-1.5rem)] origin-top-right overflow-hidden">
          <div className="flex min-h-8 items-center gap-1 pb-1 pl-2 pointer-coarse:min-h-11">
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{t('notifications.title')}</span>
            {/* Both stay in place while there is a list: one that went away would put the other under the pointer. */}
            {list.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={() => markRead.mutate(undefined)}
                  disabled={unread === 0 || markRead.isPending}
                  className={HEAD_ACTION}
                >
                  {t('notifications.markAllRead')}
                </button>
                <button
                  type="button"
                  onClick={() => clear({ read: true })}
                  disabled={!hasRead}
                  data-testid="notif-clear-read"
                  className={HEAD_ACTION}
                >
                  {t('notifications.clearRead')}
                </button>
              </>
            )}
          </div>

          <div className="nd-scroll max-h-[min(28rem,70dvh)]">
            {list.length === 0 ? (
              <EmptyState icon={<BellIcon size={20} />} title={t('notifications.empty')} />
            ) : (
              <ul ref={listRef} className="flex flex-col">
                {list.map((n) => {
                  // Quiet items (agent-written mentions, level "nothing") never count as unread.
                  const unreadItem = isUnread(n)
                  const repeat = repeatSuffix(n)
                  const agentName = n.via && !n.ownAgent && byAgent(n) ? n.via : null
                  const excerpt = n.excerpt ? (COMMENT_TYPES.has(n.type) ? commentPreview(n.excerpt) : n.excerpt) : null
                  // Save for later (docs/adr/1410-*): page notifications only, the target must be a page.
                  const canSave = !!n.pageId && n.type !== 'later_reminder'
                  // A workspace someone added me to that my agents do not see yet (docs/adr/2580-*)
                  const pending = n.type === 'workspace_added' && n.agentsPending && n.workspaceId ? n.workspaceId : null
                  return (
                    <li
                      key={n.id}
                      data-notif={n.id}
                      onKeyDown={(e) => onItemKey(e, n)}
                      className="group/notif relative"
                    >
                      <button
                        type="button"
                        onClick={() => openItem(n)}
                        title={n.quiet ? t('notifications.quiet') : undefined}
                        data-quiet={n.quiet || undefined}
                        data-notif-open
                        aria-keyshortcuts="Delete"
                        className="nd-menu-row flex w-full items-start gap-2.5 py-2 pr-9 text-left hover:bg-hover pointer-coarse:pr-12"
                      >
                        <span aria-hidden className="relative mt-px flex shrink-0">
                          <ItemIcon n={n} />
                          {unreadItem && <span className="absolute -right-1 -top-1 size-2.5 rounded-full bg-accent ring-2 ring-app" />}
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className={`line-clamp-2 break-keep break-words text-sm leading-[1.3125rem] text-ink ${unreadItem ? 'font-semibold' : ''}`}>{titleOf(n)}</span>
                          <span className="text-xs text-sub">
                            {/* an agent is named first: it did it, for the person after it */}
                            {agentName && <span className="font-medium text-ink">{agentName} · </span>}
                            {describe(n, restoreDays)}
                            {n.via && !n.ownAgent && !agentName && ` ${t('comments.via', { client: n.via })}`}
                            {n.forAgent && ` · ${t('notifications.forAgent', { client: n.forAgent })}`}
                            {repeat && ` ${repeat}`}
                            {' · '}
                            <time dateTime={n.createdAt} className="whitespace-nowrap">{relativeTime(n.createdAt)}</time>
                          </span>
                          {excerpt && <span className="truncate text-xs text-ink/80">{excerpt}</span>}
                        </span>
                      </button>
                      {/* With the pointer or the focus on the item. Under a finger clearing alone is there, always: saving
                          for later is in the page or the thread the item opens. */}
                      <div className="absolute right-1.5 top-1.5 flex gap-0.5 rounded-md bg-app opacity-0 transition-opacity focus-within:opacity-100 group-hover/notif:opacity-100 pointer-coarse:bg-transparent pointer-coarse:opacity-100">
                        {canSave && (
                          <IconButton
                            label={t('later.saveNotification')}
                            onClick={() =>
                              saveLater.mutate(
                                { kind: 'notification', notificationId: n.id },
                                {
                                  onSuccess: () => toast({ message: t('later.savedToast') }),
                                  onError: (e) => toast({ message: e instanceof Error ? e.message : String(e) }),
                                },
                              )
                            }
                            data-testid="notif-save-later"
                            className="size-6.5! pointer-coarse:hidden!"
                          >
                            <ClockIcon size={15} />
                          </IconButton>
                        )}
                        <IconButton
                          label={t('notifications.clear')}
                          // a press on it with the keyboard (detail 0) keeps the focus in the list
                          onClick={(e) => clearItem(n, e.detail === 0)}
                          data-testid="notif-clear"
                          className="size-6.5! pointer-coarse:size-9!"
                        >
                          <XIcon size={15} />
                        </IconButton>
                      </div>
                      {pending && (
                        <div className="pb-2 pl-[2.375rem] pr-2">
                          <AgentPendingLine
                            workspaceId={pending}
                            workspaceName={n.workspaceName ?? t('notifications.workspaceFallback')}
                            actorName={n.actorName}
                            small
                          />
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
