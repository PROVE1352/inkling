import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  ActivityPageDTO,
  ChangeDiffDTO,
  ClearNotificationsInput,
  ClearNotificationsResult,
  EmailDigestMode,
  NotificationLevel,
  NotificationSettingsDTO,
  PageProvenanceDTO,
  PageSubscriptionDTO,
  RestoreNotificationsInput,
  SetPageSubscriptionInput,
  SnapshotDiffDTO,
} from '@inkling/shared'
import { api, qk, useMemberScope, useNotifications, type NotificationsResult } from './api'
import { t } from './i18n'
import { opensUnread, readByOpening, withoutCleared, withRead } from './lib/notificationItems'
import { dismissToast, getToasts, toast } from './lib/toast'

// Notification settings, page subscriptions ("follow"), the workspace activity screen, diffs and
// the AI provenance badge (docs/adr/1000-* .. 1006-*). Kept out of api.ts like templatesApi.ts.

export const qkNotif = {
  settings: ['notificationSettings'] as const,
  pageSub: (pageId: string) => ['pageSubscription', pageId] as const,
  activity: (wsId: string, filters: ActivityFilters) => ['activity', wsId, filters] as const,
  changeDiff: (seq: string) => ['changeDiff', seq] as const,
  snapshotDiff: (pageId: string, sid: string, against: string) => ['snapshotDiff', pageId, sid, against] as const,
  provenance: (pageId: string) => ['pageProvenance', pageId] as const,
}

function put(data: unknown): RequestInit {
  return { method: 'PUT', body: JSON.stringify(data) }
}

// ---------------------------------------------------------------------------
// The bell: clearing items, with an undo (docs/adr/2700-*)
// ---------------------------------------------------------------------------

function post(data: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(data) }
}

const CLEAR_KEY = ['clearNotifications'] as const
/** RESTORE_NOTIFICATIONS_MAX of @inkling/shared, without pulling zod into the entry chunk. */
const UNDO_MAX = 5000

/** The bell's list without what is being cleared right now, so an item goes at once and a poll in between does not bring it back. */
export function useBellItems(): NotificationsResult {
  const { data } = useNotifications()
  const clearing = useMutationState({
    filters: { mutationKey: CLEAR_KEY, status: 'pending' },
    select: (m) => m.state.variables as ClearNotificationsInput,
  })
  return useMemo(() => withoutCleared(data ?? { notifications: [], unread: 0 }, clearing), [data, clearing])
}

/**
 * Clear items of the bell. One toast says how many went and brings them back; items cleared while it is
 * there join it, instead of a stack of toasts.
 */
export function useClearNotifications(): (input: ClearNotificationsInput) => void {
  const qc = useQueryClient()
  const undo = useRef<{ toastId: number; ids: string[]; unread: string[] } | null>(null)
  const { mutate: restore } = useMutation({
    mutationFn: (input: RestoreNotificationsInput) => api<{ restored: number; unread: number }>('/api/notifications/restore', post(input)),
    onError: () => toast({ message: t('notifications.restoreFailed') }),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.notifications }),
  })
  const { mutate } = useMutation({
    mutationKey: CLEAR_KEY,
    mutationFn: (input: ClearNotificationsInput) => api<ClearNotificationsResult>('/api/notifications/clear', post(input)),
    onSuccess: async (r) => {
      // a list asked for before this clear must not land after it
      await qc.cancelQueries({ queryKey: qk.notifications })
      qc.setQueryData<NotificationsResult>(qk.notifications, (old) => old && { ...withoutCleared(old, [{ ids: r.cleared }]), unread: r.unread })
      if (!r.cleared.length) return
      const last = undo.current
      const open = last && getToasts().some((x) => x.id === last.toastId && !x.leaving) ? last : null
      const ids = [...(open?.ids ?? []), ...r.cleared].slice(-UNDO_MAX)
      const unread = [...(open?.unread ?? []), ...r.wasUnread].slice(-UNDO_MAX)
      if (open) dismissToast(open.toastId, 0)
      const toastId = toast({
        message: t('notifications.cleared', { count: ids.length }),
        actionLabel: t('notifications.restore'),
        onAction: () => restore({ ids, unread }),
        duration: 8000,
      })
      undo.current = { toastId, ids, unread }
    },
    onError: () => toast({ message: t('notifications.clearFailed') }),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.notifications }),
  })
  return useCallback((input) => mutate(input), [mutate])
}

