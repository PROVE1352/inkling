// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The admin status strip: only what cannot wait; closed, it is quiet until the next failure or a day (docs/adr/2941-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CLOSED_MS, isUrgent, openProblems, problemId, readClosed, stillClosed } from './seen'

const p = (key, level, data = {}) => ({ key, level, data })
const FAILED = p('backup.lastRun', 'error', { reason: 'failed', failedAt: '2026-11-08T03:00:00Z' })
const NOW = Date.parse('2026-11-08T09:00:00Z')
const closedAt = (at, ...ps) => Object.fromEntries(ps.map((x) => [problemId(x), at]))
const DISK = p('storage.dataDisk', 'warn', { freePct: 8.1 })

describe('admin status strip', () => {
  it('shows what failed or is about to: backups, disks, unusable secrets, a security fix', () => {
    const urgent = [
      FAILED,
      p('backup.lastRun', 'warn', { reason: 'missed' }),
      p('backup.lastRun', 'warn', { reason: 'never' }),
      p('backup.service', 'error', { state: 'stale' }),
      p('backup.remote', 'error'),
      p('backup.restoreTest', 'error', { reason: 'failed' }),
      DISK,
      p('storage.backupDisk', 'error'),
      p('storage.instanceFuse', 'warn'),
      p('app.migrations', 'error', { state: 'pending' }),
      p('app.restarts', 'error'),
      p('security.secretKey', 'error'),
      p('update.check', 'error', { latest: '1.2.0', securityFix: true }),
    ]
    for (const x of urgent) assert.ok(isUrgent(x), problemId(x))
  })

  it('leaves what was never set up, hints and an ordinary new version to the admin screen', () => {
    const calm = [
      p('backup.service', 'warn', { state: 'unconfigured' }),
      p('backup.service', 'warn', { state: 'disabled' }),
      p('backup.service', 'warn', { state: 'notStarted' }),
      p('backup.lastRun', 'warn', { reason: 'old' }), // no schedule: a reminder
      p('backup.encryption', 'warn'),
      p('backup.restoreTest', 'warn', { reason: 'skipped' }),
      p('security.secretKey', 'warn'),
      p('security.publicUrl', 'warn'),
      p('security.signup', 'warn', { policy: 'open' }),
      p('security.dbPassword', 'warn', { reason: 'short' }),
      p('app.push', 'warn', { state: 'problem' }),
      p('app.restarts', 'warn'),
      p('update.check', 'warn', { latest: '1.2.0' }),
      p('storage.dataDisk', 'ok'),
      p('backup.remote', 'off'),
    ]
    for (const x of calm) assert.ok(!isUrgent(x), problemId(x))
    assert.deepEqual(openProblems(calm, {}, NOW), [])
  })

  it('closed, it is quiet for a day: a new number is not news, a new reason or level is', () => {
    const closed = closedAt(NOW, FAILED, DISK)
    assert.deepEqual(openProblems([FAILED, { ...DISK, data: { freePct: 7.2 } }], closed, NOW + 1000), [])
    const worse = { ...DISK, level: 'error' }
    const other = p('backup.lastRun', 'error', { reason: 'old' })
    assert.deepEqual(openProblems([worse, other], closed, NOW), [worse, other])
    const fix = (latest) => p('update.check', 'error', { latest })
    assert.equal(openProblems([fix('1.2.1')], closedAt(NOW, fix('1.2.0')), NOW).length, 1)
  })

  it('a backup that fails again is said again, whatever the reason', () => {
    for (const x of [FAILED, p('backup.remote', 'error', { at: '2026-11-08T03:00:00Z' }), p('backup.restoreTest', 'error', { reason: 'failed', at: '2026-11-08T03:00:00Z' })]) {
      const time = x.data.failedAt ? 'failedAt' : 'at'
      const next = { ...x, data: { ...x.data, [time]: '2026-11-08T04:00:00Z' } }
      assert.deepEqual(openProblems([x], closedAt(NOW, x), NOW), [])
      assert.deepEqual(openProblems([next], closedAt(NOW, x), NOW), [next])
    }
  })

  it('what still fails after a day comes back, and a wrong clock does not keep it quiet', () => {
    const closed = closedAt(NOW, FAILED, DISK)
    assert.deepEqual(openProblems([FAILED, DISK], closed, NOW + CLOSED_MS - 1), [])
    assert.deepEqual(openProblems([FAILED, DISK], closed, NOW + CLOSED_MS), [FAILED, DISK])
    assert.deepEqual(openProblems([DISK], closed, NOW - 1000), [DISK])
    assert.deepEqual(stillClosed(closed, [FAILED, DISK], NOW + CLOSED_MS), {})
  })

  it('a problem that was solved is news again when it returns', () => {
    const left = stillClosed(closedAt(NOW, FAILED, DISK), [DISK], NOW)
    assert.deepEqual(left, closedAt(NOW, DISK))
    assert.deepEqual(openProblems([FAILED, DISK], left, NOW), [FAILED])
  })

  it('the list of 0.30, without times, counts as nothing closed', () => {
    const had = globalThis.localStorage
    const store = { 'inkling-admin-status-closed:u': JSON.stringify(['backup.lastRun:error:failed']) }
    Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (k) => store[k] ?? null }, configurable: true, writable: true })
    try {
      assert.deepEqual(readClosed('u'), {})
      store['inkling-admin-status-closed:u'] = JSON.stringify({ a: 5, b: 'x' })
      assert.deepEqual(readClosed('u'), { a: 5 })
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: had, configurable: true, writable: true })
    }
  })
})
