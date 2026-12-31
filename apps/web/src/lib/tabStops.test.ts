// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { nextStop } from './tabStops'

globalThis.Node ??= { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 }
const el = (at) => ({ at, contains: (o) => o.at === at, compareDocumentPosition: (o) => (o.at > at ? 4 : o.at < at ? 2 : 0) })
const box = { ...el(0), contains: (o) => o.at < 90 }
const [a, b, c] = [el(1), el(3), el(5)]

it('Tab goes round the dialog, from wherever the focus is', () => {
  const next = (from, back = false) => nextStop([a, b, c], box, from, back)
  assert.deepEqual([next(a), next(b), next(c)], [b, c, a])
  assert.deepEqual([next(a, true), next(b, true), next(c, true)], [c, a, b])
  // the box itself, nothing, or something outside: the first one, or the last
  for (const from of [box, null, el(99)]) assert.deepEqual([next(from), next(from, true)], [a, c])
  // between two stops: an option focused by its list's own arrow keys
  assert.deepEqual([next(el(4)), next(el(4), true)], [c, b])
  assert.equal(nextStop([], box, box, false), null)
})
