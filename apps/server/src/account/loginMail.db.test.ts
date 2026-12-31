// Sign-in and password mail on a server that sends mail (docs/adr/2840-*..2842-*): the signup key ends
// once the address is confirmed, a double click sends one mail, and a sign-in costs one password check
// whoever is asked about (counted, not timed). Mail goes to a fake SMTP server started here.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.SIGNUP_REQUIRE_KEY = '1'
process.env.AUTH_GUARD_MAX_FAILURES = '1000'
process.env.AUTH_GUARD_ACCOUNT_FAILURES = '1000'
for (const k of ['DELEGATED_AUTH_URL', 'REQUIRE_EMAIL_VERIFICATION', 'OIDC_ISSUER']) delete process.env[k]

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

/** Minimal SMTP sink: keeps each message's recipient and raw text. */
function fakeSmtp() {
  const mails: { to: string; text: string }[] = []
  const state = { mails, refuse: false }
  const server = createServer((sock) => {
    sock.write('220 localhost ESMTP test\r\n')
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
          sock.write('250 OK queued\r\n')
        } else if (/^DATA/i.test(part)) {
          data = true
          sock.write('354 go ahead\r\n')
        } else if (/^QUIT/i.test(part)) {
          sock.write('221 bye\r\n')
          sock.end()
        } else if (state.refuse && /^RCPT/i.test(part)) {
          sock.write('550 no such mailbox\r\n')
        } else {
          to = /^RCPT TO:<(.+?)>/i.exec(part)?.[1] ?? to
          sock.write('250 OK\r\n')
        }
      }
    })
  })
  return Object.assign(state, { server })
}

