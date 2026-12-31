import { isIP } from 'node:net'
import { alias } from 'drizzle-orm/pg-core'
import { and, count, desc, eq, ne, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  createSignupKeySchema,
  sendCredentialMailSchema,
  manualBanSchema,
  sendInviteMailSchema,
  setAdminSchema,
} from '@inkling/shared'
import {
  issueResetCode,
  issueVerifyToken,
  resetCodeExpiry,
  resolvePendingRequests,
  revokeSessions,
  setPassword,
  signInOrigins,
  signupKeyRecovers,
  withAdminLock,
} from '../accounts'
import { getUser, requireAdmin, verifyPassword } from '../auth'
import { banIp, guardPolicy, ipKey, isAllowlisted, listBans, unbanIp } from '../guard'
import { db } from '../db/index'
import { adminDeletePreview, deleteAccount } from '../account/deletion'
import { ipBans, passwordResetRequests, signupKeys, users, userTotp } from '../db/schema'
import { env, mailEnabled } from '../env'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { idParam } from '../helpers'
import { appOrigin, inviteMail, resetCodeMail, sendMail, tempPasswordMail, verifyMail } from '../mail'
import { newSignupKey, newTempPassword } from '../util'
import { resolveLocale } from '../i18n'
import { disableTwoFactor } from '../twoFactor'
import { HASH_RE, hashSignupKey, protectSecret, signupKeyHint, tryRevealSecret } from '../secretsAtRest'
import { registerServerSettingsRoutes } from '../settings/routes'
import { registerAdminStatusRoutes } from '../status/routes'

/**
 * Admin-only operations API: issuing/revoking Inkling signup keys, user management (password
 * reset, forced deletion, admin rights, email verification), the password reset request queue,
 * and sending mail.
 *
 * Signup keys only create Inkling's own accounts (origin='local'); they have nothing to do with
 * the external auth server used for delegated sign-in. Delegated accounts (origin='delegated')
 * keep their password elsewhere, so password features do not apply to them
 * (400 DELEGATED_ACCOUNT). Forced deletion still works.
 */
/**
 * Route parameter → signup_keys.key. Admin screens pass the key's id (its SHA-256); an older client
 * passes the key itself, which is hashed. A raw key is never 64 hex characters (docs/adr/1110-*).
 */
function signupKeyId(param: string): string {
  return HASH_RE.test(param) ? param : hashSignupKey(param)
}

