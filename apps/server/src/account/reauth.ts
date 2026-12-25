import { eq } from 'drizzle-orm'
import type { FastifyRequest } from 'fastify'
import { SESSION_COOKIE, verifyPassword } from '../auth'
import { db } from '../db/index'
import { sessions } from '../db/schema'
import { AppError } from '../errors'
import { assertAccount, assertNotBanned, recordFailure, recordSuccess } from '../guard'
import { hashSessionToken } from '../sessionTokens'
import { totpAccountKey, twoFactorEnabled, verifySecondFactor } from '../twoFactor'

/** How recent a sign-in counts as proof for an account without a password here. */
export const REAUTH_WINDOW_MS = 10 * 60 * 1000

/**
 * The person at a signed-in browser proves it is them, before something a stolen session must not be
 * enough for (connecting or disconnecting a sign-in service, docs/adr/2845-*). A local account: the
 * password, and a two-step code when that is on; wrong ones count like failed sign-ins. An account
 * without a password here: a sign-in within the last ten minutes, as for deleting the account.
 */
export async function assertIsThem(
  req: FastifyRequest,
  u: { id: string; email: string; origin: string; passwordHash: string },
  given: { password?: string; code?: string },
): Promise<void> {
  if (u.origin !== 'local') {
    const token = req.cookies?.[SESSION_COOKIE]
    const [s] = token
      ? await db.select({ createdAt: sessions.createdAt }).from(sessions).where(eq(sessions.token, hashSessionToken(token))).limit(1)
      : []
    if (!s || Date.now() - s.createdAt.getTime() > REAUTH_WINDOW_MS) throw new AppError(401, 'REAUTH_REQUIRED', 'Sign in again, then retry within ten minutes')
    return
  }
  if (!given.password) throw new AppError(400, 'PASSWORD_REQUIRED', 'Enter your current password')
  assertNotBanned(req)
  assertAccount(u.email)
  if (!(await verifyPassword(u.passwordHash, given.password, req))) {
    await recordFailure(req, 'reauth', u.email)
    throw new AppError(400, 'INVALID_PASSWORD', 'Current password is incorrect')
  }
  if (await twoFactorEnabled(u.id)) {
    if (!given.code) throw new AppError(400, 'TOTP_REQUIRED', 'Enter the code from your authenticator app')
    assertAccount(totpAccountKey(u.email), { secondFactor: true })
    const r = await verifySecondFactor(u.id, given.code)
    if (r === 'invalid' || r === 'reused') {
      await recordFailure(req, '2fa-code', totpAccountKey(u.email))
      throw r === 'reused'
        ? new AppError(400, 'TOTP_CODE_REUSED', 'This code was already used. Wait for the next one.')
        : new AppError(400, 'INVALID_TOTP_CODE', 'Incorrect code')
    }
    recordSuccess(req, totpAccountKey(u.email), { secondFactor: true })
  }
  recordSuccess(req, u.email)
}
