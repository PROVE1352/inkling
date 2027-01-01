import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { comesAfterField, ROW_CLAIM_KEPT_S, taskBoardOf, taskName, taskStateOf } from '@inkling/shared'
import type { CollectionField, RowClaimDTO, TaskBoard, TaskState, TeamRunDTO, TeamRunFlowTaskDTO, TeamRunTaskDTO } from '@inkling/shared'
import type { AuthUser } from './auth'
import { isAgentVia } from './agentVia'
import { idList } from './collectionRelations'
import { db } from './db/index'
import { pages, runSeen } from './db/schema'
import { visibleTo } from './pageDto'
import { rowClaims } from './rowClaims'
import { openToAllCond } from './sight'
import { connectionLiveSql } from './teamAgents'

/**
 * The runs of a workspace (docs/adr/3130-*): goals agents are at work on. A run is no object of its own but a row: one without
 * a parent task, made by an agent connection, in a database with IDs, sub-tasks and a status (`taskBoardOf`). Who made it is what the server
 * wrote down when it was made; the names workers give themselves decide nothing here.
 *
 * Every row that is counted passed `visibleTo`: a task the reader may not see is missing from the numbers too, so that no
 * number tells of it.
 */

/** A goal nobody touched for this long is not something agents are doing now. */
const RUN_QUIET_MS = 7 * 24 * 60 * 60 * 1_000
/** A goal is a line on its own in its call. This young it counts before it has a task; a list of tasks for anybody never does. */
const RUN_YOUNG_MS = 30 * 60 * 1_000
const MAX_BOARDS = 20
const MAX_ROWS = 5_000
export const MAX_RUNS = 40
/** New results at most, the latest: what goes on keeps its place on the screen. The others follow as these are looked at. */
const MAX_UNSEEN = 15
const MAX_SHOWN = 12
/** More tasks in one picture belong on the board. */
const MAX_FLOW = 60

interface Row {
  id: string
  title: string
  n: number | null
  above: unknown
  after: unknown
  status: string | null
  decided: boolean
  createdBy: string | null
  createdVia: string | null
  createdAt: Date | string
  updatedAt: Date | string
}

interface Made {
  id: string
  userId: string | null
  via: string | null
  conn: string | null
  /** Rows without a parent that its call added. */
  together: number
}

export interface Run {
  board: { id: string; def: TaskBoard }
  row: Row
  userId: string
  client: string
  connection: string | null
  state: TaskState
  /** `waitsFor`: rows the reader sees that have to be done first, in the goal or not (docs/adr/3172-*). */
  tasks: { row: Row; state: TaskState; waitsFor: number }[]
  lastAt: number
}

const ms = (d: Date | string) => new Date(d).getTime()
const uuids = (ids: readonly string[]): SQL => sql`${`{${ids.join(',')}}`}::uuid[]`

/**
 * Goals of agents in the workspace that `userId` sees, touched within a week. `openOnly`: of pages every member may see
 * (for answers that go to an agent, which may repeat them elsewhere). `opened` hears of each board before its rows are read.
 */
