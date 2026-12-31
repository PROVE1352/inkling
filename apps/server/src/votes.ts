/**
 * Votes (docs/adr/2900-* .. 2904-*): the property type whose cells say who chose the row.
 *
 *   PUT /pages/:id/votes/:fieldId   { voted, anonymous } — the signed-in person's own vote on a row, nobody else's
 *
 * This route is the only writer of `row_votes`, and only a browser session reaches it (SESSION_ONLY in
 * tokenPolicy.ts). The counts, the reader's own vote and the names are read in
 * voteRead.ts. A vote is not an edit of the row: no
 * updated_at, change feed, notification, webhook or automation.
 */
import type { FastifyInstance } from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { voteSchema, votesAllowed } from '@inkling/shared'
import type { CollectionField, VoteDTO } from '@inkling/shared'
import { gateWrite } from './aclVersion'
import { isAiRequest } from './aiScope'
import { assertAgentAllowed } from './agentAccess'
import { getUser, requireUser } from './auth'
import { broadcastToUser } from './collab'
import { OPEN_MS } from './liveRows'
import { db, retryOnDeadlock } from './db/index'
import { collections, rowVotes } from './db/schema'
import { assertPageCommentable, assertPageEditable, CAP_COMMENT } from './editLock'
import { AppError, badRequest, forbidden, notFound } from './errors'
import { idParam, requireMembershipAcl } from './helpers'
import { findVisiblePage } from './pageDto'
import { SESSION_ONLY_MESSAGE } from './tokenPolicy'
import { bumpVoteEpoch } from './versions'
import { texts, uuids, votesFields } from './voteRead'
import { seesPageSql } from './sight'

type Exec = Pick<typeof db, 'execute'>

/**
 * After the property list of a database is decided, in the transaction that stores it (it holds the
 * collections row FOR UPDATE, so no vote comes in between). Where names are hidden every vote there is
 * becomes a hidden one, and a property with hidden votes keeps hiding (docs/adr/2902-*). A connection never turns
 * names on for a property that is there: whether that is refused would tell of votes on rows hidden from it (docs/adr/2761-*).
 */
export async function settleHiddenVotes(tx: Exec, collectionId: string, fields: CollectionField[], before: CollectionField[]): Promise<void> {
  const list = votesFields(fields)
  if (!list.length) return
  const named = list.filter((f) => !f.votes?.anonymous)
  if (isAiRequest()) {
    const was = new Map(before.map((f) => [f.id, f]))
    const shows = named.find((f) => was.has(f.id) && (was.get(f.id)!.type !== 'votes' || was.get(f.id)!.votes?.anonymous))
    if (shows) {
      throw new AppError(409, 'VOTES_HIDDEN', `"${shows.name}": only a person can let this vote show names, in the web app. Send it with votes.anonymous: true`, undefined, { fieldId: shows.id })
    }
  }
  if (named.length) {
    const [hit] = (await tx.execute(sql`
      SELECT field_id AS id FROM row_votes WHERE collection_id = ${collectionId}::uuid AND field_id = ANY(${texts(named.map((f) => f.id))}) AND hidden LIMIT 1
    `)) as unknown as { id: string }[]
    if (hit) {
      const name = named.find((f) => f.id === hit.id)?.name ?? ''
      throw new AppError(409, 'VOTES_HIDDEN', `"${name}": people voted while names were hidden, so names stay hidden`, undefined, { fieldId: hit.id })
    }
  }
  const hiding = list.filter((f) => f.votes?.anonymous).map((f) => f.id)
  if (hiding.length) {
    await tx.execute(sql`UPDATE row_votes SET hidden = true WHERE collection_id = ${collectionId}::uuid AND field_id = ANY(${texts(hiding)}) AND NOT hidden`)
  }
}

/** A copy of a database starts without votes, so its votes are open (docs/adr/2900-*). */
export function openVotes(fields: CollectionField[]): CollectionField[] {
  return fields.map((f) => {
    if (f.type !== 'votes' || !f.votes?.closed) return f
    const { closed: _closed, ...votes } = f.votes
    return { ...f, votes }
  })
}

// ---------------------------------------------------------------------------
// who has the database open (docs/adr/2904-*)
// ---------------------------------------------------------------------------


/**
 * Votes close together are one message: half a second, more in a long database, since each message makes every open
 * screen read all its rows again (2,000 rows are about 75 ms and 1.4 MB): 1 ms a row, at most 5 s.
 */
