/**
 * What a screen with a database open asks for again every 15 s: only what is not as it was in the answer it already has
 * (docs/adr/3118-*). `GET /pages/:id/collection?since=<rev>`; `rev` names the content of a whole answer.
 *
 * The list of pages of a workspace is asked for the same way (docs/adr/3155-*).
 *
 * This file must not import values from './index' (index re-exports it); type imports are fine.
 */
import type { CollectionDTO, PageMetaDTO, RowDTO, RowRefDTO } from './index'
import type { RootSortDTO } from './sidebar'

/** What became of a list since the answer `base`. */
export interface ListDelta<T> {
  base: string
  /** how many there are now */
  count: number
  /** those that are new or not as they were */
  rows: T[]
  /** place in the list, for each new one */
  at: Record<string, number>
  /** those that are not there any more */
  gone: string[]
  /** all ids, when those that stayed are in another order */
  order?: string[]
}

/** `GET /workspaces/:id/pages?since=<rev>`. */
export type PageListAnswer = { rootSort?: RootSortDTO; rev: string } & ({ pages: PageMetaDTO[] } | { delta: ListDelta<PageMetaDTO> })

/** The rows and what comes with them, as the whole answer has them. */
export interface CollectionBody {
  collection: CollectionDTO
  rows: RowDTO[]
  refs?: Record<string, RowRefDTO>
  people?: Record<string, string>
  fieldsVersion?: string
}

/** The whole answer for a client that asked with `since`. */
export type CollectionFull = CollectionBody & { rev: string }

/** What changed since `base`. Everything but `rows` and `refs` is always whole. */
export interface CollectionDelta extends Omit<CollectionBody, 'rows' | 'refs'> {
  rev: string
  delta: ListDelta<RowDTO> & { refs: Record<string, RowRefDTO>; refsGone: string[] }
}

export function isCollectionDelta(a: CollectionFull | CollectionDelta): a is CollectionDelta {
  return 'delta' in a
}

/**
 * The whole list again, from the one `base` names and what changed since; what is as it was is the same object as before.
 * Null when the two do not fit together: ask for everything then.
 */
export function applyListDelta<T extends { id: string }>(prev: T[], prevRev: string, delta: ListDelta<T>): T[] | null {
  if (delta.base !== prevRev) return null
  const fresh = new Map(delta.rows.map((r) => [r.id, r]))
  const gone = new Set(delta.gone)
  let rows: (T | undefined)[]
  if (delta.order) {
    const had = new Map(prev.map((r) => [r.id, r]))
    rows = delta.order.map((id) => fresh.get(id) ?? had.get(id))
  } else {
    rows = Array.from({ length: delta.count })
    for (const [id, i] of Object.entries(delta.at)) rows[i] = fresh.get(id)
    let i = 0
    for (const r of prev) {
      if (gone.has(r.id)) continue
      while (i < rows.length && rows[i]) i++
      rows[i++] = fresh.get(r.id) ?? r
    }
  }
  return rows.length === delta.count && rows.every((r) => r !== undefined) ? (rows as T[]) : null
}

/** As applyListDelta, for the rows of a database and what comes with them. */
export function applyCollectionDelta(prev: CollectionBody, prevRev: string, d: CollectionDelta): CollectionBody | null {
  const { delta, rev: _rev, ...rest } = d
  const rows = applyListDelta(prev.rows, prevRev, delta)
  if (!rows) return null
  const refs = { ...prev.refs, ...delta.refs }
  for (const id of delta.refsGone) delete refs[id]
  return { ...rest, rows, refs }
}