export async function registerAdminRoutes(app: FastifyInstance): Promise<void> {
  const admin = { preHandler: requireAdmin }
  // Admin endpoints that send mail: rate-limited so a hijacked admin account cannot spam
  const adminMail = {
    preHandler: requireAdmin,
    config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
  }
  const log = (msg: string) => app.log.info(msg)
  // Server status summary for admins (docs/adr/1230-*)
  await registerAdminStatusRoutes(app)
  await registerServerSettingsRoutes(app)

  /** Load the target user; 404 if missing */
  const loadUser = async (id: string) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('USER_NOT_FOUND', 'User not found')
    const [u] = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        origin: users.origin,
        isAdmin: users.isAdmin,
        signupKey: users.signupKey,
        emailVerifiedAt: users.emailVerifiedAt,
        locale: users.locale,
      })
      .from(users)
      .where(eq(users.id, id))
      .limit(1)
    if (!u) throw notFound('USER_NOT_FOUND', 'User not found')
    return u
  }

  /** Check the user is a valid password-feature target (local account, not yourself) */
  const passwordTarget = async (id: string, meId: string) => {
    const u = await loadUser(id)
    if (u.origin !== 'local') {
      throw new AppError(
        400,
        'DELEGATED_ACCOUNT',
        `Delegated sign-in (${env.delegatedAuthName}) accounts keep their password externally and cannot be reset here`,
      )
    }
    if (u.id === meId) {
      throw badRequest('Change your own password in Settings')
    }
    return u
  }

  const requireMail = () => {
    if (!mailEnabled) throw new AppError(501, 'MAIL_DISABLED', 'Email is not configured on this server')
  }

  /** All issued keys + who signed up with each. */
  app.get('/admin/signup-keys', admin, async () => {
    const rows = await db
      .select({
        id: signupKeys.key,
        keyEnc: signupKeys.keyEnc,
        keyHint: signupKeys.keyHint,
        note: signupKeys.note,
        maxUses: signupKeys.maxUses,
        usedCount: signupKeys.usedCount,
        expiresAt: signupKeys.expiresAt,
        lastUsedAt: signupKeys.lastUsedAt,
        createdAt: signupKeys.createdAt,
        createdByName: users.name,
      })
      .from(signupKeys)
      .leftJoin(users, eq(users.id, signupKeys.createdBy))
      .orderBy(desc(signupKeys.createdAt))

    // Key → signups. There are few keys, so load them all at once and group in memory.
    const joined = await db
      .select({
        signupKey: users.signupKey,
        name: users.name,
        email: users.email,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(sql`${users.signupKey} is not null`)
      .orderBy(users.createdAt)

    const byKey = new Map<string, typeof joined>()
    for (const u of joined) {
      if (!u.signupKey) continue
      const list = byKey.get(u.signupKey) ?? []
      list.push(u)
      byKey.set(u.signupKey, list)
    }

    const now = Date.now()
    return {
      keys: rows.map(({ keyEnc, ...k }) => ({
        ...k,
        // signup_keys.key is the SHA-256; the key to copy comes from its sealed copy (docs/adr/1110-*)
        key: tryRevealSecret('signup-key', keyEnc, k.id),
        expired: !!k.expiresAt && k.expiresAt.getTime() <= now,
        exhausted: k.usedCount >= k.maxUses,
        usedBy: (byKey.get(k.id) ?? []).map((u) => ({
          name: u.name,
          email: u.email,
          createdAt: u.createdAt,
        })),
      })),
    }
  })

  /** Issue a new key. Leave expiresInDays empty for no expiry. */
  app.post('/admin/signup-keys', admin, async (req) => {
    const body = createSignupKeySchema.parse(req.body)
    const me = getUser(req)

    const expiresAt = body.expiresInDays
      ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
      : null

    // Key collisions are negligible (31^16), but an insert failure is absorbed by retrying.
    for (let attempt = 0; attempt < 3; attempt++) {
      const key = newSignupKey()
      const id = hashSignupKey(key)
      try {
        const [row] = await db
          .insert(signupKeys)
          .values({
            key: id,
            keyEnc: protectSecret('signup-key', key, id),
            keyHint: signupKeyHint(key),
            note: body.note?.trim() || null,
            maxUses: body.maxUses,
            expiresAt,
            createdBy: me.id,
          })
          .returning()
        const { keyEnc: _enc, ...rest } = row
        return { key: { ...rest, id, key, expired: false, exhausted: false, usedBy: [] } }
      } catch (err) {
        const e = err as { code?: string; cause?: { code?: string } }
        if (e?.code !== '23505' && e?.cause?.code !== '23505') throw err
      }
    }
    throw new AppError(500, 'KEY_GENERATION_FAILED', 'Could not generate a key')
  })

  /** Revoke a key. Accounts already created with it are kept. */
  app.delete('/admin/signup-keys/:key', admin, async (req) => {
    const { key } = req.params as { key: string }
    const deleted = await db
      .delete(signupKeys)
      .where(eq(signupKeys.key, signupKeyId(key)))
      .returning({ key: signupKeys.key })
    if (deleted.length === 0) throw notFound('KEY_NOT_FOUND', 'Signup key not found')
    return { ok: true }
  })

  /** Key → invite mail (the signup link has the key prefilled) */
  app.post('/admin/signup-keys/:key/send-invite', adminMail, async (req) => {
    requireMail()
    const { key } = req.params as { key: string }
    const { to } = sendInviteMailSchema.parse(req.body)
    const [k] = await db
      .select({ id: signupKeys.key, keyEnc: signupKeys.keyEnc, expiresAt: signupKeys.expiresAt })
      .from(signupKeys)
      .where(eq(signupKeys.key, signupKeyId(key)))
      .limit(1)
    if (!k) throw notFound('KEY_NOT_FOUND', 'Signup key not found')
    const raw = tryRevealSecret('signup-key', k.keyEnc, k.id)
    if (!raw) throw new AppError(409, 'KEY_NOT_REVEALABLE', 'This key can no longer be shown or sent. Issue a new key.')
    await sendMail(to, inviteMail({ key: raw, expiresAt: k.expiresAt, origin: appOrigin(req), locale: env.defaultLocale }), log)
    return { ok: true }
  })

  /** User list: who joined and how. Newest signups first. */
  app.get('/admin/users', admin, async () => {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        name: users.name,
        origin: users.origin,
        isAdmin: users.isAdmin,
        signupKey: users.signupKey,
        signupKeyMaxUses: signupKeys.maxUses,
        signupKeyHint: signupKeys.keyHint,
        emailVerifiedAt: users.emailVerifiedAt,
        createdAt: users.createdAt,
        twoFactorAt: userTotp.enabledAt,
        expiresAt: users.expiresAt,
      })
      .from(users)
      .leftJoin(signupKeys, eq(signupKeys.key, users.signupKey))
      .leftJoin(userTotp, eq(userTotp.userId, users.id))
      .orderBy(desc(users.createdAt))
    const origins = signInOrigins()
    const helps = (u: { isAdmin: boolean; origin: (typeof origins)[number] }) => u.isAdmin && origins.includes(u.origin)
    const admins = rows.filter(helps).length
    return {
      users: rows.map(({ signupKeyMaxUses, signupKeyHint, twoFactorAt, expiresAt, ...u }) => ({
        ...u,
        // ACCOUNT_LIFETIME_DAYS (docs/adr/2515-*): only on accounts that have a date
        ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
        // only a masked hint: users.signup_key is the key's SHA-256 (docs/adr/1110-*)
        signupKey: u.signupKey ? `••••-${signupKeyHint ?? '••••'}` : null,
        // whether that key would still reset the password now (docs/adr/2840-*)
        signupKeyRecovery: signupKeyRecovers({ ...u, keyMaxUses: signupKeyMaxUses }, admins - (helps(u) ? 1 : 0)),
        // Extension field (docs/adr/1061-*)
        twoFactor: !!twoFactorAt,
      })),
    }
  })

  /**
   * Grant/revoke admin rights. You cannot demote yourself or the last admin
   * (counted under an advisory lock so concurrent demotions cannot race).
   */
  app.patch('/admin/users/:id', admin, async (req) => {
    const id = idParam(req.params)
    const body = setAdminSchema.parse(req.body)
    const me = getUser(req)

    if (id === me.id && !body.isAdmin) {
      throw badRequest('You cannot remove your own admin rights')
    }
    await loadUser(id)

    const row = await withAdminLock(async (tx) => {
      const [self] = await tx.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, me.id))
      if (!self?.isAdmin) throw forbidden('Admins only')
      if (!body.isAdmin) {
        const [c] = await tx
          .select({ n: count() })
          .from(users)
          .where(and(eq(users.isAdmin, true), ne(users.id, id)))
        if ((c?.n ?? 0) === 0) throw badRequest("You can't remove the last admin's rights")
      }
      const [r] = await tx
        .update(users)
        .set({ isAdmin: body.isAdmin })
        .where(eq(users.id, id))
        .returning({ id: users.id, isAdmin: users.isAdmin })
      return r
    })
    if (!row) throw notFound('USER_NOT_FOUND', 'User not found')
    return { user: row }
  })

  /**
   * Forced deletion: deletes the users row. Content (pages, files, comments, snapshots,
   * templates, workspaces) stays with created_by etc. SET NULL; sessions, memberships, bookmarks,
   * the user's notifications and OAuth links cascade. The used_count of the signup key they used
   * goes back by 1 (never below 0). Not allowed for yourself or the last admin.
   */
  app.delete('/admin/users/:id', admin, async (req) => {
    const id = idParam(req.params)
    const me = getUser(req)
    if (id === me.id) throw badRequest('You cannot delete your own account here')
    await loadUser(id)

    // One deletion for every path (account/deletion.ts, docs/adr/2517-*); `admin` keeps the 0.21.1
    // behaviour: last admin 400, sole owner of a shared workspace 409 SOLE_OWNER, personal
    // workspaces deleted with the account, private pages to the trash, the signup key's use given back.
    const { deletedWorkspaces } = await deleteAccount(id, { by: 'admin', actorId: me.id, log: (m) => req.log.warn(m) })
    return { ok: true, deletedWorkspaces }
  })

  /**
   * What a forced deletion would do — for the admin confirmation dialog (docs/adr/0813-*).
   * `personalWorkspaces`: workspaces where the user is the only member; they are deleted with
   * the account. `soleOwnedShared`: workspaces with other members where the user is the only
   * owner; while non-empty, DELETE answers 409 SOLE_OWNER with the same list.
   */
  app.get('/admin/users/:id/delete-preview', admin, async (req) => {
    const id = idParam(req.params)
    await loadUser(id)
    return adminDeletePreview(id)
  })

  /** Issue a temporary password, returned once in the response. All of the user's sessions are deleted. */
  app.post('/admin/users/:id/temp-password', admin, async (req) => {
    const id = idParam(req.params)
    const me = getUser(req)
    const u = await passwordTarget(id, me.id)
    const password = newTempPassword()
    const disconnected = await setPassword(u.id, password, { resolvedBy: me.id, reset: true, temporary: true, req })
    return { password, ...(disconnected.length ? { disconnected } : {}) }
  })

  /**
   * Turn off a member's two-step verification (lost phone and recovery codes, docs/adr/1061-*).
   * Their sessions are signed out too; they sign in with the password alone and can set 2FA up again.
   */
  app.delete('/admin/users/:id/2fa', admin, async (req) => {
    const id = idParam(req.params)
    const me = getUser(req)
    const u = await loadUser(id)
    if (u.id === me.id) throw badRequest('Turn off your own two-step verification in Settings')
    const wasOn = await disableTwoFactor(u.id)
    if (wasOn) await revokeSessions(u.id)
    return { ok: true, wasOn }
  })

  /** Issue a one-time reset code (24 hours). Only its hash is stored. All of the user's sessions are deleted. */
  app.post('/admin/users/:id/reset-code', admin, async (req) => {
    const id = idParam(req.params)
    const me = getUser(req)
    const u = await passwordTarget(id, me.id)
    const { code, expiresAt } = await issueResetCode(u.id, me.id)
    await revokeSessions(u.id)
    await resolvePendingRequests(u.id, me.id)
    return { code, expiresAt }
  })

  /**
   * Mail a just-issued reset code / temporary password. The server does not store the plain
   * value, so it takes the value shown on screen and sends it only after checking that it is
   * actually valid for that user.
   */
  app.post('/admin/users/:id/send-credential', adminMail, async (req) => {
    requireMail()
    const id = idParam(req.params)
    const me = getUser(req)
    const body = sendCredentialMailSchema.parse(req.body)
    const u = await passwordTarget(id, me.id)
    const origin = appOrigin(req)
    // Mail in the recipient's language (their saved locale, else DEFAULT_LOCALE), not the admin's.
    const locale = resolveLocale(u.locale)

    if (body.kind === 'reset-code') {
      const expiresAt = await resetCodeExpiry(u.id, body.secret)
      if (!expiresAt) throw badRequest('This reset code is not valid. Issue a new one.')
      await sendMail(
        body.to,
        resetCodeMail({ name: u.name, email: u.email, code: body.secret.trim().toUpperCase(), expiresAt, origin, locale }),
        log,
      )
    } else {
      const [ph] = await db
        .select({ h: users.passwordHash })
        .from(users)
        .where(eq(users.id, u.id))
        .limit(1)
      if (!ph || !(await verifyPassword(ph.h, body.secret, req))) {
        throw badRequest('This temporary password is no longer valid. Issue a new one.')
      }
      await sendMail(body.to, tempPasswordMail({ name: u.name, email: u.email, password: body.secret, origin, locale }), log)
    }
    return { ok: true }
  })

  /** Send the email verification mail. It always goes to the account email (that is what is being verified). */
  app.post('/admin/users/:id/send-verification', adminMail, async (req) => {
    requireMail()
    const id = idParam(req.params)
    const u = await loadUser(id)
    if (u.origin !== 'local') {
      throw new AppError(400, 'DELEGATED_ACCOUNT', `Delegated sign-in (${env.delegatedAuthName}) accounts do not use email verification`)
    }
    if (u.emailVerifiedAt) throw badRequest('This email is already verified')
    const token = await issueVerifyToken(u.id, u.email)
    await sendMail(u.email, verifyMail({ name: u.name, token, origin: appOrigin(req), locale: resolveLocale(u.locale) }), log)
    return { ok: true }
  })

  /** Admin manually marks the email as verified (verified=false unverifies it) */
  app.post('/admin/users/:id/verify', admin, async (req) => {
    const id = idParam(req.params)
    const verified = (req.body as { verified?: unknown } | undefined)?.verified !== false
    const u = await loadUser(id)
    if (u.origin !== 'local') {
      throw new AppError(400, 'DELEGATED_ACCOUNT', `Delegated sign-in (${env.delegatedAuthName}) accounts do not use email verification`)
    }
    const [row] = await db
      .update(users)
      .set({ emailVerifiedAt: verified ? new Date() : null })
      .where(eq(users.id, id))
      .returning({ emailVerifiedAt: users.emailVerifiedAt })
    return { user: { id, emailVerifiedAt: row?.emailVerifiedAt ?? null } }
  })

  // -------------------------------------------------------------------------
  // Password reset request queue
  // -------------------------------------------------------------------------

  /** Request list (newest first, last 200). Handle them with the per-user temp-password / reset-code endpoints. */
  app.get('/admin/reset-requests', admin, async () => {
    const resolver = alias(users, 'resolver')
    const rows = await db
      .select({
        id: passwordResetRequests.id,
        userId: passwordResetRequests.userId,
        email: users.email,
        name: users.name,
        origin: users.origin,
        note: passwordResetRequests.note,
        ip: passwordResetRequests.ip,
        status: passwordResetRequests.status,
        createdAt: passwordResetRequests.createdAt,
        resolvedAt: passwordResetRequests.resolvedAt,
        resolvedByName: resolver.name,
      })
      .from(passwordResetRequests)
      .innerJoin(users, eq(users.id, passwordResetRequests.userId))
      .leftJoin(resolver, eq(resolver.id, passwordResetRequests.resolvedBy))
      .orderBy(desc(passwordResetRequests.createdAt))
      .limit(200)
    return { requests: rows }
  })

  /** Dismiss a request */
  app.post('/admin/reset-requests/:id/dismiss', admin, async (req) => {
    const id = idParam(req.params)
    const me = getUser(req)
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('REQUEST_NOT_FOUND', 'Request not found')
    const rows = await db
      .update(passwordResetRequests)
      .set({ status: 'dismissed', resolvedBy: me.id, resolvedAt: new Date() })
      .where(and(eq(passwordResetRequests.id, id), eq(passwordResetRequests.status, 'pending')))
      .returning({ id: passwordResetRequests.id })
    if (rows.length === 0) throw notFound('REQUEST_NOT_FOUND', 'Request not found or already handled')
    return { ok: true }
  })

  // -------------------------------------------------------------------------
  // Brute-force protection: banned IPs
  // -------------------------------------------------------------------------

  /** Ban history (newest 200) + your IP, the allowlist and the policy */
  app.get('/admin/ip-bans', admin, async (req) => {
    const rows = await listBans(200)
    return {
      bans: rows,
      yourIp: ipKey(req.ip),
      yourIpAllowlisted: isAllowlisted(req.ip),
      allowlist: env.allowlistIps,
      policy: guardPolicy(),
    }
  })

  /** Manual ban. Allowlisted IPs and your current IP are refused. */
  app.post('/admin/ip-bans', admin, async (req) => {
    const body = manualBanSchema.parse(req.body)
    const raw = body.ip.trim()
    const bare = raw.replace(/\/64$/, '').replace(/::$/, '::1')
    if (!isIP(raw) && !(raw.endsWith('/64') && isIP(bare))) {
      throw badRequest('Not a valid IP address')
    }
    const key = raw.endsWith('/64') ? ipKey(bare) : ipKey(raw)
    if (isAllowlisted(raw.endsWith('/64') ? bare : raw)) {
      throw badRequest("IPs on the allowlist (ALLOWLIST_IPS) can't be banned")
    }
    if (key === ipKey(req.ip)) {
      throw badRequest("You can't ban the IP you are connected from")
    }
    const until = await banIp(
      key,
      `manual${body.reason ? `: ${body.reason}` : ''}`,
      0,
      body.minutes * 60_000,
      log,
    )
    return { ok: true, ip: key, bannedUntil: until }
  })

  /** Unban (by ip_bans.id; lifts every active ban on that IP) */
  app.delete('/admin/ip-bans/:id', admin, async (req) => {
    const id = idParam(req.params)
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('BAN_NOT_FOUND', 'Ban not found')
    const [row] = await db.select({ ip: ipBans.ip }).from(ipBans).where(eq(ipBans.id, id)).limit(1)
    if (!row) throw notFound('BAN_NOT_FOUND', 'Ban not found')
    await unbanIp(row.ip)
    return { ok: true }
  })
}
