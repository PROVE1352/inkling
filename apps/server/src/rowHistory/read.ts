import { and, inArray, sql } from 'drizzle-orm'
import type { CollectionField, FieldType, RowHistoryCallDTO, RowHistoryCellDTO, RowHistoryDTO, RowHistoryRowDTO, RowHistorySource, RowRefDTO } from '@inkling/shared'
import { fileNames, ROW_TITLE_CELL } from '@inkling/shared'
import { formatCell } from '../collectionQuery/values'
import { isWorkspaceMember, resolveRelations } from '../collectionRelations'
import { db } from '../db/index'
import { pages, users } from '../db/schema'
import { peopleInReach } from '../memberReach'
import { visibleTo } from '../pageDto'
import { agentCellLabels } from '../teamAgents'
import { cellBlocked, fieldsOf, netChange, readableLines, seenCell, writtenSince } from './entries'
import type { LaterLine, Line } from './entries'
import { sameCell } from './record'

/**
 * Reading the row history (docs/adr/2820-*, 2822-*): calls, newest first, each with the rows it touched
 * and the old and new value of their cells. Everything is filtered by what the reader sees now; rows,
 * links and people outside that are neither shown nor counted.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const DEFAULT_CALLS = 20
/** Rows of a call in the list; one call alone (`call`) shows up to ROWS_OF_ONE_CALL. */
const ROWS_IN_LIST = 5
const ROWS_OF_ONE_CALL = 200
/** Lines looked at for one page of calls; the next page goes on from there. */
const WINDOW = 5_000

export interface HistoryArgs {
  workspaceId: string
  collectionId: string
  /** Only this row. */
  rowId?: string
  userId: string
  /** The asking connection, null for a person. */
  conn: string | null
  before?: string
  limit?: number
  call?: string
}

interface CallRow {
  callId: string
  top: string
  floor: string
  scanned: number
  rowCount: number
}

interface LineRow extends Line {
  at: Date | string
  actorId: string | null
  actorName: string | null
  via: string | null
  conn: string | null
  agent: string | null
  run: boolean
  source: RowHistorySource
  undoOf: string | null
  title: string
  props: Record<string, unknown> | null
  deletedAt: Date | string | null
}

/**
 * Not a line that changed only links the reader does not see: such a row is not in the list, and counted it would tell of them.
 * Asked in the statement because the count is over rows that are not read.
 */
export function tellsSomething(userId: string) {
  const list = (side: 0 | 1) => sql`CASE WHEN jsonb_typeof(e.value->${sql.raw(String(side))}) = 'array' THEN e.value->${sql.raw(String(side))} ELSE '[]' END`
  return sql`(h.kind <> 'cells' OR h.cells IS NULL OR EXISTS (
    SELECT 1 FROM jsonb_each(h.cells) e WHERE e.key NOT LIKE 'agent:%' AND (e.value->>2 IS DISTINCT FROM 'relation' OR e.value->>3 IS NOT NULL OR EXISTS (
      SELECT 1 FROM jsonb_array_elements_text((${list(0)}) || (${list(1)})) x JOIN pages ON ${pages.id} = CASE WHEN x ~ '^[0-9a-f-]{36}$' THEN x::uuid END
       WHERE ${pages.deletedAt} IS NULL AND ((e.value->0) ? x) IS DISTINCT FROM ((e.value->1) ? x) AND ${visibleTo(userId)}))))`
}

