import { hash, verify } from '@node-rs/argon2'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from 'fastify'
import { runAsAgent, runAsConnection } from './agentAccess'
import { db } from './db/index'
import { sessions, users } from './db/schema'
import { env } from './env'
import { forbidden, unauthorized } from './errors'
import { canWriteFromScopes, getBearerUser } from './oauth'
import { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET, presentedCredential, SESSION_COOKIE } from './credentials'
import { credentialChecked, credentialRefused } from './requestLimit'
import { forget } from './rateLimitKey'
import { hashSessionToken, mayBeLegacyToken } from './sessionTokens'
import { getApiTokenUser, isApiTokenShaped } from './apiTokens'
import { AGENT_TOKEN_PREFIX } from '@inkling/shared'
import { assertNotBanned, recordFailure } from './guard'
import { inHashLine, type HashFor } from './hashGate'
import { runInRange } from './tokenRange'
import { hasGrantsSql, peopleScopeFor, runAsGuest } from './pageGrants'
import { runAsAi } from './aiScope'
import { assertBearerRouteAllowed } from './tokenPolicy'
import { hasRequestGates, runRequestGatesForRequest } from './requestGates'
import type { RangeScope } from './tokenRange'
import { newSessionToken } from './util'
import { automationRunUser } from './automations/context'
import type { AutomationMarker } from './context/attribution'

export { SESSION_COOKIE }
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

export interface AuthUser {
  id: string
  email: string
  name: string
  isAdmin: boolean
  /**
   * Set only for MCP (OAuth bearer) requests: the OAuth client's display name, sanitized and
   * length-capped, so writes can be labelled "<user> (via <client>)" (docs/adr/0936-*).
   */
  via?: string | null
  /**
   * Set only for MCP (OAuth bearer) requests: the grant's stored scope string ('' = legacy/full).
   * Decide write access with canWriteFromScopes(scope) (docs/adr/0935-*).
   */
  scope?: string
  /** Set only for MCP (OAuth bearer) requests: the connection (grant) id (docs/adr/0947-*). */
  grantId?: string
  /** Set only for MCP (OAuth bearer) requests: the registered OAuth client id (docs/adr/0947-*). */
  clientId?: string
  /** Set only for personal API token requests (docs/adr/1201-*): the token's id. */
  tokenId?: string
  /**
   * Bearer requests only: the connection's range (docs/adr/1200-*); null or absent = everything the
   * user can see. requireUser runs the request inside it (tokenRange.ts).
   */
  range?: RangeScope | null
  /**
   * The account has rows in page_grants (docs/adr/1250-*), read in the user lookup statement.
   * requireUser then loads the guest scope (pageGrants.ts); false/absent = no extra statement.
   */
  hasGrants?: boolean
  /**
   * Bearer requests only: some page is hidden from AI connections in a workspace of the person
   * (docs/adr/2761-*), read in the token lookup. false = nothing to leave out; absent = not looked up,
   * which counts as true (aiScope.ts).
   */
  aiHidden?: boolean
  /**
   * Set only for the requests a database automation run makes as its rule's author
   * (automations/context.ts, docs/adr/2241-*): the loop marker its writes carry into the change log.
   */
  automation?: AutomationMarker
}

// Add the authenticated user to FastifyRequest (declaration merging)
declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser
    /**
     * How the request authenticated: 'bearer' = an MCP OAuth access token (through /mcp only) or a
     * personal API token (`user.tokenId` set). Both are refused by every browser-only route
     * (`authVia !== 'cookie'`) and by the admin API.
     */
    authVia?: 'cookie' | 'bearer'
  }
  interface FastifyContextConfig {
    /**
     * A non-GET route that never changes data (e.g. POST /workspaces/:id/query). Read-only MCP
     * tokens may call it; every other non-GET/HEAD route answers them 403 (docs/adr/0935-*).
     */
    bearerReadOnlyOk?: boolean
  }
}

/** The 403 a read-only MCP token gets on a write route (the MCP tools answer earlier, in wrapWrite). */
export const READ_ONLY_TOKEN_MESSAGE =
  "This connection is read-only (scope 'read'). Reconnect the Inkling connector and allow write access to edit notes"

/** The 403 a read-only personal API token gets on a write route (docs/adr/1201-*). */
export const READ_ONLY_API_TOKEN_MESSAGE =
  'This API token is read-only. Make a read and write token in Settings > Connections to change notes'

