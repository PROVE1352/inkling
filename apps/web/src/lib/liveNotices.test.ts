// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/liveNotices.test.ts
// A polled query under a server that announces changes (docs/adr/3125-*, 3127-*): it asks when told and hardly by the
// clock, and exactly as before when nobody promises to tell. With React Query's own observer and a clock moved by hand.
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

const look = new Set()
globalThis.document = {
  visibilityState: 'visible',
  addEventListener: (_t, fn) => look.add(fn),
  removeEventListener: (_t, fn) => look.delete(fn),
}
// a browser: React Query polls nothing without a window
globalThis.window = globalThis
window.addEventListener ??= () => {}
window.removeEventListener ??= () => {}
const { QueryClient, QueryObserver, focusManager } = await import('@tanstack/react-query')
const { announce, INBOX, liveSince, pagesOf, pollEvery, refresh, rowsOf, SAFETY_MS, watchConnection, watchNotices } = await import('./liveNotices')
const { emitPageNotice } = await import('./pageNotices')

const KINDS = [
  ['comments', 15_000, 'page-1'],
  ['suggestions', 15_000, 'page-1'],
  ['sections', 30_000, 'page-1'],
  ['pages', 20_000, INBOX],
  ['notifications', 30_000, INBOX],
  ['threads', 60_000, INBOX],
  ['later', 60_000, INBOX],
  ['rows', 15_000, INBOX],
]
const live = (...k) => JSON.stringify({ t: 'live', k })

let stops = []
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }))
afterEach(() => {
  for (const s of stops) s()
  stops = []
  document.visibilityState = 'visible'
  focusManager.setFocused(undefined)
  mock.timers.reset()
})

const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
/** Lets `ms` pass, in steps, with the answers in between. */
const pass = async (ms) => {
  for (let left = ms; left > 0; left -= 100) {
    mock.timers.tick(Math.min(100, left))
    await settle()
  }
}

/** A component that shows `kind`: counts how often it asked. */
async function screen(kind, usual, channel, { expires, answer = () => ({}) } = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const name = kind === 'pages' ? pagesOf('w1') : kind === 'rows' ? rowsOf('d1') : channel
  let asked = 0
  const options = () => ({
    queryKey: [kind],
    queryFn: async () => {
      asked++
      return answer(asked)
    },
    refetchInterval: pollEvery(usual, liveSince(channel, kind), expires),
  })
  const observer = new QueryObserver(qc, options())
  const line = watchConnection(channel)
  const off = [observer.subscribe(() => {}), watchNotices(qc, name, kind, () => refresh(qc, [kind])), () => line.down(), () => qc.clear()]
  stops.push(() => off.forEach((f) => f()))
  await settle()
  return {
    asked: () => asked,
    data: () => qc.getQueryData([kind]),
    /** `fn`, then what React does when `useLiveSince` changed. */
    async act(fn) {
      fn(line)
      observer.setOptions(options())
      await settle()
    },
  }
}
const tell = (kind, channel) => (channel === INBOX ? watchConnection(INBOX).payload(JSON.stringify({ t: 'changed', k: [kind], ws: ['w1'], db: ['d1'] })) : emitPageNotice(channel, JSON.stringify({ t: kind })))

