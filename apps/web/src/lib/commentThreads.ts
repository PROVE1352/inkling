import type { CommentDTO, ThreadSummaryDTO } from '@inkling/shared'

export interface CommentThread {
  root: CommentDTO
  replies: CommentDTO[]
  blockId: string
  resolved: boolean
}

export const lastComment = (t: CommentThread): CommentDTO => t.replies[t.replies.length - 1] ?? t.root

/** The page's comments (a flat list) as threads, the newest thread first. */
export function buildThreads(comments: readonly CommentDTO[]): CommentThread[] {
  const groups = new Map<string, CommentDTO[]>()
  for (const c of comments) {
    const arr = groups.get(c.threadId) ?? []
    arr.push(c)
    groups.set(c.threadId, arr)
  }
  const threads: CommentThread[] = []
  for (const [threadId, arr] of groups) {
    arr.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const root = arr.find((c) => c.id === threadId) ?? arr[0]
    threads.push({ root, replies: arr.filter((c) => c.id !== root.id), blockId: root.blockId, resolved: root.resolved })
  }
  threads.sort((a, b) => b.root.createdAt.localeCompare(a.root.createdAt))
  return threads
}

/** A thread opened in the Threads view, as it was listed then. */
export type OpenedThreads = ReadonlyMap<string, ThreadSummaryDTO>

/**
 * Rows of the Threads view (docs/adr/2651-*). Opening a thread reads it, and a read thread leaves the list
 * of new replies: the ones opened during this visit stay, at the place they were opened at, with nothing
 * new. `fresh` is what the server says about them now, when it was asked.
 */
export function threadRows(
  list: readonly ThreadSummaryDTO[],
  opened: OpenedThreads,
  fresh: readonly ThreadSummaryDTO[] = [],
): ThreadSummaryDTO[] {
  const now = new Map(fresh.map((t) => [t.threadId, t]))
  const listed = new Set(list.map((t) => t.threadId))
  const rows = [...list]
  for (const [id, t] of opened) if (!listed.has(id)) rows.push({ ...(now.get(id) ?? t), newReplies: 0 })
  const at = (t: ThreadSummaryDTO) => opened.get(t.threadId)?.lastActivityAt ?? t.lastActivityAt
  return rows.sort((a, b) => at(b).localeCompare(at(a)) || a.threadId.localeCompare(b.threadId))
}
