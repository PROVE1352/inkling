import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { HomeDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { forbidden } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { readHome } from '../home'
import { rowsRead } from '../liveRows'

/**
 * GET /workspaces/:id/home (docs/adr/3233-*): what waits for the reader, what AIs are at work on, and a line about each page edited last, in one
 * answer for the first screen. People in the web app only. A guest gets the last part, and comments that name them, of the pages shared with them.
 */
export async function registerHomeRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/workspaces/:id/home',
    {
      preHandler: [
        requireUser,
        async (req: FastifyRequest) => {
          if (req.authVia !== 'cookie') throw forbidden('The first screen is read in the web app')
        },
      ],
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async (req): Promise<HomeDTO> => {
      const user = getUser(req)
      const id = idParam(req.params)
      const role = await requireMembership(id, user.id, { guests: true })
      const began = performance.now()
      // the goals follow their databases, as on Team agents (docs/adr/3183-*): told of each before it is read, and again with the time it took
      const home = await readHome(id, user, role, (db) => rowsRead(db, user.id))
      for (const db of home.boards) rowsRead(db, user.id, performance.now() - began)
      return home
    },
  )
}