export async function runsIn(workspaceId: string, userId: string, nowMs: number, openOnly = false, opened?: (board: string) => void): Promise<Run[]> {
  const door = openOnly ? sql`${visibleTo(userId)} AND ${openToAllCond(pages.scope)}` : visibleTo(userId)
  const quiet = sql`${new Date(nowMs - RUN_QUIET_MS).toISOString()}::timestamptz`
  const boards = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.createdAt} AS "createdAt", c.fields FROM collections c JOIN pages ON ${pages.id} = c.page_id
     WHERE ${pages.workspaceId} = ${workspaceId} AND ${pages.deletedAt} IS NULL AND c.fields @> '[{"type":"uniqueId"}]'::jsonb AND ${door}
       AND EXISTS (SELECT 1 FROM pages r WHERE r.parent_id = c.page_id AND r.deleted_at IS NULL AND r.updated_at > ${quiet})
     ORDER BY ${pages.createdAt} DESC, ${pages.id}
  `)) as unknown as { id: string; createdAt: Date | string; fields: CollectionField[] }[]
  const out: Run[] = []
  let left = MAX_BOARDS
  for (const b of boards) {
    const def = taskBoardOf(b.fields, b.id)
    if (!def) continue
    if (left <= 0) break
    opened?.(b.id)
    const after = comesAfterField(b.fields, b.id)
    // Before it is known that the reader sees something recent on it, a board does not count: a full list must not tell of the rest.
    const rows = (await db.execute(sql`
      SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.rowNumber} AS n, ${pages.props} -> ${def.parent.id}::text AS above,
             ${after ? sql`${pages.props} -> ${after.id}::text` : sql`NULL`} AS after,
             ${pages.props} ->> ${def.status.id}::text AS status,
             ${def.decision ? sql`coalesce(${pages.props} ->> ${def.decision.id}::text, '') <> ''` : sql`false`} AS decided,
             ${pages.createdBy} AS "createdBy", ${pages.createdVia} AS "createdVia", ${pages.createdAt} AS "createdAt", ${pages.updatedAt} AS "updatedAt"
        FROM pages WHERE ${pages.parentId} = ${b.id} AND ${pages.deletedAt} IS NULL AND ${door}
       ORDER BY ${pages.updatedAt} DESC, ${pages.id} LIMIT ${MAX_ROWS}
    `)) as unknown as Row[]
    if (!rows.some((r) => nowMs - ms(r.updatedAt) <= RUN_QUIET_MS)) continue
    left--
    out.push(...(await runsOfBoard(b, def, rows, nowMs, door)))
  }
  return out
}

const parentIds = (r: Row): string[] => (Array.isArray(r.above) ? r.above.filter((x): x is string => typeof x === 'string') : [])

async function runsOfBoard(b: { id: string; createdAt: Date | string }, def: TaskBoard, all: Row[], nowMs: number, door: SQL): Promise<Run[]> {
  const stateOf = (r: Row): TaskState => taskStateOf(def.status.options?.find((o) => o.id === r.status))
  // a decision is a line of the board, not a task
  const rows = all.filter((r) => !(r.decided && !r.status))
  const open = new Set(rows.filter((r) => stateOf(r) !== 'done').map((r) => r.id))
  const under = new Map<string, Row[]>()
  for (const r of rows) for (const p of parentIds(r).slice(0, 1)) under.set(p, [...(under.get(p) ?? []), r])
  // rows that came with the board (a template's examples) are nobody's goal
  const tops = rows.filter((r) => r.n !== null && !parentIds(r).length && ms(r.createdAt) !== ms(b.createdAt))
  if (!tops.length) return []
  const made = new Map((await madeBy(tops.map((r) => r.id))).map((m) => [m.id, m]))
  const named = await namedByWorkers(tops.map((r) => r.id), door)
  const out: Run[] = []
  for (const row of tops) {
    const m = made.get(row.id)
    // The history line is stored a moment after the row; until then the row itself says which app made it.
    const via = m ? m.via : row.createdVia
    if (m ? !m.conn : !isAgentVia(via)) continue
    const userId = m?.userId ?? row.createdBy
    if (!userId) continue
    const tasks: Run['tasks'] = []
    const seen = new Set([row.id])
    for (let next = under.get(row.id) ?? []; next.length; ) {
      const fresh = next.filter((r) => !seen.has(r.id))
      for (const r of fresh) {
        seen.add(r.id)
        tasks.push({ row: r, state: stateOf(r), waitsFor: idList(r.after).filter((id) => open.has(id)).length })
      }
      next = fresh.flatMap((r) => under.get(r.id) ?? [])
    }
    const young = nowMs - ms(row.createdAt) < RUN_YOUNG_MS && (m?.together ?? 1) === 1
    if (!tasks.length && !young && !named.has(row.id)) continue
    const lastAt = Math.max(ms(row.updatedAt), ...tasks.map((t) => ms(t.row.updatedAt)))
    if (nowMs - lastAt > RUN_QUIET_MS) continue
    out.push({ board: { id: b.id, def }, row, userId, client: via ?? '', connection: m?.conn ?? null, state: stateOf(row), tasks, lastAt })
  }
  return out
}

/** Which connection added these rows. Rows a person added, or an automation, have none. */
async function madeBy(ids: string[]): Promise<Made[]> {
  return (await db.execute(sql`
    SELECT DISTINCT ON (h.page_id) h.page_id AS id, h.actor_id AS "userId", coalesce(h.via, t.name) AS via, h.conn,
           (SELECT count(*) FROM row_changes o WHERE o.call_id = h.call_id AND o.kind = 'added' AND o.page_id = ANY(${uuids(ids)}))::int AS together
      FROM row_changes h LEFT JOIN api_tokens t ON h.conn = 'token:' || t.id::text
     WHERE h.page_id = ANY(${uuids(ids)}) AND h.kind = 'added'
     ORDER BY h.page_id, h.id
  `)) as unknown as Made[]
}

/**
 * Goals a worker of the connection that made them has named (docs/adr/3081-*) in a claim that is still kept, on a page the reader
 * sees: a goal that came and went with work on a page they do not see would tell them of it.
 */
async function namedByWorkers(ids: string[], door: SQL): Promise<Set<string>> {
  const rows = (await db.execute(sql`
    SELECT DISTINCT l.run_id AS id FROM section_leases l JOIN pages ON ${pages.id} = l.page_id
     WHERE l.run_id = ANY(${uuids(ids)}) AND l.expires_at > now() - make_interval(secs => ${ROW_CLAIM_KEPT_S}) AND ${pages.deletedAt} IS NULL AND ${door}
  `)) as unknown as { id: string }[]
  return new Set(rows.map((r) => r.id))
}

/** Where a row stands, and in which cell that is written (`value`: the option). */
export interface StateOfRow {
  id: string
  state: TaskState
  field: string
  value: string | null
}

/** The goal and its tasks. */
export const statesOf = (r: Run): StateOfRow[] =>
  [{ row: r.row, state: r.state }, ...r.tasks].map((x) => ({ id: x.row.id, state: x.state, field: r.board.def.status.id, value: x.row.status }))

/** Tasks of a run that are not finished; a goal without tasks yet has nothing to count. */
export const tasksLeft = (r: Pick<Run, 'tasks'>): number => r.tasks.filter((t) => t.state !== 'done').length

export async function namesOf(ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = (await db.execute(sql`SELECT id, name FROM users WHERE id = ANY(${uuids([...new Set(ids)])})`)) as unknown as { id: string; name: string }[]
  return new Map(rows.map((r) => [r.id, r.name]))
}

/** Open questions on these rows. The caller saw the rows. */
export async function questionsOn(ids: string[], viewerId: string): Promise<{ pageId: string; threadId: string; mine: boolean }[]> {
  return (await db.execute(sql`
    SELECT c.page_id AS "pageId", q.thread_id AS "threadId", (q.user_id = ${viewerId}::uuid OR q.others @> ARRAY[${viewerId}::uuid]) AS mine
      FROM comment_questions q JOIN comments c ON c.id = q.thread_id
     WHERE q.answer_id IS NULL AND c.resolved = '0' AND c.page_id = ANY(${uuids(ids)})
     ORDER BY q.created_at, q.id
  `)) as unknown as { pageId: string; threadId: string; mine: boolean }[]
}

/**
 * Of these rows, the blocked ones whose agent got its answer (docs/adr/3230-*): a connection asked on the row and said "blocked", and a person has
 * answered after that. "Blocked" is a cell, and stays until the agent goes on; only what the screen says of it changes. Whatever a person set to
 * "blocked", or another connection than the one that asked, stays blocked; and so does a task whose connection is gone, for nobody is there who
 * goes on. The caller saw the rows; `asked`: those with an open question.
 */
export async function answeredSince(workspaceId: string, all: StateOfRow[], asked: { has(id: string): boolean }): Promise<Set<string>> {
  const rows = all.filter((r) => r.state === 'blocked' && !asked.has(r.id))
  if (!rows.length) return new Set()
  const out = (await db.execute(sql`
    SELECT b.id FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS b(id uuid, field text, value text)
     CROSS JOIN LATERAL (SELECT h.kind, h.conn, h.at, h.cells FROM row_changes h
                          WHERE h.page_id = b.id AND (h.kind = 'added' OR (h.kind = 'cells' AND h.cells ? b.field)) ORDER BY h.id DESC LIMIT 1) l
     WHERE ${connectionLiveSql(sql`l.conn`, sql`${workspaceId}::uuid`)} AND (l.kind = 'added' OR l.cells -> b.field ->> 1 = b.value)
       AND EXISTS (SELECT 1 FROM comment_questions q JOIN comments c ON c.id = q.thread_id JOIN comments a ON a.id = q.answer_id
                    WHERE c.page_id = b.id AND q.connection = l.conn AND a.created_at > l.at)
  `)) as unknown as { id: string }[]
  return new Set(out.map((r) => r.id))
}

/**
 * Closed goals of the viewer's own agents that the viewer has not looked at since they were closed (docs/adr/3163-*). What the viewer closed by
 * hand is known to them. An edit after the closing does not bring a goal back, closing it anew does.
 */
async function unseenOf(all: Run[], viewerId: string): Promise<Set<string>> {
  const mine = all.filter((r) => r.state === 'done' && r.userId === viewerId)
  if (!mine.length) return new Set()
  const ids = uuids(mine.map((r) => r.row.id))
  const [lines, seen] = await Promise.all([
    db.execute(sql`
      SELECT DISTINCT ON (h.page_id) h.page_id AS id, h.at, h.cells, h.conn IS NULL AND h.source = 'web' AND h.actor_id = ${viewerId}::uuid AS "byHand"
        FROM row_changes h
       WHERE h.page_id = ANY(${ids}) AND h.kind = 'cells'
         AND h.cells ?| ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify([...new Set(mine.map((r) => r.board.def.status.id))])}::jsonb))
       ORDER BY h.page_id, h.id DESC
    `) as unknown as Promise<{ id: string; at: Date | string; cells: Record<string, unknown[]>; byHand: boolean | null }[]>,
    db.execute(sql`SELECT page_id AS id, seen_at AS at FROM run_seen WHERE user_id = ${viewerId} AND page_id = ANY(${ids})`) as unknown as Promise<{ id: string; at: Date | string }[]>,
  ])
  const seenAt = new Map(seen.map((s) => [s.id, ms(s.at)]))
  const lineOf = new Map(lines.map((l) => [l.id, l]))
  const out: Run[] = []
  for (const r of mine) {
    const l = lineOf.get(r.row.id)
    // Without any line the goal was made closed (or its lines are gone): new until it is looked at, once. The line of a change is stored
    // a moment after it; while the last one says something else, the row's own time stands for it.
    const closing = l?.cells[r.board.def.status.id]?.[1] === r.row.status ? l : undefined
    if (closing?.byHand) continue
    if ((seenAt.get(r.row.id) ?? 0) < ms(closing?.at ?? (l ? r.row.updatedAt : r.row.createdAt))) out.push(r)
  }
  return new Set(out.sort((a, b) => b.lastAt - a.lastAt).slice(0, MAX_UNSEEN).map((r) => r.row.id))
}

/** The viewer has looked at this goal. The caller asked whether they may see the row. */
export async function markRunSeen(userId: string, rowId: string): Promise<void> {
  await db.insert(runSeen).values({ userId, pageId: rowId }).onConflictDoUpdate({ target: [runSeen.userId, runSeen.pageId], set: { seenAt: sql`now()` } })
}

/**
 * The runs for the screen "Team agents": what waits for the reader, then what stands still, then results of their own agents they have
 * not looked at, then what goes on; closed today last.
 */
export async function readRuns(workspaceId: string, user: AuthUser, sinceMs: number, nowMs = Date.now()): Promise<TeamRunDTO[]> {
  const all = await runsIn(workspaceId, user.id, nowMs)
  const unseen = await unseenOf(all, user.id)
  const runs = all.filter((r) => r.state !== 'done' || r.lastAt >= sinceMs || unseen.has(r.row.id))
  if (!runs.length) return []
  const ids = runs.flatMap((r) => [r.row.id, ...r.tasks.map((t) => t.row.id)])
  const [names, claims, asked] = await Promise.all([namesOf(runs.map((r) => r.userId)), rowClaims(ids, user), questionsOn(ids, user.id)])
  const claimOf = new Map(claims.map((c) => [c.pageId, c]))
  const askedOn = new Map<string, typeof asked>()
  for (const q of asked) askedOn.set(q.pageId, [...(askedOn.get(q.pageId) ?? []), q])
  const answered = await answeredSince(workspaceId, runs.flatMap((r) => (r.state === 'done' ? [] : statesOf(r))), askedOn)

  const list = runs.map((r): TeamRunDTO => {
    const rows = [{ row: r.row, state: r.state }, ...r.tasks]
    const open = r.state === 'done' ? [] : rows
    const questions = rows.flatMap((x) => askedOn.get(x.row.id) ?? [])
    const shown = open
      .map((x): TeamRunTaskDTO => {
        const c = x.state === 'done' ? undefined : claimOf.get(x.row.id)
        return { id: x.row.id, title: x.row.title, state: x.state, questions: askedOn.get(x.row.id)?.length ?? 0, ...(answered.has(x.row.id) ? { answered: true as const } : {}), ...(c ? { claim: claimShown(r, c) } : {}) }
      })
      .filter((x) => x.questions || x.state === 'blocked' || x.claim || (x.id !== r.row.id && (x.state === 'doing' || x.state === 'review')))
      .sort((a, b) => urgency(a) - urgency(b))
    const told = open.filter((x) => answered.has(x.row.id)).length
    return {
      id: r.row.id,
      taskId: taskName(r.board.def, r.row.n!),
      title: r.row.title,
      boardId: r.board.id,
      userId: r.userId,
      person: names.get(r.userId) ?? '',
      client: r.client,
      connection: r.connection,
      done: r.state === 'done',
      ...(unseen.has(r.row.id) ? { unseen: true as const } : {}),
      tasks: r.tasks.length,
      left: tasksLeft(r),
      blocked: open.filter((x) => x.state === 'blocked').length - told,
      ...(told ? { answered: told } : {}),
      stopped: shown.filter((x) => x.claim?.ended).length,
      questions: questions.length,
      asked: questions.filter((q) => q.mine).map((q) => q.threadId),
      lastAt: new Date(r.lastAt).toISOString(),
      shown: shown.slice(0, MAX_SHOWN),
      ...flowOf(r, askedOn, claimOf, answered),
    }
  })
  const rank = (r: TeamRunDTO) => (r.asked.length ? 0 : r.questions || r.blocked || r.stopped ? 1 : r.unseen ? 2 : r.done ? 4 : 3)
  return list.sort((a, b) => rank(a) - rank(b) || b.lastAt.localeCompare(a.lastAt) || a.id.localeCompare(b.id)).slice(0, MAX_RUNS)
}

function claimShown(r: Run, c: RowClaimDTO): NonNullable<TeamRunTaskDTO['claim']> {
  // a worker may be named after a goal elsewhere, which this reader perhaps does not see
  const own = !c.run || c.agent?.split('/')[0].trim().toLowerCase() === taskName(r.board.def, r.row.n!).toLowerCase()
  return { client: c.client, person: c.person, ...(own ? { agent: c.agent, run: c.run } : {}), expiresAt: c.expiresAt, ended: c.ended }
}

/** The tasks of a run that come before or after another of it (docs/adr/3175-*). All of them passed `visibleTo`, and a link to one that did not is not there. */
function flowOf(r: Run, askedOn: Map<string, unknown[]>, claimOf: Map<string, RowClaimDTO>, answered: ReadonlySet<string>): { flow?: TeamRunFlowTaskDTO[] } {
  const ids = new Set(r.tasks.map((t) => t.row.id))
  const after = new Map(r.tasks.map((t) => [t.row.id, idList(t.row.after).filter((id) => ids.has(id) && id !== t.row.id)]))
  const joined = new Set([...after].flatMap(([id, a]) => (a.length ? [id, ...a] : [])))
  if (!joined.size || joined.size > MAX_FLOW) return {}
  return {
    flow: r.tasks
      .filter((t) => joined.has(t.row.id))
      .sort((a, b) => (a.row.n ?? 0) - (b.row.n ?? 0))
      .map((t) => {
        const claim = t.state === 'done' ? undefined : claimOf.get(t.row.id)
        const questions = askedOn.get(t.row.id)?.length
        return { id: t.row.id, title: t.row.title, state: t.state, after: after.get(t.row.id)!, ...(t.waitsFor ? { waitsFor: t.waitsFor } : {}), changedAt: new Date(t.row.updatedAt).toISOString(), ...(questions ? { questions } : {}), ...(answered.has(t.row.id) ? { answered: true as const } : {}), ...(claim ? { claim: claimShown(r, claim) } : {}) }
      }),
  }
}

const urgency = (t: TeamRunTaskDTO): number => (t.questions ? 0 : t.state === 'blocked' && !t.answered ? 1 : t.claim?.ended ? 2 : t.claim ? 3 : t.state === 'review' ? 5 : 4)
