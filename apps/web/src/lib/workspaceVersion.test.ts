// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { pagesVersion } from './workspaceVersion'

it('a query is asked again after an edit and after a move, not after a mere reorder (docs/adr/2782-*)', () => {
  const p = (id, parentId = null, updatedAt = '2026-01-01T00:00:00.000Z') => ({ id, parentId, updatedAt })
  const base = pagesVersion([p('a'), p('b'), p('f')])
  assert.equal(pagesVersion([p('f'), p('b'), p('a')]), base)
  assert.notEqual(pagesVersion([p('a'), p('b', 'f'), p('f')]), base, 'moved into a folder, same edit time')
  assert.notEqual(pagesVersion([p('a', 'f'), p('b'), p('f')]), pagesVersion([p('a'), p('b', 'f'), p('f')]))
  assert.notEqual(pagesVersion([p('a', null, '2026-01-02T00:00:00.000Z'), p('b'), p('f')]), base)
})
