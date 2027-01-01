import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { HOME_RECENT, taskBoardOf, taskStateOf } from '@inkling/shared'
import type { CollectionField, HomeDTO, HomeNeedDTO, HomeRecentDTO, HomeTaskDTO, WorkspaceAccessRole } from '@inkling/shared'
import { answeredSince, namesOf, questionsOn, runsIn, statesOf } from './agentRuns'
import type { StateOfRow } from './agentRuns'
import { isAgentVia, PUBLIC_FORM_VIA } from './agentVia'
import type { AuthUser } from './auth'
import { db } from './db/index'
import { actorFor, CAP_EDIT, capsFor } from './editLock'
import { targetVisibleSql } from './later'
import { plainLine } from './notify/plainText'
import { openQuestions } from './questions'
import { ROW_ANCHOR } from './rowClaims'
import { ruleOpenSql } from './ruleFrom'
import { seesPageSql } from './sight'
import { EXAMPLE_CONNECTION } from './suggestions'
import { connectionLiveSql } from './teamAgents'
import { pageInRangeSql } from './tokenRange'

/**
 * What the first screen of a workspace says besides the list of pages and what is due (docs/adr/3233-*): what waits for the reader, what AIs are at
 * work on, and a line about each page edited last. All of it is read from what other screens show, for a person in the web app. Every
 * statement asks for itself whether the reader sees the page; what is left out is not mentioned.
 */

const NEEDS = 50
/** Tasks of AIs in the answer; the others are counted, and stand under Team agents. */
export const HOME_TASKS = 50
const SUGGESTED_PAGES = 200
const TEXT_MAX = 300
const LINE_MAX = 140
/** The app shows a database once, at its latest, and passes its older runs over (recentEntries): a few more heads than lines. */
const HEADS = HOME_RECENT * 3
/** Of a page's text, where its first line is looked for. */
const HEAD_MAX = 1_000

const iso = (d: Date | string) => new Date(d).toISOString()

/** SQL: `person` sees the live page `p`. The caller has checked the membership. */
const seesNow = (p: SQL, person: string): SQL => sql`(${p}.deleted_at IS NULL AND ${seesPageSql(p, person)} AND ${pageInRangeSql(sql`${p}.id`, sql`${p}.workspace_id`, person)})`

/** `opened` hears of each database before its rows are read, so that a change from then on is told (liveRows.ts). */
export async function readHome(workspaceId: string, user: AuthUser, role: WorkspaceAccessRole, opened: (db: string) => void = () => {}, nowMs = Date.now()): Promise<HomeDTO> {
  const guest = role === 'guest'
  const [trial, questions, suggestions, mentions, work, recent] = await Promise.all([
    trialOf(workspaceId, user.id),
    guest ? [] : openQuestions(user.id, workspaceId),
    guest ? [] : suggestionsToDecide(workspaceId, user.id, role),
    mentionsOf(workspaceId, user.id),
    guest ? { tasks: [], taskCount: 0, boards: [] } : workOfAgents(workspaceId, user.id, nowMs, opened),
    recentlyEdited(workspaceId, user.id, guest),
  ])
  const asked = new Set(questions.map((q) => q.threadId))
  // an AI that asks stands still until it has an answer: first. The rest the newest first.
  const rest = [...suggestions, ...mentions.filter((m) => m.kind !== 'mention' || !asked.has(m.threadId))].sort((a, b) => b.at.localeCompare(a.at) || a.pageId.localeCompare(b.pageId))
  return {
    needs: [
      ...questions.map((q): HomeNeedDTO => ({ kind: 'question', threadId: q.threadId, pageId: q.pageId, pageTitle: q.pageTitle, text: q.text.slice(0, TEXT_MAX), client: q.client, ofOther: q.ofOther, at: q.createdAt })),
      ...rest,
    ].slice(0, NEEDS),
    ...work,
    // the pages of the example were put there, and nobody has edited them yet
    recent: recent.map(({ asMade, ...r }) => (asMade && trial?.pages.includes(r.id) ? { ...r, by: undefined } : r)),
    ...(trial ? { trial: { example: trial.pages.length > 0, connected: trial.connected } } : {}),
  }
}

