// Settings made on the admin screen (docs/adr/3210-* .. 3213-*), over the routes and without a restart:
//  - each one changes what the server does right after it is saved (the whole list, one by one);
//  - only an administrator in a browser reads or changes them: no other person, no token of any kind;
//  - sign-up and sign-in ask for the password again; two people do not overwrite each other;
//  - what a shorter time deletes is counted before and again on saving;
//  - every change is recorded and can be taken back; a value that cannot be read closes, and the status says so;
//  - a database of 0.45 comes up with every value as it was.
// Own database: account caps, the trash and the storage fuse look at the whole server.
// run-tests: db-exclusive
for (const k of ['DELEGATED_AUTH_URL', 'REQUIRE_EMAIL_VERIFICATION', 'SIGNUP_REQUIRE_KEY', 'OIDC_ISSUER', 'OIDC_ALLOWED_DOMAINS', 'OIDC_NAME', 'OIDC_AUTO_CREATE', 'OIDC_LINK_EXISTING', 'OIDC_REQUIRE_MFA', 'ONBOARDING', 'DEFAULT_LOCALE', 'UPDATE_CHECK', 'UPDATE_MODE', 'AUTH_GUARD_WINDOW_MINUTES', 'AUTH_GUARD_MAX_FAILURES', 'AUTH_GUARD_BAN_MINUTES', 'AUTH_GUARD_BAN_MAX_HOURS', 'AUTH_GUARD_ACCOUNT_FAILURES'])
  process.env[k] = ''
// mail is on, so that REQUIRE_EMAIL_VERIFICATION means something; nothing listens there
process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = '9'
process.env.MAIL_FROM = 'Notes <notes@example.com>'
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.ALLOWLIST_IPS = ''

