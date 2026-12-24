// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { recentPages } from './recentPages'

const page = (id: string, updatedAt: string, over = {}) => ({ id, updatedAt, kind: 'doc', deletedAt: null, ...over })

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
