// Run: cd apps/server && npx tsx --test src/md/tagIndex.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { clipRequestSchema, tryParseQuery } from '@inkling/shared'
import { blocksToTagText, extractTags } from './tagIndex'

const text = (t: string, styles: Record<string, unknown> = {}) => ({ type: 'text', text: t, styles })

describe('tag extraction', () => {
  it('ignores #rrggbb inside code blocks and inline code spans', () => {
    const blocks = [
      { type: 'paragraph', content: [text('Brand color '), text('#1e66f5', { code: true }), text(' #design')] },
      { type: 'codeBlock', props: { language: 'css' }, content: [text('.a { color: #ff0000; } #notatag')] },
      { type: 'codeBlock', props: { language: 'dataview' }, content: [text('LIST FROM #project')] },
      {
        type: 'paragraph',
        content: [text('see '), text('#abcdef', { code: true, bold: true })],
        children: [{ type: 'bulletListItem', content: [text('nested #roadmap')] }],
      },
      {
        type: 'table',
        content: { type: 'tableContent', rows: [{ cells: [[text('#cell')], [text('#c0ffee', { code: true })]] }] },
      },
    ]
    assert.deepEqual(extractTags(blocksToTagText(blocks as unknown as Parameters<typeof blocksToTagText>[0])), ['design', 'roadmap', 'cell'])
  })
})

// The same table as apps/web/src/lib/tagRules.test.ts: every reader of a tag agrees (docs/adr/2802-*)
const TAGS: [string, boolean][] = [
  ['191919', false],
  ['0', false],
  ['2026', false],
  ['1a2b3c', true],
  ['y2026', true],
  ['2026/12', true],
  ['2026-plan', true],
  ['2026년', true],
  ['_1', true],
  ['design', true],
  ['설계/화면', true],
]
describe('one rule for tags: index, query blocks, clipper', () => {
  for (const [name, tag] of TAGS) {
    it(`#${name} is ${tag ? 'a tag' : 'a number'}`, () => {
      assert.deepEqual(extractTags(`a #${name}, b`), tag ? [name] : [])
      assert.equal(tryParseQuery(`LIST FROM #${name}`).ok, tag)
      assert.equal(clipRequestSchema.safeParse({ workspaceId: '24d40807-57ab-4b13-86c9-5f8c1828b1dc', tags: [`#${name}`] }).success, tag)
    })
  }
  it('several in one line', () => {
    assert.deepEqual(extractTags('#191919 #ink #12 #3d\n#404 page#x'), ['ink', '3d'])
  })
})
