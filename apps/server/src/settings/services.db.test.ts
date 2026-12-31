// The services set up on the admin screen (docs/adr/3214-*, 3216-*), over the routes and without a restart, against a mail
// server, a sign-in provider, an embedding endpoint and a Notion of this process; nothing leaves the machine:
//  - turned on only with exactly what was tried out, and then in use at once;
//  - a stored secret never goes to another address, and never comes back: not in an answer, a log line, an error, the
//    record of changes, the status or the database;
//  - without APP_SECRET_KEY nothing secret is stored; with another one the service fails closed and the status says it;
//  - only an administrator in a browser; the first steps open on a new server only.
// run-tests: db-exclusive
for (const k of ['DELEGATED_AUTH_URL', 'REQUIRE_EMAIL_VERIFICATION', 'SIGNUP_REQUIRE_KEY', 'ONBOARDING', 'LOGIN_ID_MODE', 'APP_URL', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ALLOWED_DOMAINS', 'OIDC_AUTO_CREATE', 'OIDC_LINK_EXISTING', 'OIDC_REQUIRE_MFA', 'EMBEDDING_URL', 'EMBEDDING_MODEL', 'EMBEDDING_API_KEY', 'EMBEDDING_DIMENSIONS', 'NOTION_TOKEN'])
  process.env[k] = ''
process.env.PUBLIC_URL = 'https://notes.example.com'
process.env.APP_SECRET_KEY = 'services-test-key-0123456789-abcdefghij'
process.env.AUTH_GUARD_MAX_FAILURES = '1000'
process.env.AUTH_GUARD_ACCOUNT_FAILURES = '1000'

import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createServer as createHttp } from 'node:http'
import { createServer, type AddressInfo, type Server } from 'node:net'
import { after, beforeEach, describe, it } from 'node:test'
import type { ServerSettingsDTO, ServiceTestResult, SettingChangesDTO, SettingService } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
const listen = async (s: Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  return (s.address() as AddressInfo).port
}

const MAIL_PASS = `mail-pass-${randomBytes(8).toString('hex')}`
const CLIENT_SECRET = `client-secret-${randomBytes(8).toString('hex')}`
const API_KEY = `sk-embed-${randomBytes(8).toString('hex')}`
const NOTION = `ntn_${randomBytes(12).toString('hex')}`
const WRONG = `wrong-secret-${randomBytes(8).toString('hex')}`
const SECRETS = [MAIL_PASS, CLIENT_SECRET, API_KEY, NOTION, WRONG]

/** Takes mail for who signs in as `notes` with MAIL_PASS; repeats what was sent when it refuses, as some do. */
function fakeSmtp() {
  const mails: { to: string; text: string }[] = []
  const seen: string[] = []
  const server = createServer((sock) => {
    sock.write('220 test ESMTP\r\n')
    let data = false
    let buf = ''
    let to = ''
    sock.on('error', () => {})
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      for (;;) {
        const end = buf.indexOf(data ? '\r\n.\r\n' : '\r\n')
        if (end < 0) return
        const part = buf.slice(0, end)
        buf = buf.slice(end + (data ? 5 : 2))
        if (data) {
          mails.push({ to, text: part.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))) })
          data = false
          sock.write('250 OK\r\n')
        } else if (/^EHLO/i.test(part)) sock.write('250-test\r\n250 AUTH PLAIN\r\n')
        else if (/^AUTH PLAIN/i.test(part)) {
          const [, user, pass] = Buffer.from(part.slice(11), 'base64').toString('utf8').split('\0')
          seen.push(pass)
          sock.write(user === 'notes' && pass === MAIL_PASS ? '235 OK\r\n' : `535 bad password ${pass}\r\n`)
        } else if (/^DATA/i.test(part)) {
          data = true
          sock.write('354 go\r\n')
        } else if (/^QUIT/i.test(part)) sock.end('221 bye\r\n')
        else {
          to = /^RCPT TO:<(.+?)>/i.exec(part)?.[1] ?? to
          sock.write('250 OK\r\n')
        }
      }
    })
  })
  return { mails, seen, server }
}

