import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { agentRefOfCell, optionsOfState, stateOfRow, TASK_OUTCOMES, taskBoardOf, taskEndText, taskFlowOf } from '@inkling/shared'
import type { CollectionField, TaskEndDTO, TaskFlow, TaskOutcome } from '@inkling/shared'
import { isAgentVia, isAutomationVia, PUBLIC_FORM_VIA } from './agentVia'
import { hiddenTreeSql } from './aiScope'
import type { AuthUser } from './auth'
import { idList } from './collectionRelations'
import type { db } from './db/index'
import { connectionKey } from './leases'
import { notifyOutboxRow } from './notify/engine'
import { enqueue } from './outbox'
import { currentRowCall, currentWorker, runIn } from './rowHistory/call'
import { notPrivateSql, seesPageSql } from './sight'
import { connectionLiveSql, connectionOwnerSql, connectionsOutsidePage } from './teamAgents'

/**
 * How a task ended (docs/adr/3220-*): done, failed or not needed, said by the worker that gives it back, or `done` by closing it. It is told to
 * whoever put the task there, and to the agents that have a task right before or after it in their hands. To nobody else, and to these only where they
 * see every row it is about. The one who says it is not told whom it reached: that would tell of rows they may not see.
 */

type Exec = Pick<typeof db, 'execute'>

/** Lines of `row_changes` that say how a claim ended. They change nothing in the row, so its history and undo pass them over (`isChangeSql`). */
const END_KINDS = Object.fromEntries(TASK_OUTCOMES.map((o) => [o, `ended_${o}`])) as Record<TaskOutcome, string>
export const outcomeOfKind = (kind: string): TaskOutcome | null => TASK_OUTCOMES.find((o) => END_KINDS[o] === kind) ?? null

/** Tasks closed by one write that are told of. */
const MAX_TOLD = 50
const uuids = (ids: readonly string[]): SQL => sql`${`{${ids.join(',')}}`}::uuid[]`

export interface Board {
  id: string
  workspaceId: string
  fields: CollectionField[]
}

interface Hand {
  user: string
  /** Null: the person, not an agent of theirs. */
  conn: string | null
  end: string
  /** The task that comes before or after; the ended one itself for who asked. */
  row: string
  why: TaskEndDTO['why']
}

/** The status that says when a task is done; null for a database that is no board of tasks. */
const statusOf = (b: Pick<Board, 'id' | 'fields'>) => taskFlowOf(b.fields, b.id)?.status ?? taskBoardOf(b.fields, b.id)?.status ?? null

export async function boardOfRow(exec: Exec, rowId: string): Promise<(Board & { props: Record<string, unknown> }) | null> {
  const [r] = (await exec.execute(sql`
    SELECT c.page_id AS id, cp.workspace_id AS "workspaceId", c.fields, (SELECT r.props FROM pages r WHERE r.id = ${rowId}::uuid) AS props
      FROM collections c JOIN pages cp ON cp.id = c.page_id WHERE c.page_id = (SELECT r.parent_id FROM pages r WHERE r.id = ${rowId}::uuid)
  `)) as unknown as (Board & { props: Record<string, unknown> | null })[]
  return r ? { ...r, props: r.props ?? {} } : null
}

/** A claim on a row was given back with a word on how it went (in the transaction that ends the claim). The caller may see the row. */
export async function rowEnded(exec: Exec, user: AuthUser, rowId: string, outcome: TaskOutcome): Promise<boolean> {
  const board = await boardOfRow(exec, rowId)
  if (!board) return false
  const { agent = null, run } = currentWorker()
  const call = currentRowCall()
  const conn = connectionKey(user) || null
  await exec.execute(sql`
    INSERT INTO row_changes (page_id, collection_id, call_id, kind, cells, actor_id, via, conn, agent, run_id, source, owner_id)
    SELECT p.id, p.parent_id, ${call?.id ?? randomUUID()}::uuid, ${END_KINDS[outcome]}, NULL, ${user.id}::uuid, ${user.via ?? null}::text, ${conn}::text, ${agent}::text,
           ${runIn(run, board.workspaceId)}::uuid, ${call?.source ?? (conn ? 'api' : 'web')}::text, CASE WHEN ${notPrivateSql(sql`p`)} THEN NULL ELSE p.created_by END
      FROM pages p WHERE p.id = ${rowId}::uuid`)
  const status = statusOf(board)
  // told when it was closed (`tasksClosed`)
  if (outcome === 'done' && status && stateOfRow(board.props, status) === 'done') return false
  return tell(exec, user, board, [rowId], outcome, null, true)
}

