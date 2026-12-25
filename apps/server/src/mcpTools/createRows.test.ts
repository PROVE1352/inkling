// create_rows: how problems and shared values are said (docs/adr/2643-*), ids made from a key. No database.
process.env.DATABASE_URL ||= 'postgres://nobody:nobody@127.0.0.1:1/none'
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

const { rowProblems, rowRanges, splitShared } = await import('./createRows')
const { keyRowIds } = await import('../rowKeys')

describe('create_rows text', () => {
  it('names rows as ranges and says each problem once', () => {
    assert.equal(rowRanges([3]), 'row 3')
    assert.equal(rowRanges([1, 2, 3, 7, 9, 10]), 'rows 1-3, 7, 9-10')
    const all = Array.from({ length: 200 }, (_, i) => ({ row: i + 1, message: 'no property "Stat"' }))
    assert.equal(rowProblems([...all, { row: 5, message: 'Due: expects YYYY-MM-DD' }]), 'rows 1-200: no property "Stat"\nrow 5: Due: expects YYYY-MM-DD')
    const many = rowProblems(Array.from({ length: 30 }, (_, i) => ({ row: i + 1, message: `m${i}` })))
    assert.equal(many.split('\n').length, 21)
    assert.match(many, /… 10 more problems$/)
  })
  it('a value every row shares is said once', () => {
    assert.deepEqual(splitShared([['S: Todo', 'ID: T-1'], ['S: Todo', 'ID: T-2']]), { shared: ['S: Todo'], own: [['ID: T-1'], ['ID: T-2']] })
    assert.deepEqual(splitShared([['S: Todo']]), { shared: [], own: [['S: Todo']] })
  })
})

describe('row ids made from a key', () => {
  const a = { userId: 'u', collectionId: 'c', key: 'k', content: { rows: [1] }, count: 3 }
  it('the same call gives the same valid ids; they differ early (short ids), other content differs only at the end', () => {
    const ids = keyRowIds(a)
    assert.deepEqual(keyRowIds(a), ids)
    assert.equal(new Set(ids.map((x) => x.slice(0, 8))).size, 3)
    for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
    const other = keyRowIds({ ...a, content: { rows: [2] } })
    assert.equal(other[0].slice(0, 28), ids[0].slice(0, 28))
    assert.notEqual(other[0], ids[0])
    for (const x of [{ userId: 'v' }, { collectionId: 'd' }, { key: 'l' }]) assert.notEqual(keyRowIds({ ...a, ...x })[0].slice(0, 18), ids[0].slice(0, 18))
  })
})
