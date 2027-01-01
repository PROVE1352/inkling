import { inArray, sql } from 'drizzle-orm'
import { isAutoFieldType, ROW_TITLE_CELL } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import type { AuthUser } from './auth'
import { cellLines, cellsHash, cellsNow, cellState, fieldOf, isOwnLine, knownCells, mayOpen, propsHash, readerOf, standsNow } from './basis'
import type { CellLine, CellsNow } from './basis'
import { cellPlace, givenCells, marksOf, markTold, missedProps, PROPS_PLACE, tellIfOf, toldOf, toldOtherwise, unreadText } from './basisMarks'
import type { Stands, Unread } from './basisMarks'
import { wrote } from './changeRing'
import type { By, Cell } from './changeRing'
import { formatCell } from './collectionQuery/values'
import { joinParts, scanChunk } from './context/chunker'
import { agentProperties } from './context/pageVersion'
import { db } from './db/index'
import { pages, users } from './db/schema'
import { peopleInReach } from './memberReach'
import { sameCell } from './rowHistory/record'
import { seesLogSql } from './sight'
import { baseOf, movedEnough } from './tellIf'

/**
 * What a connection has not seen of the changes the ring points at (docs/adr/3180-*). Asked at the moment it is told, with the rights it has
 * then: the caller enters the scopes of the connection (runAsConnectionNow). A page it may not open now, a change made while the page was somebody
 * else's private one, a value it would not get by reading: not told, not counted, and nothing here says that there is one.
 *
 * What was given is compared with what stands there, so a change that was taken back is none.
 */

export interface Unseen {
  pageId: string
  title: string
  isRow: boolean
  /** The changes by others that touched it, oldest first, and the newest of them. */
  by: Cell[]
  last: Cell
  /** Text of a section; else cells of a row or properties of a document. */
  section?: Unread
  /** Names of what changed, with the values where the connection may be shown both. `now` alone: as it was read, after it was told otherwise. */
  fields?: { id?: string; name: string; old?: string; now?: string }[]
  row?: CellsNow
  /** Of a document's properties: their hash. */
  props?: string
  /** Words of the section: all of it (`whole`), or the first that are new. Null: not shown. */
  words?: { text: string; whole: boolean } | null
  who: { name: string | null; mine: boolean }
}

