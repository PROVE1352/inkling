import type { FastifyInstance } from 'fastify'
import type { BasisDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { basisOf } from '../basis'
import { notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { findVisiblePage } from '../pageDto'

/**
 * GET /pages/:id/basis: the pages a row or page (or a section of it) was written from, and whether they changed since
 * (docs/adr/3160-*). Only pages the reader may open; the answer does not say that there are others. Members only, like the history of a row.
 */
export function registerBasisRoutes(app: FastifyInstance): void {
  app.get('/pages/:id/basis', { preHandler: requireUser }, async (req): Promise<BasisDTO> => {
    const user = getUser(req)
    const page = await findVisiblePage(idParam(req.params), user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id)
    return { sources: (await basisOf(user, [page.id])).map(({ pageId: _, edited: __, ...s }) => s) }
  })
}
