// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// With a real socket: apps/server/src/ackCount.test.ts.
import assert from 'node:assert/strict'
import { it, mock } from 'node:test'
import { APART_MS, createReconnect, isWaiting, SPREAD_MS } from './reconnect'

const waiting = () => ({
  status: 'connecting',
  shouldConnect: true,
  webSocket: null,
  configuration: { delay: 1000, minDelay: 1000 },
  tries: 0,
  pauses: [],
  tell: undefined,
  on(_event, fn) {
    this.tell = fn
  },
  // as Hocuspocus: reads its pauses before anything else and says "connecting"
  connect() {
    this.tries++
    this.pauses.push([this.configuration.delay, this.configuration.minDelay])
    this.tell({ status: 'connecting' })
  },
})

it('waits: between two tries, not while one is under way, connected or told to stop', () => {
  assert.equal(isWaiting(waiting()), true)
  assert.equal(isWaiting({ ...waiting(), status: 'disconnected' }), true)
  assert.equal(isWaiting({ ...waiting(), webSocket: {} }), false)
  assert.equal(isWaiting({ ...waiting(), status: 'connected' }), false)
  assert.equal(isWaiting({ ...waiting(), shouldConnect: false }), false)
})

it('one try however often it is asked, spread over a second, and never sooner than 3 s after the last', () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    const ws = waiting()
    let now = 100_000
    let part = 0.5
    const pass = (ms) => {
      now += ms
      mock.timers.tick(ms)
    }
    const retry = createReconnect(ws, () => now, () => part)
    pass(APART_MS) // its first try is long over
    retry()
    retry()
    assert.equal(ws.tries, 0, 'not all devices at the same moment')
    pass(SPREAD_MS / 2)
    assert.equal(ws.tries, 1)
    assert.deepEqual(ws.pauses, [[APART_MS, APART_MS]], 'the next tries it makes by itself are not a second apart')
    assert.deepEqual(ws.configuration, { delay: 1000, minDelay: 1000 }, 'for that call only')
    part = 0
    retry()
    pass(APART_MS - 1)
    assert.equal(ws.tries, 1)
    pass(1)
    assert.equal(ws.tries, 2)
    // it tries by itself before the time it was asked for comes
    pass(1000)
    retry()
    pass(500)
    ws.connect()
    pass(APART_MS)
    assert.equal(ws.tries, 3)
    // it got through by itself in the meantime
    part = 1
    retry()
    ws.status = 'connected'
    pass(SPREAD_MS)
    assert.equal(ws.tries, 3)
  } finally {
    mock.timers.reset()
  }
})
