import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { NotificationDTO } from '@inkling/shared'
import { focusAfter, isDueToday, notificationPath, opensUnread, readByOpening, withoutCleared, withRead } from './notificationItems'

const item = (o: Partial<NotificationDTO>): NotificationDTO => ({
  id: 'n1',
  type: 'comment',
  pageId: 'p1',
  pageTitle: 'Plan',
  workspaceId: 'w2',
  workspaceName: null,
  actorName: 'Bob',
  read: false,
  createdAt: '2026-12-25T03:00:00.000Z',
  ...o,
})

describe('notificationPath', () => {
  it('opens comments, replies and mentions in comments at their thread', () => {
    for (const type of ['comment', 'comment_reply', 'comment_mention'] as const)
      assert.equal(notificationPath(item({ type, threadId: 't1' }), 'w1'), '/w/w2/p/p1?thread=t1')
  })
  it('opens body mentions, tasks and assignments at their block, else the page', () => {
    for (const type of ['doc_mention', 'reminder', 'task_assigned', 'page_update'] as const) {
      assert.equal(notificationPath(item({ type, blockId: 'b1' }), 'w1'), '/w/w2/p/p1?block=b1')
      assert.equal(notificationPath(item({ type }), 'w1'), '/w/w2/p/p1')
    }
  })
  it("uses the item's workspace, and the open one when it has none", () => {
    assert.equal(notificationPath(item({ workspaceId: null }), 'w1'), '/w/w1/p/p1')
    assert.equal(notificationPath(item({ type: 'workspace_added', pageId: null }), 'w1'), '/w/w2')
  })
  it('knows the ones that are not about a page', () => {
    assert.equal(notificationPath(item({ type: 'backup_failed', pageId: null, workspaceId: null }), 'w1'), '/w/w1/admin')
    assert.equal(notificationPath(item({ type: 'large_page' }), 'w1'), '/w/w2/p/p1?split=1')
    assert.equal(notificationPath(item({ type: 'workspace_deleted', pageId: null }), 'w1'), null)
  })
})

describe('withoutCleared', () => {
  const data = {
    notifications: [item({ id: 'new' }), item({ id: 'read', read: true }), item({ id: 'quiet', quiet: true })],
    unread: 7,
  }
  const left = (r: typeof data) => r.notifications.map((n) => n.id)

  it('takes single items away and lowers the badge only for unread ones', () => {
    const a = withoutCleared(data, [{ ids: ['new'] }])
    assert.deepEqual([left(a), a.unread], [['read', 'quiet'], 6])
    const b = withoutCleared(data, [{ ids: ['read'] }])
    assert.deepEqual([left(b), b.unread], [['new', 'quiet'], 7])
  })
  it('"clear read" keeps what is unread; quiet items count as read', () => {
    const r = withoutCleared(data, [{ read: true }])
    assert.deepEqual([left(r), r.unread], [['new'], 7])
  })
  it('gives the same object when nothing changes', () => {
    assert.equal(withoutCleared(data, []), data)
    assert.equal(withoutCleared(data, [{ ids: ['x'] }]), data)
  })
})

it('a due reminder is about today only on the day it was written', () => {
  const now = new Date(2026, 11, 25, 9)
  assert.equal(isDueToday(item({ createdAt: new Date(2026, 11, 25, 0, 5).toISOString() }), now), true)
  assert.equal(isDueToday(item({ createdAt: new Date(2026, 11, 24, 23, 55).toISOString() }), now), false)
})

it('after a clear the keyboard goes to the next item, else the one before', () => {
  assert.equal(focusAfter(['a', 'b', 'c'], 'b'), 'c')
  assert.equal(focusAfter(['a', 'b', 'c'], 'c'), 'b')
  assert.equal(focusAfter(['a'], 'a'), null)
})

describe('opening a page', () => {
  const list = [
    item({ id: 'c', type: 'comment_reply' }),
    item({ id: 'm', type: 'doc_mention' }),
    item({ id: 'other', type: 'doc_mention', pageId: 'p2' }),
    item({ id: 'old', type: 'reminder', read: true }),
    item({ id: 'quiet', type: 'page_update', quiet: true }),
  ]
  it('asks the server only when the page itself has something unread', () => {
    assert.equal(opensUnread(list, 'p1'), true)
    assert.equal(opensUnread(list.filter((n) => n.id !== 'm'), 'p1'), false)
    assert.equal(opensUnread(list, 'p3'), false)
  })
  it('reads its items, not its comments or other pages', () => {
    const r = withRead({ notifications: list, unread: 3 }, readByOpening('p1'))
    assert.deepEqual(r.notifications.filter((n) => !n.read).map((n) => n.id), ['c', 'other'])
    assert.equal(r.unread, 2)
  })
})