describe('a query whose changes are announced', () => {
  for (const [kind, usual, channel] of KINDS) {
    it(`${kind}: asks when told, not while nothing changes`, async () => {
      const s = await screen(kind, usual, channel)
      await s.act((l) => l.payload(live(kind)))
      await pass(usual + 1_000)
      assert.equal(s.asked(), 2, 'once more after the watch began')
      await pass(150_000)
      assert.equal(s.asked(), 2, 'nothing changed')
      tell(kind, channel)
      tell(kind, channel)
      await pass(1_000)
      const atOnce = kind === 'comments' || kind === 'notifications'
      assert.equal(s.asked(), atOnce ? 4 : 3, 'told twice in a moment: one question, or the first and one for the rest')
      await pass(100_000)
      assert.equal(s.asked(), atOnce ? 4 : 3)
    })

    it(`${kind}: a notice that is lost is caught by the clock`, async () => {
      const s = await screen(kind, usual, channel)
      await s.act((l) => l.payload(live(kind)))
      await pass(usual + 1_000)
      await pass(SAFETY_MS)
      assert.equal(s.asked(), 3)
      await pass(SAFETY_MS)
      assert.equal(s.asked(), 4)
    })

    it(`${kind}: a server that promises nothing is asked as often as ever`, async () => {
      const s = await screen(kind, usual, channel)
      await pass(usual * 4 + 100)
      assert.equal(s.asked(), 5)
    })
  }

  it('the line drops: as often as before; it comes back: asked at once', async () => {
    const s = await screen('comments', 15_000, 'page-1')
    await s.act((l) => l.payload(live('comments')))
    await pass(16_000)
    await s.act((l) => l.down())
    await pass(46_000)
    assert.equal(s.asked(), 5)
    await s.act((l) => l.payload(live('comments')))
    await pass(2_500)
    assert.equal(s.asked(), 6)
  })

  it('the server takes its promise back and gives it again', async () => {
    const s = await screen('notifications', 30_000, INBOX)
    await s.act((l) => l.payload(live('notifications')))
    await pass(31_000)
    await s.act((l) => l.payload(live()))
    await pass(61_000)
    assert.equal(s.asked(), 4)
    await s.act((l) => l.payload(live('notifications')))
    await pass(2_500)
    assert.equal(s.asked(), 5)
  })

  it('an answer that failed after a notice is not left for the safety net', async () => {
    let broken = false
    const s = await screen('comments', 15_000, 'page-1', {
      answer: () => {
        if (broken) throw new Error('502')
        return {}
      },
    })
    await s.act((l) => l.payload(live('comments')))
    await pass(16_000)
    broken = true
    tell('comments', 'page-1')
    await pass(1_000)
    assert.equal(s.asked(), 3)
    broken = false
    await pass(15_500)
    assert.equal(s.asked(), 4)
    await pass(60_000)
    assert.equal(s.asked(), 4)
  })

  it('a comment is asked for in the instant it is heard of, also while an answer is on its way, which is shown', async () => {
    const answers = []
    const s = await screen('comments', 15_000, 'page-1', { answer: (n) => new Promise((r) => answers.push(() => r({ n }))) })
    answers[0]()
    await settle()
    tell('comments', 'page-1')
    await settle()
    assert.equal(s.asked(), 2)
    await pass(50)
    tell('comments', 'page-1')
    await pass(400)
    assert.equal(s.asked(), 2, 'the second question waits for the first answer')
    answers[1]()
    await settle()
    assert.equal(s.data().n, 2)
    assert.equal(s.asked(), 3)
    answers[2]()
    await settle()
    assert.equal(s.data().n, 3)
  })

  it('a claim that runs out by itself is looked at then', async () => {
    const end = Date.now() + 60_000
    const s = await screen('suggestions', 15_000, 'page-1', { answer: () => ({ end }), expires: (d) => (d.end > Date.now() ? d.end : null) })
    await s.act((l) => l.payload(live('suggestions')))
    await pass(16_000)
    assert.equal(s.asked(), 2)
    await pass(43_000)
    assert.equal(s.asked(), 2)
    await pass(3_000)
    assert.equal(s.asked(), 3)
  })

  it('a hidden tab asks when it is looked at, once', async () => {
    const s = await screen('threads', 60_000, INBOX)
    await s.act((l) => l.payload(live('threads')))
    await pass(61_000)
    document.visibilityState = 'hidden'
    focusManager.setFocused(false)
    tell('threads', INBOX)
    await pass(5_000)
    tell('threads', INBOX)
    await pass(200_000)
    assert.equal(s.asked(), 2)
    document.visibilityState = 'visible'
    focusManager.setFocused(true)
    for (const fn of [...look]) fn()
    await pass(500)
    assert.equal(s.asked(), 3)
    assert.equal(look.size, 0)
  })

  it('the same page in two panes: closing one leaves the promise of the other', () => {
    const [a, b] = [watchConnection('page-2'), watchConnection('page-2')]
    a.payload(live('comments'))
    mock.timers.tick(500)
    b.payload(live('comments'))
    assert.equal(liveSince('page-2', 'comments'), 1_000_000)
    a.down()
    assert.equal(liveSince('page-2', 'comments'), 1_000_500)
    b.down()
    assert.equal(liveSince('page-2', 'comments'), null)
    assert.equal(liveSince('page-2', 'suggestions'), null)
  })

  it('the list of pages: only the workspaces named; without names, all that are shown', async () => {
    const heard = []
    const qc = new QueryClient()
    const off = ['w1', 'w2'].map((w) => watchNotices(qc, pagesOf(w), 'pages', () => heard.push(pagesOf(w))))
    watchConnection(INBOX).payload(JSON.stringify({ t: 'changed', k: ['pages'], ws: ['w2', 'w3'] }))
    await pass(1_000)
    assert.deepEqual(heard, ['pages:w2'])
    announce(INBOX, 'pages')
    await pass(1_000)
    assert.deepEqual(heard.slice(1).sort(), ['pages:w1', 'pages:w2'])
    off.forEach((f) => f())
  })

  it('open databases: only those named, also when a list of pages is in the same message', async () => {
    const heard = []
    const qc = new QueryClient()
    const off = ['d1', 'd2'].map((d) => watchNotices(qc, rowsOf(d), 'rows', () => heard.push(d)))
    watchConnection(INBOX).payload(JSON.stringify({ t: 'changed', k: ['pages', 'rows'], ws: ['d1'], db: ['d2'] }))
    await pass(1_000)
    assert.deepEqual(heard, ['d2'])
    announce(INBOX, 'rows')
    await pass(1_000)
    assert.deepEqual(heard.slice(1).sort(), ['d1', 'd2'])
    off.forEach((f) => f())
  })

  it('going from page to page: a notice asks for the page it is about', async () => {
    const heard = []
    const qc = new QueryClient()
    const on = (page, kind) => watchNotices(qc, page, kind, () => heard.push(`${kind} ${page}`))
    for (const kind of ['comments', 'sections']) {
      const first = on('a', kind)
      const two = [on('b', kind), on('b', kind)]
      first()
      two[0]()
      emitPageNotice('a', JSON.stringify({ t: kind }))
      emitPageNotice('b', JSON.stringify({ t: kind }))
      await pass(1_000)
      two[1]()
      emitPageNotice('b', JSON.stringify({ t: kind }))
      await pass(1_000)
    }
    assert.deepEqual(heard, ['comments b', 'sections b'])
  })

  it('what is no message changes nothing', () => {
    const l = watchConnection('page-3')
    for (const p of ['', 'null', '3', '{"t":"live"}', '{"t":"live","k":"comments"}', '{"t":"live","k":[1]}', '{"t":"changed"}', '{"t":"new"}']) l.payload(p)
    assert.equal(liveSince('page-3', 'comments'), null)
  })
})
