import type { FastifyInstance, FastifyRequest } from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { createRoleSchema, MAX_ROLES, setMemberRolesSchema, setPageLimitSchema, updateRoleSchema } from '@inkling/shared'
import type { RoleDTO, SetPageLimitInput } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { bumpAcl } from '../aclVersion'
import { db, pgCode, writeTx } from '../db/index'
import { pages, users, workspaceRoles } from '../db/schema'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { idParam, lockWorkspaceMembers, memberRoleTx, requireMembership } from '../helpers'
import { refreshWorkspaceAccess } from '../liveAccess'
import { findVisiblePage, visibleTo } from '../pageDto'
import { effectiveLevel, isManager, nearestGrants } from '../pageGrants'
import { publicChartsFrom } from '../charts/publicCharts'
import { linkDocPages } from './pages'
import { assertKeepsSight, assertNoInstructions, assertRolesOf, limitChange, readLimit, setOwnLimit, settleLimits } from '../pageLimits'
import { lockTree } from '../pageTree'
import { isPrivate, openToAll } from '../sight'
import { recordAudit } from '../workspaceAdmin'

/**
 * Roles of a workspace and the pages only some roles see (docs/adr/3012-*).
 *
 *   GET    /workspaces/:id/roles                    roles, who has them, the pages that name them (members)
 *   POST   /workspaces/:id/roles                    make one (owners, admins)
 *   PATCH  /roles/:id                               name, colour (owners, admins)
 *   DELETE /roles/:id                               delete; opens no page (owners, admins)
 *   PUT    /workspaces/:id/members/:userId/roles    the roles a member has (owners, admins)
 *   GET    /pages/:id/limit                         who sees the page, and why (members)
 *   POST   /pages/:id/limit/preview                 whom a change would take it from or give it to
 *   PUT    /pages/:id/limit                         set or remove it (owners, admins, full access to the page)
 *
 * Browser sessions only: who sees what is decided by people in the web app. Every change bumps the access
 * version in its transaction (docs/adr/1071-*), and open sockets and sidebars follow once it has committed.
 */

async function requireSessionUser(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Roles and who may see a page are changed in the web app only')
}

const memberParams = z.object({ id: z.uuid().toLowerCase(), userId: z.uuid().toLowerCase() })
const taken = () => new AppError(409, 'ROLE_NAME_TAKEN', 'A role with this name exists already')
const uuids = (ids: Iterable<string>) => `{${[...ids].join(',')}}`

export async function rolesOf(workspaceId: string, viewerId: string): Promise<RoleDTO[]> {
  const rows = (await db.execute(sql`
    SELECT r.id, r.name, r.color,
           ARRAY(SELECT rm.user_id::text FROM workspace_role_members rm JOIN users u ON u.id = rm.user_id WHERE rm.role_id = r.id ORDER BY u.name, u.id) AS "memberIds"
      FROM workspace_roles r WHERE r.workspace_id = ${workspaceId} ORDER BY r.sort_order, lower(r.name)
  `)) as unknown as Omit<RoleDTO, 'pages'>[]
  if (!rows.length) return []
  const used = (await db.execute(sql`
    SELECT DISTINCT lr.role_id AS role, l.page_id AS page FROM page_limits l JOIN page_limit_roles lr ON lr.limit_id = l.id WHERE l.workspace_id = ${workspaceId}
  `)) as unknown as { role: string; page: string }[]
  const seen = used.length
    ? await db
        .select({ id: pages.id, title: pages.title })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), sql`${pages.id} = ANY(${uuids(new Set(used.map((u) => u.page)))}::uuid[])`, sql`${pages.deletedAt} IS NULL`, visibleTo(viewerId)))
    : []
  const title = new Map(seen.map((p) => [p.id, p.title]))
  return rows.map((r) => ({
    ...r,
    pages: used.filter((u) => u.role === r.id && title.has(u.page)).map((u) => ({ id: u.page, title: title.get(u.page)! })),
  }))
}

