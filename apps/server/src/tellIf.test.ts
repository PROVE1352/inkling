// What an agent wants to hear of (docs/adr/3224-*): the words for it, and when a value has moved far enough.
// Run: cd apps/server && npx tsx --test src/tellIf.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CollectionField } from '@inkling/shared'
import { baseOf, movedEnough, parseTellIf } from './tellIf'

const fields = [
  ['amount', 'Amount', 'number'],
  ['q1', 'Budget 2026', 'number'],
  ['state', 'State', 'select'],
  ['note', 'A; B', 'text'],
  ['who', 'Owner', 'person'],
  ['sum', 'Total', 'rollup'],
  ['x1', 'Twice', 'text'],
  ['x2', 'twice', 'text'],
].map(([id, name, type]) => ({ id, name, type }) as CollectionField)
const parse = (s: string) => parseTellIf(s, fields)

describe('tellIf', () => {
  it('a part, an amount, or any change; a name that ends in a number', () => {
    assert.deepEqual(parse('Amount 10%; state'), [{ field: 'amount', percent: 10 }, { field: 'state' }])
    assert.deepEqual(parse(' "amount" 2.5 ;'), [{ field: 'amount', by: 2.5 }])
    assert.deepEqual(parse('Budget 2026'), [{ field: 'q1' }])
    assert.deepEqual(parse('Budget 2026 5 %; #x1'), [{ field: 'q1', percent: 5 }, { field: 'x1' }])
  })

  it('one part that is not understood, and none is', () => {
    for (const s of ['', ';', 'Nobody', 'Amount; Nobody', 'State 10%', 'Amount 0', 'Amount 0%', 'Amount -5', 'Amount ten', 'Owner', 'Total', 'Twice', 'Amount; Amount 5', '%', '10%']) assert.equal(parse(s), null, s)
  })

  it('far enough: from what it knows, up or down, and exactly so', () => {
    const [part] = parse('Amount 10%')!
    const [by] = parse('Amount 0.3')!
    const moved = (r: typeof part, a: unknown, b: unknown) => movedEnough(r, baseOf(r, a, ''), b, '')
    assert.deepEqual([109, 110, 91, 90, -100].map((b) => moved(part, 100, b)), [false, true, false, true, true])
    assert.deepEqual([moved(by, 0.1, 0.4), moved(by, 0.1, 0.39), moved(by, 1, 1)], [true, false, false])
    // nothing to take a part of: any change is one
    assert.deepEqual([moved(part, 0, 0), moved(part, 0, 0.01), moved(part, null, 5), moved(part, 5, null), moved(part, null, '')], [false, true, true, true, false])
    const [any] = parse('State')!
    assert.deepEqual([movedEnough(any, 'a', null, 'a'), movedEnough(any, 'a', null, 'b')], [false, true])
  })
})
