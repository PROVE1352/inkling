import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { CollectionField, RowCells, RowUndoSkipReason } from '@inkling/shared'
import { ROW_TITLE_CELL } from '@inkling/shared'
import { db } from '../db/index'
import { collections, pages } from '../db/schema'
import { visibleTo } from '../pageDto'
import { isChangeSql, sameCell } from './record'

/** What reading (read.ts) and undoing (undo.ts) the row history share: the visibility rule and one row's net change. */

/** One history line as stored. */
export interface Line {
  id: string
  pageId: string
  callId: string
  kind: 'cells' | 'added' | 'trashed' | 'restored'
  cells: RowCells | null
}

/**
 * Lines of one database the person or connection may read (docs/adr/2822-*). The query must read FROM
 * row_changes h JOIN pages ON pages.id = h.page_id.
 *  - the row is still in this database and visible NOW: the one gate of every page (private pages, guest
 *    trees, token ranges, agent limits). A row in the trash counts as the trash shows it.
 *  - a line written while the page was private is its owner's alone, also after the page was shared.
 * IS NOT DISTINCT FROM keeps the planner off the index on parent_id: with it, it walked every row of the database for
 * each line (1.2 s for 5,000 lines of 500 rows, 40 ms this way).
 */
export function readableLines(collectionId: string, userId: string): SQL {
  return sql`${isChangeSql} AND h.collection_id = ${collectionId}::uuid AND ${pages.parentId} IS NOT DISTINCT FROM ${collectionId}::uuid
    AND (h.owner_id IS NULL OR h.owner_id = ${userId}::uuid) AND ${visibleTo(userId)}`
}

export async function fieldsOf(exec: Pick<typeof db, 'select'>, collectionId: string): Promise<CollectionField[]> {
  const [c] = await exec.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, collectionId)).limit(1)
  return (c?.fields ?? []) as CollectionField[]
}

/**
 * The linked rows this reader sees among these. Links to others are compared, counted and named by nobody: a
 * change made of them alone is not in the history, and an undo leaves them where they are (docs/adr/2822-*).
 */
export async function visibleLinks(exec: Pick<typeof db, 'select'>, cells: unknown[], userId: string): Promise<Set<string>> {
  const ids = [...new Set(cells.flatMap(linkIds))]
  const out = new Set<string>()
  for (let i = 0; i < ids.length; i += 1_000) {
    const rows = await exec
      .select({ id: pages.id })
      .from(pages)
      .where(and(inArray(pages.id, ids.slice(i, i + 1_000)), isNull(pages.deletedAt), visibleTo(userId)))
    for (const r of rows) out.add(r.id)
  }
  return out
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const linkIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)) : [])

/** A relation cell with the links the reader sees; any other cell as it is. */
export function seenCell(type: string, v: unknown, links: ReadonlySet<string>): unknown {
  return type === 'relation' ? linkIds(v).filter((x) => links.has(x)) : v
}

/** What one call did to one row, its lines put together (oldest first). */
export interface NetChange {
  event: 'changed' | 'added' | 'trashed' | 'restored'
  cells: RowCells
}

export function netChange(lines: Pick<Line, 'kind' | 'cells'>[]): NetChange {
  const cells: RowCells = {}
  let event: NetChange['event'] = 'changed'
  for (const l of lines) {
    if (l.kind !== 'cells') {
      // made and trashed again in one call: it was not there before, and undoing leaves it in the trash
      if (event === 'added' && l.kind === 'trashed') continue
      event = l.kind
      continue
    }
    for (const [key, c] of Object.entries(l.cells ?? {})) {
      const first = cells[key]
      if (!first) cells[key] = c
      else cells[key] = first[3] || c[3] ? [null, null, c[2], 1] : [first[0], c[1], c[2]]
    }
  }
  return { event, cells }
}

/** A change of a row after the call in question, of another call. */
export interface LaterLine {
  callId: string
  undoOf: string | null
  cells: RowCells | null
}

/**
 * Whether another call has written this cell since and still stands (docs/adr/2823-*). A later call and its undo cancel out:
 * the cell is again what the call in question left there. An undo of the call itself takes it off, an undo of that
 * undo puts it back. The value alone does not tell: somebody may have set the same one again on purpose.
 */
export function writtenSince(call: string, key: string, later: readonly LaterLine[], type: string, links: ReadonlySet<string>): boolean {
  const standing = [call]
  /** undo → the call it took off, and where it stood */
  const off = new Map<string, { call: string; at: number }>()
  for (const l of later) {
    const c = l.cells?.[key]
    if (!c && !l.cells?.[`agent:${key}`]) continue
    // links the reader does not see change nothing for them (docs/adr/2822-*)
    if (c && !c[3] && type === 'relation' && c[2] === 'relation' && sameCell(seenCell(type, c[0], links), seenCell(type, c[1], links))) continue
    if (l.undoOf) {
      const at = standing.lastIndexOf(l.undoOf)
      if (at >= 0) {
        standing.splice(at, 1)
        off.set(l.callId, { call: l.undoOf, at })
        continue
      }
      const back = off.get(l.undoOf)
      if (back) {
        standing.splice(Math.min(back.at, standing.length), 0, back.call)
        off.delete(l.undoOf)
        continue
      }
    }
    // several lines of one call are one change
    if (standing[standing.length - 1] !== l.callId) standing.push(l.callId)
  }
  return standing[standing.length - 1] !== call
}

/**
 * Whether a cell could go back, before looking at what the old value names. null = yes. `agent`: the change
 * of the connection next to a person cell, which counts as part of the cell (docs/adr/1861-*).
 */
export function cellBlocked(
  key: string,
  cell: RowCells[string],
  field: CollectionField | undefined,
  current: unknown,
  /** Links the reader sees, for relation cells. */
  links: ReadonlySet<string>,
  agent: { cell: RowCells[string] | undefined; now: unknown } | undefined,
  /** Another call has written it since (writtenSince). */
  since: boolean,
): RowUndoSkipReason | null {
  if (key !== ROW_TITLE_CELL) {
    if (!field) return 'property_deleted'
    if (field.type !== cell[2]) return 'type_changed'
  }
  if (cell[3]) return 'too_large'
  const holds = (side: 0 | 1) => sameCell(seenCell(cell[2], current, links), seenCell(cell[2], cell[side], links)) && (!agent?.cell || sameCell(agent.now, agent.cell[side]))
  if (holds(0)) return 'already'
  if (since || !holds(1)) return 'changed'
  return null
}
