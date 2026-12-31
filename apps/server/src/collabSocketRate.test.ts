// How often a collab socket may speak and how many documents it may have open (docs/adr/3117-*), without sockets.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { countFrame, forgetDoc, FRAMES_BURST, FRAMES_PER_SEC, MAX_DOCS_PER_SOCKET, MAX_NAMES_PER_SOCKET, newSocketLimits, noteFrameName, readAtRate, withinDocLimit } from './collabSocketRate'

/** A socket that, like ws, goes on with everything it has received after pause(): `chunk` messages at a time. */
class Flood extends EventEmitter {
  paused = false
  next = 0
  constructor(readonly total: number, readonly chunk: number) {
    super()
  }
  pause() {
    this.paused = true
  }
  resume() {
    this.paused = false
    this.read()
  }
  read() {
    while (!this.paused && this.next < this.total) for (let i = 0; i < this.chunk && this.next < this.total; i++) this.emit('message', this.next++)
  }
}

describe('collab socket limits (ADR 3117)', () => {
  it('people at work are never slowed: a minute of fast typing among 30 moving cursors, after opening 100 pages', () => {
    const l = newSocketLimits(0)
    for (let i = 0; i < 400; i++) assert.equal(countFrame(l, 0), 0)
    for (let ms = 0; ms < 60_000; ms += 1000 / 420) assert.equal(countFrame(l, ms), 0)
  })

  it('past the burst it waits, and in the long run a flood gets the rate', () => {
    const l = newSocketLimits(0)
    let now = 0
    let read = 0
    while (now < 20_000) {
      read++
      now += countFrame(l, now)
    }
    assert.ok(read >= FRAMES_BURST + 19 * FRAMES_PER_SEC && read <= FRAMES_BURST + 21 * FRAMES_PER_SEC, String(read))
  })

  it('of a flood no more is handled than the rate allows, at any moment and however much arrives at once; all of it, in order', (t) => {
    for (const chunk of [1, 300, 4_000, 30_000]) {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
      const s = new Flood(30_000, chunk)
      const l = newSocketLimits()
      readAtRate(s, l)
      const got: number[] = []
      s.on('message', (n: number) => got.push(n))
      s.read()
      let ms = 0
      for (; got.length < s.total && ms < 60_000; ms += 10) {
        // one more: the message that finds nothing left is the one that pauses
        assert.ok(got.length <= FRAMES_BURST + (ms * FRAMES_PER_SEC) / 1000 + 1, `${got.length} after ${ms} ms, ${chunk} at once`)
        t.mock.timers.tick(10)
      }
      assert.ok(ms <= 26_000, `nor slower than that: ${ms} ms, ${chunk} at once`)
      assert.ok(got.every((n, i) => n === i))
      t.mock.timers.reset()
    }
  })

  it('what had arrived is handled before the close, unless the socket was cut for what it sent', (t) => {
    for (const cut of [false, true]) {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 })
      const s = new Flood(8_000, 8_000)
      const l = newSocketLimits()
      readAtRate(s, l)
      const got: unknown[] = []
      s.on('message', (n) => got.push(n))
      s.on('close', () => got.push('close'))
      s.read()
      assert.equal(got.length, FRAMES_BURST + 1)
      l.cut = cut
      s.emit('close')
      assert.equal(got.length, cut ? FRAMES_BURST + 2 : 8_001)
      assert.equal(got.at(-1), 'close')
      t.mock.timers.tick(20_000)
      assert.equal(got.at(-1), 'close', 'and nothing after it')
      t.mock.timers.reset()
    }
  })

  it('one document too many is refused alone; a closed or refused one makes room', async () => {
    const l = newSocketLimits()
    const signIn = async () => 'in'
    for (let i = 0; i < MAX_DOCS_PER_SOCKET; i++) assert.equal(await withinDocLimit(l, `d${i}`, signIn), 'in')
    await assert.rejects(withinDocLimit(l, 'more', signIn), { reason: 'too-many-documents' })
    assert.equal(await withinDocLimit(l, 'd1', signIn), 'in', 'one that is open already')
    forgetDoc(l, 'd1')
    await assert.rejects(withinDocLimit(l, 'forbidden', async () => { throw new Error('Forbidden') }), /Forbidden/)
    assert.equal(await withinDocLimit(l, 'more', signIn), 'in')
  })

  it('names are counted until their document closes', () => {
    const l = newSocketLimits()
    for (let i = 0; i < 3 * MAX_NAMES_PER_SOCKET; i++) {
      assert.equal(noteFrameName(l, `d${i}`), true)
      forgetDoc(l, `d${i}`)
    }
    for (let i = 0; i < MAX_NAMES_PER_SOCKET; i++) assert.equal(noteFrameName(l, `d${i}`), true)
    assert.equal(noteFrameName(l, 'd0'), true)
    assert.equal(noteFrameName(l, 'one more'), false)
  })
})
