// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { endsAtRight, listColumns, LIST_GAP } from './listColumns'

const fields = [
  { id: 'st', name: '상태', type: 'select', options: [{ id: 'a', name: '할 일', color: 'gray' }, { id: 'b', name: '진행 중', color: 'red' }] },
  { id: 'who', name: '담당', type: 'person' },
  { id: 'due', name: '날짜', type: 'date' },
  { id: 'n', name: '숫자', type: 'number' },
  { id: 'ok', name: '확인', type: 'checkbox' },
  { id: 'memo', name: '메모', type: 'text' },
]
const rows = [
  { props: { st: 'a', due: '2026-12-18', n: 0, ok: true, memo: '짧은 메모' } },
  { props: { st: 'b', due: '2026-12-19', n: 15000, ok: false } },
  { props: {} },
]
const ids = (cols) => cols.map((c) => c.field.id)

it('one width per property for all rows, as wide as its widest value; an empty property takes no room', () => {
  const cols = listColumns(fields, rows, 900, () => '')
  assert.deepEqual(ids(cols), ['st', 'due', 'n', 'ok', 'memo'])
  const by = Object.fromEntries(cols.map((c) => [c.field.id, c.width]))
  assert.equal(by.due, 72)
  assert.equal(by.n, 36)
  assert.equal(by.ok, 16)
  assert.ok(by.st > 40 && by.st < 70)
})

it('properties without room are left out from the end, and the title keeps 40%', () => {
  const cols = listColumns(fields, rows, 360, () => '')
  assert.deepEqual(ids(cols), ['st', 'due', 'n'])
  assert.ok(cols.reduce((w, c) => w + c.width + LIST_GAP, 0) - LIST_GAP <= 360 * 0.6 - LIST_GAP)
})

it('the last property gets what room is left rather than none, when that is worth a column', () => {
  const long = [...rows, { props: { memo: '아주 긴 메모 '.repeat(9) } }]
  const cols = listColumns(fields, long, 580, () => '')
  assert.deepEqual(ids(cols), ['st', 'due', 'n', 'ok', 'memo'])
  assert.ok(cols[4].width >= 64 && cols[4].width < 176)
  assert.ok(cols.reduce((w, c) => w + c.width + LIST_GAP, 0) - LIST_GAP <= 580 * 0.6 - LIST_GAP)
})

it('a long value does not widen its column without end', () => {
  const cols = listColumns(fields, [{ props: { memo: '아주 긴 메모 '.repeat(40) } }], 900, () => '')
  assert.deepEqual(cols.map((c) => c.width), [176])
})

it('numbers line up at the right', () => {
  assert.equal(endsAtRight(fields[3]), true)
  assert.equal(endsAtRight(fields[2]), false)
  assert.equal(endsAtRight({ id: 'r', name: 'r', type: 'rollup', rollup: { fn: 'sum' } }), true)
  assert.equal(endsAtRight({ id: 'r', name: 'r', type: 'rollup', rollup: { fn: 'latest' } }), false)
})
