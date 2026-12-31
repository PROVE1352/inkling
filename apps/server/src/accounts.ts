import { randomBytes } from 'node:crypto'
import { and, count, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import { hashPassword } from './auth'
import { db } from './db/index'
import {
  apiTokens,
  icalTokens,
  oauthCodes,
  oauthGrants,
  emailVerifications,
  passwordResetCodes,
  passwordResetRequests,
  sessions,
  signupKeys,
  slackUserLinks,
  userIdentities,
  users,
} from './db/schema'
import { env, mailEnabled } from './env'
import { AppError } from './errors'
import { sha256 } from './oauth'
import { loginName, oidcEnabled } from './oidc'
import { closeUserConnections } from './liveConnections'
import { hashSignupKey } from './secretsAtRest'
import { hashSessionToken } from './sessionTokens'
import { newSignupKey } from './util'
import { forgetAccount, forgetOwners } from './rateLimitKey'

/**
 * Shared account-management helpers: password reset/change, reset codes, email verification,
 * admin protection. Kept here so the routes (routes/auth.ts, routes/admin.ts) and ops scripts
 * follow the same rules.
 */

export const RESET_CODE_TTL_MS = 24 * 60 * 60 * 1000
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000
/** How long after sign-up a single-use signup key also resets its person's password (docs/adr/2840-*). */
export const SIGNUP_KEY_RECOVERY_DAYS = 30
/** Least time between two mails a person can ask for: a reset code, a verification link. */
const RESET_MAIL_INTERVAL_S = 5 * 60
const VERIFY_MAIL_INTERVAL_S = 60

/** Email suffix of delegated-account mirrors (e.g. '@delegated.local') */
export const DELEGATED_EMAIL_SUFFIX = `@${env.delegatedEmailDomain}`

export const isDelegatedEmail = (email: string) =>
  email.toLowerCase().endsWith(DELEGATED_EMAIL_SUFFIX)

/** Name of the service that owns a non-local account's password (for messages). */
export const externalAccountName = (origin: string) =>
  origin === 'oidc' ? env.oidc.name : env.delegatedAuthName

/** Does REQUIRE_EMAIL_VERIFICATION actually apply? (With mail off there is no way to verify.) */
export const verificationEnforced = () => env.requireEmailVerification && mailEnabled

/**
 * Transaction advisory lock that serializes changes to the set of admins (delete, demote,
 * bootstrap promotion), so two admins deleting each other at once cannot leave zero admins.
 */
const ADMIN_LOCK_KEY = 4_651_201

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Exec = Pick<Tx, 'select' | 'delete'>

export async function withAdminLock<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${ADMIN_LOCK_KEY})`)
    return fn(tx)
  })
}

/**
 * New-install bootstrap: if there is no admin at all, promote this user to admin.
 * Does nothing when an admin already exists. true when promoted.
 */
export async function promoteIfNoAdmin(userId: string): Promise<boolean> {
  // Fast path: if an admin exists, finish without locking (this runs on every login).
  const any = await db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)).limit(1)
  if (any.length > 0) return false
  return withAdminLock(async (tx) => {
    const updated = await tx
      .update(users)
      .set({ isAdmin: true })
      .where(
        and(
          eq(users.id, userId),
          sql`not exists (select 1 from ${users} where ${users.isAdmin} = true)`,
        ),
      )
      .returning({ id: users.id })
    return updated.length > 0
  })
}

/**
 * promoteIfNoAdmin inside a transaction that just inserted the user (sign-up, docs/adr/2501-*): the
 * promotion commits with the account, so sign-up hooks that run later in the same transaction see
 * the final `isAdmin`. The admin lock is taken only when no admin exists, and held to the commit:
 * of two first sign-ups racing, the second sees the first one's admin once it gets the lock.
 */
export async function promoteIfNoAdminInTx(tx: Tx, userId: string): Promise<boolean> {
  const any = await tx.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)).limit(1)
  if (any.length > 0) return false
  await tx.execute(sql`select pg_advisory_xact_lock(${ADMIN_LOCK_KEY})`)
  const updated = await tx
    .update(users)
    .set({ isAdmin: true })
    .where(and(eq(users.id, userId), sql`not exists (select 1 from ${users} where ${users.isAdmin} = true)`))
    .returning({ id: users.id })
  return updated.length > 0
}

/** Mark pending reset requests as resolved */
export async function resolvePendingRequests(userId: string, by: string | null): Promise<void> {
  await db
    .update(passwordResetRequests)
    .set({ status: 'resolved', resolvedBy: by, resolvedAt: new Date() })
    .where(and(eq(passwordResetRequests.userId, userId), eq(passwordResetRequests.status, 'pending')))
}

/**
 * Replace the password + clean up sessions. With keepSessionToken only that session survives
 * (a self-service change). All outstanding reset codes are discarded and pending reset requests
 * are closed as resolved. With expectPasswordHash the change happens only while that hash, which the
 * caller just checked, is still the account's: a reset that finished meanwhile is not written over.
 * `reset`: set by someone who did not give the old password; returns the sign-ins it disconnected.
 */
export async function setPassword(
  userId: string,
  newPassword: string,
  opts: PasswordChange & { req?: FastifyRequest } = {},
): Promise<DisconnectedLogin[]> {
  const passwordHash = await hashPassword(newPassword, opts.req)
  const disconnected = await db.transaction((tx) => replacePassword(tx, userId, passwordHash, opts))
  forgetAccount(userId) // the request limit's memory of the deleted credentials (docs/adr/2660-*)
  // Collab sockets opened with a now-deleted session (docs/adr/0754-*).
  closeUserConnections(userId, { includeInbox: true, keepSessionToken: opts.keepSessionToken })
  return disconnected
}

interface PasswordChange {
  keepSessionToken?: string
  resolvedBy?: string | null
  expectPasswordHash?: string
  reset?: boolean
  /** issued by an admin: the person is asked to choose their own */
  temporary?: boolean
}

/** A sign-in service that a reset disconnected, as the person knows it. */
export interface DisconnectedLogin {
  name: string
  email: string | null
}

/** The rows of setPassword; the caller closes the live connections after the commit. */
async function replacePassword(
  tx: Tx,
  userId: string,
  passwordHash: string,
  opts: PasswordChange = {},
): Promise<DisconnectedLogin[]> {
  const changed = await tx
    .update(users)
    .set({ passwordHash, passwordTemporary: opts.temporary === true })
    .where(and(eq(users.id, userId), opts.expectPasswordHash === undefined ? undefined : eq(users.passwordHash, opts.expectPasswordHash)))
    .returning({ id: users.id })
  if (opts.expectPasswordHash !== undefined && changed.length === 0) {
    throw new AppError(400, 'INVALID_PASSWORD', 'Current password is incorrect')
  }
  await tx
    .delete(sessions)
    .where(
      opts.keepSessionToken
        ? and(eq(sessions.userId, userId), ne(sessions.token, hashSessionToken(opts.keepSessionToken)))
        : eq(sessions.userId, userId),
    )
  await tx.delete(passwordResetCodes).where(eq(passwordResetCodes.userId, userId))
  // OAuth/MCP grants (access + 60-day refresh tokens) were minted under the old password:
  // someone who connected a client with a stolen session must not keep access (TODO #3).
  await tx.delete(oauthGrants).where(eq(oauthGrants.userId, userId))
  // and an approved code not exchanged yet, which would become such a grant (docs/adr/2845-*).
  await tx.delete(oauthCodes).where(eq(oauthCodes.userId, userId))
  // Personal API tokens follow the same rule (docs/adr/1201-*).
  await tx.delete(apiTokens).where(eq(apiTokens.userId, userId))
  // The iCal feed URL is a bearer credential as well: a reset must cut it off (A-M3).
  await tx.delete(icalTokens).where(eq(icalTokens.userId, userId))
  await tx
    .update(passwordResetRequests)
    .set({ status: 'resolved', resolvedBy: opts.resolvedBy ?? null, resolvedAt: new Date() })
    .where(and(eq(passwordResetRequests.userId, userId), eq(passwordResetRequests.status, 'pending')))
  if (!opts.reset) return []
  // Someone who took the account over may have connected a sign-in of their own. Nobody is locked out by
  // this: only an account with a password here can be reset, and that password was just set (docs/adr/2845-*).
  const gone = await tx
    .delete(userIdentities)
    .where(eq(userIdentities.userId, userId))
    .returning({ issuer: userIdentities.issuer, email: userIdentities.email })
  // A Slack account linked by hand acts as this person too. One matched by email comes back by itself.
  await tx.delete(slackUserLinks).where(and(eq(slackUserLinks.userId, userId), eq(slackUserLinks.method, 'link')))
  return gone.map((g) => ({ name: loginName(g.issuer), email: g.email }))
}

/**
 * Does this account's signup key still reset its password (docs/adr/0101-*, 2840-*)? Only a single-use
 * key, and only while it is needed: not once "Forgot password" mails a code to the confirmed address,
 * and not after SIGNUP_KEY_RECOVERY_DAYS. An admin whom no other admin could help keeps it before either
 * is asked: mail can fail, and then the key is the only way back in the app. Only the admin: an old key
 * of someone else must not come back because the admins became fewer.
 */
export function signupKeyRecovers(
  u: { origin: string; isAdmin: boolean; keyMaxUses: number | null; emailVerifiedAt: Date | null; createdAt: Date },
  otherAdmins: number,
  now = Date.now(),
): boolean {
  if (u.origin !== 'local' || u.keyMaxUses !== 1) return false
  if (u.isAdmin && otherAdmins === 0) return true
  if (mailEnabled && u.emailVerifiedAt) return false
  return now - u.createdAt.getTime() < SIGNUP_KEY_RECOVERY_DAYS * 24 * 60 * 60 * 1000
}

/** Account origins that can sign in now: an admin of a sign-in that was turned off helps nobody. */
export function signInOrigins(): ('local' | 'oidc' | 'delegated')[] {
  return ['local', ...(oidcEnabled() ? (['oidc'] as const) : []), ...(env.delegatedAuthUrl ? (['delegated'] as const) : [])]
}

/** Is `code` the signup key of this account, and may it still reset the password? */
async function isRecoveryKey(exec: Exec, userId: string, code: string): Promise<boolean> {
  const [u] = await exec
    .select({
      origin: users.origin,
      isAdmin: users.isAdmin,
      emailVerifiedAt: users.emailVerifiedAt,
      createdAt: users.createdAt,
      keyMaxUses: signupKeys.maxUses,
    })
    .from(users)
    // both columns hold the key's SHA-256 (docs/adr/1110-*); a revoked key has no row and opens nothing
    .innerJoin(signupKeys, eq(signupKeys.key, users.signupKey))
    .where(and(eq(users.id, userId), eq(users.signupKey, hashSignupKey(code))))
    .limit(1)
  if (!u) return false
  const [admins] = await exec
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.isAdmin, true), ne(users.id, userId), inArray(users.origin, signInOrigins())))
  return signupKeyRecovers(u, admins?.n ?? 0)
}

/**
 * Sign-in screen "Reset password": a reset code, or the signup key while it still recovers. The code is
 * spent in the transaction that changes the password, so a change that fails leaves the code usable
 * (docs/adr/2841-*). null when the code opens nothing, else the sign-ins the reset disconnected.
 */
export async function resetPasswordWithCode(
  userId: string,
  code: string,
  newPassword: string,
  req: FastifyRequest | null = null,
): Promise<DisconnectedLogin[] | null> {
  // Looked at before the costly hash; decided again below, under the account's row lock.
  if (!(await resetCodeExpiry(userId, code)) && !(await isRecoveryKey(db, userId, code))) return null
  const passwordHash = await hashPassword(newPassword, req)
  const done = await db.transaction(async (tx) => {
    // The account row first, as setPassword locks it, so the two cannot wait for each other.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update')
    if (!(await consumeResetCode(userId, code, tx)) && !(await isRecoveryKey(tx, userId, code))) return null
    return replacePassword(tx, userId, passwordHash, { reset: true })
  })
  if (!done) return null
  forgetAccount(userId)
  closeUserConnections(userId, { includeInbox: true })
  return done
}

/** Delete all of a user's sessions */
export async function revokeSessions(userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId))
  forgetOwners([`user:${userId}`])
  closeUserConnections(userId, { includeInbox: true })
}

/**
 * Issue a single-use reset code; earlier codes are discarded (only the newest is valid), except that a
 * code nobody signed in asked for (`createdBy` null) leaves an admin's code alone. The DB
 * keeps only a hash; the raw code is only returned (shown once on screen / mailed, then dropped).
 */
export async function issueResetCode(
  userId: string,
  createdBy: string | null,
): Promise<{ code: string; expiresAt: Date }> {
  return db.transaction(async (tx) => {
    await lockResetCodes(tx, userId)
    return replaceResetCode(tx, userId, createdBy)
  })
}

/**
 * issueResetCode for "Forgot password": null when a code was mailed in the last five minutes. Looked up
 * and issued under one lock, so of several requests at once only one gets a code to mail (docs/adr/2841-*).
 */
export async function claimMailedResetCode(userId: string): Promise<{ code: string; expiresAt: Date } | null> {
  return db.transaction(async (tx) => {
    await lockResetCodes(tx, userId)
    const recent = await tx
      .select({ h: passwordResetCodes.codeHash })
      .from(passwordResetCodes)
      .where(
        and(
          eq(passwordResetCodes.userId, userId),
          isNull(passwordResetCodes.createdBy),
          gt(passwordResetCodes.createdAt, sql`now() - make_interval(secs => ${RESET_MAIL_INTERVAL_S})`),
        ),
      )
      .limit(1)
    return recent.length > 0 ? null : replaceResetCode(tx, userId, null)
  })
}

// Two concurrent issues used to both delete (nothing) and both insert → two valid codes.
// The per-user lock makes delete+insert one step (A-M3).
const lockResetCodes = (tx: Tx, userId: string) =>
  tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'reset-code:' + userId}))`)

