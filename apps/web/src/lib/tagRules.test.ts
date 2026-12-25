// The same table as apps/server/src/md/tagIndex.test.ts: every reader of a tag agrees (docs/adr/2802-*)
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseClipTags } from './clipQuery'
import { computeOutline } from './docOutline'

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
type Doc = Parameters<typeof computeOutline>[0]
const node = (name: string, children: unknown[], inlineContent = false) =>
  ({ type: { name }, attrs: {}, isText: false, marks: [], inlineContent, childCount: children.length, child: (i: number) => children[i] }) as unknown as Doc
const doc = (text: string) =>
  node('doc', [node('blockGroup', [node('blockContainer', [node('paragraph', [{ type: { name: 'text' }, attrs: {}, isText: true, text, marks: [], inlineContent: false, childCount: 0 }], true)])])])

describe('one rule for tags: page panel, clip form', () => {
  for (const [name, tag] of TAGS) {
    it(`#${name} is ${tag ? 'a tag' : 'a number'}`, () => {
      assert.deepEqual(computeOutline(doc(`a #${name}, b`)).tags, tag ? [name] : [])
      assert.deepEqual(parseClipTags(`#${name}`), tag ? { tags: [name], invalid: [] } : { tags: [], invalid: [`#${name}`] })
    })
  }
})
