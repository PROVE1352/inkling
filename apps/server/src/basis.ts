import { createHash, randomUUID } from 'node:crypto'
import { and, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { z } from 'zod'
import type { BasisSourceDTO, CollectionField, RowCells } from '@inkling/shared'
import { isAutoFieldType, ROW_TITLE_CELL } from '@inkling/shared'
import { agentAllowedSql } from './agentAccess'
import type { AuthUser } from './auth'
import { cellPlace, forgetSections, givenCells, hasPage, hasSection, lastOf, markCells, marksOf, markSection, markTable, markTellIf, markUnsure, markWhole, missedProps, missedSection, missedText, ownProps, PROPS_PLACE, toldOf, toldOtherwise, UNSURE } from './basisMarks'
import type { Miss, Reader, Stands } from './basisMarks'
import { noteChanges, noteRead } from './changeRing'
import { flushLiveDocuments } from './collab'
import { rowVersionSql } from './collectionQuery/compile'
import { chunkBlocks, findSection, INTRO_ANCHOR, joinParts, MAX_CHUNKS_PER_PAGE, splitSections } from './context/chunker'
import type { Chunk } from './context/chunker'
import { agentProperties } from './context/pageVersion'
import { resolveMovedSection } from './context/sectionMoves'
import type { WrittenSection } from './context/sectionPatch'
import { currentBlocks, readOutline } from './context/sectionSource'
import { db, writeTx } from './db/index'
import { pages } from './db/schema'
import { docIndexIdle, flushDocIndex } from './docIndexer'
import { badRequest, notFound } from './errors'
import { connectionKey } from './leases'
import { liveDoc, liveDocChangedSinceStore, liveDocSeq } from './liveConnections'
import { visibleTo } from './pageDto'
import { memberOrGuestSql } from './pageGrants'
import { PAGE_UNIT_BYTES } from './requestLimit'
import { currentRowCall, currentWorker } from './rowHistory/call'
import { emptyCell, sameCell } from './rowHistory/record'
import { catchUp } from './rowHistory/store'
import { isPrivate, seesLogSql } from './sight'
import { twoFactorBlockedSql } from './twoFactorPolicy'
import { liveWorkspace } from './workspaceLive'
import { baseOf } from './tellIf'
import type { TellRule } from './tellIf'

/**
 * What a row or a section was written from (docs/adr/3160-* .. 3162-*). An agent names the pages it read (`from`), the server
 * keeps what each of them said at that moment as a hash, and whoever reads the row later is told whether they still say it.
 *
 * It is a remark, never a right: nothing here decides who may read, write or undo. A source is told of only to a reader who may
 * open it now (`mayOpen`): not that there is another one, not how many, not when it changed.
 */

/** Sources one row or section names, and a reader is told of: the newest of those they may open. */
export const MAX_SOURCES = 10
/** Of one row or section are kept (docs/adr/3162-*): more than are told, or a source that goes would tell how many others there are. */
const MAX_KEPT = 100
/** Different pages one call names, for all its rows. */
export const MAX_SOURCE_PAGES = 200

/** `from` of the writing routes: pages by full id, each with a section or without. An empty list forgets what was kept. */
export const fromSchema = z.array(z.object({ id: z.uuid().toLowerCase(), section: z.string().trim().min(1).max(500).optional() })).max(MAX_SOURCES)
export type SourceRef = z.infer<typeof fromSchema>[number]
/** Parsed next to a route's own body, so bodies without it stay as they are. */
export const fromBodySchema = z.object({ from: fromSchema.optional() })
export const rowsFromBodySchema = z.object({ from: fromSchema.optional(), rows: z.array(z.object({ from: fromSchema.optional() })) })

type Exec = { execute: (q: SQL) => Promise<unknown> }
const uuids = (ids: Iterable<string>): SQL => sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`
const texts = (all: Iterable<string>): SQL => sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify([...new Set(all)])}::jsonb))`

/** The reader may open the row of `pages` now: the conditions of findVisiblePage, for many. */
export const mayOpen = (userId: string): SQL =>
  and(
    isNull(pages.deletedAt),
    visibleTo(userId),
    memberOrGuestSql(pages.workspaceId, userId),
    liveWorkspace(pages.workspaceId),
    agentAllowedSql(pages.workspaceId),
    sql`NOT ${twoFactorBlockedSql(pages.workspaceId, userId)}`,
  )!

// ---------------------------------------------------------------------------
// what a page says now
// ---------------------------------------------------------------------------

/** A page, or one section of it by its heading block (INTRO_ANCHOR: the text before the first heading). */
interface Place {
  id: string
  /** '' = the whole page. */
  section: string
  anchor: string | null
}
const keyOf = (p: Pick<Place, 'id' | 'section'>) => `${p.id} ${p.section}`
/** Open, with text that is not stored yet. */
const isTyped = (id: string): boolean => {
  const doc = liveDoc(id)
  return !!doc && liveDocChangedSinceStore(doc)
}

interface Said {
  hash: string
  /** The section's anchor now. */
  anchor: string | null
}
/** Hash of something that is not there, or cannot be told: equal to nothing that is kept. */
const NOTHING = ''

const md5 = (s: string) => createHash('md5').update(s).digest('hex')
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))
/** The twins of the SQL below, for a page whose newest text is not in the index yet. */
const bodyHash = (chunks: readonly Chunk[]) => (chunks.length >= MAX_CHUNKS_PER_PAGE ? NOTHING : md5(chunks.filter((c) => c.part === 0).map((c) => c.sectionHash).sort(byBytes).join(',')))
const inSection = (chunks: readonly Chunk[], p: Place) => {
  const own = chunks.filter((c) => (p.section === INTRO_ANCHOR ? c.level === 0 : c.blockId === p.section))
  return own.length ? own : chunks.filter((c) => c.anchor === p.anchor)
}

export const propsHash = (properties: unknown) => md5(JSON.stringify(agentProperties(properties)))
/** A value as it counts: what shows nothing is nothing, several have no order, a choice goes by its name as well. */
const cellOf = (f: CollectionField, v: unknown) => {
  const list = (Array.isArray(v) ? v : [v]).map((x) => JSON.stringify(x)).sort()
  return [list, (f.options ?? []).filter((o) => (Array.isArray(v) ? v.includes(o.id) : v === o.id)).map((o) => o.name).sort()]
}
/**
 * The cells of a row, of the properties its database has now, with the agent next to a person. Not links (one is written on both sides, so linking
 * to a row would change it), nor what is worked out: rollups, formulas, votes, who and when.
 */