// ---------------------------------------------------------------------------
// Password hashing (@node-rs/argon2 default options), a few at a time (hashGate.ts): both can throw 429.
// A route passes its request, which decides whose place in the line it is (hashLine.test.ts checks).
// ---------------------------------------------------------------------------

export function hashPassword(password: string, req: HashFor = null): Promise<string> {
  return inHashLine(req, () => hash(password))
}

export function verifyPassword(hashed: string, password: string, req: HashFor = null): Promise<boolean> {
  return inHashLine(req, () => verify(hashed, password))
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/**
 * Issue a session. Returns the raw token for the cookie; the database keeps only its SHA-256
 * (C-L7, docs/adr/1060-*).
 */
export async function createSession(
  userId: string,
  opts: {
    expectPasswordHash?: string
    /** What the sign-in rests on instead of the password, looked up under the account's lock; false refuses. */
    holds?: (tx: Tx) => Promise<boolean>
  } = {},
): Promise<{ token: string; expiresAt: Date }> {
  const token = newSessionToken()
  const tokenHash = hashSessionToken(token)
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)
  const { holds } = opts
  if (holds) {
    await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('share')
      if (!(await holds(tx))) throw unauthorized('This sign-in was just disconnected. Sign in again.')
      await tx.insert(sessions).values({ token: tokenHash, userId, expiresAt })
    })
    return { token, expiresAt }
  }
  if (opts.expectPasswordHash === undefined) {
    await db.insert(sessions).values({ token: tokenHash, userId, expiresAt })
    return { token, expiresAt }
  }
  // Password login (A-M3): argon2 verification takes ~100 ms, and a password reset committing in
  // that window deletes every session — but not one inserted after it. Insert only while the
  // hash that was just verified is still the stored one; otherwise the login is rejected.
  // FOR SHARE waits for a password change that has not committed yet and then reads its hash:
  // without it the old hash is still seen and the session outlives the change (docs/adr/2845-*).
  const rows = (await db.execute(sql`
    INSERT INTO sessions (token, user_id, expires_at)
    SELECT ${tokenHash}, u.id, ${expiresAt.toISOString()}::timestamptz FROM users u
     WHERE u.id = ${userId} AND u.password_hash = ${opts.expectPasswordHash}
       FOR SHARE OF u
    RETURNING token
  `)) as unknown as { token: string }[]
  if (rows.length === 0) throw unauthorized('Your password was just changed. Sign in again.')
  return { token, expiresAt }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * First step of a transaction that makes a credential for the signed-in person (an API or agent token,
 * an OAuth code, a calendar link, a linked sign-in). A password change deletes the account's sessions
 * and credentials; a request that was let in just before it must not leave a new one behind it. The
 * account's lock waits for such a change, and the session is looked up after it (docs/adr/2845-*).
 */
export async function assertSessionLives(tx: Tx, req: FastifyRequest, userId = getUser(req).id): Promise<void> {
  const token = req.cookies?.[SESSION_COOKIE]
  if (!token) throw unauthorized()
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('share')
  // a statement of its own: one that waited for the lock would still see the deleted session
  const live = await tx
    .select({ t: sessions.token })
    .from(sessions)
    .where(and(eq(sessions.token, hashSessionToken(token)), eq(sessions.userId, userId)))
    .limit(1)
  if (live.length === 0) throw unauthorized('Your password was just changed. Sign in again.')
}

/**
 * Cookie value → user. Looked up by the token's hash; the equality match on a SHA-256 of a
 * 256-bit random value leaks nothing useful through timing. A legacy plaintext row (inserted by an
 * older deploy/cli-token.sh after the boot pass) also matches once and is hashed in place.
 */
