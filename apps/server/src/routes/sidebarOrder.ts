import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  setAgentDefaultParentSchema,
  setChildSortSchema,
  setDividerSchema,
  setPinnedSchema,
  setRootSortSchema,
} from '@inkling/shared'
import type { RootSortDTO, WorkspaceRole } from '@inkling/shared'
import { underInstructionPage } from '../agentDefaultParent'
import { gateWrite } from '../aclVersion'
import { assertAgentAllowed } from '../agentAccess'
import { getUser, requireUser } from '../auth'
import { assertAgentMayRearrange } from '../autoAccept'
import { db, writeTx } from '../db/index'
import { pages, workspaceMembers, workspaces } from '../db/schema'
import { actorFor, assertCan } from '../editLock'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { idParam, memberRoleTx, requireMembership } from '../helpers'
import { isGuestIn } from '../pageGrants'
import { findVisiblePage, pageColumns, toPageDTO, visibleTo } from '../pageDto'
import { dividerChanged, dividerLimitsTo, newDividerInherits } from '../aiAccess'
import { assertDividerMayMove, assertListOrderIsOpen, listOf, listsOf, placed, settleList } from '../aiSections'
import type { ListKey } from '../aiSections'
import { lockTree } from '../pageTree'
import type { Tx } from '../pageTree'
import { assertPlaceInRange } from '../tokenRange'
import { bumpTreeEpoch } from '../versions'
import { capabilitiesFor, loadPolicy, recordAudit, requireManager } from '../workspaceAdmin'
import { openToAll } from '../sight'

/**
 * Sidebar order (docs/adr/2590-*, 2591-*, 2592-*) and dividers (docs/adr/2598-*). Pins, dividers and the title order of one
 * page's subpages are open to tokens since 0.29 (docs/adr/2911-*, 2764-*): a connection sets them as its person would, except
 * where agent edits wait for a person or a divider of the list sets an AI level (docs/adr/2768-*). The rest is browser only
 * (a token gets 403): it is the whole workspace's.
 *
 *   PUT /pages/:id/pin          { pinned }     people who may edit the page (not guests) → { page }
 *   PUT /pages/:id/child-sort   { childSort }  people who may edit the page (not guests) → { page }
 *   PUT /pages/:id/divider      { on, label? } people who may edit the page (not guests) → { page }
 *        a line above the page's row, with an optional label (trimmed, ≤ 40 characters, '' = none)
 *   PUT /workspaces/:id/root-sort { section, childSort }
 *        shared = the workspace's top level, any member (as anyone may drag it);
 *        private = the caller's own private section → { rootSort }
 *   PUT /workspaces/:id/settings/agent-default-parent { pageId | null }
 *        owners and admins → { settings, role, can }; audited as settings.updated
 *
 * Pin and order changes bump the page's updated_at like a drag does, so the tree's ETag moves and
 * other members' sidebars pick it up on their next poll. A divider is not a body change: no
 * page_changes row, no version, no reindex (only the page row is written).
 */

async function requireSessionUser(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Only a person can change the sidebar order, in the web app')
}

/** The list of the pages under a page. */
async function childrenOf(tx: Tx, page: { id: string; workspaceId: string }): Promise<ListKey[]> {
  // one parent, one scope: the children have the parent's (docs/adr/0800-*)
  const [p] = await tx.select({ scope: pages.scope, createdBy: pages.createdBy }).from(pages).where(eq(pages.id, page.id))
  return p ? [{ workspaceId: page.workspaceId, parentId: page.id, ...p }] : []
}

/** The caller's top-level order of both sections (members; guests have no top level). */
export async function rootSortFor(workspaceId: string, userId: string): Promise<RootSortDTO> {
  const [row] = await db
    .select({ shared: workspaces.rootChildSort, priv: workspaceMembers.privateChildSort })
    .from(workspaces)
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaces.id), eq(workspaceMembers.userId, userId)))
    .where(eq(workspaces.id, workspaceId))
    .limit(1)
  const out: RootSortDTO = {}
  if (row?.shared === 'title') out.shared = 'title'
  if (row?.priv === 'title') out.private = 'title'
  return out
}

