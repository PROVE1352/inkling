// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readOnlyByLock } from './editLock'

const at = (over) => readOnlyByLock({ lock: undefined, asked: false, underLock: false, scope: undefined, ...over })

test('a page that is locked while it is open does not blink read-only for whoever may still write', () => {
  assert.equal(at({ scope: 'read-write' }), false)
  assert.equal(at({ scope: 'read-write', underLock: true, asked: true }), false, 'the answer is on its way')
  assert.equal(at({ scope: 'read-write', underLock: true, lock: { canEdit: true } }), false)
})

test('whoever may not write reads: by the connection at once, or by the answer', () => {
  assert.equal(at({ scope: 'readonly' }), true)
  assert.equal(at({ scope: 'readonly', lock: { canEdit: true } }), true)
  assert.equal(at({ scope: 'read-write', lock: { canEdit: false } }), true)
})

test('a page that opens under a lock is read-only until somebody has answered', () => {
  assert.equal(at({ underLock: true, asked: true }), true)
  assert.equal(at({ underLock: true, asked: false }), false, 'the question failed: as before')
  assert.equal(at({}), false)
})