const noticeAfter = (rows: number) => Math.min(5000, Math.max(500, rows))
const sizes = new Map<string, number>()
const watchers = new Map<string, Map<string, number>>()
const pending = new Map<string, NodeJS.Timeout>()

/** `userId` was just shown this database (or a row of it), after every check of the route that answers. */
export function watchVotes(collectionId: string, userId: string, fields: CollectionField[] | null, now = Date.now(), rows?: number): void {
  // null = a 304: whoever was watching goes on
  if (fields ? !votesFields(fields).length : !watchers.has(collectionId)) return
  let who = watchers.get(collectionId)
  if (!who && watchers.size >= 1000) forgetWatchers(now)
  if (!who) watchers.set(collectionId, (who = new Map()))
  // a screen that is told of changes asks rarely (docs/adr/3183-*)
  who.set(userId, now + OPEN_MS)
  if (rows !== undefined) sizes.set(collectionId, rows)
}

function forgetWatchers(now: number): void {
  for (const [id, who] of watchers) {
    for (const [user, until] of who) if (until <= now) who.delete(user)
    if (!who.size) {
      watchers.delete(id)
      sizes.delete(id)
    }
  }
}

/** The people to tell about a vote in this database: not those whose screens stopped asking. */
export function votesWatchedBy(collectionId: string, now = Date.now()): string[] {
  forgetWatchers(now)
  return [...(watchers.get(collectionId)?.keys() ?? [])]
}

