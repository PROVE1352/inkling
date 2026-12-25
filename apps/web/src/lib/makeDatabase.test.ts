import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PageMetaDTO } from '@inkling/shared'
import { makeDatabase, rowChunks, RowsNotAdded, type MakeIo } from './makeDatabase'

const page = { id: 'p1', title: 'New' } as PageMetaDTO
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `r${i}`, props: { a: i } }))
/** A server that fails the n-th addRows call with the given error, and records every call. */
const fake = (fail: (n: number) => unknown, removeFails = false) => {
  const log: string[] = []
  const stored: string[] = []
  let n = 0
  const io: MakeIo = {
    createPage: async () => (log.push('create'), page),
    addRows: async (_id, part, key) => {
      const err = fail(++n)
      log.push(`${key}=${part.length}${err ? '!' : ''}`)
      if (err) throw err
      stored.push(...part.map((r) => r.title))
    },
    removePage: async (id) => {
      log.push(`remove ${id}`)
      if (removeFails) throw new TypeError('offline')
    },
    wait: async (ms) => void log.push(`wait ${ms}`),
  }
  return { io, log, stored }
}

describe('makeDatabase', () => {
  it('no rows: one request', async () => {
    const f = fake(() => null)
    assert.equal(await makeDatabase({ workspaceId: 'w', fields: [] }, [], f.io), page)
    assert.deepEqual(f.log, ['create'])
  })
  it('every row goes in, in order, 200 a request, each request with its own key', async () => {
    const f = fake(() => null)
    const seen: number[] = []
    await makeDatabase({ workspaceId: 'w' }, rows(450), f.io, (done) => seen.push(done))
    assert.deepEqual(f.log, ['create', 'start:0=200', 'start:1=200', 'start:2=50'])
    assert.deepEqual(f.stored, rows(450).map((r) => r.title))
    assert.deepEqual(seen, [0, 200, 400, 450])
  })
  it('a lost answer and a 429 are sent again under the same key; the wait is the one asked for', async () => {
    const f = fake((n) => (n === 1 ? new TypeError('offline') : n === 3 ? Object.assign(new Error('slow'), { status: 429, retryAfterMs: 7000 }) : null))
    await makeDatabase({ workspaceId: 'w' }, rows(201), f.io)
    assert.deepEqual(f.log, ['create', 'start:0=200!', 'wait 1000', 'start:0=200', 'start:1=1!', 'wait 7000', 'start:1=1'])
  })
  it('a refused row takes the page with it; a refusal is not repeated', async () => {
    const f = fake((n) => (n === 2 ? Object.assign(new Error('full'), { status: 403 }) : null))
    await assert.rejects(makeDatabase({ workspaceId: 'w' }, rows(300), f.io), (e: RowsNotAdded) => e instanceof RowsNotAdded && e.message === 'full' && e.left === null)
    assert.deepEqual(f.log, ['create', 'start:0=200', 'start:1=100!', 'remove p1'])
  })
  it('no connection for the removal either: says what is left', async () => {
    const f = fake(() => new TypeError('offline'), true)
    await assert.rejects(makeDatabase({ workspaceId: 'w' }, rows(1), f.io), (e: RowsNotAdded) => e.left === page)
    assert.equal(f.log.filter((l) => l === 'remove p1').length, 3)
  })
  it('a page that is refused adds nothing', async () => {
    const f = fake(() => null)
    f.io.createPage = async () => { throw new Error('no') }
    await assert.rejects(makeDatabase({ workspaceId: 'w' }, rows(1), f.io), /^Error: no$/)
    assert.deepEqual(f.log, [])
  })
  it('large rows are split by size', () => {
    const big = Array.from({ length: 5 }, (_, i) => ({ title: `${i}`, props: { a: 'x'.repeat(400) } }))
    assert.deepEqual(rowChunks(big, 1000).map((c) => c.length), [2, 2, 1])
    assert.deepEqual(rowChunks(big, 10).map((c) => c.length), [1, 1, 1, 1, 1])
  })
})
