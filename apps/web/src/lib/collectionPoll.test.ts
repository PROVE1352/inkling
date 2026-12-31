// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The rows of an open database are asked for by what changed (docs/adr/3118-*): with the app's own query and a server that is
// a function. The server's side, and that both sides fit together: apps/server/src/collectionDelta.db.test.ts.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import { collectionQuery, qk } from '../api'

const row = (id, title, props = {}) => ({ id, title, props })
const def = { pageId: 'c', fields: [], views: [] }
const realFetch = globalThis.fetch
afterEach(() => (globalThis.fetch = realFetch))

/** Answers in turn; notes what was asked. */
function server(...answers) {
  const asked = []
  globalThis.fetch = async (url, init) => {
    asked.push({ since: new URL(url, 'http://x').searchParams.get('since'), etag: init.headers?.['If-None-Match'] })
    const a = answers.shift()
    assert.ok(a, 'asked once more than expected')
    return a === 304 ? new Response(null, { status: 304 }) : Response.json(a.body, { headers: { etag: a.etag } })
  }
  return asked
}
const whole = { etag: 'e1', body: { collection: def, rows: [row('a', 'A'), row('b', 'B'), row('d', 'D')], refs: {}, rev: 'r1' } }
const change = (base, more = {}) => ({
  etag: 'e2',
  body: { collection: def, rev: 'r2', delta: { base, count: 3, rows: [row('b', 'B2'), row('c', 'C')], at: { c: 1 }, gone: ['d'], refs: {}, refsGone: [], ...more } },
})
const read = (qc) => qc.fetchQuery({ ...collectionQuery(qc, 'c'), retry: false })
const titles = (qc) => qc.getQueryData(qk.collection('c')).rows.map((r) => r.title)

describe('polling a database (ADR 3118)', () => {
  it('asks for everything once, then for what changed; what did not change is the same object', async () => {
    const qc = new QueryClient()
    const asked = server(whole, change('r1'), 304)
    await read(qc)
    const a = qc.getQueryData(qk.collection('c')).rows[0]
    assert.ok(!('rev' in qc.getQueryData(qk.collection('c'))))
    await read(qc)
    assert.deepEqual(titles(qc), ['A', 'C', 'B2'])
    assert.equal(qc.getQueryData(qk.collection('c')).rows[0], a)
    const now = qc.getQueryData(qk.collection('c'))
    await read(qc)
    assert.equal(qc.getQueryData(qk.collection('c')), now, 'a 304 changes nothing')
    assert.deepEqual(asked, [{ since: '0', etag: undefined }, { since: 'r1', etag: 'e1' }, { since: 'r2', etag: 'e2' }])
    qc.clear()
  })

  it('a cell edited here meanwhile: the changes go into the server’s last answer, not into what is on the screen', async () => {
    const qc = new QueryClient()
    const asked = server(whole, change('r1'))
    await read(qc)
    qc.setQueryData(qk.collection('c'), (old) => ({ ...old, rows: old.rows.map((r) => (r.id === 'a' ? row('a', 'edited, then refused') : r)) }))
    await read(qc)
    assert.deepEqual(titles(qc), ['A', 'C', 'B2'], 'as the server has it')
    assert.deepEqual(asked[1], { since: 'r1', etag: undefined })
    qc.clear()
  })

  it('changes that do not fit are thrown away and everything is asked for', async () => {
    for (const bad of [change('another'), change('r1', { count: 4 }), change('r1', { order: ['a', 'zz', 'b'] })]) {
      const qc = new QueryClient()
      const asked = server(whole, bad, whole)
      await read(qc)
      await read(qc)
      assert.deepEqual(titles(qc), ['A', 'B', 'D'])
      assert.deepEqual(asked.map((x) => x.since), ['0', 'r1', '0'])
      qc.clear()
    }
  })

  it('a server that knows nothing of it answers as ever', async () => {
    const qc = new QueryClient()
    const { rev: _rev, ...old } = whole.body
    const asked = server({ etag: 'e1', body: old }, { etag: 'e2', body: { ...old, rows: [row('a', 'A3')] } })
    await read(qc)
    await read(qc)
    assert.deepEqual(titles(qc), ['A3'])
    assert.deepEqual(asked.map((x) => x.since), ['0', '0'])
    qc.clear()
  })

  it('what was removed from the cache is asked for whole again', async () => {
    const qc = new QueryClient()
    const asked = server(whole, whole)
    await read(qc)
    qc.removeQueries({ queryKey: qk.collection('c') })
    await read(qc)
    assert.deepEqual(asked.map((x) => x.since), ['0', '0'])
    qc.clear()
  })
})