/** One page switch (pin / child order) under the write gate and the page's edit rights. */
async function setPageFlag(
  req: FastifyRequest,
  set: Partial<{ pinned: boolean; childSort: 'manual' | 'title'; dividerBefore: boolean; dividerLabel: string | null }>,
  /** runs in the same transaction, after the switch is written and before its answer is read */
  after?: (tx: Tx, page: { id: string; workspaceId: string }, role: WorkspaceRole) => Promise<void>,
  /** runs before the switch is written */
  before?: (tx: Tx, page: { id: string; workspaceId: string }, role: WorkspaceRole) => Promise<Partial<{ dividerLabel: string | null }> | void>,
): Promise<{ page: ReturnType<typeof toPageDTO> }> {
  const user = getUser(req)
  const id = idParam(req.params)
  const visible = await findVisiblePage(id, user.id)
  if (!visible) throw notFound()
  await requireMembership(visible.workspaceId, user.id, { guests: true })
  // A guest (docs/adr/1252-*) does not arrange the workspace's tree.
  if (isGuestIn(visible.workspaceId, user.id)) throw forbidden('Guests cannot change how the workspace sidebar is ordered')
  await assertAgentMayRearrange(visible, 'arranging the sidebar') // docs/adr/2911-*
  if (set.childSort === undefined) assertPlaceInRange(id, user.id)
  const row = await writeTx(async (tx) => {
    // before the order is read: a page made meanwhile is placed after this, or seen by it (docs/adr/2768-*)
    await lockTree(tx, visible.workspaceId)
    const gate = await gateWrite(tx, visible.workspaceId, user.id)
    if (!gate.role) throw forbidden()
    await assertAgentAllowed(visible.workspaceId, gate.acl.version, tx)
    const [page] = await tx
      .select({ id: pages.id })
      .from(pages)
      .where(and(eq(pages.id, id), isNull(pages.deletedAt), visibleTo(user.id)))
      .limit(1)
      .for('no key update')
    if (!page) throw notFound()
    // the edit lock and page levels decide, as for a rename (docs/adr/0970-*)
    await assertCan(tx, id, actorFor(user.id, gate.role), { acl: gate.acl })
    const at = { id, workspaceId: visible.workspaceId }
    const more = (await before?.(tx, at, gate.role)) ?? {}
    const [updated] = await tx
      .update(pages)
      .set({ ...set, ...more })
      .where(eq(pages.id, id))
      .returning(pageColumns)
    await after?.(tx, at, gate.role)
    return updated
  })
  // not an edit of the page: updated_at stays, the tree's tag changes (docs/adr/2782-*)
  bumpTreeEpoch(visible.workspaceId)
  return { page: toPageDTO(row) }
}

