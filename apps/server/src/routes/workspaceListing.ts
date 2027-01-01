import { and, asc, eq, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  WORKSPACE_GROUPS_MAX,
  WORKSPACE_GROUP_DEPTH_MAX,
  createWorkspaceGroupSchema,
  groupTree,
  placeGroups,
  updateWorkspaceGroupSchema,
  workspaceGroupArchiveSchema,
  workspaceGroupOrderSchema,
  workspaceListingPatchSchema,
  workspaceOrderSchema,
} from '@inkling/shared'
import type { WorkspaceGroupDTO, WorkspaceListingDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { workspaceListGroups, workspaceListings } from '../db/schema'
import { badRequest, forbidden, notFound } from '../errors'
import { idParam } from '../helpers'
import { isGuestIn } from '../pageGrants'
import { listingsFor } from '../workspaceListing'
import { tellOwnWorkspaceList } from '../workspaceListNotice'

/**
 * A person's own workspace list (docs/adr/2300-*, 2301-*, 3171-*): groups, groups inside groups, order, archive.
 *
 *   GET    /api/me/workspace-groups                 → { groups: WorkspaceGroupDTO[] } in the person's order
 *   POST   /api/me/workspace-groups                 { name, parentId? } → { group }
 *   PATCH  /api/me/workspace-groups/:id             { name?, collapsed? } → { group }
 *   DELETE /api/me/workspace-groups/:id             → 204; what is inside goes up one level
 *   PUT    /api/me/workspace-groups/order           { ids, parentId? } → { groups }
 *   POST   /api/me/workspace-groups/:id/archive     { archived } → { count }  (every workspace in it, at any depth)
 *   PATCH  /api/me/workspaces/:id/listing           { archived?, groupId? } → { listing }
 *   PUT    /api/me/workspace-order                  { groupId, ids } → 204   (order inside one group)
 *
 * Browser sessions only, like the sidebar menu order (docs/adr/1020-*): this is how a person's own
 * switcher looks; an agent connection follows the result (archived workspaces left out of its default
 * searches) but cannot change it. Members and guests alike may arrange a workspace they can open;
 * none of this changes who may open what (docs/adr/2302-*), so nothing here bumps the access version.
 */
function sessionOnly(req: FastifyRequest): void {
  if (req.authVia !== 'cookie') throw forbidden('Your workspace list is arranged in the web app')
}
// requireUser as the preHandler itself, so the handler runs inside the request's guest scope
// (isGuestIn below); the browser-only check follows it.
const requireSessionUser = [requireUser, async (req: FastifyRequest) => sessionOnly(req)]
/** What changes the list: the person's other windows are told (docs/adr/3232-*). */
const changes = { preHandler: requireSessionUser, onSend: tellOwnWorkspaceList }

const groupParams = z.object({ id: z.uuid().toLowerCase() })

/** 404 unless the caller can open the workspace: a member of a live workspace, or a guest of it. */
async function requireListed(workspaceId: string, userId: string): Promise<void> {
  if (isGuestIn(workspaceId, userId)) return
  const [r] = (await db.execute(sql`
    SELECT 1 AS ok FROM workspace_members wm JOIN workspaces w ON w.id = wm.workspace_id
     WHERE wm.workspace_id = ${workspaceId} AND wm.user_id = ${userId} AND w.deleted_at IS NULL
  `)) as unknown as { ok: number }[]
  if (!r) throw notFound('NOT_FOUND', 'Workspace not found')
}

/** The caller's group, or 404 (another person's group does not exist for them). */
async function ownGroup(groupId: string, userId: string) {
  const [g] = await db
    .select()
    .from(workspaceListGroups)
    .where(and(eq(workspaceListGroups.id, groupId), eq(workspaceListGroups.userId, userId)))
    .limit(1)
  if (!g) throw notFound('NOT_FOUND', 'Group not found')
  return g
}

type GroupRow = typeof workspaceListGroups.$inferSelect
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const toGroupDTO = (g: GroupRow): WorkspaceGroupDTO => ({ id: g.id, name: g.name, collapsed: g.collapsed, ...(g.parentId ? { parentId: g.parentId } : {}) })

/** The person's groups, each before the ones inside it: a tab from before 0.42 shows them on one level in this order. */
async function groupRows(tx: Tx | typeof db, userId: string): Promise<GroupRow[]> {
  const rows = await tx
    .select()
    .from(workspaceListGroups)
    .where(eq(workspaceListGroups.userId, userId))
    .orderBy(asc(workspaceListGroups.position), asc(workspaceListGroups.createdAt), asc(workspaceListGroups.id))
  return groupTree(rows).map((g) => g.group)
}

export async function listGroups(userId: string): Promise<WorkspaceGroupDTO[]> {
  return (await groupRows(db, userId)).map(toGroupDTO)
}

/**
 * Everything that makes, moves or deletes a group: one at a time per person, on the groups as they are once it is this
 * one's turn. Two moves at once can therefore not put two groups into each other, nor go past the depth or the cap.
 */
function changeGroups<T>(userId: string, change: (tx: Tx, groups: GroupRow[]) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`workspace-groups:${userId}`}))`)
    return change(tx, await groupRows(tx, userId))
  })
}

/** Stores parents and places after a change. The place counts through the whole list, so a server from before 0.42 lists it alike. */
async function saveGroups(tx: Tx, userId: string, was: GroupRow[], next: GroupRow[]): Promise<void> {
  const before = new Map(was.map((g) => [g.id, g]))
  for (const [position, g] of next.entries()) {
    const old = before.get(g.id)
    const parentId = g.parentId ?? null
    if (old && old.position === position && old.parentId === parentId) continue
    await tx
      .update(workspaceListGroups)
      .set({ position, parentId })
      .where(and(eq(workspaceListGroups.id, g.id), eq(workspaceListGroups.userId, userId)))
  }
}

/** placeGroups, with its refusals as answers. */
function placed(groups: GroupRow[], parentId: string | null | undefined, ids: string[]): GroupRow[] {
  const next = placeGroups(groups, parentId, ids)
  if (next === 'missing') throw notFound('NOT_FOUND', 'Group not found')
  if (next === 'loop') throw badRequest('A group cannot go inside itself')
  if (next === 'depth') throw badRequest(`Groups go at most ${WORKSPACE_GROUP_DEPTH_MAX} levels deep`)
  return next
}

/** Next position at the end of a group (or of the ungrouped ones). */
async function endOf(userId: string, groupId: string | null): Promise<number> {
  const [r] = (await db.execute(sql`
    SELECT coalesce(max(position), -1) + 1 AS n FROM workspace_listings
     WHERE user_id = ${userId} AND ${groupId ? sql`group_id = ${groupId}` : sql`group_id IS NULL`}
  `)) as unknown as { n: number }[]
  return Number(r?.n ?? 0)
}

export async function registerWorkspaceListingRoutes(app: FastifyInstance): Promise<void> {
  app.get('/me/workspace-groups', { preHandler: requireSessionUser }, async (req) => {
    return { groups: await listGroups(getUser(req).id) }
  })

  app.post('/me/workspace-groups', changes, async (req) => {
    const user = getUser(req)
    const { name, parentId } = createWorkspaceGroupSchema.parse(req.body)
    const group = await changeGroups(user.id, async (tx, groups) => {
      if (groups.length >= WORKSPACE_GROUPS_MAX) throw badRequest(`At most ${WORKSPACE_GROUPS_MAX} groups`)
      if (parentId && !groups.some((g) => g.id === parentId)) throw notFound('NOT_FOUND', 'Group not found')
      const end = Math.max(-1, ...groups.map((g) => g.position)) + 1
      const [g] = await tx.insert(workspaceListGroups).values({ userId: user.id, name, parentId: parentId ?? null, position: end }).returning()
      const all = [...groups, g]
      await saveGroups(tx, user.id, all, placed(all, undefined, []))
      return g
    })
    return { group: toGroupDTO(group) }
  })

  app.patch('/me/workspace-groups/:id', changes, async (req) => {
    const user = getUser(req)
    const { id } = groupParams.parse(req.params)
    const body = updateWorkspaceGroupSchema.parse(req.body)
    await ownGroup(id, user.id)
    const [g] = await db
      .update(workspaceListGroups)
      .set({ ...(body.name !== undefined ? { name: body.name } : {}), ...(body.collapsed !== undefined ? { collapsed: body.collapsed } : {}) })
      .where(and(eq(workspaceListGroups.id, id), eq(workspaceListGroups.userId, user.id)))
      .returning()
    return { group: toGroupDTO(g) }
  })

  app.delete('/me/workspace-groups/:id', changes, async (req, reply) => {
    const user = getUser(req)
    const { id } = groupParams.parse(req.params)
    await changeGroups(user.id, async (tx, groups) => {
      const gone = groups.find((g) => g.id === id)
      if (!gone) throw notFound('NOT_FOUND', 'Group not found')
      // its workspaces join the ones a level up (the ungrouped ones, for a group at the top) at their end, in the group's order
      await tx.execute(sql`
        WITH base AS (SELECT coalesce(max(position), -1) + 1 AS b FROM workspace_listings
                       WHERE user_id = ${user.id} AND group_id IS NOT DISTINCT FROM ${gone.parentId}::uuid),
             moved AS (SELECT workspace_id, row_number() OVER (ORDER BY position NULLS LAST, workspace_id) - 1 AS k
                         FROM workspace_listings WHERE user_id = ${user.id} AND group_id = ${id})
        UPDATE workspace_listings l SET group_id = ${gone.parentId}::uuid, position = base.b + moved.k, updated_at = now()
          FROM base, moved WHERE l.user_id = ${user.id} AND l.workspace_id = moved.workspace_id
      `)
      // the groups inside take its place
      const left = groups.filter((g) => g.id !== id).map((g) => (g.parentId === id ? { ...g, parentId: gone.parentId } : g))
      await saveGroups(tx, user.id, groups, placed(left, undefined, []))
      await tx.delete(workspaceListGroups).where(and(eq(workspaceListGroups.id, id), eq(workspaceListGroups.userId, user.id)))
    })
    return reply.code(204).send()
  })

  app.put('/me/workspace-groups/order', changes, async (req) => {
    const user = getUser(req)
    const { ids, parentId } = workspaceGroupOrderSchema.parse(req.body)
    // listed groups first in the given order, the others there after them as they were
    const groups = await changeGroups(user.id, async (tx, current) => {
      const next = placed(current, parentId, ids)
      await saveGroups(tx, user.id, current, next)
      return next
    })
    return { groups: groups.map(toGroupDTO) }
  })

  app.post('/me/workspace-groups/:id/archive', changes, async (req) => {
    const user = getUser(req)
    const { id } = groupParams.parse(req.params)
    const { archived } = workspaceGroupArchiveSchema.parse(req.body)
    await ownGroup(id, user.id)
    const rows = (await db.execute(sql`
      WITH RECURSIVE inside AS (
        SELECT id FROM workspace_list_groups WHERE id = ${id} AND user_id = ${user.id}
        UNION
        SELECT g.id FROM workspace_list_groups g JOIN inside i ON g.parent_id = i.id WHERE g.user_id = ${user.id}
      )
      UPDATE workspace_listings SET archived_at = ${archived ? sql`coalesce(archived_at, now())` : sql`NULL`}, updated_at = now()
       WHERE user_id = ${user.id} AND group_id IN (SELECT id FROM inside)
      RETURNING workspace_id
    `)) as unknown as { workspace_id: string }[]
    return { count: rows.length }
  })

  app.patch('/me/workspaces/:id/listing', changes, async (req) => {
    const user = getUser(req)
    const workspaceId = idParam(req.params)
    const body = workspaceListingPatchSchema.parse(req.body)
    await requireListed(workspaceId, user.id)
    const set: Partial<typeof workspaceListings.$inferInsert> = { updatedAt: new Date() }
    if (body.archived !== undefined) set.archivedAt = body.archived ? new Date() : null
    if (body.groupId !== undefined) {
      if (body.groupId) await ownGroup(body.groupId, user.id)
      set.groupId = body.groupId
      set.position = await endOf(user.id, body.groupId)
    }
    if (body.archived) {
      // archiving twice keeps the first time
      const [cur] = await db
        .select({ archivedAt: workspaceListings.archivedAt })
        .from(workspaceListings)
        .where(and(eq(workspaceListings.userId, user.id), eq(workspaceListings.workspaceId, workspaceId)))
      if (cur?.archivedAt) set.archivedAt = cur.archivedAt
    }
    await db
      .insert(workspaceListings)
      .values({ userId: user.id, workspaceId, ...set })
      .onConflictDoUpdate({ target: [workspaceListings.userId, workspaceListings.workspaceId], set })
    const listing: WorkspaceListingDTO = (await listingsFor(user.id)).get(workspaceId) ?? {}
    return { listing }
  })

  app.put('/me/workspace-order', changes, async (req, reply) => {
    const user = getUser(req)
    const { groupId, ids } = workspaceOrderSchema.parse(req.body)
    if (groupId) await ownGroup(groupId, user.id)
    for (const id of ids) await requireListed(id, user.id)
    await db.transaction(async (tx) => {
      for (const [i, workspaceId] of ids.entries()) {
        const set = { groupId, position: i, updatedAt: new Date() }
        await tx
          .insert(workspaceListings)
          .values({ userId: user.id, workspaceId, ...set })
          .onConflictDoUpdate({ target: [workspaceListings.userId, workspaceListings.workspaceId], set })
      }
    })
    return reply.code(204).send()
  })
}
