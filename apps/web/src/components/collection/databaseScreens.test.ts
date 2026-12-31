// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The database screens (docs/adr/2960-*, 2951-*): what a card shows first, the name of a new view, pasted text.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseCsv } from '@inkling/shared'
import { cardGroups } from './CardProps'
import { pastedSheet } from './EmptyDatabase'
import { newViewName } from './ViewTabs'

const f = (id, type, name = id) => ({ id, name, type })

describe('a card', () => {
  it('shows labels first, then who and when, then the values that need their name', () => {
    const { labels, others } = cardGroups([f('n', 'number'), f('p', 'person'), f('s', 'select'), f('d', 'date'), f('t', 'multiSelect'), f('c', 'checkbox')])
    assert.deepEqual(labels.map((x) => x.id), ['s', 't'])
    assert.deepEqual(others.map((x) => x.id), ['p', 'd', 'n', 'c'])
  })
})

describe('a new view', () => {
  it('takes the name of its type, with a number when the name is taken', () => {
    assert.equal(newViewName('Board', []), 'Board')
    assert.equal(newViewName('Board', [{ name: 'Board' }, { name: 'Board 2' }]), 'Board 3')
  })
})

describe('text pasted into an empty database', () => {
  const o = { korean: true, titleName: '제목', columnName: (n) => `열 ${n}`, fileName: 'x' }
  const read = async (text) => {
    const file = pastedSheet(text, o)
    return file && parseCsv(await file.text(), { delimiter: '\t' }).rows
  }
  it('a copied sheet keeps its column names and every cell', async () => {
    assert.deepEqual(await read('이름\t금액\t연락처\n포스터\t12,000\t+82 10\n"현수막"""\t9,900\t=1'), [['이름', '금액', '연락처'], ['포스터', '12,000', '+82 10'], ['현수막"', '9,900', '=1']])
  })
  it('column names alone make columns and no row', async () => {
    assert.deepEqual(await read('이름, 날짜, 금액'), [['이름', '날짜', '금액']])
  })
  it('nothing to read is no file', () => {
    assert.equal(pastedSheet('   ', o), null)
  })
})
