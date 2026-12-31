// Ways back into an account when the server sends no mail (docs/adr/2840-*, 2841-*): a single-use
// signup key resets its person's password for 30 days, then only while no other admin could help;
// the code and the new password change together or not at all. Also the invite code length (2843).
// A database of its own: the cases count the admins of the whole server.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.SIGNUP_REQUIRE_KEY = '1'
process.env.AUTH_GUARD_MAX_FAILURES = '1000'
process.env.AUTH_GUARD_ACCOUNT_FAILURES = '1000'
for (const k of ['DELEGATED_AUTH_URL', 'SMTP_HOST', 'MAIL_FROM', 'REQUIRE_EMAIL_VERIFICATION', 'OIDC_ISSUER']) delete process.env[k]

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] password recovery on a server without mail', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const kit = await import('../restrictedMode/restrictedTestKit')
  const drop = await kit.scratchDatabase('recovery')
  const { db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { createSession, SESSION_COOKIE } = await import('../auth')
  const { hashSignupKey } = await import('../secretsAtRest')
  const { newSignupKey } = await import('../util')
  const app = await kit.buildRestrictedApp()
  after(async () => {
    await app.close()
    await drop()
  })

  const tag = () => randomBytes(4).toString('hex')
  const post = (url: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url: `/api${url}`, payload: payload as object, headers })
  const codeOf = (r: { json: () => unknown }) => (r.json() as { error?: { code?: string } }).error?.code

  /** Signs up with a key of its own, `days` ago. */
  async function person(days: number, opts: { maxUses?: number; admin?: boolean; lang?: string } = {}) {
    const key = newSignupKey()
    await db.insert(schema.signupKeys).values({ key: hashSignupKey(key), maxUses: opts.maxUses ?? 1 })
    const email = `p-${tag()}@test.dev`
    const r = await post('/auth/register', { email, name: 'P', password: 'first password', signupKey: key }, opts.lang ? { 'accept-language': opts.lang } : {})
    assert.equal(r.statusCode, 200, r.body)
    const id = (r.json() as { user: { id: string } }).user.id
    await db
      .update(schema.users)
      .set({ createdAt: sql`now() - make_interval(days => ${days})`, isAdmin: opts.admin ?? false })
      .where(eq(schema.users.id, id))
    return { id, email, key }
  }
  const reset = (p: { email: string }, code: string, newPassword = 'second password') =>
    post('/auth/reset-password', { email: p.email, code, newPassword })
  const login = async (p: { email: string }, password: string) => (await post('/auth/login', { email: p.email, password })).statusCode
  const cookie = async (id: string) => ({ cookie: `${SESSION_COOKIE}=${(await createSession(id)).token}` })
  const recoveryShown = async (admin: { id: string }, id: string) => {
    const r = await app.inject({ method: 'GET', url: '/api/admin/users', headers: await cookie(admin.id) })
    return (r.json() as { users: { id: string; signupKeyRecovery: boolean }[] }).users.find((u) => u.id === id)?.signupKeyRecovery
  }

  it('the only admin keeps the key: nobody else could issue a code', async () => {
    const only = await person(400, { admin: true })
    assert.equal(await recoveryShown(only, only.id), true)
    assert.equal((await reset(only, only.key)).statusCode, 200)
    assert.equal(await login(only, 'second password'), 200)
    // a second admin can help, so the key stops working; that admin's own old key does too
    const other = await person(400, { admin: true })
    for (const p of [only, other]) {
      const r = await reset(p, p.key, 'third password')
      assert.equal(r.statusCode, 400, r.body)
      assert.equal(codeOf(r), 'INVALID_RESET')
      assert.equal(await recoveryShown(only, p.id), false)
    }
    assert.equal(await login(only, 'second password'), 200)
    // an admin whose sign-in service was turned off cannot help: not counted
    await db.update(schema.users).set({ origin: 'oidc' }).where(eq(schema.users.id, other.id))
    assert.equal(await recoveryShown(only, only.id), true)
    assert.equal((await reset(only, only.key, 'third password')).statusCode, 200)
    await db.update(schema.users).set({ origin: 'local' }).where(eq(schema.users.id, other.id))
  })

  it('30 days after sign-up the key stops, and the admin way still opens the account', async () => {
    const admin = await person(1, { admin: true })
    const fresh = await person(29)
    assert.equal(await recoveryShown(admin, fresh.id), true)
    assert.equal((await reset(fresh, fresh.key)).statusCode, 200)

    const old = await person(31)
    assert.equal(await recoveryShown(admin, old.id), false)
    const refused = await reset(old, old.key)
    assert.equal(refused.statusCode, 400, refused.body)
    // the same answer as for an unknown account
    assert.equal(refused.body, (await reset({ email: `nobody-${tag()}@test.dev` }, old.key)).body)
    assert.equal(await login(old, 'first password'), 200)

    // way 1: ask, and the admin issues a code
    assert.equal((await post('/auth/forgot-password', { email: old.email, note: 'me' })).statusCode, 200)
    const list = async () => app.inject({ method: 'GET', url: '/api/admin/reset-requests', headers: await cookie(admin.id) })
    let queue = await list() // written after the answer (docs/adr/2842-*)
    for (let i = 0; i < 200 && !queue.body.includes(old.email); i++) {
      await new Promise((r) => setTimeout(r, 25))
      queue = await list()
    }
    assert.match(queue.body, new RegExp(old.email))
    const issued = await post(`/admin/users/${old.id}/reset-code`, {}, await cookie(admin.id))
    assert.equal((await reset(old, (issued.json() as { code: string }).code)).statusCode, 200)
    assert.equal(await login(old, 'second password'), 200)
    // way 2: a temporary password
    const temp = await post(`/admin/users/${old.id}/temp-password`, {}, await cookie(admin.id))
    assert.equal(await login(old, (temp.json() as { password: string }).password), 200)
  })

  it('the account says the password is temporary until its person chooses one, by either way', async () => {
    const admin = await person(1, { admin: true })
    const p = await person(1)
    const me = async () =>
      ((await app.inject({ method: 'GET', url: '/api/auth/me', headers: await cookie(p.id) })).json() as { user: { passwordTemporary?: boolean } }).user
    const issue = async () => ((await post(`/admin/users/${p.id}/temp-password`, {}, await cookie(admin.id))).json() as { password: string }).password
    assert.ok(!('passwordTemporary' in (await me())), 'absent for a password of their own')
    const temp = await issue()
    assert.equal((await me()).passwordTemporary, true)
    // not by "changing" it to itself, and the wrong password does not say which it is
    const change = async (currentPassword: string, newPassword: string) =>
      post('/auth/change-password', { currentPassword, newPassword }, await cookie(p.id))
    const same = await change(temp, temp)
    assert.deepEqual([same.statusCode, codeOf(same)], [400, 'SAME_PASSWORD'])
    assert.equal(codeOf(await change('not the password', temp)), 'INVALID_PASSWORD')
    assert.equal((await me()).passwordTemporary, true)
    assert.equal(await login(p, temp), 200)
    const changed = await post('/auth/change-password', { currentPassword: temp, newPassword: 'chosen password' }, await cookie(p.id))
    assert.equal(changed.statusCode, 200, changed.body)
    assert.ok(!('passwordTemporary' in (await me())))
    await issue()
    const { code } = (await post(`/admin/users/${p.id}/reset-code`, {}, await cookie(admin.id))).json() as { code: string }
    assert.equal((await reset(p, code)).statusCode, 200)
    assert.ok(!('passwordTemporary' in (await me())), 'a reset code sets a password of their own')
  })

  it('a verified address does not end the key while the server sends no mail', async () => {
    const p = await person(3)
    await db.update(schema.users).set({ emailVerifiedAt: new Date() }).where(eq(schema.users.id, p.id))
    assert.equal((await reset(p, p.key)).statusCode, 200)
  })

  it('a shared key and a revoked key never reset a password', async () => {
    const shared = await person(1, { maxUses: 2 })
    assert.equal((await reset(shared, shared.key)).statusCode, 400)
    const revoked = await person(1)
    await db.delete(schema.signupKeys).where(eq(schema.signupKeys.key, hashSignupKey(revoked.key)))
    assert.equal((await reset(revoked, revoked.key)).statusCode, 400)
  })

  it('a code survives a password change that failed', async () => {
    const { issueResetCode } = await import('../accounts')
    const p = await person(1)
    const { code } = await issueResetCode(p.id, null)
    // the last statement of the change fails: everything before it must be undone
    await db.insert(schema.passwordResetRequests).values({ userId: p.id })
    await db.execute(sql.raw(`
      CREATE FUNCTION fail_reset() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$;
    `))
    await db.execute(sql.raw(`CREATE TRIGGER fail_reset BEFORE UPDATE ON password_reset_requests FOR EACH ROW EXECUTE FUNCTION fail_reset()`))
    const quiet = console.error
    console.error = () => {}
    try {
      assert.equal((await reset(p, code)).statusCode, 500)
    } finally {
      console.error = quiet
      await db.execute(sql.raw('DROP TRIGGER fail_reset ON password_reset_requests'))
    }
    assert.equal(await login(p, 'first password'), 200, 'the old password still works')
    assert.equal((await reset(p, code)).statusCode, 200, 'and so does the code')
    assert.equal(await login(p, 'second password'), 200)
  })

  it('one code changes the password once, however many requests carry it', async () => {
    const { issueResetCode } = await import('../accounts')
    const p = await person(40)
    await person(1, { admin: true })
    const { code } = await issueResetCode(p.id, null)
    const results = await Promise.all(['a', 'b', 'c', 'd'].map((x) => reset(p, code, `password of ${x}`)))
    assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 400, 400, 400])
  })

  it('a reset and other password work of the same account do not block each other', async () => {
    const { issueResetCode, setPassword } = await import('../accounts')
    const p = await person(1)
    for (let i = 0; i < 5; i++) {
      const { code } = await issueResetCode(p.id, null)
      const [r] = await Promise.all([reset(p, code), setPassword(p.id, 'by an admin 1'), issueResetCode(p.id, null)])
      assert.ok([200, 400].includes(r.statusCode), r.body)
    }
  })

  it('sign-up saves the language the screen was in, and nothing when none was sent', async () => {
    const localeOf = async (id: string) => (await db.select({ l: schema.users.locale }).from(schema.users).where(eq(schema.users.id, id)))[0].l
    assert.equal(await localeOf((await person(0, { lang: 'ko' })).id), 'ko')
    assert.equal(await localeOf((await person(0, { lang: 'en-US,en;q=0.9' })).id), 'en')
    assert.equal(await localeOf((await person(0, { lang: 'fr' })).id), null)
    assert.equal(await localeOf((await person(0)).id), null)
  })

  it('new invite codes have 16 characters, and a 10-character one still opens its workspace', async () => {
    const { hashInviteCode } = await import('../secretsAtRest')
    const owner = await person(0)
    const guest = await person(0)
    const made = (await post('/workspaces', { name: 'Team' }, await cookie(owner.id))).json() as { workspace: { id: string; inviteCode: string } }
    assert.match(made.workspace.inviteCode, /^[A-HJKMNP-Z2-9]{16}$/)
    const g = await cookie(guest.id)
    const preview = await app.inject({ method: 'GET', url: `/api/workspaces/invite-preview?code=${made.workspace.inviteCode}`, headers: g })
    assert.equal(preview.statusCode, 200, preview.body)
    await db.update(schema.workspaces).set({ inviteCode: hashInviteCode('ABCDEFGH23') }).where(eq(schema.workspaces.id, made.workspace.id))
    assert.equal((await post('/workspaces/join', { inviteCode: 'abcdefgh23' }, g)).statusCode, 200)
  })
})