describe('[db] sign-in and password mail', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const smtp = fakeSmtp()
  await new Promise<void>((r) => smtp.server.listen(0, '127.0.0.1', () => r()))
  process.env.SMTP_HOST = '127.0.0.1'
  process.env.SMTP_PORT = String((smtp.server.address() as AddressInfo).port)
  process.env.MAIL_FROM = 'Inkling <noreply@example.com>'
  // Counted before ../auth takes its reference to it.
  const argon2 = createRequire(import.meta.url)('@node-rs/argon2') as { verify: (...a: unknown[]) => Promise<boolean> }
  const realVerify = argon2.verify
  let checks = 0
  let now = 0
  let peak = 0
  let hold: Promise<void> | null = null
  argon2.verify = async (...a) => {
    checks++
    peak = Math.max(peak, ++now)
    try {
      await hold
      return await realVerify(...a)
    } finally {
      now--
    }
  }

  const kit = await import('../restrictedMode/restrictedTestKit')
  const drop = await kit.scratchDatabase('loginmail')
  const { db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { hashPassword } = await import('../auth')
  const { hashSignupKey } = await import('../secretsAtRest')
  const { newSignupKey } = await import('../util')
  const { mailEnabled } = await import('../env')
  const app = await kit.buildRestrictedApp()
  after(async () => {
    await app.close()
    await drop()
    await new Promise<void>((r) => smtp.server.close(() => r()))
  })

  const tag = () => randomBytes(4).toString('hex')
  const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api${url}`, payload: payload as object })
  const passwordHash = await hashPassword('first password')
  await db.insert(schema.users).values([1, 2].map((n) => ({ email: `admin${n}-${tag()}@test.dev`, name: 'A', passwordHash, isAdmin: true })))

  async function person(days: number, verified: boolean, origin: 'local' | 'oidc' = 'local') {
    const key = newSignupKey()
    await db.insert(schema.signupKeys).values({ key: hashSignupKey(key), maxUses: 1, usedCount: 1 })
    const [u] = await db
      .insert(schema.users)
      .values({
        email: `m-${tag()}@test.dev`,
        name: 'M',
        passwordHash,
        origin,
        signupKey: hashSignupKey(key),
        emailVerifiedAt: verified ? new Date() : null,
        createdAt: sql`now() - make_interval(days => ${days})`,
      })
      .returning()
    return { id: u.id, email: u.email, key }
  }
  const mailsTo = (email: string) => smtp.mails.filter((m) => m.to === email)
  /** Waits for a first mail, then a little longer for one too many. */
  async function settledMails(email: string) {
    for (let i = 0; i < 200 && mailsTo(email).length === 0; i++) await new Promise((r) => setTimeout(r, 25))
    await new Promise((r) => setTimeout(r, 400))
    return mailsTo(email)
  }
  const reset = (email: string, code: string) => post('/auth/reset-password', { email, code, newPassword: 'second password' })

  it('mail is on for this suite', () => assert.equal(mailEnabled, true))

  it('a confirmed address ends the key, and the mailed code opens the account', async () => {
    const p = await person(1, true)
    assert.equal((await reset(p.email, p.key)).statusCode, 400)
    assert.equal((await post('/auth/forgot-password', { email: p.email })).statusCode, 200)
    const [mail] = await settledMails(p.email)
    const code = /[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/.exec(mail.text)?.[0]
    assert.ok(code, mail.text)
    assert.equal((await reset(p.email, code)).statusCode, 200)
    assert.equal((await post('/auth/login', { email: p.email, password: 'second password' })).statusCode, 200)
  })

  it('an unconfirmed address keeps the key for 30 days, then its request waits for an admin', async () => {
    const young = await person(5, false)
    assert.equal((await reset(young.email, young.key)).statusCode, 200)
    const old = await person(31, false)
    assert.equal((await reset(old.email, old.key)).statusCode, 400)
    assert.equal((await post('/auth/forgot-password', { email: old.email })).statusCode, 200)
    const waiting = () => db.select().from(schema.passwordResetRequests).where(eq(schema.passwordResetRequests.userId, old.id))
    for (let i = 0; i < 200 && (await waiting()).length === 0; i++) await new Promise((r) => setTimeout(r, 25))
    assert.deepEqual((await waiting()).map((w) => w.status), ['pending'])
    // an old key does not come back because the admins became fewer: that is for an admin's own account
    await db.update(schema.users).set({ isAdmin: false })
    try {
      assert.equal((await reset(old.email, old.key)).statusCode, 400)
    } finally {
      await db.update(schema.users).set({ isAdmin: true }).where(eq(schema.users.name, 'A'))
    }
  })

  it('the only admin keeps the key though the address is confirmed: mail can fail', async () => {
    const p = await person(400, true)
    await db.update(schema.users).set({ isAdmin: sql`${schema.users.id} = ${p.id}` })
    try {
      assert.equal((await reset(p.email, p.key)).statusCode, 200)
    } finally {
      await db.update(schema.users).set({ isAdmin: sql`${schema.users.name} = 'A'` })
    }
  })

  it('a code an admin handed out survives "Forgot password", which anyone can press', async () => {
    const { issueResetCode } = await import('../accounts')
    const [admin] = await db.select().from(schema.users).where(eq(schema.users.name, 'A')).limit(1)
    const p = await person(1, true)
    const { code } = await issueResetCode(p.id, admin.id)
    assert.equal((await post('/auth/forgot-password', { email: p.email })).statusCode, 200)
    const [mail] = await settledMails(p.email)
    assert.equal((await reset(p.email, code)).statusCode, 200)
    // and a used code takes the other one with it
    assert.equal((await reset(p.email, /[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/.exec(mail.text)![0])).statusCode, 400)
  })

  it('a burst of sign-ins checks two passwords at a time and refuses what does not fit in the line, the same for every address', async () => {
    const known = await person(1, true)
    const inside = await person(1, true)
    peak = 0
    let release!: () => void
    hold = new Promise<void>((r) => (release = r))
    const waiting: ReturnType<typeof post>[] = []
    const later: ReturnType<typeof post>[] = []
    let settled = 0
    for (let i = 0; i < 90; i++) {
      const r = post('/auth/login', { email: `burst-${i}-${tag()}@test.dev`, password: 'wrong password' })
      void r.then(() => settled++)
      waiting.push(r)
    }
    try {
      // everything that does not fit has been answered; the rest waits for the held checks
      for (let i = 0; i < 400 && settled < 90 - 66; i++) await new Promise((r) => setTimeout(r, 10))
      assert.ok(settled >= 90 - 66, `${settled} answered`)
      const key = newSignupKey()
      await db.insert(schema.signupKeys).values({ key: hashSignupKey(key), maxUses: 1 })
      const said = (r: Awaited<ReturnType<typeof post>>) => [r.statusCode, r.headers['retry-after'], r.body]
      const [a, b, signUp] = await Promise.all([
        post('/auth/login', { email: known.email, password: 'first password' }),
        post('/auth/login', { email: `nobody-${tag()}@test.dev`, password: 'first password' }),
        post('/auth/register', { email: `new-${tag()}@test.dev`, name: 'N', password: 'first password', signupKey: key }),
      ])
      assert.equal(a.statusCode, 429, a.body)
      assert.ok(Number(a.headers['retry-after']) > 0)
      assert.deepEqual(said(b), said(a))
      assert.equal(signUp.statusCode, 429)
      const [k] = await db.select().from(schema.signupKeys).where(eq(schema.signupKeys.key, hashSignupKey(key)))
      assert.equal(k.usedCount, 0, 'the refused sign-up did not use its key')
      // one network cannot take every place: another one, and someone who is signed in, still wait their turn
      const { createSession, SESSION_COOKIE } = await import('../auth')
      const cookie = `${SESSION_COOKIE}=${(await createSession(inside.id)).token}`
      const elsewhere = app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '198.51.100.20', payload: { email: known.email, password: 'first password' } })
      const signedIn = app.inject({ method: 'POST', url: '/api/auth/change-password', headers: { cookie }, payload: { currentPassword: 'first password', newPassword: 'second password' } })
      let early = 0
      for (const r of [elsewhere, signedIn]) void r.then(() => early++)
      await new Promise((r) => setTimeout(r, 300))
      assert.equal(early, 0, 'neither was refused')
      later.push(elsewhere, signedIn)
    } finally {
      hold = null
      release()
    }
    const codes = (await Promise.all(waiting)).map((r) => r.statusCode)
    assert.deepEqual([...new Set(codes)].sort(), [401, 429])
    assert.deepEqual((await Promise.all(later)).map((r) => r.statusCode), [200, 200])
    assert.ok(peak <= 2, `${peak} at a time`)
    assert.equal((await post('/auth/login', { email: known.email, password: 'first password' })).statusCode, 200)
  })

  it('"Forgot password" pressed several times at once sends one mail', async () => {
    const p = await person(1, true)
    const answers = await Promise.all(Array.from({ length: 6 }, () => post('/auth/forgot-password', { email: p.email })))
    assert.ok(answers.every((r) => r.statusCode === 200 && r.body === '{"ok":true}'))
    const mails = await settledMails(p.email)
    assert.equal(mails.length, 1)
    const code = /[A-Z2-9]{4}(?:-[A-Z2-9]{4}){3}/.exec(mails[0].text)![0]
    assert.equal((await reset(p.email, code)).statusCode, 200, 'the code in it is the one that counts')
    // five minutes later another one goes out
    await post('/auth/forgot-password', { email: p.email })
    assert.equal((await settledMails(p.email)).length, 2)
    await db.update(schema.passwordResetCodes).set({ createdAt: sql`now() - interval '6 minutes'` }).where(eq(schema.passwordResetCodes.userId, p.id))
    await post('/auth/forgot-password', { email: p.email })
    for (let i = 0; i < 200 && mailsTo(p.email).length < 3; i++) await new Promise((r) => setTimeout(r, 25))
    assert.equal(mailsTo(p.email).length, 3)
  })

  it('a reset mail that cannot be sent leaves the request with the admins', async () => {
    const p = await person(1, true)
    smtp.refuse = true
    try {
      assert.equal((await post('/auth/forgot-password', { email: p.email, note: 'call me' })).body, '{"ok":true}')
      const waiting = () => db.select().from(schema.passwordResetRequests).where(eq(schema.passwordResetRequests.userId, p.id))
      for (let i = 0; i < 200 && (await waiting()).length === 0; i++) await new Promise((r) => setTimeout(r, 25))
      assert.deepEqual((await waiting()).map((w) => [w.status, w.note]), [['pending', 'call me']])
    } finally {
      smtp.refuse = false
    }
  })

  it('"Send again" pressed several times at once sends one mail, whose link works', async () => {
    const p = await person(1, false)
    const answers = await Promise.all(Array.from({ length: 5 }, () => post('/auth/verify-email/send', { email: p.email, password: 'first password' })))
    assert.deepEqual(answers.map((r) => r.statusCode).sort(), [200, 429, 429, 429, 429])
    const mails = await settledMails(p.email)
    assert.equal(mails.length, 1)
    const token = /verify\?token=([\w-]+)/.exec(mails[0].text)![1]
    assert.equal((await post('/auth/verify-email', { token })).statusCode, 200)
  })

  it('a failed sign-in costs one password check whether or not the account exists', async () => {
    const known = await person(1, true)
    const oidc = await person(1, true, 'oidc')
    await post('/auth/login', { email: `warm-${tag()}@test.dev`, password: 'x' })
    const cost = async (url: string, email: string) => {
      const before = checks
      const r = await post(url, { email, password: 'wrong password' })
      return { status: r.statusCode, body: r.body, checks: checks - before }
    }
    for (const url of ['/auth/login', '/auth/verify-email/send']) {
      const wrong = await cost(url, known.email)
      assert.equal(wrong.status, 401)
      assert.equal(wrong.checks, 1)
      assert.deepEqual(await cost(url, `nobody-${tag()}@test.dev`), wrong, `${url}, unknown address`)
      assert.deepEqual(await cost(url, oidc.email), wrong, `${url}, account without a password`)
    }
  })
})
