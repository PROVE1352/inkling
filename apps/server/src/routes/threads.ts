import { sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { followThreadSchema, readPageThreadsSchema, THREADS_LIST_MAX, threadsQuerySchema } from '@inkling/shared'
import type { PageThreadsDTO, ReadPageThreadsInput, ThreadFollowDTO, ThreadListDTO, ThreadSummaryDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { broadcastToUser } from '../collab'
import { db } from '../db/index'
import { notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { targetVisibleSql } from '../later'
import { connectionKey } from '../leases'
import { findVisiblePage } from '../pageDto'
import { openQuestions } from '../questions'
import { goneAnchors } from '../threadAnchors'

/**
 * Followed comment threads (docs/adr/1412-*).
 *
 * A follow row is written when someone starts or replies in a thread (unless they turned
 * auto-follow off) or with the follow button; `following = false` remembers an unfollow. The
 * followers are the recipients of `comment_reply` (routes/comments.ts). The Threads view below is
 * computed from `comments` at read time: replies by someone else newer than `last_read_at`.
 */

const excerpt = (s: string | null, max = 200): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** The thread root (id = thread_id) and its page, visible to the caller; 404 otherwise. */
async function visibleThread(threadId: string, userId: string): Promise<{ pageId: string; workspaceId: string }> {
  const [c] = (await db.execute(sql`
    SELECT page_id AS "pageId" FROM comments WHERE id = ${threadId} AND thread_id = id
  `)) as unknown as { pageId: string }[]
  if (!c) throw notFound('NOT_FOUND', 'Thread not found')
  const page = await findVisiblePage(c.pageId, userId)
  if (!page) throw notFound('NOT_FOUND', 'Thread not found')
  await requireMembership(page.workspaceId, userId, { guests: true })
  return { pageId: c.pageId, workspaceId: page.workspaceId }
}

/** An agent leaves the questions that wait for its person unread (docs/adr/3071-*). */
const NOT_QUESTIONS = sql`AND type <> 'agent_question'`

/** Mark a thread read: the Threads view and the bell items of that thread (reply, comment, mention). */
export async function markThreadRead(userId: string, threadId: string, byAgent = false): Promise<number> {
  await db.execute(sql`
    UPDATE thread_follows SET last_read_at = now(), updated_at = now() WHERE user_id = ${userId} AND thread_id = ${threadId}
  `)
  const rows = (await db.execute(sql`
    UPDATE notifications SET read = '1'
     WHERE user_id = ${userId} AND read = '0' ${byAgent ? NOT_QUESTIONS : sql``}
       AND (group_key IN (${`cr:${threadId}`}, ${`c:${threadId}`}, ${`cm:${threadId}`}, ${`aq:${threadId}`})
         OR (type = 'question_answer' AND (connection IS NULL OR person_too) AND comment_id IN (SELECT id FROM comments WHERE thread_id = ${threadId})))
    RETURNING id
  `)) as unknown as { id: string }[]
  if (rows.length) broadcastToUser(userId, { t: 'notifications' })
  return rows.length
}

/** SQL over `notifications n JOIN comments c ON c.id = n.comment_id`: an unread comment item in the person's own bell. */
const unreadBellSql = (userId: string) => sql`
  n.user_id = ${userId} AND n.read = '0' AND n.type IN ('comment', 'comment_reply', 'comment_mention', 'agent_question', 'question_answer')
  AND (n.connection IS NULL OR n.person_too)`

/** Threads of a page the person has something unread in: new replies in a followed one, or a bell item. */
async function unreadThreadsOfPage(userId: string, pageId: string): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT f.thread_id AS id FROM thread_follows f
     WHERE f.user_id = ${userId} AND f.page_id = ${pageId} AND f.following
       AND EXISTS (SELECT 1 FROM comments c WHERE c.thread_id = f.thread_id AND c.id <> f.thread_id
                    AND c.created_at > f.last_read_at AND c.author_id IS DISTINCT FROM ${userId})
    UNION
    SELECT c.thread_id FROM notifications n JOIN comments c ON c.id = n.comment_id
     WHERE ${unreadBellSql(userId)} AND c.page_id = ${pageId}
  `)) as unknown as { id: string }[]
  return rows.map((r) => r.id)
}

/**
 * Threads that were on the screen (docs/adr/2653-*): read up to the last comment that was shown, so a
 * reply that arrived in between stays new. Ids that are not threads of this page change nothing and
 * are not reported. Returns the number of bell items read.
 */
export async function markPageThreadsRead(userId: string, pageId: string, threads: ReadPageThreadsInput['threads'], byAgent = false): Promise<number> {
  const [r] = (await db.execute(sql`
    WITH seen AS (
      SELECT l.thread_id, max(l.created_at) AS upto
        FROM jsonb_to_recordset(${JSON.stringify(threads)}::jsonb) AS x("threadId" uuid, "lastCommentId" uuid)
        JOIN comments l ON l.id = x."lastCommentId" AND l.thread_id = x."threadId" AND l.page_id = ${pageId}
       GROUP BY l.thread_id
    ), followed AS (
      UPDATE thread_follows f SET last_read_at = s.upto, updated_at = now() FROM seen s
       WHERE f.user_id = ${userId} AND f.thread_id = s.thread_id AND f.last_read_at < s.upto
      RETURNING 1
    ), bell AS (
      UPDATE notifications SET read = '1'
       WHERE id IN (SELECT n.id FROM notifications n JOIN comments c ON c.id = n.comment_id JOIN seen s ON s.thread_id = c.thread_id
                     WHERE ${unreadBellSql(userId)} AND c.created_at <= s.upto) ${byAgent ? NOT_QUESTIONS : sql``}
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM followed)::int AS followed, (SELECT count(*) FROM bell)::int AS bell
  `)) as unknown as { followed: number; bell: number }[]
  // every tab and device of this person: the bell and the Threads badge go down. `read`: nothing new came, so
  // the workspace list and Later are not asked again (AppLayout)
  if (r.followed + r.bell > 0) broadcastToUser(userId, { t: 'notifications', read: true })
  return r.bell
}

export async function readThreads(userId: string, workspaceId: string, all: boolean, /** listed elsewhere */ skip: string[] = []): Promise<ThreadListDTO> {
  const rows = (await db.execute(sql`
    WITH f AS (
      SELECT thread_id, last_read_at FROM thread_follows
       WHERE user_id = ${userId} AND workspace_id = ${workspaceId} AND following
         ${skip.length ? sql`AND NOT (thread_id = ANY(${`{${skip.join(',')}}`}::uuid[]))` : sql``}
    ), s AS (
      SELECT f.thread_id, f.last_read_at,
             count(*) FILTER (WHERE c.id <> f.thread_id)::int AS replies,
             count(*) FILTER (WHERE c.id <> f.thread_id AND c.created_at > f.last_read_at
                               AND c.author_id IS DISTINCT FROM ${userId})::int AS "newReplies",
             max(c.created_at) AS "lastActivityAt"
        FROM f JOIN comments c ON c.thread_id = f.thread_id
       GROUP BY f.thread_id, f.last_read_at
    ), v AS (
      SELECT s.*, r.page_id, r.block_id, r.created_at AS "rootAt", r.resolved, r.body AS root_body, r.author_id AS root_author_id,
             p.title, p.workspace_id
        FROM s
        JOIN comments r ON r.id = s.thread_id
        JOIN pages p ON p.id = r.page_id
       WHERE ${targetVisibleSql(userId)}
         ${all ? sql`` : sql`AND s."newReplies" > 0`}
    )
    SELECT v.thread_id AS "threadId", v.page_id AS "pageId", v.workspace_id AS "workspaceId", v.title AS "pageTitle",
           v.block_id AS "blockId", v."rootAt", v.resolved, ra.name AS "rootAuthor", left(v.root_body, 400) AS "rootBody",
           v."newReplies", v.replies, v."lastActivityAt", v.last_read_at AS "lastReadAt",
           lr.body AS "lastBody", lr.created_at AS "lastAt", lr.name AS "lastAuthor",
           count(*) FILTER (WHERE v."newReplies" > 0) OVER () AS unread
      FROM v
      LEFT JOIN users ra ON ra.id = v.root_author_id
      LEFT JOIN LATERAL (
        SELECT left(c.body, 400) AS body, c.created_at, u.name FROM comments c LEFT JOIN users u ON u.id = c.author_id
         WHERE c.thread_id = v.thread_id AND c.id <> v.thread_id
         ORDER BY c.created_at DESC LIMIT 1
      ) lr ON true
     ORDER BY v."lastActivityAt" DESC, v.thread_id
     LIMIT ${THREADS_LIST_MAX}
  `)) as unknown as {
    threadId: string
    pageId: string
    workspaceId: string
    pageTitle: string | null
    blockId: string
    rootAt: Date | string
    resolved: '0' | '1'
    rootAuthor: string | null
    rootBody: string | null
    newReplies: number
    replies: number
    lastActivityAt: Date | string
    lastReadAt: Date | string
    lastBody: string | null
    lastAt: Date | string | null
    lastAuthor: string | null
    unread: string | number
  }[]
  const gone = await goneAnchors(rows)
  const threads: ThreadSummaryDTO[] = rows.map((r) => ({
    threadId: r.threadId,
    pageId: r.pageId,
    workspaceId: r.workspaceId,
    pageTitle: r.pageTitle ?? '',
    blockId: r.blockId,
    anchorGone: gone.has(r.threadId),
    resolved: r.resolved === '1',
    rootAuthor: r.rootAuthor,
    rootExcerpt: excerpt(r.rootBody),
    newReplies: Number(r.newReplies),
    replies: Number(r.replies),
    lastReply: r.lastAt ? { author: r.lastAuthor, excerpt: excerpt(r.lastBody), createdAt: new Date(r.lastAt).toISOString() } : null,
    lastActivityAt: new Date(r.lastActivityAt).toISOString(),
    lastReadAt: new Date(r.lastReadAt).toISOString(),
  }))
  return { threads, unread: rows.length ? Number(rows[0].unread) : 0 }
}

async function followState(userId: string, threadId: string): Promise<ThreadFollowDTO> {
  const [r] = (await db.execute(sql`
    SELECT following, source FROM thread_follows WHERE user_id = ${userId} AND thread_id = ${threadId}
  `)) as unknown as { following: boolean; source: 'auto' | 'manual' }[]
  return { threadId, following: r?.following ?? false, source: r?.source ?? null }
}

export async function registerThreadRoutes(app: FastifyInstance): Promise<void> {
  // The Threads view: followed threads with new replies (or all followed threads with all=1), newest activity first.
  app.get('/threads', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const q = threadsQuerySchema.parse(req.query)
    await requireMembership(q.workspaceId, user.id, { guests: true })
    // questions of agents that wait for me come first and are not repeated below (docs/adr/3074-*)
    const questions = await openQuestions(user.id, q.workspaceId)
    const list = await readThreads(user.id, q.workspaceId, q.all, questions.map((x) => x.threadId))
    return questions.length ? { ...list, unread: list.unread + questions.length, questions } : list
  })

  // My follow rows on one page and its threads with something unread (the comment panel).
  app.get('/pages/:id/thread-follows', { preHandler: requireUser }, async (req): Promise<PageThreadsDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id, { guests: true })
    const [rows, unread] = await Promise.all([
      db.execute(sql`
        SELECT thread_id AS "threadId", following, source FROM thread_follows WHERE user_id = ${user.id} AND page_id = ${id}
      `) as unknown as Promise<ThreadFollowDTO[]>,
      unreadThreadsOfPage(user.id, id),
    ])
    return { follows: rows, unread }
  })

  // Threads seen in the comment panel or an opened row of the Threads view: one request for all of them.
  app.post('/pages/:id/threads/read', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const { threads } = readPageThreadsSchema.parse(req.body)
    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id, { guests: true })
    return { ok: true, notificationsRead: await markPageThreadsRead(user.id, id, threads, !!connectionKey(user)) }
  })

  app.get('/threads/:id/follow', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await visibleThread(id, user.id)
    return followState(user.id, id)
  })

  // Follow / unfollow. Following by hand starts "read" now: earlier replies are not listed as new.
  app.put('/threads/:id/follow', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const b = followThreadSchema.parse(req.body)
    const t = await visibleThread(id, user.id)
    await db.execute(sql`
      INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, following, source, last_read_at)
      VALUES (${user.id}, ${id}, ${t.pageId}, ${t.workspaceId}, ${b.following}, 'manual', now())
      ON CONFLICT (user_id, thread_id) DO UPDATE SET
        following = EXCLUDED.following,
        source = CASE WHEN thread_follows.following = EXCLUDED.following THEN thread_follows.source ELSE 'manual' END,
        last_read_at = CASE WHEN NOT thread_follows.following AND EXCLUDED.following THEN now() ELSE thread_follows.last_read_at END,
        updated_at = now()
    `)
    return followState(user.id, id)
  })

  // "Mark read" in the Threads view: read up to now, bell items of the thread too.
  app.post('/threads/:id/read', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await visibleThread(id, user.id)
    const notifications = await markThreadRead(user.id, id, !!connectionKey(user))
    return { ok: true, notificationsRead: notifications }
  })
}
