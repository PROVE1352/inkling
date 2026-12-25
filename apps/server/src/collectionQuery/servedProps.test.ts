// What a connection sends back of a view it was shown in part, and how much work the values of many rows are (docs/adr/2905-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CollectionField, ViewConfig } from '@inkling/shared'
import { definedConfig, keepUnseen, serveProps } from './servedProps'

const fields: CollectionField[] = [{ id: 'a', name: 'A', type: 'text' }, { id: 'b', name: 'B', type: 'text' }]
const has = (fieldId: string, value = 'x') => ({ fieldId, op: 'contains' as const, value })
const sent = (stored: ViewConfig, change: (c: ViewConfig) => ViewConfig = (c) => c) => keepUnseen(stored, change(structuredClone(definedConfig(stored, fields))), fields)

describe('keepUnseen', () => {
  const tree: ViewConfig = {
    filter: { mode: 'or', items: [has('gone1'), has('a'), { mode: 'and', not: true, items: [has('gone2'), has('b')] }, { mode: 'and', items: [has('gone3')] }, has('gone4')] },
    form: { fields: [{ fieldId: 'gone1', description: 'q' }, { fieldId: 'title' }, { fieldId: 'gone2' }, { fieldId: 'a' }] },
  }
  const flat: ViewConfig = { filters: [has('gone1'), has('a'), has('gone2')] }

  it('a view sent back as it was read is stored as it was', () => {
    for (const stored of [tree, flat, { ...flat, filter: tree.filter }]) assert.deepEqual(sent(stored), stored)
  })

  it('what the connection changed is changed, the rest stays', () => {
    const edited = sent(tree, (c) => ({ ...c, filter: { mode: 'and', items: [has('b', 'new')] }, form: { fields: [{ fieldId: 'b' }] } }))
    assert.deepEqual(edited.filter, { mode: 'and', items: [has('gone1'), { mode: 'and', not: true, items: [has('gone2')] }, { mode: 'and', items: [has('gone3')] }, has('gone4'), has('b', 'new')] })
    assert.deepEqual(edited.form!.fields.map((q) => q.fieldId), ['gone1', 'gone2', 'b'])
    assert.deepEqual(sent(flat, () => ({ zoom: 'day' })), { zoom: 'day', filters: [has('gone1'), has('gone2')] })
  })

  it('a list that becomes a tree, and a tree that becomes a list, still pick rows by what was sent', () => {
    assert.deepEqual(sent(flat, () => ({ filters: [], filter: { mode: 'or', items: [has('b')] } })), { filters: [], filter: { mode: 'or', items: [has('gone1'), has('gone2'), has('b')] } })
    const listed = sent({ filter: { mode: 'or', items: [has('gone1'), has('a')] } }, () => ({ filters: [has('b')] }))
    assert.deepEqual(listed, { filters: [], filter: { mode: 'and', items: [has('gone1'), has('b')] } })
  })

  it('a full list wins over what was not shown', () => {
    const ten = Array.from({ length: 10 }, (_, i) => has('a', `${i}`))
    assert.deepEqual(sent(flat, () => ({ filters: ten })), { filters: ten })
  })
})

describe('serveProps', () => {
  it('reads the property list once, not once for every row', () => {
    let reads = 0
    const counted = fields.map((f) => ({ ...f, get id() { reads++; return f.id } }))
    const rows: { props?: Record<string, unknown> }[] = Array.from({ length: 1000 }, () => ({ props: { a: 1, gone: 2 } }))
    rows.push({ props: { b: 1 } }, {})
    serveProps(counted, rows, 'guest')
    assert.ok(reads <= fields.length, `${reads} reads`)
    assert.deepEqual([rows[0].props, rows[1000].props, rows[1001].props], [{ a: 1 }, { b: 1 }, {}])
  })
})
