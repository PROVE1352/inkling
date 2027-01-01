import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { QUESTIONS_DAY_MAX, QUESTIONS_OPEN_MAX, setQuestionsSchema } from '@inkling/shared'
import type { OpenQuestionDTO, QuestionDTO, QuestionSettingsDTO, WorkspaceAccessRole } from '@inkling/shared'
import { demotionIn } from './agentTaint'
import { getUser, requireUser } from './auth'
import type { AuthUser } from './auth'
import { broadcastToUser } from './collab'
import { db } from './db/index'
import { AppError, badRequest, forbidden, notFound } from './errors'
import { targetVisibleSql } from './later'
import { connectionKey } from './leases'
import { looksLike, plainLine } from './notify/plainText'
import type { Exec } from './outbox'
import { seesPageSql } from './sight'
import { connectionLiveSql, connectionsOutsidePage } from './teamAgents'

/**
 * Questions of agents (docs/adr/3070-* .. 3074-*). An agent connection that cannot decide something starts a comment
 * thread for its own person: with `options`, or by naming them. The person gets a bell item and a push, answers with a
 * button or in words, and the answer goes to the inbox of the connection that asked.
 *
 * An answer is a comment and nothing else. Nothing here reads what a question or an option says, and no route takes
 * an answer as a permission: a person who picks "yes, publish it" has written "yes, publish it" in a thread.
 *
 * The comment, its question row and its events are written by routes/comments.ts in one statement; this file holds
 * who may ask, who may answer, and the reads.
 */

// ---------------------------------------------------------------------------
// Asking
// ---------------------------------------------------------------------------

export interface Ask {
  userId: string
  connection: string
  client: string | null
  options: string[]
  /** Members the question names besides the person asked. */
  others: string[]
}

/** The options as they are stored and shown: one visible line each, no two alike. */
export function cleanOptions(raw: string[]): string[] {
  const out = raw.map(plainLine)
  const seen = out.map(looksLike)
  if (seen.some((o) => !o)) throw badRequest('An option has no visible text')
  if (new Set(seen).size !== out.length) throw badRequest('Two options are the same')
  return out
}

/** Name of the asking app or token. */
export async function clientNameOf(user: Pick<AuthUser, 'via' | 'tokenId'>): Promise<string | null> {
  if (user.via) return plainLine(user.via) || null
  if (!user.tokenId) return null
  const [r] = (await db.execute(sql`SELECT name FROM api_tokens WHERE id = ${user.tokenId}`)) as unknown as { name: string }[]
  return plainLine(r?.name ?? '') || null
}

/** Why this connection cannot ask here at all, or null. The limits are `askLimit`. */
export async function askRefusal(key: string, userId: string, workspaceId: string): Promise<string | null> {
  if (await demotionIn(workspaceId)) return 'this connection recently read content flagged as a possible prompt injection, so it may not ask people for now'
  const [s] = (await db.execute(sql`
    SELECT 1 FROM user_notification_settings WHERE user_id = ${userId} AND ${key} = ANY(questions_off)
  `)) as unknown as unknown[]
  return s ? 'the person turned off questions from this connection (Settings > Connections)' : null
}

