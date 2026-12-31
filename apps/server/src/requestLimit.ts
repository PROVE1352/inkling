import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify'
import type { AuthUser } from './auth'
import { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET, presentedCredential, type Credential } from './credentials'
import { AppError } from './errors'
import { RATE_LIMIT_MESSAGE, tooMany } from './guard'
import { addressOf, forget, recall, remember, type Owner } from './rateLimitKey'

/**
 * Request limits (docs/adr/2660-*). A minute is a fixed window that starts with the first request in it.
 *
 *   general   every /api, /mcp, /oauth, /files and /.well-known route without a limit of its own
 *   a route's own (`config.rateLimit` without a keyGenerator): the same way of counting, a counter per route
 *   files     GET /files/:id (`config.personLimit`): a person in the browser has a counter for these alone, so
 *             a page of pictures or a PDF read in parts does not use up what the app needs. Connections,
 *             and any request before its credential is checked, count as in general.
 *   page work (chargePage, chargeExport): whole pages read and sections written count by the page's size as
 *             well, checked in the handler once the page is known (docs/adr/3060-*)
 *   with a keyGenerator (`addressKey`): counted by @fastify/rate-limit, per address, whoever asks
 *
 * How the first two count:
 *   - An owner (a person in the browser with all their sessions; an API token or AI connection, and all of
 *     an account's together) is charged only when this very request's credential was looked up and is
 *     theirs (credentialChecked). A credential that is not valid any more can cost its owner nothing.
 *   - Until then a request holds a place at its address, which it gives back when the owner is charged. A
 *     request without a credential, with a wrong one, or on a route that never looks, keeps the place, so
 *     made-up credentials run out like no credential at all.
 *   - A credential checked lately (rateLimitKey.ts) needs no place, so people at work are not stopped by
 *     whoever uses up their address, and it is refused before any query once its owner has used up a limit.
 *     Such a request holds one of its owner's KNOWN_UNCHECKED places instead; if it ends without a check
 *     (a route that asks for no sign-in, a session that is gone), the address is charged after all. With
 *     those places used up the owner's requests take a place at their address like a stranger's.
 *
 * In memory, per process, like the failure bans (guard.ts), which are separate and unchanged.
 */
export const WINDOW_MS = 60_000
/** One person in the browser, all sessions and devices. */
export const PERSON_PER_MINUTE = 600
/**
 * One person's files in the browser (GET /files/:id, docs/adr/2805-*). A page of 30 pictures asks 30 times
 * (docs/adr/2800-*), a PDF with scattered pages about 200 times. Bounds what one account can make the
 * server look up and read; a file is at most 25 MB, a part of one far less.
 */
export const PERSON_FILES_PER_MINUTE = 3000
/** One API token, one AI connection (a tool call is one request), or one person's automations. */
export const CONNECTION_PER_MINUTE = 300
/** All API tokens and AI connections of one account. */
export const ACCOUNT_CONNECTIONS_PER_MINUTE = 1200
/** REST requests the tool calls of one account make inside the server. */
export const TOOL_WORK_PER_MINUTE = 2400
/**
 * Reading a document whole, or changing it, takes longer the larger it is: it counts one for every 64 KB of its
 * stored state, 16 at most (docs/adr/3060-*). For one owner a minute:
 *   read            320: a page whose state has 1 MB or more 20 times, small ones as often as the other limits let it
 *   section         480: 30 times for one section, and
 *   sections        480: 30 times for several at once, small pages 120 times together (SECTION_WRITES)
 * For large pages these are the numbers one connection had before sizes counted, so nobody can cause more work than then.
 * All connections of an account together have four times as much, as with requests.
 */
export const PAGE_UNIT_BYTES = 64 * 1024
export const PAGE_UNITS_MAX = 16
export const PAGE_WORK_PER_MINUTE = { read: 320, section: 480, sections: 480 } as const
/** `config.rateLimit` of the routes that write sections, one counter for both; large pages by their size too. */
export const SECTION_WRITES = { max: 120, timeWindow: '1 minute', groupId: 'sections' }
/** Downloads (zip, a database as one table, a file with its charts as tables) of one owner. */
export const EXPORTS_PER_MINUTE = 20
/** One address: requests without a credential and with a refused one. */
export const ADDRESS_PER_MINUTE = 300
/**
 * One address: the same, plus the requests whose credential is being checked, so a room full of people
 * opening the app after a restart is not refused. A route's own limit has no such room.
 */
