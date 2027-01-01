// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { listIsNews, shownOf, weekOf } from './homeWeek'

const item = (title: string, date: string, over = {}) => ({ kind: 'row', pageId: title, title, date, done: false, section: 'week', ...over })
const due = (today: string, items: unknown[]) => ({ today, items, counts: {} })

describe('weekOf', () => {
  it('seven days from today on, over the end of a month and a year', () => {
    assert.deepEqual(weekOf(due('2026-12-29', [])).map((d) => d.date), ['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'])
  })
  it('what is not done on its day; nothing late and nothing after the week', () => {
    const days = weekOf(due('2027-01-01', [item('late', '2026-12-30'), item('a', '2027-01-01'), item('ticked', '2027-01-01', { done: true }), item('b', '2027-01-07'), item('later', '2027-01-08')]))
    assert.deepEqual(days.map((d) => d.items.map((i) => i.title).join()), ['a', '', '', '', '', '', 'b'])
  })
  it('a date that cannot be read: no days', () => assert.deepEqual(weekOf(due('', [])), []))
})

describe('listIsNews', () => {
  const at = { first: false, loads: 2, listed: 10_000, answered: 9_900, asking: false }
  it('another list is news however soon it follows the answer, also while the answer is on its way', () => {
    assert.equal(listIsNews(at), true)
    assert.equal(listIsNews({ ...at, answered: 10_200 }), true, 'the answer came after the list and may have been read before the change')
    assert.equal(listIsNews({ ...at, answered: 0, asking: true }), true)
  })
  it('the first list of all came together with the answer', () => {
    assert.equal(listIsNews({ ...at, first: true, loads: 1 }), false)
    assert.equal(listIsNews({ ...at, loads: 1 }), false)
  })
  it('coming back: only a list that is newer than the answer, and not when it is asked for anyway', () => {
    assert.equal(listIsNews({ ...at, first: true }), true)
    assert.equal(listIsNews({ ...at, first: true, listed: 9_000 }), false)
    assert.equal(listIsNews({ ...at, first: true, asking: true }), false)
    assert.equal(listIsNews({ ...at, first: true, answered: 0 }), false)
  })
})

describe('shownOf', () => {
  it('three as they are; of four, two and "2 more"', () => {
    assert.deepEqual(shownOf([1, 2, 3], 3), { shown: [1, 2, 3], more: 0 })
    assert.deepEqual(shownOf([1, 2, 3, 4], 3), { shown: [1, 2], more: 2 })
  })
})