export async function readRowHistory(a: HistoryArgs): Promise<RowHistoryDTO> {
  const limit = a.call ? 1 : (a.limit ?? DEFAULT_CALLS)
  const mine = sql`${readableLines(a.collectionId, a.userId)} AND ${tellsSomething(a.userId)}`
  const row = a.rowId ? sql`AND h.page_id = ${a.rowId}::uuid` : sql``
  const found = (await db.execute(sql`
    WITH win AS (
      SELECT h.id, h.call_id, h.page_id FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
       WHERE ${mine} ${row} ${a.before ? sql`AND h.id < ${a.before}::bigint` : sql``} ${a.call ? sql`AND h.call_id = ${a.call}::uuid` : sql``}
       ORDER BY h.id DESC LIMIT ${WINDOW}
    )
    SELECT g.*, (SELECT min(id) FROM win)::text AS floor, (SELECT count(*) FROM win)::int AS scanned
      FROM (SELECT call_id AS "callId", max(id)::text AS top, count(DISTINCT page_id)::int AS "rowCount"
              FROM win GROUP BY call_id) g
     ${a.before ? sql`WHERE NOT EXISTS (SELECT 1 FROM row_changes h JOIN pages ON ${pages.id} = h.page_id WHERE h.call_id = g."callId" AND h.id >= ${a.before}::bigint AND ${mine} ${row})` : sql``}
     ORDER BY g.top::bigint DESC LIMIT ${limit + 1}
  `)) as unknown as CallRow[]
  const calls = found.slice(0, limit)
  const next = found.length > limit ? calls[calls.length - 1].top : (found[0]?.scanned ?? 0) >= WINDOW ? found[0].floor : null
  if (!calls.length) return { collectionId: a.collectionId, calls: [], refs: {}, next: null }

  const ids = sql`${`{${calls.map((c) => c.callId).join(',')}}`}::uuid[]`
  const [fields, lines, undone, reach] = await Promise.all([
    fieldsOf(db, a.collectionId),
    db.execute(sql`
      SELECT * FROM (
        SELECT h.id::text AS id, h.page_id AS "pageId", h.call_id AS "callId", h.kind, h.cells, h.at, h.actor_id AS "actorId",
               (SELECT u.name FROM users u WHERE u.id = h.actor_id) AS "actorName",
               h.via, h.conn, h.agent, h.run_id IS NOT NULL AS run, h.source, h.undo_of AS "undoOf", ${pages.title} AS title, ${pages.props} AS props, ${pages.deletedAt} AS "deletedAt",
               dense_rank() OVER (PARTITION BY h.call_id ORDER BY h.page_id) AS nth
          FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
         WHERE ${mine} ${row} AND h.call_id = ANY(${ids})) l
       WHERE l.nth <= ${a.call ? ROWS_OF_ONE_CALL : ROWS_IN_LIST}
       ORDER BY l.id::bigint`) as unknown as Promise<LineRow[]>,
    undoneCalls(calls.map((c) => c.callId), a.userId),
    // a connection limited to a page tree names the people it meets there (docs/adr/2766-*)
    a.conn === null ? null : peopleInReach(a.workspaceId, a.userId),
  ])

  const byCall = new Map<string, Map<string, LineRow[]>>()
  for (const l of lines) {
    const rows = byCall.get(l.callId) ?? new Map<string, LineRow[]>()
    byCall.set(l.callId, rows)
    rows.set(l.pageId, [...(rows.get(l.pageId) ?? []), l])
  }
  const show = await displayOf(a, fields, lines, reach)
  const out: RowHistoryCallDTO[] = []
  const named = (l: LineRow) => !reach || (l.actorId !== null && reach.has(l.actorId))
  for (const c of calls) {
    const rows = byCall.get(c.callId)
    const head = rows?.values().next().value?.[0]
    if (!rows || !head) continue
    const items = [...rows.values()].map((ls) => show.row(ls)).filter((r): r is RowHistoryRowDTO => r !== null)
    // a call whose only changes are links the reader cannot see is not there for them
    if (!items.length) continue
    out.push({
      call: c.callId,
      at: new Date(head.at).toISOString(),
      actor: head.actorId && head.actorName !== null && named(head) ? { id: head.actorId, name: head.actorName } : null,
      via: head.via,
      ...(head.agent && named(head) ? { agent: head.agent, ...(head.run ? { run: true } : {}) } : {}),
      source: head.source,
      undoOf: head.undoOf,
      undone: undone.has(c.callId),
      mine: a.conn !== null ? head.conn === a.conn : head.conn === null && head.actorId === a.userId,
      rowCount: Math.max(items.length, c.rowCount - (rows.size - items.length)),
      rows: items,
    })
  }
  return { collectionId: a.collectionId, calls: out, refs: show.refs, next }
}

/** Which of these calls an undo undid that was not itself undone, as far as the reader sees its rows. */
async function undoneCalls(callIds: string[], userId: string): Promise<Set<string>> {
  if (!callIds.length) return new Set()
  const rows = (await db.execute(sql`
    SELECT DISTINCT u.undo_of AS id FROM row_changes u JOIN pages ON ${pages.id} = u.page_id
     WHERE u.undo_of = ANY(${`{${callIds.join(',')}}`}::uuid[]) AND ${visibleTo(userId)}
       AND NOT EXISTS (SELECT 1 FROM row_changes r JOIN pages ON ${pages.id} = r.page_id WHERE r.undo_of = u.call_id AND ${visibleTo(userId)})
  `)) as unknown as { id: string }[]
  return new Set(rows.map((r) => r.id))
}