export const ADDRESS_UNCHECKED = 1200
/** One owner: requests let past the address on the strength of an earlier check and not checked (yet) themselves. */
export const KNOWN_UNCHECKED = 100

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Set by registerRequestLimit from a `rateLimit` without a keyGenerator: requests a minute on this route (or its group). */
    ownLimit?: { max: number; route: string }
    /** A counter of its own for people in the browser; everyone else counts in general. */
    personLimit?: { max: number; name: string }
  }
}

interface Bucket {
  start: number
  n: number
  /** How many of `n` still wait for their credential's check (addresses, KNOWN_UNCHECKED places). */
  waiting: number
  warned: boolean
}

const MAX_BUCKETS = 20_000
const buckets = new Map<string, Bucket>()

function bucket(key: string, now: number): Bucket {
  let b = buckets.get(key)
  if (b && now - b.start >= WINDOW_MS) b = undefined
  b ??= { start: now, n: 0, waiting: 0, warned: false }
  // most recently used last; past the cap the longest unused goes
  buckets.delete(key)
  buckets.set(key, b)
  if (buckets.size > MAX_BUCKETS) for (const k of buckets.keys()) { buckets.delete(k); break }
  return b
}

const secondsLeft = (b: Bucket, now: number) => Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000))

interface Limit {
  key: string
  max: number
}

type OwnLimit = { max: number; route: string } | undefined

/** What a request with a credential still has to settle. */
interface Pending {
  reply: FastifyReply
  /** Where it holds its place: at its address, or among its owner's KNOWN_UNCHECKED. */
  place: Bucket
  /** The address to charge if it ends without a check; null when the place is there already. */
  address: Limit | null
}
const pending = new WeakMap<FastifyRequest, Pending>()

function headers(reply: FastifyReply, max: number, left: number, reset: number): void {
  reply.header('x-ratelimit-limit', max).header('x-ratelimit-remaining', Math.max(0, left)).header('x-ratelimit-reset', reset)
}

function refuse(req: FastifyRequest, reply: FastifyReply, { key, max }: Limit, b: Bucket, now: number): never {
  if (!b.warned) {
    b.warned = true // once a window; ids and addresses only, never a credential
    req.log?.warn(`[limit] ${key} reached ${max} requests a minute`)
  }
  headers(reply, max, 0, secondsLeft(b, now))
  throw tooMany(secondsLeft(b, now))
}

const isInternal = (req: FastifyRequest) => req.headers[MCP_INTERNAL_HEADER] === MCP_INTERNAL_SECRET

function limitsOf(req: FastifyRequest, owner: Owner): Limit[] {
  const own = req.routeOptions?.config?.ownLimit
  const person = owner.kind === 'user' ? req.routeOptions?.config?.personLimit : undefined
  const connection = owner.kind === 'token' || owner.kind === 'grant'
  const account: Limit = { key: `connections:${owner.userId}`, max: ACCOUNT_CONNECTIONS_PER_MINUTE }
  // What a tool call does inside: the call itself was counted at /mcp, so not towards the account again.
  if (isInternal(req)) return [own ? { key: `${owner.key} ${own.route}`, max: own.max } : { key: `work:${owner.userId}`, max: TOOL_WORK_PER_MINUTE }]
  const first = own
    ? { key: `${owner.key} ${own.route}`, max: own.max }
    : person
      ? { key: `${owner.key} ${person.name}`, max: person.max }
      : { key: owner.key, max: owner.kind === 'user' ? PERSON_PER_MINUTE : CONNECTION_PER_MINUTE }
  return connection ? [first, account] : [first]
}

