// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The condition editor's pure half (docs/adr/2142-*, 2812-*): what is stored for what is shown.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { automationInputSchema, matchesViewFilter } from '@inkling/shared'
import { filterConditions, isIncomplete, tidyFilterTree, withShownValues } from './filterTree'

const fields = [
  { id: 'st', name: 'Status', type: 'select', options: [{ id: 'blocked', name: 'Blocked', color: 'red' }, { id: 'todo', name: 'To do', color: 'gray' }] },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'ok', name: 'Done', type: 'checkbox' },
]
const typeOf = (id) => fields.find((f) => f.id === id)?.type
const blocked = { fieldId: 'st', op: 'eq', value: 'blocked' }
const late = { fieldId: 'due', op: 'lt', value: '2026-12-25' }

describe('condition editor', () => {
  it('"blocked, or due before a day" is a rule the server takes and rows match either way', () => {
    const tree = tidyFilterTree({ mode: 'or', items: [blocked, late] })
    const rule = automationInputSchema.parse({ name: 'r', trigger: { type: 'rowAdded' }, condition: tree, actions: [{ type: 'notify', creator: true }] })
    assert.deepEqual(rule.condition, { mode: 'or', items: [blocked, late] })
    const hit = (props) => matchesViewFilter(props, fields, rule.condition)
    assert.deepEqual([hit({ st: 'blocked' }), hit({ st: 'todo', due: '2026-12-01' }), hit({ st: 'todo', due: '2027-01-01' })], [true, true, false])
  })
  it('one item left is "all" again, at the top and in a group', () => {
    assert.equal(tidyFilterTree({ mode: 'or', items: [blocked] }).mode, 'and')
    assert.equal(tidyFilterTree({ mode: 'or', items: [late, { mode: 'or', items: [blocked] }] }).items[1].mode, 'and')
    assert.equal(tidyFilterTree({ mode: 'or', items: [late, { mode: 'or', items: [blocked, late] }] }).items[1].mode, 'or')
  })
  it('a condition without a value is found inside groups too', () => {
    const tree = { mode: 'and', items: [blocked, { mode: 'or', items: [late, { fieldId: 'st', op: 'eq' }] }] }
    assert.equal(filterConditions(tree).length, 3)
    assert.deepEqual(filterConditions(tree).map(isIncomplete), [false, false, true])
    assert.equal(isIncomplete({ fieldId: 'st', op: 'empty' }), false)
  })
  it('an untouched checkbox is stored as the "unchecked" it shows; no conditions is no condition', () => {
    const tree = { mode: 'and', items: [{ fieldId: 'ok', op: 'eq' }, { mode: 'or', items: [{ fieldId: 'ok', op: 'eq', not: true }, blocked] }] }
    const out = withShownValues(tree, typeOf)
    assert.equal(out.items[0].value, false)
    assert.deepEqual(out.items[1].items[0], { fieldId: 'ok', op: 'eq', not: true, value: false })
    assert.equal(filterConditions(out).some(isIncomplete), false)
    assert.equal(withShownValues({ mode: 'and', items: [] }, typeOf), null)
    assert.equal(withShownValues(null, typeOf), null)
  })
})
