import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { lookupBlocks } from './blockLookup'

type N = Parameters<typeof lookupBlocks>[0]
const node = (name: string, attrs: Record<string, unknown>, kids: N[] = [], extra: Partial<N> = {}): N => ({
  type: { name },
  attrs,
  isText: false,
  inlineContent: false,
  childCount: kids.length,
  child: (i) => kids[i],
  ...extra,
})
const text = (s: string) => node('text', {}, [], { isText: true, text: s })
const para = (...kids: N[]) => node('paragraph', {}, kids, { inlineContent: true })
const block = (id: string, content: N, ...children: N[]) =>
  node('blockContainer', { id }, children.length ? [content, node('blockGroup', {}, children)] : [content])

const doc = node('doc', {}, [
  node('blockGroup', {}, [
    block('a', para(text('첫 문단 '), node('mention', { label: 'Bob' }))),
    block('b', para(text('부모')), block('c', para(text('자식')))),
    node('columnList', { id: 'cols' }, [node('column', { id: 'col' }, [block('d', para(text('칸 안')))])]),
    block('img', node('image', {})),
  ]),
])

describe('blocks of comment threads', () => {
  it('finds blocks at any depth with their own text', () => {
    assert.deepEqual([...lookupBlocks(doc, new Set(['a', 'b', 'c', 'd', 'img', 'cols']))], [
      ['a', '첫 문단 @Bob'],
      ['b', '부모'],
      ['c', '자식'],
      ['cols', ''],
      ['d', '칸 안'],
      ['img', ''],
    ])
  })
  it('a deleted block is not in the answer', () => {
    assert.deepEqual([...lookupBlocks(doc, new Set(['a', 'gone'])).keys()], ['a'])
    assert.equal(lookupBlocks(doc, new Set()).size, 0)
  })
})
