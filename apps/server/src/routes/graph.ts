import type { FastifyInstance } from 'fastify'
import { getUser, requireUser } from '../auth'
import { graphMentions } from '../graphMentions'
import { idParam, requireMembership } from '../helpers'
import { precheckEtag } from '../httpCache'
import { linkIslands } from '../linkIslands'
import { rangeCacheKey } from '../tokenRange'
import { indexEpoch, workspaceVersion } from '../versions'

/**
 * Link islands and unlinked pages (docs/adr/1123-*). Lives beside GET /workspaces/:id/graph
 * (routes/workspaces.ts) and uses the same node rules and the same version key for its ETag.
 */
export async function registerGraphRoutes(app: FastifyInstance): Promise<void> {
  const config = { rateLimit: { max: 60, timeWindow: '1 minute' } }
  app.get(
    '/workspaces/:id/graph/islands',
    {
      preHandler: requireUser,
      // Same throttle as the full graph (H5): a full scan of pages + page_links per miss.
      config,
    },
    async (req, reply) => {
      const user = getUser(req)
      const id = idParam(req.params)
      await requireMembership(id, user.id)
      // Graph data version: pages (workspaceVersion) + page_links (indexEpoch) — ADR 0752.
      if (precheckEtag(req, reply, [user.id, await workspaceVersion(id), indexEpoch()])) return reply
      return linkIslands(id, user.id)
    },
  )

  // Titles written without a link (docs/adr/2631-*), for the dotted lines of the graph view. Apart from
  // /graph so that the first reading of a workspace's texts never holds the graph up.
  app.get('/workspaces/:id/graph/mentions', { preHandler: requireUser, config }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    if (precheckEtag(req, reply, [user.id, rangeCacheKey(user.id), await workspaceVersion(id), indexEpoch()])) return reply
    return { edges: await graphMentions(id, user.id) }
  })
}
