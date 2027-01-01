import type { FastifyInstance, FastifyRequest } from 'fastify'
import { decideRuleSchema, updateRuleSchema } from '@inkling/shared'
import type { AgentRulesDTO } from '@inkling/shared'
import { decideRule, readRules, updateRule, workspaceOfRule } from '../agentRules'
import { getUser, requireUser } from '../auth'
import { forbidden, notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'

/**
 * Rules learned from corrections (docs/adr/3225-*). In the web app only: an agent proposes on a page of instructions, and is given what was
 * approved by get_instructions.
 *
 *   GET   /workspaces/:id/agent-rules   candidates and approved rules the caller may see
 *   POST  /workspaces/:id/agent-rules   approve, drop, or "that is this rule again" (owners and admins)
 *   PATCH /agent-rules/:id              on or off, where it holds, looked at (owners and admins)
 */
async function inWebApp(req: FastifyRequest): Promise<void> {
  if (req.authVia !== 'cookie') throw forbidden('Rules for agents are read and decided on in the web app, by people')
}
const limit = { rateLimit: { max: 120, timeWindow: '1 minute' } }

export async function registerAgentRuleRoutes(app: FastifyInstance): Promise<void> {
  app.get('/workspaces/:id/agent-rules', { preHandler: [requireUser, inWebApp], config: limit }, async (req): Promise<AgentRulesDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    return readRules(id, user, await requireMembership(id, user.id))
  })

  app.post('/workspaces/:id/agent-rules', { preHandler: [requireUser, inWebApp], config: limit }, async (req): Promise<AgentRulesDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    const role = await requireMembership(id, user.id)
    await decideRule(id, user, role, decideRuleSchema.parse(req.body))
    return readRules(id, user, role)
  })

  app.patch('/agent-rules/:id', { preHandler: [requireUser, inWebApp], config: limit }, async (req): Promise<AgentRulesDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = updateRuleSchema.parse(req.body)
    const ws = await workspaceOfRule(id)
    // a rule of a workspace the caller is not in answers as one that is not there
    const role = ws && (await requireMembership(ws, user.id).catch(() => null))
    if (!ws || !role) throw notFound()
    await updateRule(id, ws, user, role, body)
    return readRules(ws, user, role)
  })
}
