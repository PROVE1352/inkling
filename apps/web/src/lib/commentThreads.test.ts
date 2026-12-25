import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { CommentDTO, ThreadSummaryDTO } from '@inkling/shared'
import { buildThreads, lastComment, threadRows } from './commentThreads'

const c = (id: string, threadId: string, at: number): CommentDTO => ({
  id,
  threadId,
  pageId: 'p',
  blockId: `b-${threadId}`,
  author: { id: 'u', name: 'U' },
  body: id,
  resolved: false,
  createdAt: new Date(at).toISOString(),
  viaClient: null,
})
const row = (threadId: string, at: number, newReplies = 1): ThreadSummaryDTO => ({
  threadId,
  pageId: 'p',
  workspaceId: 'w',
  pageTitle: threadId,
  blockId: 'b',
  anchorGone: false,
  resolved: false,
  rootAuthor: null,
  rootExcerpt: '',
  newReplies,
  replies: 1,
  lastReply: null,
  lastActivityAt: new Date(at).toISOString(),
  lastReadAt: new Date(0).toISOString(),
})
const ids = (rows: ThreadSummaryDTO[]) => rows.map((r) => `${r.threadId}:${r.newReplies}`)

describe('comment threads', () => {
  it('groups replies in order under their first comment, newest thread first', () => {
    const t = buildThreads([c('r2', 't1', 30), c('t1', 't1', 10), c('t2', 't2', 20), c('r1', 't1', 15)])
    assert.deepEqual(t.map((x) => [x.root.id, x.replies.map((r) => r.id)]), [['t2', []], ['t1', ['r1', 'r2']]])
    assert.deepEqual(t.map((x) => lastComment(x).id), ['t2', 'r2'])
  })

  it('an opened thread keeps its place after it is read, and after a reply of mine', () => {
    const [a, b, d] = [row('a', 30), row('b', 20), row('d', 10)]
    const opened = new Map([['b', b]])
    assert.deepEqual(ids(threadRows([a, b, d], opened)), ['a:1', 'b:1', 'd:1'])
    // read: the list of new replies no longer has it
    assert.deepEqual(ids(threadRows([a, d], opened)), ['a:1', 'b:0', 'd:1'])
    // answered, with "show all" on: the server lists it first
    assert.deepEqual(ids(threadRows([row('b', 40, 0), a, d], opened)), ['a:1', 'b:0', 'd:1'])
    // someone else's new thread goes on top
    assert.deepEqual(ids(threadRows([row('e', 50), a, d], opened)), ['e:1', 'a:1', 'b:0', 'd:1'])
  })

  it('shows what the server says now about an opened thread that left the list', () => {
    const opened = new Map([['b', row('b', 20)]])
    const [r] = threadRows([], opened, [{ ...row('b', 25, 0), anchorGone: true, resolved: true }])
    assert.deepEqual([r.anchorGone, r.resolved, r.newReplies], [true, true, 0])
  })
})
