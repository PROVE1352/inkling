import { sql } from 'drizzle-orm'
import { doneSelect, parentOf, taskBoardOf } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { namesOf, runsIn, tasksLeft } from '../agentRuns'
import type { Run } from '../agentRuns'
import { agentViaSql, isAutomationVia, personViaSql, PUBLIC_FORM_VIA } from '../agentVia'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { connectionKey } from '../leases'
import { visibleTo } from '../pageDto'
import { currentWorker, runIn } from '../rowHistory/call'
import { openToAllCond, seesLogSql } from '../sight'
import { outcomeOfKind } from '../taskEnds'
import { runAsConnection } from './agentContext'
import type { AfterWrite, ToolCtx } from './core'
import { printedIds } from './contextTools'
import { cleanText, quoted, wrapUntrusted } from './trust'

/**
 * Two people's agents that are given overlapping goals build the same thing twice, and nobody notices (docs/adr/3131-*). So the
 * answer to an agent that makes a page, a database or a goal says what other runs made like it in the last day. Only that answer, only when
 * there is something, and only of pages every member of the workspace may see and this connection too: not private pages, not
 * pages a limit keeps to some roles, not those hidden from AI or outside the range, and not that there are any.
 */

const DAY_H = 24
const MAX_LOOKED_AT = 500
const MAX_ALIKE = 2
const MAX_OTHER_RUNS = 5

// ---------------------------------------------------------------------------
// what is alike
// ---------------------------------------------------------------------------

const words = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const numbers = (s: string) => (s.normalize('NFKC').match(/\d+/g) ?? []).map(Number).join(',')

/** Shared pairs of letters, 0 to 1 (Dice). */
export function titleLikeness(a: string, b: string): number {
  const [x, y] = [words(a), words(b)]
  if (!x || !y) return 0
  if (x === y) return 1
  const pairs = new Map<string, number>()
  for (let i = 0; i < x.length - 1; i++) pairs.set(x.slice(i, i + 2), (pairs.get(x.slice(i, i + 2)) ?? 0) + 1)
  let both = 0
  for (let i = 0; i < y.length - 1; i++) {
    const n = pairs.get(y.slice(i, i + 2)) ?? 0
    if (!n) continue
    both++
    pairs.set(y.slice(i, i + 2), n - 1)
  }
  return (2 * both) / Math.max(1, x.length + y.length - 2)
}

/** "Plan for January" and "Plan for January, draft"; not the notes of the 26th and of the 27th. */
export const alikeTitles = (a: string, b: string): boolean => numbers(a) === numbers(b) && titleLikeness(a, b) >= 0.6

/** More than 60% of the property names are the same; the three every new database starts with are not enough. */
export function alikeFields(a: readonly string[], b: readonly string[]): boolean {
  const x = new Set(a.map(words).filter(Boolean))
  const y = new Set(b.map(words).filter(Boolean))
  const both = [...x].filter((n) => y.has(n)).length
  return both >= 4 && both / Math.max(x.size, y.size) > 0.6
}