/** How long after opening a page (or coming back to its tab) the bell's list may still arrive. */
const ARRIVAL_MS = 10_000

/**
 * Opening a page reads what the bell has about it (docs/adr/2702-*): mentions, assignments, due dates,
 * changes; not its comments. A page in a hidden tab counts once the tab is in front. Asks the server only when
 * the bell has something unread about the page, once per opening. What arrives while the page stays open keeps
 * its badge: nobody may be sitting there.
 */
export function useReadOpenPage(pageId: string | undefined): void {
  const qc = useQueryClient()
  const { data } = useNotifications()
  const until = useRef(0)
  const [arrivals, setArrivals] = useState(0)
  const { mutate } = useMutation({
    mutationFn: (id: string) => api<{ read: number; unread: number }>(`/api/pages/${id}/notifications/read`, post({})),
    onMutate: (id) => {
      qc.setQueryData<NotificationsResult>(qk.notifications, (old) => old && withRead(old, readByOpening(id)))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: qk.notifications }),
  })
  useEffect(() => {
    if (!pageId) return
    const arrive = () => {
      const front = document.visibilityState === 'visible'
      until.current = front ? Date.now() + ARRIVAL_MS : 0
      if (front) setArrivals((n) => n + 1)
    }
    arrive()
    document.addEventListener('visibilitychange', arrive)
    return () => {
      until.current = 0
      document.removeEventListener('visibilitychange', arrive)
    }
  }, [pageId])
  useEffect(() => {
    if (!pageId || !data || Date.now() > until.current || !opensUnread(data.notifications, pageId)) return
    until.current = 0
    mutate(pageId)
  }, [arrivals, data, pageId, mutate])
}

// ---------------------------------------------------------------------------
// Settings → Notifications
// ---------------------------------------------------------------------------

export function useNotificationSettings() {
  return useQuery({
    queryKey: qkNotif.settings,
    queryFn: () => api<NotificationSettingsDTO>('/api/me/notification-settings'),
  })
}

export function useUpdateNotificationSettings() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { emailInstant?: boolean; emailDigest?: EmailDigestMode; threadAutoFollow?: boolean; threadReplies?: boolean; agentHandoffCopy?: boolean }) =>
      api<NotificationSettingsDTO | void>('/api/me/notification-settings', {
        method: 'PATCH',
        body: JSON.stringify(input),
      }),
    // Optimistic: the toggle/select flips at once; a failure refetches the server state.
    onMutate: (input) => {
      qc.setQueryData<NotificationSettingsDTO>(qkNotif.settings, (old) => (old ? { ...old, ...input } : old))
    },
    onSettled: () => qc.invalidateQueries({ queryKey: qkNotif.settings }),
  })
}

// ---------------------------------------------------------------------------
// Page subscription
// ---------------------------------------------------------------------------

export function usePageSubscription(pageId: string | undefined, enabled = true) {
  const member = useMemberScope()
  return useQuery({
    queryKey: qkNotif.pageSub(pageId ?? ''),
    queryFn: () => api<PageSubscriptionDTO>(`/api/pages/${pageId}/subscription`),
    enabled: enabled && !!pageId && member,
    staleTime: 30_000, // only this person changes it, and doing so refetches
  })
}

/** PUT /pages/:id/subscription — level null removes my row (inherit again). */
export function useSetPageSubscription() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ pageId, input }: { pageId: string; input: SetPageSubscriptionInput }) =>
      api<PageSubscriptionDTO>(`/api/pages/${pageId}/subscription`, put(input)),
    onSuccess: (r, { pageId }) => {
      // The PUT answers with the new state of this page.
      if (r && typeof r === 'object' && 'effective' in r) qc.setQueryData(qkNotif.pageSub(pageId), r)
      qc.invalidateQueries({ queryKey: qkNotif.settings })
      // Subpages inherit from this row, so cached answers for them may be stale too.
      qc.invalidateQueries({ queryKey: ['pageSubscription'] })
    },
  })
}

