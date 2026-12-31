// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The list of pages is asked for by what changed (docs/adr/3155-*). The server's side: apps/server/src/pageListDelta.db.test.ts.
// Run: cd apps/server && npx tsx --test ../web/src/lib/pageListPoll.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import { readPageList } from './pageListPoll'

const KEY = ['pages', 'w']
const page = (id, title = id, updatedAt = '1') => ({ id, title, updatedAt })
const whole = { rev: 'r1', pages: [page('a'), page('b'), page('c')] }
const edit = (base = 'r1', more = {}) => ({ rev: 'r2', delta: { base, count: 3, rows: [page('b', 'b', '2')], at: {}, gone: [], ...more } })

/** A tab whose server answers in turn. */
function tab(...answers) {
  const qc = new QueryClient()
  const asked = []
  const ask = async (since) => {
    asked.push(since)
    const a = answers.shift()
    if (a instanceof Error) throw a
    assert.ok(a, 'asked once more than expected')
    return structuredClone(a)
  }
  const read = () => qc.fetchQuery({ queryKey: KEY, queryFn: () => readPageList(qc, KEY, ask), retry: false })
  return { qc, asked, read, get: () => qc.getQueryData(KEY) }
}

describe('asking for the list of pages (ADR 3155)', () => {
  it('whole once, then what changed; a page that did not change is the same object', async () => {
    const t = tab(whole, edit(), { rev: 'r3', delta: { base: 'r2', count: 3, rows: [page('n')], at: { n: 0 }, gone: ['c'] } })
    await t.read()
    const [a] = t.get()
    await t.read()
    assert.deepEqual(t.get().map((p) => p.updatedAt), ['1', '2', '1'])
    assert.equal(t.get()[0], a)
    await t.read()
    assert.deepEqual(t.get().map((p) => p.id), ['n', 'a', 'b'])
    assert.deepEqual(t.asked, ['0', 'r1', 'r2'])
    t.qc.clear()
  })

  it('nothing changed: the list on the screen stays the object it is', async () => {
    const t = tab(whole, { rev: 'r1', delta: { base: 'r1', count: 3, rows: [], at: {}, gone: [] } }, whole)
    await t.read()
    const had = t.get()
    await t.read()
    assert.equal(t.get(), had)
    await t.read()
    assert.equal(t.get(), had, 'also when all of it comes again')
    t.qc.clear()
  })

  it('a page moved here meanwhile, and the server said no: the changes go into its last answer, not into the screen', async () => {
    const t = tab(whole, edit())
    await t.read()
    t.qc.setQueryData(KEY, (old) => [page('only here'), ...old.map((p) => ({ ...p, title: 'moved' }))])
    await t.read()
    assert.deepEqual(t.get(), [page('a'), page('b', 'b', '2'), page('c')])
    t.qc.clear()
  })

  it('changes that do not fit: all of it is asked for', async () => {
    for (const bad of [edit('another'), edit('r1', { count: 4 }), edit('r1', { order: ['a', 'zz', 'b'] })]) {
      const t = tab(whole, bad, { rev: 'r9', pages: [page('z')] }, { rev: 'r9', delta: { base: 'r9', count: 1, rows: [], at: {}, gone: [] } })
      await t.read()
      await t.read()
      assert.deepEqual(t.get(), [page('z')])
      await t.read()
      assert.deepEqual(t.asked, ['0', 'r1', '0', 'r9'])
      t.qc.clear()
    }
  })

  it('a question that failed changes nothing: the next one goes on from the last answer', async () => {
    const t = tab(whole, new TypeError('no line'), edit())
    await t.read()
    await assert.rejects(t.read())
    await t.read()
    assert.deepEqual(t.asked, ['0', 'r1', 'r1'])
    assert.equal(t.get()[1].updatedAt, '2')
    t.qc.clear()
  })

  it('a server that does not know `since` answers as ever, also after one that did', async () => {
    const t = tab(whole, { pages: [page('a', 'A2')] }, { pages: [page('a', 'A3')] })
    for (let i = 0; i < 3; i++) await t.read()
    assert.deepEqual(t.get(), [page('a', 'A3')])
    assert.deepEqual(t.asked, ['0', 'r1', '0'])
    t.qc.clear()
  })

  it('a list the cache let go of is asked for whole', async () => {
    const t = tab(whole, whole)
    await t.read()
    t.qc.removeQueries({ queryKey: KEY })
    await t.read()
    assert.deepEqual(t.asked, ['0', '0'])
    t.qc.clear()
  })
})
