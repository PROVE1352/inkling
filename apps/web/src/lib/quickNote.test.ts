// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { hasNoteButton } from './quickNote'

it('the button of the quick note stands on lists and folders, never over a page, a canvas or settings (3043)', () => {
  const kinds = { f: 'folder', d: 'doc', c: 'collection', k: 'canvas' }
  const on = (path) => hasNoteButton(path, (id) => kinds[id])
  for (const p of ['/w/1', '/w/1/', '/w/1/due', '/w/1/later', '/w/1/activity', '/w/1/threads', '/w/1/shared', '/w/1/tags/idea', '/w/1/p/f']) assert.equal(on(p), true, p)
  for (const p of ['/w/1/p/d', '/w/1/p/c', '/w/1/p/k', '/w/1/p/unknown', '/w/1/graph', '/w/1/calendar', '/w/1/settings', '/w/1/admin']) assert.equal(on(p), false, p)
})
