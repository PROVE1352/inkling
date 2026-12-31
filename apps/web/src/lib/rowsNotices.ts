import { useEffect } from 'react'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { refresh, rowsOf, watchNotices } from './liveNotices'

// An open database is read again when the server says that it changed (docs/adr/3183-*), but never under somebody's hands: while a cell
// is open or a card is dragged the rows stay as they are, and while a write is on its way an answer from before it would put the old
// value back for a moment. Nor while the last question is not answered. What was heard meanwhile is one question afterwards.

/** As long as a screen went without news before there were messages: a cell left open must not keep everything else away. */
export const HOLD_MS = 15_000
const LOOK_MS = 100

const holds = new Set<object>()

/** The rows on the screen stay as they are until the returned function is called. */
export function holdRows(): () => void {
  const me = {}
  holds.add(me)
  return () => void holds.delete(me)
}

export function useHoldRows(on: boolean): void {
  useEffect(() => (on ? holdRows() : undefined), [on])
}

const waiting = new WeakMap<QueryClient, Set<string>>()

/** Asks for what lies under `key` (the database `id`) as soon as nothing speaks against it. */
export function askForRows(qc: QueryClient, id: string, key: QueryKey): void {
  let of = waiting.get(qc)
  if (!of) waiting.set(qc, (of = new Set()))
  const mine = of
  if (mine.has(id)) return
  mine.add(id)
  const latest = Date.now() + HOLD_MS
  const look = () => {
    if (Date.now() < latest && (holds.size > 0 || qc.isMutating() > 0 || qc.isFetching({ queryKey: key, type: 'active' }) > 0)) return void setTimeout(look, LOOK_MS)
    mine.delete(id)
    refresh(qc, key)
  }
  look()
}

/** Reads the database `id` again when it is announced; `key` is the prefix of everything read from it. */
export function useRowsNotices(qc: QueryClient, id: string | undefined, key: (id: string) => QueryKey): void {
  useEffect(() => {
    if (id) return watchNotices(qc, rowsOf(id), 'rows', () => askForRows(qc, id, key(id)))
  }, [qc, id, key])
}
