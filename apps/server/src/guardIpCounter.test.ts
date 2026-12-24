// C-L2 (docs/adr/2616-*): a successful sign-in used to reset the failure counter of the whole IP, so one
// valid account, signed in to between guesses, bought endless guesses at other accounts. Now a success
// takes back only that account's own failures from the IP, and each failure is forgotten after a window.
// Run: cd apps/server && node ../../scripts/run-tests.mjs --test-name-pattern="IP failure"
process.env.AUTH_GUARD_WINDOW_MINUTES = '15'
process.env.AUTH_GUARD_MAX_FAILURES = '10'
process.env.ALLOWLIST_IPS = ''

import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test'
import type { FastifyRequest } from 'fastify'

const MINUTE = 60_000

describe('guard: IP failure counter', () => {
  const req = (ip: string) => ({ ip, log: { warn() {}, info() {} } }) as unknown as FastifyRequest

  beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-24T09:00:00Z') }))
  afterEach(() => mock.timers.reset())
  after(async () => {
    await (await import('./db/index')).closeDb()
  })

  it('signing in to one\'s own account between guesses does not hold off the ban', async () => {
    const guard = await import('./guard')
    const r = req('198.51.100.1')
    for (let i = 0; i < 9; i++) {
      await guard.recordFailure(r, 'login', `victim-${i}@example.com`)
      guard.recordSuccess(r, 'attacker@example.com')
    }
    assert.equal(guard.banRemainingMs(r.ip), 0)
    // not awaited: the ban holds at once; saving it needs a database this test does not have
    void guard.recordFailure(r, 'login', 'victim-9@example.com')
    assert.ok(guard.banRemainingMs(r.ip) > 0, 'ten guesses at others ban the IP')
  })

  it('people of one address who mistype and then get in never add up to a ban', async () => {
    const guard = await import('./guard')
    const r = req('198.51.100.2')
    for (let i = 0; i < 40; i++) {
      const who = `colleague-${i}@example.com`
      for (let k = 0; k < 3; k++) await guard.recordFailure(r, 'login', who)
      guard.recordSuccess(r, who.toUpperCase())
    }
    assert.equal(guard.banRemainingMs(r.ip), 0)
  })

  it('each failure is forgotten a window after it happened', async () => {
    const guard = await import('./guard')
    const r = req('198.51.100.3')
    // one failure every two minutes: at most eight are ever within fifteen minutes
    for (let i = 0; i < 40; i++) {
      await guard.recordFailure(r, 'login', `someone-${i}@example.com`)
      mock.timers.tick(2 * MINUTE)
    }
    assert.equal(guard.banRemainingMs(r.ip), 0)
  })

  it('the successful account\'s own backoff is reset, another account\'s is not', async () => {
    const guard = await import('./guard')
    const r = req('198.51.100.4')
    for (let i = 0; i < 5; i++) await guard.recordFailure(req(`198.51.100.${10 + i}`), 'login', 'mine@example.com')
    for (let i = 0; i < 5; i++) await guard.recordFailure(req(`198.51.100.${10 + i}`), 'login', 'theirs@example.com')
    assert.throws(() => guard.assertAccount('mine@example.com'), /Too many requests/)
    guard.recordSuccess(r, 'mine@example.com')
    assert.doesNotThrow(() => guard.assertAccount('mine@example.com'))
    assert.throws(() => guard.assertAccount('theirs@example.com'), /Too many requests/)
  })

  it('a right password does not take back wrong two-step codes, nor does a name typed like their key', async () => {
    const guard = await import('./guard')
    const r = req('198.51.100.5')
    const { totpAccountKey } = await import('./twoFactor')
    const key = totpAccountKey('two-step@example.com')
    for (let i = 0; i < 9; i++) await guard.recordFailure(r, 'totp', key)
    guard.recordSuccess(r, 'two-step@example.com')
    guard.recordSuccess(r, key)
    void guard.recordFailure(r, 'totp', key)
    assert.ok(guard.banRemainingMs(r.ip) > 0)
  })
})