export function cellsHash(props: Record<string, unknown> | null, fields: readonly CollectionField[]): string {
  const said = fields.flatMap((f) => {
    if (f.type === 'relation' || f.type === 'rollup' || f.type === 'formula' || isAutoFieldType(f.type)) return []
    const [v, agent] = [props?.[f.id], props?.[`agent:${f.id}`]]
    return emptyCell(v) && emptyCell(agent) ? [] : [[f.id, emptyCell(v) ? null : cellOf(f, v), agent ?? null]]
  })
  return md5(JSON.stringify(said.sort((a, b) => byBytes(a[0] as string, b[0] as string))))
}

async function fieldsOf(collectionIds: Iterable<string | null>): Promise<Map<string | null, CollectionField[]>> {
  const ids = [...new Set(collectionIds)].filter((id) => id !== null)
  if (!ids.length) return new Map()
  const rows = (await db.execute(sql`SELECT c.page_id AS id, c.fields FROM collections c WHERE c.page_id = ANY(${uuids(ids)})`)) as unknown as { id: string; fields: CollectionField[] }[]
  return new Map(rows.map((r) => [r.id, r.fields]))
}

/**
 * What each place says now. Of a page: its sections whatever their order, its properties, and the cells of a row. Not its title, which is shown next to the answer, nor its
 * place, comments, ink or who read it. Of a section: its own heading and text. `read`: pages whose document was read already.
 */