/** A claim on a section of a row's page was given back: the same people hear of it, and that it was this section. */
export async function sectionEnded(exec: Exec, user: AuthUser, pageId: string, anchor: string, outcome: TaskOutcome): Promise<boolean> {
  const board = await boardOfRow(exec, pageId)
  return board ? tell(exec, user, board, [pageId], outcome, anchor, true) : false
}

/**
 * In the transaction of a write to rows of one database: those it closed are done. By a person: the agents with a task before or after are told,
 * nobody else. Returns whether anything was queued ('notify').
 */
export async function tasksClosed(exec: Exec, user: AuthUser, board: Board, rows: readonly { id: string; before: Record<string, unknown>; after: Record<string, unknown> }[]): Promise<boolean> {
  const status = statusOf(board)
  if (!status) return false
  const closed = rows.filter((r) => stateOfRow(r.after, status) === 'done' && stateOfRow(r.before, status) !== 'done').map((r) => r.id)
  if (!closed.length) return false
  const conn = connectionKey(user)
  if (!conn) return tell(exec, user, board, closed.slice(0, MAX_TOLD), 'done', null, false)
  // given back as done before it was closed: told then
  const said = (await exec.execute(sql`
    SELECT x.id FROM unnest(${uuids(closed)}) AS x(id) CROSS JOIN LATERAL (
      SELECT h.kind, h.conn FROM row_changes h WHERE h.page_id = x.id AND (h.kind = ANY(${`{${Object.values(END_KINDS).join(',')}}`}::text[]) OR jsonb_exists(h.cells, ${status.id}))
       ORDER BY h.id DESC LIMIT 1) l
     WHERE l.kind = ${END_KINDS.done} AND l.conn = ${conn}`)) as unknown as { id: string }[]
  const news = closed.filter((id) => !said.some((s) => s.id === id)).slice(0, MAX_TOLD)
  return news.length ? tell(exec, user, board, news, 'done', null, true) : false
}

async function tell(exec: Exec, user: AuthUser, board: Board, ends: string[], outcome: TaskOutcome, anchor: string | null, askers: boolean): Promise<boolean> {
  const flow = taskFlowOf(board.fields, board.id)
  const own = connectionKey(user)
  const hands = [...(askers ? await askedBy(exec, board.workspaceId, ends) : []), ...(flow ? await handsOn(exec, board, flow, ends) : [])]
    // who says it knows it; what an agent finished its own person sees where the task is
    .filter((h) => (h.conn ? h.conn !== own : h.user !== user.id || (own !== '' && outcome !== 'done')))
  const told = new Set<string>()
  const rows = []
  for (const h of await mayHear(exec, board.workspaceId, hands)) {
    const key = `${h.end}|${h.conn ?? h.user}`
    if (told.has(key)) continue
    told.add(key)
    const mine = !h.conn && h.user === user.id
    const row = notifyOutboxRow({
      workspaceId: board.workspaceId,
      pageId: h.end,
      // the engine tells nobody of what they did themselves: their own agent did it (as docs/adr/3071-*)
      actorId: mine ? null : user.id,
      via: user.via ?? null,
      recipients: [{ userId: h.user, kind: 'task_ended', reason: 'direct' }],
      connection: h.conn,
      anchor,
      excerpt: taskEndText({ outcome, why: h.why }),
    })
    if (row) rows.push(row)
  }
  if (rows.length) await enqueue(exec, rows)
  return rows.length > 0
}

/** Who put these rows there: the connection, its person when it is gone, or a person. Nobody for a rule or a public form. */
async function askedBy(exec: Exec, workspaceId: string, ends: string[]): Promise<Hand[]> {
  const rows = (await exec.execute(sql`
    SELECT p.id AS "end", h.conn, coalesce(h.actor_id, p.created_by) AS "user", CASE WHEN h.page_id IS NULL THEN p.created_via ELSE h.via END AS via,
           h.conn IS NOT NULL AND ${connectionLiveSql(sql`h.conn`, sql`${workspaceId}::uuid`)} AS live
      FROM pages p LEFT JOIN LATERAL (SELECT x.page_id, x.conn, x.actor_id, x.via FROM row_changes x WHERE x.page_id = p.id AND x.kind = 'added' ORDER BY x.id LIMIT 1) h ON true
     WHERE p.id = ANY(${uuids(ends)})`)) as unknown as { end: string; conn: string | null; user: string | null; via: string | null; live: boolean }[]
  return rows.flatMap((r): Hand[] => {
    if (!r.user || r.via === PUBLIC_FORM_VIA || isAutomationVia(r.via)) return []
    // made by an app a moment ago, its line on the way: which connection is not known yet
    if (!r.conn && isAgentVia(r.via)) return []
    return [{ user: r.user, conn: r.live ? r.conn : null, end: r.end, row: r.end, why: 'asked' }]
  })
}

