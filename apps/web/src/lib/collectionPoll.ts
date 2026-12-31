// The rows of an open database, asked for every 15 s: only what changed since the last answer comes over the line
// (docs/adr/3118-*). What is on the screen may be ahead of the server (a cell just edited), so the changes are put into the
// last answer itself, which is kept next to the query and goes with it.
import { applyCollectionDelta, isCollectionDelta, type CollectionBody, type CollectionDelta, type CollectionFull } from '@inkling/shared'
import type { QueryClient } from '@tanstack/react-query'

type Answer = { rev: string; data: CollectionBody }

/** By the query itself: when the cache lets go of it, so does this. */
const lastAnswer = new WeakMap<object, Answer>()
/** The rev of an answer that is not in the cache yet. */
const revOf = new WeakMap<object, string>()

const queryOf = (qc: QueryClient, key: readonly unknown[]) => qc.getQueryCache().find({ queryKey: key, exact: true })

/** Asks for the rows. `ask(since)` makes the request and gives the parsed answer. */
export async function readCollection<T>(qc: QueryClient, key: readonly unknown[], ask: (since: string) => Promise<T>): Promise<T> {
  const query = queryOf(qc, key)
  const last = query && lastAnswer.get(query)
  let raw = (await ask(last?.rev ?? '0')) as CollectionFull | CollectionDelta
  if (isCollectionDelta(raw)) {
    const data = last ? applyCollectionDelta(last.data, last.rev, raw) : null
    if (data) {
      revOf.set(data, raw.rev)
      return data as T
    }
    raw = (await ask('0')) as CollectionFull
  }
  // a server that does not know `since` sends no rev
  const { rev, ...data } = raw
  if (rev) revOf.set(data, rev)
  return data as T
}

/** The cache stores `kept` for the answer `data` (the same content, with the objects it had already). */
export function noteCollection(qc: QueryClient, key: readonly unknown[], data: unknown, kept: unknown): void {
  const rev = data !== null && typeof data === 'object' ? revOf.get(data) : undefined
  const query = queryOf(qc, key)
  if (!rev || !query) return
  revOf.set(kept as object, rev)
  lastAnswer.set(query, { rev, data: kept as CollectionBody })
}
