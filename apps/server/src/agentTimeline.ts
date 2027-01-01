import { and, eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { BOARD_EVIDENCE_FIELD, doneSelect, ROW_TITLE_CELL, stateOfRow, taskStateOf } from '@inkling/shared'
import type { AgentTimelineDTO, CollectionField, TimelineItemDTO } from '@inkling/shared'
import { agentViaSql } from './agentVia'
import type { AuthUser } from './auth'
import { claimEndOfKind, isTaken } from './claimLines'
import { basisOf } from './basis'
import { PATH_SEP } from './context/chunker'
import { db } from './db/index'
import { agentInstructions, apiTokens, collections, pages } from './db/schema'
import { visibleTo } from './pageDto'
import { ruleOpenSql } from './ruleFrom'
import { tellsSomething } from './rowHistory/read'
import { seesLogSql } from './sight'
import { EXAMPLE_CONNECTION } from './suggestions'
import { outcomeOfKind } from './taskEnds'

/**
 * What one AI of a person did, out of what is written down anyway (docs/adr/3221-*): the change log, the history of rows, claims, questions and
 * suggestions. An AI is a person and the name of an app, as on the team page.
 *
 * Every statement here reads `pages` through `visibleTo` and leaves out the trash: what was done on a page the reader may not open now is not in the answer, and
 * nothing in it says that something is missing.
 */

const DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1_000
/** Lines read of the change log, and as many of the history of rows. Beyond them the timeline ends earlier, and says so. */
const MAX_LINES = 4_000
const DEFAULT_ITEMS = 50
const MAX_PLACES = 5
const MAX_TEXT = 300

const ROW = '(row)'

type At = Date | string
const ms = (d: At) => new Date(d).getTime()
const cut = (s: string) => ([...s].length > MAX_TEXT ? `${[...s].slice(0, MAX_TEXT - 1).join('')}…` : s)

interface Asked {
  workspaceId: string
  userId: string
  client: string
  before?: string
  limit?: number
  tz?: number
}

interface Edit {
  pageId: string
  title: string
  at: number
  places: string[]
  created?: boolean
  row?: boolean
  reverted?: boolean
}

export async function readTimeline(reader: AuthUser, a: Asked, nowMs = Date.now()): Promise<AgentTimelineDTO> {
  const me = reader.id
  let since = nowMs - DAYS * DAY_MS
  const from = sql`${new Date(since).toISOString()}::timestamptz`
  const here = sql`${pages.workspaceId} = ${a.workspaceId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(me)}`
  const title = sql`${pages.title} AS title`
  // An API token has the name of its app in its own row only. Looked up first: asked for each line, the history of rows took four times as long.
  const tokens = (await db.select({ id: apiTokens.id }).from(apiTokens).where(and(eq(apiTokens.userId, a.userId), eq(apiTokens.name, a.client)))).map((x) => `token:${x.id}`)
  const byApp = (via: SQL, conn: SQL) => sql`(${via} = ${a.client} OR (${via} IS NULL AND ${conn} = ANY(${`{${tokens.join(',')}}`}::text[])))`

  const [changes, rows, claims, questions, suggestions] = await Promise.all([
    // the properties, title and life of a row are in its history, with what they were set to
    db.execute(sql`
      SELECT c.page_id AS "pageId", ${title}, c.changed_at AS at, c.kind, c.heading_path AS heading,
             c.seq::text IN (SELECT jsonb_array_elements_text(coalesce(e.before->'seqs', '[]'::jsonb)) FROM workspace_audit_events e
                              WHERE e.workspace_id = ${a.workspaceId}::uuid AND e.action = 'page.changes_reverted' AND e.created_at >= ${from}) AS reverted
        FROM page_changes c JOIN pages ON ${pages.id} = c.page_id
       WHERE c.workspace_id = ${a.workspaceId}::uuid AND c.changed_at >= ${from} AND c.actor_id = ${a.userId}::uuid AND c.via_client = ${a.client} AND ${agentViaSql(sql`c.via_client`)}
         AND ${here} AND ${seesLogSql(sql`c`, me)}
         AND NOT (c.anchor IS NULL AND EXISTS (SELECT 1 FROM collections k WHERE k.page_id = ${pages.parentId}))
       ORDER BY c.seq DESC LIMIT ${MAX_LINES}`) as unknown as Promise<{ pageId: string; title: string; at: At; kind: string; heading: string; reverted: boolean }[]>,
    db.execute(sql`
      SELECT h.id::text AS id, h.page_id AS "pageId", ${title}, ${pages.props} AS props, h.collection_id AS "collectionId", h.call_id AS "callId", h.kind, h.at,
             (SELECT jsonb_object_agg(e.key, CASE WHEN e.value->>2 = 'select' THEN e.value->1 END) FROM jsonb_each(h.cells) e) AS cells,
             EXISTS (SELECT 1 FROM row_changes u WHERE u.undo_of = h.call_id AND u.page_id = h.page_id) AS undone
        FROM row_changes h JOIN pages ON ${pages.id} = h.page_id AND ${pages.parentId} = h.collection_id
       WHERE h.at >= ${from} AND h.actor_id = ${a.userId}::uuid AND h.conn IS NOT NULL AND ${byApp(sql`h.via`, sql`h.conn`)}
         AND ${here} AND (h.owner_id IS NULL OR h.owner_id = ${me}::uuid) AND ${tellsSomething(me)}
       ORDER BY h.id DESC LIMIT ${MAX_LINES}`) as unknown as Promise<{ id: string; pageId: string; title: string; props: Record<string, unknown> | null; collectionId: string; callId: string; kind: string; at: At; cells: Record<string, string | null> | null; undone: boolean }[]>,
    db.execute(sql`
      SELECT l.page_id AS "pageId", ${title}, l.anchor, l.created_at AS at, l.expires_at AS "expiresAt", l.expires_at <= now() AS ended
        FROM section_leases l JOIN pages ON ${pages.id} = l.page_id
       WHERE l.user_id = ${a.userId}::uuid AND l.created_at >= ${from} AND ${byApp(sql`l.via`, sql`l.connection`)} AND ${here}
         AND (l.expires_at > now() OR l.anchor = ${ROW})`) as unknown as Promise<{ pageId: string; title: string; anchor: string; at: At; expiresAt: At; ended: boolean }[]>,
    db.execute(sql`
      SELECT q.id, q.thread_id AS "threadId", c.page_id AS "pageId", ${title}, q.created_at AS at, c.body AS text, r.body AS answer, r.created_at AS "answeredAt", u.name AS "answeredBy"
        FROM comment_questions q JOIN comments c ON c.id = q.thread_id JOIN pages ON ${pages.id} = c.page_id
        LEFT JOIN comments r ON r.id = q.answer_id LEFT JOIN users u ON u.id = r.author_id
       WHERE q.user_id = ${a.userId}::uuid AND q.created_at >= ${from} AND coalesce(q.client, '') = ${a.client} AND q.connection <> ${EXAMPLE_CONNECTION} AND ${here}`) as unknown as Promise<{ id: string; threadId: string; pageId: string; title: string; at: At; text: string; answer: string | null; answeredAt: At | null; answeredBy: string | null }[]>,
    db.execute(sql`
      SELECT s.id, s.page_id AS "pageId", ${title}, s.anchor, s.heading_path AS heading, s.status, s.created_at AS at, s.decided_at AS "decidedAt"
        FROM section_suggestions s JOIN pages ON ${pages.id} = s.page_id
       WHERE s.author_id = ${a.userId}::uuid AND s.created_at >= ${from} AND s.connection NOT IN ('', ${EXAMPLE_CONNECTION})
         AND ${byApp(sql`s.via`, sql`s.connection`)} AND ${here} AND ${ruleOpenSql(me)}
       ORDER BY s.created_at DESC LIMIT ${MAX_LINES}`) as unknown as Promise<{ id: string; pageId: string; title: string; anchor: string; heading: string; status: 'open'; at: At; decidedAt: At | null }[]>,
  ])
  // a list that was cut ends the whole timeline where it ends: older things of another kind would look like all there was
  // (the line of a claim that ran out may come a day late, and is older than those around it)
  const cutAt = (list: { at: At }[], last = list.at(-1)) => {
    if (list.length === MAX_LINES) since = Math.max(since, ms(last!.at) + 1)
  }
  cutAt(changes)
  cutAt(rows, rows.filter((r) => claimEndOfKind(r.kind) !== 'lapsed').at(-1))
  cutAt(suggestions)

  const boards = new Map<string, { fields: CollectionField[]; title: string | null }>()
  const boardIds = [...new Set(rows.map((r) => r.collectionId))]
  if (boardIds.length) {
    const found = await db.select({ id: collections.pageId, fields: collections.fields }).from(collections).where(inArray(collections.pageId, boardIds))
    const open = (await db.execute(sql`SELECT ${pages.id} AS id, ${title} FROM pages WHERE ${pages.id} = ANY(${`{${boardIds.join(',')}}`}::uuid[]) AND ${here}`)) as unknown as { id: string; title: string }[]
    for (const c of found) boards.set(c.id, { fields: c.fields as CollectionField[], title: open.find((o) => o.id === c.id)?.title ?? null })
  }

  const items: TimelineItemDTO[] = []
  const at = (n: number) => new Date(n).toISOString()
  const edits: Edit[] = changes.map((c) => ({
    pageId: c.pageId,
    title: c.title,
    at: ms(c.at),
    places: c.heading ? [c.heading.split(PATH_SEP).at(-1)!] : [],
    created: c.kind === 'page_added',
    reverted: c.reverted,
  }))
  const added = new Map<string, typeof rows>()
  const { began, open } = claimsIn(rows)
  /** Rows whose last closing was found; the list has the newest first. */
  const closed = new Set<string>()
  for (const r of rows) {
    const board = boards.get(r.collectionId)
    if (!board) continue
    const base = { id: `r:${r.id}`, at: at(ms(r.at)), pageId: r.pageId, pageTitle: r.title }
    const outcome = outcomeOfKind(r.kind)
    const end = claimEndOfKind(r.kind)
    const from = began.get(r.id)
    if (outcome) items.push({ ...base, kind: 'ended', outcome, ...(from ? { from: at(ms(from.at)) } : {}) })
    else if (end) items.push({ ...base, id: `r:${from?.id ?? r.id}`, kind: 'claimed', anchor: null, end, ...(from ? { from: at(ms(from.at)) } : {}) })
    else if (isTaken(r.kind)) {
      // without an end: it lasts, or its time is up and nobody took it since. One with neither is in no list of claims any more
      const l = open.get(r.pageId) === r ? claims.find((c) => c.pageId === r.pageId && c.anchor === ROW) : undefined
      if (l?.ended) items.push({ ...base, at: at(ms(l.expiresAt)), kind: 'claimed', anchor: null, from: base.at, end: 'lapsed' })
      else if (l || open.get(r.pageId) === r) items.push({ ...base, kind: 'claimed', anchor: null, ...(l ? { expiresAt: at(ms(l.expiresAt)) } : {}) })
    }
    else if (r.kind === 'added') added.set(`${r.callId}:${r.collectionId}`, [...(added.get(`${r.callId}:${r.collectionId}`) ?? []), r])
    else {
      const status = doneSelect(board.fields)
      const keys = Object.keys(r.cells ?? {})
      let shown = false
      const option = status && status.options?.find((o) => o.id === r.cells?.[status.id])
      if (status && option) {
        const state = taskStateOf(option)
        const last = state === 'done' && !closed.has(r.pageId) && stateOfRow(r.props ?? {}, status) === 'done'
        if (last) closed.add(r.pageId)
        const proof = last && board.fields.some((f) => f.id === BOARD_EVIDENCE_FIELD && f.type === 'text') ? r.props?.[BOARD_EVIDENCE_FIELD] : null
        shown = typeof proof === 'string' && !!proof.trim()
        items.push({ ...base, kind: 'status', state, name: option.name, ...(typeof proof === 'string' && proof.trim() ? { evidence: cut(proof.trim()) } : {}) })
      }
      // the evidence that was written with the closing stands there already
      const others = keys.filter((k) => !(option && k === status?.id) && !(shown && k === BOARD_EVIDENCE_FIELD))
      if (!others.length && keys.length) continue
      // a link is not named: it may lead to a row the reader does not see
      const named = board.fields.filter((f) => others.some((k) => k === f.id || k === `agent:${f.id}`) && f.type !== 'relation' && f.type !== 'rollup').map((f) => f.name)
      edits.push({ pageId: r.pageId, title: r.title, at: ms(r.at), places: others.includes(ROW_TITLE_CELL) ? ['', ...named] : named, row: true, reverted: r.undone })
    }
  }
  for (const [key, list] of added) {
    const [r] = list
    const board = boards.get(r.collectionId)!
    const many = list.length > 1 && board.title !== null
    if (many) items.push({ id: `n:${key}`, at: at(ms(r.at)), pageId: r.collectionId, pageTitle: board.title!, kind: 'rowsAdded', count: list.length })
    else for (const x of list) items.push({ id: `r:${x.id}`, at: at(ms(x.at)), pageId: x.pageId, pageTitle: x.title, kind: 'rowsAdded', count: 1 })
  }
  items.push(...editsByPage(edits, a.tz ?? 0))
  // on sections, and on rows from before they were written down
  for (const c of claims) {
    if (c.anchor === ROW && open.has(c.pageId)) continue
    const base = { id: `c:${c.pageId}:${c.anchor.replace(/[^\w-]/g, '_').slice(0, 60)}`, pageId: c.pageId, pageTitle: c.title, kind: 'claimed' as const, anchor: c.anchor === ROW ? null : c.anchor }
    items.push(c.ended ? { ...base, at: at(ms(c.expiresAt)), from: at(ms(c.at)), end: 'lapsed' } : { ...base, at: at(ms(c.at)), expiresAt: at(ms(c.expiresAt)) })
  }
  for (const q of questions) {
    items.push({ id: `q:${q.id}`, at: at(ms(q.at)), pageId: q.pageId, pageTitle: q.title, kind: 'asked', threadId: q.threadId, text: cut(q.text), ...(q.answer !== null ? { answer: { text: cut(q.answer), by: q.answeredBy, at: at(ms(q.answeredAt!)) } } : {}) })
  }
  for (const s of suggestions) {
    items.push({ id: `s:${s.id}`, at: at(ms(s.at)), pageId: s.pageId, pageTitle: s.title, kind: 'suggested', anchor: s.anchor, heading: s.heading, status: s.status, ...(s.decidedAt ? { decidedAt: at(ms(s.decidedAt)) } : {}) })
  }

  const place = (i: TimelineItemDTO) => `${Date.parse(i.at)}~${i.id}`
  const older = (x: string, y: string) => {
    const [[a1, a2], [b1, b2]] = [x, y].map((s) => [Number(s.slice(0, s.indexOf('~'))), s.slice(s.indexOf('~') + 1)] as const)
    return a1 !== b1 ? a1 - b1 : a2 < b2 ? -1 : a2 > b2 ? 1 : 0
  }
  const list = items
    .filter((i) => Date.parse(i.at) >= since && (!a.before || older(place(i), a.before) < 0))
    .sort((x, y) => older(place(y), place(x)))
  const page = list.slice(0, a.limit ?? DEFAULT_ITEMS)
  await addRules(page, a.workspaceId)
  await addSources(page, reader)
  return { items: page, next: list.length > page.length ? place(page[page.length - 1]) : null, since: at(since) }
}

/** Which line ended which claim (`began`, by the id of the line that ended it), and the claims without an end, by row. `rows`: the newest first. */
function claimsIn<R extends { id: string; pageId: string; kind: string }>(rows: R[]): { began: Map<string, R>; open: Map<string, R> } {
  const began = new Map<string, R>()
  const open = new Map<string, R>()
  for (const r of [...rows].reverse()) {
    if (isTaken(r.kind)) open.set(r.pageId, r)
    else if (claimEndOfKind(r.kind) || outcomeOfKind(r.kind)) {
      const from = open.get(r.pageId)
      if (from) began.set(r.id, from)
      open.delete(r.pageId)
    }
  }
  return { began, open }
}

/** One item for a page and a day of the reader. */
function editsByPage(edits: Edit[], tz: number): TimelineItemDTO[] {
  const groups = new Map<string, Edit[]>()
  for (const e of edits) {
    const key = `${e.pageId}:${Math.floor((e.at + tz * 60_000) / DAY_MS)}`
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  return [...groups].map(([key, list]) => {
    list.sort((x, y) => y.at - x.at)
    const places = [...new Set(list.flatMap((e) => e.places))].filter(Boolean)
    const reverted = list.filter((e) => e.reverted).length
    return {
      id: `e:${key}`,
      at: new Date(list[0].at).toISOString(),
      from: new Date(list[list.length - 1].at).toISOString(),
      pageId: list[0].pageId,
      pageTitle: list[0].title,
      kind: 'edited' as const,
      count: list.length,
      places: places.slice(0, MAX_PLACES),
      morePlaces: Math.max(0, places.length - MAX_PLACES),
      ...(list.some((e) => e.created) ? { created: true as const } : {}),
      ...(list.some((e) => e.row) ? { row: true as const } : {}),
      ...(reverted ? { reverted } : {}),
    }
  })
}

async function addRules(items: TimelineItemDTO[], workspaceId: string): Promise<void> {
  const of = items.filter((i) => i.kind === 'edited' || i.kind === 'suggested')
  if (!of.length) return
  const rules = new Set((await db.select({ id: agentInstructions.pageId }).from(agentInstructions).where(sql`${agentInstructions.workspaceId} = ${workspaceId}::uuid`)).map((r) => r.id))
  for (const i of of) if (rules.has(i.pageId)) i.rule = true
}

/** What a finished task was written from, as far as the reader may open it (docs/adr/3162-*). */
async function addSources(items: TimelineItemDTO[], reader: AuthUser): Promise<void> {
  const done = new Map<string, Extract<TimelineItemDTO, { kind: 'status' }>>()
  for (const i of items) if (i.kind === 'status' && i.state === 'done' && !done.has(i.pageId)) done.set(i.pageId, i)
  for (const b of await basisOf(reader, [...done.keys()], { rowsOnly: true })) {
    const i = done.get(b.pageId)!
    if (!i.sources?.some((s) => s.id === b.id)) i.sources = [...(i.sources ?? []), { id: b.id, title: b.title, workspaceId: b.workspaceId, changed: b.changed }]
  }
}
