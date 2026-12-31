// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { firstOf, revertParts } from './revertText'

const marked = (list) => list?.filter((p) => p.marked).map((p) => p.s) ?? null

describe('what a revert takes away and brings back', () => {
  it('the words, in their text', () => {
    const { goes, returns } = revertParts('one timword two by agent', 'one two')
    assert.deepEqual(marked(goes), ['timword', 'by agent'])
    assert.equal(goes.map((p) => p.s).join(''), 'one timword two by agent')
    assert.equal(returns, null)
  })
  it('all of it when nothing stands on the other side', () => {
    assert.deepEqual(marked(revertParts('새 문단입니다', '').goes), ['새 문단입니다'])
    assert.equal(revertParts('새 문단입니다', '').returns, null)
    assert.deepEqual(marked(revertParts('', 'back again').returns), ['back again'])
  })
  it('long text that stays is shortened, never what goes', () => {
    const long = Array.from({ length: 300 }, (_, i) => `w${i}`).join(' ')
    const { goes } = revertParts(`${long} timword`, long)
    assert.deepEqual(marked(goes), ['timword'])
    assert.ok(goes.map((p) => p.s).join('').length < 100)
    assert.match(goes[0].s, /^….* $/)
    const { goes: all } = revertParts(long, 'x')
    assert.equal(all.map((p) => p.s).join(''), long)
  })
  it('folds after so many characters and says how many follow', () => {
    const { list, rest } = firstOf([{ s: 'a'.repeat(500), marked: false }, { s: 'b'.repeat(500), marked: true }], 600)
    assert.deepEqual(list.map((p) => p.s.length), [500, 100])
    assert.equal(rest, 400)
    assert.equal(firstOf([{ s: 'a'.repeat(610), marked: true }], 600).rest, 0)
  })
  it('texts too long to compare are marked as a whole', () => {
    const a = Array.from({ length: 900 }, (_, i) => `a${i}`).join(' ')
    const b = Array.from({ length: 900 }, (_, i) => `b${i}`).join(' ')
    assert.equal(marked(revertParts(a, b).goes).join(''), a)
  })
})
