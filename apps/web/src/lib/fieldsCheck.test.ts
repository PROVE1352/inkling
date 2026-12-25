import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { CollectionField } from '@inkling/shared'
import { fieldsToCheck } from './fieldsCheck'

const o = (id: string) => ({ id, name: id, color: 'gray' as const })
const F: CollectionField[] = [
  { id: 't', name: 'T', type: 'text' },
  { id: 's', name: 'S', type: 'select', options: [o('a'), o('b')] },
]

it('asks only about properties whose cells a save would touch', () => {
  assert.deepEqual(fieldsToCheck(F, F), [])
  assert.deepEqual(fieldsToCheck(F, [{ ...F[1], name: 'Renamed', options: [{ ...o('b'), name: 'B' }, o('a'), o('c')] }]), [], 'renamed, reordered, added, a property removed')
  assert.deepEqual(fieldsToCheck(F, [{ ...F[0], type: 'number' }, F[1], { id: 'n', name: 'N', type: 'date' }]), [{ id: 't', type: 'number' }])
  assert.deepEqual(fieldsToCheck(F, [{ ...F[1], options: [o('a')] }]), [{ id: 's', type: 'select', options: [o('a')] }])
})