export async function registerSidebarOrderRoutes(app: FastifyInstance): Promise<void> {
  app.put('/pages/:id/pin', { preHandler: requireUser }, async (req) => {
    const body = setPinnedSchema.parse(req.body)
    return setPageFlag(
      req,
      { pinned: body.pinned },
      (tx, page) => placed(tx, [page.id]),
      (tx, page) => assertDividerMayMove(tx, page.id),
    )
  })

  app.put('/pages/:id/child-sort', { preHandler: requireUser }, async (req) => {
    const body = setChildSortSchema.parse(req.body)
    return setPageFlag(
      req,
      { childSort: body.childSort },
      // the order of the pages under it, not of the list it stands in
      async (tx, page) => {
        for (const l of await childrenOf(tx, page)) await settleList(tx, l)
      },
      async (tx, page) => {
        for (const l of await childrenOf(tx, page)) await assertListOrderIsOpen(tx, l)
      },
    )
  })

  // Open to connections since 0.29 (docs/adr/2764-*): a line and its name open nothing to anyone. What a
  // section allows AI stays with a person: a connection does not take away or move a divider that has a level.
  app.put('/pages/:id/divider', { preHandler: requireUser }, async (req) => {
    const body = setDividerSchema.parse(req.body)
    const user = getUser(req)
    if (body.from !== undefined && !body.on) throw badRequest('from is only for on: true')
    if (body.openToAi && req.authVia !== 'cookie') throw forbidden('Only a person can let pages take the AI access of another section, in the web app')
    // off clears the label too, so a later "on" starts as a plain line
    return setPageFlag(
      req,
      { dividerBefore: body.on, dividerLabel: body.on ? body.label : null },
      async (tx, page, role) => dividerChanged(tx, page, body.from && body.from !== page.id ? body.from : null, body.openToAi ?? [], user, role),
      async (tx, page, role) => {
        if (!body.on) return void (await assertDividerMayMove(tx, page.id, 'leaves'))
        if (!body.from || body.from === page.id) {
          // a new line cuts a section; naming one that is there moves nothing
          const [at] = await listsOf(tx, [page.id])
          if (at && !at.dividerBefore) await assertListOrderIsOpen(tx, at)
          return void (await newDividerInherits(tx, page))
        }
        const [src] = await tx
          .select({ id: pages.id, on: pages.dividerBefore, label: pages.dividerLabel, parentId: pages.parentId, scope: pages.scope, workspaceId: pages.workspaceId })
          .from(pages)
          .where(and(eq(pages.id, body.from), isNull(pages.deletedAt), visibleTo(user.id)))
          .limit(1)
        const here = await listOf(tx, page.id)
        // same answer for a page that is missing, elsewhere or without a divider
        if (!src?.on || !here || src.workspaceId !== here.workspaceId || src.parentId !== here.parentId || src.scope !== here.scope) {
          throw badRequest('from is not a page of this list with a divider above it')
        }
        await assertCan(tx, src.id, actorFor(user.id, role))
        await assertDividerMayMove(tx, src.id)
        await dividerLimitsTo(tx, src.id, page)
        await tx.update(pages).set({ dividerBefore: false, dividerLabel: null }).where(eq(pages.id, src.id))
        if ((req.body as { label?: unknown }).label === undefined) return { dividerLabel: src.label }
      },
    )
  })

  app.put('/workspaces/:id/root-sort', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = setRootSortSchema.parse(req.body)
    // members only: requireMembership refuses guests (they have no top level)
    await requireMembership(id, user.id)
    await writeTx(async (tx) => {
      await lockTree(tx, id)
      if (body.section === 'shared') await tx.update(workspaces).set({ rootChildSort: body.childSort }).where(eq(workspaces.id, id))
      else {
        await tx
          .update(workspaceMembers)
          .set({ privateChildSort: body.childSort })
          .where(and(eq(workspaceMembers.workspaceId, id), eq(workspaceMembers.userId, user.id)))
      }
      await settleList(tx, { workspaceId: id, parentId: null, scope: body.section, createdBy: body.section === 'private' ? user.id : null })
    })
    return { rootSort: await rootSortFor(id, user.id) }
  })

  app.put('/workspaces/:id/settings/agent-default-parent', { preHandler: requireSessionUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = setAgentDefaultParentSchema.parse(req.body)
    await requireMembership(id, user.id)
    let target: { id: string; title: string } | null = null
    if (body.pageId) {
      const page = await findVisiblePage(body.pageId, user.id)
      // another workspace's page answers like a missing one (docs/adr/1301-*)
      if (!page || page.workspaceId !== id) throw badRequest('Page is invalid')
      if (!openToAll(page)) {
        throw new AppError(400, 'DEFAULT_PARENT_PRIVATE', 'Pick a page in the shared section: agents create shared pages')
      }
      if (page.kind === 'collection') {
        throw new AppError(400, 'DEFAULT_PARENT_COLLECTION', 'Pick a page or folder, not a database: pages under a database are its rows')
      }
      // Instruction pages stay locked and agents only suggest there (docs/adr/0975-*, 2579-*).
      if (await underInstructionPage(db, page.id)) {
        throw new AppError(400, 'DEFAULT_PARENT_INSTRUCTIONS', 'Pick a page outside the agent instruction pages')
      }
      target = { id: page.id, title: page.title }
    }
    const result = await writeTx(async (tx) => {
      const role = await memberRoleTx(tx, id, user.id)
      if (!role) throw forbidden()
      requireManager(role)
      const [cur] = await tx
        .select({ pageId: workspaces.agentDefaultParentId })
        .from(workspaces)
        .where(eq(workspaces.id, id))
        .for('update')
        .limit(1)
      if (!cur) throw notFound()
      const next = target?.id ?? null
      if ((cur.pageId ?? null) !== next) {
        await tx.update(workspaces).set({ agentDefaultParentId: next }).where(eq(workspaces.id, id))
        await recordAudit(tx, {
          workspaceId: id,
          actor: user,
          action: 'settings.updated',
          target: { type: 'workspace', id },
          before: { agentDefaultParentId: cur.pageId ?? null },
          after: { agentDefaultParentId: next },
        })
      }
      return { role, settings: await loadPolicy(tx, id, user.id) }
    })
    return { settings: result.settings, role: result.role, can: capabilitiesFor(result.role, result.settings) }
  })
}
