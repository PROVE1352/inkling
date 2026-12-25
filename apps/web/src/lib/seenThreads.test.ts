import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DWELL_MS, SeenThreads, type SeenThread } from './seenThreads'

function setup() {
  let now = 0
  let front = true
  let timers: { at: number; fn: () => void }[] = []
  const sent: SeenThread[][] = []
  const seen = new SeenThreads({
    visible: () => front,
    send: (t) => sent.push(t),
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn }
      timers.push(t)
      return t
    },
    clearTimer: (t) => void (timers = timers.filter((x) => x !== t)),
  })
  const pass = (ms: number) => {
    const end = now + ms
    for (;;) {
      const next = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
      if (!next) break
      timers = timers.filter((t) => t !== next)
      now = next.at
      next.fn()
    }
    now = end
  }
  const front_ = (v: boolean) => {
    front = v
    seen.visibilityChanged()
  }
  return { seen, sent, pass, front: front_ }
}
const last = (o: Record<string, string>) => new Map(Object.entries(o))

describe('threads read by being on the screen', () => {
  it('a screenful is one request, with the last comment of each', () => {
    const s = setup()
    s.seen.update(new Set(['a', 'b']), last({ a: 'a9', b: 'b1', c: 'c1' }))
    for (const id of ['a', 'b', 'c']) s.seen.inSight(id, true)
    s.pass(DWELL_MS - 1)
    assert.equal(s.sent.length, 0)
    s.pass(1)
    assert.deepEqual(s.sent, [[{ threadId: 'a', lastCommentId: 'a9' }, { threadId: 'b', lastCommentId: 'b1' }]])
    s.pass(60_000)
    assert.equal(s.sent.length, 1)
  })
  it('scrolling past, nothing unread, or out of sight: no request', () => {
    const s = setup()
    s.seen.update(new Set(['a', 'x']), last({ a: 'a1', b: 'b1', x: 'x1' }))
    s.seen.inSight('a', true)
    s.seen.inSight('b', true)
    s.pass(300)
    s.seen.inSight('a', false)
    s.pass(60_000)
    assert.equal(s.sent.length, 0)
  })
  it('a hidden tab reads nothing, and its time does not count', () => {
    const s = setup()
    s.seen.inSight('a', true)
    s.front(false)
    s.seen.update(new Set(['a']), last({ a: 'a1' }))
    s.pass(60_000)
    assert.equal(s.sent.length, 0)
    s.front(true)
    s.pass(DWELL_MS - 1)
    assert.equal(s.sent.length, 0)
    s.pass(1)
    assert.equal(s.sent.length, 1)
  })
  it('a reply that arrives while the thread is in sight is read too, after its own time', () => {
    const s = setup()
    s.seen.update(new Set(['a']), last({ a: 'a1' }))
    s.seen.inSight('a', true)
    s.pass(DWELL_MS)
    s.seen.update(new Set(), last({ a: 'a1' }))
    s.pass(5_000)
    s.seen.update(new Set(['a']), last({ a: 'a2' }))
    s.pass(DWELL_MS - 1)
    assert.equal(s.sent.length, 1)
    s.pass(1)
    assert.deepEqual(s.sent[1], [{ threadId: 'a', lastCommentId: 'a2' }])
  })
  it('a thread that stays unread is not sent for ever', () => {
    const s = setup()
    s.seen.inSight('a', true)
    for (let i = 0; i < 20; i++) {
      s.seen.update(new Set(['a']), last({ a: 'a1' }))
      s.pass(DWELL_MS)
    }
    assert.equal(s.sent.length, 3)
  })
  it('stop: nothing goes out afterwards', () => {
    const s = setup()
    s.seen.update(new Set(['a']), last({ a: 'a1' }))
    s.seen.inSight('a', true)
    s.seen.stop()
    s.pass(60_000)
    assert.equal(s.sent.length, 0)
  })
})
