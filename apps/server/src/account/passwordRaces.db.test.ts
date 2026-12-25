// A password change against work that began before it (docs/adr/2845-*): a sign-in with the old password,
// a token, an OAuth code, a calendar link, a two-step setup and another password change that were let in
// first must leave nothing behind it. The order is forced: the change is held open in a transaction of
// this file, the request runs until it is done or waits for that transaction, then the change commits.
// A database of its own, so "waits for a lock" can only mean this file's requests.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.AUTH_GUARD_MAX_FAILURES = '100000'
process.env.AUTH_GUARD_ACCOUNT_FAILURES = '100000'
for (const k of ['DELEGATED_AUTH_URL', 'OIDC_ISSUER', 'SMTP_HOST', 'MAIL_FROM', 'REQUIRE_EMAIL_VERIFICATION']) delete process.env[k]

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] password changes and requests already under way', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const kit = await import('../restrictedMode/restrictedTestKit')
  const drop = await kit.scratchDatabase('races')
  const postgres = (await import('postgres')).default
  const raw = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} })
  const { db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { AppError } = await import('../errors')
  const { createSession, hashPassword, SESSION_COOKIE } = await import('../auth')
  const accounts = await import('../accounts')
  const totp = await import('../totp')
  const Fastify = (await import('fastify')).default
  const app = Fastify()
  await app.register(import('@fastify/cookie'))
  const broken: string[] = []
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } })
    const cause = (err as { cause?: { code?: string } }).cause
    broken.push(`${req.url} ${cause?.code ?? (err as { code?: string }).code ?? String(err)}`)
    return reply.code(500).send({ error: { code: 'INTERNAL', message: String(err) } })
  })
  const oauth = await import('../routes/oauth')
  await oauth.registerOAuthRoutes(app)
  await app.register(
    async (api) => {
      await (await import('../routes/auth')).registerAuthRoutes(api)
      await oauth.registerOAuthApiRoutes(api)
      await (await import('../routes/apiTokens')).registerApiTokenRoutes(api)
      await (await import('../routes/ical')).registerIcalApiRoutes(api)
      await (await import('../routes/twoFactor')).registerTwoFactorRoutes(api)
      await (await import('./routes')).registerAccountRoutes(api)
    },
    { prefix: '/api' },
  )
  await app.ready()
  after(async () => {
    await app.close()
    await raw.end()
    await drop()
  })

  const tag = () => randomBytes(4).toString('hex')
  const [oldHash, newHash] = await Promise.all([hashPassword('old password'), hashPassword('owner password')])
  await db.insert(schema.users).values({ email: `admin-${tag()}@t.t`, name: 'Admin', passwordHash: 'x', isAdmin: true })
  const clientId = `ink_c_${tag()}`
  const redirect = 'http://localhost:9/cb'
  await db.insert(schema.oauthClients).values({ id: clientId, name: 'Race client', redirectUris: [redirect] })

  async function person() {
    const [u] = await db.insert(schema.users).values({ email: `p-${tag()}@t.t`, name: 'P', passwordHash: oldHash }).returning()
    return { id: u.id, email: u.email, cookie: `${SESSION_COOKIE}=${(await createSession(u.id)).token}` }
  }
  type P = Awaited<ReturnType<typeof person>>
  const post = (p: P | null, url: string, payload: unknown = {}) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers: p ? { cookie: p.cookie } : {} })
  const login = (p: P, password: string) => post(null, '/api/auth/login', { email: p.email, password })
  const verifier = randomBytes(32).toString('base64url')
  const approve = (p: P) =>
    post(p, '/api/oauth/authorize', {
      client_id: clientId, redirect_uri: redirect, response_type: 'code', decision: 'allow',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })
  const codeOf = (r: Awaited<ReturnType<typeof approve>>) => new URL((r.json() as { redirectTo: string }).redirectTo).searchParams.get('code')!
  const exchange = (code: string) =>
    post(null, '/oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: redirect })
  /** Sessions and credentials the account has. */
  async function credentials(id: string): Promise<Record<string, number>> {
    const [r] = (await db.execute(sql`SELECT
      (SELECT count(*)::int FROM sessions WHERE user_id = ${id}) AS sessions,
      (SELECT count(*)::int FROM api_tokens WHERE user_id = ${id}) AS tokens,
      (SELECT count(*)::int FROM oauth_grants WHERE user_id = ${id}) AS grants,
      (SELECT count(*)::int FROM oauth_codes WHERE user_id = ${id}) AS codes,
      (SELECT count(*)::int FROM ical_tokens WHERE user_id = ${id}) AS ical,
      (SELECT count(*)::int FROM user_totp WHERE user_id = ${id} AND enabled_at IS NOT NULL) AS totp`)) as unknown as Record<string, number>[]
    return { ...r }
  }
  const none = { sessions: 0, tokens: 0, grants: 0, codes: 0, ical: 0, totp: 0 }

  /** Runs `request` while a password change of `p` is written but not committed; commits once it is done or waits. */
  async function during<T>(p: P, request: () => Promise<T>): Promise<T> {
    let out: Promise<T> | undefined
    await raw.begin(async (tx) => {
      await tx`UPDATE users SET password_hash = ${newHash} WHERE id = ${p.id}`
      for (const t of ['sessions', 'oauth_grants', 'oauth_codes', 'api_tokens', 'ical_tokens']) await tx`DELETE FROM ${tx(t)} WHERE user_id = ${p.id}`
      let done = false
      out = request()
      out.then(() => (done = true), () => (done = true))
      for (let i = 0; !done; i++) {
        const [w] = await tx`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
        if (w.n > 0) return
        if (i > 1500) throw new Error('the request neither finished nor waited')
        await new Promise((r) => setTimeout(r, 5))
      }
    })
    return out!
  }

  it('a sign-in with the old password leaves no session', async () => {
    const p = await person()
    const r = await during(p, () => login(p, 'old password'))
    assert.equal(r.statusCode, 401, r.body)
    assert.deepEqual(await credentials(p.id), none)
    assert.equal((await login(p, 'owner password')).statusCode, 200)
  })

  for (const [what, make] of [
    ['an API token', (p: P) => post(p, '/api/tokens', { name: 'T', expiresInDays: 30, access: 'write', range: { kind: 'all' } })],
    ['an agent token', (p: P) => post(p, '/api/agent-tokens', { name: `Agent ${tag()}`, expiresInDays: 30, access: 'write', range: { kind: 'all' } })],
    ['a calendar link', (p: P) => post(p, '/api/me/ical')],
    ['an approved OAuth code', approve],
  ] as const) {
    it(`${what} asked for just before leaves nothing`, async () => {
      const ok = await person()
      assert.ok([200, 201].includes((await make(ok)).statusCode), 'works on its own')
      const p = await person()
      const r = await during(p, () => make(p))
      assert.equal(r.statusCode, 401, r.body)
      assert.deepEqual(await credentials(p.id), none)
    })
  }

  it('two-step verification is not switched on by a session that ended', async () => {
    const p = await person()
    const setup = await post(p, '/api/auth/2fa/setup', { password: 'old password' })
    assert.equal(setup.statusCode, 200, setup.body)
    const secret = (setup.json() as { secret: string }).secret
    const r = await during(p, () => post(p, '/api/auth/2fa/enable', { code: totp.hotp(totp.base32Decode(secret), totp.totpStep(Date.now() / 1000)) }))
    assert.equal(r.statusCode, 401, r.body)
    assert.deepEqual(await credentials(p.id), none)
  })

  it('a code approved before a password change cannot be exchanged after it', async () => {
    const p = await person()
    const code = codeOf(await approve(p))
    await accounts.setPassword(p.id, 'owner password')
    const r = await exchange(code)
    assert.equal(r.statusCode, 400, r.body)
    assert.deepEqual(await credentials(p.id), none)
    // on its own it works
    const q = await person()
    assert.equal((await exchange(codeOf(await approve(q)))).statusCode, 200)
  })

  it('a change with the old password does not write over a reset that just finished', async () => {
    const p = await person()
    const r = await during(p, () => post(p, '/api/auth/change-password', { currentPassword: 'old password', newPassword: 'thief password' }))
    assert.equal(r.statusCode, 400, r.body)
    assert.equal((r.json() as { error: { code: string } }).error.code, 'INVALID_PASSWORD')
    assert.equal((await login(p, 'owner password')).statusCode, 200)
    assert.equal((await login(p, 'thief password')).statusCode, 401)
  })

  it('all of it at once, with accounts being deleted: no deadlock, nothing left behind', async () => {
    broken.length = 0
    const failed: string[] = []
    const note = (e: { cause?: { code?: string }; code?: string }) => void failed.push(String(e?.cause?.code ?? e?.code ?? e))
    for (let i = 0; i < 40; i++) {
      const p = await person()
      const grantCode = codeOf(await approve(p))
      const { code } = await accounts.issueResetCode(p.id, null)
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const [reset] = await Promise.all([
        post(null, '/api/auth/reset-password', { email: p.email, code, newPassword: 'owner password' }),
        ...[0, 1, 2].map((k) => wait((i * 3 + k * 9) % 50).then(() => login(p, 'old password'))),
        wait(i % 45).then(() => post(p, '/api/tokens', { name: 'T', expiresInDays: 30, access: 'read', range: { kind: 'all' } })),
        wait(i % 45).then(() => post(p, '/api/agent-tokens', { name: `Agent ${tag()}`, expiresInDays: 30, access: 'read', range: { kind: 'all' } })),
        wait(i % 45).then(() => post(p, '/api/me/ical')),
        wait(i % 45).then(() => approve(p)),
        wait(i % 45).then(() => exchange(grantCode)),
        wait(i % 40).then(() => post(p, '/api/auth/change-password', { currentPassword: 'old password', newPassword: 'other password' })),
        accounts.issueResetCode(p.id, null).catch(note),
        accounts.claimVerifyToken(p.id, p.email).catch(note),
        ...(i % 4 === 3 ? [wait(i % 50).then(() => app.inject({ method: 'DELETE', url: '/api/me', headers: { cookie: p.cookie }, payload: { confirm: p.email, password: 'old password' } }))] : []),
      ])
      if (reset.statusCode === 200 && i % 4 !== 3) {
        assert.deepEqual(await credentials(p.id), none, `round ${i}`)
        assert.equal((await login(p, 'owner password')).statusCode, 200, `round ${i}`)
      }
    }
    // the code or the account may be gone (23503); a deadlock (40P01) or a timeout may not happen
    assert.deepEqual([...broken, ...failed].filter((x) => !x.endsWith('23503')), [])
    assert.equal((await db.select().from(schema.users).where(eq(schema.users.name, 'Admin'))).length, 1)
  })
})
