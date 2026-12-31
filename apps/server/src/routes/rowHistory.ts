import type { FastifyInstance } from 'fastify'
import { rowHistoryQuerySchema, undoRowsSchema } from '@inkling/shared'
import type { RowHistoryDTO, RowUndoResultDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import type { AuthUser } from '../auth'
import { agentChangeRefused, agentPolicyOf } from '../autoAccept'
import { AppError, notFound } from '../errors'
import { idParam, requireMembershipAcl } from '../helpers'
import { connectionKey } from '../leases'
import { findVisiblePage } from '../pageDto'
import { readRowHistory } from '../rowHistory/read'
import { behind, callWaits, catchUp, historyBehind } from '../rowHistory/store'
import { undoLast, undoRowCall } from '../rowHistory/undo'

/**
 * The history of database rows (docs/adr/2820-* .. 2823-*). `:id` is a row or the database itself.
 *   GET  /pages/:id/row-history        calls, newest first, with old and new cell values
 *   POST /pages/:id/row-history/undo   undo one call (all of it, one row, or some cells)
 * Members and their connections; guests and public links have neither, as with versions.
 */
export function registerRowHistoryRoutes(app: FastifyInstance): void {
  app.get('/pages/:id/row-history', { preHandler: requireUser }, async (req): Promise<RowHistoryDTO> => {
    const user = getUser(req)
    const at = await placeOf(idParam(req.params), user)
    const q = rowHistoryQuerySchema.parse(req.query)
    await catchUp()
    const where = { workspaceId: at.workspaceId, collectionId: at.collectionId, rowId: at.rowId, userId: user.id }
    // asked before the lines are read: what is stored in between is in the list, and the reader asks once too often
    const late = await behind(where)
    return { ...(await readRowHistory({ ...where, conn: connectionKey(user) || null, ...q })), ...(late ? { behind: true } : {}) }
  })

  app.post('/pages/:id/row-history/undo', { preHandler: requireUser }, async (req): Promise<RowUndoResultDTO> => {
    const user = getUser(req)
    const at = await placeOf(idParam(req.params), user)
    const body = undoRowsSchema.parse(req.body)
    // where agent edits wait for a person, stored cells are not an agent's to change, back or forth (docs/adr/2610-*)
    const refused = agentChangeRefused(await agentPolicyOf({ id: at.rowId ?? at.collectionId, workspaceId: at.workspaceId }), 'undoing changes of existing rows')
    if (refused) throw refused
    await catchUp()
    const conn = connectionKey(user) || null
    if (await callWaits({ workspaceId: at.workspaceId, collectionId: at.collectionId, userId: user.id, conn, call: body.call })) throw historyBehind()
    const rowId = at.rowId ?? body.rowId
    const args = { user, workspaceId: at.workspaceId, role: at.role, acl: at.acl, collectionId: at.collectionId, rowId, fields: body.fields, conn }
    return body.call === 'last' ? undoLast(args) : undoRowCall({ ...args, call: body.call })
  })
}

/** The database (and row) a visible page stands for; membership checked. */
async function placeOf(id: string, user: AuthUser) {
  const page = await findVisiblePage(id, user.id)
  if (!page) throw notFound()
  const { role, acl } = await requireMembershipAcl(page.workspaceId, user.id)
  if (page.kind === 'collection') return { workspaceId: page.workspaceId, collectionId: page.id, rowId: undefined, role, acl }
  const parent = page.parentId ? await findVisiblePage(page.parentId, user.id) : null
  if (parent?.kind !== 'collection') throw new AppError(400, 'NOT_A_ROW', 'This page is neither a database nor a row of one')
  return { workspaceId: page.workspaceId, collectionId: parent.id, rowId: page.id, role, acl }
}
