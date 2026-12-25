// The day printed next to who edited a note (docs/adr/2871-*). No database.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { editDay, newestOf, sectionDateNote, sectionEditedLine } from './editDates'
import type { SectionDates } from './editDates'

const NOW = new Date('2026-12-25T10:00:00Z')

describe('edit dates', () => {
  it('month and day in this year, the whole date before; UTC days', () => {
    assert.equal(editDay('2026-12-20T23:59:59Z', NOW), '12-20')
    assert.equal(editDay('2025-12-20T00:00:00Z', NOW), '2025-12-20')
    assert.equal(editDay('2026-01-01T08:00:00+09:00', NOW), '2025-12-31')
  })

  it('a section is dated only when it is older than its page\'s last edit', () => {
    const d = (s: string) => new Date(`${s}T12:00:00Z`)
    assert.equal(sectionDateNote('12-20', d('2026-12-20'), NOW), '')
    assert.equal(sectionDateNote('12-20', d('2026-09-03'), NOW), ', section 09-03')
    assert.equal(sectionDateNote('12-20', 'earlier', NOW), ', section earlier')
    assert.equal(sectionDateNote('12-20', null, NOW), '')
  })

  it('a section read on its own says its day, or that it is older than the page\'s', () => {
    const dates: SectionDates = new Map<string, Date | 'earlier'>([['p a', new Date('2026-09-03')], ['p b', new Date('2026-09-03')], ['p c', 'earlier']])
    assert.equal(sectionEditedLine('12-20', dates, 'p', ['a', 'b'], NOW), 'edited: 09-03')
    assert.equal(sectionEditedLine('12-20', dates, 'p', ['c'], NOW), 'edited: before 12-20')
    assert.equal(sectionEditedLine('12-20', dates, 'p', ['a', 'c', 'b'], NOW), 'edited: 09-03 §a, §b; before 12-20 §c')
    assert.equal(sectionEditedLine('2025-10-02', undefined, 'p', ['a'], NOW), 'edited: 2025-10-02')
    assert.equal(sectionEditedLine(null, undefined, 'p', ['a'], NOW), null)
  })

  it('several sections shown together take the newest; one without a date leaves it unsaid', () => {
    const dates: SectionDates = new Map<string, Date | 'earlier'>([['p a', new Date('2026-09-03')], ['p b', new Date('2026-10-01')], ['p c', 'earlier']])
    assert.deepEqual(newestOf(dates, 'p', ['a', 'b', 'c']), new Date('2026-10-01'))
    assert.equal(newestOf(dates, 'p', ['c']), 'earlier')
    assert.equal(newestOf(dates, 'p', ['a', 'nope']), null)
    assert.equal(newestOf(undefined, 'p', ['a']), null)
  })
})
