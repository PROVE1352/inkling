// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/components/canvas/liveMoves.test.ts
// Cards moved live through awareness (docs/adr/2710-*): what is sent and how often, what is believed, how it is drawn.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { createCanvasUndo, LOCAL_ORIGIN } from './canvasUndo'
import { createLiveSender, easeBox, encodeLive, inkOn, LIVE_FIELD, LIVE_STALE_MS, readRemoteHolds } from './liveMoves'

const uuid = (i: number) => `${String(i).padStart(8, '0')}-1111-4222-8333-444444444444`
const box = (i: number) => ({ x: (i % 20) * 150, y: Math.floor(i / 20) * 90, width: 130, height: 70 })
const cardsOf = (n: number, at = box) => {
  const m = new Map(Array.from({ length: n }, (_, i) => [uuid(i), at(i)]))
  // the order of a Y.Map differs from screen to screen
  return { ids: () => [...m.keys()].reverse(), box: (id) => m.get(id) }
}
const moved = (n: number, dx: number, dy: number, from = 0) =>
  new Map(Array.from({ length: n }, (_, i) => [uuid(from + i), { x: box(from + i).x + dx, y: box(from + i).y + dy }]))
const awareness = (states: Record<number, unknown>, meta?: Map<number, unknown>) => ({
  clientID: 1,
  getStates: () => new Map(Object.entries(states).map(([k, v]) => [Number(k), v])),
  meta,
})
const user = { name: 'Bora', color: '#0b6e99' }
/** What another screen reads from the state, after the JSON trip. */
const seen = (state: unknown, cards = cardsOf(500)) =>
  readRemoteHolds(awareness({ 7: { user, [LIVE_FIELD]: JSON.parse(JSON.stringify(state)) } }), cards)

describe('the live state of held cards', () => {
  it('one card moving, one changing size', () => {
    const { state } = encodeLive(new Map([[uuid(3), { x: 10.4, y: -20.6 }], [uuid(4), { x: 1, y: 2, width: 200.2, height: 99.5 }]]), cardsOf(10))
    const got = seen(state)
    assert.deepEqual(got.get(uuid(3)).box, { x: 10, y: -21 })
    assert.deepEqual(got.get(uuid(4)).box, { x: 1, y: 2, width: 200, height: 100 })
    assert.deepEqual(got.get(uuid(3)).holder, user)
  })

  it('400 cards moving together fit in a few hundred bytes and arrive at their places', () => {
    const { state, bytes } = encodeLive(moved(400, 33, -7, 20), cardsOf(500))
    assert.ok(bytes < 600, `${bytes}`)
    const got = seen(state)
    assert.equal(got.size, 400)
    for (const i of [20, 200, 419]) assert.deepEqual(got.get(uuid(i)).box, { x: box(i).x + 33, y: box(i).y - 7 })
    assert.equal(got.has(uuid(19)), false)
  })

  it('a group message read after the document has the new places moves nothing further', () => {
    const { state } = encodeLive(moved(20, 40, 0), cardsOf(20))
    const after = cardsOf(20, (i) => ({ ...box(i), x: box(i).x + 40 }))
    for (let i = 0; i < 20; i++) assert.equal(seen(state, after).get(uuid(i)).box.x, box(i).x + 40)
  })

  it('a group message for another list of cards draws nothing', () => {
    assert.equal(seen(encodeLive(moved(20, 5, 5), cardsOf(20)).state, cardsOf(21)).size, 0)
  })

  it('many cards that do not move alike stay under the size limit', () => {
    const held = new Map(Array.from({ length: 400 }, (_, i) => [uuid(i), { x: i * i, y: i }]))
    const { state } = encodeLive(held, cardsOf(500))
    assert.ok(JSON.stringify(state).length < 9 * 1024)
  })

  it('states from others are checked', () => {
    const cards = cardsOf(3)
    const bad = [null, 5, 'x', [], {}, { n: 'x' }, { n: [null, 1, ['a'], ['a', '1', 2], ['a', NaN, 2], ['a', 1e12, 2], [5, 1, 2]] }, { g: 'x' }, { g: { a: [1, 2], m: '***', k: '3.x' } }, { g: { a: ['1', 2], m: 'AA==' } }]
    for (const b of bad) assert.equal(readRemoteHolds(awareness({ 7: { user, [LIVE_FIELD]: b }, 8: null }), cards).size, 0, JSON.stringify(b))
    const odd = readRemoteHolds(awareness({ 7: { user: { name: { a: 1 }, color: 'red; inset: 0' }, [LIVE_FIELD]: { n: [[uuid(0), 1, 2, -5, 9]] } } }), cards)
    assert.deepEqual(odd.get(uuid(0)), { box: { x: 1, y: 2 }, holder: { name: '', color: '#888888' }, clientId: 7 })
  })

  it('my own state is not drawn; of two holders the lower client id wins; a silent one is dropped', () => {
    const st = (x: number) => ({ user, [LIVE_FIELD]: { n: [[uuid(0), x, 0]] } })
    assert.equal(readRemoteHolds(awareness({ 1: st(5) }), cardsOf(1)).size, 0)
    assert.equal(readRemoteHolds(awareness({ 9: st(9), 4: st(4) }), cardsOf(1)).get(uuid(0)).box.x, 4)
    const meta = new Map([[4, { lastUpdated: 1000 }], [9, { lastUpdated: 1000 + LIVE_STALE_MS }]])
    assert.equal(readRemoteHolds(awareness({ 9: st(9), 4: st(4) }, meta), cardsOf(1), 1001 + LIVE_STALE_MS).get(uuid(0)).box.x, 9)
  })
})