async function replaceResetCode(tx: Tx, userId: string, createdBy: string | null): Promise<{ code: string; expiresAt: Date }> {
  const code = newSignupKey()
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS)
  // Anyone can press "Forgot password" for any address: that must not end the code an admin handed out.
  await tx
    .delete(passwordResetCodes)
    .where(and(eq(passwordResetCodes.userId, userId), createdBy === null ? isNull(passwordResetCodes.createdBy) : undefined))
  await tx.insert(passwordResetCodes).values({ codeHash: sha256(normalizeCode(code)), userId, expiresAt, createdBy })
  return { code, expiresAt }
}

/** Normalize code input: trim + uppercase (the code alphabet is uppercase only) */
export const normalizeCode = (code: string) => code.trim().toUpperCase()

/** When the reset code of that user runs out, or null when it is not valid. Does not consume it. */
export async function resetCodeExpiry(userId: string, code: string): Promise<Date | null> {
  const rows = await db
    .select({ expiresAt: passwordResetCodes.expiresAt })
    .from(passwordResetCodes)
    .where(
      and(
        eq(passwordResetCodes.codeHash, sha256(normalizeCode(code))),
        eq(passwordResetCodes.userId, userId),
        sql`${passwordResetCodes.expiresAt} > now()`,
      ),
    )
    .limit(1)
  return rows[0]?.expiresAt ?? null
}

