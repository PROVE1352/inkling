import type { FastifyInstance, FastifyRequest } from 'fastify'
import { agentTimelineQuerySchema, teamAgentsQuerySchema } from '@inkling/shared'
import type { AgentTimelineDTO, OldSuggestionDTO, TeamAgentsDTO, WorkspaceConnectionDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { forbidden, notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { currentConnectionKey } from '../agentAccess'
import { markRunSeen, readRuns } from '../agentRuns'
import { readTimeline } from '../agentTimeline'
import { rowsRead } from '../liveRows'
import { findVisiblePage } from '../pageDto'
import { readTeamAgents, workspaceConnections } from '../teamAgents'
import { suggestOnlyStates } from '../agentTaint'
import { oldSuggestions } from '../suggestions'

/**
 * Team agents (docs/adr/1862-*). Members only (guests are refused by requireMembership).
 *
 *   GET /workspaces/:id/agent-connections   live connections of the members (mention / assignee pickers)
 *   GET /workspaces/:id/team-agents?since=  the board: claims, open suggestions, what each person's agents
 *                                           did since `since` (default 24 hours, at most 7 days), by person;
 *                                           titles of pages the caller cannot see are left out
 *   GET /workspaces/:id/old-suggestions     what has waited for a person too long (docs/adr/3140-*): people only
 *   GET /workspaces/:id/agent-timeline      what one AI of a person did (docs/adr/3221-*): people only
 *   PUT /pages/:id/run-seen                 the caller has looked at a closed goal of their agents (docs/adr/3163-*): people only
 */
const peopleOnly = (why: string) => [
  requireUser,
  async (req: FastifyRequest) => {
    if (req.authVia !== 'cookie') throw forbidden(why)
  },
]

export async function registerTeamAgentRoutes(app: FastifyInstance): Promise<void> {
  app.get('/workspaces/:id/agent-connections', { preHandler: requireUser }, async (req): Promise<{ connections: WorkspaceConnectionDTO[] }> => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    const connections = await workspaceConnections(id)
    // additive (docs/adr/2042-*): suggest-only here now after flagged content
    const states = await suggestOnlyStates(connections.map((c) => c.key), id)
    return { connections: connections.map((c) => ({ ...c, suggestOnly: states.get(c.key) ?? null })) }
  })

  app.get(
    '/workspaces/:id/team-agents',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req): Promise<TeamAgentsDTO> => {
      const user = getUser(req)
      const id = idParam(req.params)
      const q = teamAgentsQuerySchema.parse(req.query)
      await requireMembership(id, user.id)
      const began = performance.now()
      const now = Date.now()
      const since = q.since ? Date.parse(q.since) : now - 24 * 60 * 60 * 1_000
      const [board, runs] = await Promise.all([readTeamAgents(id, user.id, Math.min(since, now), now), readRuns(id, user, Math.min(since, now), now)])
      // what is drawn of the goals follows their databases (docs/adr/3183-*)
      if (currentConnectionKey() === null) for (const db of new Set(runs.map((r) => r.boardId))) rowsRead(db, user.id, performance.now() - began)
      // additive (docs/adr/2042-*): which of the members' live connections are suggest-only here now
      const keys = board.people.flatMap((p) => p.agents.flatMap((a) => a.connections))
      const states = await suggestOnlyStates([...new Set(keys)], id)
      return { ...board, runs, suggestOnly: Object.fromEntries([...states.entries()].sort(([a], [b]) => a.localeCompare(b))) }
    },
  )

  app.get(
    '/workspaces/:id/old-suggestions',
    { preHandler: peopleOnly('Old suggestions are gone through in the web app'), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req): Promise<{ suggestions: OldSuggestionDTO[] }> => {
      const user = getUser(req)
      const id = idParam(req.params)
      const role = await requireMembership(id, user.id)
      return { suggestions: await oldSuggestions(id, user.id, role) }
    },
  )

  app.get(
    '/workspaces/:id/agent-timeline',
    { preHandler: peopleOnly('The timeline of an agent is read in the web app'), config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req): Promise<AgentTimelineDTO> => {
      const user = getUser(req)
      const id = idParam(req.params)
      await requireMembership(id, user.id)
      return readTimeline(user, { workspaceId: id, ...agentTimelineQuerySchema.parse(req.query) })
    },
  )

  app.put(
    '/pages/:id/run-seen',
    { preHandler: peopleOnly('Only a person can say that they have seen a result'), config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const user = getUser(req)
      const page = await findVisiblePage(idParam(req.params), user.id)
      if (!page) throw notFound()
      await requireMembership(page.workspaceId, user.id)
      await markRunSeen(user.id, page.id)
      return reply.code(204).send()
    },
  )
}