describe('how often it is sent', () => {
  const clock = () => {
    let now = 0
    let due: { at: number; fn: () => void } | undefined
    return {
      timers: { now: () => now, set: (fn, ms) => (due = { at: now + ms, fn }), clear: () => (due = undefined) },
      run(to: number) {
        while (due && due.at <= to) {
          now = due.at
          const { fn } = due
          due = undefined
          fn()
        }
        now = to
      },
    }
  }
  const drag = (cards, make, ms = 2000) => {
    const c = clock()
    const sent = []
    const s = createLiveSender((st) => sent.push({ at: c.timers.now(), st }), cards, c.timers)
    for (let t = 0; t <= ms; t += 8) {
      c.run(t)
      s.push(make(t))
    }
    return { c, s, sent }
  }

  it('at most 20 a second, the first at once, the newest last, cleared once at the end', () => {
    const { c, s, sent } = drag(cardsOf(5), (t) => moved(1, t, 0))
    assert.equal(sent[0].at, 0)
    assert.ok(sent.length >= 36 && sent.length <= 41, `${sent.length}`)
    c.run(2100)
    assert.equal(sent.at(-1).st.n[0][1], 2000)
    s.stop()
    assert.equal(sent.at(-1).st, null)
    const n = sent.length
    s.stop()
    c.run(20_000)
    assert.equal(sent.length, n, 'nothing after the end')
  })

  it('a card held still is repeated every 2 s, and moves again without waiting for that', () => {
    const { c, s, sent } = drag(cardsOf(5), () => moved(1, 5, 0), 0)
    c.run(6000)
    assert.equal(sent.length, 4)
    c.run(6500)
    s.push(moved(1, 9, 0))
    assert.equal(sent.at(-1).at, 6500)
  })

  it('stays inside the server budget (16 KB a second after 128 KB) even when nothing can be packed', () => {
    const { sent } = drag(cardsOf(500), (t) => new Map(Array.from({ length: 150 }, (_, i) => [uuid(i), { x: i * i + t, y: i }])), 10_000)
    const bytes = sent.reduce((n, m) => n + JSON.stringify(m.st).length + 300, 0)
    assert.ok(bytes < 48 * 1024 + 11 * 10 * 1024, `${bytes}`)
    assert.ok(sent.length > 10)
  })
})

describe('drawing', () => {
  it('eases to the target and lands on it', () => {
    let b = { x: 0, y: 0, width: 100, height: 50 }
    const to = { x: 100, y: -40, width: 200, height: 50 }
    let frames = 0
    for (let done = false; !done; frames++) ({ box: b, arrived: done } = easeBox(b, to, 16))
    assert.deepEqual(b, to)
    assert.ok(frames > 5 && frames < 25, `${frames}`)
  })

  it('a name reads on every colour people get', () => {
    const lum = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
    for (const c of ['#e03e3e', '#d9730d', '#cb912f', '#0f7b6c', '#0b6e99', '#6940a5', '#ad1a72', '#e255a1', '#448361', '#337ea9', '#888888']) {
      const [hi, lo] = [lum(c), lum(inkOn(c))].sort((a, b) => b - a)
      assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, c)
    }
  })
})

describe('undo', () => {
  const setup = () => {
    const doc = new Y.Doc()
    const n = doc.getMap('cnodes')
    const e = doc.getMap('cedges')
    doc.transact(() => [0, 1, 2].forEach((i) => n.set(uuid(i), { id: uuid(i), ...box(i) })))
    return { doc, n, e, undo: createCanvasUndo(n, e) }
  }
  const tick = () => new Promise((r) => setTimeout(r, 0))
  const move = (s, ids, x) => {
    s.undo.step()
    s.doc.transact(() => ids.forEach((i) => s.n.set(uuid(i), { ...s.n.get(uuid(i)), x })), LOCAL_ORIGIN)
  }

  it('one drag of several cards is one step, and two quick drags are two', async () => {
    const s = setup()
    move(s, [0, 1], 500)
    await tick()
    move(s, [0, 1], 900)
    assert.equal(s.undo.um.undoStack.length, 2)
    s.undo.um.undo()
    assert.deepEqual([0, 1].map((i) => s.n.get(uuid(i)).x), [500, 500])
    s.undo.um.undo()
    assert.deepEqual([0, 1].map((i) => s.n.get(uuid(i)).x), [0, 150])
    s.undo.um.redo()
    assert.equal(s.n.get(uuid(1)).x, 500)
  })

  it('cards and their lines deleted in one tick come back together; other people\'s edits stay', () => {
    const s = setup()
    s.e.set('l', { id: 'l', fromNode: uuid(0), toNode: uuid(1) })
    s.undo.step()
    s.doc.transact(() => s.e.delete('l'), LOCAL_ORIGIN)
    s.undo.step()
    s.doc.transact(() => s.n.delete(uuid(0)), LOCAL_ORIGIN)
    s.doc.transact(() => s.n.set(uuid(2), { ...s.n.get(uuid(2)), x: 77 }), 'someone else')
    s.undo.um.undo()
    assert.ok(s.n.has(uuid(0)) && s.e.has('l'))
    assert.equal(s.n.get(uuid(2)).x, 77)
    assert.equal(s.undo.um.undoStack.length, 0)
  })
})