/** A section or a value as long as this is told whole. */
const WHOLE = 160
const VALUE = 60
export const MAX_FIELDS = 4
/** Rows of one look that are compared with what was given, and those whose history is asked for. */
const MAX_ROWS = 200
const ROWS = 20
/** Types whose value says nothing but itself: no person, no link, no file. */
const SAFE = new Set(['text', 'number', 'select', 'multiSelect', 'date', 'checkbox', 'url', 'email', 'phone'])
const uuids = (ids: Iterable<string>) => sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`
const touches = (x: Cell, u: Unread) => !x.places || x.places.includes(u.anchor) || (u.was !== null && x.places.includes(u.was))

/**
 * What the connection has not seen of these changes, newest first; the first `detail` of them with what is there now. `news`: not what this worker was told before,
 * though it has not read it since; and what is again as it was read, after it was told otherwise. `rest`: ids of rows
 * that others changed and that were not looked into, for there were too many.
 */
export async function unseenOf(user: AuthUser, agent: string | null, cells: readonly Cell[], detail: number, news: boolean): Promise<{ list: Unseen[]; rest: string[] }> {
  const told = cells.filter((x) => x.owner === null || x.owner === user.id)
  if (!told.length) return { list: [], rest: [] }
  const who = readerOf(user)
  const open = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.workspaceId} AS "workspaceId", ${pages.properties} AS properties,
           EXISTS (SELECT 1 FROM collections c WHERE c.page_id = ${pages.parentId}) AS "isRow"
      FROM pages WHERE ${pages.id} = ANY(${uuids(told.map((x) => x.pageId))}) AND ${mayOpen(user.id)}
  `)) as unknown as { id: string; title: string; workspaceId: string; properties: unknown; isRow: boolean }[]
  const byId = new Map(open.map((p) => [p.id, p]))
  const of = (what: Cell['what']) => {
    const out = new Map<string, Cell[]>()
    for (const x of told) if (x.what === what && byId.has(x.pageId)) out.set(x.pageId, [...(out.get(x.pageId) ?? []), x])
    return out
  }
  const out: Omit<Unseen, 'who'>[] = []
  const add = (id: string, by: Cell[], more: Partial<Unseen>) => {
    const { title, isRow } = byId.get(id)!
    out.push({ pageId: id, title, isRow, last: by.at(-1)!, by, ...more })
  }
  const texts = of('text')
  const stands: Map<string, Stands[]> = texts.size ? await standsNow([...texts.keys()]) : new Map()
  for (const [id, list] of texts) {
    const m = marksOf(who, id)
    if (!m) continue
    const now = stands.get(id) ?? []
    const unread = unreadText(m, now, agent)
    // as it was read, or never read, and told of otherwise since
    const back = toldOtherwise(m, now, agent)
      .filter((t) => !unread.some((u) => u.anchor === t.anchor || u.was === t.anchor))
      .map((t): Unread => ({ anchor: t.anchor, was: t.anchor, kind: t.v === null ? 'removed' : 'changed', v: t.v }))
    for (const section of [...unread, ...back]) {
      const by = list.filter((x) => touches(x, section))
      if (!by.length) continue // its own edit, or nothing anybody logged
      if (news && toldOf(m, agent, section.anchor)?.v === (section.v ?? '')) continue // changed once more, and back to what it was told
      add(id, by, { section })
    }
  }
  const values = of('cells')
  // by the newest change. Of these many it is asked whether they stand as they were given, and the first that do not are looked into, with one question for all of them
  const rows = [...values].sort((a, b) => b[1].at(-1)!.n - a[1].at(-1)!.n).map(([id]) => id)
  const near = rows.slice(0, MAX_ROWS)
  const stand = new Map((near.length ? await cellsNow(sql`id = ANY(${uuids(near)})`) : []).map((x) => [x.id, x]))
  const mayDiffer = near.flatMap((id) => {
    const row = stand.get(id)
    const given = row && givenCells(who, id, row.parentId)
    if (!row || !given) return []
    // as it was given: its history is asked for where the connection wrote it, or was told of it
    return given.hash !== cellsHash(row.props, row.fields) || marksOf(who, id)?.told?.size || wrote(who.conn, id) ? [row] : []
  })
  const compared = mayDiffer.slice(0, ROWS)
  const lines = await cellLines(user, compared.map((x) => x.id))
  for (const row of compared) {
    const by = values.get(row.id)!
    const fields = tellCells(user, agent, row, lines.get(row.id)!, by, news)
    if (fields) add(row.id, by, { row, fields })
  }
  const rest = [...mayDiffer.slice(ROWS).map((x) => x.id), ...rows.slice(MAX_ROWS)]
  for (const [id, list] of of('props')) {
    const m = marksOf(who, id)
    const v = propsHash(byId.get(id)!.properties)
    const heard = toldOf(m, agent, PROPS_PLACE)?.v
    if (!m || (news && heard === v) || ((heard === undefined || heard === v) && !missedProps(m, v, agent))) continue
    const now = agentProperties(byId.get(id)!.properties).map((p) => p.name)
    add(id, list, { props: v, fields: now.filter((name) => list.some((x) => !x.places || x.places.includes(name))).map((name) => ({ name })) })
  }
  out.sort((a, b) => b.last.n - a.last.n)
  const list = out as Unseen[]
  const shown = list.slice(0, detail)
  await tellWords(user, shown.filter((x) => x.section?.v))
  const names = await namesFor(user, byId, list)
  for (const x of list) x.who = { name: names(x.last.by, x.pageId), mine: x.last.by.userId === user.id }
  return { list, rest }
}

/** Those the comparison looks at (basis.ts, cellsHash). */
const counts = (f: CollectionField) => f.type !== 'relation' && f.type !== 'rollup' && f.type !== 'formula' && !isAutoFieldType(f.type)
type Row = Record<string, unknown> | null
const sameIn = (id: string, a: Row, b: Row) => sameCell(a?.[id], b?.[id]) && sameCell(a?.[`agent:${id}`], b?.[`agent:${id}`])

/**
 * What of the cells is not as the connection was given them. The history of the row is taken back line by line until it is: then what it had is known without
 * having been kept. A value it was not shown, because the list it read left the property out or cut it, is not told: only that it changed. `news`: what these
 * changes touched, and is not as this worker knows it: as it was told last, or wrote last itself. Else also what it was told or wrote and is not so any more. Null: nothing, but for the worker's own edits.
 */
