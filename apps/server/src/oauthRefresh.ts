import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from './db/index'
import { oauthGrants } from './db/schema'
import { ACCESS_TOKEN_TTL_MS, newOpaqueToken, REFRESH_TOKEN_TTL_MS, sha256 } from './oauth'

/**
 * Refresh token rotation and what an already used refresh token means (docs/adr/2790-*).
 *
 * A used token that comes back is theft (RFC 9700 §4.14.2) unless its answer was lost on the way: it is
 * the token before the current one, at most REPLAY_WINDOW_MS after it was exchanged, and nobody has used
 * the access token of that exchange. Only then a new pair is handed out, and the unseen pair dies.
 * Time alone is not enough: a thief who spends the token just before the owner does would pass.
 * Every other spent token of a connection, however old, ends it.
 */
export const REPLAY_WINDOW_MS = 60_000

const TOKEN_RE = /^ink_rt_([0-9a-f]{32})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/

/** The key a connection signs its refresh tokens with (`oauth_grants.token_prefix` of an OAuth grant). */
export const newRefreshKey = (): string => randomBytes(32).toString('base64url')

const sign = (key: string, grantId: string, random: string): Buffer =>
  createHmac('sha256', Buffer.from(key, 'base64url')).update(`refresh|v1|${grantId}|${random}`).digest()

/**
 * `ink_rt_<grant id>.<random>.<signature>`. The signature lets the server recognise every refresh token it
 * ever issued for a connection without keeping them. It takes the whole token: the id is on the Connections
 * screen, and the start of an old token may be in a log. Tokens issued before 0.29 are only random.
 */
export function newRefreshToken(grantId: string, key: string): string {
  const random = randomBytes(32).toString('base64url')
  return `ink_rt_${grantId.replaceAll('-', '')}.${random}.${sign(key, grantId, random).toString('base64url')}`
}

function parseRefreshToken(token: string): { grantId: string; random: string; signature: Buffer } | null {
  const m = TOKEN_RE.exec(token)
  if (!m) return null
  return { grantId: m[1].replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'), random: m[2], signature: Buffer.from(m[3], 'base64url') }
}

type Grant = typeof oauthGrants.$inferSelect

/**
 * What `token` is to this grant: the current token, the one before it, or any older one, among them a pair
 * that was replaced before anyone was seen using it. Null: not a token of this grant, as far as can be told.
 */
function standing(grant: Grant, token: string): 'current' | 'previous' | 'older' | null {
  const hash = sha256(token)
  if (grant.refreshHash === hash) return 'current'
  if (grant.prevRefreshHash === hash) return 'previous'
  const parsed = parseRefreshToken(token)
  if (!parsed || parsed.grantId !== grant.id || grant.kind !== 'oauth' || !grant.tokenPrefix) return null
  const want = sign(grant.tokenPrefix, grant.id, parsed.random)
  return parsed.signature.length === want.length && timingSafeEqual(parsed.signature, want) ? 'older' : null
}

/** The grant this refresh token belongs to or belonged to, as far as the server still knows. */
export async function findRefreshGrant(token: string): Promise<{ grant: Grant; current: boolean } | null> {
  const hash = sha256(token)
  const [current] = await db.select().from(oauthGrants).where(eq(oauthGrants.refreshHash, hash)).limit(1)
  if (current) return { grant: current, current: true }
  const [previous] = await db.select().from(oauthGrants).where(eq(oauthGrants.prevRefreshHash, hash)).limit(1)
  if (previous) return { grant: previous, current: false }
  const parsed = parseRefreshToken(token)
  if (!parsed) return null
  const [named] = await db.select().from(oauthGrants).where(eq(oauthGrants.id, parsed.grantId)).limit(1)
  return named && standing(named, token) ? { grant: named, current: false } : null
}

/** When the current pair's first version was issued. A re-issue keeps the expiry, so the window does not slide. */
export const rotatedAt = (accessExpiresAt: Date): number => accessExpiresAt.getTime() - ACCESS_TOKEN_TTL_MS

/** Whether the answer that carried the current pair may have been lost: a recent exchange, and an unused access token. */
export function answerMayBeLost(grant: Pick<Grant, 'accessExpiresAt' | 'lastUsedAt'>, now: number): boolean {
  const at = rotatedAt(grant.accessExpiresAt)
  return now >= at && now - at <= REPLAY_WINDOW_MS && (!grant.lastUsedAt || grant.lastUsedAt.getTime() < at)
}

export type RefreshResult =
  | { kind: 'issued'; accessToken: string; refreshToken: string; expiresIn: number; scope: string | null }
  | { kind: 'refused' }
  /** A used token came back and it is not a lost answer: the connection was deleted. */
  | { kind: 'revoked' }

/**
 * Exchanges a refresh token. The row lock puts simultaneous requests in order, and everything is decided
 * from the locked row. `wasCurrent`: the token was the current one when the request came in; if another
 * request exchanged it since, this one is refused and nothing is deleted (as before 0.29).
 */
export async function exchangeRefreshToken(grantId: string, token: string, wasCurrent: boolean): Promise<RefreshResult> {
  return db.transaction(async (tx): Promise<RefreshResult> => {
    const [grant] = await tx.select().from(oauthGrants).where(eq(oauthGrants.id, grantId)).for('update')
    if (!grant || grant.kind !== 'oauth') return { kind: 'refused' }
    const is = standing(grant, token)
    if (!is) return { kind: 'refused' }
    if (is !== 'current' && wasCurrent) return { kind: 'refused' }

    const now = Date.now()
    // Without a key the current token is from before 0.29: once replaced it could not be recognised later.
    const lost = is === 'previous' && !!grant.tokenPrefix && answerMayBeLost(grant, now)
    if (is !== 'current' && !lost) {
      await tx.delete(oauthGrants).where(eq(oauthGrants.id, grant.id))
      return { kind: 'revoked' }
    }

    const key = grant.tokenPrefix ?? newRefreshKey()
    const accessToken = newOpaqueToken('ink_at_')
    const refreshToken = newRefreshToken(grant.id, key)
    const accessExpiresAt = lost ? grant.accessExpiresAt : new Date(now + ACCESS_TOKEN_TTL_MS)
    await tx
      .update(oauthGrants)
      .set({
        accessHash: sha256(accessToken),
        accessExpiresAt,
        refreshHash: sha256(refreshToken),
        prevRefreshHash: sha256(token),
        tokenPrefix: key,
        refreshExpiresAt: lost ? grant.refreshExpiresAt : new Date(now + REFRESH_TOKEN_TTL_MS),
      })
      .where(eq(oauthGrants.id, grant.id))
    return {
      kind: 'issued',
      accessToken,
      refreshToken,
      expiresIn: Math.floor((accessExpiresAt.getTime() - now) / 1000),
      scope: grant.scope,
    }
  })
}
