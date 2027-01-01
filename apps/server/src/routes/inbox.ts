import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { inboxAckSchema, inboxQuerySchema, INBOX_KINDS, taskEndOf } from '@inkling/shared'
import type { InboxKind, TaskEndDTO, WorkspaceRole } from '@inkling/shared'
import { agentAllowedSql } from '../agentAccess'
import { getUser, requireUser } from '../auth'
import { connectionKey } from '../leases'
import { db } from '../db/index'
import { CAP_COMMENT, CAP_EDIT, capsFor } from '../editLock'
import { requireMembership } from '../helpers'
import { KINDS, typesForInbox } from '../notify/kinds'
import type { NotifyKind } from '../notify/kinds'
import { liveWorkspace } from '../workspaceLive'
import { currentRange, pageInRangeSql } from '../tokenRange'
import { twoFactorBlockedSql } from '../twoFactorPolicy'
import { notLimitedAwaySql, seesPageSql } from '../sight'

/**
 * Agent inbox (docs/adr/1003-*): the notifications addressed to the connecting person that an
 * agent can act on (mentions, replies, comments on their pages, assignments), in `seq` order after
 * a cursor, not yet acknowledged. Acknowledging is separate from the person's "read" mark: an agent
 * working through its inbox does not clear the bell, and the person reading the bell does not hide
 * work from the agent. GET so read-only tokens can list; ack is a write.
 */

export const INBOX_MAX_ITEMS = 100

export interface InboxItem {
  seq: string
  kind: InboxKind
  type: NotifyKind
  workspaceId: string | null
  pageId: string | null
  pageTitle: string | null
  anchor: string | null
  actorName: string | null
  via: string | null
  excerpt: string | null
  count: number
  createdAt: string
  /** The person already saw it in the app. */
  read: boolean
  /** What the agent may do on the page now (edit lock, docs/adr/0970-*). */
  can: 'edit' | 'comment' | 'read' | null
  /** Handed to this connection (docs/adr/1863-*): only its inbox lists it. Additive. */
  handoff?: boolean
  /** A hand-off made by someone other than the person (docs/adr/2576-*): their request, not the person's. Additive. */
  byOther?: boolean
  /** question_answer only (docs/adr/3073-*): the question's thread and text; `excerpt` is the whole answer. Additive. */
  threadId?: string
  question?: string
  /** task_ended only (docs/adr/3220-*): how it ended, and why this connection is told; no excerpt then. Additive. */
  ended?: TaskEndDTO
}

/** ` (ended: failed; you put it there)`: the server's own words. */
export const endedWord = (e: TaskEndDTO | undefined): string =>
  e ? ` (ended: ${e.outcome.replace('_', ' ')}; ${e.why === 'asked' ? 'you put it there' : 'it comes before or after a task you hold'})` : ''

/** Who answered, for an agent: a member who is not its person is said to be one. */
export function answeredBy(i: Pick<InboxItem, 'byOther'>, by: string): string {
  return i.byOther ? `answered by another person: ${by}` : by
}

/** How much of an answer and its question the inbox prints; the thread has the rest. */
const ANSWER_MAX = 1500
const QUESTION_MAX = 300

