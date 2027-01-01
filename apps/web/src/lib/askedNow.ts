import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { QueryKey } from '@tanstack/react-query'
import type { OpenQuestionDTO, TeamRunDTO } from '@inkling/shared'
import { refresh } from './liveNotices'

// A question arrives in the list of questions within a second (docs/adr/3125-*), while the board of team agents is read at most every five,
// and not at all by notice for a goal it does not know yet. So the question stood by itself under the goals, and came to the line of its
// goal seconds later. Here the two lists are compared, and the board is read at once when they say different things.

/** `+id`: a question no goal has; `-id`: one a goal still counts, and that is answered or closed. */
export function apart(questions: readonly OpenQuestionDTO[], runs: readonly TeamRunDTO[]): string[] {
  const inRuns = new Set(runs.flatMap((r) => r.asked))
  const open = new Set(questions.map((q) => q.threadId))
  return [...[...open].filter((id) => !inRuns.has(id)).map((id) => `+${id}`), ...[...inRuns].filter((id) => !open.has(id)).map((id) => `-${id}`)]
}

/**
 * What to ask the board again for, and remembers it: each difference once, since a question on no goal stays apart for good. What is there
 * when both lists are seen for the first time is no news.
 */
export function newlyApart(seen: { ids: Set<string> | null }, now: string[]): boolean {
  if (!seen.ids) {
    seen.ids = new Set(now)
    return false
  }
  const ids = seen.ids
  const fresh = now.filter((k) => !ids.has(k))
  for (const k of fresh) ids.add(k)
  return fresh.length > 0
}

/** Asks for the board (`key`) when a question came or went that it does not know of. Nothing is asked while nothing happens. */
export function useAskedNow(key: QueryKey, questions: readonly OpenQuestionDTO[] | undefined, runs: readonly TeamRunDTO[] | undefined): void {
  const qc = useQueryClient()
  const seen = useRef<{ ids: Set<string> | null }>({ ids: null })
  useEffect(() => {
    if (questions && runs && newlyApart(seen.current, apart(questions, runs))) refresh(qc, key)
  })
}