function tellCells(user: AuthUser, agent: string | null, row: CellsNow, lines: readonly CellLine[], by: readonly Cell[], news: boolean): Unseen['fields'] | null {
  const who = readerOf(user)
  const given = givenCells(who, row.id, row.parentId)!
  const now = row.props
  const was: Record<string, unknown> = { ...now }
  const theirs = new Set<string>()
  const back = () => cellsHash(was, row.fields) === given.hash
  let found = back()
  for (const l of found ? [] : lines) {
    const mine = isOwnLine(l, who.conn, agent)
    let broken = false
    for (const [f, [old, then, , large]] of Object.entries(l.cells ?? {})) {
      if (f === ROW_TITLE_CELL) continue
      if (large || !sameCell(was[f], then)) broken = true
      was[f] = old
      if (!mine) theirs.add(fieldOf(f))
    }
    if (broken) break
    if ((found = back())) break
  }
  const touched = by.some((c) => !c.places) ? null : new Set(by.flatMap((c) => c.places!).map(fieldOf))
  const inReach = row.fields.filter((f) => counts(f) && (!touched || touched.has(f.id)))
  const waits = news ? waitsFor(who, agent, row, given.nth, lines) : null
  if (waits && !waits.size) return null
  const wanted = (f: CollectionField) => !waits || waits.has(f.id)
  const knows = knownCells(who, agent, row, given, lines)
  const heard = (f: CollectionField) => knows.get(f.id) === cellState(f.id, now)
  // what it had is not known: the names the ring has
  if (!found) {
    const names = touched || waits ? inReach.filter((f) => wanted(f) && (!news || !heard(f))) : []
    return (touched || waits) && inReach.length && !names.length ? null : names.map((f) => ({ id: f.id, name: f.name }))
  }
  const differs = (f: CollectionField) => !sameIn(f.id, was, now)
  const changed = (news ? inReach.filter(wanted) : row.fields.filter(counts)).filter((f) => (differs(f) ? theirs.has(f.id) && !(news && heard(f)) : knows.has(f.id) && !heard(f)))
  if (!changed.length) return null
  const shown = changed.map((f) => ({ id: f.id, name: f.name, ...(given.only && !given.only.has(f.id) ? {} : valuesOf(f, differs(f) ? was[f.id] : NOTHING, now?.[f.id])) }))
  const quiet = scanChunk('', 0, shown.map((f) => `${f.old ?? ''}\n${f.now ?? ''}`).join('\n')).length > 0
  return quiet ? shown.map(({ id, name }) => ({ id, name })) : shown
}
/**
 * The properties the worker asked to hear of, and that moved as far as it said from what it knows: what it read, was told since, or wrote itself, whichever
 * was last. So small steps add up. Null: it set no condition with its last read of the row, and hears of everything.
 */
function waitsFor(who: ReturnType<typeof readerOf>, agent: string | null, row: CellsNow, after: number, lines: readonly CellLine[]): Set<string> | null {
  const w = tellIfOf(who, row.id, agent, after)
  if (!w) return null
  const out = new Set<string>()
  for (const r of w.rules.values()) {
    let base = r.base
    const then: Record<string, unknown> = { ...row.props }
    for (const l of lines) {
      if (new Date(l.at).getTime() < r.at) break
      const cell = l.cells?.[r.field]
      if (cell && isOwnLine(l, who.conn, agent)) {
        base = cell[3] ? null : baseOf(r, cell[1], cellState(r.field, then))
        break
      }
      for (const f of Object.keys(l.cells ?? {})) then[f] = l.cells![f][0]
    }
    if (movedEnough(r, base, row.props?.[r.field], cellState(r.field, row.props))) out.add(r.field)
  }
  return out
}
/** In place of an old value: it is again what the connection read, after it was told of another or wrote one. */
const NOTHING = Symbol('as it was read')

/** Both as a list of rows prints them; nothing for a value that is long, gone from the choices, or somebody's name. */
function valuesOf(field: CollectionField, old: unknown, now: unknown): { old?: string; now?: string } {
  if (!SAFE.has(field.type)) return {}
  const print = (v: unknown): string | null => {
    const text = formatCell({ kind: 'field', name: field.name, field }, '', { [field.id]: v }, { refTitles: new Map(), personNames: new Map() })
    const empty = v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)
    const gone = Array.isArray(v) && v.some((o) => !field.options?.some((x) => x.id === o))
    return (!text && !empty) || gone || text.length > VALUE || /…$| more\)$/.test(text) ? null : text || 'empty'
  }
  const b = print(now)
  if (old === NOTHING) return b === null ? {} : { now: b }
  const a = print(old)
  return a === null || b === null ? {} : { old: a, now: b }
}

