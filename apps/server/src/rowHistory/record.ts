import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import type { FieldType, RowCells, RowHistorySource } from '@inkling/shared'
import { isAutoFieldType, ROW_TITLE_CELL } from '@inkling/shared'
import { currentConnectionKey } from '../agentAccess'
import type { EditActor } from '../context/attribution'
import { currentRowCall, runAsRowCall } from './call'

/**
 * Writing the row history (docs/adr/2820-*). recordPageEvents (context/changeLog.ts) puts the lines into the op it
 * queues for the change feed, in the writer's transaction: they commit or roll back with the write. store.ts
 * takes them out again and stores them.
 */

/** A cell whose old and new value together are larger than this is noted without its values. */
export const MAX_CELL_BYTES = 16 * 1024

/** Two values that show the same thing: null, '', [] and an unticked box are all "empty". */
export function sameCell(a: unknown, b: unknown): boolean {
  if (emptyCell(a) || emptyCell(b)) return emptyCell(a) && emptyCell(b)
  if (Array.isArray(a) && Array.isArray(b)) {
    const x = new Set(a.map((v) => JSON.stringify(v)))
    return x.size === new Set(b.map((v) => JSON.stringify(v))).size && b.every((v) => x.has(JSON.stringify(v)))
  }
  return JSON.stringify(a) === JSON.stringify(b)
}

export function emptyCell(v: unknown): boolean {
  return v === undefined || v === null || v === '' || v === false || (Array.isArray(v) && v.length === 0)
}

function pair(old: unknown, now: unknown, type: string): RowCells[string] {
  const o = old ?? null
  const n = now ?? null
  return Buffer.byteLength(JSON.stringify([o, n]), 'utf8') > MAX_CELL_BYTES ? [null, null, type, 1] : [o, n, type]
}

/**
 * Old and new value of the changed cells of one row. `touched` are the cells the write set out to change: another
 * cell that differs between `before` and `after` is somebody else's work and never gets into this call's history, whatever
 * the caller read. The agent kept next to a person cell (`agent:<field id>`, docs/adr/1861-*) goes along with its cell.
 */
export function rowCells(fields: { id: string; type: string }[], before: Record<string, unknown>, after: Record<string, unknown>, touched: Iterable<string>): RowCells {
  const types = new Map(fields.map((f) => [f.id, f.type]))
  const out: RowCells = {}
  for (const key of new Set(Array.from(touched, (k) => (k.startsWith('agent:') ? k.slice(6) : k)))) {
    const type = types.get(key)
    // a key no property names (an old one, or a page that is no row), or a value that is counted or computed: votes
    // are not in `props`, and who voted is written nowhere here (docs/adr/2822-*, 2900-*)
    if (!type || type === 'rollup' || type === 'formula' || isAutoFieldType(type as FieldType)) continue
    const agent = `agent:${key}`
    const agentChanged = type === 'person' && JSON.stringify(before[agent] ?? null) !== JSON.stringify(after[agent] ?? null)
    if (agentChanged || JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) out[key] = pair(before[key], after[key], type)
    if (agentChanged) out[agent] = pair(before[agent], after[agent], 'agent')
  }
  return out
}

/** Change feed events that leave a history line, and the line's kind. */
export const HISTORY_KIND: Record<string, string> = { page_props: 'cells', page_renamed: 'cells', page_added: 'added', page_trashed: 'trashed', page_restored: 'restored' }

/** Not a line of a claim: taken, let go (docs/adr/3222-*), or a word on how it ended (3220-*). Those change nothing. Of line `h`. */
export const isChangeSql = sql`h.kind IN ('cells', 'added', 'trashed', 'restored')`

/** The `cells` of an event as stored, or undefined when the event leaves no line. */
export function historyCells(e: { kind: string; before?: string | null; after?: string | null; cells?: RowCells }): RowCells | null | undefined {
  if (!(e.kind in HISTORY_KIND)) return undefined
  if (e.kind === 'page_renamed') return { [ROW_TITLE_CELL]: pair(e.before, e.after, ROW_TITLE_CELL) }
  if (e.kind === 'page_props') return e.cells && Object.keys(e.cells).length ? e.cells : undefined
  return null
}

function sourceOf(actor: EditActor | null, conn: string | null): RowHistorySource {
  if (actor?.auto) return 'automation'
  const call = currentRowCall()
  if (call && call.source !== 'automation') return call.source
  return conn ? 'api' : 'web'
}

/** Runs a write in the call it belongs to; a plain request is one by itself, so what is kept next to its cells has the same id (docs/adr/3160-*). */
export function inOneCall<T>(fn: () => T): T {
  return currentRowCall() ? fn() : runAsRowCall({ source: currentConnectionKey() ? 'api' : 'web' }, fn)
}

