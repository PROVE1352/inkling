// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rowPropertyFields, splitRowProperties } from './rowProperties'

const f = (id: string) => ({ id, name: id, type: 'text' })
const fields = ['a', 'b', 'c', 'd', 'e', 'g'].map(f)
const ids = (list) => list.map((x) => x.id)

test('row properties follow the first view with columns: its order, without its hidden ones', () => {
  const views = [
    { type: 'form', config: { hiddenFields: ['a'] } },
    { type: 'table', config: { columnOrder: ['c', 'a'], hiddenFields: ['b'] } },
    { type: 'list', config: { hiddenFields: ['c'] } },
  ]
  assert.deepEqual(ids(rowPropertyFields(fields, views)), ['c', 'a', 'd', 'e', 'g'])
})

test('row properties: every field when no view has columns', () => {
  assert.deepEqual(ids(rowPropertyFields(fields, [{ type: 'chart', config: {} }])), ids(fields))
  assert.deepEqual(ids(rowPropertyFields(fields, [])), ids(fields))
})

test('row properties: five first, the rest behind "show more"', () => {
  assert.deepEqual(ids(splitRowProperties(fields, false).shown), ['a', 'b', 'c', 'd', 'e'])
  assert.equal(splitRowProperties(fields, false).more, 1)
  assert.equal(splitRowProperties(fields, true).shown.length, 6)
  assert.equal(splitRowProperties(fields.slice(0, 5), false).more, 0)
})
