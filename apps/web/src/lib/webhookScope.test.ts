import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventsForScope, scopeOfTarget, targetOfScope, WORKSPACE_SCOPE } from './webhookScope'

const target = { pageId: 'p', title: 'T', blockId: null, heading: null, missing: null, subtree: true }

test('a stored target opens as the scope it was saved from', () => {
  assert.deepEqual(scopeOfTarget(null), WORKSPACE_SCOPE)
  assert.deepEqual(targetOfScope(scopeOfTarget(target)), { pageId: 'p', subtree: true, blockId: null })
  assert.deepEqual(targetOfScope(scopeOfTarget({ ...target, subtree: false, blockId: 'b' })), { pageId: 'p', subtree: false, blockId: 'b' })
})

test('an unfinished choice says what is missing and never means the workspace', () => {
  assert.equal(targetOfScope(WORKSPACE_SCOPE), null)
  assert.equal(targetOfScope({ kind: 'page', pageId: null, blockId: null, subtree: false }), 'page')
  assert.equal(targetOfScope({ kind: 'section', pageId: 'p', blockId: null, subtree: false }), 'section')
  // a choice made before the kind was switched does not leak into the target
  assert.deepEqual(targetOfScope({ kind: 'page', pageId: 'p', blockId: 'b', subtree: false }), { pageId: 'p', subtree: false, blockId: null })
  assert.deepEqual(targetOfScope({ kind: 'section', pageId: 'p', blockId: 'b', subtree: true }), { pageId: 'p', subtree: false, blockId: 'b' })
})

test('events follow the scope', () => {
  assert.deepEqual(eventsForScope(['mention'], 'page'), ['mention', 'page_updated'])
  assert.deepEqual(eventsForScope(['mention', 'page_updated'], 'page'), ['mention', 'page_updated'])
  assert.deepEqual(eventsForScope(['mention', 'comment'], 'section'), ['page_updated'])
  assert.deepEqual(eventsForScope(['mention', 'page_updated'], 'workspace'), ['mention'])
  assert.deepEqual(eventsForScope(['page_updated'], 'workspace'), ['mention', 'comment'])
})
