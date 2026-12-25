// Three-way merge of a property list (docs/adr/2720-*): what two edits of one list give together.
// Run: cd apps/server && node ../../scripts/run-tests.mjs --test-name-pattern=mergeFields
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CollectionField, SelectOption } from '@inkling/shared'
import { mergeFields } from './fieldsMerge'

const text = (id: string, name = id): CollectionField => ({ id, name, type: 'text' })
const opt = (id: string, name = id, color: SelectOption['color'] = 'gray'): SelectOption => ({ id, name, color })
const sel = (id: string, options: SelectOption[], name = id): CollectionField => ({ id, name, type: 'select', options })
const merged = (b: CollectionField[], m: CollectionField[], t: CollectionField[]) => {
  const r = mergeFields(b, m, t)
  assert.ok('fields' in r, JSON.stringify(r))
  return r.fields
}
const conflicts = (b: CollectionField[], m: CollectionField[], t: CollectionField[]) => {
  const r = mergeFields(b, m, t)
  assert.ok('conflicts' in r, JSON.stringify(r))
  return r.conflicts
}
const ids = (fs: CollectionField[]) => fs.map((f) => f.id).join(' ')

describe('mergeFields', () => {
  const B = [text('a'), text('b'), text('c')]

  it('one side alone changed: that side as it is', () => {
    const changed = [text('c'), text('a', 'A'), text('n')]
    assert.deepEqual(merged(B, changed, B), changed)
    assert.deepEqual(merged(B, B, changed), changed)
    assert.deepEqual(merged(B, changed, changed), changed)
  })

  it('additions, renames and removals of both sides', () => {
    assert.deepEqual(merged(B, [text('a', 'A'), text('b'), text('c'), text('m')], [text('a'), text('c'), text('t')]), [text('a', 'A'), text('c'), text('t'), text('m')])
  })

  it('order: mine when I moved something, else theirs; new ones keep their place', () => {
    assert.equal(ids(merged(B, [text('a'), text('m'), text('b'), text('c')], [text('c'), text('b'), text('a')])), 'c m b a')
    assert.equal(ids(merged(B, [text('c'), text('a'), text('b')], [text('a'), text('t'), text('b'), text('c')])), 'c a t b')
    assert.equal(ids(merged(B, [text('c'), text('b'), text('a')], [text('b'), text('a'), text('c')])), 'c b a')
    assert.equal(ids(merged([], [text('m1'), text('m2')], [text('t1'), text('t2')])), 't1 t2 m1 m2')
  })

  it('the same change on both sides is no conflict, a different one is', () => {
    const renamed = (n: string) => [text('a', n), text('b'), text('c')]
    assert.deepEqual(merged(B, renamed('X'), renamed('X')), renamed('X'))
    assert.deepEqual(conflicts(B, renamed('X'), renamed('Y')), [{ id: 'a', name: 'Y', current: text('a', 'Y') }])
    assert.deepEqual(merged(B, [text('b'), text('c')], [text('b'), text('c')]), [text('b'), text('c')])
    assert.deepEqual(conflicts(B, [text('b'), text('c')], renamed('Y')), [{ id: 'a', name: 'Y', current: text('a', 'Y') }])
    assert.deepEqual(conflicts(B, renamed('X'), [text('b'), text('c')]), [{ id: 'a', name: 'X', current: null }])
  })

  it('a rename and another setting of one property go together', () => {
    const b = [sel('s', [opt('1')])]
    assert.deepEqual(merged(b, [sel('s', [opt('1')], 'Stage')], [sel('s', [opt('1'), opt('2')])]), [sel('s', [opt('1'), opt('2')], 'Stage')])
    assert.deepEqual(merged([text('a')], [text('a', 'Cost')], [{ id: 'a', name: 'a', type: 'number' }]), [{ id: 'a', name: 'Cost', type: 'number' }])
  })

  it('options one by one', () => {
    const b = [sel('s', [opt('1'), opt('2'), opt('3')])]
    assert.deepEqual(
      merged(b, [sel('s', [opt('1', 'one'), opt('2'), opt('m')])], [sel('s', [opt('1', '1', 'red'), opt('2'), opt('3'), opt('t')])]),
      [sel('s', [opt('1', 'one', 'red'), opt('2'), opt('t'), opt('m')])],
    )
    assert.equal(conflicts(b, [sel('s', [opt('1', 'x'), opt('2'), opt('3')])], [sel('s', [opt('1', 'y'), opt('2'), opt('3')])]).length, 1)
    assert.equal(conflicts(b, [sel('s', [opt('2'), opt('3')])], [sel('s', [opt('1', 'y'), opt('2'), opt('3')])]).length, 1)
  })

  it('a type change against work on the options or another type is a conflict', () => {
    const b = [sel('s', [opt('1')])]
    const more = [sel('s', [opt('1'), opt('2')])]
    assert.equal(conflicts(b, [text('s')], more).length, 1)
    assert.equal(conflicts(b, more, [text('s')]).length, 1)
    assert.equal(conflicts([text('a')], [{ id: 'a', name: 'a', type: 'number' }], [{ id: 'a', name: 'a', type: 'date' }]).length, 1)
    assert.deepEqual(merged(b, [{ ...b[0], type: 'multiSelect' }], more), [{ ...more[0], type: 'multiSelect' }])
  })

  it('spelling is no change: absent flags, empty settings, key order, options left on a text property', () => {
    const rel = (relation: CollectionField['relation']): CollectionField => ({ id: 'r', name: 'r', type: 'relation', relation })
    const target = '00000000-0000-4000-8000-000000000001'
    const paired = [rel({ targetPageId: target, twoWay: true, pairFieldId: 'p' })]
    assert.deepEqual(merged([rel({ targetPageId: target })], [rel({ subItems: false, twoWay: false, targetPageId: target })], paired), paired)
    const uid = (uniqueId?: { prefix?: string }): CollectionField => ({ id: 'u', name: 'u', type: 'uniqueId', ...(uniqueId ? { uniqueId } : {}) })
    assert.deepEqual(merged([uid()], [uid({})], [uid({ prefix: 'T' })]), [uid({ prefix: 'T' })])
    assert.deepEqual(merged([text('a')], [{ ...text('a'), options: [] }], [text('a', 'A')]), [text('a', 'A')])
  })

  it('all conflicts are named at once', () => {
    const r = conflicts(B, [text('a', '1'), text('b', '1'), text('c')], [text('a', '2'), text('b', '2'), text('c', '2')])
    assert.deepEqual(r.map((c) => c.id), ['a', 'b'])
  })
})