/** 429 when `cost` more would pass one of `limits`. Charges nothing. */
function checkRoom(req: FastifyRequest, reply: FastifyReply, limits: Limit[], cost = 1): Bucket[] {
  const now = Date.now()
  return limits.map((l) => {
    const b = bucket(l.key, now)
    if (b.n + cost > l.max) refuse(req, reply, l, b, now)
    return b
  })
}

/** Charge `cost` requests to every one of `limits`, or to none and 429. */
function charge(req: FastifyRequest, reply: FastifyReply, limits: Limit[], cost = 1): void {
  const all = checkRoom(req, reply, limits, cost)
  for (const b of all) b.n += cost
  if (!reply.sent) headers(reply, limits[0].max, limits[0].max - all[0].n, secondsLeft(all[0], Date.now()))
}

/** The request is over, or its credential was refused: the address pays. */
function settleUnchecked(req: FastifyRequest): void {
  const p = pending.get(req)
  if (!p) return
  pending.delete(req)
  p.place.waiting--
  if (p.address) bucket(p.address.key, Date.now()).n++
}

/**
 * Static files (the SPA shell, hashed bundles, icons) are not counted: a first visit loads about 60 of
 * them. By the route Fastify resolved, not the raw URL: `/%61pi/auth/me` is the /api/auth/me route.
 */
const isStatic = (method: string, route: string) => method === 'GET' && !/^\/(api|mcp|oauth|files|collab|\.well-known)(\/|$)/.test(route)

async function onRequest(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const route = req.routeOptions
  // unknown URLs have no route; a limit with a key of its own is the plugin's
  if (!route?.url || route.config?.rateLimit || (!route.config?.ownLimit && isStatic(req.method, route.url))) return
  const own: OwnLimit = route.config?.ownLimit
  const address: Limit = own ? { key: `address:${addressOf(req)} ${own.route}`, max: own.max } : { key: `address:${addressOf(req)}`, max: ADDRESS_PER_MINUTE }
  const credential = presentedCredential(req)
  const now = Date.now()
  const hold = (place: Bucket, address: Limit | null) => {
    place.waiting++
    pending.set(req, { reply, place, address })
    // a client that hangs up, or a route that never checks the credential
    reply.raw.once('close', () => settleUnchecked(req))
  }
  const owner = recall(credential)
  if (owner) {
    const limits = limitsOf(req, owner)
    const [first] = checkRoom(req, reply, limits)
    const known = bucket(`unchecked:${owner.key}`, now)
    if (known.n < KNOWN_UNCHECKED) {
      known.n++
      hold(known, address)
      headers(reply, limits[0].max, limits[0].max - first.n, secondsLeft(first, now)) // once it is charged: less one
      return
    }
  }
  const b = bucket(address.key, now)
  if (b.n - b.waiting >= address.max) refuse(req, reply, address, b, now)
  const most = own ? own.max : ADDRESS_UNCHECKED
  if (credential && b.n >= most) refuse(req, reply, { ...address, max: most }, b, now)
  b.n++
  if (credential) hold(b, null)
  headers(reply, address.max, address.max - (b.n - b.waiting), secondsLeft(b, now))
}

function ownerOf(user: AuthUser, credential?: Credential): Owner {
  const [kind, id] = credential?.kind === 'automation'
    ? (['automation', user.id] as const)
    : user.grantId
      ? (['grant', user.grantId] as const)
      : user.tokenId
        ? (['token', user.tokenId] as const)
        : (['user', user.id] as const)
  return { kind, key: `${kind}:${id}`, userId: user.id }
}

/**
 * The credential was looked up and belongs to `user`. Called wherever that happens for a request
 * (auth.ts identify, mcp.ts): the owner is charged now and the place is given back. When the owner has
 * used up a limit: 429, and the place stays taken, so a repeated lookup is not free.
 */
export function credentialChecked(req: FastifyRequest, credential: Credential, user: AuthUser): void {
  const owner = ownerOf(user, credential)
  remember(credential, owner)
  const p = pending.get(req)
  if (!p) return // counted already, or a route the plugin counts
  pending.delete(req)
  p.place.waiting--
  charge(req, p.reply, limitsOf(req, owner))
  p.place.n--
}

