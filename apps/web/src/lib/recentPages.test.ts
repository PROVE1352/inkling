// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { recentEntries, recentPages } from './recentPages'

const page = (id: string, updatedAt: string, over = {}) => ({ id, updatedAt, kind: 'doc', deletedAt: null, sortOrder: 0, ...over })

describe('recentPages', () => {
  const pages = [
    page('old', '2026-12-01T00:00:00Z'),
    page('trashed', '2026-12-24T00:00:00Z', { deletedAt: '2026-12-24T01:00:00Z' }),
    page('new', '2026-12-23T00:00:00Z'),
    page('folder', '2026-12-22T00:00:00Z', { kind: 'folder' }),
  ]
  it('newest first, nothing from the trash, at most `max`', () => {
    assert.deepEqual(recentPages(pages, 10).map((p) => p.id), ['new', 'folder', 'old'])
    assert.deepEqual(recentPages(pages, 1).map((p) => p.id), ['new'])
  })
  it('folders can be left out, and the list it was given keeps its order', () => {
    assert.deepEqual(recentPages(pages, 10, true).map((p) => p.id), ['new', 'old'])
    assert.equal(pages[0].id, 'old')
  })
  it('nothing loaded yet: an empty list', () => assert.deepEqual(recentPages(undefined, 5), []))
})

describe('recentEntries', () => {
  const at = (min: number) => `2026-12-24T10:${String(min).padStart(2, '0')}:00.000Z`
  const db = page('db', at(1), { kind: 'collection' })
  const row = (id: string, min: number) => page(id, at(min), { parentId: 'db' })
  const say = (pages: unknown[], max = 8) => recentEntries(pages as never, max).map((e) => [e.page.id, e.head.id, e.rows.map((r) => r.id).join(' ')])

  it('seven rows one after the other are the database, once, with the newest first', () => {
    const rows = Array.from({ length: 7 }, (_, i) => row(`r${i}`, 20 + i))
    assert.deepEqual(say([page('a', at(10)), db, ...rows, page('b', at(40))]), [['b', 'b', ''], ['db', 'r6', 'r6 r5 r4 r3 r2 r1 r0'], ['a', 'a', '']])
  })
  it('rows that came together stand in the order of the database', () => {
    assert.deepEqual(say([db, { ...row('a', 9), sortOrder: 2 }, { ...row('b', 9), sortOrder: 1 }]), [['db', 'b', 'b a']])
  })
  it('the database itself joins its rows, and is there once; a single row further down is a page', () => {
    assert.deepEqual(say([{ ...db, updatedAt: at(30) }, row('r1', 29), page('a', at(28)), row('r2', 27), row('r3', 26), page('b', at(25)), row('r4', 24)]), [['db', 'db', 'r1'], ['a', 'a', ''], ['b', 'b', ''], ['r4', 'r4', '']])
  })
  it('a row on its own is a page; so is one whose database is not in the list', () => {
    assert.deepEqual(say([db, page('a', at(5)), row('r1', 9)]), [['r1', 'r1', ''], ['a', 'a', ''], ['db', 'db', '']])
    assert.deepEqual(say([row('r1', 9), row('r2', 8)]), [['r1', 'r1', ''], ['r2', 'r2', '']])
  })
  it('at most `max` lines, and the last one is whole; no folders, nothing from the trash', () => {
    const pages = [page('a', at(50)), row('r1', 40), row('r2', 39), row('r3', 38), db, page('f', at(60), { kind: 'folder' }), page('x', at(61), { deletedAt: at(62) })]
    assert.deepEqual(say(pages, 2), [['a', 'a', ''], ['db', 'r1', 'r1 r2 r3']])
    assert.deepEqual(recentEntries(undefined, 3), [])
  })
})