/** Agents that have a task right before or after one of these in their hands: claimed, or given to them in a person property. Not of tasks that are done. */
async function handsOn(exec: Exec, board: Board, flow: TaskFlow, ends: string[]): Promise<Hand[]> {
  const people = board.fields.filter((f) => f.type === 'person')
  const links = sql`CASE WHEN jsonb_typeof(p.props -> ${flow.after.id}::text) = 'array' THEN p.props -> ${flow.after.id}::text ELSE '[]'::jsonb END`
  const rows = (await exec.execute(sql`
    SELECT p.id, p.props, l.connection AS conn, l.user_id AS "user"
      FROM pages p LEFT JOIN section_leases l ON l.page_id = p.id AND l.anchor = '(row)' AND l.expires_at > now()
     WHERE p.parent_id = ${board.id}::uuid AND p.deleted_at IS NULL
       AND NOT jsonb_exists(${JSON.stringify(optionsOfState(flow.status, 'done'))}::jsonb, coalesce(p.props ->> ${flow.status.id}::text, ''))
       AND (jsonb_exists_any(${links}, ${`{${ends.join(',')}}`}::text[])
         OR p.id::text IN (SELECT jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.props -> ${flow.after.id}::text) = 'array' THEN e.props -> ${flow.after.id}::text ELSE '[]'::jsonb END)
                             FROM pages e WHERE e.id = ANY(${uuids(ends)})))
  `)) as unknown as { id: string; props: Record<string, unknown> | null; conn: string | null; user: string | null }[]
  if (!rows.length) return []
  const before = new Map(
    ((await exec.execute(sql`SELECT e.id, e.props -> ${flow.after.id}::text AS after FROM pages e WHERE e.id = ANY(${uuids(ends)})`)) as unknown as { id: string; after: unknown }[]).map((e) => [e.id, idList(e.after)]),
  )
  return rows.flatMap((r) => {
    const after = idList(r.props?.[flow.after.id])
    const next = ends.filter((e) => e !== r.id && (after.includes(e) || before.get(e)?.includes(r.id)))
    const refs = people.flatMap((f) => agentRefOfCell(r.props, f.id) ?? [])
    const hands = [...(r.conn && r.user ? [{ user: r.user, conn: r.conn }] : []), ...refs.map((x) => ({ user: x.userId, conn: x.connection as string }))]
    return next.flatMap((end) => hands.map((h): Hand => ({ ...h, end, row: r.id, why: 'joined' })))
  })
}

/** Those who see both rows now, in the workspace, with the range of the connection and what is hidden from AI. */
async function mayHear(exec: Exec, workspaceId: string, hands: Hand[]): Promise<Hand[]> {
  if (!hands.length) return []
  const ws = sql`${workspaceId}::uuid`
  const ok = (await exec.execute(sql`
    SELECT x.i FROM jsonb_to_recordset(${JSON.stringify(hands.map((h, i) => ({ i, u: h.user, c: h.conn, e: h.end, r: h.row })))}::jsonb) AS x(i int, u uuid, c text, e uuid, r uuid)
     WHERE EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${ws} AND m.user_id = x.u)
       AND (x.c IS NULL OR (${connectionLiveSql(sql`x.c`, ws)} AND ${connectionOwnerSql(sql`x.c`)} = x.u))
       AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY[x.e, x.r]) AS t(id) WHERE NOT EXISTS (
         SELECT 1 FROM pages p WHERE p.id = t.id AND p.deleted_at IS NULL AND ${seesPageSql(sql`p`, sql`x.u`)} AND (x.c IS NULL OR p.id NOT IN ${hiddenTreeSql(sql`(${ws})`)})))
     ORDER BY x.i`)) as unknown as { i: number }[]
  const open = ok.map((r) => hands[r.i])
  const out: Hand[] = []
  const outside = new Map<string, Set<string>>()
  const keys = [...new Set(open.flatMap((h) => h.conn ?? []))]
  for (const id of new Set(open.flatMap((h) => (h.conn ? [h.end, h.row] : [])))) outside.set(id, await connectionsOutsidePage(keys, id, exec))
  for (const h of open) if (!h.conn || !(outside.get(h.end)?.has(h.conn) || outside.get(h.row)?.has(h.conn))) out.push(h)
  return out
}