/** The credential was looked up among those of `kind` and is nobody's. */
export function credentialRefused(req: FastifyRequest, credential: Credential, kind: Owner['kind']): void {
  forget(credential, kind)
  settleUnchecked(req)
}

/** `extra` more requests carried by this one: the further messages of a JSON-RPC batch at /mcp. */
export function chargeExtra(req: FastifyRequest, reply: FastifyReply, user: AuthUser, extra: number): void {
  if (extra > 0) charge(req, reply, limitsOf(req, ownerOf(user)), extra)
}

/**
 * A part of a route that costs more than the rest of it, counted per person a minute whatever credential
 * comes along: 429 past `max`.
 */
export function countForPerson(userId: string, what: string, max: number): void {
  const now = Date.now()
  const b = bucket(`person:${userId} ${what}`, now)
  if (b.n >= max) throw tooMany(secondsLeft(b, now))
  b.n++
}

/** Reading or changing a whole document whose stored state has `bytes` bytes: 429 when its owner did too much of it. */
export function chargePage(req: FastifyRequest, reply: FastifyReply, user: AuthUser, what: keyof typeof PAGE_WORK_PER_MINUTE, bytes: number): void {
  const owner = ownerOf(user)
  const max = PAGE_WORK_PER_MINUTE[what]
  const limits: Limit[] = [{ key: `${owner.key} pages ${what}`, max }]
  if (owner.kind !== 'user') limits.push({ key: `connections:${owner.userId} pages ${what}`, max: max * (ACCOUNT_CONNECTIONS_PER_MINUTE / CONNECTION_PER_MINUTE) })
  chargeWork(req, reply, limits, Math.min(PAGE_UNITS_MAX, Math.max(1, Math.ceil(bytes / PAGE_UNIT_BYTES))))
}

/** An export whose cost does not follow from the page's own size. */
export function chargeExport(req: FastifyRequest, reply: FastifyReply, user: AuthUser): void {
  chargeWork(req, reply, [{ key: `${ownerOf(user).key} export`, max: EXPORTS_PER_MINUTE }])
}

/** Like charge, but the answer's headers go on telling about requests. */
function chargeWork(req: FastifyRequest, reply: FastifyReply, limits: Limit[], cost = 1): void {
  for (const b of checkRoom(req, reply, limits, cost)) b.n += cost
}

/** A route's own limit without a keyGenerator is counted here, not by the plugin. Routes with the same `groupId` share a counter. */
function takeOwnLimit(route: RouteOptions): void {
  const config = route.config as { rateLimit?: { max?: unknown; timeWindow?: unknown; keyGenerator?: unknown; groupId?: string } } | undefined
  const r = config?.rateLimit
  if (!r || r.keyGenerator) return
  if (typeof r.max !== 'number' || r.timeWindow !== '1 minute') throw new Error(`${route.url}: a rateLimit is { max: <number>, timeWindow: '1 minute' }`)
  // GET and the HEAD route Fastify adds for it are one route
  const method = [route.method].flat().map((m) => (m === 'HEAD' ? 'GET' : m)).join(',')
  route.config = { ...route.config, rateLimit: undefined, ownLimit: { max: r.max, route: r.groupId ?? `${method} ${route.url}` } } as RouteOptions['config']
}

/** Both limits, and the plugin for the routes with a key of their own. After @fastify/cookie, before the routes. */
export async function registerRequestLimit(app: FastifyInstance): Promise<void> {
  app.addHook('onRoute', takeOwnLimit)
  await app.register(import('@fastify/rate-limit'), {
    global: false,
    timeWindow: WINDOW_MS,
    // The plugin throws this return value → the app's error handler answers {error:{code,message}}.
    errorResponseBuilder: () => new AppError(429, 'RATE_LIMITED', RATE_LIMIT_MESSAGE),
    keyGenerator: addressOf,
  })
  app.addHook('onRequest', onRequest)
  app.addHook('onResponse', async (req) => settleUnchecked(req))
}

/** Tests: start with empty counters. */
export const resetRequestLimits = (): void => buckets.clear()