/** PUT /workspaces/:id/notification-level — my default for the whole workspace. */
export function useSetWorkspaceNotificationLevel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      workspaceId,
      level,
      agentDigest,
    }: {
      workspaceId: string
      level: NotificationLevel
      agentDigest?: boolean
    }) => api<unknown>(`/api/workspaces/${workspaceId}/notification-level`, put({ level, agentDigest })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qkNotif.settings })
      qc.invalidateQueries({ queryKey: ['pageSubscription'] })
      qc.invalidateQueries({ queryKey: qk.notifications })
    },
  })
}

// ---------------------------------------------------------------------------
// Activity screen
// ---------------------------------------------------------------------------

export interface ActivityFilters {
  actor: 'any' | 'human' | 'ai'
  via: string
  userId: string
  rootId: string
  kind: 'any' | 'edit' | 'page'
  aiPagesOnly: boolean
}

export const DEFAULT_ACTIVITY_FILTERS: ActivityFilters = {
  actor: 'any',
  via: '',
  userId: '',
  rootId: '',
  kind: 'any',
  aiPagesOnly: false,
}

/** Query string for GET /workspaces/:id/activity (empty filters are left out). */
export function activityQueryString(f: ActivityFilters, before?: string | null, limit = 50): string {
  const p = new URLSearchParams()
  if (before) p.set('before', before)
  p.set('limit', String(limit))
  if (f.actor !== 'any') p.set('actor', f.actor)
  if (f.via) p.set('via', f.via)
  if (f.userId) p.set('userId', f.userId)
  if (f.rootId) p.set('rootId', f.rootId)
  if (f.kind !== 'any') p.set('kind', f.kind)
  if (f.aiPagesOnly) p.set('aiPagesOnly', '1')
  return p.toString()
}

export function useActivity(wsId: string, filters: ActivityFilters) {
  return useInfiniteQuery({
    queryKey: qkNotif.activity(wsId, filters),
    queryFn: ({ pageParam }) =>
      api<ActivityPageDTO>(`/api/workspaces/${wsId}/activity?${activityQueryString(filters, pageParam)}`),
    initialPageParam: null as string | null,
    // seq is a bigint string — passed through as-is, never converted to a number.
    getNextPageParam: (last) => last.next,
    enabled: !!wsId,
  })
}

export function useChangeDiff(seq: string | null) {
  return useQuery({
    queryKey: qkNotif.changeDiff(seq ?? ''),
    queryFn: () => api<ChangeDiffDTO>(`/api/changes/${seq}/diff`),
    enabled: !!seq,
    staleTime: Infinity,
  })
}

/** Snapshot diff against the current document or another snapshot. */
export function useSnapshotDiff(pageId: string, sid: string | null, against: 'current' | string = 'current') {
  return useQuery({
    queryKey: qkNotif.snapshotDiff(pageId, sid ?? '', against),
    queryFn: () =>
      api<SnapshotDiffDTO>(
        `/api/pages/${pageId}/snapshots/${sid}/diff?against=${encodeURIComponent(against)}`,
      ),
    enabled: !!pageId && !!sid,
    // "current" moves while the page is edited; snapshot-to-snapshot never changes.
    staleTime: against === 'current' ? 0 : Infinity,
  })
}

// ---------------------------------------------------------------------------
// Provenance badge
// ---------------------------------------------------------------------------

export function usePageProvenance(pageId: string | undefined, enabled = true) {
  const member = useMemberScope()
  return useQuery({
    queryKey: qkNotif.provenance(pageId ?? ''),
    queryFn: () => api<PageProvenanceDTO>(`/api/pages/${pageId}/provenance`),
    enabled: enabled && !!pageId && member,
    staleTime: 60_000,
  })
}
