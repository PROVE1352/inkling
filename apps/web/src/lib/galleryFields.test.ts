// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { galleryCardFields } from './galleryFields'

const fields = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id, type: 'text' }))
const ids = (config) => galleryCardFields(fields, config).map((f) => f.id)

test('gallery cards: the first two shown properties until someone chooses', () => {
  assert.deepEqual(ids({}), ['a', 'b'])
  assert.deepEqual(ids({ columnOrder: ['d'], hiddenFields: ['a'] }), ['d', 'b'])
})

test('gallery cards: a choice is kept as it is, an empty one too; deleted properties drop out', () => {
  assert.deepEqual(ids({ cardFieldIds: ['c', 'gone', 'a'] }), ['c', 'a'])
  assert.deepEqual(ids({ cardFieldIds: [] }), [])
})
