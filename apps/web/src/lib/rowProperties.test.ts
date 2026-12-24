// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { patchRowDetail, revertRowDetail, rowDetailFrom } from './rowDetail'
import { rowPropertyFields, splitRowProperties } from './rowProperties'

const f = (id: string) => ({ id, name: id, type: 'text' })
const fields = ['a', 'b', 'c', 'd', 'e', 'g'].map(f)
const ids = (list) => list.map((x) => x.id)

const bundle = (views) => ({
  collection: { fields, views },
  rows: [{ id: 'r1', props: { a: 1, b: 2 } }, { id: 'r2', props: { a: 9 } }],
})

test('row properties follow the first view with columns: its order, without its hidden ones', () => {
  const views = [
    { type: 'form', config: { hiddenFields: ['a'] } },
    { type: 'table', config: { columnOrder: ['c', 'a'], hiddenFields: ['b'] } },
    { type: 'list', config: { hiddenFields: ['c'] } },
  ]
  const d = rowDetailFrom(bundle(views), 'r1')
  assert.deepEqual(d.row, { id: 'r1', props: { a: 1, b: 2 } })
  assert.deepEqual(ids(rowPropertyFields(d.fields, d.view)), ['c', 'a', 'd', 'e', 'g'])
})

test('a row that is not in the cached collection gives nothing to start from', () => {
  assert.equal(rowDetailFrom(bundle([]), 'gone'), undefined)
  assert.equal(rowDetailFrom(undefined, 'r1'), undefined)
})

test('an edit of the row is undone field by field, keeping a later one', () => {
  const d = rowDetailFrom(bundle([]), 'r1')
  const one = patchRowDetail(d, { a: 5, b: null })
  assert.deepEqual(one.detail.row.props, { a: 5 })
  const two = patchRowDetail(one.detail, { a: 6 })
  assert.deepEqual(revertRowDetail(two.detail, one.undo).row.props, { a: 6, b: 2 })
  assert.deepEqual(d.row.props, { a: 1, b: 2 }, 'the cached collection object is not changed')
})

test('row properties: every field when no view has columns', () => {
  assert.deepEqual(ids(rowPropertyFields(fields, rowDetailFrom(bundle([{ type: 'chart', config: {} }]), 'r1').view)), ids(fields))
  assert.deepEqual(ids(rowPropertyFields(fields, null)), ids(fields))
})

test('row properties: five first, the rest behind "show more"', () => {
  assert.deepEqual(ids(splitRowProperties(fields, false).shown), ['a', 'b', 'c', 'd', 'e'])
  assert.equal(splitRowProperties(fields, false).more, 1)
  assert.equal(splitRowProperties(fields, true).shown.length, 6)
  assert.equal(splitRowProperties(fields.slice(0, 5), false).more, 0)
})
