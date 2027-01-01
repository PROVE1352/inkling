import type { ClearNotificationsInput, NotificationDTO, NotificationType, PageReadType } from '@inkling/shared'

// What a bell item does, apart from drawing it (components/NotificationBell.tsx, docs/adr/2700-*).

/** Items that point at a workspace, not at a page. */
const WORKSPACE_TYPES: ReadonlySet<NotificationType> = new Set<NotificationType>([
  'workspace_added',
  'webhook_disabled',
  'workspace_owner',
  'agent_workspace',
])

/**
 * Where an item leads, or null when there is nothing to open (a deleted workspace). A comment, a reply or a
 * mention in one opens its thread (`?thread=`, PageView says so when its paragraph is gone); a mention in the
 * body, a task or an edit opens at its section or block (`?block=`).
 */
export function notificationPath(n: NotificationDTO, wsId: string): string | null {
  if (n.type === 'backup_failed') return wsId ? `/w/${wsId}/admin` : null
  const ws = n.workspaceId ?? wsId
  if (!ws || n.type === 'workspace_deleted') return null
  if (n.pageId) {
    const page = `/w/${ws}/p/${n.pageId}`
    if (n.type === 'large_page') return `${page}?split=1`
    if (n.threadId) return `${page}?thread=${encodeURIComponent(n.threadId)}`
    if (n.blockId) return `${page}?block=${encodeURIComponent(n.blockId)}`
    return page
  }
  return WORKSPACE_TYPES.has(n.type) ? `/w/${ws}` : null
}

/** Has the badge of an unread item. Quiet ones (agent-written mentions, level "nothing") never do. */
export const isUnread = (n: NotificationDTO): boolean => !n.read && !n.quiet

/** Does this clear take the item away? The same rule as POST /notifications/clear. */
export const isCleared = (n: NotificationDTO, input: ClearNotificationsInput): boolean =>
  'ids' in input ? input.ids.includes(n.id) : !isUnread(n)

/** The list and the badge without the items that are being cleared (their requests are on the way). */
export function withoutCleared(
  data: { notifications: NotificationDTO[]; unread: number },
  inputs: ClearNotificationsInput[],
): { notifications: NotificationDTO[]; unread: number } {
  if (!inputs.length) return data
  const left = data.notifications.filter((n) => !inputs.some((i) => isCleared(n, i)))
  if (left.length === data.notifications.length) return data
  const gone = data.notifications.filter((n) => isUnread(n) && !left.includes(n)).length
  return { notifications: left, unread: Math.max(0, data.unread - gone) }
}

/** Is a due reminder about today? It is written on the day the page was due. */
export function isDueToday(n: NotificationDTO, now = new Date()): boolean {
  return new Date(n.createdAt).toDateString() === now.toDateString()
}

/** The item the keyboard goes to when `id` is cleared: the next one, else the one before. */
export function focusAfter(ids: string[], id: string): string | null {
  const i = ids.indexOf(id)
  return i < 0 ? null : (ids[i + 1] ?? ids[i - 1] ?? null)
}

/** Record, so a type added to PageReadType fails typecheck here until it is listed. */
const PAGE_READ: Record<PageReadType, true> = {
  doc_mention: true,
  task_assigned: true,
  page_owner: true,
  reminder: true,
  page_update: true,
  agent_digest: true,
  task_ended: true,
}

/** Does opening `pageId` read anything? Its comments do not count: they are read when their thread is seen (docs/adr/2653-*). */
export const opensUnread = (list: NotificationDTO[], pageId: string): boolean =>
  list.some((n) => isUnread(n) && readByOpening(pageId)(n))

/** The bell after items were read, before the server's answer. */
export function withRead(
  data: { notifications: NotificationDTO[]; unread: number },
  read: (n: NotificationDTO) => boolean,
): { notifications: NotificationDTO[]; unread: number } {
  const gone = data.notifications.filter((n) => isUnread(n) && read(n)).length
  return {
    notifications: data.notifications.map((n) => (!n.read && read(n) ? { ...n, read: true } : n)),
    unread: Math.max(0, data.unread - gone),
  }
}

/** The items `opensUnread` is about. */
export const readByOpening = (pageId: string) => (n: NotificationDTO): boolean => n.pageId === pageId && Object.hasOwn(PAGE_READ, n.type)
