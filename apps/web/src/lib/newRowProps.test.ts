// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { matchesViewFilter, viewFilterOf } from '@inkling/shared'
import { newRowPropsFor } from './newRowProps'

const fields = [
  { id: 'st', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do', color: 'gray' }, { id: 'done', name: 'Done', color: 'green' }] },
  { id: 'tg', name: 'Tags', type: 'multiSelect', options: [{ id: 'x', name: 'X', color: 'gray' }, { id: 'y', name: 'Y', color: 'gray' }] },
  { id: 'pr', name: 'Project', type: 'relation', relation: { targetPageId: 'p' } },
  { id: 'ok', name: 'OK', type: 'checkbox' },
  { id: 'nu', name: 'N', type: 'number' },
  { id: 'dt', name: 'Day', type: 'date' },
  { id: 'who', name: 'Who', type: 'person' },
  { id: 'at', name: 'Created', type: 'createdTime' },
  { id: 'fx', name: 'F', type: 'formula', formula: '1' },
]
const c = (fieldId, op, value, not) => ({ fieldId, op, ...(value !== undefined ? { value } : {}), ...(not ? { not } : {}) })
const props = (config, people = true) => newRowPropsFor(config, fields, { people })

describe('values of a new row in a filtered view', () => {
  it('makes a row the view shows', () => {
    const config = { filters: [c('st', 'eq', 'todo'), c('tg', 'contains', 'x'), c('tg', 'contains', 'y'), c('pr', 'contains', 'proj1'), c('ok', 'eq', false), c('nu', 'eq', 3), c('dt', 'eq', '2026-12-25'), c('who', 'eq', 'u1')] }
    const out = props(config)
    assert.deepEqual(out, { st: 'todo', tg: ['x', 'y'], pr: ['proj1'], ok: false, nu: 3, dt: '2026-12-25', who: 'u1' })
    assert.ok(matchesViewFilter(out, fields, viewFilterOf(config)))
  })
  it('leaves out what one value cannot satisfy or nobody may write', () => {
    assert.deepEqual(props({ filters: [c('st', 'ne', 'done'), c('dt', 'gt', '2026-01-01'), c('at', 'eq', '2026-12-25'), c('fx', 'eq', 1), c('nu', 'empty'), c('st', 'eq', 'gone')] }), {})
    assert.deepEqual(props({ filter: { mode: 'or', items: [c('st', 'eq', 'todo'), c('ok', 'eq', true)] } }), {})
    assert.deepEqual(props({ filter: { mode: 'and', items: [c('st', 'eq', 'todo', true), { mode: 'and', items: [c('ok', 'eq', true)] }] } }), {})
    assert.deepEqual(props({}), {})
  })
  it('keeps the first of two that exclude each other, and no people for a guest', () => {
    assert.deepEqual(props({ filters: [c('st', 'eq', 'todo'), c('st', 'eq', 'done')] }), { st: 'todo' })
    assert.deepEqual(props({ filters: [c('who', 'eq', 'u1'), c('st', 'eq', 'todo')] }, false), { st: 'todo' })
  })
})