/** A trial account (docs/adr/2555-*, 3260-*): which pages of its example are still there, and whether an AI of theirs was connected. Null for everybody else. */
async function trialOf(workspaceId: string, userId: string): Promise<{ pages: string[]; connected: boolean } | null> {
  const [r] = (await db.execute(sql`
    SELECT ARRAY(SELECT p.id::text FROM pages p WHERE p.workspace_id = ${workspaceId} AND ${seesNow(sql`p`, userId)} AND ${sample(userId, workspaceId)} -> 'ids' ? p.id::text) AS pages,
           (EXISTS (SELECT 1 FROM user_onboarding o WHERE o.user_id = u.id AND o.state -> 'agentAt' IS NOT NULL)
             OR EXISTS (SELECT 1 FROM oauth_grants g WHERE g.user_id = u.id AND g.last_used_at IS NOT NULL)) AS connected
      FROM users u WHERE u.id = ${userId} AND u.trial
  `)) as unknown as { pages: string[]; connected: boolean }[]
  return r ?? null
}

/** SQL: what is kept about the example this person's workspace started with, else null. */
const sample = (userId: string, workspaceId: string): SQL =>
  sql`(SELECT o.state -> 'samples' -> ${workspaceId}::text FROM user_onboarding o WHERE o.user_id = ${userId} AND o.state -> 'samples' -> ${workspaceId}::text -> 'home' = 'true'::jsonb)`

/** Pages with open suggestions this person may accept or reject. */
async function suggestionsToDecide(workspaceId: string, userId: string, role: WorkspaceAccessRole): Promise<HomeNeedDTO[]> {
  const rows = (await db.execute(sql`
    SELECT p.id AS "pageId", p.title AS "pageTitle", count(*)::int AS count, max(s.created_at) AS at,
           array_agg(DISTINCT coalesce(s.via, t.name, a.name)) AS by
      FROM section_suggestions s
      JOIN pages p ON p.id = s.page_id AND ${seesNow(sql`p`, userId)}
      JOIN users a ON a.id = s.author_id
      LEFT JOIN api_tokens t ON s.connection = 'token:' || t.id::text
     WHERE s.workspace_id = ${workspaceId} AND p.workspace_id = ${workspaceId} AND s.status = 'open' AND (s.connection <> ${EXAMPLE_CONNECTION} OR ${sample(userId, workspaceId)} IS NOT NULL) AND ${ruleOpenSql(userId)}
     GROUP BY p.id, p.title
     ORDER BY max(s.created_at) DESC, p.id
     LIMIT ${SUGGESTED_PAGES}
  `)) as unknown as { pageId: string; pageTitle: string; count: number; at: Date | string; by: string[] }[]
  if (!rows.length) return []
  const caps = await capsFor(db, rows.map((r) => r.pageId), actorFor(userId, role))
  return rows.filter((r) => ((caps.get(r.pageId) ?? 0) & CAP_EDIT) !== 0).map((r) => ({ ...r, kind: 'suggestions' as const, at: iso(r.at) }))
}

/** Comments that name this person and still have their badge in the bell, in threads that are open. One line for a thread, the latest. */
async function mentionsOf(workspaceId: string, userId: string): Promise<HomeNeedDTO[]> {
  const rows = (await db.execute(sql`
    SELECT * FROM (
      SELECT DISTINCT ON (c.thread_id) c.thread_id AS "threadId", p.id AS "pageId", p.title AS "pageTitle", left(c.body, ${TEXT_MAX}) AS text,
             u.name, n.via_client AS via, n.created_at AS at
        FROM notifications n
        JOIN comments c ON c.id = n.comment_id
        JOIN comments r ON r.id = c.thread_id
        JOIN pages p ON p.id = c.page_id
        LEFT JOIN users u ON u.id = n.actor_id
       WHERE n.user_id = ${userId} AND n.type = 'comment_mention' AND n.read = '0' AND n.delivery = 'now' AND (n.connection IS NULL OR n.person_too)
         AND r.resolved = '0' AND p.workspace_id = ${workspaceId} AND ${targetVisibleSql(userId)}
       ORDER BY c.thread_id, n.created_at DESC) x
     ORDER BY x.at DESC LIMIT ${NEEDS}
  `)) as unknown as { threadId: string; pageId: string; pageTitle: string; text: string; name: string | null; via: string | null; at: Date | string }[]
  return rows.map(({ name, via, ...r }) => ({ ...r, kind: 'mention' as const, by: isAgentVia(via) ? via : name, at: iso(r.at) }))
}