const uuidArray = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`

/**
 * SQL: notification row `n` belongs in the inbox of `connection` (docs/adr/1863-*): items for the
 * person, and items handed to this very connection; never those handed to another connection of the
 * same person. A browser session ('' / null) sees the person's items only.
 */
export function inboxConnectionSql(connection: string | null | undefined, col = sql`n.connection`): SQL {
  return connection ? sql`(${col} IS NULL OR ${col} = ${connection})` : sql`${col} IS NULL`
}

/**
 * SQL over `notifications n LEFT JOIN pages p ON p.id = n.page_id`: the unacknowledged items an inbox
 * listing with these filters shows (kind, workspace, visibility, range, membership, live workspace,
 * agent access, two-step rule, connection). Null when the kinds map to no notification type. The
 * listing and the cursor ack share it, so an ack never reaches an item its listing could not show
 * (docs/adr/1922-*).
 */
export function inboxWhereSql(
  userId: string,
  q: { workspaceId?: string; kinds?: InboxKind[] },
  connection: string | null,
): SQL | null {
  const kinds = q.kinds?.length ? q.kinds : [...INBOX_KINDS]
  const types = typesForInbox(kinds)
  if (!types.length) return null
  const typeList = sql.join(types.map((t) => sql`${t}`), sql`, `)
  return sql`
    n.user_id = ${userId} AND n.acked_at IS NULL AND n.type IN (${typeList}) AND ${inboxConnectionSql(connection)}
    ${q.workspaceId ? sql`AND coalesce(n.workspace_id, p.workspace_id) = ${q.workspaceId}` : sql``}
    -- in the person's bell it is no news for all of their agents (docs/adr/3220-*)
    AND (n.type <> 'task_ended' OR n.connection IS NOT NULL)
    AND (n.page_id IS NULL OR (p.id IS NOT NULL AND p.deleted_at IS NULL AND ${seesPageSql(sql`p`, userId)}))
    AND (n.page_id IS NULL OR ${pageInRangeSql(sql`p.id`, sql`p.workspace_id`, userId)})
    AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = coalesce(n.workspace_id, p.workspace_id) AND m.user_id = ${userId})
    AND ${liveWorkspace(sql`coalesce(n.workspace_id, p.workspace_id)`)}
    AND ${agentAllowedSql(sql`coalesce(n.workspace_id, p.workspace_id)`)}
    AND NOT ${twoFactorBlockedSql(sql`coalesce(n.workspace_id, p.workspace_id)`, userId)}`
}

export async function readInbox(
  userId: string,
  q: { workspaceId?: string; cursor?: string; kinds?: InboxKind[] },
  /** The caller's connection key ('grant:<id>' / 'token:<id>'), null for a browser session. */
  connection: string | null = null,
): Promise<{ items: InboxItem[]; more: boolean; unacked: number; handoffs: number }> {
  const where = inboxWhereSql(userId, q, connection)
  if (!where) return { items: [], more: false, unacked: 0, handoffs: 0 }
  const rows = (await db.execute(sql`
    SELECT n.seq::text AS seq, n.type, coalesce(n.workspace_id, p.workspace_id) AS "workspaceId", n.page_id AS "pageId",
           p.title AS "pageTitle", n.anchor, a.name AS "actorName", n.via_client AS via,
           -- an answer is read from the thread: as it stands now, and whole
           coalesce(left(ac.body, ${ANSWER_MAX}), n.excerpt) AS excerpt, ac.thread_id AS "threadId", left(aq.body, ${QUESTION_MAX}) AS question, n.count,
           n.created_at AS "createdAt", n.read, n.connection IS NOT NULL AND n.type <> 'task_ended' AS handoff,
           ((n.connection IS NOT NULL AND n.type <> 'task_ended' OR n.type = 'question_answer') AND n.actor_id IS DISTINCT FROM ${userId}::uuid) AS "byOther"
      FROM notifications n
      LEFT JOIN pages p ON p.id = n.page_id
      LEFT JOIN users a ON a.id = n.actor_id
      LEFT JOIN comments ac ON n.type = 'question_answer' AND ac.id = n.comment_id AND ac.page_id = n.page_id
      LEFT JOIN comments aq ON aq.id = ac.thread_id
     WHERE ${where} ${q.cursor ? sql`AND n.seq > ${q.cursor}::bigint` : sql``}
     ORDER BY n.seq
     LIMIT ${INBOX_MAX_ITEMS + 1}
  `)) as unknown as {
    seq: string
    type: NotifyKind
    workspaceId: string | null
    pageId: string | null
    pageTitle: string | null
    anchor: string | null
    actorName: string | null
    via: string | null
    excerpt: string | null
    count: number
    createdAt: Date | string
    read: '0' | '1'
    handoff: boolean
    byOther: boolean
    threadId: string | null
    question: string | null
  }[]
  const [{ n: unacked, h: handoffs }] = (await db.execute(sql`
    SELECT count(*)::int AS n, count(*) FILTER (WHERE n.connection IS NOT NULL AND n.type <> 'task_ended')::int AS h
      FROM notifications n LEFT JOIN pages p ON p.id = n.page_id WHERE ${where}
  `)) as unknown as { n: number; h: number }[]
  const more = rows.length > INBOX_MAX_ITEMS
  const list = rows.slice(0, INBOX_MAX_ITEMS)

  // Agent capabilities per page, one capsFor per workspace (role differs per workspace).
  const caps = new Map<string, number>()
  const byWs = new Map<string, string[]>()
  for (const r of list) {
    if (!r.pageId || !r.workspaceId) continue
    const l = byWs.get(r.workspaceId) ?? []
    l.push(r.pageId)
    byWs.set(r.workspaceId, l)
  }
  if (byWs.size) {
    const roles = (await db.execute(sql`
      SELECT workspace_id AS "workspaceId", role FROM workspace_members
       WHERE user_id = ${userId} AND workspace_id = ANY(${uuidArray([...byWs.keys()])})
    `)) as unknown as { workspaceId: string; role: WorkspaceRole }[]
    const roleOf = new Map(roles.map((r) => [r.workspaceId, r.role]))
    for (const [ws, pageIds] of byWs) {
      const m = await capsFor(db, [...new Set(pageIds)], { userId, role: roleOf.get(ws) ?? null, agent: true })
      for (const [pid, c] of m) caps.set(pid, c)
    }
  }
  const items: InboxItem[] = list.map((r) => {
    const c = r.pageId ? caps.get(r.pageId) : undefined
    return {
      seq: r.seq,
      kind: KINDS[r.type].inbox ?? 'comment',
      type: r.type,
      workspaceId: r.workspaceId,
      pageId: r.pageId,
      pageTitle: r.pageTitle,
      anchor: r.anchor,
      actorName: r.actorName,
      via: r.via,
      excerpt: r.type === 'task_ended' ? null : r.excerpt,
      count: r.count,
      createdAt: new Date(r.createdAt).toISOString(),
      read: r.read === '1',
      can: c === undefined ? null : c & CAP_EDIT ? 'edit' : c & CAP_COMMENT ? 'comment' : 'read',
      handoff: r.handoff === true,
      ...(r.byOther === true ? { byOther: true } : {}),
      ...(r.threadId ? { threadId: r.threadId, question: r.question ?? '' } : {}),
      ...(r.type === 'task_ended' ? { ended: taskEndOf(r.excerpt) ?? undefined } : {}),
    }
  })
  return { items, more, unacked, handoffs }
}

export async function registerInboxRoutes(app: FastifyInstance): Promise<void> {
  app.get('/inbox', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const q = inboxQuerySchema.parse(req.query)
    if (q.workspaceId) await requireMembership(q.workspaceId, user.id)
    return readInbox(user.id, q, connectionKey(user) || null)
  })

  // Acknowledge inbox items: by seq ids, or everything up to and including a cursor that the
  // listing with the same filters (workspaceId, kinds) shows (docs/adr/1922-*).
  app.post('/inbox/ack', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const b = inboxAckSchema.parse(req.body)
    if (b.workspaceId) await requireMembership(b.workspaceId, user.id)
    const connection = connectionKey(user) || null
    const types = sql.join(typesForInbox([...INBOX_KINDS]).map((t) => sql`${t}`), sql`, `)
    const byIds = b.ids?.length ? sql`seq = ANY(${`{${b.ids.join(',')}}`}::bigint[])` : sql`false`
    // A cursor stands for "everything the listing showed up to here": the listing's own WHERE.
    const listed = b.cursor ? inboxWhereSql(user.id, { workspaceId: b.workspaceId, kinds: b.kinds }, connection) : null
    const byCursor = listed
      ? sql`seq IN (SELECT n.seq FROM notifications n LEFT JOIN pages p ON p.id = n.page_id
             WHERE ${listed} AND n.seq <= ${b.cursor}::bigint)`
      : sql`false`
    // A range-limited connection acknowledges only items it could read (docs/adr/1200-*).
    const inRange = currentRange(user.id)
      ? sql`AND seq IN (SELECT n.seq FROM notifications n LEFT JOIN pages p ON p.id = n.page_id
             WHERE n.user_id = ${user.id}
               AND ${agentAllowedSql(sql`coalesce(n.workspace_id, p.workspace_id)`)}
               AND (n.page_id IS NULL OR (${seesPageSql(sql`p`, user.id)} AND ${pageInRangeSql(sql`p.id`, sql`p.workspace_id`, user.id)})))`
      : sql``
    // One about a page a limit keeps from the person is not there (docs/adr/3012-*), whichever number they name.
    const there = sql`AND (page_id IS NULL OR ${notLimitedAwaySql(sql`page_id`, user.id)})`
    const rows = (await db.execute(sql`
      UPDATE notifications SET acked_at = now()
       WHERE user_id = ${user.id} AND acked_at IS NULL AND type IN (${types}) AND (${byIds} OR ${byCursor}) ${inRange} ${there}
         AND ${inboxConnectionSql(connection, sql`connection`)}
      RETURNING seq
    `)) as unknown as { seq: string }[]
    return { acked: rows.length }
  })
}
