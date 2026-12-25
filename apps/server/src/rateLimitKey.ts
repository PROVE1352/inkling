import { createHmac, randomBytes } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import { automationRunUser } from './automations/context'
import type { Credential } from './credentials'
import { ipPrefixKey } from './ipPrefix'

/**
 * Whose a credential is, as far as counting goes (docs/adr/2660-*). The request limit runs on onRequest,
 * before a credential is looked up, so this module remembers which credentials were found valid a short
 * while ago and whose they are.
 *
 * It is a hint, nothing more. It lets the limit refuse an owner who has used up a limit without a query,
 * and it keeps people at work going when someone else uses up their address. Nobody is charged because of
 * it (that takes this request's own lookup, requestLimit.ts credentialChecked), and every request still
 * looks its credential up (auth.ts, mcp.ts).
 */

/** Who a checked credential belongs to. */
export interface Owner {
  kind: 'user' | 'token' | 'grant' | 'automation'
  /** `user:` a person in the browser, `token:` an API token, `grant:` an AI connection, `automation:` a person's database automations. */
  key: string
  userId: string
}

/** How long a checked credential is remembered; every further check renews it. */
export const REMEMBER_MS = 15 * 60_000
const MAX_REMEMBERED = 20_000

const remembered = new Map<string, { owner: Owner; until: number }>()

/** Keyed hash with a key made at boot: neither the credential nor a hash that could be looked up elsewhere stays in memory. */
const hashKey = randomBytes(32)
const fingerprint = (c: Credential) => createHmac('sha256', hashKey).update(`${c.kind}:${c.value}`).digest('base64url').slice(0, 22)

export function remember(c: Credential, owner: Owner, now = Date.now()): void {
  if (c.kind === 'automation') return // one token per action, known from the run itself
  const key = fingerprint(c)
  remembered.delete(key)
  remembered.set(key, { owner, until: now + REMEMBER_MS })
  // oldest check first; only valid credentials get in, so made-up ones cannot push anyone out
  if (remembered.size > MAX_REMEMBERED) for (const k of remembered.keys()) { remembered.delete(k); break }
}

/**
 * The credential was looked up among the credentials of `kind` and is not there. An entry of another kind
 * stays: an API token sent to /mcp is no AI connection, but it is still a valid API token.
 */
export function forget(c: Credential, kind: Owner['kind']): void {
  const key = fingerprint(c)
  if (remembered.get(key)?.owner.kind === kind) remembered.delete(key)
}

/** Sessions, connections or tokens were deleted: owner keys (`grant:<id>`, `token:<id>`, `user:<id>`). */
export function forgetOwners(keys: string[]): void {
  if (!keys.length) return
  const gone = new Set(keys)
  for (const [k, r] of remembered) if (gone.has(r.owner.key)) remembered.delete(k)
}

/** Everything of one account: password change, sign-out everywhere, account deletion. */
export function forgetAccount(userId: string): void {
  for (const [k, r] of remembered) if (r.owner.userId === userId) remembered.delete(k)
}

/** Whose credential this was at its last check, or null when that is too long ago (or there is none). */
export function recall(c: Credential | null, now = Date.now()): Owner | null {
  if (!c) return null
  if (c.kind === 'automation') {
    const user = automationRunUser(c.value)
    return user ? { kind: 'automation', key: `automation:${user.id}`, userId: user.id } : null
  }
  const key = fingerprint(c)
  const r = remembered.get(key)
  if (!r) return null
  if (r.until <= now) {
    remembered.delete(key)
    return null
  }
  return r.owner
}

/** The address a request counts by: IPv4 as is (a mapped one too), IPv6 as its /64 (docs/adr/2537-*). */
export const addressOf = (req: FastifyRequest): string => ipPrefixKey(req.ip, 64)

/**
 * Key for a route's own limit when it has to hold for the address whatever credential comes along: routes
 * reached without signing in (sign-in, sign-up, OAuth registration and token, OIDC, public links and
 * forms, iCal feeds, share previews), and codes that can be guessed by anyone with an account (invite
 * codes). Without it a route's limit is per person or connection (requestLimit.ts), so many accounts or
 * tokens would bring many budgets (0.25.4 security fix A-F1). `scope` keeps the keys of different routes
 * apart in logs; each route has its own counter anyway. rateLimitByAddress.test.ts fails for a new
 * unauthenticated route without it.
 */
export function addressKey(scope: string): (req: FastifyRequest) => string {
  return (req) => `${scope}-${addressOf(req)}`
}
