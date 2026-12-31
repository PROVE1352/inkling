import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { decideAiAccessSchema, setAiAccessSchema } from '@inkling/shared'
import type { AiHeading, SetAiAccessInput } from '@inkling/shared'
import { decideRequest, openRequests, pageAiAccess, previewMove, previewSet, setAiAccess, workspaceAiAccess } from '../aiAccess'
import type { AiAccessWish } from '../aiAccess'
import { headingsOf } from '../aiFormat'
import { getUser, requireUser } from '../auth'
import { db } from '../db/index'
import { badRequest, forbidden, notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { requestLocale } from '../i18n'
import { stateToBlocks } from '../md/convert'
import { findVisiblePage } from '../pageDto'
import { resolveTemplate } from './templates'

/**
 * What AI connections may do on a page or a sidebar section (docs/adr/2760-* .. 2764-*). Members only.
 *
 *   GET  /pages/:id/ai-access            what applies here, where it is set, what the caller may change
 *   PUT  /pages/:id/ai-access            { target, level | null, format?, templateId? } → 200 applied;
 *        a connection asking for more than it has → 202 and a request a person answers
 *   GET  /pages/:id/ai-access/preview    ?parentId=<id|root>&sortOrder= what a move would open (browser)
 *                                       ?target=&level=<level|inherit>&format=&templateId= what the setting would open
 *   GET  /workspaces/:id/ai-access       every stored level on pages the caller sees
 *   GET  /workspaces/:id/ai-access/requests    open requests (browser)
 *   POST /ai-access-requests/:id/decide  { accept } (browser)
 *
 * A page hidden from AI is "not found" for a connection on all of them, like a missing id.
 */

async function requirePerson(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  if (req.authVia !== 'cookie') throw forbidden('Only a person can do this, in the web app')
}

const previewQuery = z.object({
  parentId: z.union([z.literal('root'), z.uuid().toLowerCase()]),
  sortOrder: z.coerce.number().refine(Number.isFinite).optional(),
})

/** What the body asks for, with the headings of its template. */
async function wishOf(req: FastifyRequest, workspaceId: string, body: SetAiAccessInput): Promise<AiAccessWish> {
  const user = getUser(req)
  let headings: AiHeading[] | null = null
  if (body.templateId) {
    const t = await resolveTemplate(workspaceId, body.templateId, user.id, await requestLocale(req, user.id))
    headings = t.root.state ? headingsOf(stateToBlocks(Buffer.from(t.root.state, 'base64'))) : []
    if (!headings.length) throw badRequest('This template has no headings, so it cannot set the form of what is added')
  }
  return { target: body.target, level: body.level, format: body.format, headings }
}

export async function registerAiAccessRoutes(app: FastifyInstance): Promise<void> {
  app.get('/pages/:id/ai-access', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const page = await findVisiblePage(idParam(req.params), user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    return { access: await pageAiAccess(db, page.id, user, role) }
  })

  app.put('/pages/:id/ai-access', { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const user = getUser(req)
    const body = setAiAccessSchema.parse(req.body)
    const page = await findVisiblePage(idParam(req.params), user.id)
    if (!page) throw notFound()
    // also refuses a suggest-only connection (docs/adr/2040-*): the route is not on its open list
    await requireMembership(page.workspaceId, user.id)
    const result = await setAiAccess(page, user, await wishOf(req, page.workspaceId, body), { narrowOnly: body.narrowOnly, seen: body.seen })
    return reply.code(result.status === 'requested' ? 202 : 200).send(result)
  })

  app.get('/pages/:id/ai-access/preview', { preHandler: requirePerson }, async (req) => {
    const user = getUser(req)
    const page = await findVisiblePage(idParam(req.params), user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    const asked = req.query as Record<string, unknown>
    if (asked.level !== undefined) {
      const body = setAiAccessSchema.parse({ ...asked, level: asked.level === 'inherit' ? null : asked.level })
      return { preview: await previewSet(page, user, role, await wishOf(req, page.workspaceId, body)) }
    }
    const q = previewQuery.parse(asked)
    let parentId: string | null = null
    if (q.parentId !== 'root') {
      const parent = q.parentId === page.id ? null : await findVisiblePage(q.parentId, user.id)
      if (!parent || parent.workspaceId !== page.workspaceId) throw badRequest('Parent page is invalid')
      parentId = parent.id
    }
    return { preview: await previewMove(page, user, role, { parentId, sortOrder: q.sortOrder }) }
  })

  app.get('/workspaces/:id/ai-access', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireMembership(id, user.id)
    return { levels: await workspaceAiAccess(id, user.id) }
  })

  app.get('/workspaces/:id/ai-access/requests', { preHandler: requirePerson }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const role = await requireMembership(id, user.id)
    return { requests: await openRequests(id, user, role) }
  })

  app.post('/ai-access-requests/:id/decide', { preHandler: requirePerson }, async (req) => {
    const { accept, seen } = decideAiAccessSchema.parse(req.body)
    await decideRequest(idParam(req.params), getUser(req), accept, seen)
    return { ok: true }
  })
}