/**
 * What AIs have in hand: goals of theirs with a task that is in progress, blocked or claimed (the runs of Team agents), and rows they claimed
 * outside of those. What stands still comes first; a task whose question was answered waits for its AI and does not stand still (docs/adr/3230-*).
 * Status, names and times are what was written down; nothing is made of silence.
 */
async function workOfAgents(workspaceId: string, userId: string, nowMs: number, opened: (db: string) => void): Promise<{ tasks: HomeTaskDTO[]; taskCount: number; boards: string[] }> {
  // only the claims say which databases they are in: asked once for that, and read after `opened`
  const first = await claimedRows(workspaceId, userId)
  for (const board of new Set(first.map((c) => c.board))) opened(board)
  const [runs, claims] = await Promise.all([runsIn(workspaceId, userId, nowMs, false, opened), first.length ? claimedRows(workspaceId, userId) : first])
  const held = new Set(claims.map((c) => c.id))
  const inRun = new Set<string>()
  const found: (Omit<HomeTaskDTO, 'person' | 'asks' | 'blocked' | 'answered'> & { userId: string; board: string; rows: StateOfRow[] })[] = []
  for (const r of runs) {
    if (r.state === 'done') continue
    const rows = statesOf(r)
    for (const x of rows) inRun.add(x.id)
    if (!rows.some((x) => x.state === 'blocked' || x.state === 'doing' || (x.state !== 'done' && held.has(x.id)))) continue
    const done = r.tasks.filter((x) => x.state === 'done').length
    found.push({ id: r.row.id, title: r.row.title, client: r.client, since: iso(r.row.createdAt), tasks: r.tasks.length, done, userId: r.userId, board: r.board.id, rows })
  }
  for (const c of claims) {
    if (inRun.has(c.id)) continue
    const status = taskBoardOf(c.fields, c.board)?.status
    const option = status?.options?.find((o) => o.id === c.props?.[status.id])
    const state = taskStateOf(option)
    if (status && state === 'done') continue
    const row: StateOfRow = { id: c.id, state: status ? state : 'todo', field: status?.id ?? '', value: option?.id ?? null }
    found.push({ id: c.id, title: c.title, client: c.client, since: iso(c.since), tasks: 0, done: 0, userId: c.userId, board: c.board, rows: [row] })
  }
  if (!found.length) return { tasks: [], taskCount: 0, boards: [] }
  const [names, asked] = await Promise.all([namesOf(found.map((f) => f.userId).filter((id) => id !== userId)), questionsOn(found.flatMap((f) => f.rows.map((x) => x.id)), userId)])
  const asks = new Set(asked.map((q) => q.pageId))
  const answered = await answeredSince(workspaceId, found.flatMap((f) => f.rows), asks)
  return {
    boards: [...new Set(found.map((f) => f.board))].sort(),
    taskCount: found.length,
    tasks: found
      .map(({ userId: of, board: _board, rows, ...f }): HomeTaskDTO => {
        const blocked = rows.some((x) => x.state === 'blocked' && !answered.has(x.id))
        const waits = rows.some((x) => asks.has(x.id))
        return { ...f, ...(of === userId ? {} : { person: names.get(of) ?? '' }), blocked, ...(!blocked && !waits && rows.some((x) => answered.has(x.id)) ? { answered: true as const } : {}), asks: waits }
      })
      .sort((a, b) => Number(b.blocked) - Number(a.blocked) || b.since.localeCompare(a.since) || a.id.localeCompare(b.id))
      .slice(0, HOME_TASKS),
  }
}

interface ClaimedRow {
  id: string
  userId: string
  client: string
  since: Date | string
  title: string
  board: string
  props: Record<string, unknown> | null
  fields: CollectionField[]
}