import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import type { FastifyRequest } from 'fastify'
import type { ServerSettingDTO, ServerSettingsDTO, SettingChangesDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
const MB = 1024 * 1024
const DAY = 86_400_000

describe('[db] server settings on the admin screen', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const dataDir = mkdtempSync(path.join(tmpdir(), 'inkling-settings-'))
  mkdirSync(path.join(dataDir, 'uploads'))
  process.env.DATA_DIR = dataDir
  const kit = await import('../restrictedMode/restrictedTestKit')
  const drop = await kit.scratchDatabase('settings')
  const { db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { env, updateEnv } = await import('../env')
  const { limits } = await import('../limits')
  const { agentUploadEnv, assertDailyUploadBudget } = await import('../agentUploads')
  const { SCREEN_SETTINGS, stored } = await import('./registry')
  const { loadServerSettings } = await import('./store')
  const { hashPassword, createSession, SESSION_COOKIE } = await import('../auth')
  const { generateInviteCodeColumns } = await import('../helpers')
  const h = await import('../mcpTools/testHarness')
  const guard = await import('../guard')
  const housekeeping = await import('../housekeeping')
  const fuse = await import('../quota/instance')
  const collab = await import('../collab')
  const Fastify = (await import('fastify')).default
  const app = await kit.buildRestrictedApp()
  const more = Fastify()
  await more.register(import('@fastify/cookie'))
  await more.register(async (root) => {
    await (await import('../mcp')).registerMcpRoutes(root, app)
    await root.register(async (api) => {
      await (await import('../onboarding/routes')).registerOnboardingRoutes(api)
      await (await import('../version')).registerVersionRoutes(api)
      await (await import('../routes/apiTokens')).registerApiTokenRoutes(api)
    }, { prefix: '/api' })
  })
  await more.ready()
  after(async () => {
    await new Promise((r) => setTimeout(r, 300)) // counts a save started
    await more.close()
    await app.close()
    await collab.destroyCollab()
    await drop()
    rmSync(dataDir, { recursive: true, force: true })
    setTimeout(() => process.exit(0), 300).unref()
  })

  const tag = () => randomBytes(4).toString('hex')
  const PASSWORD = 'a long password 1'
  const pw = await hashPassword(PASSWORD)
  let lastIp = 0
  const freshIp = () => `198.51.${100 + Math.floor(++lastIp / 250)}.${(lastIp % 250) + 1}`
  type Res = { statusCode: number; body: string; json: () => unknown }
  const codeOf = (r: Res) => (r.json() as { error?: { code?: string } }).error?.code
  const detail = (r: Res) => (r.json() as { error: Record<string, unknown> }).error
  const person = async (extra: Partial<typeof schema.users.$inferInsert> = {}) => {
    const email = `p-${tag()}@example.com`
    const [u] = await db.insert(schema.users).values({ email, name: 'Person', passwordHash: pw, ...extra }).returning()
    return { id: u.id, email, name: u.name, cookie: `${SESSION_COOKIE}=${(await createSession(u.id)).token}` }
  }
  const boss = await person({ isAdmin: true, name: 'Ada' })
  const second = await person({ isAdmin: true, name: 'Ben' })
  const anna = await person({ name: 'Anna' })
  const workspace = async (owner: { id: string }, extra: Partial<typeof schema.workspaces.$inferInsert> = {}) => {
    const id = randomUUID()
    await db.insert(schema.workspaces).values({ id, name: `W ${tag()}`, ...(await generateInviteCodeColumns(db, id)), ...extra })
    await db.insert(schema.workspaceMembers).values({ workspaceId: id, userId: owner.id, role: 'owner' })
    return id
  }
  const home = await workspace(anna)

  const call = (who: { cookie: string }, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) =>
    app.inject({ method, url, headers: { cookie: who.cookie }, remoteAddress: freshIp(), ...(payload ? { payload } : {}) })
  const read = async (who = boss) => (await call(who, 'GET', '/api/admin/settings')).json() as ServerSettingsDTO
  const one = async (name: string): Promise<ServerSettingDTO> => (await read()).settings.find((s) => s.name === name)!
  /** Saves as the screen does: with the revision it was shown, and the password. */
  const put = async (values: Record<string, string | null>, extra: object = {}, who = boss) => {
    const now = await read(who)
    const changes = Object.entries(values).map(([name, value]) => ({ name, value, rev: now.settings.find((s) => s.name === name)?.rev ?? 0 }))
    return call(who, 'PUT', '/api/admin/settings', { changes, password: PASSWORD, ...extra })
  }
  const set = async (values: Record<string, string | null>, extra: object = {}) => {
    if (!Object.keys(values).length) return
    const r = await put(values, extra)
    assert.equal(r.statusCode, 200, r.body)
  }
  /** A personal API token for everything its person can do. */
  const apiToken = async (who: { cookie: string }) => {
    const made = await more.inject({ method: 'POST', url: '/api/tokens', headers: { cookie: who.cookie }, payload: { name: 'all', expiresInDays: 30, access: 'write', range: { kind: 'all' } } })
    assert.equal(made.statusCode, 201, made.body)
    return (made.json() as { secret: string }).secret
  }
  const mode = async () => (await app.inject({ url: '/api/auth/mode' })).json() as Record<string, unknown>
  const register = (ip = freshIp()) =>
    app.inject({ method: 'POST', url: '/api/auth/register', remoteAddress: ip, payload: { email: `n-${tag()}@example.com`, name: 'New', password: PASSWORD, formMs: 5000, website: '' } })
  const newPage = (ws: string) => call(anna, 'POST', '/api/pages', { workspaceId: ws, title: 't' })
  const upload = (auth: Record<string, string>, bytes: number, ws = home, pageId?: string) => {
    const b = `b${tag()}`
    const payload = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="workspaceId"\r\n\r\n${ws}\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n`),
      Buffer.alloc(bytes, 97),
      Buffer.from(`\r\n--${b}--\r\n`),
    ])
    return app.inject({ method: 'POST', url: `/api/files?workspaceId=${ws}${pageId ? `&pageId=${pageId}` : ''}`, headers: { ...auth, 'content-type': `multipart/form-data; boundary=${b}` }, payload })
  }
  /** The same through a personal API token, which uploads into a page only. */
  const byToken = async () => {
    const auth = { authorization: `Bearer ${await apiToken(anna)}` }
    const [p] = await db.insert(schema.pages).values({ workspaceId: home, title: 'files', createdBy: anna.id }).returning()
    return (bytes: number) => upload(auth, bytes, home, p.id)
  }
  const fakeReq = (ip: string) => ({ ip, log: { warn() {}, info() {} } }) as unknown as FastifyRequest

  beforeEach(async () => {
    const back = Object.fromEntries([...stored].filter(([, s]) => s.value !== null || s.broken).map(([name]) => [name, null]))
    await set(back, { agreed: { trashPages: 1e6, workspaces: 1e6, versions: 1e6 } })
  })

  // -------------------------------------------------------------------------
  // each setting, saved and in effect at once
  // -------------------------------------------------------------------------
  const effects: Record<string, () => Promise<void>> = {
    INSTANCE_LABEL: async () => {
      await set({ INSTANCE_LABEL: ' Our notes ' })
      assert.equal((await mode()).instanceLabel, 'Our notes')
    },
    INSTANCE_CONTACT: async () => {
      await set({ INSTANCE_CONTACT: 'help@example.com' })
      assert.equal((await mode()).instanceContact, 'mailto:help@example.com')
      assert.equal((await one('INSTANCE_CONTACT')).value, 'help@example.com')
    },
    INSTANCE_NOTICE: async () => {
      await set({ INSTANCE_NOTICE: 'Down on Friday\r\nfrom two' })
      assert.equal((await mode()).instanceNotice, 'Down on Friday\nfrom two')
    },
    DEFAULT_LOCALE: async () => {
      const { resolveLocale } = await import('../i18n')
      assert.equal(resolveLocale(null), 'en')
      await set({ DEFAULT_LOCALE: 'ko' })
      assert.equal((await mode()).defaultLocale, 'ko')
      assert.equal(resolveLocale(null), 'ko')
    },
    SIGNUP_REQUIRE_KEY: async () => {
      await set({ SIGNUP_REQUIRE_KEY: '1' })
      assert.equal((await mode()).signupKeyRequired, true)
      assert.equal(codeOf(await register()), 'SIGNUP_KEY_REQUIRED')
      await set({ SIGNUP_REQUIRE_KEY: null })
      assert.equal((await register()).statusCode, 200)
    },
    REQUIRE_EMAIL_VERIFICATION: async () => {
      await set({ REQUIRE_EMAIL_VERIFICATION: '1' })
      assert.equal((await mode()).emailVerificationRequired, true)
      const r = (await register()).json() as { verificationRequired?: boolean }
      assert.equal(r.verificationRequired, true)
    },
    SIGNUP_MAX_USERS: async () => {
      await set({ SIGNUP_MAX_USERS: '1' })
      assert.equal(codeOf(await register()), 'SIGNUP_FULL')
      await set({ SIGNUP_MAX_USERS: '100000' })
      assert.equal((await register()).statusCode, 200)
    },
    SIGNUP_PER_HOUR: async () => {
      await db.execute(sql`DELETE FROM signup_events`)
      await set({ SIGNUP_PER_HOUR: '1' })
      assert.equal((await register()).statusCode, 200)
      assert.equal(codeOf(await register()), 'SIGNUP_RATE_LIMIT')
    },
    SIGNUP_PER_IP_PER_DAY: async () => {
      await set({ SIGNUP_PER_IP_PER_DAY: '1' })
      const ip = freshIp()
      assert.equal((await register(ip)).statusCode, 200)
      assert.equal(codeOf(await register(ip)), 'SIGNUP_IP_LIMIT')
    },
    AUTH_GUARD_MAX_FAILURES: async () => {
      const r = fakeReq(freshIp())
      for (let i = 0; i < 4; i++) await guard.recordFailure(r, 'login', `x${i}@example.com`)
      assert.equal(guard.banRemainingMs(r.ip), 0)
      await set({ AUTH_GUARD_MAX_FAILURES: '5' })
      await guard.recordFailure(r, 'login', 'x5@example.com')
      assert.ok(guard.banRemainingMs(r.ip) > 0)
      assert.equal(guard.guardPolicy().maxFailures, 5)
    },
    AUTH_GUARD_WINDOW_MINUTES: async () => {
      await set({ AUTH_GUARD_WINDOW_MINUTES: '1', AUTH_GUARD_MAX_FAILURES: '3' })
      const r = fakeReq(freshIp())
      const realNow = Date.now
      const now = realNow()
      try {
        for (let i = 0; i < 2; i++) await guard.recordFailure(r, 'login', `w${i}@example.com`)
        Date.now = () => now + 2 * 60_000 // past the new window, well inside the old one
        await guard.recordFailure(r, 'login', 'w3@example.com')
      } finally {
        Date.now = realNow
      }
      assert.equal(guard.banRemainingMs(r.ip), 0)
    },
    AUTH_GUARD_BAN_MINUTES: async () => {
      await set({ AUTH_GUARD_BAN_MINUTES: '2' })
      const until = await guard.banIp(freshIp(), 'manual', 1)
      assert.ok(Math.abs(until.getTime() - Date.now() - 2 * 60_000) < 5000)
    },
    AUTH_GUARD_BAN_MAX_HOURS: async () => {
      await set({ AUTH_GUARD_BAN_MINUTES: '180', AUTH_GUARD_BAN_MAX_HOURS: '1' })
      const until = await guard.banIp(freshIp(), 'manual', 1)
      assert.ok(Math.abs(until.getTime() - Date.now() - 3_600_000) < 5000)
    },
    AUTH_GUARD_ACCOUNT_FAILURES: async () => {
      const who = `slow-${tag()}@example.com`
      for (let i = 0; i < 3; i++) await guard.recordFailure(fakeReq(freshIp()), 'login', who)
      guard.assertAccount(who)
      await set({ AUTH_GUARD_ACCOUNT_FAILURES: '2' })
      assert.throws(() => guard.assertAccount(who))
    },
    LIMIT_INSTANCE_STORAGE_MB: async () => {
      const told: boolean[] = []
      const off = fuse.onInstanceFullChange((full) => told.push(full))
      try {
        await set({ LIMIT_INSTANCE_STORAGE_MB: '1' })
        assert.equal(codeOf(await newPage(home)), 'INSTANCE_FULL')
        // the way back is open, and live editing is told although nothing measures without a limit
        await set({ LIMIT_INSTANCE_STORAGE_MB: null })
        assert.equal((await newPage(home)).statusCode, 200)
        for (let i = 0; i < 100 && told.at(-1) !== false; i++) await new Promise((r) => setTimeout(r, 50))
        assert.deepEqual(told, [true, false])
      } finally {
        off()
      }
    },
    LIMIT_FILE_MB: async () => {
      assert.equal((await upload({ cookie: anna.cookie }, 2 * MB)).statusCode, 200)
      await set({ LIMIT_FILE_MB: '1.5' })
      assert.equal(codeOf(await upload({ cookie: anna.cookie }, 2 * MB)), 'LIMIT_FILE')
    },
    LIMIT_WORKSPACES_TOTAL: async () => {
      await set({ LIMIT_WORKSPACES_TOTAL: '1' })
      assert.equal(codeOf(await call(anna, 'POST', '/api/workspaces', { name: 'x' })), 'LIMIT_WORKSPACES_TOTAL')
    },
    LIMIT_WORKSPACES_PER_USER: async () => {
      await set({ LIMIT_WORKSPACES_PER_USER: '1' })
      assert.equal(codeOf(await call(anna, 'POST', '/api/workspaces', { name: 'x' })), 'LIMIT_WORKSPACES')
    },
    LIMIT_WORKSPACE_STORAGE_MB: async () => {
      const ws = await workspace(anna)
      assert.equal((await upload({ cookie: anna.cookie }, 2 * MB, ws)).statusCode, 200)
      const marked = async () => (await db.select({ over: schema.workspaces.overStorage }).from(schema.workspaces).where(eq(schema.workspaces.id, ws)))[0].over
      const until = async (want: boolean) => {
        for (let i = 0; i < 100 && (await marked()) !== want; i++) await new Promise((r) => setTimeout(r, 50))
        assert.equal(await marked(), want)
      }
      await set({ LIMIT_WORKSPACE_STORAGE_MB: '1' })
      await until(true) // counted at once, in the background: its open pages turn read-only
      assert.equal(codeOf(await upload({ cookie: anna.cookie }, 1000, ws)), 'LIMIT_STORAGE')
      await set({ LIMIT_WORKSPACE_STORAGE_MB: null })
      await until(false)
      assert.equal((await upload({ cookie: anna.cookie }, 1000, ws)).statusCode, 200)
    },
    LIMIT_PAGES_PER_WORKSPACE: async () => {
      const ws = await workspace(anna)
      assert.equal((await newPage(ws)).statusCode, 200)
      await set({ LIMIT_PAGES_PER_WORKSPACE: '1' })
      assert.equal(codeOf(await newPage(ws)), 'LIMIT_PAGES')
    },
    LIMIT_MEMBERS_PER_WORKSPACE: async () => {
      const { assertWorkspaceRoom } = await import('../quota/room')
      const add = () => db.transaction((tx) => assertWorkspaceRoom(tx, home, { members: 1 }))
      await add()
      await set({ LIMIT_MEMBERS_PER_WORKSPACE: '1' })
      await assert.rejects(add(), { code: 'LIMIT_MEMBERS' })
    },
    LIMIT_TRASH_DAYS: async () => {
      const ws = await workspace(anna, { trashRetentionDays: 365 })
      const [p] = await db.insert(schema.pages).values({ workspaceId: ws, title: 'old', createdBy: anna.id, deletedAt: new Date(Date.now() - 20 * DAY) }).returning()
      const there = async () => (await db.select({ id: schema.pages.id }).from(schema.pages).where(eq(schema.pages.id, p.id))).length
      await housekeeping.purgeOldTrash(new Date(), () => {})
      assert.equal(await there(), 1)
      await set({ LIMIT_TRASH_DAYS: '10' }, { agreed: { trashPages: 1, workspaces: 0, versions: 0 } })
      await housekeeping.purgeOldTrash(new Date(), () => {})
      assert.equal(await there(), 0)
    },
    WORKSPACE_RESTORE_DAYS: async () => {
      const { workspaceRestoreMs } = await import('../workspaceLive')
      await set({ WORKSPACE_RESTORE_DAYS: '90' })
      assert.equal(workspaceRestoreMs(), 90 * DAY)
      assert.equal((await mode()).workspaceRestoreDays, 90)
    },
    LIMIT_VERSIONS_PER_PAGE: async () => {
      const { snapshotBudget } = await import('../quota/versions')
      await set({ LIMIT_VERSIONS_PER_PAGE: '10' })
      assert.deepEqual(snapshotBudget(), { total: 10, perClient: 4, perPage: 6 })
    },
    DISABLED_FEATURES: async () => {
      await set({ DISABLED_FEATURES: 'webhooks,public-links' })
      assert.deepEqual((await mode()).disabledFeatures, ['public-links', 'webhooks'])
      const [p] = await db.insert(schema.pages).values({ workspaceId: home, title: 'shared', createdBy: anna.id }).returning()
      assert.equal(codeOf(await call(anna, 'POST', `/api/pages/${p.id}/share`, {})), 'FEATURE_DISABLED')
      await set({ DISABLED_FEATURES: null })
      assert.notEqual(codeOf(await call(anna, 'POST', `/api/pages/${p.id}/share`, {})), 'FEATURE_DISABLED')
    },
    ONBOARDING: async () => {
      const { onboardingEnabled } = await import('../onboarding/state')
      const ask = async () => (await more.inject({ url: '/api/me/onboarding', headers: { cookie: (await person()).cookie } })).json() as { enabled?: boolean }
      assert.equal((await ask()).enabled, true)
      await set({ ONBOARDING: 'off' })
      assert.equal(onboardingEnabled(), false)
      assert.equal((await ask()).enabled, false)
    },
    AGENT_UPLOADS: async () => {
      const send = await byToken()
      assert.equal((await send(10)).statusCode, 200)
      await set({ AGENT_UPLOADS: 'never' })
      assert.equal(codeOf(await send(10)), 'AGENT_UPLOADS_OFF')
    },
    AGENT_UPLOAD_MAX_MB: async () => {
      const token = await h.mintToken(anna)
      const send = await byToken()
      const { client, close } = await h.connectMcp(app, { ...anna, isAdmin: false }, token)
      const said = async () => (await client.listTools()).tools.find((t) => t.name === 'upload_file')?.description ?? ''
      const mcp = (bytes: number) =>
        more.inject({
          method: 'POST', url: '/mcp',
          headers: { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
          payload: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upload_file', arguments: { pageId: randomUUID(), name: 'a.txt', base64: 'A'.repeat(bytes) } } }),
        })
      try {
        assert.match(await said(), /max 5 MB/)
        assert.equal((await mcp(13 * MB)).statusCode, 413)
        await set({ AGENT_UPLOAD_MAX_MB: '12' })
        assert.equal((await mcp(13 * MB)).statusCode, 200, '/mcp takes the larger body without a restart')
        assert.equal((await mcp(18 * MB)).statusCode, 413)
        await set({ AGENT_UPLOAD_MAX_MB: '1' })
        assert.equal((await send(2 * MB)).statusCode, 413)
        assert.equal((await mcp(13 * MB)).statusCode, 413)
      } finally {
        await close()
      }
    },
    AGENT_UPLOAD_DAILY_MB: async () => {
      const u = await person()
      await db.insert(schema.files).values({ id: randomUUID(), workspaceId: home, name: 'a', mime: 'text/plain', size: 2 * MB, createdBy: u.id, uploadedVia: 'x' } as never)
      await assertDailyUploadBudget(u.id)
      await set({ AGENT_UPLOAD_DAILY_MB: '1' })
      await assert.rejects(assertDailyUploadBudget(u.id), { code: 'UPLOAD_BUDGET' })
      await set({ AGENT_UPLOAD_DAILY_MB: '0' })
      assert.equal(agentUploadEnv.dailyBytes, null)
    },
    OAUTH_UNUSED_CLIENT_HOURS: async () => {
      const { purgeUnusedOAuthClients } = await import('../oauthClientCleanup')
      const id = `ink_c_${tag()}`
      await db.insert(schema.oauthClients).values({ id, name: 'x', redirectUris: ['https://x.example/cb'], createdAt: new Date(Date.now() - 5 * 3_600_000) } as never)
      const there = async () => (await db.select({ id: schema.oauthClients.id }).from(schema.oauthClients).where(eq(schema.oauthClients.id, id))).length
      await purgeUnusedOAuthClients()
      assert.equal(await there(), 1)
      await set({ OAUTH_UNUSED_CLIENT_HOURS: '4' })
      await purgeUnusedOAuthClients()
      assert.equal(await there(), 0)
    },
    OAUTH_UNUSED_CLIENT_MAX: async () => {
      const { countUnusedClients, insertDynamicClient } = await import('../oauthClientCleanup')
      const add = () => insertDynamicClient({ id: `ink_c_${tag()}`, name: 'x', redirectUris: ['https://x.example/cb'] })
      await add()
      await add()
      assert.ok((await countUnusedClients()) >= 2)
      await set({ OAUTH_UNUSED_CLIENT_MAX: '1' })
      assert.equal((await add()).ok, false) // both are too young to go
    },
    // who may come in with a company account, and the name on its button (routes/oidc.ts reads env.oidc at each sign-in)
    OIDC_ALLOWED_DOMAINS: async () => {
      await set({ OIDC_ALLOWED_DOMAINS: ' @Example.com, b.example.org' })
      assert.deepEqual(env.oidc.allowedDomains, ['example.com', 'b.example.org'])
    },
    OIDC_NAME: async () => {
      await set({ OIDC_NAME: 'Studio' })
      assert.equal(env.oidc.name, 'Studio')
    },
    ...Object.fromEntries((['OIDC_AUTO_CREATE', 'OIDC_LINK_EXISTING', 'OIDC_REQUIRE_MFA'] as const).map((name) => [name, async () => {
      await set({ [name]: '1' })
      assert.equal(env.oidc[({ OIDC_AUTO_CREATE: 'autoCreate', OIDC_LINK_EXISTING: 'linkExisting', OIDC_REQUIRE_MFA: 'requireMfa' } as const)[name]], true)
    }])),
    UPDATE_CHECK: async () => {
      // the switch only: this test asks nobody outside
      assert.equal(updateEnv.check, null)
      await set({ UPDATE_CHECK: 'github' })
      assert.equal(updateEnv.check, 'github')
      assert.equal((await one('UPDATE_CHECK')).value, 'github')
    },
    UPDATE_MODE: async () => {
      await set({ UPDATE_MODE: 'force' })
      assert.equal(((await more.inject({ url: '/api/version' })).json() as { updateMode: string }).updateMode, 'force')
    },
  }

  // services.db.test.ts has the values of the services: they count only after a test
  const plain = SCREEN_SETTINGS.filter((s) => !s.service && !s.turns)
  it('the list of effects below is the whole list of settings', () => {
    assert.deepEqual(Object.keys(effects).sort(), plain.map((s) => s.name).sort())
  })
  for (const s of plain) {
    it(`${s.name}: saved, it counts at once; back at the default, too`, async () => {
      const was = s.now()
      await effects[s.name]()
      const back = Object.fromEntries([...stored].filter(([, v]) => v.value !== null).map(([name]) => [name, null]))
      await set(back, { agreed: { trashPages: 1e6, workspaces: 1e6, versions: 1e6 } })
      assert.equal(s.now(), was)
    })
  }

  // -------------------------------------------------------------------------
  // who
  // -------------------------------------------------------------------------
  const routes = [
    ['GET', '/api/admin/settings'],
    ['PUT', '/api/admin/settings', { changes: [{ name: 'INSTANCE_LABEL', value: 'x', rev: 0 }] }],
    ['GET', '/api/admin/settings/usage'],
    ['POST', '/api/admin/settings/effect', { changes: [{ name: 'LIMIT_TRASH_DAYS', value: '7', rev: 0 }] }],
    ['GET', '/api/admin/settings/changes'],
    ['POST', '/api/admin/settings/changes/1/undo', {}],
  ] as const

  it('nobody but an administrator of the server: not the owner of a workspace, not somebody signed out', async () => {
    for (const [method, url, payload] of routes) {
      assert.equal((await call(anna, method, url, payload)).statusCode, 403, `${method} ${url}`)
      assert.equal((await app.inject({ method, url, payload: payload as object })).statusCode, 401, `${method} ${url}`)
    }
  })

  it('no token of an administrator, of whatever kind, reads or changes them', async () => {
    const oauth = await h.mintToken(boss)
    // the token of an MCP connection is no use outside /mcp at all; a personal token is known and refused
    for (const [token, status] of [[oauth, 401], [await apiToken(boss), 403]] as const) {
      for (const [method, url, payload] of routes) {
        const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload: payload as object })
        assert.equal(r.statusCode, status, `${method} ${url}: ${r.body}`)
      }
    }
    const { client, close } = await h.connectMcp(app, { ...boss, isAdmin: true }, oauth)
    try {
      const tools = (await client.listTools()).tools
      assert.deepEqual(tools.filter((t) => /server.?setting|SIGNUP_|INSTANCE_/i.test(JSON.stringify(t))).map((t) => t.name), [])
    } finally {
      await close()
    }
    assert.equal((await one('INSTANCE_LABEL')).value, null)
  })

  it('sign-up and sign-in ask who it is; a name or a notice does not', async () => {
    const bare = async (values: Record<string, string | null>, extra: object = {}) => put(values, { password: undefined, ...extra })
    assert.equal(codeOf(await bare({ SIGNUP_MAX_USERS: '9' })), 'PASSWORD_REQUIRED')
    assert.equal(codeOf(await bare({ SIGNUP_MAX_USERS: '9' }, { password: 'wrong' })), 'INVALID_PASSWORD')
    assert.equal(codeOf(await bare({ AUTH_GUARD_MAX_FAILURES: '9', INSTANCE_LABEL: 'x' })), 'PASSWORD_REQUIRED')
    assert.equal(limits.signupMaxUsers, null)
    assert.equal(limits.instanceLabel, null, 'all or nothing')
    assert.equal((await bare({ INSTANCE_LABEL: 'x' })).statusCode, 200)
  })

  it('refuses what would keep the administrator out', async () => {
    const shut = await person({ isAdmin: true, mustVerifyEmail: true })
    assert.equal(codeOf(await put({ REQUIRE_EMAIL_VERIFICATION: '1' }, {}, shut)), 'SETTING_LOCKS_YOU_OUT')
    assert.equal(codeOf(await put({ AUTH_GUARD_MAX_FAILURES: '1' })), 'SETTING_INVALID')
    // a full server can still be opened again (LIMIT_INSTANCE_STORAGE_MB above saves its way back)
  })

  // -------------------------------------------------------------------------
  // saving
  // -------------------------------------------------------------------------
  it('the second of two administrators is told, and nothing of theirs is saved', async () => {
    const seen = await read(second)
    await set({ INSTANCE_LABEL: 'Ada' })
    const rev = (name: string) => seen.settings.find((s) => s.name === name)!.rev
    const r = await call(second, 'PUT', '/api/admin/settings', {
      changes: [{ name: 'INSTANCE_NOTICE', value: 'mine', rev: rev('INSTANCE_NOTICE') }, { name: 'INSTANCE_LABEL', value: 'Ben', rev: rev('INSTANCE_LABEL') }],
    })
    assert.equal(r.statusCode, 409)
    assert.deepEqual([detail(r).code, detail(r).names], ['SETTINGS_CHANGED', ['INSTANCE_LABEL']])
    assert.deepEqual([limits.instanceLabel, limits.instanceNotice], ['Ada', undefined])
  })

  it('two saves of one setting at the same moment: one is saved', async () => {
    const { rev } = await one('INSTANCE_LABEL')
    const both = await Promise.all(['A', 'B'].map((value) => call(boss, 'PUT', '/api/admin/settings', { changes: [{ name: 'INSTANCE_LABEL', value, rev }] })))
    assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409])
    const [row] = await db.select().from(schema.serverSettings).where(eq(schema.serverSettings.name, 'INSTANCE_LABEL'))
    assert.equal(limits.instanceLabel, row.value)
  })

  it('a value the file has is shown and not changed here; an empty one there leaves it to the screen', async () => {
    process.env.LIMIT_FILE_MB = '3'
    try {
      assert.equal((await one('LIMIT_FILE_MB')).lockedBy, 'LIMIT_FILE_MB')
      assert.equal(codeOf(await put({ LIMIT_FILE_MB: '9' })), 'SETTING_LOCKED')
    } finally {
      process.env.LIMIT_FILE_MB = ''
    }
    assert.equal((await one('LIMIT_FILE_MB')).lockedBy, null)
    await set({ LIMIT_FILE_MB: '9' })
    // the line comes back to the file, and the server starts again: the file wins, the screen's value waits
    process.env.LIMIT_FILE_MB = '3'
    try {
      await loadServerSettings()
      assert.equal(limits.fileMb, 3)
      assert.equal((await one('LIMIT_FILE_MB')).value, '3')
    } finally {
      process.env.LIMIT_FILE_MB = ''
      await loadServerSettings()
    }
    assert.equal(limits.fileMb, 9)
  })

  it('not a setting of the screen: secrets and addresses are refused by name', async () => {
    for (const name of ['APP_SECRET_KEY', 'DATABASE_URL', 'POSTGRES_PASSWORD', 'setup.done', '__proto__']) {
      const r = await call(boss, 'PUT', '/api/admin/settings', { changes: [{ name, value: 'x', rev: 0 }], password: PASSWORD })
      assert.equal(r.statusCode, 400, name)
    }
    const rev = 0
    const twice = await call(boss, 'PUT', '/api/admin/settings', { changes: [{ name: 'INSTANCE_LABEL', value: 'x', rev }, { name: 'INSTANCE_LABEL', value: 'y', rev }] })
    assert.equal(twice.statusCode, 400)
  })

  it('a shorter time: says what goes, and counts again when it is saved', async () => {
    const ws = await workspace(anna, { trashRetentionDays: 60 })
    const old = new Date(Date.now() - 20 * DAY)
    const [root] = await db.insert(schema.pages).values({ workspaceId: ws, title: 'root', createdBy: anna.id, deletedAt: old }).returning()
    // one under it, thrown away later: it goes with its parent
    await db.insert(schema.pages).values({ workspaceId: ws, title: 'child', parentId: root.id, createdBy: anna.id, deletedAt: new Date() })
    await workspace(anna, { deletedAt: old })
    const effect = async (changes: object[]) => (await call(boss, 'POST', '/api/admin/settings/effect', { changes })).json()
    assert.deepEqual(await effect([{ name: 'LIMIT_TRASH_DAYS', value: '30', rev: 0 }]), { trashPages: 0, workspaces: 0, versions: 0 })
    const both = [{ name: 'LIMIT_TRASH_DAYS', value: '10', rev: 0 }, { name: 'WORKSPACE_RESTORE_DAYS', value: '10', rev: 0 }]
    assert.deepEqual(await effect(both), { trashPages: 2, workspaces: 1, versions: 0 })

    const values = { LIMIT_TRASH_DAYS: '10', WORKSPACE_RESTORE_DAYS: '10' }
    const blind = await put(values)
    assert.deepEqual([blind.statusCode, detail(blind).code, detail(blind).trashPages, detail(blind).workspaces], [409, 'SETTINGS_WOULD_DELETE', 2, 1])
    // one more thrown away long ago turns up between looking and saving
    await db.insert(schema.pages).values({ workspaceId: ws, title: 'late', createdBy: anna.id, deletedAt: old })
    assert.equal(codeOf(await put(values, { agreed: { trashPages: 2, workspaces: 1, versions: 0 } })), 'SETTINGS_WOULD_DELETE')
    assert.equal(limits.trashDays, undefined)
    await set(values, { agreed: { trashPages: 3, workspaces: 1, versions: 0 } })
    assert.equal(await housekeeping.purgeOldTrash(new Date(), () => {}), 3)
  })

  it('fewer versions of a page: says how many go, exactly those the pages then lose', async () => {
    const { pruneSet, pruneSnapshots } = await import('../snapshotStore')
    const [ws, other] = [await workspace(anna), await workspace(anna)]
    /** A page with versions, newest last; `who`: an agent's step by that client, or '-' for a person's. */
    const page = async (workspaceId: string, who: string[]) => {
      const [p] = await db.insert(schema.pages).values({ workspaceId, title: 'v', createdBy: anna.id }).returning()
      const t = Date.now() - who.length * 1000
      if (who.length) {
        await db.insert(schema.pageSnapshots).values(who.map((c, i) => ({ pageId: p.id, state: Buffer.from([0, 0]), createdAt: new Date(t + i * 1000), ...(c === '-' ? {} : { viaClient: c, step: { tool: 'patch_section' } }) })))
      }
      return p.id
    }
    const some = (n: number, of: string[]) => Array.from({ length: n }, (_, i) => of[(i * 7 + (i >> 2)) % of.length])
    const ids = [
      await page(ws, some(50, ['-'])),
      await page(ws, some(40, ['-', 'a', 'a', 'b', 'c'])),
      await page(ws, some(30, ['a'])),
      await page(other, [...some(20, ['a', 'b']), ...some(12, ['-'])]),
      await page(other, some(5, ['-', 'a'])),
      await page(other, []),
    ]
    const rows = async (id: string) =>
      (await db.execute(sql`SELECT id, via_client AS via, (step IS NOT NULL) AS "isStep" FROM page_snapshots WHERE page_id = ${id} ORDER BY created_at DESC, id DESC`)) as unknown as { id: string; via: string | null; isStep: boolean }[]
    const effect = async (value: string | null) => (await call(boss, 'POST', '/api/admin/settings/effect', { changes: [{ name: 'LIMIT_VERSIONS_PER_PAGE', value, rev: 0 }] })).json() as { versions: number }
    const before = await Promise.all(ids.map(rows))
    for (const n of [1, 2, 5, 10, 25, 49, 50]) {
      // what does not fit already goes with or without the change
      const gone = new Set(before.flatMap((r) => pruneSet(r)))
      limits.versionsPerPage = n
      const lost = before.flatMap((r) => pruneSet(r)).filter((id) => !gone.has(id)).length
      limits.versionsPerPage = null
      const said = await effect(String(n))
      assert.equal(said.versions, lost, `LIMIT_VERSIONS_PER_PAGE=${n}`)
    }

    for (const id of ids) await pruneSnapshots(id) // as every save does
    const { versions } = await effect('10')
    assert.ok(versions > 60)
    const blind = await put({ LIMIT_VERSIONS_PER_PAGE: '10' })
    assert.deepEqual([blind.statusCode, detail(blind).code, detail(blind).versions, detail(blind).trashPages], [409, 'SETTINGS_WOULD_DELETE', versions, 0])
    ids.push(await page(ws, some(12, ['-']))) // meanwhile
    assert.equal(codeOf(await put({ LIMIT_VERSIONS_PER_PAGE: '10' }, { agreed: { trashPages: 0, workspaces: 0, versions } })), 'SETTINGS_WOULD_DELETE')
    assert.equal(limits.versionsPerPage, null)
    await set({ LIMIT_VERSIONS_PER_PAGE: '10' }, { agreed: { trashPages: 0, workspaces: 0, versions: versions + 2 } })
    const had = (await Promise.all(ids.map(rows))).flat().length
    for (const id of ids) await pruneSnapshots(id)
    assert.equal(had - (await Promise.all(ids.map(rows))).flat().length, versions + 2)
    // and from there: more is no loss, the same neither, less counts from the present limit
    for (const [n, lost] of [['20', 0], ['10', 0], [null, 0]] as const) assert.equal((await effect(n)).versions, lost)
    assert.ok((await effect('3')).versions > 0)
  })

  it('the memory and the database apart: the next save reads the database again and the one after it goes through', async () => {
    await set({ INSTANCE_LABEL: 'Here', SIGNUP_MAX_USERS: '70' })
    // written by a second process
    await db.update(schema.serverSettings).set({ value: 'Elsewhere', rev: sql`rev + 1` }).where(eq(schema.serverSettings.name, 'INSTANCE_LABEL'))
    await db.update(schema.serverSettings).set({ value: '71', rev: sql`rev + 1` }).where(eq(schema.serverSettings.name, 'SIGNUP_MAX_USERS'))
    assert.equal(codeOf(await put({ INSTANCE_LABEL: 'Mine' })), 'SETTINGS_CHANGED')
    assert.deepEqual([(await one('INSTANCE_LABEL')).value, limits.signupMaxUsers], ['Elsewhere', 71])
    await set({ INSTANCE_LABEL: 'Mine' })
    assert.equal(limits.instanceLabel, 'Mine')
    // saved, but the answer of the database got lost
    const real = db.transaction
    db.transaction = (async (...a: Parameters<typeof real>) => {
      await real.apply(db, a)
      throw new Error('connection lost')
    }) as typeof real
    try {
      assert.equal((await put({ INSTANCE_LABEL: 'Kept' })).statusCode, 500)
    } finally {
      db.transaction = real
    }
    assert.deepEqual([limits.instanceLabel, (await one('INSTANCE_LABEL')).value], ['Kept', 'Kept'])
    await set({ INSTANCE_LABEL: 'Next' })
  })

  // -------------------------------------------------------------------------
  // the record
  // -------------------------------------------------------------------------
  const log = async (q = '') => (await call(boss, 'GET', `/api/admin/settings/changes${q}`)).json() as SettingChangesDTO
  const undo = (id: number, extra: object = {}) => call(boss, 'POST', `/api/admin/settings/changes/${id}/undo`, extra)

  it('every change is recorded with who, and can be taken back while nothing came after it', async () => {
    await set({ INSTANCE_LABEL: 'One' })
    await set({ INSTANCE_LABEL: 'Two' })
    const [two, first] = (await log()).changes
    assert.deepEqual([two.name, two.before, two.after, two.by?.name, two.undo], ['INSTANCE_LABEL', 'One', 'Two', 'Ada', false])
    assert.equal(codeOf(await undo(first.id)), 'SETTINGS_CHANGED')
    assert.equal((await undo(two.id)).statusCode, 200)
    assert.equal(limits.instanceLabel, 'One')
    const [back] = (await log()).changes
    assert.deepEqual([back.before, back.after, back.undo], ['Two', 'One', true])
    // taking back sign-up asks who it is, as making the change did
    await set({ SIGNUP_MAX_USERS: '77' })
    const [cap] = (await log()).changes
    assert.equal(codeOf(await undo(cap.id)), 'PASSWORD_REQUIRED')
    assert.equal((await undo(cap.id, { password: PASSWORD })).statusCode, 200)
    assert.equal(limits.signupMaxUsers, null)
    assert.equal((await undo(999_999_999)).statusCode, 404)
  })

  it('the same value again is no change', async () => {
    await set({ INSTANCE_LABEL: 'Same' })
    const n = (await log()).changes[0].id
    await set({ INSTANCE_LABEL: 'Same' })
    assert.equal((await log()).changes[0].id, n)
  })

  it('comes in pages, and stays when the person is gone', async () => {
    const guest = await person({ isAdmin: true, name: 'Temp' })
    assert.equal((await put({ INSTANCE_LABEL: 'By temp' }, {}, guest)).statusCode, 200)
    await db.delete(schema.users).where(eq(schema.users.id, guest.id))
    assert.equal((await log()).changes[0].by, null)
    await db.insert(schema.serverSettingChanges).values(Array.from({ length: 60 }, (_, i) => ({ name: 'INSTANCE_LABEL', before: `${i}`, after: `${i + 1}` })))
    const page = await log()
    assert.equal(page.changes.length, 50)
    const rest = await log(`?before=${page.next}`)
    assert.ok(rest.changes.length >= 10 && rest.changes[0].id < page.changes[49].id)
  })

  it('of a secret, only that it changed', async () => {
    const [row] = await db.insert(schema.serverSettingChanges).values({ name: 'INSTANCE_LABEL', before: 'sealed-before', after: 'sealed-after', secret: true }).returning()
    const c = (await log()).changes.find((x) => x.id === row.id)!
    assert.deepEqual([c.before, c.after], [null, null])
    assert.equal((await undo(row.id)).statusCode, 404)
  })

  // -------------------------------------------------------------------------
  // broken values, the status, the upgrade
  // -------------------------------------------------------------------------
  it('a stored value that cannot be read: the server starts, closes, says it, and a save repairs it', async () => {
    const store = (name: string, value: string | null) =>
      db.insert(schema.serverSettings).values({ name, value }).onConflictDoUpdate({ target: schema.serverSettings.name, set: { value } })
    await set({ SIGNUP_MAX_USERS: '500', LIMIT_PAGES_PER_WORKSPACE: '500', INSTANCE_LABEL: 'Kept' })
    await store('SIGNUP_MAX_USERS', 'five hundred')
    await store('SIGNUP_REQUIRE_KEY', '')
    await store('LIMIT_PAGES_PER_WORKSPACE', '500 pages')
    await store('SOMETHING_OF_A_LATER_VERSION', '{}')
    const lines: string[] = []
    await loadServerSettings((m) => lines.push(m))
    assert.equal(limits.signupMaxUsers, 1)
    assert.equal(env.signupRequireKey, true)
    assert.equal(limits.pagesPerWorkspace, 1)
    assert.equal(limits.instanceLabel, 'Kept', 'the others count as they are')
    assert.equal(codeOf(await register()), 'SIGNUP_FULL')
    assert.ok(lines.some((l) => l.includes('cannot be read') && l.includes('SIGNUP_MAX_USERS')))
    assert.ok(!lines.join().includes('five hundred'), 'the value itself is not logged')
    const status = (await call(boss, 'GET', '/api/admin/status')).json() as { issues: { key: string; level: string; data: Record<string, unknown> }[] }
    const item = status.issues.find((i) => i.key === 'app.settings')
    assert.equal(item?.level, 'error')
    assert.match(String(item?.data.names), /LIMIT_PAGES_PER_WORKSPACE.*SIGNUP_MAX_USERS|SIGNUP_MAX_USERS.*LIMIT_PAGES_PER_WORKSPACE/)
    assert.equal((await one('SIGNUP_MAX_USERS')).broken, true)
    await set({ SIGNUP_MAX_USERS: '600', SIGNUP_REQUIRE_KEY: null, LIMIT_PAGES_PER_WORKSPACE: null })
    assert.deepEqual([limits.signupMaxUsers, env.signupRequireKey, limits.pagesPerWorkspace], [600, false, null])
    assert.equal((await one('SIGNUP_MAX_USERS')).broken, false)
  })

  it('what is used now: numbers, and the busiest workspaces by name', async () => {
    const u = (await call(boss, 'GET', '/api/admin/settings/usage')).json() as Record<string, unknown>
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM users WHERE NOT trial`)) as unknown as { n: number }[]
    assert.equal(u.users, n)
    assert.ok(Number(u.storageBytes) > MB && Number(u.biggestFileBytes) >= 2 * MB)
    for (const k of ['topStorage', 'topPages', 'topMembers', 'trash']) assert.ok(u[k], k)
  })

  it('a database of 0.45 comes up with every value as it was, and does not count as new', async () => {
    const postgres = (await import('postgres')).default
    const { drizzle } = await import('drizzle-orm/postgres-js')
    const { migrate } = await import('drizzle-orm/postgres-js/migrator')
    const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
    const name = `inkling_from45_${process.pid}_${tag()}`
    await admin.unsafe(`CREATE DATABASE ${name}`)
    const url = new URL(process.env.DATABASE_URL!)
    url.pathname = `/${name}`
    const old = postgres(url.toString(), { max: 1, onnotice: () => {} })
    const folder = mkdtempSync(path.join(tmpdir(), 'inkling-drizzle-'))
    try {
      cpSync(env.drizzleDir, folder, { recursive: true })
      const journalFile = path.join(folder, 'meta/_journal.json')
      const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: { idx: number }[] }
      const upTo = (n: number) => writeFileSync(journalFile, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx <= n) }))
      upTo(80)
      await migrate(drizzle(old), { migrationsFolder: folder })
      await old`INSERT INTO users (email, name, password_hash, is_admin) VALUES ('old@example.com', 'Old', 'x', true)`
      upTo(9999)
      await migrate(drizzle(old), { migrationsFolder: folder })
      const rows = await old`SELECT name, value FROM server_settings`
      assert.deepEqual(rows.map((r) => ({ ...r })), [{ name: 'setup.done', value: 'upgrade' }], 'no setting, and the guide for a new server is over')
    } finally {
      await old.end()
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await admin.end()
      rmSync(folder, { recursive: true, force: true })
    }
    // This database was made empty: no such note. With no setting stored, starting changes nothing.
    assert.equal((await db.select().from(schema.serverSettings).where(eq(schema.serverSettings.name, 'setup.done'))).length, 0)
    await db.delete(schema.serverSettings)
    const { parseLimitsEnv } = await import('../limits')
    const { parseAgentUploadEnv } = await import('../agentUploads')
    const { readScreenEnv, readUpdateEnv } = await import('../env')
    // what the operator has in the file, on a server without a stored setting
    const file = { SIGNUP_REQUIRE_KEY: '0', SIGNUP_MAX_USERS: '40', LIMIT_TRASH_DAYS: '14', AUTH_GUARD_MAX_FAILURES: '7', DISABLED_FEATURES: 'slack', AGENT_UPLOAD_MAX_MB: '8', UPDATE_MODE: 'force', DEFAULT_LOCALE: 'ko' }
    Object.assign(process.env, file)
    try {
      const lines: string[] = []
      await loadServerSettings((m) => lines.push(m))
      assert.deepEqual(lines, [])
      assert.deepEqual(limits, parseLimitsEnv(process.env))
      assert.deepEqual(agentUploadEnv, parseAgentUploadEnv(process.env))
      const pick = <T extends object>(from: object, like: T) => Object.fromEntries(Object.keys(like).map((k) => [k, (from as Record<string, unknown>)[k]]))
      assert.deepEqual(pick(env, readScreenEnv({})), readScreenEnv(process.env))
      assert.deepEqual(pick(updateEnv, readUpdateEnv({})), readUpdateEnv(process.env))
      const status = (await call(boss, 'GET', '/api/admin/status')).body
      assert.ok(!status.includes('app.settings'), 'nor a new line in the status')
    } finally {
      for (const k of Object.keys(file)) process.env[k] = ''
      await loadServerSettings()
    }
  })
})