async function requireManager(workspaceId: string, userId: string): Promise<void> {
  if (!isManager(await requireMembership(workspaceId, userId))) throw forbidden('Only owners and admins manage roles')
}

/** The role, for someone who may manage it; an id of another workspace answers like a missing one. */
async function loadRole(roleId: string, userId: string): Promise<{ id: string; workspaceId: string; name: string }> {
  const [role] = await db
    .select({ id: workspaceRoles.id, workspaceId: workspaceRoles.workspaceId, name: workspaceRoles.name })
    .from(workspaceRoles)
    .where(and(eq(workspaceRoles.id, roleId), sql`EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${workspaceRoles.workspaceId} AND m.user_id = ${userId})`))
    .limit(1)
  if (!role) throw notFound()
  await requireManager(role.workspaceId, userId)
  return role
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** A change of roles or limits: tree and member locks, new access version, the actor's own right read again. */
async function changing<T>(workspaceId: string, actorId: string, may: 'manager' | 'member', fn: (tx: Tx, role: 'owner' | 'admin' | 'member') => Promise<T>): Promise<T> {
  const out = await writeTx(async (tx) => {
    await lockTree(tx, workspaceId)
    await lockWorkspaceMembers(tx, workspaceId)
    await bumpAcl(tx, workspaceId)
    const role = await memberRoleTx(tx, workspaceId, actorId)
    if (!role || (may === 'manager' && !isManager(role))) throw forbidden('Only owners and admins manage roles')
    return fn(tx, role)
  })
  await refreshWorkspaceAccess(workspaceId, { changed: true })
  return out
}

async function limitCtx(req: FastifyRequest) {
  const user = getUser(req)
  const page = await findVisiblePage(idParam(req.params), user.id)
  if (!page) throw notFound()
  const role = await requireMembership(page.workspaceId, user.id)
  const nearest = (await nearestGrants(db, [page.id], user.id)).get(page.id)?.level ?? null
  const canManage = !isPrivate(page) && (isManager(role) || effectiveLevel(role, nearest) === 'full')
  return { user, page, role, canManage }
}

/** What may be asked for at all, whoever asks. */
async function assertLimitable(exec: Pick<typeof db, 'execute' | 'select'>, page: { id: string; workspaceId: string; scope: string }, body: SetPageLimitInput): Promise<void> {
  if (isPrivate(page)) throw badRequest('Only you see a private page')
  if (body.roleIds) {
    await assertRolesOf(exec, page.workspaceId, body.roleIds)
    await assertNoInstructions(exec, page.id)
  }
}

export async function registerRoleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/workspaces/:id/roles', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    return { roles: await rolesOf(id, user.id) }
  })

  app.post('/workspaces/:id/roles', { preHandler: requireSessionUser }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireManager(id, user.id)
    const body = createRoleSchema.parse(req.body)
    const role = await db.transaction(async (tx) => {
      await lockWorkspaceMembers(tx, id)
      const mine = await memberRoleTx(tx, id, user.id)
      if (!isManager(mine)) throw forbidden('Only owners and admins manage roles')
      const [{ n, last }] = (await tx.execute(sql`SELECT count(*)::int AS n, coalesce(max(sort_order), 0) AS last FROM workspace_roles WHERE workspace_id = ${id}`)) as unknown as { n: number; last: number }[]
      if (n >= MAX_ROLES) throw badRequest(`A workspace can have at most ${MAX_ROLES} roles`)
      const [row] = await tx
        .insert(workspaceRoles)
        .values({ workspaceId: id, name: body.name, color: body.color ?? null, sortOrder: Number(last) + 1000, createdBy: user.id })
        .onConflictDoNothing()
        .returning({ id: workspaceRoles.id })
      if (!row) throw taken()
      await recordAudit(tx, { workspaceId: id, actor: user, action: 'role.created', target: { type: 'role', id: row.id, label: body.name } })
      return row
    })
    reply.code(201)
    return { role: (await rolesOf(id, user.id)).find((r) => r.id === role.id)! }
  })

  app.patch('/roles/:id', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const role = await loadRole(idParam(req.params), user.id)
    const body = updateRoleSchema.parse(req.body)
    try {
      await db.transaction(async (tx) => {
        await lockWorkspaceMembers(tx, role.workspaceId)
        await bumpAcl(tx, role.workspaceId) // the sidebar's marks name the role
        if (!isManager(await memberRoleTx(tx, role.workspaceId, user.id))) throw forbidden('Only owners and admins manage roles')
        const rows = await tx
          .update(workspaceRoles)
          .set({ ...(body.name !== undefined ? { name: body.name } : {}), ...(body.color !== undefined ? { color: body.color } : {}) })
          .where(eq(workspaceRoles.id, role.id))
          .returning({ id: workspaceRoles.id })
        if (!rows.length) throw notFound()
        if (body.name !== undefined && body.name !== role.name) {
          await recordAudit(tx, { workspaceId: role.workspaceId, actor: user, action: 'role.renamed', target: { type: 'role', id: role.id, label: body.name }, before: { name: role.name }, after: { name: body.name } })
        }
      })
    } catch (err) {
      if (pgCode(err) === '23505') throw taken()
      throw err
    }
    return { role: (await rolesOf(role.workspaceId, user.id)).find((r) => r.id === role.id)! }
  })

  // Deleting a role opens nothing: a limit that named it stays, without it.
  app.delete('/roles/:id', { preHandler: requireSessionUser }, async (req, reply) => {
    const user = getUser(req)
    const role = await loadRole(idParam(req.params), user.id)
    await changing(role.workspaceId, user.id, 'manager', async (tx) => {
      const [{ members, pages: used }] = (await tx.execute(sql`
        SELECT (SELECT count(*)::int FROM workspace_role_members WHERE role_id = ${role.id}) AS members, (SELECT count(*)::int FROM page_limit_roles WHERE role_id = ${role.id}) AS pages
      `)) as unknown as { members: number; pages: number }[]
      const gone = await tx.delete(workspaceRoles).where(eq(workspaceRoles.id, role.id)).returning({ id: workspaceRoles.id })
      if (!gone.length) throw notFound()
      await recordAudit(tx, { workspaceId: role.workspaceId, actor: user, action: 'role.deleted', target: { type: 'role', id: role.id, label: role.name }, before: { members, pages: used } })
    })
    return reply.code(204).send()
  })

  app.put('/workspaces/:id/members/:userId/roles', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const { id, userId } = memberParams.parse(req.params)
    await requireManager(id, user.id)
    const want = [...new Set(setMemberRolesSchema.parse(req.body).roleIds)]
    await changing(id, user.id, 'manager', async (tx) => {
      if (!(await memberRoleTx(tx, id, userId))) throw notFound()
      await assertRolesOf(tx, id, want)
      const lost = (await tx.execute(sql`
        DELETE FROM workspace_role_members rm USING workspace_roles r
         WHERE r.id = rm.role_id AND rm.workspace_id = ${id} AND rm.user_id = ${userId} AND rm.role_id <> ALL(${uuids(want)}::uuid[]) RETURNING r.id, r.name
      `)) as unknown as { id: string; name: string }[]
      const given = (await tx.execute(sql`
        WITH ins AS (
          INSERT INTO workspace_role_members (role_id, user_id, workspace_id, given_by) SELECT w, ${userId}, ${id}, ${user.id} FROM unnest(${uuids(want)}::uuid[]) w
          ON CONFLICT DO NOTHING RETURNING role_id
        ) SELECT r.id, r.name FROM ins JOIN workspace_roles r ON r.id = ins.role_id
      `)) as unknown as { id: string; name: string }[]
      const [who] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
      const person = { person: who?.name ?? userId, personId: userId }
      for (const r of lost) await recordAudit(tx, { workspaceId: id, actor: user, action: 'role.taken', target: { type: 'role', id: r.id, label: r.name }, before: person })
      for (const r of given) await recordAudit(tx, { workspaceId: id, actor: user, action: 'role.given', target: { type: 'role', id: r.id, label: r.name }, after: person })
    })
    return { roles: await rolesOf(id, user.id) }
  })

  app.get('/pages/:id/limit', { preHandler: requireSessionUser }, async (req) => {
    const { page, canManage } = await limitCtx(req)
    if (isPrivate(page)) throw badRequest('Only you see a private page')
    return { limit: await readLimit(db, page, canManage) }
  })

  app.post('/pages/:id/limit/preview', { preHandler: requireSessionUser }, async (req) => {
    const { user, page, canManage } = await limitCtx(req)
    if (!canManage) throw forbidden('Only people with full access to this page decide who may see it')
    const body = setPageLimitSchema.parse(req.body)
    await assertLimitable(db, page, body)
    const change = await limitChange(db, page, { next: body.roleIds, drop: body.drop }, user.id)
    return { change: { ...change, charts: body.roleIds && openToAll(page) ? await publicChartsFrom(page, linkDocPages) : 0 } }
  })

  app.put('/pages/:id/limit', { preHandler: requireSessionUser }, async (req) => {
    const { user, page, canManage } = await limitCtx(req)
    if (!canManage) throw forbidden('Only people with full access to this page decide who may see it')
    const body = setPageLimitSchema.parse(req.body)
    await changing(page.workspaceId, user.id, 'member', async (tx, role) => {
      const [cur] = await tx
        .select({ id: pages.id, scope: pages.scope, title: pages.title, workspaceId: pages.workspaceId })
        .from(pages)
        .where(and(eq(pages.id, page.id), sql`${pages.deletedAt} IS NULL`, visibleTo(user.id)))
        .limit(1)
      if (!cur) throw notFound()
      const level = (await nearestGrants(tx, [page.id], user.id)).get(page.id)?.level ?? null
      if (!isManager(role) && effectiveLevel(role, level) !== 'full') throw forbidden('Only people with full access to this page decide who may see it')
      await assertLimitable(tx, cur, body)
      const names = async (limit: ReturnType<typeof sql>) =>
        ((await tx.execute(sql`
          SELECT r.name FROM page_limits l JOIN page_limit_roles lr ON lr.limit_id = l.id JOIN workspace_roles r ON r.id = lr.role_id
           WHERE l.page_id = ${page.id} AND ${limit} ORDER BY r.sort_order, r.name
        `)) as unknown as { name: string }[]).map((r) => r.name)
      const which = body.drop ? sql`l.id = ${body.drop} AND l.origin = 'kept'` : sql`l.origin = 'own'`
      const before = await names(which)
      const [had] = (await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM page_limits l WHERE l.page_id = ${page.id} AND ${which}) AS yes`)) as unknown as { yes: boolean }[]
      let withdrawn = 0
      if (body.drop) {
        if (!had.yes) throw notFound()
        await tx.execute(sql`DELETE FROM page_limits WHERE id = ${body.drop} AND page_id = ${page.id} AND origin = 'kept'`)
        await settleLimits(tx, page.id)
      } else {
        withdrawn = await setOwnLimit(tx, page, body.roleIds ?? null, user.id)
      }
      await assertKeepsSight(tx, page.id, user.id, role)
      const target = { type: 'page' as const, id: page.id, label: cur.title || 'Untitled' }
      if (body.roleIds) {
        await recordAudit(tx, { workspaceId: page.workspaceId, actor: user, action: 'page.limited', target, before: had.yes ? { roles: before } : null, after: { roles: await names(sql`l.origin = 'own'`), ...(withdrawn ? { invitationsWithdrawn: withdrawn } : {}) } })
      } else if (had.yes) {
        await recordAudit(tx, { workspaceId: page.workspaceId, actor: user, action: 'page.limit_removed', target, before: { roles: before } })
      }
    })
    return { limit: await readLimit(db, page, canManage) }
  })
}
