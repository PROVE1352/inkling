import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { clearCommentDrafts, loadCommentDraft, saveCommentDraft } from './commentDrafts'

const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), size: () => m.size }
}
const d = (text: string) => ({ text, mentions: [['u1', 'Bob']] as [string, string][], agents: [] })

describe('comment drafts', () => {
  it('keeps one draft per place with the people picked in it', () => {
    const s = memory()
    saveCommentDraft('me:t1', d('@Bob hello'), s)
    saveCommentDraft('me:t2', d('other'), s)
    assert.deepEqual(loadCommentDraft('me:t1', s), d('@Bob hello'))
    assert.equal(loadCommentDraft('you:t1', s), null)
  })
  it('an emptied or sent draft is gone, and the key with the last one', () => {
    const s = memory()
    saveCommentDraft('a', d('x'), s)
    saveCommentDraft('a', d(''), s)
    assert.equal(loadCommentDraft('a', s), null)
    assert.equal(s.size(), 0)
  })
  it('keeps the 30 newest', () => {
    const s = memory()
    for (let i = 0; i < 40; i++) saveCommentDraft(`k${i}`, d(String(i)), s)
    saveCommentDraft('k15', d('again'), s)
    saveCommentDraft('k40', d('40'), s)
    assert.equal(loadCommentDraft('k9', s), null)
    assert.equal(loadCommentDraft('k15', s)?.text, 'again')
    assert.equal(loadCommentDraft('k40', s)?.text, '40')
  })
  it('broken storage, a prototype name or no storage read as no draft', () => {
    const s = memory()
    s.setItem('inkling:comment-drafts', '[1')
    assert.equal(loadCommentDraft('a', s), null)
    assert.equal(loadCommentDraft('constructor', memory()), null)
    assert.equal(loadCommentDraft('a', null), null)
    saveCommentDraft('a', d('x'), null)
    clearCommentDrafts(s)
    assert.equal(s.size(), 0)
  })
})