async function saidNow(places: readonly Place[], read: ReadonlyMap<string, Chunk[]> = new Map()): Promise<Map<string, Said>> {
  const out = new Map<string, Said>()
  if (!places.length) return out
  const ids = [...new Set(places.map((p) => p.id))]
  // typed a few seconds ago: the index has it when the pass that waits has run
  const typing = new Map<string, Chunk[]>(read)
  for (const id of ids) {
    if (typing.has(id)) continue
    if (!docIndexIdle(id)) await flushDocIndex(id)
    if (isTyped(id)) typing.set(id, chunkBlocks(await currentBlocks(id)))
  }
  const whole = places.filter((p) => !p.section)
  if (whole.length) {
    const rows = (await db.execute(sql`
      SELECT p.id, p.parent_id AS "parentId", p.props, p.properties, b.body
        FROM pages p
        CROSS JOIN LATERAL (
          SELECT CASE WHEN count(*) >= ${MAX_CHUNKS_PER_PAGE} THEN 'at ' || (SELECT d.updated_at::text FROM page_docs d WHERE d.page_id = p.id)
                      ELSE md5(coalesce(string_agg(k.section_hash, ',' ORDER BY k.section_hash COLLATE "C") FILTER (WHERE k.part = 0), '')) END AS body
            FROM page_chunks k WHERE k.page_id = p.id) b
       WHERE p.id = ANY(${uuids(whole.map((p) => p.id))})
    `)) as unknown as { id: string; parentId: string | null; props: Record<string, unknown> | null; properties: unknown; body: string | null }[]
    const fields = await fieldsOf(rows.map((r) => r.parentId))
    for (const r of rows) {
      const body = typing.has(r.id) ? bodyHash(typing.get(r.id)!) : r.body
      out.set(keyOf({ id: r.id, section: '' }), { hash: body ? md5(`${body} ${propsHash(r.properties)} ${cellsHash(r.props, fields.get(r.parentId) ?? [])}`) : NOTHING, anchor: null })
    }
  }
  const parts = places.filter((p) => p.section)
  if (parts.length) {
    // the pages once, however many of their sections are asked for: by heading block, else by the anchor it had
    const rows = (await db.execute(sql`
      SELECT c.page_id AS id, c.anchor, min(CASE WHEN c.level = 0 THEN ${INTRO_ANCHOR} ELSE c.block_id END) AS section, min(c.heading_path) AS path, md5(string_agg(c.text, E'\n' ORDER BY c.part)) AS text
        FROM page_chunks c
       WHERE c.page_id = ANY(${uuids(parts.map((p) => p.id))})
         AND (c.level = 0 OR c.block_id = ANY(${texts(parts.map((p) => p.section))}) OR c.anchor = ANY(${texts(parts.map((p) => p.anchor ?? ''))}))
       GROUP BY c.page_id, c.anchor
    `)) as unknown as { id: string; section: string | null; anchor: string; path: string; text: string }[]
    const byBlock = new Map(rows.map((r) => [`${r.id} ${r.section}`, r]))
    const byAnchor = new Map(rows.map((r) => [`${r.id} ${r.anchor}`, r]))
    const stored = new Map(parts.map((p) => [keyOf(p), byBlock.get(keyOf(p)) ?? byAnchor.get(`${p.id} ${p.anchor}`)]))
    for (const p of parts) {
      const chunks = typing.has(p.id) ? inSection(typing.get(p.id)!, p) : null
      const s = chunks ? chunks.length ? { anchor: chunks[0].anchor, path: chunks[0].headingPath, text: md5(chunks.map((c) => c.text).join('\n')) } : undefined : stored.get(keyOf(p))
      out.set(keyOf(p), s ? { hash: md5(`${lastOf(s.path)}\n${s.text}`), anchor: s.anchor } : { hash: NOTHING, anchor: null })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// when it changed
// ---------------------------------------------------------------------------

/** Newest lines of the log looked at for one page. */
const LOOK = 200

interface Change {
  /** Of the change, which the log keeps for some months only. */
  at: Date
  /** Section, or null for the properties or cells. */
  anchor: string | null
  /** Its anchor before, when the change renamed it. */
  before: string | null
  /** The page has that section still: only then it may be named. */
  there: boolean
  mine: boolean
}

/** Changes of the text or the values of a page since a moment, newest first, as far as the reader may be told of them. */
async function changesAfter(asked: readonly { id: string; after: Date }[], user: Pick<AuthUser, 'id' | 'via'>): Promise<Change[][]> {
  if (!asked.length) return []
  const list = JSON.stringify(asked.map((a, i) => ({ i, p: a.id, t: a.after.toISOString() })))
  const { agent } = currentWorker()
  const rows = (await db.execute(sql`
    SELECT x.i, c.changed_at AS at, c.anchor, c.prev_anchor AS before,
           c.anchor IS NOT NULL AND EXISTS (SELECT 1 FROM page_chunks k WHERE k.page_id = c.page_id AND k.anchor = c.anchor) AS there,
           c.actor_id = ${user.id}::uuid AND c.via_client IS NOT DISTINCT FROM ${user.via?.slice(0, 100) ?? null}::text AND c.agent IS NOT DISTINCT FROM ${agent ?? null}::text AS mine
      FROM jsonb_to_recordset(${list}::jsonb) AS x(i int, p uuid, t timestamptz)
      CROSS JOIN LATERAL (SELECT * FROM page_changes n WHERE n.page_id = x.p ORDER BY n.seq DESC LIMIT ${LOOK}) c
     WHERE c.changed_at >= x.t AND (c.anchor IS NOT NULL AND c.kind IN ('added', 'modified', 'removed', 'renamed') OR c.kind = 'page_props')
       AND ${seesLogSql(sql`c`, user.id)}
     ORDER BY x.i, c.seq DESC
  `)) as unknown as { i: number; at: string | Date; anchor: string | null; before: string | null; there: boolean; mine: boolean | null }[]
  const out: Change[][] = asked.map(() => [])
  for (const r of rows) out[r.i].push({ at: new Date(r.at), anchor: r.anchor, before: r.before, there: r.there, mine: r.mine === true })
  return out
}

// ---------------------------------------------------------------------------
// what an agent read
// ---------------------------------------------------------------------------

/** Pages and rows as they stand, for what a connection was given of them (basisMarks.ts, docs/adr/3161-*). */
interface Look {
  stands: Map<string, Stands[]>
  props: Map<string, string>
  /** Of a database its rows, by their cells; null = more than TABLE_ROWS. */
  rows: Map<string, Map<string, string> | null>
  workspaces: Set<string>
}
const TABLE_ROWS = 5_000

export const readerOf = (user: Pick<AuthUser, 'id' | 'via' | 'grantId' | 'tokenId'>): Reader => ({ conn: connectionKey(user), id: user.id, via: user.via ?? null })
const worker = () => currentWorker().agent ?? null

const standsOf = (chunks: readonly Chunk[]): Stands[] =>
  chunks.filter((c) => c.part === 0).map((c) => ({ id: c.level === 0 ? INTRO_ANCHOR : (c.blockId ?? ''), anchor: c.anchor, path: c.headingPath, v: c.sectionHash }))

const headingBlock = sql`CASE WHEN c.level = 0 THEN ${INTRO_ANCHOR} ELSE coalesce(c.block_id, '') END`
/** The index does not have the newest text of the page yet. */
const waits = (id: string) => isTyped(id) || !docIndexIdle(id)

const typed = new WeakMap<object, { seq: number; stands: Stands[] }>()
/** The sections out of the document. An open one is taken apart once for each state: a read asks before and after. */
async function standsInDocument(id: string): Promise<Stands[]> {
  const doc = liveDoc(id)
  const seq = doc && liveDocSeq(doc)
  const known = doc && typed.get(doc)
  if (known && known.seq === seq) return known.stands
  const stands = standsOf(chunkBlocks(await currentBlocks(id)))
  if (doc && seq !== null) typed.set(doc, { seq, stands })
  return stands
}

/** The sections of these pages, by index, or out of the document where the index waits. `read`: pages whose document was read already. */
export async function standsNow(ids: readonly string[], read: ReadonlyMap<string, Chunk[]> = new Map()): Promise<Map<string, Stands[]>> {
  const out = new Map<string, Stands[]>(ids.map((id) => [id, []]))
  const indexed: string[] = []
  for (const id of ids) {
    if (read.has(id)) out.set(id, standsOf(read.get(id)!))
    else if (waits(id)) out.set(id, await standsInDocument(id))
    else indexed.push(id)
  }
  if (!indexed.length) return out
  const rows = (await db.execute(sql`
    SELECT c.page_id AS page, ${headingBlock} AS id, c.anchor, c.heading_path AS path, c.section_hash AS v
      FROM page_chunks c WHERE c.page_id = ANY(${uuids(indexed)}) AND c.part = 0`)) as unknown as (Stands & { page: string })[]
  for (const { page, ...s } of rows) out.get(page)!.push(s)
  return out
}

export interface CellsNow {
  id: string
  workspaceId: string
  parentId: string | null
  version: string
  props: Record<string, unknown> | null
  properties: unknown
  fields: readonly CollectionField[]
}
export async function cellsNow(which: SQL): Promise<CellsNow[]> {
  const [rows, all] = await Promise.all([
    db.execute(sql`
      SELECT id, workspace_id AS "workspaceId", parent_id AS "parentId", ${rowVersionSql(sql`props`)} AS version, props, properties FROM pages WHERE ${which}`) as unknown as Promise<Omit<CellsNow, 'fields'>[]>,
    db.execute(sql`SELECT c.page_id AS id, c.fields FROM collections c WHERE c.page_id IN (SELECT parent_id FROM pages WHERE ${which})`) as unknown as Promise<{ id: string; fields: CollectionField[] }[]>,
  ])
  const fields = new Map<string | null, CollectionField[]>(all.map((c) => [c.id, c.fields]))
  return rows.map((r) => ({ ...r, fields: fields.get(r.parentId) ?? [] }))
}

/**
 * The pages a tool is about to read as a whole. Looked at before the read and once more after it: what was the same both times is what the answer
 * holds. A section or a row says itself which version it is, so those need no look before. Called in the connection's scopes: a page it may not open is
 * not looked at, so an answer that refuses one takes no longer than for a page that is not there.
 */
export async function lookBefore(user: Pick<AuthUser, 'id' | 'grantId' | 'tokenId'>, ids: readonly string[]): Promise<Look | null> {
  return connectionKey(user) && ids.length ? lookAt(ids, mayOpen(user.id)) : null
}

/** In one statement for the usual page, of which nothing waits for the index. `open`: a condition on `pages`, for the rows of a database as well. */
async function lookAt(ids: readonly string[], open: SQL = sql`true`): Promise<Look> {
  if (!ids.length) return { stands: new Map(), props: new Map(), rows: new Map(), workspaces: new Set() }
  const waited = new Set(ids.filter(waits))
  const all = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.workspaceId} AS ws, ${pages.kind} AS kind, ${pages.properties} AS properties, (
             SELECT jsonb_agg(jsonb_build_object('id', ${headingBlock}, 'anchor', c.anchor, 'path', c.heading_path, 'v', c.section_hash))
               FROM page_chunks c WHERE c.page_id = ${pages.id} AND c.part = 0) AS stands
      FROM pages WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${open}`)) as unknown as { id: string; ws: string; kind: string; properties: unknown; stands: Stands[] | null }[]
  const stands = new Map(all.map((p) => [p.id, p.stands ?? []]))
  for (const id of stands.keys()) if (waited.has(id) || waits(id)) stands.set(id, await standsInDocument(id))
  const rows: Look['rows'] = new Map()
  for (const { id } of all.filter((p) => p.kind === 'collection')) {
    const list = await cellsNow(sql`parent_id = ${id}::uuid AND deleted_at IS NULL AND ${open} LIMIT ${TABLE_ROWS + 1}`)
    rows.set(id, list.length > TABLE_ROWS ? null : new Map(list.map((r) => [r.id, cellsHash(r.props, r.fields)])))
  }
  return { stands, props: new Map(all.map((p) => [p.id, propsHash(p.properties)])), rows, workspaces: new Set(all.map((p) => p.ws)) }
}

/** What an answer gave: the text itself, never its outline, a number worked out from it, or its history. */
export interface Given {
  /** Pages as a whole, and how they stood before they were read. */
  whole?: readonly string[]
  /** Their versions as the answer has them. */
  versions?: ReadonlyMap<string, string>
  /** The answer had no text, only that these versions, which the caller named, are the newest: a part, unless they were given in full before (hasPage, hasSection). */
  known?: boolean
  before?: Look | null
  /** With the versions the answer has. `was`: the version the caller has of it, under an older heading. */
  sections?: readonly { pageId: string; anchor: string; version: string; was?: string }[]
  /** Sections it had read of which the answer said that they are gone. */
  gone?: { pageId: string; anchors: readonly string[] }
  /** Rows, by their cells. `only`: ids of the properties that were shown in full, where some were left out or cut. */
  rows?: readonly { id: string; version: string; only?: readonly string[] }[]
  /** Which later changes of these rows are told (docs/adr/3224-*). */
  tellIf?: readonly TellRule[]
  /** Cut, or a selection: an earlier read in full is not brought up to date by it. */
  part?: boolean
}

/** Keeps what a connection was given now. What cannot be told for certain counts as changed until it is read again. */
export async function noteAgentRead(user: Pick<AuthUser, 'id' | 'via' | 'grantId' | 'tokenId'>, { whole = [], versions, known, before, sections = [], gone, rows = [], part, tellIf = [] }: Given): Promise<void> {
  const who = readerOf(user)
  if (gone?.anchors.length) forgetSections(who, gone.pageId, gone.anchors)
  if (!who.conn || !(whole.length || sections.length || rows.length)) return
  const at = currentRowCall()?.began ?? Date.now()
  try {
    const now = await lookAt(whole)
    noteRead(who.conn, now.workspaces, at)
    for (const id of whole) {
      const [was, is] = [before?.stands.get(id) ?? [], now.stands.get(id) ?? []]
      const same = (s: Stands, list: readonly Stands[]) => list.some((x) => x.id === s.id && x.v === s.v)
      const all = [...is.map((s) => (same(s, was) ? s : { ...s, v: UNSURE })), ...was.filter((s) => !is.some((x) => x.id === s.id)).map((s) => ({ ...s, v: UNSURE }))]
      const props = now.props.get(id) ?? UNSURE
      const v = versions?.get(id)
      const cut = part || (known && !(v && hasPage(who, id, v)))
      markWhole(who, id, all, before?.props.get(id) === props ? props : UNSURE, at, cut, v)
      const table = now.rows.get(id)
      if (table === undefined) continue
      const had = before?.rows.get(id)
      markTable(who, id, table && had ? new Map([...table].map(([row, hash]) => [row, had.get(row) === hash ? hash : UNSURE])) : null, at, cut)
    }
    if (sections.length) {
      const found = (await db.execute(sql`
        SELECT c.page_id AS page, ${headingBlock} AS id, c.anchor, c.heading_path AS path, c.section_hash AS v, c.workspace_id AS ws
          FROM page_chunks c WHERE c.page_id = ANY(${uuids(sections.map((s) => s.pageId))}) AND c.anchor = ANY(${texts(sections.map((s) => s.anchor))}) AND c.part = 0`)) as unknown as (Stands & { page: string; ws: string })[]
      noteRead(who.conn, found.map((r) => r.ws), at)
      const by = new Map(found.map((r) => [`${r.page} ${r.anchor}`, r]))
      for (const s of sections) {
        const r = by.get(`${s.pageId} ${s.anchor}`)
        markSection(who, s.pageId, { id: r?.id || null, anchor: s.anchor, path: r?.v === s.version ? r.path : null, v: s.version }, at, part || (known && !hasSection(who, s.pageId, s.was ?? s.version)))
      }
    }
    if (rows.length) {
      const given = new Map(rows.map((r) => [r.id, r]))
      const found = await cellsNow(sql`id = ANY(${uuids(given.keys())})`)
      noteRead(who.conn, found.map((r) => r.workspaceId), at)
      for (const r of found) {
        const same = r.version === given.get(r.id)!.version
        markCells(who, r.id, r.parentId, same ? cellsHash(r.props, r.fields) : UNSURE, at, given.get(r.id)!.only)
        // changed while it was read: what the answer said is not known here, so every change is told
        markTellIf(who, r.id, worker(), same ? tellIf.map((t) => ({ ...t, base: baseOf(t, r.props?.[t.field], cellState(t.field, r.props)) })) : [], at)
      }
    }
  } catch (err) {
    console.error('[inkling] what an agent read is not noted', err)
    for (const id of new Set([...whole, ...sections.map((s) => s.pageId), ...rows.map((r) => r.id)])) markUnsure(who, id, at)
  }
}

/** Somebody changed properties of a document, which the change log has no line for. For a connection it is its own edit. */
export function noteProperties(user: AuthUser, page: { id: string; workspaceId: string; scope: string }, was: unknown, now: unknown): void {
  if (propsHash(was) === propsHash(now)) return
  const [a, b] = [was, now].map((p) => new Map(agentProperties(p).map((x) => [x.name, JSON.stringify(x)])))
  const places = [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k))
  ownProps(readerOf(user), page.id, worker(), propsHash(was), propsHash(now))
  const by = { userId: user.id, via: user.via ?? null, conn: connectionKey(user) || null, ...currentWorker() }
  noteChanges([{ workspaceId: page.workspaceId, pageId: page.id, above: null, what: 'props', places, by, owner: isPrivate(page) ? user.id : null, at: Date.now() }])
}

/**
 * Whether the connection's own edits since alone made the cells out of those it was given: they are taken back one after the other, as the history
 * of the row has them, until the cells are what it read. An edit of somebody else in between, logged or not, breaks the row.
 */
async function ownCells(who: Reader, row: CellsNow, given: { hash: string; at: number }): Promise<boolean> {
  const lines = (await db.execute(sql`
    SELECT h.cells FROM row_changes h WHERE h.page_id = ${row.id}::uuid AND h.kind = 'cells' AND h.conn = ${who.conn} AND h.agent IS NOT DISTINCT FROM ${worker()}::text
       AND h.at >= ${new Date(given.at).toISOString()}::timestamptz
     ORDER BY h.id DESC LIMIT 50`)) as unknown as { cells: RowCells | null }[]
  const props = { ...row.props }
  for (const { cells } of lines) {
    for (const [f, [old, now, , large]] of Object.entries(cells ?? {})) {
      if (large) return false
      if (f === ROW_TITLE_CELL) continue
      if (!sameCell(props[f], now)) return false
      props[f] = old
    }
    if (cellsHash(props, row.fields) === given.hash) return true
  }
  return false
}

export interface CellLine {
  cells: RowCells | null
  conn: string | null
  agent: string | null
  at: Date | string
}
/** The newest lines of the history of these rows, as far as the person may be told of them. */
export async function cellLines(user: Pick<AuthUser, 'id'>, rows: readonly string[]): Promise<Map<string, CellLine[]>> {
  const out = new Map<string, CellLine[]>(rows.map((id) => [id, []]))
  if (!rows.length) return out
  const found = (await db.execute(sql`
    SELECT r.id::text AS id, h.cells, h.conn, h.agent, h.at FROM unnest(${uuids(rows)}) AS r(id)
     CROSS JOIN LATERAL (SELECT * FROM row_changes n WHERE n.page_id = r.id AND n.kind = 'cells' AND (n.owner_id IS NULL OR n.owner_id = ${user.id}::uuid) ORDER BY n.id DESC LIMIT 50) h
     ORDER BY r.id, h.id DESC
  `)) as unknown as (CellLine & { id: string })[]
  for (const { id, ...line } of found) out.get(id)!.push(line)
  return out
}
/** A property and the agent kept next to it (docs/adr/1861-*) are one place. */
export const fieldOf = (key: string) => (key.startsWith('agent:') ? key.slice(6) : key)
/** This worker's own line: the same connection, unless both have a name and it is not the same one. */
export const isOwnLine = (l: CellLine, conn: string, agent: string | null) => l.conn === conn && (!l.agent || !agent || l.agent === agent)
/** How a property of a row stands, to be compared with what a worker was told. */
export const cellState = (id: string, row: Record<string, unknown> | null) => md5(JSON.stringify([emptyCell(row?.[id]) ? null : row![id], row?.[`agent:${id}`] ?? null]))

/** How this worker knows each property that it was told of, or wrote itself, since it was given the row: as it was told last or wrote last, whichever was later. */
export function knownCells(who: Reader, agent: string | null, row: CellsNow, given: { at: number; nth: number }, lines: readonly CellLine[]): Map<string, string> {
  const own = new Map<string, { v: string; at: number }>()
  const then: Record<string, unknown> = { ...row.props }
  for (const l of lines) {
    const at = new Date(l.at).getTime()
    if (at < given.at) break
    const keys = Object.keys(l.cells ?? {})
    if (isOwnLine(l, who.conn, agent)) for (const id of new Set(keys.map(fieldOf))) if (!own.has(id)) own.set(id, { v: cellState(id, then), at })
    for (const f of keys) then[f] = l.cells![f][0]
  }
  const m = marksOf(who, row.id)
  return new Map(
    row.fields.flatMap((f): [string, string][] => {
      const [told, left] = [toldOf(m, agent, cellPlace(f.id), given.nth), own.get(f.id)]
      const v = told && left ? (told.at >= left.at ? told.v : left.v) : (told ?? left)?.v
      return v === undefined ? [] : [[f.id, v]]
    }),
  )
}
/** Those of them that stand otherwise now. */
function knownOtherwise(who: Reader, agent: string | null, row: CellsNow, given: { at: number; nth: number }, lines: readonly CellLine[]): Set<string> {
  return new Set([...knownCells(who, agent, row, given, lines)].filter(([id, v]) => v !== cellState(id, row.props)).map(([id]) => id))
}

/** The text of a section that stands there. */
async function bodyOf(id: string, s: Stands, read: ReadonlyMap<string, Chunk[]>): Promise<string> {
  const parts = read.has(id)
    ? read.get(id)!.filter((c) => c.anchor === s.anchor)
    : ((await db.execute(sql`SELECT c.text FROM page_chunks c WHERE c.page_id = ${id}::uuid AND c.anchor = ${s.anchor} AND c.section_hash = ${s.v} ORDER BY c.ord`)) as unknown as { text: string }[])
  return joinParts(parts.map((c) => c.text), s.path, s.v)
}

/**
 * For each source null when it is as the connection was given it, but for its own edits, or was never given; else the moment before the first
 * change that the log can name, or of the read when it has none. What was given is compared with what stands there, so nothing hangs on the log: it leaves out
 * a change that was taken back, one made while the page was private, a synced sheet. Asked after the hash of the source was taken: a change in between
 * makes the source changed at the next read.
 */
async function changedSinceRead(user: AuthUser, places: readonly Place[], of: (id: string) => { parentId: string | null; isRow: boolean }, read: ReadonlyMap<string, Chunk[]>): Promise<(Date | null)[]> {
  const who = readerOf(user)
  const out: (Date | null)[] = places.map(() => null)
  if (!who.conn) return out
  const cellsOf = (p: Place) => (!p.section && of(p.id).isRow ? givenCells(who, p.id, of(p.id).parentId) : null)
  const known = places.flatMap((place, i) => {
    const [m, cells] = [marksOf(who, place.id), cellsOf(place)]
    return m || cells ? [{ i, place, m, cells }] : []
  })
  if (!known.length) return out
  const pagesOf = (list: typeof known) => [...new Set(list.map((k) => k.place.id))]
  const stands = await standsNow(pagesOf(known.filter((k) => k.m)), read)
  const whole = pagesOf(known.filter((k) => !k.place.section))
  const rows = new Map((whole.length ? await cellsNow(sql`id = ANY(${uuids(whole)})`) : []).map((r) => [r.id, r]))
  const missed: { i: number; place: Place; list: Miss[]; at: number }[] = []
  // once for all: with the log held up it takes its two seconds
  let waitedFor: Promise<void> | null = null
  const logged = () => (waitedFor ??= catchUp())
  for (const { i, place, m, cells } of known) {
    const now = stands.get(place.id) ?? []
    const list: (Miss | null)[] = []
    if (place.section) {
      const s = now.find((x) => x.id === place.section)
      if (m && s) list.push((await missedSection(m, s, now, worker(), () => bodyOf(place.id, s, read))) ?? toldOtherwise(m, now, worker()).find((x) => x.anchor === s.anchor) ?? null)
    } else {
      const row = rows.get(place.id)
      if (m) list.push(...missedText(m, now, worker()), ...toldOtherwise(m, now, worker()), row ? missedProps(m, propsHash(row.properties), worker()) : null)
      const heard = toldOf(m, worker(), PROPS_PLACE)
      if (row && heard && heard.v !== propsHash(row.properties)) list.push({ anchor: null, at: m?.props?.at ?? heard.at })
      if (cells && row) {
        const same = cells.hash === cellsHash(row.props, row.fields)
        if (!same) await logged()
        if (!same && (cells.hash === UNSURE || !(await ownCells(who, row, cells)))) list.push({ anchor: null, at: cells.at })
        // as it was read, but told of otherwise since, or left otherwise by an edit of its own
        else if (knownOtherwise(who, worker(), row, cells, (await cellLines(user, [row.id])).get(row.id)!).size) list.push({ anchor: null, at: cells.at })
      }
    }
    const real = list.filter((x) => x !== null)
    if (real.length) missed.push({ i, place, list: real, at: Math.min(...real.map((x) => x.at)) })
  }
  if (!missed.length) return out
  await logged()
  const log = await changesAfter(missed.map((x) => ({ id: x.place.id, after: new Date(x.at) })), user)
  missed.forEach(({ i, list, at }, n) => {
    const about = log[n].filter((c) => !c.mine && list.some((x) => c.at.getTime() >= x.at && (c.anchor === x.anchor || (x.anchor !== null && c.before === x.anchor))))
    out[i] = new Date((about.at(-1)?.at.getTime() ?? at) - 1)
  })
  return out
}

// ---------------------------------------------------------------------------
// writing
// ---------------------------------------------------------------------------

export interface Source extends Place {
  title: string
  hash: string
  /** Changes after this moment are changes since. */
  at: Date
  /** It changed after the writer had read it, and before this write. */
  stale: boolean
  /** As the caller named it (sourcesOf). */
  named: string[]
}
const nameOf = (r: SourceRef) => `${r.id} ${r.section ?? ''}`

/** Those of the resolved sources that these references name (rows of one call, each with its own). */
export function sourcesOf(sources: readonly Source[], refs: readonly SourceRef[]): Source[] {
  const names = new Set(refs.map(nameOf))
  return sources.filter((s) => s.named.some((n) => names.has(n)))
}

/** The same words for a page that is not there and for one the writer may not open. */
const noSource = (ids: string[]) => notFound('PAGE_NOT_FOUND', `from: ${ids.join(', ')} not found; nothing was written`)

/**
 * The pages a writer names as its sources, as they are now; called before the write. `self`: the page that is written, which is no source of
 * itself except by a section. Each page is read once, however many rows and sections name it; `charge` counts what is read by its stored bytes.
 */
export async function resolveSources(user: AuthUser, refs: readonly SourceRef[] | undefined, charge: (bytes: number) => void, self?: string): Promise<Source[]> {
  const wanted = [...new Map((refs ?? []).filter((r) => r.section || r.id !== self).map((r) => [nameOf(r), r])).values()]
  if (!wanted.length) return []
  const ids = [...new Set(wanted.map((r) => r.id))]
  if (ids.length > MAX_SOURCE_PAGES) throw badRequest(`from: at most ${MAX_SOURCE_PAGES} different pages in one call. Nothing was written`)
  const rows = await db
    .select({
      id: pages.id,
      title: pages.title,
      kind: pages.kind,
      parentId: pages.parentId,
      isRow: sql<boolean>`EXISTS (SELECT 1 FROM collections c WHERE c.page_id = ${pages.parentId})`,
      bytes: sql<number>`coalesce((SELECT octet_length(d.state) FROM page_docs d WHERE d.page_id = ${pages.id}), 0)`,
      // just made: its sections may still be on their way into the index
      indexed: sql<boolean>`EXISTS (SELECT 1 FROM page_chunk_index i WHERE i.page_id = ${pages.id})`,
    })
    .from(pages)
    .where(and(sql`${pages.id} = ANY(${uuids(ids)})`, mayOpen(user.id)))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const missing = ids.filter((id) => !byId.has(id))
  if (missing.length) throw noSource(missing)
  for (const r of rows) if (r.kind !== 'doc') throw badRequest(`from: ${r.id} is no document or row; name the rows or pages you read. Nothing was written`)
  // large ones as a read of each, small ones together once they are many
  for (const r of rows) if (r.bytes >= PAGE_UNIT_BYTES) charge(r.bytes)
  const small = rows.filter((r) => r.bytes < PAGE_UNIT_BYTES)
  if (small.length > MAX_SOURCES) charge(small.reduce((sum, r) => sum + Math.max(r.bytes, PAGE_UNIT_BYTES / 16), 0))

  // typed a few seconds ago: stored and indexed first, so that the index answers for the open page as well
  await storeOpen(ids)
  const read = new Map<string, Chunk[]>()
  const outlines = new Map<string, { anchor: string; blockId: string | null; headingPath: string[] }[]>()
  for (const r of rows) {
    const named = wanted.some((w) => w.id === r.id && w.section)
    if (isTyped(r.id) || !r.indexed) {
      const blocks = await currentBlocks(r.id)
      read.set(r.id, chunkBlocks(blocks))
      if (named) outlines.set(r.id, splitSections(blocks))
    } else if (named) outlines.set(r.id, await readOutline(r.id))
  }
  const places = new Map<string, Place>()
  const names = new Map<string, string[]>()
  for (const r of wanted) {
    let place: Place = { id: r.id, section: '', anchor: null }
    if (r.section) {
      const outline = outlines.get(r.id)!
      const ref = r.section.replace(/^§/, '')
      let s = findSection(outline, ref)
      if (!s) {
        const moved = await resolveMovedSection(r.id, ref, outline.map((x) => x.anchor))
        if (moved.status === 'moved') s = outline.find((x) => x.anchor === moved.anchor) ?? null
      }
      if (!s) throw badRequest(`from: page ${r.id} has no section "${r.section}"; read it again. Nothing was written`)
      place = { id: r.id, section: s.blockId ?? INTRO_ANCHOR, anchor: s.anchor }
    }
    places.set(keyOf(place), place)
    names.set(keyOf(place), [...(names.get(keyOf(place)) ?? []), nameOf(r)])
  }
  const list = [...places.values()]
  const said = await saidNow(list, read)
  const now = new Date()
  const missed = await changedSinceRead(user, list, (id) => byId.get(id)!, read)
  return list.map((p, i) => ({
    ...p,
    title: byId.get(p.id)!.title,
    hash: missed[i] ? NOTHING : (said.get(keyOf(p))?.hash ?? NOTHING),
    at: missed[i] ?? now,
    stale: missed[i] !== null,
    named: names.get(keyOf(p)) ?? [],
  }))
}

/** Stores and indexes what is typed in these pages, so that the log has it. What cannot be stored is read out of the open page. */
async function storeOpen(ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    try {
      await flushLiveDocuments([id])
      if (!docIndexIdle(id)) await flushDocIndex(id) // closed a moment ago
    } catch (err) {
      console.error('[inkling] open source not stored', id, err)
    }
  }
}

/** What is written: a row or page ('' as section), or a section by its heading block, with its version before and after the write. */
export interface BasisTarget {
  pageId: string
  section?: WrittenSection
  sources: readonly Source[]
  /** The text was replaced as a whole, the list was empty, or the row is new: what was kept before is not its source any more. */
  fresh?: boolean
}

/** Keeps the sources, with the write of `writer` when `exec` is its transaction. A source that is deleted for good meanwhile is left out. */
export async function storeBasis(exec: Exec, writer: string, targets: readonly BasisTarget[]): Promise<void> {
  const list = targets.map((t) => ({ p: t.pageId, b: t.section?.block ?? '', v: t.section?.version ?? null, was: t.section?.was ?? null, fresh: !!t.fresh, sources: t.sources }))
  const wanted = [...new Set(list.flatMap((t) => t.sources.map((s) => s.id)))]
  // held until the write commits: a purge that runs now is waited for, one that comes now waits
  const held = wanted.length ? ((await exec.execute(sql`SELECT id FROM pages WHERE id = ANY(${uuids(wanted)}) ORDER BY id FOR KEY SHARE`)) as { id: string }[]) : []
  const there = new Set(held.map((r) => r.id))
  const cleared = list.filter((t) => t.fresh)
  if (cleared.length) {
    await exec.execute(sql`
      DELETE FROM write_basis w USING jsonb_to_recordset(${JSON.stringify(cleared.map(({ p, b }) => ({ p, b })))}::jsonb) AS x(p uuid, b text)
       WHERE w.page_id = x.p AND w.section = x.b`)
  }
  const lines = list.flatMap((t) => t.sources.filter((s) => there.has(s.id)).map((s) => ({ p: t.p, b: t.b, v: t.v, s: s.id, ss: s.section, sa: s.anchor, h: s.hash, t: s.at.toISOString() })))
  if (!lines.length) return
  const those = (ts: typeof list) => sql`jsonb_to_recordset(${JSON.stringify(ts.map(({ p, b, v, was }) => ({ p, b, v, was })))}::jsonb) AS x(p uuid, b text, v text, was text)`
  // Text added to a section leaves its other sources as they are: they stay up to date when they were, and a section that somebody
  // had changed without naming a source stays marked (''), whatever is added to it.
  const added = list.filter((t) => t.b && !t.fresh)
  if (added.length) {
    await exec.execute(sql`
      UPDATE write_basis w SET section_version = CASE WHEN w.section_version = x.was THEN x.v ELSE '' END
        FROM ${those(added)} WHERE w.page_id = x.p AND w.section = x.b`)
  }
  await exec.execute(sql`
    INSERT INTO write_basis (page_id, section, section_version, source_id, source_section, source_anchor, said, call_id, at, written_at)
    SELECT y.p, y.b, CASE WHEN y.b <> '' AND EXISTS (SELECT 1 FROM write_basis o WHERE o.page_id = y.p AND o.section = y.b AND o.section_version = '') THEN '' ELSE y.v END,
           y.s, y.ss, y.sa, y.h, ${currentRowCall()?.id ?? randomUUID()}::uuid, y.t, ${new Date().toISOString()}::timestamptz
      FROM jsonb_to_recordset(${JSON.stringify(lines)}::jsonb) AS y(p uuid, b text, v text, s uuid, ss text, sa text, h text, t timestamptz)
    ON CONFLICT (page_id, section, source_id, source_section, call_id) DO UPDATE
      SET id = excluded.id, section_version = excluded.section_version, source_anchor = excluded.source_anchor, said = excluded.said, at = excluded.at, written_at = excluded.written_at`)
  // of each source the newest line, and for a row, whose calls are undone, the one before it
  const over = list.filter((t) => !t.fresh)
  if (!over.length) return
  await exec.execute(sql`
    DELETE FROM write_basis WHERE id IN (
      SELECT y.id FROM (SELECT w.id, w.section, row_number() OVER (PARTITION BY w.page_id, w.section, w.source_id, w.source_section ORDER BY w.id DESC) AS nth
                          FROM ${those(over)} JOIN write_basis w ON w.page_id = x.p AND w.section = x.b) y
       WHERE y.nth > CASE WHEN y.section = '' THEN 2 ELSE 1 END)`)
  // Far more than anybody is told of. Only sources the writer may open are counted and go: that one of them went tells nothing of the others.
  const many = (await exec.execute(sql`
    SELECT x.p FROM ${those(over)} JOIN write_basis w ON w.page_id = x.p AND w.section = x.b GROUP BY x.p, x.b HAVING count(*) > ${MAX_KEPT}`)) as unknown[]
  if (!many.length) return
  await exec.execute(sql`
    DELETE FROM write_basis WHERE id IN (
      SELECT z.id FROM (
        SELECT y.id, dense_rank() OVER (PARTITION BY y.page_id, y.section ORDER BY y.top DESC) AS source
          FROM (SELECT w.id, w.page_id, w.section, max(w.id) OVER (PARTITION BY w.page_id, w.section, w.source_id, w.source_section) AS top
                  FROM ${those(over)} JOIN write_basis w ON w.page_id = x.p AND w.section = x.b JOIN pages ON ${pages.id} = w.source_id
                 WHERE ${mayOpen(writer)}) y) z
       WHERE z.source > ${MAX_KEPT})`)
}

/**
 * After a write to sections of a page. `written`: every section the write put text into; `replaced`: the whole text of that section is the writer's
 * now. The text is stored: when its sources cannot be, that is logged and the writer is told (`basisLost`). Writes to one page take turns here: each
 * goes over the lines of the others, and side by side they were deadlocks.
 */
export async function storeSectionBasis(user: Pick<AuthUser, 'id'>, pageId: string, written: readonly (WrittenSection & { replaced: boolean })[], from: readonly SourceRef[], sources: readonly Source[]): Promise<{ basisLost?: true }> {
  if (!written.length) return {}
  try {
    await writeTx(async (tx) => {
      const held = await tx.execute(sql`SELECT id FROM pages WHERE id = ${pageId}::uuid FOR NO KEY UPDATE`)
      if (held.length) await storeBasis(tx, user.id, written.map(({ replaced, ...section }) => ({ pageId, section, sources, fresh: !from.length || replaced })))
    })
    return {}
  } catch (err) {
    console.error('[inkling] sources of a section not kept', pageId, err)
    return { basisLost: true }
  }
}

/**
 * An undone call takes its sources along (rowHistory/undo.ts), and so do later writes to the row that changed no cell: they named sources for the
 * values that are taken back now. `waiting`: calls whose cells are not in the history yet. The rows are locked.
 */
export async function dropBasisOfCall(exec: Exec, call: string, rowIds: readonly string[], waiting: Iterable<string>): Promise<void> {
  if (!rowIds.length) return
  await exec.execute(sql`
    DELETE FROM write_basis w WHERE w.page_id = ANY(${uuids(rowIds)}) AND (w.call_id = ${call}::uuid OR (w.section = ''
       AND w.written_at >= (SELECT min(h.at) FROM row_changes h WHERE h.page_id = w.page_id AND h.call_id = ${call}::uuid)
       AND w.call_id <> ALL(${uuids(waiting)})
       AND NOT EXISTS (SELECT 1 FROM row_changes h WHERE h.page_id = w.page_id AND h.call_id = w.call_id)))`)
}

/** For the answer of a write: sources that had changed since the writer read them. Nothing when there are none. */
export function staleSources(sources: readonly Source[]): { basisChanged?: BasisSourceDTO[] } {
  const stale = sources.filter((s) => s.stale)
  return stale.length ? { basisChanged: stale.map((s) => ({ id: s.id, title: s.title, ...(s.anchor ? { anchor: s.anchor } : {}), changed: true, changedAt: null, changedIn: [] })) } : {}
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

export interface Basis extends BasisSourceDTO {
  pageId: string
  /** Of the source. */
  workspaceId: string
  /** The section that was written from it; null = the row or page itself. */
  section: string | null
  /** That section was changed since, by somebody who named no source. */
  edited: boolean
}

/** Sections of a page that are named as changed. */
const MAX_NAMED = 3

/**
 * The sources of these pages, each as the reader may open it now; those they may not open are left out without a word. The caller
 * has let the reader to the pages in `ids`. One lookup by key when nothing is kept.
 */
export async function basisOf(user: Pick<AuthUser, 'id' | 'via'>, ids: readonly string[], opts: { rowsOnly?: boolean } = {}): Promise<Basis[]> {
  if (!ids.length) return []
  // the newest ones of those they may open: how many there are besides cannot be told from what is missing
  const kept = (await db.execute(sql`
    SELECT * FROM (SELECT newest.*, row_number() OVER (PARTITION BY "pageId", section ORDER BY n DESC) AS place FROM (
      SELECT DISTINCT ON (w.page_id, w.section, w.source_id, w.source_section) w.id AS n,
             w.page_id AS "pageId", w.section, w.section_version AS "sectionVersion", w.source_id AS id, w.source_section AS "sourceSection", w.source_anchor AS anchor, w.said, w.at,
             ${pages.title} AS title, ${pages.workspaceId} AS "workspaceId"
        FROM write_basis w JOIN pages ON ${pages.id} = w.source_id
       WHERE w.page_id = ANY(${uuids(ids)}) ${opts.rowsOnly ? sql`AND w.section = ''` : sql``} AND ${mayOpen(user.id)}
       ORDER BY w.page_id, w.section, w.source_id, w.source_section, w.id DESC) newest) told
     WHERE place <= ${MAX_SOURCES}
     ORDER BY n
  `)) as unknown as { pageId: string; section: string; sectionVersion: string | null; id: string; sourceSection: string; anchor: string | null; said: string; at: string | Date; title: string; workspaceId: string }[]
  if (!kept.length) return []
  const places = new Map<string, Place>()
  for (const k of kept) places.set(keyOf({ id: k.id, section: k.sourceSection }), { id: k.id, section: k.sourceSection, anchor: k.anchor })
  const said = await saidNow([...places.values()])
  const own = await sectionsOf(kept.filter((k) => k.section).map((k) => k.pageId))
  const now = kept.flatMap((k) => {
    const s = said.get(keyOf({ id: k.id, section: k.sourceSection }))
    const mine = k.section ? own.get(`${k.pageId} ${k.section}`) : undefined
    if (k.section && !mine) return [] // the section is gone, and with it what it was written from
    return [{ k, anchor: s?.anchor ?? k.anchor, changed: !k.said || s?.hash !== k.said, section: mine?.anchor ?? null, edited: !!mine && mine.version !== k.sectionVersion }]
  })
  const changed = now.filter((n) => n.changed)
  const log = await changesAfter(changed.map((n) => ({ id: n.k.id, after: new Date(n.k.at) })), user)
  return now.map((n) => {
    const lines = n.changed ? log[changed.indexOf(n)].filter((c) => !n.k.sourceSection || c.anchor === n.anchor || c.anchor === n.k.anchor) : []
    return {
      pageId: n.k.pageId,
      section: n.section,
      edited: n.edited,
      id: n.k.id,
      title: n.k.title,
      workspaceId: n.k.workspaceId,
      ...(n.anchor ? { anchor: n.anchor } : {}),
      changed: n.changed,
      changedAt: lines[0]?.at.toISOString() ?? null,
      changedIn: n.k.sourceSection ? [] : [...new Set(lines.flatMap((c) => (c.anchor && c.there ? [c.anchor] : [])))].slice(0, MAX_NAMED),
    }
  })
}

/** Sections of these pages by heading block, with the version they have now. */
async function sectionsOf(ids: readonly string[]): Promise<Map<string, { anchor: string; version: string }>> {
  const out = new Map<string, { anchor: string; version: string }>()
  for (const id of new Set(ids)) for (const s of await readOutline(id)) out.set(`${id} ${s.blockId ?? INTRO_ANCHOR}`, { anchor: s.anchor, version: s.version })
  return out
}
