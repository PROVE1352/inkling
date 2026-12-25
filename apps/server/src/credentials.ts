import { randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { AUTOMATION_RUN_HEADER } from './automations/context'

/**
 * Which credential a request presents. Pure (no settings, no database), because two places must agree
 * on it: auth.ts identify(), which turns it into a user, and the request limit (requestLimit.ts), which
 * runs earlier and counts by it. If they read the headers differently, a request could be counted
 * against one person and answered for another (docs/adr/2660-*).
 */

export const SESSION_COOKIE = 'inkling_sid'

/**
 * In-process secret attached only when the MCP handler calls REST routes via app.inject.
 * Bearer tokens are accepted only together with this header → using a token against REST directly
 * from outside gets 401, so a token can do no more than the MCP tool surface allows (no permanent
 * deletion, member management, etc.).
 */
export const MCP_INTERNAL_HEADER = 'x-inkling-mcp-internal'
export const MCP_INTERNAL_SECRET = randomBytes(32).toString('base64url')

export function readBearer(header: string | undefined): string | null {
  if (!header) return null
  const m = /^Bearer\s+(.*)$/i.exec(header.trim())
  if (!m) return null
  return m[1].trim()
}

export interface Credential {
  kind: 'automation' | 'bearer' | 'cookie'
  value: string
}

/** Automation run first, then a bearer (a cookie beside it is ignored, valid or not), then the session cookie. */
export function presentedCredential(req: FastifyRequest): Credential | null {
  const run = req.headers[AUTOMATION_RUN_HEADER]
  if (run !== undefined) return { kind: 'automation', value: typeof run === 'string' ? run : '' }
  const bearer = readBearer(req.headers.authorization)
  if (bearer !== null) return { kind: 'bearer', value: bearer }
  const sid = req.cookies?.[SESSION_COOKIE]
  return sid ? { kind: 'cookie', value: sid } : null
}