export async function getSessionUser(token: string): Promise<AuthUser | null> {
  const tokenHash = hashSessionToken(token)
  const keys = mayBeLegacyToken(token) ? [tokenHash, token] : [tokenHash]
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      isAdmin: users.isAdmin,
      expiresAt: sessions.expiresAt,
      stored: sessions.token,
      hasGrants: hasGrantsSql(users.id),
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    // a trial account past its time is signed out at once, before the hourly job deletes it (docs/adr/2555-*)
    .where(and(inArray(sessions.token, keys), sql`(NOT ${users.trial} OR ${users.expiresAt} IS NULL OR ${users.expiresAt} >= now())`))
    .limit(1)

  const row = rows[0]
  if (!row) return null

  // Delete an expired session and treat the request as unauthenticated
  if (row.expiresAt.getTime() <= Date.now()) {
    await db.delete(sessions).where(eq(sessions.token, row.stored))
    return null
  }

  if (row.stored !== tokenHash) {
    await db.update(sessions).set({ token: tokenHash }).where(eq(sessions.token, row.stored))
  }

  return { id: row.id, email: row.email, name: row.name, isAdmin: row.isAdmin, ...(row.hasGrants ? { hasGrants: true } : {}) }
}

export async function destroySession(token: string): Promise<void> {
  const tokenHash = hashSessionToken(token)
  const keys = mayBeLegacyToken(token) ? [tokenHash, token] : [tokenHash]
  await db.delete(sessions).where(inArray(sessions.token, keys))
  forget({ kind: 'cookie', value: token }, 'user') // the request limit's memory (docs/adr/2660-*)
}

// ---------------------------------------------------------------------------
// Cookies
// ---------------------------------------------------------------------------

export function setSessionCookie(
  reply: FastifyReply,
  token: string,
  expiresAt: Date,
): void {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: env.cookieSecure,
    expires: expiresAt,
  })
}

export function clearSessionCookie(reply: FastifyReply): void {
  reply.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: env.cookieSecure,
  })
}

// ---------------------------------------------------------------------------
// preHandler / helpers
// ---------------------------------------------------------------------------

/**
 * Fastify preHandler: cookie → session → req.user, 401 on failure.
 * With `Authorization: Bearer <MCP OAuth access token>` only that token is used, not the cookie
 * (MCP tools call the existing REST routes via app.inject, so visibility/membership checks apply
 * unchanged). The cookie path is unchanged (browsers never attach a bearer token automatically,
 * so the CSRF surface does not grow).
 */
export function requireUser(req: FastifyRequest): Promise<void>
export function requireUser(req: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction): void
export function requireUser(
  req: FastifyRequest,
  _reply?: FastifyReply,
  done?: HookHandlerDoneFunction,
): Promise<void> | void {
  const auth = authenticate(req)
  // Called directly (`await requireUser(req)`): no agent scope is needed by the caller.
  if (!done) return auth
  // As a preHandler: continue the request inside the agent scope for bearer requests, so
  // requireMembership / findVisiblePage can enforce per-workspace agent blocks (docs/adr/0947-*).
  // The scope has to be entered here, around `done`: the handler runs from inside that call.
  // A limited connection (docs/adr/1200-*) also runs inside its range, for OAuth grants and API
  // tokens alike; the access checks (requireMembership, visibleTo, agentAllowedSql) read it.
  auth
    // Page rows of the account (docs/adr/1252-*), read in the user lookup: with rows, continue inside
    // its guest scope, so visibleTo / pageInRangeSql narrow the workspaces where it is not a member
    // (for tokens: hide them, docs/adr/1253-*). Without rows the scope only says so (no statement).
    .then(() => (req.user ? peopleScopeFor(req.user.id, !!req.user.hasGrants, req.authVia !== 'cookie') : null))
    .then(
    (guest) => {
      const u = req.user
      const inner = u?.range ? () => runInRange(u.range!, () => done()) : () => done()
      const viaGuest = guest ? () => runAsGuest(guest, inner) : inner
      // Every bearer connection (grant or API token) runs in its connection scope: the suggest-only
      // rule after flagged content reads it (docs/adr/2040-*).
      const conn = req.authVia === 'bearer' && u ? (u.grantId ? `grant:${u.grantId}` : u.tokenId ? `token:${u.tokenId}` : null) : null
      const next = conn
        ? () =>
            runAsConnection(
              {
                key: conn,
                userId: u!.id,
                writes: req.method !== 'GET' && req.method !== 'HEAD' && req.routeOptions?.config?.bearerReadOnlyOk !== true,
                route: req.routeOptions?.url ?? '',
                memo: new Map(),
              },
              // pages hidden from AI connections do not exist for it (docs/adr/2761-*)
              () => runAsAi({ userId: u!.id, hidden: u!.aiHidden }, viaGuest),
            )
        : viaGuest
      if (req.authVia === 'bearer' && u?.grantId && u.clientId) {
        runAsAgent({ userId: u.id, grantId: u.grantId, clientId: u.clientId, clientName: u.via ?? null }, next)
      } else {
        next()
      }
    },
    (err: Error) => done(err),
  )
}

