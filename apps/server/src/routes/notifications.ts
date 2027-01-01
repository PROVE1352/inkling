import { aiCacheKey, aiVisibleOr } from '../aiScope'
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { clearNotificationsSchema, restoreNotificationsSchema, taskEndOf } from '@inkling/shared'
import type { ClearNotificationsResult, NotificationDTO, NotificationType, PageReadType } from '@inkling/shared'
import { isAgentVia } from '../agentVia'
import { getUser, requireUser } from '../auth'
import { broadcastToUser } from '../collab'
import { db } from '../db/index'
import { notifications, pages, users, workspaceMembers, workspaces } from '../db/schema'
import { forbidden } from '../errors'
import { idParam } from '../helpers'
import { connectionKey } from '../leases'
import { visibleTo } from '../pageDto'
import { limitsHideAnything } from '../pageLimits'
import { seesOneCond } from '../sight'
import { liveWorkspace } from '../workspaceLive'
import { twoFactorBlockedSql } from '../twoFactorPolicy'
import { registerNotificationSettingsRoutes } from './notificationSettings'
import { currentRange, rangeWorkspaceSql } from '../tokenRange'

const markReadSchema = z.object({
  ids: z.array(z.uuid().toLowerCase()).max(500).optional(),
})

/**
 * Notification visibility: mine, and either no pageId or the page is live and visible to me.
 * Notifications about deleted / invisible pages are hidden (reuses pageColumns visibleTo).
 * Use only in queries that leftJoin pages.
 */
function visibleNotifCond(userId: string): SQL {
  return and(
    eq(notifications.userId, userId),
    // Handed to one of my agent connections (docs/adr/1863-*): mine to see only with my "copies"
    // setting; it falls to me (connection NULL) when that connection goes away.
    or(isNull(notifications.connection), eq(notifications.personToo, true)),
    or(
      isNull(notifications.pageId),
      and(isNull(pages.deletedAt), visibleTo(userId)),
    ),
    // Page notifications only while still a member of the page's workspace (C-L11: a member who
    // left kept receiving comment/reminder notifications of shared pages, rows without
    // workspace_id included).
    or(
      isNull(notifications.pageId),
      sql`exists (select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId} = ${pages.workspaceId} and ${workspaceMembers.userId} = ${userId})`,
    ),
    // workspace notifications only while still a member
    or(
      isNull(notifications.workspaceId),
      sql`exists (select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId} = ${notifications.workspaceId} and ${workspaceMembers.userId} = ${userId})`,
    ),
    // A workspace whose 2FA requirement blocks the user (docs/adr/1112-*): its page notifications
    // (titles) are held back until 2FA is on; they come back then.
    or(isNull(notifications.pageId), sql`not ${twoFactorBlockedSql(pages.workspaceId, userId)}`),
    // ...and its workspace-level notifications (AI summaries carry page titles), except the
    // `workspace_deleted` notice (docs/adr/1300-*).
    or(
      isNull(notifications.workspaceId),
      eq(notifications.type, 'workspace_deleted'),
      sql`not ${twoFactorBlockedSql(notifications.workspaceId, userId)}`,
    ),
    // Soft-deleted workspace (ADR 0910): its page and workspace notifications disappear with it,
    // except the `workspace_deleted` notice itself, which is the point, and the notice that it is
    // now the reader's to restore (docs/adr/2810-*).
    or(isNull(notifications.pageId), liveWorkspace(pages.workspaceId)),
    // A range-limited connection (docs/adr/1200-*): workspace notifications of workspaces in range
    // only (page notifications are narrowed by visibleTo above). `true` otherwise.
    or(isNull(notifications.workspaceId), rangeWorkspaceSql(notifications.workspaceId, currentRange(userId))),
    or(
      isNull(notifications.workspaceId),
      inArray(notifications.type, ['workspace_deleted', 'workspace_owner']),
      liveWorkspace(notifications.workspaceId),
    ),
  ) as SQL
}

/** What opening the page reads: items about the page itself, not its comments, approvals or Later reminders. */
export const PAGE_READ_TYPES = ['doc_mention', 'task_assigned', 'page_owner', 'reminder', 'page_update', 'agent_digest', 'task_ended'] as const satisfies readonly PageReadType[]