describe('[db] services on the admin screen', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const smtp = fakeSmtp()
  const other = fakeSmtp()
  const smtpPort = String(await listen(smtp.server))
  const otherPort = String(await listen(other.server))

  // embeddings: the key counts, and a refusal repeats it
  let vector = 8
  const embedSeen: string[] = []
  const embed = createHttp((req, res) => {
    embedSeen.push(req.headers.authorization ?? '')
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      const ok = req.headers.authorization === `Bearer ${API_KEY}`
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' })
      const input = (JSON.parse(raw) as { input: string[] }).input
      res.end(JSON.stringify(ok ? { data: input.map((_, index) => ({ index, embedding: Array.from({ length: vector }, (_v, i) => i + 1) })) } : { error: { message: `no such key: ${req.headers.authorization}` } }))
    })
  })
  const embedUrl = `http://127.0.0.1:${await listen(embed)}/v1`

  // the sign-in provider
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const codes = new Map<string, Record<string, unknown>>()
  const idp = createHttp((req, res) => {
    const url = new URL(req.url ?? '/', ISSUER)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/.well-known/openid-configuration') return json(200, { issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks` })
    if (url.pathname === '/jwks') return json(200, { keys: [{ ...(keys.publicKey.export({ format: 'jwk' }) as object), kid: 'k1', use: 'sig', alg: 'RS256' }] })
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      if (req.headers.authorization !== `Basic ${Buffer.from(`inkling:${CLIENT_SECRET}`).toString('base64')}`) return json(401, { error: 'invalid_client', error_description: req.headers.authorization })
      const claims = codes.get(new URLSearchParams(raw).get('code') ?? '')
      if (!claims) return json(400, { error: 'invalid_grant' })
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      const body = `${part({ alg: 'RS256', kid: 'k1' })}.${part(claims)}`
      return json(200, { id_token: `${body}.${sign('sha256', Buffer.from(body), keys.privateKey).toString('base64url')}` })
    })
  })
  const ISSUER = `http://127.0.0.1:${await listen(idp)}`

  // Notion has one address, so its answers are given here
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!String(input).startsWith('https://api.notion.com/')) return realFetch(input, init)
    const sent = new Headers(init?.headers).get('authorization')
    return sent === `Bearer ${NOTION}` ? Response.json({ name: 'Bot', bot: { workspace_name: 'Studio' } }) : Response.json({ message: `bad token ${sent}` }, { status: 401 })
  }) as typeof fetch

  // everything that is said anywhere
  const said: string[] = []
  for (const m of ['log', 'info', 'warn', 'error'] as const) {
    const was = console[m]
    console[m] = (...a: unknown[]) => {
      said.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' '))
      was(...a)
    }
  }

  const kit = await import('../restrictedMode/restrictedTestKit')
  const drop = await kit.scratchDatabase('services')
  const { db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const envs = await import('../env')
  const { env } = envs
  const { sendMail } = await import('../mail')
  const { semanticConfig, onSemanticConfigChange } = await import('../context/semanticConfig')
  const { _resetSecretBoxCache } = await import('../secretBox')
  const { verificationEnforced } = await import('../accounts')
  const { loadServerSettings, settingsFact } = await import('./store')
  const { _resetServiceTests } = await import('./services')
  const { hashPassword, createSession, SESSION_COOKIE } = await import('../auth')
  const { OIDC_COOKIE } = await import('../routes/oidc')
  const h = await import('../mcpTools/testHarness')
  const Fastify = (await import('fastify')).default
  const app = await kit.buildRestrictedApp()
  const more = Fastify()
  await more.register(import('@fastify/cookie'))
  await more.register(async (api) => {
    await (await import('../routes/oidc')).registerOidcRoutes(api)
    await (await import('../routes/apiTokens')).registerApiTokenRoutes(api)
  }, { prefix: '/api' })
  await more.ready()
  after(async () => {
    globalThis.fetch = realFetch
    onSemanticConfigChange(null)
    await new Promise((r) => setTimeout(r, 300))
    await more.close()
    await app.close()
    await (await import('../collab')).destroyCollab()
    await drop()
    for (const s of [smtp.server, other.server, embed, idp]) s.close()
    setTimeout(() => process.exit(0), 300).unref()
  })

  const PASSWORD = 'a long password 1'
  const pw = await hashPassword(PASSWORD)
  const person = async (extra: Partial<typeof schema.users.$inferInsert> = {}) => {
    const email = `p-${randomBytes(4).toString('hex')}@example.com`
    const [u] = await db.insert(schema.users).values({ email, name: 'Person', passwordHash: pw, ...extra }).returning()
    return { id: u.id, email, name: u.name, cookie: `${SESSION_COOKIE}=${(await createSession(u.id)).token}` }
  }
  type Res = { statusCode: number; body: string; json: () => unknown }
  type Who = { cookie: string }
  let ip = 0
  const call = async (who: Who | null, method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, on = app): Promise<Res & { headers: Record<string, unknown>; cookies: { name: string; value: string }[] }> => {
    const r = await on.inject({ method, url, headers: who ? { cookie: who.cookie } : {}, remoteAddress: `198.51.100.${(++ip % 250) + 1}`, ...(payload ? { payload } : {}) })
    said.push(`${method} ${url} ${r.body} ${JSON.stringify(r.headers)}`)
    return r as never
  }
  const codeOf = (r: Res) => (r.json() as { error?: { code?: string } }).error?.code

  const boss = await person({ isAdmin: true, name: 'Ada' })

  it('the first steps open by themselves until they are closed, and only while nobody else is here', async () => {
    const open = async () => ((await call(boss, 'GET', '/api/admin/setup')).json() as { open: boolean }).open
    assert.equal(await open(), true)
    process.env.ONBOARDING = 'off'
    assert.equal(await open(), false)
    process.env.ONBOARDING = ''
    const second = await person()
    assert.equal(await open(), false, 'somebody else has an account')
    await db.delete(schema.users).where(eq(schema.users.id, second.id))
    assert.equal(await open(), true)
    assert.equal((await call(boss, 'POST', '/api/admin/setup/close')).statusCode, 200)
    assert.equal(await open(), false)
    await call(boss, 'POST', '/api/admin/setup/close') // twice is fine
    // what the migration writes where people were already: never by itself
    await db.update(schema.serverSettings).set({ value: 'upgrade' }).where(eq(schema.serverSettings.name, 'setup.done'))
    assert.equal(await open(), false)
  })

  const read = async (who: Who = boss) => (await call(who, 'GET', '/api/admin/settings')).json() as ServerSettingsDTO
  const service = async (id: SettingService) => (await read()).services.find((s) => s.id === id)!
  const changesOf = async (values: Record<string, string | null>, who: Who = boss) => {
    const now = await read(who)
    return Object.entries(values).map(([name, value]) => ({ name, value, rev: now.settings.find((s) => s.name === name)?.rev ?? 0 }))
  }
  const put = async (values: Record<string, string | null>, who: Who = boss) => call(who, 'PUT', '/api/admin/settings', { changes: await changesOf(values, who), password: PASSWORD })
  const set = async (values: Record<string, string | null>) => {
    const r = await put(values)
    assert.equal(r.statusCode, 200, r.body)
  }
  const tryOut = async (id: SettingService, values: Record<string, string | null> = {}, who: Who = boss) => call(who, 'POST', `/api/admin/settings/test/${id}`, { changes: await changesOf(values, who) })
  const outcome = (r: Res) => {
    assert.equal(r.statusCode, 200, r.body)
    const { test } = r.json() as ServiceTestResult
    return [test.state, test.detail]
  }

  const MAIL = { SMTP_HOST: '127.0.0.1', SMTP_PORT: smtpPort, SMTP_USER: 'notes', SMTP_PASS: MAIL_PASS, MAIL_FROM: 'Notes <notes@example.com>' }
  const SEARCH = { EMBEDDING_URL: embedUrl, EMBEDDING_MODEL: 'bge-m3', EMBEDDING_API_KEY: API_KEY }
  const OIDC = { OIDC_ISSUER: ISSUER, OIDC_CLIENT_ID: 'inkling', OIDC_CLIENT_SECRET: CLIENT_SECRET }
  const token = () => /server-test#mail=([\w-]+)/.exec(smtp.mails.at(-1)!.text)![1]
  const confirm = (t: string) => call(null, 'POST', '/api/server-test/confirm', { token: t })
  const mailOn = async () => {
    assert.equal(outcome(await tryOut('mail', MAIL))[0], 'waiting')
    assert.equal((await confirm(token())).statusCode, 200)
    await set({ ...MAIL, 'mail.on': '1' })
  }
  /** Goes to the provider and comes back as `email`. */
  const signIn = async (url: string, cookie: string, claims: Record<string, unknown> = {}) => {
    const q = new URL(url).searchParams
    const code = randomBytes(8).toString('hex')
    const now = Math.floor(Date.now() / 1000)
    codes.set(code, { iss: ISSUER, aud: 'inkling', sub: 'ada', email: 'ada@studio.example', email_verified: true, nonce: q.get('nonce'), iat: now, exp: now + 300, ...claims })
    return call({ cookie }, 'GET', `/api/auth/oidc/callback?${new URLSearchParams({ code, state: q.get('state')! })}`, undefined, more)
  }
  const trial = async (values: Record<string, string | null> = OIDC, claims = {}) => {
    const r = await tryOut('oidc', values)
    assert.equal(r.statusCode, 200, r.body)
    const { url, test } = r.json() as ServiceTestResult
    assert.ok(url, JSON.stringify(test))
    const browser = r.cookies.find((c) => c.name === OIDC_COOKIE)!.value
    const back = await signIn(url, `${boss.cookie}; ${OIDC_COOKIE}=${browser}`, claims)
    return String(back.headers.location)
  }

  beforeEach(async () => {
    process.env.REQUIRE_EMAIL_VERIFICATION = ''
    await db.delete(schema.serverSettings)
    await db.delete(schema.serverSettingChanges)
    _resetServiceTests()
    await loadServerSettings()
  })

  // -------------------------------------------------------------------------
  // who
  // -------------------------------------------------------------------------
  it('nobody but an administrator in a browser: no other person, no token of any kind', async () => {
    const anna = await person()
    const routes = [...(['mail', 'oidc', 'search', 'notion'] as const).map((s) => ['POST', `/api/admin/settings/test/${s}`, { changes: [] }] as const), ['GET', '/api/admin/setup'] as const, ['POST', '/api/admin/setup/close', {}] as const]
    const made = await call(boss, 'POST', '/api/tokens', { name: 'all', expiresInDays: 30, access: 'write', range: { kind: 'all' } }, more)
    said.pop() // the answer that shows the new token once
    const api = (made.json() as { secret: string }).secret
    const oauth = await h.mintToken(boss)
    for (const [method, url, payload] of routes) {
      assert.equal((await call(anna, method, url, payload)).statusCode, 403, url)
      assert.equal((await call(null, method, url, payload)).statusCode, 401, url)
      for (const [bearer, status] of [[api, 403], [oauth, 401]] as const) {
        assert.equal((await app.inject({ method, url, payload, headers: { authorization: `Bearer ${bearer}` } })).statusCode, status, url)
      }
    }
  })

  // -------------------------------------------------------------------------
  // mail
  // -------------------------------------------------------------------------
  it('mail: saved at any time, on only after the button in the mail, and then it goes out without a restart', async () => {
    assert.equal(codeOf(await put({ ...MAIL, 'mail.on': '1' })), 'SETTING_NOT_TESTED')
    assert.equal((await db.select().from(schema.serverSettings)).length, 0, 'all or nothing')
    const n = smtp.mails.length
    assert.deepEqual(outcome(await tryOut('mail', MAIL)), ['waiting', boss.email])
    assert.equal(smtp.mails.length, n + 1)
    assert.equal(smtp.mails.at(-1)!.to, boss.email, 'to who asked, nobody else')
    assert.equal(codeOf(await put({ ...MAIL, 'mail.on': '1' })), 'SETTING_NOT_TESTED', 'sent is not received')
    await set(MAIL) // off: any values
    assert.equal(envs.mailEnabled, false)
    const t = token()
    assert.equal((await confirm('x'.repeat(43))).statusCode, 400)
    assert.equal((await confirm(t)).statusCode, 200, 'on a device that is not signed in')
    assert.equal(codeOf(await confirm(t)), 'TEST_LINK_OVER', 'once')
    const s = await service('mail')
    assert.deepEqual([s.on, s.tested, s.test?.state, s.test?.current, s.test?.detail], [false, true, 'passed', true, boss.email])
    await set({ 'mail.on': '1' })
    assert.equal(envs.mailEnabled, true)
    await sendMail('someone@example.com', { subject: 'hello', text: 'hi', html: '<p>hi</p>' })
    assert.equal(smtp.mails.at(-1)!.to, 'someone@example.com')
    // another value: not what was tried out
    assert.equal(codeOf(await put({ MAIL_FROM: 'other@example.com' })), 'SETTING_NOT_TESTED')
    // what is in use may be saved again, turned off, and on again
    await set({ 'mail.on': '0' })
    assert.equal(envs.mailEnabled, false)
    await assert.rejects(sendMail('someone@example.com', { subject: 'x', text: 'x', html: 'x' }), /not configured/)
    await set({ 'mail.on': '1' })
    // a restart: on, and nothing asked again
    _resetServiceTests()
    await loadServerSettings()
    assert.equal(envs.mailEnabled, true)
    assert.equal(env.smtp.pass, MAIL_PASS)
  })

  it('the stored password goes to no other address, port or encryption', async () => {
    await mailOn()
    for (const moved of [{ SMTP_PORT: otherPort }, { SMTP_HOST: 'localhost' }, { SMTP_SECURE: '1' }] as Record<string, string>[]) {
      assert.equal(codeOf(await tryOut('mail', moved)), 'SETTING_SECRET_AGAIN')
      assert.equal(codeOf(await put({ ...moved, 'mail.on': '0' })), 'SETTING_SECRET_AGAIN')
    }
    assert.deepEqual(other.seen, [])
    // nor by taking back a change
    await set({ ...MAIL, SMTP_PORT: otherPort, SMTP_PASS: null, 'mail.on': '0' })
    await set({ SMTP_PASS: MAIL_PASS })
    const port = ((await call(boss, 'GET', '/api/admin/settings/changes')).json() as SettingChangesDTO).changes.find((c) => c.name === 'SMTP_PORT')!
    assert.equal(codeOf(await call(boss, 'POST', `/api/admin/settings/changes/${port.id}/undo`, { password: PASSWORD })), 'SETTING_SECRET_AGAIN')
  })

  it('a test that fails says why in a word, never with what the server said', async () => {
    assert.deepEqual(outcome(await tryOut('mail', { ...MAIL, SMTP_PASS: WRONG })), ['failed', 'MAIL_TEST_SIGN_IN'])
    assert.deepEqual(smtp.seen.at(-1), WRONG)
    assert.deepEqual(outcome(await tryOut('mail', { ...MAIL, SMTP_PORT: '9' })), ['failed', 'MAIL_TEST_NO_ANSWER'])
    assert.deepEqual(outcome(await tryOut('mail', { ...MAIL, SMTP_HOST: 'no-such-host.invalid' })), ['failed', 'TEST_NO_HOST'])
    assert.equal(codeOf(await tryOut('mail', { SMTP_HOST: '127.0.0.1' })), 'SETTING_INCOMPLETE')
    assert.equal(codeOf(await tryOut('mail', { ...MAIL, EMBEDDING_API_KEY: 'x' })), 'VALIDATION')
    // cloud metadata, for every service with an address
    for (const host of ['169.254.169.254', '100.100.100.200']) {
      assert.deepEqual(outcome(await tryOut('mail', { ...MAIL, SMTP_HOST: host })), ['failed', 'TEST_ADDRESS'])
    }
    // the same ones written another way: NAT64, 6to4, IPv4-compatible, mapped; and those of Azure and Google
    for (const host of ['64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '::a9fe:a9fe', '::ffff:a9fe:a9fe', '::ffff:169.254.169.254', '168.63.129.16', '64:ff9b::a83f:8110', 'fd20:ce::254']) {
      _resetServiceTests()
      assert.deepEqual(outcome(await tryOut('mail', { ...MAIL, SMTP_HOST: host })), ['failed', 'TEST_ADDRESS'], host)
    }
    assert.deepEqual(outcome(await tryOut('search', { ...SEARCH, EMBEDDING_URL: 'http://[64:ff9b::a9fe:a9fe]/v1' })), ['failed', 'TEST_ADDRESS'])
    assert.deepEqual(outcome(await tryOut('search', { ...SEARCH, EMBEDDING_URL: 'http://169.254.169.254/v1' })), ['failed', 'TEST_ADDRESS'])
  })

  it('five mails in ten minutes', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await tryOut('mail', { ...MAIL, SMTP_PORT: '9' })).statusCode, 200)
    const r = await tryOut('mail', MAIL)
    assert.deepEqual([r.statusCode, codeOf(r)], [429, 'TOO_MANY_TESTS'])
    assert.equal((await tryOut('search', SEARCH)).statusCode, 200, 'the others still')
  })

  it('people who have to verify their email keep mail on', async () => {
    assert.equal(codeOf(await put({ REQUIRE_EMAIL_VERIFICATION: '1' })), 'SETTING_MAIL_NEEDED')
    await mailOn()
    await set({ REQUIRE_EMAIL_VERIFICATION: '1' })
    assert.equal(verificationEnforced(), true)
    assert.equal(codeOf(await put({ 'mail.on': '0' })), 'SETTING_MAIL_NEEDED')
    await set({ 'mail.on': '0', REQUIRE_EMAIL_VERIFICATION: null })
  })

  // -------------------------------------------------------------------------
  // the key and the file
  // -------------------------------------------------------------------------
  it('without APP_SECRET_KEY nothing secret is stored; a service without a secret works', async () => {
    const key = env.appSecretKey
    env.appSecretKey = null
    try {
      assert.equal((await read()).canSeal, false)
      assert.equal(codeOf(await put({ SMTP_PASS: MAIL_PASS })), 'SETTING_NEEDS_KEY')
      assert.equal(codeOf(await tryOut('mail', MAIL)), 'SETTING_NEEDS_KEY')
      assert.equal((await db.select().from(schema.serverSettings)).length, 0)
      const open = { ...MAIL, SMTP_USER: null, SMTP_PASS: null }
      assert.equal(outcome(await tryOut('mail', open))[0], 'waiting')
      await confirm(token())
      await set({ ...open, 'mail.on': '1' })
      assert.equal(envs.mailEnabled, true)
    } finally {
      env.appSecretKey = key
    }
  })

  it('with another APP_SECRET_KEY: starts, stays closed, says it by name, and typing the secret again repairs it', async () => {
    await mailOn()
    await set({ REQUIRE_EMAIL_VERIFICATION: '1' })
    await trial()
    await set({ ...OIDC, 'oidc.on': '1' })
    const key = env.appSecretKey
    env.appSecretKey = 'another-key-entirely-0123456789-abcdef'
    _resetSecretBoxCache()
    try {
      const lines: string[] = []
      _resetServiceTests()
      await loadServerSettings((m) => lines.push(m))
      said.push(...lines)
      assert.deepEqual(settingsFact()?.broken.sort(), ['OIDC_CLIENT_SECRET', 'SMTP_PASS'])
      assert.equal(env.smtp.pass, null)
      assert.equal(verificationEnforced(), true, 'who has not verified does not get in because mail broke')
      assert.equal((await service('oidc')).on, false)
      const pass = (await read()).settings.find((s) => s.name === 'SMTP_PASS')!
      assert.deepEqual([pass.broken, pass.set, pass.value], [true, false, null])
      const status = (await call(boss, 'GET', '/api/admin/status?refresh=1')).body
      assert.match(status, /OIDC_CLIENT_SECRET, SMTP_PASS|SMTP_PASS, OIDC_CLIENT_SECRET/)
      // typed again: tried out, saved
      assert.equal(outcome(await tryOut('mail', { SMTP_PASS: MAIL_PASS }))[0], 'waiting')
      await confirm(token())
      await set({ SMTP_PASS: MAIL_PASS })
      assert.deepEqual(settingsFact()?.broken, ['OIDC_CLIENT_SECRET'])
      assert.equal(env.smtp.pass, MAIL_PASS)
    } finally {
      env.appSecretKey = key
      _resetSecretBoxCache()
    }
  })

  it('a secret that cannot be opened does not follow to another address either, when the first key comes back', async () => {
    await mailOn()
    const key = env.appSecretKey
    env.appSecretKey = null
    _resetSecretBoxCache()
    try {
      await loadServerSettings()
      assert.deepEqual(settingsFact()?.broken, ['SMTP_PASS'])
      for (const values of [{ SMTP_PORT: otherPort, 'mail.on': '0' }, { SMTP_HOST: 'localhost', 'mail.on': '0' }] as Record<string, string>[]) {
        const r = await put(values)
        assert.equal(codeOf(r), 'SETTING_SECRET_AGAIN')
      }
      assert.equal(codeOf(await tryOut('mail', { SMTP_PORT: otherPort })), 'SETTING_SECRET_AGAIN')
      // taken away, which needs no key, the address may change
      await set({ SMTP_PORT: otherPort, SMTP_PASS: null, 'mail.on': '0' })
    } finally {
      env.appSecretKey = key
      _resetSecretBoxCache()
    }
    await loadServerSettings()
    assert.deepEqual([(await read()).settings.find((s) => s.name === 'SMTP_PASS')!.set, settingsFact()?.broken], [false, []])
    assert.deepEqual(other.seen, [])
  })

  it('one variable of a service in the file, and the file decides all of it', async () => {
    await mailOn()
    process.env.SMTP_HOST = 'file.example.com'
    try {
      await loadServerSettings()
      const { settings, services } = await read()
      const of = settings.filter((s) => s.service === 'mail')
      assert.ok(of.length === 7 && of.every((s) => s.lockedBy === 'SMTP_HOST'), JSON.stringify(of.map((s) => [s.name, s.lockedBy])))
      assert.equal(services.find((s) => s.id === 'mail')?.lockedBy, 'SMTP_HOST')
      assert.deepEqual([env.smtp.host, env.smtp.pass, env.smtp.port], ['file.example.com', null, 587], 'nothing of the screen is mixed in')
      assert.equal(codeOf(await put({ SMTP_PASS: 'x' })), 'SETTING_LOCKED')
    } finally {
      process.env.SMTP_HOST = ''
      await loadServerSettings()
    }
    assert.equal(env.smtp.pass, MAIL_PASS)
    // an address in the file may have a key in it: shown without
    process.env.EMBEDDING_URL = `https://me:${WRONG}@ai.example.com/v1?key=${WRONG}`
    process.env.EMBEDDING_API_KEY = WRONG
    try {
      const { settings } = await read()
      const of = (name: string) => settings.find((s) => s.name === name)!
      assert.deepEqual([of('EMBEDDING_URL').value, of('EMBEDDING_API_KEY').value, of('EMBEDDING_API_KEY').set], ['https://ai.example.com/v1', null, true])
    } finally {
      process.env.EMBEDDING_URL = ''
      process.env.EMBEDDING_API_KEY = ''
    }
    // sign-in by ID knows no addresses (limits.ts): the file wins there too, and the server starts
    process.env.LOGIN_ID_MODE = 'username'
    try {
      assert.equal((await service('mail')).lockedBy, 'LOGIN_ID_MODE')
    } finally {
      process.env.LOGIN_ID_MODE = ''
    }
    const was = process.env.PUBLIC_URL
    process.env.PUBLIC_URL = ''
    try {
      assert.equal((await service('mail')).needs, 'PUBLIC_URL')
      assert.equal((await service('mail')).on, false)
    } finally {
      process.env.PUBLIC_URL = was
    }
  })

  // -------------------------------------------------------------------------
  // semantic search, Notion
  // -------------------------------------------------------------------------
  it('semantic search: tried out, in use at once, and the indexer hears of every change', async () => {
    let heard = 0
    onSemanticConfigChange(() => heard++)
    assert.equal(codeOf(await put({ ...SEARCH, 'search.on': '1' })), 'SETTING_NOT_TESTED')
    assert.deepEqual(outcome(await tryOut('search', { ...SEARCH, EMBEDDING_API_KEY: WRONG })), ['failed', 'TEST_KEY'])
    assert.deepEqual(outcome(await tryOut('search', SEARCH)), ['passed', '8'])
    await set({ ...SEARCH, 'search.on': '1' })
    assert.deepEqual([semanticConfig()?.model, semanticConfig()?.apiKey, heard], ['bge-m3', API_KEY, 1])
    await set({ INSTANCE_LABEL: 'x' })
    assert.equal(heard, 1, 'another setting is no change of it')
    assert.equal(codeOf(await tryOut('search', { EMBEDDING_URL: `http://127.0.0.1:${otherPort}/v1` })), 'SETTING_SECRET_AGAIN')
    vector = 4
    assert.deepEqual(outcome(await tryOut('search', { EMBEDDING_MODEL: 'small' })), ['passed', '4'])
    await set({ EMBEDDING_MODEL: 'small' })
    assert.deepEqual([semanticConfig()?.model, heard], ['small', 2])
    await set({ 'search.on': '0' })
    assert.deepEqual([semanticConfig(), heard], [null, 3])
  })

  it('Notion: on while there is a token that worked', async () => {
    assert.equal(codeOf(await put({ NOTION_TOKEN: NOTION })), 'SETTING_NOT_TESTED')
    assert.deepEqual(outcome(await tryOut('notion', { NOTION_TOKEN: WRONG })), ['failed', 'TEST_KEY'])
    assert.equal(codeOf(await tryOut('notion', { NOTION_TOKEN: '한글' })), 'SETTING_INVALID')
    assert.deepEqual(outcome(await tryOut('notion', { NOTION_TOKEN: NOTION })), ['passed', 'Studio'])
    await set({ NOTION_TOKEN: NOTION })
    assert.equal(env.notionToken, NOTION)
    await set({ NOTION_TOKEN: null })
    assert.equal(env.notionToken, null)
  })

  // -------------------------------------------------------------------------
  // company sign-in
  // -------------------------------------------------------------------------
  it('company sign-in: only over https, as from the file', async () => {
    const plain = { ...OIDC, OIDC_ISSUER: 'http://sso.example.com' }
    assert.equal(codeOf(await tryOut('oidc', plain)), 'SETTING_INVALID')
    assert.equal(codeOf(await put({ ...plain, 'oidc.on': '1' })), 'SETTING_INVALID')
    assert.equal(codeOf(await put({ OIDC_ISSUER: plain.OIDC_ISSUER })), 'SETTING_INVALID', 'nor kept for later')
    // one that is in the database all the same: nobody signs in with it
    await trial()
    await set({ ...OIDC, 'oidc.on': '1' })
    await db.update(schema.serverSettings).set({ value: plain.OIDC_ISSUER }).where(eq(schema.serverSettings.name, 'OIDC_ISSUER'))
    await loadServerSettings()
    assert.equal((await service('oidc')).on, false)
    assert.deepEqual(settingsFact()?.broken, ['OIDC_ISSUER'])
  })

  it('company sign-in: on only after a sign-in that went through', async () => {
    const start = () => call(null, 'GET', '/api/auth/oidc/start', undefined, more)
    const on = async () => ((await call(null, 'GET', '/api/auth/mode')).json() as { oidc?: unknown }).oidc
    assert.equal(codeOf(await put({ ...OIDC, 'oidc.on': '1' })), 'SETTING_NOT_TESTED')
    assert.equal(await trial({ ...OIDC, OIDC_ALLOWED_DOMAINS: 'other.example' }), '/server-test#oidc=OIDC_DOMAIN_NOT_ALLOWED')
    assert.equal(await trial({ ...OIDC, OIDC_REQUIRE_MFA: '1' }), '/server-test#oidc=OIDC_MFA_REQUIRED')
    assert.equal(await trial({ ...OIDC, OIDC_CLIENT_SECRET: WRONG }), '/server-test#oidc=OIDC_PROVIDER_ERROR')
    assert.equal(codeOf(await put({ ...OIDC, 'oidc.on': '1' })), 'SETTING_NOT_TESTED')
    // finished in another browser, or as somebody else
    const r = await tryOut('oidc', OIDC)
    const { url } = r.json() as ServiceTestResult
    assert.equal((await signIn(url!, boss.cookie)).headers.location, '/server-test#oidc=OIDC_STATE_INVALID')
    const people = await db.select({ id: schema.users.id }).from(schema.users)
    assert.equal(await trial(), '/server-test#oidc=ok')
    assert.equal((await db.select({ id: schema.users.id }).from(schema.users)).length, people.length, 'a trial makes no account')
    assert.equal((await db.select().from(schema.userIdentities)).length, 0, 'and links none')
    assert.equal((await start()).statusCode, 404)
    await set({ ...OIDC, 'oidc.on': '1', OIDC_NAME: 'Studio' })
    assert.equal((await start()).statusCode, 302)
    assert.match(JSON.stringify(await on()), /Studio/)
    assert.equal(codeOf(await tryOut('oidc', { OIDC_ISSUER: 'https://idp.example.com' })), 'SETTING_SECRET_AGAIN')
    await set({ 'oidc.on': '0' })
    assert.equal((await start()).statusCode, 404)
  })

  it('an administrator who signs in with it cannot shut themselves out', async () => {
    await trial()
    await set({ ...OIDC, 'oidc.on': '1' })
    const kim = await person({ isAdmin: true, origin: 'oidc' })
    for (const values of [{ 'oidc.on': '0' }, { OIDC_CLIENT_ID: 'other' }, { OIDC_ALLOWED_DOMAINS: 'other.example' }, { OIDC_REQUIRE_MFA: '1' }] as Record<string, string>[]) {
      const r = await put(values, kim)
      assert.ok(['SETTING_YOUR_SIGN_IN', 'SETTING_NOT_TESTED'].includes(codeOf(r)!), r.body)
    }
    assert.equal((await put({ OIDC_NAME: 'Studio' }, kim)).statusCode, 200)
    await db.delete(schema.users).where(eq(schema.users.id, kim.id))
  })

  it('unreadable values close: nobody new comes in, mail does not fall silent', async () => {
    await mailOn()
    await trial()
    await set({ ...OIDC, 'oidc.on': '1', OIDC_ALLOWED_DOMAINS: 'studio.example', OIDC_AUTO_CREATE: '1' })
    const store = (name: string, value: string) => db.insert(schema.serverSettings).values({ name, value }).onConflictDoUpdate({ target: schema.serverSettings.name, set: { value } })
    await store('OIDC_ALLOWED_DOMAINS', '???')
    await store('OIDC_REQUIRE_MFA', 'perhaps')
    await store('OIDC_AUTO_CREATE', 'sure')
    await store('SMTP_HOST', 'a host')
    await loadServerSettings()
    assert.deepEqual([env.oidc.allowedDomains, env.oidc.requireMfa, env.oidc.autoCreate], [['unreadable.invalid'], true, false])
    assert.deepEqual([envs.mailEnabled, env.smtp.host], [true, 'unreadable.invalid'])
  })

  // -------------------------------------------------------------------------
  // last: after everything above
  // -------------------------------------------------------------------------
  it('no secret came out anywhere', async () => {
    await mailOn()
    await set({ SMTP_PASS: null, SMTP_USER: null, 'mail.on': '0' })
    await tryOut('notion', { NOTION_TOKEN: NOTION })
    await set({ NOTION_TOKEN: NOTION })
    const log = (await call(boss, 'GET', '/api/admin/settings/changes')).json() as SettingChangesDTO
    const secret = log.changes.filter((c) => c.secret)
    assert.ok(secret.length >= 3 && secret.every((c) => c.before === null && c.after === null))
    assert.equal(codeOf(await call(boss, 'POST', `/api/admin/settings/changes/${secret[0].id}/undo`, { password: PASSWORD })), 'CHANGE_NOT_FOUND')
    await call(boss, 'GET', '/api/admin/status?refresh=1')
    const rows = JSON.stringify([await db.select().from(schema.serverSettings), await db.select().from(schema.serverSettingChanges), await db.execute(sql`SELECT * FROM oidc_login_states`)])
    const all = [...said, rows]
    assert.ok(all.length > 200, 'something was heard')
    for (const s of SECRETS) {
      for (const form of [s, Buffer.from(s).toString('base64'), encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]) {
        assert.equal(all.find((line) => line.includes(form))?.slice(0, 200), undefined)
      }
    }
  })
})
