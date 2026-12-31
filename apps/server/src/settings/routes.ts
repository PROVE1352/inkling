import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import type { ServerSettingsDTO } from '@inkling/shared'
import { SETTING_SERVICES } from '@inkling/shared'
import { assertIsThem } from '../account/reauth'
import { getUser, requireAdmin } from '../auth'
import { db } from '../db/index'
import { users } from '../db/schema'
import { mailEnabled } from '../env'
import { AppError, badRequest, forbidden } from '../errors'
import { normalizeLocale } from '../i18n'
import { addressKey } from '../rateLimitKey'
import { setStateCookie } from '../routes/oidc'
import { secretBoxAvailable } from '../secretBox'
import { fileSettings, SCREEN_SETTINGS, settingDto } from './registry'
import { confirmTestMail, serviceDtos, testService } from './services'
import { closeSetup, setupState } from './setup'
import { checkChanges, countEffect, listChanges, saveSettings, undoOf, type CheckedChange } from './store'
import { serverUsage } from './usage'

/**
 * Server settings (docs/adr/3210-*): administrators of the server, signed in with a browser. requireAdmin refuses every
 * token, and the routes are in SESSION_ONLY (tokenPolicy.ts) as well; there is no MCP tool for them.
 */

const change = z.object({ name: z.string().max(80), value: z.string().max(4000).nullable(), rev: z.number().int().min(0) })
const changes = z.array(change).min(1).max(SCREEN_SETTINGS.length)
const proof = {
  agreed: z.object({ trashPages: z.number().int().min(0), workspaces: z.number().int().min(0), versions: z.number().int().min(0) }).optional(),
  password: z.string().max(200).optional(),
  code: z.string().trim().max(40).optional(),
}
type Proof = z.infer<z.ZodObject<typeof proof>>

async function save(req: FastifyRequest, list: CheckedChange[], given: Proof, undo = false): Promise<ServerSettingsDTO> {
  const me = getUser(req)
  const [acct] = await db
    .select({ id: users.id, email: users.email, origin: users.origin, passwordHash: users.passwordHash, mustVerify: users.mustVerifyEmail, verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, me.id))
    .limit(1)
  if (!acct) throw forbidden()
  if (list.some((c) => c.setting.name === 'REQUIRE_EMAIL_VERIFICATION' && c.value === '1') && acct.mustVerify && !acct.verifiedAt) {
    throw new AppError(409, 'SETTING_LOCKS_YOU_OUT', 'Verify your own email first: with this on you could not sign in again')
  }
  // Sign-up and sign-in: a session somebody else got hold of must not be enough.
  if (list.some((c) => c.setting.confirm)) await assertIsThem(req, acct, given)
  await saveSettings(list, acct, { agreed: given.agreed, undo })
  return settings()
}

const settings = (): ServerSettingsDTO => ({
  settings: SCREEN_SETTINGS.map(settingDto),
  file: fileSettings(),
  services: serviceDtos(),
  mailEnabled,
  canSeal: secretBoxAvailable(),
})

export async function registerServerSettingsRoutes(app: FastifyInstance): Promise<void> {
  const at = (max: number) => ({ preHandler: requireAdmin, config: { rateLimit: { max, timeWindow: '1 minute' } } })

  app.get('/admin/settings', at(120), async () => settings())
  app.get('/admin/settings/usage', at(60), async () => serverUsage())
  app.get('/admin/settings/changes', at(60), async (req) => {
    const { before } = z.object({ before: z.coerce.number().int().min(1).optional() }).parse(req.query ?? {})
    return listChanges(before ?? null)
  })
  // What a change would delete, before it is saved. Saving counts again.
  app.post('/admin/settings/effect', at(60), async (req) => countEffect(db, checkChanges(z.object({ changes }).parse(req.body).changes)))
  app.put('/admin/settings', at(30), async (req) => {
    const body = z.object({ changes, ...proof }).parse(req.body)
    return save(req, checkChanges(body.changes), body)
  })
  // Tries out what is typed, without saving it. Mail goes to the address of who asks and nowhere else.
  app.post('/admin/settings/test/:service', at(10), async (req, reply) => {
    const { service } = z.object({ service: z.enum(SETTING_SERVICES) }).parse(req.params)
    const list = checkChanges(z.object({ changes: z.array(change).max(SCREEN_SETTINGS.length) }).parse(req.body).changes)
    if (list.some((c) => c.setting.service !== service && !(service === 'oidc' && c.setting.name.startsWith('OIDC_')))) throw badRequest('Not a value of this service')
    const [acct] = await db.select({ id: users.id, email: users.email, locale: users.locale }).from(users).where(eq(users.id, getUser(req).id)).limit(1)
    if (!acct) throw forbidden()
    return testService(service, list, { ...acct, locale: normalizeLocale(acct.locale) }, (token) => setStateCookie(reply, token))
  })
  // The button in the test mail, on whatever device the mail is read: the token is the only proof, once.
  app.post('/server-test/confirm', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: addressKey('server-test') } } }, async (req) => {
    const { token } = z.object({ token: z.string().min(20).max(100) }).parse(req.body)
    if (!confirmTestMail(token)) throw new AppError(400, 'TEST_LINK_OVER', 'This link was used already, or a newer test mail was sent')
    return { ok: true }
  })
  app.get('/admin/setup', at(60), async () => setupState())
  app.post('/admin/setup/close', at(30), async (req) => closeSetup(getUser(req).id))
  app.post('/admin/settings/changes/:id/undo', at(30), async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }).parse(req.params)
    return save(req, await undoOf(id), z.object(proof).parse(req.body ?? {}), true)
  })
}