/** The new words of these sections, out of the index; a section flagged as an injection says only that it changed, or being told would limit the connection. */
async function tellWords(user: AuthUser, list: readonly Unseen[]): Promise<void> {
  if (!list.length) return
  const those = sql`jsonb_to_recordset(${JSON.stringify(list.map((x) => ({ p: x.pageId, a: x.section!.anchor, t: new Date(x.by[0].at).toISOString() })))}::jsonb) AS x(p uuid, a text, t timestamptz)`
  const [chunks, before] = (await Promise.all([
    db.execute(sql`
      SELECT c.page_id AS id, c.anchor, c.text, c.section_hash AS v, c.heading_path AS path, cardinality(c.suspicious) > 0 AS flagged
        FROM ${those} JOIN page_chunks c ON c.page_id = x.p AND c.anchor = x.a ORDER BY c.ord`),
    db.execute(sql`
      SELECT DISTINCT ON (x.p, x.a) x.p AS id, x.a AS anchor, h.before_text AS text
        FROM ${those} JOIN page_changes h ON h.page_id = x.p AND h.anchor = x.a AND h.changed_at >= x.t
       WHERE ${seesLogSql(sql`h`, user.id)} ORDER BY x.p, x.a, h.seq`),
  ])) as unknown as [{ id: string; anchor: string; text: string; v: string; path: string; flagged: boolean }[], { id: string; anchor: string; text: string | null }[]]
  for (const x of list) {
    const s = x.section!
    const parts = chunks.filter((c) => c.id === x.pageId && c.anchor === s.anchor)
    x.words = null
    // typed on since, or not in the index yet: what it says now is not known here
    if (!parts.length || parts.some((c) => c.v !== s.v || c.flagged)) continue
    const body = joinParts(parts.map((c) => c.text), parts[0].path, parts[0].v).trim()
    if (body.length <= WHOLE) {
      x.words = { text: body, whole: true }
      continue
    }
    const text = before.find((b) => b.id === x.pageId && b.anchor === s.anchor)?.text
    // the log has not got what it said, or not for this person: what is new in it is not known
    if (s.kind === 'changed' && (text === undefined || text === null)) continue
    const had = new Set((text ?? '').split('\n').map((l) => l.trim()))
    x.words = { text: body.split('\n').filter((l) => l.trim() && !had.has(l.trim())).join(' '), whole: false }
  }
}

/** People as the connection may name them: all, or those it meets in its part of the workspace (docs/adr/2766-*). */
async function namesFor(user: AuthUser, page: ReadonlyMap<string, { workspaceId: string }>, list: readonly { pageId: string; last: Cell }[]): Promise<(by: By, pageId: string) => string | null> {
  const ids = [...new Set(list.flatMap((x) => (x.last.by.userId ? [x.last.by.userId] : [])))]
  if (!ids.length) return () => null
  const reach = new Map<string, Set<string> | null>()
  for (const ws of new Set(list.map((x) => page.get(x.pageId)!.workspaceId))) reach.set(ws, await peopleInReach(ws, user.id))
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]))
  return (by, pageId) => {
    const met = reach.get(page.get(pageId)?.workspaceId ?? '')
    return by.userId && (met === null || met?.has(by.userId)) ? (names.get(by.userId) ?? null) : null
  }
}

/** Whether one of these pages is open to the connection now: only then it may hear that something of them was missed. */
export async function anyOpen(user: AuthUser, cells: readonly Cell[]): Promise<boolean> {
  const ids = cells.filter((x) => x.owner === null || x.owner === user.id).map((x) => x.pageId)
  if (!ids.length) return false
  const rows = (await db.execute(sql`SELECT 1 AS one FROM pages WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${mayOpen(user.id)} LIMIT 1`)) as unknown as unknown[]
  return rows.length > 0
}

/**
 * This worker was told of these, just now. That is no read (docs/adr/3180-*): the answer may stand beside a call that was written before it was seen. What was
 * read stays what it was, so a source counts as changed, and a task is held, until the connection reads it again.
 */
export function noteTold(user: AuthUser, agent: string | null, list: readonly Unseen[]): void {
  for (const x of list) {
    const places: [string, string][] = []
    if (x.section) places.push([x.section.anchor, x.section.v ?? ''])
    if (x.props) places.push([PROPS_PLACE, x.props])
    for (const f of (x.row && x.fields?.slice(0, MAX_FIELDS)) || []) if (f.id) places.push([cellPlace(f.id), cellState(f.id, x.row!.props)])
    markTold(readerOf(user), x.pageId, agent, places)
    const rules = x.row && marksOf(readerOf(user), x.pageId)?.tellIf?.get(agent ?? '')?.rules
    for (const f of (rules && x.fields?.slice(0, MAX_FIELDS)) || []) {
      const r = f.id ? rules!.get(f.id) : undefined
      if (r) Object.assign(r, { base: baseOf(r, x.row!.props?.[r.field], cellState(r.field, x.row!.props)), at: Date.now() })
    }
  }
}