/** One ask at a time per connection, until the end of the transaction: two at once would both be the fifth. */
export async function lockAsking(tx: Exec, key: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`question:${key}`}, 0))`)
}

/**
 * The limit this connection has reached, or null (after `lockAsking`). A question on a page its person no longer sees
 * cannot be answered by them, so it does not count as waiting.
 */
export async function askLimit(tx: Exec, key: string, userId: string): Promise<string | null> {
  const [r] = (await tx.execute(sql`
    SELECT count(*) FILTER (WHERE q.answer_id IS NULL AND c.resolved = '0' AND p.deleted_at IS NULL
             AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = p.workspace_id AND m.user_id = q.user_id)
             AND ${targetVisibleSql(userId)})::int AS open,
           count(*) FILTER (WHERE q.created_at > now() - interval '24 hours')::int AS day
      FROM comment_questions q
      LEFT JOIN comments c ON c.id = q.thread_id
      LEFT JOIN pages p ON p.id = c.page_id
     WHERE q.connection = ${key} AND (q.answer_id IS NULL OR q.created_at > now() - interval '24 hours')
  `)) as unknown as { open: number; day: number }[]
  if (r.open >= QUESTIONS_OPEN_MAX) return `${QUESTIONS_OPEN_MAX} questions of this connection still wait for an answer`
  if (r.day >= QUESTIONS_DAY_MAX) return `this connection asked ${QUESTIONS_DAY_MAX} questions in 24 hours`
  return null
}

const INSTEAD = 'Nothing was posted. Ask in your own answer to the person, or post it without options'

export const cannotAsk = (why: string) => new AppError(403, 'QUESTION_NOT_ALLOWED', `Not asked: ${why}. ${INSTEAD}`)
export const askLimitError = (why: string) => new AppError(409, 'QUESTION_LIMIT', `Not asked: ${why}. ${INSTEAD}`)

// ---------------------------------------------------------------------------
// Answering
// ---------------------------------------------------------------------------

export interface ThreadQuestion {
  /** The person asked. */
  userId: string
  connection: string
  options: string[]
  others: string[]
  answered: boolean
}

export async function questionOfThread(threadId: string, exec: Exec = db): Promise<ThreadQuestion | null> {
  const [r] = (await exec.execute(sql`
    SELECT user_id AS "userId", connection, options, others, answer_id IS NOT NULL AS answered
      FROM comment_questions WHERE thread_id = ${threadId}
  `)) as unknown as ThreadQuestion[]
  return r ?? null
}

/**
 * The question of a thread, held until the end of the transaction: an answer, and the deletion of the thread, take
 * turns. Null when the thread is gone.
 */
export async function lockQuestion(tx: Exec, threadId: string): Promise<{ answered: boolean; closed: boolean } | null> {
  const [r] = (await tx.execute(sql`
    SELECT q.answer_id IS NOT NULL AS answered, r.resolved <> '0' AS closed
      FROM comment_questions q JOIN comments r ON r.id = q.thread_id
     WHERE q.thread_id = ${threadId}
       FOR UPDATE OF q FOR SHARE OF r
  `)) as unknown as { answered: boolean; closed: boolean }[]
  return r ?? null
}

/**
 * Is a reply of this reader the answer? The person asked, and members the question names: in the browser only, so
 * that no agent answers for a person, not even the person's own.
 */
export function mayAnswer(q: Pick<ThreadQuestion, 'userId' | 'others'>, user: AuthUser, role: WorkspaceAccessRole | null): boolean {
  return !connectionKey(user) && role !== 'guest' && (q.userId === user.id || q.others.includes(user.id))
}

export const alreadyAnswered = () => new AppError(409, 'QUESTION_ANSWERED', 'This question was answered in the meantime. Write a reply to add something')

export const questionClosed = () => new AppError(409, 'QUESTION_CLOSED', 'This question was closed. Write a reply to add something')

/** Where an answer goes: the connection that asked while it is live here and reaches the page, else null (its person). */
export async function answerTarget(q: Pick<ThreadQuestion, 'connection'>, workspaceId: string, pageId: string): Promise<string | null> {
  const [r] = (await db.execute(sql`SELECT ${connectionLiveSql(sql`${q.connection}::text`, sql`${workspaceId}::uuid`)} AS live`)) as unknown as { live: boolean }[]
  if (!r?.live) return null
  return (await connectionsOutsidePage([q.connection], pageId)).size ? null : q.connection
}

/** The question's bell items are done with: answered or closed. Returns whose. */
export async function readQuestionItems(threadId: string): Promise<void> {
  const rows = (await db.execute(sql`
    UPDATE notifications SET read = '1' WHERE type = 'agent_question' AND read = '0' AND comment_id = ${threadId} AND group_key = ${`aq:${threadId}`}
       AND user_id = (SELECT user_id FROM comment_questions WHERE thread_id = ${threadId})
    RETURNING user_id AS "userId"
  `)) as unknown as { userId: string }[]
  for (const r of rows) broadcastToUser(r.userId, { t: 'notifications', read: true })
}

/**
 * What an agent may do to a comment of a question's thread. Its comments carry its person's id, so the author checks
 * of the comment routes do not tell them apart: without this an agent could rewrite the person's answer, take it
 * away, or close another agent's question before the person saw it.
 */
export async function assertAgentMayChange(user: AuthUser, c: { id: string; threadId: string }, what: 'edit' | 'resolve' | 'reopen' | 'delete', exec: Exec = db): Promise<void> {
  const key = connectionKey(user)
  if (!key) return
  const q = await questionOfThread(c.threadId, exec)
  if (!q) return
  const own = q.connection === key
  if (what === 'resolve' ? own || q.answered : what === 'delete' ? own && !q.answered && c.id === c.threadId : false) return
  throw new AppError(
    403,
    'QUESTION_THREAD',
    what === 'resolve'
      ? 'Another agent asked this and it is not answered yet; only that agent or a person closes it'
      : what === 'reopen'
        ? 'An agent does not reopen a question; start a new thread to ask again'
        : 'Agents do not change the comments of a question; reply instead',
  )
}

/**
 * A question that comes with the example of a trial account (docs/adr/3260-*): the rows of a real one, in one statement, with the connection that marks
 * an example. Nobody is notified of it, and no connection gets the answer. The caller made the page a moment ago, for this person.
 */
export async function seedExampleQuestion(a: { userId: string; pageId: string; blockId: string; connection: string; client: string; body: string; options: string[] }): Promise<string> {
  const id = randomUUID()
  await db.execute(sql`
    WITH written AS (
      INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body, via_client)
      VALUES (${id}, ${a.pageId}, ${a.blockId}, ${id}, ${a.userId}, ${a.body}, ${a.client}) RETURNING id)
    INSERT INTO comment_questions (thread_id, user_id, connection, client, options, others)
    SELECT id, ${a.userId}, ${a.connection}, ${a.client}, ${JSON.stringify(cleanOptions(a.options))}::jsonb, '{}'::uuid[] FROM written
  `)
  return id
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The questions of one page's threads as `user` sees them, by thread. The caller checked the page. */
export async function questionsOnPage(pageId: string, user: AuthUser, role: WorkspaceAccessRole): Promise<Map<string, QuestionDTO>> {
  const rows = (await db.execute(sql`
    SELECT q.thread_id AS "threadId", q.user_id AS "userId", q.others, q.options, q.client, q.answer_id AS "answerId", q.choice, u.name AS "byName"
      FROM comment_questions q JOIN comments r ON r.id = q.thread_id LEFT JOIN comments a ON a.id = q.answer_id LEFT JOIN users u ON u.id = a.author_id
     WHERE r.page_id = ${pageId}
  `)) as unknown as { threadId: string; userId: string; others: string[]; options: string[]; client: string | null; answerId: string | null; choice: number | null; byName: string | null }[]
  return new Map(
    rows.map((r) => [
      r.threadId,
      {
        options: r.options,
        client: r.client,
        answer: r.answerId ? { commentId: r.answerId, option: r.choice, byName: r.byName } : null,
        mayAnswer: mayAnswer(r, user, role),
      },
    ]),
  )
}

const OPEN_LISTED = 50

/** Questions waiting for `userId` in a workspace, oldest first; pages they cannot see are left out. */
export async function openQuestions(userId: string, workspaceId: string): Promise<OpenQuestionDTO[]> {
  const rows = (await db.execute(sql`
    SELECT q.thread_id AS "threadId", p.id AS "pageId", p.title AS "pageTitle", r.block_id AS "blockId", left(r.body, 4000) AS text,
           q.options, q.client, CASE WHEN q.user_id <> ${userId}::uuid THEN u.name END AS "ofOther", q.created_at AS "createdAt"
      FROM comment_questions q
      JOIN comments r ON r.id = q.thread_id
      JOIN pages p ON p.id = r.page_id
      LEFT JOIN users u ON u.id = q.user_id
     WHERE q.answer_id IS NULL AND r.resolved = '0' AND p.workspace_id = ${workspaceId}
       AND (q.user_id = ${userId}::uuid OR q.others @> ARRAY[${userId}::uuid])
       AND EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = p.workspace_id AND m.user_id = ${userId}::uuid)
       AND ${targetVisibleSql(userId)}
     ORDER BY q.created_at, q.id
     LIMIT ${OPEN_LISTED}
  `)) as unknown as (Omit<OpenQuestionDTO, 'createdAt'> & { createdAt: Date | string })[]
  return rows.map((r) => ({ ...r, pageTitle: r.pageTitle ?? '', createdAt: new Date(r.createdAt).toISOString() }))
}

/** How many questions wait on each of these pages. The caller already decided that the reader sees the pages. */
export async function openQuestionCounts(pageIds: string[]): Promise<Map<string, number>> {
  if (!pageIds.length) return new Map()
  const rows = (await db.execute(sql`
    SELECT c.page_id AS id, count(*)::int AS n FROM comment_questions q JOIN comments c ON c.id = q.thread_id
     WHERE q.answer_id IS NULL AND c.resolved = '0' AND c.page_id = ANY(${`{${pageIds.join(',')}}`}::uuid[])
     GROUP BY c.page_id
  `)) as unknown as { id: string; n: number }[]
  return new Map(rows.map((r) => [r.id, r.n]))
}

/** Changes when a question on a row of this database the reader sees is asked, answered or closed (part of the rows' ETag). */
export async function openQuestionsMark(collectionId: string, userId: string): Promise<string> {
  const [r] = (await db.execute(sql`
    SELECT coalesce(string_agg(q.id::text, ',' ORDER BY q.id), '') AS v
      FROM comment_questions q JOIN comments c ON c.id = q.thread_id JOIN pages p ON p.id = c.page_id
     WHERE q.answer_id IS NULL AND c.resolved = '0' AND p.parent_id = ${collectionId} AND ${seesPageSql(sql`p`, userId)}
  `)) as unknown as { v: string }[]
  return r?.v ?? ''
}

/** Housekeeping: questions whose thread was deleted, once the daily limit no longer counts them. */
export async function pruneQuestions(): Promise<void> {
  await db.execute(sql`DELETE FROM comment_questions WHERE thread_id IS NULL AND created_at < now() - interval '2 days'`)
}

// ---------------------------------------------------------------------------
// Off switch per connection (browser only: an agent must not turn itself on again)
// ---------------------------------------------------------------------------

async function requireSessionUser(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Only a person can change this, in the web app')
}

/** SQL: the live keys of a person's connections. */
const ownKeysSql = (userId: string) => sql`(
  SELECT 'grant:' || id AS key FROM oauth_grants WHERE user_id = ${userId}::uuid
  UNION ALL SELECT 'token:' || id FROM api_tokens WHERE user_id = ${userId}::uuid)`

export function registerQuestionRoutes(app: FastifyInstance): void {
  app.get('/connections/questions', { preHandler: requireSessionUser }, async (req): Promise<QuestionSettingsDTO> => {
    const [r] = (await db.execute(sql`SELECT questions_off AS off FROM user_notification_settings WHERE user_id = ${getUser(req).id}`)) as unknown as { off: string[] }[]
    return { off: r?.off ?? [] }
  })

  app.put('/connections/questions', { preHandler: requireSessionUser }, async (req): Promise<QuestionSettingsDTO> => {
    const user = getUser(req)
    const b = setQuestionsSchema.parse(req.body)
    const key = b.connection.toLowerCase()
    const [mine] = (await db.execute(sql`SELECT 1 FROM ${ownKeysSql(user.id)} k WHERE k.key = ${key}`)) as unknown as unknown[]
    if (!mine) throw notFound()
    // keys of connections that are gone leave with the next change
    const [r] = (await db.execute(sql`
      INSERT INTO user_notification_settings AS s (user_id, questions_off) VALUES (${user.id}, ${b.on ? sql`'{}'::text[]` : sql`ARRAY[${key}::text]`})
      ON CONFLICT (user_id) DO UPDATE SET updated_at = now(), questions_off = ARRAY(
        SELECT k.key FROM ${ownKeysSql(user.id)} k
         WHERE CASE WHEN k.key = ${key} THEN ${!b.on}::boolean ELSE k.key = ANY(s.questions_off) END ORDER BY 1)
      RETURNING questions_off AS off
    `)) as unknown as { off: string[] }[]
    return { off: r.off }
  })
}