/** Consume a reset code (single use). true when it was valid. */
export async function consumeResetCode(userId: string, code: string, exec: Exec = db): Promise<boolean> {
  const rows = await exec
    .delete(passwordResetCodes)
    .where(
      and(
        eq(passwordResetCodes.codeHash, sha256(normalizeCode(code))),
        eq(passwordResetCodes.userId, userId),
        sql`${passwordResetCodes.expiresAt} > now()`,
      ),
    )
    .returning({ h: passwordResetCodes.codeHash })
  return rows.length > 0
}

/** Issue an email verification token: earlier tokens discarded, only a hash in the DB. Returns the raw token. */
export async function issueVerifyToken(userId: string, email: string): Promise<string> {
  return (await replaceVerifyToken(userId, email, 0))!
}

/** issueVerifyToken for "Send again": null when one was issued in the last minute (docs/adr/2841-*). */
export async function claimVerifyToken(userId: string, email: string): Promise<string | null> {
  return replaceVerifyToken(userId, email, VERIFY_MAIL_INTERVAL_S)
}

/** Look up, discard and issue under a per-user lock: concurrent requests leave one valid token. */
async function replaceVerifyToken(userId: string, email: string, intervalS: number): Promise<string | null> {
  const token = randomBytes(32).toString('base64url')
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'verify-token:' + userId}))`)
    if (intervalS > 0) {
      const recent = await tx
        .select({ h: emailVerifications.tokenHash })
        .from(emailVerifications)
        .where(
          and(
            eq(emailVerifications.userId, userId),
            gt(emailVerifications.createdAt, sql`now() - make_interval(secs => ${intervalS})`),
          ),
        )
        .limit(1)
      if (recent.length > 0) return null
    }
    await tx.delete(emailVerifications).where(eq(emailVerifications.userId, userId))
    await tx.insert(emailVerifications).values({
      tokenHash: sha256(token),
      userId,
      email: email.toLowerCase(),
      expiresAt: new Date(Date.now() + VERIFY_TOKEN_TTL_MS),
    })
    return token
  })
}

/**
 * Consume a verification token → verified if the account email is still the one it was sent to.
 * Returns the verified email on success.
 */
export async function consumeVerifyToken(token: string): Promise<string | null> {
  const [row] = await db
    .delete(emailVerifications)
    .where(
      and(
        eq(emailVerifications.tokenHash, sha256(token)),
        sql`${emailVerifications.expiresAt} > now()`,
      ),
    )
    .returning({ userId: emailVerifications.userId, email: emailVerifications.email })
  if (!row) return null
  const updated = await db
    .update(users)
    .set({ emailVerifiedAt: new Date() })
    .where(and(eq(users.id, row.userId), eq(users.email, row.email), eq(users.origin, 'local')))
    .returning({ email: users.email })
  return updated[0]?.email ?? null
}

/** Clean up expired reset codes and verification tokens (housekeeping) */
export async function purgeExpiredAccountTokens(now: Date): Promise<number> {
  const a = await db
    .delete(passwordResetCodes)
    .where(lt(passwordResetCodes.expiresAt, now))
    .returning({ h: passwordResetCodes.codeHash })
  const b = await db
    .delete(emailVerifications)
    .where(lt(emailVerifications.expiresAt, now))
    .returning({ h: emailVerifications.tokenHash })
  return a.length + b.length
}