/** The block a notification points at: a section's heading, or the anchor itself when that is a block id. */
function blockOf(type: string, anchor: string | null, sectionBlock: string | null): { blockId?: string } {
  if (sectionBlock) return { blockId: sectionBlock }
  if (anchor && (type === 'reminder' || UUID_RE.test(anchor))) return { blockId: anchor }
  return {}
}
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Days a due reminder stays in the bell; the due view keeps listing what is overdue. */
export const REMINDER_BELL_DAYS = 7

/**
 * What the bell shows of the visible ones (docs/adr/2700-*, 2701-*): not what the person cleared, and
 * of the due reminders of one page only the newest, for a week. A newer reminder hides the older ones
 * even when it was cleared, so clearing it never brings an old one back.
 */
function inBellCond(userId: string): SQL {
  return and(
    visibleNotifCond(userId),
    inArray(notifications.delivery, ['now', 'quiet']),
    sql`(${notifications.type} <> 'reminder' OR (
      ${notifications.createdAt} > now() - make_interval(days => ${REMINDER_BELL_DAYS})
      AND NOT EXISTS (
        SELECT 1 FROM notifications newer
         WHERE newer.user_id = ${userId}::uuid AND newer.type = 'reminder' AND newer.page_id = ${notifications.pageId}
           AND newer.created_at > ${notifications.createdAt})))`,
  ) as SQL
}

/** An agent acting for a person must not be able to empty that person's bell (as in notificationSettings.ts). */
async function requireSessionUser(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Notifications can only be cleared in the web app')
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null
  return e?.code === '23505' || e?.cause?.code === '23505'
}

