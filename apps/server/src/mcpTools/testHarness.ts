/**
 * Test-only harness: a Fastify app with the /api routes the MCP tools call, plus helpers that mint
 * users, workspaces, pages and OAuth access tokens, and an MCP client connected in memory to
 * buildMcpServer. Used by the [db] suites of the agent tools; never imported by production code.
 *
 * Import it lazily inside a `[db]` suite (it opens the database connection on import).
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { ZodError } from 'zod'
import { createSession, SESSION_COOKIE } from '../auth'
import type { AuthUser } from '../auth'
import { db } from '../db/index'
import * as schema from '../db/schema'
import { AppError, lockTimeoutError } from '../errors'
import { generateInviteCodeColumns } from '../helpers'
import { blocksToStateBuffer } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { buildMcpServer } from '../mcp'
import { sha256 } from '../oauth'
import { registerJsonBody } from '../jsonBody'
import { registerRequestLimit } from '../requestLimit'
import type { ToolCtx } from './core'

/** `rateLimit`: the request limits of index.ts too (most suites run without them). */
export async function buildTestApp(opts: { rateLimit?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify()
  registerJsonBody(app)
  await app.register(import('@fastify/cookie'))
  if (opts.rateLimit) {
    await registerRequestLimit(app)
  }
  await app.register(import('@fastify/multipart'), { limits: { fileSize: 25 * 1024 * 1024, files: 300 } })
  app.setErrorHandler((thrown, _req, reply) => {
    const err = lockTimeoutError(thrown) ?? thrown
    if (err instanceof AppError) {
      if (err.retryAfter) reply.header('Retry-After', String(err.retryAfter))
      return reply.code(err.status).send({ error: { ...(err.details ?? {}), code: err.code, message: err.message } })
    }
    if (err instanceof ZodError) {
      const issue = err.issues[0]
      return reply.code(400).send({ error: { code: 'VALIDATION', message: issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed' } })
    }
    const statusCode = (err as { statusCode?: number }).statusCode
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: { code: 'VALIDATION', message: String((err as Error).message) } })
    }
    console.error(err)
    return reply.code(500).send({ error: { code: 'INTERNAL', message: String(err) } })
  })
  await app.register(
    async (api) => {
      await (await import('../routes/workspaces')).registerWorkspaceRoutes(api)
      await (await import('../routes/graph')).registerGraphRoutes(api)
      await (await import('../routes/workspaceAdmin')).registerWorkspaceAdminRoutes(api)
      await (await import('../routes/pages')).registerPageRoutes(api)
      await (await import('../routes/pageContent')).registerPageContentRoutes(api)
      await (await import('../routes/editLock')).registerEditLockRoutes(api)
      await (await import('../routes/tasks')).registerTaskRoutes(api)
      await (await import('../routes/ink')).registerInkRoutes(api)
      await (await import('../routes/context')).registerContextRoutes(api)
      await (await import('../routes/agentSearch')).registerAgentSearchRoutes(api) // MCP search (docs/adr/2183-*)
      await (await import('../routes/changes')).registerChangeRoutes(api)
      await (await import('../routes/catchUp')).registerCatchUpRoutes(api)
      await (await import('../routes/suggestions')).registerSuggestionRoutes(api)
      await (await import('../routes/agentPolicy')).registerAgentPolicyRoutes(api)
      // team agents board and member connections (docs/adr/1862-*)
      await (await import('../routes/teamAgents')).registerTeamAgentRoutes(api)
      await (await import('../routes/home')).registerHomeRoutes(api)
      await (await import('../routes/agentRules')).registerAgentRuleRoutes(api)
      // suggest-only connections after flagged content (docs/adr/2040-*)
      await (await import('../routes/agentTaint')).registerAgentTaintRoutes(api)
      await (await import('../routes/agentUploads')).registerAgentUploadRoutes(api)
      await (await import('../routes/snapshots')).registerSnapshotRoutes(api)
      await (await import('../routes/largePages')).registerLargePageRoutes(api)
      await (await import('../routes/offlineSync')).registerOfflineSyncRoutes(api)
      await (await import('../routes/splitPage')).registerSplitPageRoutes(api)
      await (await import('../routes/templates')).registerTemplateRoutes(api)
      await (await import('../routes/collections')).registerCollectionRoutes(api)
      await (await import('../routes/exportImport')).registerExportImportRoutes(api)
      await (await import('../routes/comments')).registerCommentRoutes(api)
      await (await import('../routes/notifications')).registerNotificationRoutes(api)
      await (await import('../routes/activity')).registerActivityRoutes(api)
      await (await import('../routes/revert')).registerRevertRoutes(api)
      await (await import('../routes/inbox')).registerInboxRoutes(api)
      await (await import('../routes/later')).registerLaterRoutes(api)
      await (await import('../routes/threads')).registerThreadRoutes(api)
      // page verification and member status (docs/adr/1840-*, 1845-*)
      await (await import('../routes/verification')).registerVerificationRoutes(api)
      await (await import('../routes/memberStatus')).registerMemberStatusRoutes(api)
      await (await import('../routes/oauth')).registerOAuthApiRoutes(api)
      await (await import('../routes/sidebarPrefs')).registerSidebarPrefsRoutes(api)
      await (await import('../routes/aiAccess')).registerAiAccessRoutes(api) // docs/adr/2760-*
      await (await import('../routes/sidebarOrder')).registerSidebarOrderRoutes(api) // docs/adr/2590-*..2592-*
      await (await import('../routes/bookmarks')).registerBookmarkRoutes(api) // favorites (docs/adr/2911-*)
      await (await import('../routes/workspaceListing')).registerWorkspaceListingRoutes(api) // docs/adr/2300-*
      await (await import('../onboarding/routes')).registerOnboardingRoutes(api) // docs/adr/2380-*
      await (await import('../routes/files')).registerFileRoutes(api)
      // charts (docs/adr/1602-*): the aggregate route, the query route it shares, tokens for range tests
      await (await import('../routes/query')).registerQueryRoutes(api)
      await (await import('../routes/charts')).registerChartRoutes(api)
      await (await import('../routes/apiTokens')).registerApiTokenRoutes(api)
      await (await import('../push/routes')).registerPushRoutes(api) // web push (docs/adr/2220-*)
      // memory check and instruction length (docs/adr/2003-*, 2004-*)
      await (await import('../routes/notesCheck')).registerNotesCheckRoutes(api)
      await (await import('../routes/instructionLength')).registerInstructionLengthRoutes(api)
      await (await import('../routes/clip')).registerClipRoutes(api) // web clipper (docs/adr/2260-*)
      // restricted mode pieces, as index.ts registers them (docs/adr/2503-*)
      await (await import('../restricted')).registerRestrictedMode(api)
    },
    { prefix: '/api' },
  )
  await (await import('../routes/files')).registerFileDownloadRoute(app)
  await app.ready()
  return app
}

type Injected = Awaited<ReturnType<FastifyInstance['inject']>>
export interface InjectCall {
  method: string
  url: string
}

/**
 * The same app with a hook around every request a tool makes (`ctx.app` of connectMcp): `before` may
 * answer instead of the route (a 429, a lost connection), `after` runs when the route has answered.
 */
export function interceptApp(
  app: FastifyInstance,
  hooks: { before?: (r: InjectCall) => unknown; after?: (r: InjectCall, res: Injected) => unknown },
): FastifyInstance {
  const inject = async (o: InjectCall) => {
    const instead = await hooks.before?.(o)
    if (instead) return instead as Injected
    const res = (await app.inject(o as never)) as unknown as Injected
    await hooks.after?.(o, res)
    return res
  }
  return new Proxy(app, {
    get(t, p) {
      if (p === 'inject') return inject
      const v = Reflect.get(t, p, t) as unknown
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
    },
  })
}

/** An error answer as the app would send it. */
export function errorAnswer(statusCode: number, code: string, message = 'Too many requests. Try again in a minute.') {
  const body = { error: { code, message } }
  return { statusCode, body: JSON.stringify(body), json: () => body }
}

const tag = () => randomUUID().slice(0, 8)

export interface TestUser extends AuthUser {
  cookie: string
}

export async function makeUser(name = 'u'): Promise<TestUser> {
  const [u] = await db
    .insert(schema.users)
    .values({ email: `${name}-${tag()}@t.t`, name, passwordHash: 'x' })
    .returning()
  const { token } = await createSession(u.id)
  return { id: u.id, email: u.email, name: u.name, isAdmin: u.isAdmin, cookie: `${SESSION_COOKIE}=${token}` }
}

export async function makeWorkspace(owner: { id: string }, members: { id: string }[] = [], name = `WS ${tag()}`) {
  // the invite code is stored as its hash plus a sealed copy, like the routes do (docs/adr/1110-*)
  const id = randomUUID()
  const [ws] = await db
    .insert(schema.workspaces)
    .values({ id, name, ...(await generateInviteCodeColumns(db, id)) })
    .returning()
  await db.insert(schema.workspaceMembers).values([
    { workspaceId: ws.id, userId: owner.id, role: 'owner' as const },
    ...members.map((m) => ({ workspaceId: ws.id, userId: m.id, role: 'member' as const })),
  ])
  return ws
}

/** A doc page with the given blocks stored in page_docs (indexes are NOT built; call the indexer). */
export async function makeDocPage(
  workspaceId: string,
  by: string,
  title: string,
  blocks: AnyBlock[],
  extra: Partial<typeof schema.pages.$inferInsert> = {},
) {
  const [p] = await db
    .insert(schema.pages)
    .values({ workspaceId, title, createdBy: by, kind: 'doc', ...extra })
    .returning()
  await db.insert(schema.pageDocs).values({ pageId: p.id, state: blocksToStateBuffer(blocks) })
  return p
}

/**
 * Mint an OAuth access token for `user` (a grant on a throwaway client). `scope` is stored as
 * given (null = legacy grant without a scope).
 */
export async function mintToken(user: { id: string }, scope: string | null = 'notes', clientName = 'Test Agent') {
  const clientId = `test-${tag()}${tag()}`
  await db.insert(schema.oauthClients).values({ id: clientId, name: clientName, redirectUris: ['https://example.com/cb'] })
  const token = randomBytes(24).toString('base64url')
  const refresh = randomBytes(24).toString('base64url')
  const now = Date.now()
  await db.insert(schema.oauthGrants).values({
    clientId,
    userId: user.id,
    scope,
    accessHash: sha256(token),
    accessExpiresAt: new Date(now + 3_600_000),
    refreshHash: sha256(refresh),
    refreshExpiresAt: new Date(now + 86_400_000),
  })
  return token
}

/**
 * An MCP client talking to buildMcpServer in memory. `ctxOverrides` lets a test set fields the
 * /mcp handler would normally derive from the token (e.g. canWrite, user.via).
 */
export async function connectMcp(
  app: FastifyInstance,
  user: AuthUser,
  token: string,
  ctxOverrides: Partial<ToolCtx> = {},
) {
  const ctx: ToolCtx = {
    app,
    token,
    ip: '127.0.0.1',
    user,
    origin: 'https://notes.example.com',
    canWrite: true,
    ...ctxOverrides,
  }
  const server = buildMcpServer(ctx)
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await server.connect(serverT)
  const client = new Client({ name: 'inkling-test', version: '1.0.0' })
  await client.connect(clientT)
  /** Call a tool; returns its text (joined) and isError. */
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as {
      content?: { type: string; text?: string }[]
      isError?: boolean
    }
    const out = (res.content ?? []).map((c) => c.text ?? '').join('\n')
    return { text: out, isError: res.isError === true }
  }
  const close = async () => {
    await client.close()
    await server.close()
  }
  return { client, tool, close, ctx }
}
