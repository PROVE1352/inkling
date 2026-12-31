// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { TITLE_KEY, changeOf, createCellUndo, sameRow, stillRight } from './cellUndo'

const row = (id, title, props = {}) => ({ id, title, props })
/** The rows with a step's patches applied, as the cache has them after the writes. */
const apply = (rows, patches) =>
  rows.map((r) => {
    const mine = patches.filter((p) => p.rowId === r.id)
    return mine.reduce((acc, p) => {
      const { [TITLE_KEY]: title, ...props } = p.patch
      return { ...acc, title: title ?? acc.title, props: { ...acc.props, ...props } }
    }, r)
  })
const tick = () => new Promise((r) => setTimeout(r, 1))

describe('undo of cells edited inside a page', () => {
  it('puts a cell and a title back, and does them again', async () => {
    const u = createCellUndo()
    let rows = [row('a', 'One', { n: 1 })]
    u.add(changeOf(rows[0], { n: 2 }))
    rows = apply(rows, [{ rowId: 'a', patch: { n: 2 } }])
    await tick()
    u.add(changeOf(rows[0], { [TITLE_KEY]: 'Two' }))
    rows = apply(rows, [{ rowId: 'a', patch: { [TITLE_KEY]: 'Two' } }])
    const s1 = u.undo(rows)
    assert.deepEqual(s1, { patches: [{ rowId: 'a', patch: { [TITLE_KEY]: 'One' }, was: { [TITLE_KEY]: 'Two' } }], skipped: 0 })
    rows = apply(rows, s1.patches)
    const s2 = u.undo(rows)
    assert.deepEqual(s2.patches, [{ rowId: 'a', patch: { n: 1 }, was: { n: 2 } }])
    rows = apply(rows, s2.patches)
    assert.equal(u.undo(rows), null)
    assert.deepEqual(u.redo(rows).patches, [{ rowId: 'a', patch: { n: 2 }, was: { n: 1 } }])
  })

  it('takes a cleared range back in one step', () => {
    const u = createCellUndo()
    const rows = [row('a', 'A', { n: 1, t: 'x' }), row('b', 'B', { n: 2 })]
    u.add(changeOf(rows[0], { n: null, t: null }))
    u.add(changeOf(rows[1], { n: null }))
    const now = [row('a', 'A', {}), row('b', 'B', {})]
    const s = u.undo(now)
    assert.equal(s.patches.length, 2)
    assert.deepEqual(apply(now, s.patches), rows)
    assert.equal(u.undo(now), null)
  })

  it("leaves a cell someone else changed since, and a row that is gone", async () => {
    const u = createCellUndo()
    u.add(changeOf(row('a', 'A', { n: 1, m: 1 }), { n: 2, m: 2 }))
    await tick()
    u.add(changeOf(row('b', 'B', { n: 1 }), { n: 2 }))
    assert.deepEqual(u.undo([row('a', 'A', { n: 2, m: 7 })]), { patches: [], skipped: 1 }) // b was deleted
    assert.deepEqual(u.undo([row('a', 'A', { n: 2, m: 7 })]), { patches: [{ rowId: 'a', patch: { n: 1 }, was: { n: 2 } }], skipped: 1 })
  })

  it('a patch is taken back to the cells that are still right when the row moved on', () => {
    const p = { rowId: 'a', patch: { n: 1, m: 1, [TITLE_KEY]: 'One' }, was: { n: 2, m: 2, [TITLE_KEY]: 'Two' } }
    assert.deepEqual(stillRight(row('a', 'Three', { n: 2, m: 7 }), p), { n: 1 })
    assert.equal(stillRight(row('a', 'Three', { n: 9 }), p), null)
  })

  it('a row that was added or removed is a step between the cells, in its order', async () => {
    const u = createCellUndo()
    const made = row('b', '', { n: null })
    u.add(changeOf(row('a', 'A', { n: 1 }), { n: 2 }))
    u.addRow({ rowId: 'b', made })
    u.addRow({ rowId: 'a' })
    assert.deepEqual(u.nextRow('undo'), { rowId: 'a', away: false })
    assert.deepEqual(u.next('undo'), [])
    assert.equal(u.undo([row('a', 'A', { n: 2 })]), null, 'a row is never taken as cells')
    u.passRow('undo', true)
    assert.deepEqual(u.nextRow('undo'), { rowId: 'b', made, away: true })
    u.passRow('undo', true)
    assert.equal(u.nextRow('undo'), null)
    assert.equal(u.undo([row('a', 'A', { n: 2 })]).patches.length, 1)
    u.redo([row('a', 'A', { n: 1 })])
    assert.deepEqual(u.nextRow('redo'), { rowId: 'b', made, away: false })
    u.passRow('redo', false) // gone for good
    assert.deepEqual(u.nextRow('redo'), { rowId: 'a', away: true })
  })

  it('knows a row that was filled in since', () => {
    assert.ok(sameRow(row('a', '', {}), row('a', '', { n: null }), ['n']))
    assert.ok(!sameRow(row('a', 'x', {}), row('a', '', {}), ['n']))
    assert.ok(!sameRow(row('a', '', { n: 1 }), row('a', '', {}), ['n']))
  })

  it('records nothing for a write that changes nothing, and forgets the undone after a new edit', async () => {
    const u = createCellUndo()
    assert.equal(changeOf(row('a', 'A', {}), { n: null }), null)
    u.add(changeOf(row('a', 'A', { n: 1 }), { n: 2 }))
    await tick()
    u.undo([row('a', 'A', { n: 2 })])
    u.add(changeOf(row('a', 'A', { n: 1 }), { n: 3 }))
    assert.equal(u.redo([row('a', 'A', { n: 3 })]), null)
  })
})