const uuidList = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`

/** Current unread count (over visible notifications). */
async function countUnread(userId: string): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .leftJoin(pages, eq(pages.id, notifications.pageId))
    .where(and(inBellCond(userId), eq(notifications.read, '0'), eq(notifications.delivery, 'now')))
  return n
}

export async function registerNotificationRoutes(app: FastifyInstance): Promise<void> {
  // My latest 50 notifications + unread count. Joins pageTitle / actorName. Skips invisible pages.
  app.get('/notifications', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)

    const actor = alias(users, 'actor')
    const rows = await db
      .select({
        id: notifications.id,
        type: notifications.type,
        pageId: notifications.pageId,
        read: notifications.read,
        createdAt: notifications.createdAt,
        pageTitle: pages.title,
        workspaceId: sql<string | null>`coalesce(${notifications.workspaceId}, ${pages.workspaceId})`,
        workspaceName: workspaces.name,
        actorId: notifications.actorId,
        actorName: actor.name,
        via: notifications.viaClient,
        count: notifications.count,
        excerpt: notifications.excerpt,
        anchor: notifications.anchor,
        delivery: notifications.delivery,
        threadId: sql<string | null>`(SELECT tc.thread_id FROM comments tc WHERE tc.id = ${notifications.commentId})`,
        // A section anchor becomes its heading block, as long as the page still has that section;
        // other anchors are block ids already.
        sectionBlock: sql<string | null>`(SELECT pc.block_id FROM page_chunks pc
          WHERE pc.page_id = ${notifications.pageId} AND pc.anchor = ${notifications.anchor} AND pc.block_id IS NOT NULL LIMIT 1)`,
        forAgent: sql<string | null>`CASE
          WHEN ${notifications.connection} ~ '^grant:[0-9a-f-]{36}$' THEN (SELECT oc.name FROM oauth_grants og JOIN oauth_clients oc ON oc.id = og.client_id WHERE og.id = substr(${notifications.connection}, 7)::uuid)
          WHEN ${notifications.connection} ~ '^token:[0-9a-f-]{36}$' THEN (SELECT at.name FROM api_tokens at WHERE at.id = substr(${notifications.connection}, 7)::uuid)
        END`,
        // My own agent asks for my approval: the event has no actor, because nobody is told of what they did
        // (docs/adr/1534-*). My suggestions say that the connection's name is mine (docs/adr/2703-*).
        // A question is always asked by an agent of one's own (docs/adr/3071-*).
        // How a task ended is told without an actor when one's own agent ended it (docs/adr/3220-*).
        ownAgent: sql<boolean>`(${notifications.type} = 'agent_question' OR (${notifications.type} = 'task_ended' AND ${notifications.actorId} IS NULL) OR (${notifications.type} = 'question_answer' AND ${notifications.actorId} = ${user.id}::uuid) OR ${notifications.type} = 'approval_request' AND ${notifications.actorId} IS NULL AND EXISTS (
          SELECT 1 FROM section_suggestions os WHERE os.author_id = ${user.id}::uuid AND os.via = ${notifications.viaClient}))`,
        // docs/adr/2580-*: my agents do not see the workspace I was added to until I include it
        agentsPending: sql<boolean>`(${notifications.type} = 'workspace_added' AND EXISTS (
          SELECT 1 FROM workspace_members apm
           WHERE apm.workspace_id = ${notifications.workspaceId} AND apm.user_id = ${user.id}::uuid AND apm.agents_pending))`,
      })
      .from(notifications)
      .leftJoin(pages, eq(pages.id, notifications.pageId))
      .leftJoin(workspaces, eq(workspaces.id, notifications.workspaceId))
      .leftJoin(actor, eq(actor.id, notifications.actorId))
      .where(inBellCond(user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(50)

    const result: NotificationDTO[] = rows.map((r) => ({
      id: r.id,
      type: r.type as NotificationType,
      pageId: r.pageId,
      pageTitle: r.pageTitle ?? null,
      workspaceId: r.workspaceId ?? null,
      workspaceName: r.workspaceName ?? null,
      actorName: r.actorName ?? null,
      read: r.read === '1',
      createdAt: r.createdAt.toISOString(),
      // Without its person (their account is gone) the name of someone's connection is not shown.
      via: r.actorId || r.ownAgent || !isAgentVia(r.via) ? r.via : null,
      count: r.count,
      excerpt: r.type === 'task_ended' ? null : r.excerpt,
      anchor: r.anchor,
      quiet: r.delivery === 'quiet',
      ...(r.forAgent ? { forAgent: r.forAgent } : {}),
      ...(r.agentsPending ? { agentsPending: true } : {}),
      actorId: r.actorId,
      ...(r.ownAgent ? { ownAgent: true } : {}),
      ...(r.threadId ? { threadId: r.threadId } : {}),
      ...(r.type === 'task_ended' ? { ended: taskEndOf(r.excerpt) ?? undefined } : {}),
      ...blockOf(r.type, r.anchor, r.sectionBlock),
    }))

    const unread = await countUnread(user.id)
    return { notifications: result, unread }
  })

  // Mark read: the given ids, or all when absent (or empty). Mine only.
  app.post('/notifications/read', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const { ids } = markReadSchema.parse(req.body ?? {})

    // A range-limited connection marks only notifications it can see (docs/adr/1200-*), and so does an AI
    // connection some pages are hidden from (docs/adr/2761-*).
    const visibleOnly = currentRange(user.id) || aiCacheKey(user.id) || (await limitsHideAnything(db, user.id))
      ? inArray(
          notifications.id,
          db.select({ id: notifications.id }).from(notifications).leftJoin(pages, eq(pages.id, notifications.pageId)).where(visibleNotifCond(user.id)),
        )
      : undefined
    // A question waits for the person: no agent takes it off their bell, which would also hold back its push (docs/adr/3071-*).
    const mayRead = and(visibleOnly, connectionKey(user) ? ne(notifications.type, 'agent_question') : undefined)
    if (ids && ids.length > 0) {
      await db
        .update(notifications)
        .set({ read: '1' })
        .where(and(eq(notifications.userId, user.id), inArray(notifications.id, ids), mayRead))
      // Opening one comment item reads its thread in the Threads view too (docs/adr/1412-*); "mark all
      // read" does not: the Threads view is the list of what is left to read.
      await db.execute(sql`
        UPDATE thread_follows f SET last_read_at = now(), updated_at = now()
          FROM notifications n JOIN comments c ON c.id = n.comment_id
         WHERE n.user_id = ${user.id} AND n.id = ANY(${`{${ids.join(',')}}`}::uuid[])
           AND n.type IN ('comment', 'comment_reply', 'comment_mention', 'agent_question', 'question_answer')
           AND f.user_id = ${user.id} AND f.thread_id = c.thread_id AND ${aiVisibleOr(sql`c.page_id`, user.id)}
      `)
    } else {
      await db
        .update(notifications)
        .set({ read: '1' })
        .where(and(eq(notifications.userId, user.id), eq(notifications.read, '0'), mayRead))
    }

    // the bell of the person's other tabs and devices (`read`: nothing new came, docs/adr/2653-*)
    broadcastToUser(user.id, { t: 'notifications', read: true })
    const unread = await countUnread(user.id)
    return { unread }
  })

  // The person opened this page (docs/adr/2702-*): what the bell has about the page itself is read. Comment
  // items stay until their thread was on the screen (docs/adr/2653-*). Own rows only, so the page needs no check.
  app.post('/pages/:id/notifications/read', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const pageId = idParam(req.params)
    const rows = await db
      .update(notifications)
      .set({ read: '1' })
      .where(
        and(
          eq(notifications.userId, user.id),
          eq(notifications.pageId, pageId),
          seesOneCond(notifications.pageId, user.id), // says nothing about a page the person does not see
          eq(notifications.read, '0'),
          inArray(notifications.type, [...PAGE_READ_TYPES]),
          or(isNull(notifications.connection), eq(notifications.personToo, true)),
        ),
      )
      .returning({ id: notifications.id })
    if (rows.length) broadcastToUser(user.id, { t: 'notifications', read: true })
    return { read: rows.length, unread: await countUnread(user.id) }
  })

  // Take items out of the bell: the given ones, or everything already read (quiet items count as read:
  // they never had a badge). Mine and shown to me only; other ids change nothing and are not reported.
  // The rows stay, so an agent's inbox keeps what it has not acknowledged and nothing is announced twice.
  app.post('/notifications/clear', { preHandler: requireSessionUser }, async (req): Promise<ClearNotificationsResult> => {
    const user = getUser(req)
    const input = clearNotificationsSchema.parse(req.body)
    const wanted = 'ids' in input
      ? inArray(notifications.id, input.ids)
      : or(eq(notifications.read, '1'), eq(notifications.delivery, 'quiet'))
    const rows = await db.transaction(async (tx) => {
      const found = await tx
        .select({ id: notifications.id, read: notifications.read })
        .from(notifications)
        .leftJoin(pages, eq(pages.id, notifications.pageId))
        .where(and(inBellCond(user.id), wanted))
        .orderBy(notifications.id)
        .for('update', { of: notifications })
      if (found.length) {
        await tx
          .update(notifications)
          .set({ read: '1', delivery: sql`CASE ${notifications.delivery} WHEN 'quiet' THEN 'cleared_quiet' ELSE 'cleared' END` })
          .where(and(eq(notifications.userId, user.id), sql`${notifications.id} = ANY(${uuidList(found.map((r) => r.id))})`))
      }
      return found
    })
    if (rows.length) broadcastToUser(user.id, { t: 'notifications', read: true })
    return {
      cleared: rows.map((r) => r.id),
      wasUnread: rows.filter((r) => r.read === '0').map((r) => r.id),
      unread: await countUnread(user.id),
    }
  })

  // Undo of a clear: back in the bell as they were. An item whose thread or page got a new unread item
  // meanwhile comes back read (one unread item per group, notifications_group_unread_idx).
  app.post('/notifications/restore', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const input = restoreNotificationsSchema.parse(req.body)
    const back = (await db.execute(sql`
      UPDATE notifications SET delivery = CASE delivery WHEN 'cleared_quiet' THEN 'quiet' ELSE 'now' END
       WHERE user_id = ${user.id} AND id = ANY(${uuidList(input.ids)}) AND delivery IN ('cleared', 'cleared_quiet')
      RETURNING id
    `)) as unknown as { id: string }[]
    const restored = new Set(back.map((r) => r.id))
    const unreadIds = (input.unread ?? []).filter((id) => restored.has(id))
    if (unreadIds.length) {
      await db.execute(sql`
        UPDATE notifications n SET read = '0'
          FROM (SELECT DISTINCT ON (coalesce(group_key, id::text)) id FROM notifications
                 WHERE user_id = ${user.id} AND id = ANY(${uuidList(unreadIds)})
                 ORDER BY coalesce(group_key, id::text), created_at DESC) newest
         WHERE n.id = newest.id AND NOT EXISTS (
           SELECT 1 FROM notifications o WHERE o.user_id = n.user_id AND o.group_key = n.group_key AND o.read = '0')
      `).catch((err) => {
        // a new item of the same group arrived in this very moment: the restored one stays read
        if (!isUniqueViolation(err)) throw err
      })
    }
    if (back.length) broadcastToUser(user.id, { t: 'notifications', read: true })
    return { restored: back.length, unread: await countUnread(user.id) }
  })

  await registerNotificationSettingsRoutes(app)
}