async function claimedRows(workspaceId: string, userId: string): Promise<ClaimedRow[]> {
  return (await db.execute(sql`
    SELECT l.page_id AS id, l.user_id AS "userId", coalesce(l.via, t.name, '') AS client, l.created_at AS since,
           p.title, p.parent_id AS board, p.props, c.fields
      FROM section_leases l
      JOIN pages p ON p.id = l.page_id AND ${seesNow(sql`p`, userId)}
      JOIN collections c ON c.page_id = p.parent_id
      LEFT JOIN api_tokens t ON l.connection = 'token:' || t.id::text
     WHERE l.workspace_id = ${workspaceId} AND l.anchor = ${ROW_ANCHOR} AND l.expires_at > now() AND ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}
     ORDER BY l.created_at DESC, l.page_id
  `)) as unknown as ClaimedRow[]
}

/** The mark of a task's date (`📅 2027-01-07`): the week says it. */
const TASK_DATE = /\s*\u{1F4C5}\s*\d{4}-\d{2}-\d{2}\b/gu

/** The first line of a page's text that says something, other than its title over again. */
export function firstLine(text: string | null, title: string): string | null {
  for (const raw of (text ?? '').split('\n')) {
    const line = plainLine(raw).replace(TASK_DATE, '').trim()
    if (line && line !== plainLine(title)) return line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1).trimEnd()}…` : line
  }
  return null
}

/**
 * The heads of the list of pages edited last (apps/web recentEntries makes the same list from the pages it has): rows of one database that follow each
 * other count as one, also with the database itself. A database the reader does not see (a guest who was given one row) joins nothing.
 */
async function recentlyEdited(workspaceId: string, userId: string, guest: boolean): Promise<(HomeRecentDTO & { asMade: boolean })[]> {
  const rows = (await db.execute(sql`
    WITH seen AS (
      SELECT p.id, p.parent_id, p.kind, p.sort_order AS ord, date_trunc('milliseconds', p.updated_at) AS at
        FROM pages p WHERE p.workspace_id = ${workspaceId} AND p.kind <> 'folder' AND ${seesNow(sql`p`, userId)}
    ), keyed AS (
      SELECT s.id, s.at, s.ord, coalesce(d.id, s.id) AS key FROM seen s LEFT JOIN seen d ON d.id = s.parent_id AND d.kind = 'collection'
    ), marked AS (
      SELECT k.*, lag(k.key) OVER (ORDER BY k.at DESC, k.ord, k.id) AS prev FROM keyed k
    ), heads AS (
      SELECT * FROM marked WHERE key IS DISTINCT FROM prev ORDER BY at DESC, ord, id LIMIT ${HEADS}
    )
    SELECT h.key, h.id, h.at, p.title, left(t.text, ${HEAD_MAX}) AS text, u.id AS "userId", u.name,
           CASE WHEN p.edited_by IS NOT NULL THEN p.edited_via ELSE p.created_via END AS via, p.edited_by IS NULL AS "asMade"
      FROM heads h JOIN pages p ON p.id = h.id AND ${seesNow(sql`p`, userId)}
      LEFT JOIN page_texts t ON t.page_id = h.id AND p.kind = 'doc'
      LEFT JOIN users u ON u.id = coalesce(p.edited_by, p.created_by)
     ORDER BY h.at DESC, h.ord, h.id
  `)) as unknown as { key: string; id: string; at: Date | string; title: string; text: string | null; userId: string | null; name: string | null; via: string | null; asMade: boolean }[]
  return rows.map((r) => {
    const by = editor(r, userId)
    return { key: r.key, id: r.id, updatedAt: iso(r.at), line: firstLine(r.text, r.title), asMade: r.asMade, ...(by && (!guest || by.kind === 'me') ? { by } : {}) }
  })
}

function editor(r: { userId: string | null; name: string | null; via: string | null }, me: string): HomeRecentDTO['by'] {
  if (isAgentVia(r.via)) return { kind: 'ai', name: r.via }
  // what came through a public form was written by somebody else than the person who published it
  if (r.via === PUBLIC_FORM_VIA || !r.userId) return undefined
  return r.userId === me ? { kind: 'me' } : { kind: 'person', name: r.name ?? '' }
}
