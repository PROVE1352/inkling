// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Where the cards of a flow stand (docs/adr/3174-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { holdsUp, taskFlowOf } from '@inkling/shared'
import { withTaken } from './flowTaken'
import { closesLoop, FLOW_SIZE, flowCurve, flowPath, planFlow } from './flowLayout'

const items = (o) => Object.entries(o).map(([id, after]) => ({ id, after }))
const stage = (p, id) => p.places.get(id).stage
/** No two cards of one stage touch. */
const apart = (p) => {
  for (const ids of p.stages) {
    const at = ids.map((id) => p.places.get(id)).sort((a, b) => a.y - b.y)
    for (let i = 1; i < at.length; i++) assert.ok(at[i].y >= at[i - 1].y + at[i - 1].h + FLOW_SIZE.gapY - 1, 'cards overlap')
  }
}

describe('planFlow', () => {
  it('a card stands right of the last card before it; what is joined to nothing stands apart', () => {
    const p = planFlow(items({ a: [], b: ['a'], c: ['a'], d: ['b'], e: ['d', 'c'], x: [] }))
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((id) => stage(p, id)), [0, 1, 1, 2, 3])
    assert.deepEqual(p.loose, ['x'])
    assert.equal(p.width, 4 * FLOW_SIZE.w + 3 * FLOW_SIZE.gapX)
    apart(p)
  })
  it('three ways that part and meet do not cross', () => {
    const p = planFlow(items({ s: [], c1: ['s'], a1: ['s'], b1: ['s'], a2: ['a1'], b2: ['b1'], c2: ['c1'], end: ['a2', 'b2', 'c2'] }))
    const y = (id) => p.places.get(id).y
    const order = (n) => ['a', 'b', 'c'].sort((p, q) => y(p + n) - y(q + n)).join('')
    assert.equal(order(1), order(2))
    apart(p)
  })
  it('a line over a stage runs between its cards', () => {
    const p = planFlow(items({ a: [], b: ['a'], c: ['b', 'a'] }))
    const line = p.lines.find((l) => l.from === 'a' && l.to === 'c')
    assert.equal(line.via.length, 1)
    const b = p.places.get('b')
    assert.ok(line.via[0].y < b.y || line.via[0].y > b.y + b.h)
    assert.match(flowCurve(line, p.places).d, /^M\d+ [\d.]+C.*H/)
  })
  it('groups stand under each other, and taller cards keep their room', () => {
    const p = planFlow([{ id: 'a', after: [] }, { id: 'b', after: ['a'], h: 100 }, { id: 'c', after: ['a'], h: 100 }, { id: 'p', after: [] }, { id: 'q', after: ['p'] }])
    apart(p)
    assert.ok(p.places.get('p').y > Math.max(p.places.get('b').y, p.places.get('c').y) + 100)
    assert.ok(p.height >= p.places.get('q').y + FLOW_SIZE.h)
  })
  it('a loop, a row twice and a row that is not there end in a picture all the same', () => {
    const p = planFlow(items({ a: ['b'], b: ['a', 'a', 'gone', 'b'], c: ['b'] }))
    assert.equal(p.places.size, 3)
    assert.equal(p.lines.length, 3)
    assert.ok(p.lines.every((l) => flowCurve(l, p.places).d.length))
    assert.deepEqual(planFlow([]).stages, [])
  })
  it('1,000 cards are placed at once, and nothing overlaps', () => {
    let n = 7
    const rnd = () => (n = (n * 1103515245 + 12345) % 2147483648) / 2147483648
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `r${i}`, after: i < 20 ? [] : Array.from({ length: 1 + Math.floor(rnd() * 2) }, () => `r${Math.floor(Math.max(0, i - 40 + rnd() * 35))}`) }))
    const at = performance.now()
    const p = planFlow(many)
    const ms = performance.now() - at
    assert.ok(ms < 1500, `${ms} ms`)
    apart(p)
  })
})

describe('the ways of a card', () => {
  const list = items({ a: [], b: ['a'], c: ['b'], d: ['a'] })
  it('what leads to it and what follows from it', () => {
    const { up, down } = flowPath(list, 'b')
    assert.deepEqual([[...up].sort(), [...down].sort()], [['a', 'b'], ['b', 'c']])
  })
  it('a link that closes a loop is known before it is sent', () => {
    assert.ok(closesLoop(list, 'c', 'a'))
    assert.ok(closesLoop(list, 'a', 'a'))
    assert.ok(!closesLoop(list, 'd', 'c'))
  })
})

it('a task an agent has claimed is being worked on until the claim ends, whatever its status', () => {
  const now = Date.parse('2026-12-31T10:00:00Z')
  const task = (state, claim) => ({ id: 'a', title: 'a', state, waitsFor: 0, after: [], claim })
  const live = { expiresAt: '2026-12-31T10:05:00Z', ended: false }
  const [ready, late, blocked, free] = withTaken([task('ready', live), task('ready', { ...live, expiresAt: '2026-12-31T09:59:00Z' }), task('blocked', live), task('ready')], 'Taken', now)
  assert.deepEqual([ready.state, ready.word, late.state, blocked.state, free.state], ['doing', 'Taken', 'ready', 'blocked', 'ready'])
})

it('what a task waits for: neither what is done nor a decision', () => {
  const fields = [
    { id: 's', name: 'State', type: 'select', options: [{ id: 'todo', name: 'To do' }, { id: 'done', name: 'Done' }] },
    { id: 'after', name: 'After', type: 'relation', relation: { targetPageId: 'c', comesAfter: true } },
    { id: 'decision', name: 'Decision', type: 'text' },
  ]
  const flow = taskFlowOf(fields, 'c')
  assert.deepEqual([{ s: 'todo' }, {}, { s: 'done' }, { decision: 'by card' }, { decision: 'by card', s: 'todo' }].map((p) => holdsUp(p, flow)), [true, true, false, false, true])
})
