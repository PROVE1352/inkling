import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { blockTargets, commentTarget, isKind, TURN_INTO } from './blockTargets'
import { SLASH_LAYOUT } from './slashLayout'
import { shortcutById } from './shortcuts/registry'

const ed = (selected: string[] | undefined, caret = 'c') => ({
  getSelection: () => (selected ? { blocks: selected.map((id) => ({ id })) } : undefined),
  getTextCursorPosition: () => ({ block: { id: caret } }),
})

describe('block handle menu targets', () => {
  it('the handle’s block alone, also when other blocks are selected', () => {
    assert.deepEqual(blockTargets(ed(undefined), 'x'), ['x'])
    assert.deepEqual(blockTargets(ed(['a', 'b']), 'x'), ['x'])
  })
  it('every selected block when the handle’s block is one of them', () => {
    assert.deepEqual(blockTargets(ed(['a', 'x', 'b']), 'x'), ['a', 'x', 'b'])
  })
  it('a comment goes to the first selected block, else the caret’s', () => {
    assert.equal(commentTarget(ed(['a', 'b'], 'b')), 'a')
    assert.equal(commentTarget(ed(undefined, 'c')), 'c')
  })
})

describe('Turn into', () => {
  it('uses commands and slash items that exist', () => {
    const items = SLASH_LAYOUT.flatMap((g) => g.keys as readonly string[])
    for (const k of TURN_INTO) {
      assert.ok(shortcutById(k.command), k.command)
      assert.ok(items.includes(k.item), k.item)
    }
  })
  it('marks one kind at most', () => {
    const marked = (block: Parameters<typeof isKind>[0]) => TURN_INTO.filter((k) => isKind(block, k)).map((k) => k.item)
    assert.deepEqual(marked({ type: 'paragraph', props: {} }), ['paragraph'])
    assert.deepEqual(marked({ type: 'heading', props: { level: 2, isToggleable: false } }), ['heading_2'])
    assert.deepEqual(marked({ type: 'heading', props: { level: 2, isToggleable: true } }), [])
    assert.deepEqual(marked({ type: 'heading', props: { level: 5 } }), [])
    assert.deepEqual(marked({ type: 'callout', props: {} }), [])
  })
})