const age = (at: Date | string, nowMs: number) => {
  const min = Math.max(0, Math.round((nowMs - new Date(at).getTime()) / 60_000))
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : `${Math.round(min / 60)} h ago`
}
const short = (s: string) => {
  const t = cleanText(s || 'Untitled').replace(/"/g, "'").trim()
  return [...t].length > 80 ? `${[...t].slice(0, 79).join('')}…` : t
}


// ---------------------------------------------------------------------------
// pages and databases
// ---------------------------------------------------------------------------

interface Other {
  id: string
  title: string
  kind: string
  userId: string | null
  via: string | null
  runId: string | null
  at: Date | string
  name: string | null
  fields: CollectionField[] | null
}

/** `"Grades by branch" 3f2a1b9c (database, by "Ann" via "Codex", 6 min ago)`, at most two; null when nothing is alike. The titles are not wrapped yet. */
async function alikePages(ctx: ToolCtx, made: { id: string; workspaceId: string; title: string }): Promise<string | null> {
  const me = ctx.user.id
  const [itself] = (await db.execute(sql`SELECT fields FROM collections WHERE page_id = ${made.id}`)) as unknown as { fields: CollectionField[] }[]
  const names = itself?.fields.map((f) => f.name)
  const rows = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.kind} AS kind, ${pages.createdBy} AS "userId", coalesce(${pages.createdVia}, l.via) AS via,
           l.run_id AS "runId", ${pages.createdAt} AS at, u.name, c.fields
      FROM pages
      LEFT JOIN users u ON u.id = ${pages.createdBy}
      LEFT JOIN collections c ON c.page_id = ${pages.id}
      LEFT JOIN LATERAL (SELECT pc.via_client AS via, pc.run_id FROM page_changes pc WHERE pc.page_id = ${pages.id} AND pc.kind = 'page_added' ORDER BY pc.seq LIMIT 1) l ON true
     WHERE ${pages.workspaceId} = ${made.workspaceId} AND ${pages.createdAt} > now() - make_interval(hours => ${DAY_H}) AND ${pages.deletedAt} IS NULL
       AND ${pages.id} <> ${made.id} AND ${visibleTo(me)} AND ${openToAllCond(pages.scope)}
       AND NOT EXISTS (SELECT 1 FROM collections rc WHERE rc.page_id = ${pages.parentId})
       AND NOT EXISTS (SELECT 1 FROM pages m JOIN collections mc ON mc.page_id = m.parent_id WHERE m.id = ${made.id})
       AND ${agentViaSql(sql`coalesce(${pages.createdVia}, l.via)`)}
     ORDER BY ${pages.createdAt} DESC, ${pages.id} LIMIT ${MAX_LOOKED_AT}
  `)) as unknown as Other[]
  const run = runIn(currentWorker().run, made.workspaceId)
  const via = ctx.user.via?.slice(0, 100) ?? null
  // the same person and app is this run, unless both say which task they work for and it is not the same
  const own = (o: Other) => o.userId === me && o.via === via && !(o.runId && run && o.runId !== run)
  const hits = rows.filter((o) => !own(o) && (alikeTitles(o.title, made.title) || (!!names && !!o.fields && alikeFields(names, o.fields.map((f) => f.name)))))
  if (!hits.length) return null
  const nowMs = Date.now()
  const ids = printedIds(hits.map((h) => h.id))
  return hits
    .slice(0, MAX_ALIKE)
    .map((o) => `"${short(o.title)}" ${ids.get(o.id)} (${o.kind === 'collection' ? 'database' : o.kind === 'doc' ? 'page' : o.kind}, by ${o.userId === me ? 'your person' : quoted(o.name)} via ${quoted(o.via)}, ${age(o.at, nowMs)})`)
    .join('; ')
}

const LEAD = 'Another run made something like this in the last 24 hours. Look at it before you go on: use it, or say why not'

/** For the answers in text: the line, its titles marked as data; '' when nothing is alike. */
export async function overlapText(ctx: ToolCtx, done: AfterWrite, made: Parameters<typeof alikePages>[1]): Promise<string[]> {
  const line = await done.read('what other runs made (catch_up team=true)', () => runAsConnection(ctx, () => alikePages(ctx, made)), null)
  return line ? [`${LEAD}:`, wrapUntrusted(line, { source: 'pages' })] : []
}

/** For the answers in JSON, whose strings are marked as members' text. */
export async function overlapJson(ctx: ToolCtx, done: AfterWrite, made: Parameters<typeof alikePages>[1]): Promise<{ similar?: string }> {
  const line = await done.read('what other runs made (catch_up team=true)', () => runAsConnection(ctx, () => alikePages(ctx, made)), null)
  return line ? { similar: `${LEAD}: ${line}` } : {}
}

// ---------------------------------------------------------------------------
// goals
// ---------------------------------------------------------------------------

/**
 * After an agent added goals (rows without a parent task) to a board of tasks: the runs of others that go on in the workspace, those with a
 * goal like it first, and how many decisions the board holds. Nothing for tasks under a goal: those are the workers' own.
 */
export async function otherRunsText(ctx: ToolCtx, done: AfterWrite, a: { workspaceId: string; collectionId: string; fields: CollectionField[]; rows: { id: string; title?: string | null; props?: Record<string, unknown> | null }[] }): Promise<string[]> {
  const board = taskBoardOf(a.fields, a.collectionId)
  if (!board) return []
  const goals = a.rows.filter((r) => !parentOf(r.props ?? {}, board.parent) && !(board.decision && r.props?.[board.decision.id]))
  if (!goals.length) return []
  return done.read(
    'the runs of others (catch_up team=true)',
    () =>
      runAsConnection(ctx, async () => {
        const nowMs = Date.now()
        const conn = connectionKey(ctx.user)
        const mine = new Set(goals.map((g) => g.id))
        // by the connection that made the goal; a row whose history is not stored yet is somebody else's when the person is
        const theirs = (r: Run) => !mine.has(r.row.id) && r.state !== 'done' && (r.connection ? r.connection !== conn : r.userId !== ctx.user.id)
        const alike = (r: Run) => goals.some((g) => alikeTitles(g.title ?? '', r.row.title))
        const runs = (await runsIn(a.workspaceId, ctx.user.id, nowMs, true)).filter(theirs).sort((x, y) => Number(alike(y)) - Number(alike(x)) || y.lastAt - x.lastAt)
        const out: string[] = []
        if (runs.length) {
          const names = await namesOf(runs.map((r) => r.userId))
          const ids = printedIds(runs.map((r) => r.row.id))
          const lines = runs.slice(0, MAX_OTHER_RUNS).map(
            (r) =>
              `${ids.get(r.row.id)} "${short(r.row.title)}" by ${r.userId === ctx.user.id ? 'your person' : quoted(names.get(r.userId))} via ${quoted(r.client)}, ` +
              `${r.tasks.length ? `${tasksLeft(r)} of ${r.tasks.length} tasks left` : 'no tasks yet'}, ${age(new Date(r.lastAt), nowMs)}${alike(r) ? ', like yours' : ''}`,
          )
          const more = runs.length - lines.length
          out.push(`Other runs at work here${more > 0 ? ` (${more} more)` : ''}. If one overlaps with yours, share its work (query_rows under its id) instead of doing it again:`, wrapUntrusted(lines.join('\n'), { source: 'rows' }))
        }
        const decided = board.decision ? await decisions(ctx, a.collectionId, board.decision.id) : 0
        if (decided) {
          const columns = [board.decision!, ...a.fields.filter((f) => f.type === 'editedBy' || f.type === 'editedTime')].map((f) => `"#${f.id}"`)
          out.push(`${decided === 1 ? '1 decision on this board holds' : `${decided} decisions on this board hold`} for every run: query_rows(collectionId, filter='#${board.decision!.id} is not empty', fields=[${columns.join(', ')}])`)
        }
        return out
      }),
    [],
  )
}

/** Those every member sees: the number goes to an agent, like the goals. */
async function decisions(ctx: ToolCtx, collectionId: string, fieldId: string): Promise<number> {
  const [r] = (await db.execute(sql`
    SELECT count(*)::int AS n FROM pages WHERE ${pages.parentId} = ${collectionId} AND ${pages.deletedAt} IS NULL AND ${visibleTo(ctx.user.id)} AND ${openToAllCond(pages.scope)}
       AND coalesce(${pages.props} ->> ${fieldId}::text, '') <> ''
  `)) as unknown as { n: number }[]
  return r?.n ?? 0
}

// ---------------------------------------------------------------------------
// whose task it is
// ---------------------------------------------------------------------------

/** Words that nobody signed: typed by a visitor of a public form, or made up by a rule. The account next to them (publisher, author of the rule) did not write them. */
function unsigned(via: string | null): string | null {
  if (via === PUBLIC_FORM_VIA) return 'somebody unknown, through a public form'
  return isAutomationVia(via) ? 'an automation, not a person' : null
}

/**
 * `Put here by this connection, 2026-12-27T05:44Z.`: a worker sees from the server whether the task in its hands came from its own
 * coordinator (docs/adr/3133-*). What a row says is data; anybody who may edit the board can write one that looks like an order. And
 * whether its title or text was ever changed by somebody else since: a later change of a status does not make that go away.
 */
export async function putHereBy(ctx: ToolCtx, rowId: string): Promise<string | null> {
  return runAsConnection(ctx, async () => {
    const me = ctx.user.id
    const maker = sql`coalesce(h.actor_id, ${pages.createdBy})`
    const [r] = (await db.execute(sql`
      SELECT h.conn, ${maker} AS "userId", coalesce(h.via, ${pages.createdVia}) AS via, u.name, ${pages.createdAt} AS at,
             EXISTS (SELECT 1 FROM collection_sheet_syncs s WHERE s.page_id = ${pages.parentId}) AS sheet,
             c.seq IS NOT NULL AS changed, c.actor_id AS "changedBy", c.via_client AS "changedVia", cu.name AS "changedName"
        FROM pages
        LEFT JOIN LATERAL (SELECT x.conn, x.actor_id, x.via FROM row_changes x WHERE x.page_id = ${pages.id} AND x.kind = 'added' ORDER BY x.id LIMIT 1) h ON true
        LEFT JOIN users u ON u.id = ${maker}
        LEFT JOIN LATERAL (
          SELECT pc.seq, pc.actor_id, pc.via_client FROM page_changes pc
           WHERE pc.page_id = ${pages.id} AND pc.kind IN ('added', 'modified', 'removed', 'renamed', 'page_renamed') AND ${seesLogSql(sql`pc`, me)}
             AND ((pc.actor_id IS DISTINCT FROM ${me}::uuid AND pc.actor_id IS DISTINCT FROM ${maker}) OR (pc.via_client IS NOT NULL AND ${personViaSql(sql`pc.via_client`)}))
           ORDER BY pc.seq DESC LIMIT 1) c ON true
        LEFT JOIN users cu ON cu.id = c.actor_id
       WHERE ${pages.id} = ${rowId} AND ${visibleTo(me)}
    `)) as unknown as { conn: string | null; userId: string | null; via: string | null; name: string | null; at: Date | string; sheet: boolean; changed: boolean; changedBy: string | null; changedVia: string | null; changedName: string | null }[]
    if (!r) return null
    const app = r.via ? ` via ${quoted(r.via)}` : ''
    const who =
      unsigned(r.via) ??
      (r.conn && r.conn === connectionKey(ctx.user)
        ? 'this connection'
        : r.sheet && !r.conn && !r.via
          ? 'somebody unknown: this database takes rows from a Google sheet'
          : r.userId === me
            ? `your person${app}`
            : `another person: ${quoted(r.name)}${app}`)
    const later = r.changed ? ` Its title or text was changed later by ${unsigned(r.changedVia) ?? (r.changedBy ? `another person: ${quoted(r.changedName)}` : 'somebody unknown')}.` : r.sheet ? ' This database also takes rows and titles from a Google sheet.' : ''
    return `Put here by ${who}, ${new Date(r.at).toISOString().slice(0, 16)}Z.${later}`
  })
}

/**
 * `Given back before as failed by your person via "Codex", 2026-12-31T05:44Z.`: whoever claims a row next hears that the last one did not get it done, or
 * found it was not needed (docs/adr/3220-*). Nothing when its status was set since.
 */
export async function endedBefore(ctx: ToolCtx, rowId: string): Promise<string | null> {
  return runAsConnection(ctx, async () => {
    const me = ctx.user.id
    const [r] = (await db.execute(sql`
      SELECT h.kind, h.actor_id AS "userId", h.via, h.at, c.fields, c.page_id AS "collectionId",
             ARRAY(SELECT k FROM row_changes s CROSS JOIN LATERAL jsonb_object_keys(s.cells) k WHERE s.page_id = h.page_id AND s.id > h.id AND s.kind = 'cells') AS since
        FROM row_changes h JOIN pages ON ${pages.id} = h.page_id JOIN collections c ON c.page_id = ${pages.parentId}
       WHERE h.page_id = ${rowId}::uuid AND h.cells IS NULL AND h.kind LIKE 'ended%' AND (h.owner_id IS NULL OR h.owner_id = ${me}::uuid) AND ${visibleTo(me)}
       ORDER BY h.id DESC LIMIT 1
    `)) as unknown as { kind: string; userId: string | null; via: string | null; at: Date | string; fields: CollectionField[]; collectionId: string; since: string[] }[]
    const outcome = r && outcomeOfKind(r.kind)
    if (!outcome || outcome === 'done') return null
    const status = doneSelect(r.fields)
    if (status && r.since.includes(status.id)) return null
    const who = r.userId === me ? 'your person' : 'another person'
    return `Given back before as ${outcome.replace('_', ' ')} by ${who}${r.via ? ` via ${quoted(r.via)}` : ''}, ${new Date(r.at).toISOString().slice(0, 16)}Z. See why (read_page, list_comments) before you start.`
  })
}