/** The history part of a queued change feed op: one call. */
export interface HistoryOp {
  call: string
  source: RowHistorySource
  conn: string | null
  undoOf: string | null
  agent: string | null
  run?: string | null
  at: string
  /** By the event's place in the call to recordPageEvents. SQL passes this through as it is: taking 500 rows of it apart there cost the writer up to 14 ms. */
  cells: Record<string, RowCells | null>
}

export function historyOp(actor: EditActor | null, cells: HistoryOp['cells']): HistoryOp {
  const conn = actor?.auto ? null : currentConnectionKey()
  const call = currentRowCall()
  return { call: call?.id ?? randomUUID(), source: sourceOf(actor, conn), conn, undoOf: call?.undoOf ?? null, agent: call?.agent ?? null, run: call?.run ?? null, at: new Date().toISOString(), cells }
}

/**
 * The op's keys for the history, for the SELECT that builds it (`ev` = events, `p` = their pages, one group per workspace).
 * The page above is read here, as of the write; 500 rows of one database name it once.
 */
export function historyOfOp(op: HistoryOp, events: number): SQL {
  return sql`, 'history', ${JSON.stringify(op)}::jsonb,
               'above', CASE WHEN count(p.parent_id) = count(*) AND min(p.parent_id::text) = max(p.parent_id::text)
                             THEN jsonb_build_array(min(p.parent_id::text)) ELSE jsonb_agg(p.parent_id ORDER BY ev.ord) END,
               'ords', CASE WHEN count(*) < ${events}::int THEN jsonb_agg(ev.ord ORDER BY ev.ord) END`
}

const PURGE_BATCH = 5_000
const PURGE_MAX_BATCHES = 40
/** History lines kept per row, newest first (a row an agent writes every minute). As many of claims, which do not push out old values (docs/adr/3222-*). */
export const MAX_LINES_PER_ROW = 500
/** Only rows with this many lines among the newest RECENT_LINES are looked at for the cap. */
const BUSY_LINES = 20
const RECENT_LINES = 20_000

/**
 * Housekeeping (docs/adr/2820-*): lines past `days` go, oldest id first (ids follow time, so no index on
 * `at` is needed), then the busiest rows are cut to MAX_LINES_PER_ROW. Returns lines deleted.
 */
export async function purgeRowHistory(exec: { execute: (q: SQL) => Promise<unknown> }, now: Date, days: number): Promise<number> {
  const cutoff = new Date(now.getTime() - days * 24 * 60 * 60 * 1_000).toISOString()
  let total = 0
  for (let i = 0; i < PURGE_MAX_BATCHES; i++) {
    const rows = (await exec.execute(sql`
      DELETE FROM row_changes WHERE id IN (
        SELECT id FROM (SELECT id, at FROM row_changes ORDER BY id LIMIT ${PURGE_BATCH}) o WHERE o.at < ${cutoff}::timestamptz)
      RETURNING 1 AS z`)) as unknown[]
    total += rows.length
    if (rows.length < PURGE_BATCH) break
  }
  // the busiest rows, PURGE_BATCH lines at a time: a statement may take 15 s at most
  const edges = (await exec.execute(sql`
    SELECT b.page_id AS "pageId", e.id::text AS id, v.change
      FROM (SELECT page_id FROM (SELECT page_id FROM row_changes ORDER BY id DESC LIMIT ${RECENT_LINES}) r GROUP BY page_id HAVING count(*) >= ${BUSY_LINES}) b
     CROSS JOIN (VALUES (true), (false)) AS v(change)
     CROSS JOIN LATERAL (SELECT h.id FROM row_changes h WHERE h.page_id = b.page_id AND (${isChangeSql}) = v.change ORDER BY h.id DESC OFFSET ${MAX_LINES_PER_ROW} LIMIT 1) e`)) as { pageId: string; id: string; change: boolean }[]
  if (edges.length) {
    const data = JSON.stringify(edges.map((e) => ({ p: e.pageId, id: e.id, change: e.change })))
    for (let i = 0; i < PURGE_MAX_BATCHES; i++) {
      const rows = (await exec.execute(sql`
        DELETE FROM row_changes WHERE id IN (
          SELECT x.id FROM jsonb_to_recordset(${data}::jsonb) AS e(p uuid, id bigint, change boolean) CROSS JOIN LATERAL
                 (SELECT h.id FROM row_changes h WHERE h.page_id = e.p AND h.id <= e.id AND (${isChangeSql}) = e.change ORDER BY h.id LIMIT ${PURGE_BATCH}) x LIMIT ${PURGE_BATCH})
        RETURNING 1 AS z`)) as unknown[]
      total += rows.length
      if (rows.length < PURGE_BATCH) break
    }
  }
  return total
}
