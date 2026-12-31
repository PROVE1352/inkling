import type { OpenQuestionDTO } from '@inkling/shared'

export interface WaitingRow {
  q: OpenQuestionDTO
  /** Answered during this visit: the option picked, null = in words. */
  answered: { text: string | null } | null
}

/**
 * The rows on top of the Threads view: what the server says is waiting, and what was answered here since the view was
 * opened, each at the place it had (oldest first). Until the list is read again an answered one is in both.
 */
export function waitingRows(waiting: OpenQuestionDTO[], done: ReadonlyMap<string, { q: OpenQuestionDTO; text: string | null }>): WaitingRow[] {
  const rows: WaitingRow[] = waiting.filter((q) => !done.has(q.threadId)).map((q) => ({ q, answered: null }))
  for (const d of done.values()) rows.push({ q: d.q, answered: { text: d.text } })
  return rows.sort((a, b) => a.q.createdAt.localeCompare(b.q.createdAt) || a.q.threadId.localeCompare(b.q.threadId))
}