/** Of those, who may still see it: a guest it was taken back from hears no more of it, nor someone who left. */
export async function votesHeardBy(collectionId: string): Promise<string[]> {
  const who = votesWatchedBy(collectionId)
  if (!who.length) return []
  const rows = (await db.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, workspace_id, scope, created_by, 0 AS depth FROM pages WHERE id = ${collectionId}::uuid AND deleted_at IS NULL
      UNION ALL
      SELECT p.id, p.parent_id, p.workspace_id, p.scope, p.created_by, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.depth < 100
    )
    SELECT w.id FROM unnest(${uuids(who)}) AS w(id) JOIN up AS c ON c.depth = 0
     WHERE ${seesPageSql(sql`c`, sql`w.id`)}
       AND (EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = c.workspace_id AND m.user_id = w.id)
         OR EXISTS (SELECT 1 FROM page_grants g JOIN up ON up.id = g.page_id WHERE g.user_id = w.id))
  `)) as unknown as { id: string }[]
  const may = new Set(rows.map((r) => r.id))
  for (const id of who) if (!may.has(id)) watchers.get(collectionId)?.delete(id)
  return who.filter((id) => may.has(id))
}

/** It names the database and nothing else. */
function noticeVotes(collectionId: string): void {
  if (pending.has(collectionId)) return
  const timer = setTimeout(() => {
    pending.delete(collectionId)
    void votesHeardBy(collectionId)
      .then((who) => who.forEach((userId) => broadcastToUser(userId, { t: 'votes', id: collectionId })))
      .catch((err) => console.error('[inkling] vote notice failed', err))
  }, noticeAfter(sizes.get(collectionId) ?? 0))
  timer.unref()
  pending.set(collectionId, timer)
}

// ---------------------------------------------------------------------------
// the vote
// ---------------------------------------------------------------------------

/** One person's presses, in all databases together: a long list of topics can be gone through quickly. */
const VOTES_PER_MINUTE = 120

export function registerVoteRoutes(app: FastifyInstance): void {
  app.put('/pages/:id/votes/:fieldId', { preHandler: requireUser, config: { rateLimit: { max: VOTES_PER_MINUTE, timeWindow: '1 minute' } } }, async (req): Promise<VoteDTO> => {
    // SESSION_ONLY refuses tokens in requireUser already; said here too, next to what it protects
    if (req.authVia !== 'cookie') throw forbidden(SESSION_ONLY_MESSAGE)
    const user = getUser(req)
    const id = idParam(req.params)
    const { fieldId } = req.params as { fieldId: string }
    const { voted, anonymous: seenHidden } = voteSchema.parse(req.body)

    const row = await findVisiblePage(id, user.id)
    if (!row) throw notFound()
    // members only (docs/adr/2901-*): guests are refused here
    const { role, acl } = await requireMembershipAcl(row.workspaceId, user.id)
    const parent = row.parentId ? await findVisiblePage(row.parentId, user.id) : null
    if (!parent || parent.kind !== 'collection') throw badRequest('This page is not a row of a collection')
    await assertPageCommentable(id, user.id, role, acl)
    const collectionId = parent.id

    const answer = await retryOnDeadlock(() =>
      db.transaction(async (tx) => {
        const gate = await gateWrite(tx, row.workspaceId, user.id)
        if (!gate.role) throw forbidden()
        if (gate.acl.version !== acl.version || gate.role !== role) {
          await assertAgentAllowed(row.workspaceId, gate.acl.version, tx)
          await assertPageEditable(id, user.id, { role: gate.role, acl: gate.acl, exec: tx, bit: CAP_COMMENT })
        }
        // Saving the properties takes this row FOR UPDATE: the settings read here hold until the commit.
        const [col] = await tx.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, collectionId)).for('share')
        const field = ((col?.fields ?? []) as CollectionField[]).find((f) => f.id === fieldId && f.type === 'votes')
        if (!field) throw notFound('NOT_FOUND', 'No such votes property')
        if (field.votes?.closed) throw new AppError(409, 'VOTES_CLOSED', 'This vote is closed')
        if (voted && seenHidden && !field.votes?.anonymous) {
          throw new AppError(409, 'VOTES_SHOWN', 'This vote shows names now. Press again to vote with your name')
        }
        // one person's votes in this property one after the other; other people's do not wait
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`votes:${collectionId}:${fieldId}:${user.id}`}, 0))`)
        // still a live row of this database (it may have gone to the trash or moved meanwhile)
        const [live] = (await tx.execute(sql`
          SELECT 1 AS ok FROM pages WHERE id = ${id}::uuid AND parent_id = ${collectionId}::uuid AND deleted_at IS NULL FOR KEY SHARE
        `)) as unknown as { ok: number }[]
        if (!live) throw notFound()

        // everything of mine cast in this database: also on rows in the trash or moved elsewhere, which may come back
        const mine = (await tx.execute(sql`
          SELECT v.page_id AS "pageId", (p.deleted_at IS NULL AND p.parent_id = v.collection_id) AS live
            FROM row_votes v JOIN pages p ON p.id = v.page_id
           WHERE v.collection_id = ${collectionId}::uuid AND v.field_id = ${fieldId} AND v.user_id = ${user.id}::uuid
           ORDER BY v.created_at, v.id
        `)) as unknown as { pageId: string; live: boolean }[]
        const has = mine.some((v) => v.pageId === id)
        let used = mine.filter((v) => v.live).length
        let movedFrom: string[] = []
        if (voted && !has) {
          const allowed = votesAllowed(field)
          if (field.votes?.single) {
            movedFrom = mine.filter((v) => v.live).map((v) => v.pageId)
            used = 0
          } else if (allowed !== null && used >= allowed) {
            throw new AppError(409, 'VOTES_LIMIT', `You have used all ${allowed} of your votes`, undefined, { used, max: allowed })
          }
          // a vote on a row that is away gives way, oldest first: the row's return must not go over the limit
          const away = mine.filter((v) => !v.live)
          const over = allowed === null ? 0 : Math.max(0, used + away.length + 1 - allowed)
          const gone = [...movedFrom, ...away.slice(0, over).map((v) => v.pageId)]
          if (gone.length) {
            await tx.execute(sql`
              DELETE FROM row_votes
               WHERE collection_id = ${collectionId}::uuid AND field_id = ${fieldId} AND user_id = ${user.id}::uuid AND page_id = ANY(${uuids(gone)})
            `)
          }
          await tx.insert(rowVotes).values({ pageId: id, collectionId, fieldId, userId: user.id, hidden: !!field.votes?.anonymous })
          used++
        } else if (!voted && has) {
          await tx
            .delete(rowVotes)
            .where(and(eq(rowVotes.pageId, id), eq(rowVotes.collectionId, collectionId), eq(rowVotes.fieldId, fieldId), eq(rowVotes.userId, user.id)))
          used--
        }
        const [{ n }] = (await tx.execute(sql`SELECT count(*)::int AS n FROM row_votes WHERE page_id = ${id}::uuid AND collection_id = ${collectionId}::uuid AND field_id = ${fieldId}`)) as unknown as { n: number }[]
        return { changed: voted !== has, dto: { count: n, voted, used, max: votesAllowed(field), ...(movedFrom.length ? { movedFrom } : {}) } }
      }),
    )
    if (answer.changed) {
      bumpVoteEpoch(collectionId, row.workspaceId)
      noticeVotes(collectionId)
    }
    return answer.dto
  })
}
