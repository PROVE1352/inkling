// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Which pages a moved or removed line leaves behind (docs/adr/2767-*).
// Run: cd apps/server && npx tsx --test ../web/src/lib/aiLevel.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PageAiMark, PageMetaDTO } from '@inkling/shared'
import { cutsOpened, effectiveAi, leftBehind, limitedPages, sectionPages } from './aiLevel'

const none: PageAiMark = { level: 'none', format: 'free' }
const read: PageAiMark = { level: 'read', format: 'free' }
const p = (id: string, x: Partial<PageMetaDTO> = {}) => ({ id, parentId: null, scope: 'shared', ...x }) as PageMetaDTO
const ids = (l: PageMetaDTO[]) => l.map((x) => x.id)

describe('AI levels in the page list', () => {
  const list = [p('a'), p('b', { dividerBefore: true, aiSection: none, ai: none }), p('c', { ai: none }), p('d', { ai: read }), p('e', { dividerBefore: true })]

  it('a section ends at the next line', () => assert.deepEqual(ids(sectionPages(list, 'b')), ['b', 'c', 'd']))

  it('a removed line leaves the pages that had its level, not one with a level of its own', () => {
    const now = [p('a'), p('b', { ai: none }), ...list.slice(2)]
    assert.deepEqual(ids(leftBehind(sectionPages(list, 'b'), now, none)), ['b', 'c'])
  })

  it('pages that come under a line with the same level are not asked about', () => {
    const now = [p('a', { dividerBefore: true, aiSection: none, ai: none }), p('b', { ai: none }), ...list.slice(2)]
    assert.deepEqual(leftBehind(sectionPages(list, 'b'), now, none), [])
    const other = [p('a', { dividerBefore: true, aiSection: read, ai: read }), p('b', { ai: none }), ...list.slice(2)]
    assert.deepEqual(ids(leftBehind(sectionPages(list, 'b'), other, none)), ['b', 'c'])
  })

  it('a line moved down leaves the pages it passed', () => {
    const now = list.map((x) => ({ ...x, dividerBefore: x.id === 'c' || x.id === 'e', aiSection: x.id === 'c' ? none : undefined }))
    assert.deepEqual(ids(leftBehind(sectionPages(list, 'b'), now, none)), ['b'])
  })

  it('a hidden page above hides everything below, else every limit on the way counts', () => {
    const tree = [p('x', { ai: none }), p('y', { parentId: 'x', ai: read }), p('z', { parentId: 'y' }), p('q', { ai: read }), p('r', { parentId: 'q' }), p('s')]
    const by = new Map(tree.map((x) => [x.id, x]))
    assert.equal(effectiveAi(by, 'z').level, 'none')
    assert.equal(effectiveAi(by, 'r').level, 'read')
    assert.deepEqual(limitedPages(tree, ['z', 'r', 's']), ['z', 'r'])
    const suggest: PageAiMark = { level: 'suggest', format: 'free' }
    const more = [p('q', { ai: read }), p('t', { parentId: 'q', ai: suggest }), p('u', { parentId: 'q', ai: { ...suggest, opens: true } }), p('v', { parentId: 'u' }), p('n', { ai: none }), p('w', { parentId: 'n', ai: { ...suggest, opens: true } })]
    const at = (id: string) => effectiveAi(new Map(more.map((x) => [x.id, x])), id).level
    assert.deepEqual(['t', 'u', 'v', 'w'].map(at), ['read', 'suggest', 'suggest', 'none'])
  })
})

describe('a new line in a section an admin opened', () => {
  const list = [p('a'), p('b', { dividerBefore: true, aiSection: { level: 'edit', format: 'free', opens: true } }), p('c'), p('d', { dividerBefore: true }), p('e')]
  it('is told apart from any other', () => {
    assert.deepEqual(list.filter((x) => cutsOpened(list, x.id)).map((x) => x.id), ['c'])
  })
})