/** For the rows shown: the changes of cells after the oldest line shown, with their ids. */
async function laterOf(a: HistoryArgs, lines: LineRow[]): Promise<Map<string, (LaterLine & { id: bigint })[]>> {
  const from = new Map<string, bigint>()
  for (const l of lines) if (!(from.get(l.pageId)! <= BigInt(l.id))) from.set(l.pageId, BigInt(l.id))
  const out = new Map<string, (LaterLine & { id: bigint })[]>()
  if (!from.size) return out
  const rows = (await db.execute(sql`
    SELECT h.id::text AS id, h.page_id AS "pageId", h.call_id AS "callId", h.undo_of AS "undoOf", h.cells
      FROM jsonb_to_recordset(${JSON.stringify([...from].map(([p, id]) => ({ p, id: String(id) })))}::jsonb) AS m(p uuid, id bigint)
      JOIN row_changes h ON h.page_id = m.p AND h.id > m.id AND h.collection_id = ${a.collectionId}::uuid AND h.cells IS NOT NULL
     ORDER BY h.id`)) as unknown as { id: string; pageId: string; callId: string; undoOf: string | null; cells: LaterLine['cells'] }[]
  for (const r of rows) {
    const of = out.get(r.pageId) ?? []
    out.set(r.pageId, of)
    of.push({ ...r, id: BigInt(r.id) })
  }
  return out
}

const withAgent = (name: string, agent: string | undefined) => (agent && name ? `${name} → ${agent}` : name)

/** Scalar types whose stored value still reads after the property became another type. */
const PLAIN = new Set(['text', 'number', 'date', 'url', 'email', 'phone', 'checkbox', ROW_TITLE_CELL])

