// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The note after a copy of a hidden page (docs/adr/2767-*).
// Run: cd apps/server && npx tsx --test ../web/src/lib/aiAsk.test.ts
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { sayHiddenFromAi } from './aiAsk'
import { getToasts } from './toast'

it('the note next to its button is read to the end: it wraps', () => {
  sayHiddenFromAi({} as never, 'w', ['p'])
  const [note] = getToasts()
  assert.ok(note.actionLabel)
  assert.equal(note.wrap, true)
})