async function authenticate(req: FastifyRequest): Promise<void> {
  await identify(req)
  // Request gates (docs/adr/2502-*): every authenticated REST request, cookie and bearer alike.
  if (hasRequestGates()) await runRequestGatesForRequest(req)
}

async function identify(req: FastifyRequest): Promise<void> {
  // A database automation run (docs/adr/2241-*): an in-process inject carrying a one-run token that
  // only this process knows; the run is its rule's author, as a non-browser client.
  const credential = presentedCredential(req)
  if (credential?.kind === 'automation') {
    const user = automationRunUser(credential.value)
    if (!user) throw unauthorized()
    credentialChecked(req, credential, user)
    req.user = user
    req.authVia = 'bearer'
    return
  }
  const bearer = credential?.kind === 'bearer' ? credential.value : null
  if (credential && bearer !== null && isApiTokenShaped(bearer)) {
    // Personal API token (docs/adr/1201-*): the REST API from outside, as its owner, within its
    // scope and range. Not an agent connection: agent blocks, agent lock rules and "via" labels are
    // for OAuth clients (docs/adr/0947-*, 0971-*), so writes read as the person's own.
    assertNotBanned(req)
    const user = await getApiTokenUser(bearer, req.ip)
    if (!user) {
      credentialRefused(req, credential, 'token')
      await recordFailure(req, 'api-token')
      throw unauthorized('Invalid or expired API token')
    }
    credentialChecked(req, credential, user)
    req.user = user
    req.authVia = 'bearer'
    if (
      !canWriteFromScopes(user.scope) &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.routeOptions?.config?.bearerReadOnlyOk !== true
    ) {
      throw forbidden(READ_ONLY_API_TOKEN_MESSAGE)
    }
    // Browser-only routes and routes that reach past the token's range (tokenPolicy.ts).
    assertBearerRouteAllowed(req, user.range)
    return
  }
  if (credential && bearer !== null) {
    // The token is valid only in the /mcp handler's internal inject; direct REST use from outside is refused.
    // Agent connection tokens (`ink_agt_`, docs/adr/2060-*) are OAuth grants of kind 'token': the same rule.
    if (req.headers[MCP_INTERNAL_HEADER] !== MCP_INTERNAL_SECRET) {
      throw unauthorized(
        bearer.startsWith(AGENT_TOKEN_PREFIX)
          ? 'Agent connection tokens can only be used at /mcp; use a personal API token for the REST API'
          : 'MCP access tokens can only be used at /mcp',
      )
    }
    const user = bearer ? await getBearerUser(bearer) : null
    if (!user) {
      credentialRefused(req, credential, 'grant')
      throw unauthorized('Invalid access token')
    }
    credentialChecked(req, credential, user)
    req.user = user
    req.authVia = 'bearer'
    // Defense in depth for read-only tokens: wrapWrite already refuses write tools, but any write
    // that reaches REST through inject (a future tool forgetting wrapWrite) is refused here too.
    if (
      !canWriteFromScopes(user.scope) &&
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      req.routeOptions?.config?.bearerReadOnlyOk !== true
    ) {
      throw forbidden(READ_ONLY_TOKEN_MESSAGE)
    }
    // Same route rules as API tokens (no MCP tool calls these; this is the backstop).
    assertBearerRouteAllowed(req, user.range)
    return
  }
  if (!credential) throw unauthorized()
  const user = await getSessionUser(credential.value)
  if (!user) {
    credentialRefused(req, credential, 'user')
    throw unauthorized()
  }
  credentialChecked(req, credential, user)
  req.user = user
  req.authVia = 'cookie'
}

/** requireUser + admin check: preHandler for operator endpoints such as signup-key management */
export async function requireAdmin(req: FastifyRequest): Promise<void> {
  await requireUser(req)
  // MCP tokens never open the operator (admin) API: browser sessions only.
  if (req.authVia !== 'cookie') throw forbidden('Admins only')
  if (!req.user?.isAdmin) throw forbidden('Admins only')
}

/** Safely take req.user after requireUser. */
export function getUser(req: FastifyRequest): AuthUser {
  if (!req.user) throw unauthorized()
  return req.user
}