/** Turns stored cells into what this reader may see: visible links, member names, options that exist. */
async function displayOf(a: HistoryArgs, fields: CollectionField[], lines: LineRow[], reach: Set<string> | null): Promise<{ row: (ls: LineRow[]) => RowHistoryRowDTO | null; refs: Record<string, RowRefDTO> }> {
  const byId = new Map(fields.map((f) => [f.id, f]))
  const order = new Map(fields.map((f, i) => [f.id, i]))
  const relations = fields.filter((f) => f.type === 'relation')
  // the old and new links as rows of their own, through the filter every relation cell goes through
  const linkRows: { id: string; props: Record<string, unknown> }[] = []
  const people = new Set<string>()
  for (const l of lines) {
    for (const [key, c] of Object.entries(l.cells ?? {})) {
      const f = byId.get(key)
      if (f?.type === 'relation' && c[2] === 'relation') for (const v of [c[0], c[1], l.props?.[key]]) linkRows.push({ id: '', props: { [key]: v } })
      if (f?.type === 'person') for (const v of [c[0], c[1]]) if (typeof v === 'string' && UUID_RE.test(v)) people.add(v)
    }
  }
  const { refs } = linkRows.length ? await resolveRelations(a.workspaceId, relations, linkRows, a.userId) : { refs: {} as Record<string, RowRefDTO> }
  const links = new Set(Object.keys(refs))
  const names = new Map<string, string>()
  if (people.size) {
    // members only: another id must not name an account (C-L11)
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(and(inArray(users.id, [...people]), isWorkspaceMember(a.workspaceId)))) if (!reach || reach.has(u.id)) names.set(u.id, u.name)
  }
  const later = await laterOf(a, lines)
  const ctx = { refTitles: new Map(Object.entries(refs).map(([id, r]) => [id, r.title])), personNames: names }

  // the connection a person cell was handed to, "Claude (g:1a2b3c4d)" while it is there (docs/adr/1864-*)
  const handed = lines.flatMap((l) =>
    Object.entries(l.cells ?? {}).flatMap(([key, c]) => {
      const person = key.startsWith('agent:') ? l.cells?.[key.slice(6)] : undefined
      return person ? ([0, 1] as const).map((side) => ({ id: `${l.id}.${side}`, props: { [key.slice(6)]: person[side], [key]: c[side] } })) : []
    }),
  )
  const agents = handed.length ? await agentCellLabels(a.workspaceId, fields.filter((f) => f.type === 'person'), handed) : new Map<string, string>()

  /** The value for this reader, and whether part of it no longer exists. */
  const seen = (f: CollectionField, type: string, v: unknown): { v: unknown; gone: boolean } => {
    if (v === null || v === undefined) return { v: null, gone: false }
    if (f.type !== type) return PLAIN.has(type) && !Array.isArray(v) ? { v, gone: false } : { v: null, gone: true }
    switch (type) {
      case 'select':
        return f.options?.some((o) => o.id === v) ? { v, gone: false } : { v: null, gone: true }
      case 'multiSelect': {
        const all = Array.isArray(v) ? v : []
        const ok = all.filter((x) => f.options?.some((o) => o.id === x))
        return { v: ok, gone: ok.length < all.length }
      }
      case 'person':
        return names.has(String(v)) ? { v, gone: false } : { v: null, gone: true }
      case 'relation':
        // links to rows out of sight are left out without a word: a count would tell of them
        return { v: seenCell(type, v, links), gone: false }
      default:
        return { v, gone: false }
    }
  }
  const textOf = (f: CollectionField, type: string, v: unknown): string => {
    if (v === null || v === undefined) return ''
    if (f.type !== type) return typeof v === 'string' ? v : String(v)
    if (type === 'files') return fileNames(v) // people read it; the addresses are of no use here
    return formatCell({ kind: 'field', name: f.name, field: f }, '', { [f.id]: v }, ctx)
  }

  const row = (ls: LineRow[]): RowHistoryRowDTO | null => {
    const net = netChange(ls)
    const now = ls[0]
    const props = now.props ?? {}
    const last = BigInt(ls[ls.length - 1].id)
    const since = (later.get(now.pageId) ?? []).filter((l) => l.id > last)
    const cells: RowHistoryCellDTO[] = []
    let deleted = 0
    // the title, then the properties in the database's own order
    const place = (key: string) => (key === ROW_TITLE_CELL ? -1 : (order.get(key) ?? fields.length))
    for (const [key, c] of Object.entries(net.cells).sort((x, y) => place(x[0]) - place(y[0]))) {
      if (key.startsWith('agent:')) continue // shown with its person cell, as part of it
      if (key === ROW_TITLE_CELL) {
        const blocked = cellBlocked(key, c, undefined, now.title, links, undefined, writtenSince(now.callId, key, since, c[2], links))
        cells.push({ fieldId: key, name: '', type: 'title', before: c[0], after: c[1], beforeText: String(c[0] ?? ''), afterText: String(c[1] ?? ''), ...(c[3] ? { gone: ['before', 'after'] } : {}), ...(blocked ? { blocked } : {}) })
        continue
      }
      const f = byId.get(key)
      if (!f) {
        // a connection hears nothing of a property that is gone, as everywhere else (docs/adr/2905-*)
        if (a.conn === null) deleted++
        continue
      }
      const before = seen(f, c[2], c[0])
      const after = seen(f, c[2], c[1])
      if (f.type === 'relation' && c[2] === 'relation' && sameCell(before.v, after.v)) continue
      const gone = [...(before.gone || c[3] ? (['before'] as const) : []), ...(after.gone || c[3] ? (['after'] as const) : [])]
      const blocked = cellBlocked(key, c, f, props[key], links, { cell: net.cells[`agent:${key}`], now: props[`agent:${key}`] }, writtenSince(now.callId, key, since, c[2], links)) ?? (before.gone ? 'value_gone' : null)
      cells.push({
        fieldId: key,
        name: f.name,
        type: c[2] as FieldType,
        before: before.v,
        after: after.v,
        beforeText: withAgent(textOf(f, c[2], before.v), agents.get(`${ls[0].id}.0|${key}`)),
        afterText: withAgent(textOf(f, c[2], after.v), agents.get(`${ls[ls.length - 1].id}.1|${key}`)),
        ...(gone.length ? { gone } : {}),
        ...(blocked ? { blocked } : {}),
      })
    }
    if (net.event === 'changed' && !cells.length && !deleted) return null
    return { pageId: now.pageId, title: now.title, trashed: now.deletedAt !== null, event: net.event, cells, ...(deleted ? { deletedProperties: deleted } : {}) }
  }
  return { row, refs }
}
