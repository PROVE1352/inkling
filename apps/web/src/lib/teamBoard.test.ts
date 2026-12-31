// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutOld } from './teamBoard'

const now = '2026-12-27T00:00:00Z'
const s = (id, createdAt, hidden = false) => ({ id, createdAt, hidden, client: 'Codex' })
const person = (userId, suggestions, over = {}) => ({ userId, name: userId, agents: [], claims: [], suggestions, ...over })
const board = (people, oldSuggestions) => ({ now, people, totals: { oldSuggestions } })

test('what has waited over two weeks is shown apart; what is on a page the reader cannot open stays', () => {
  const people = [person('ann', [s('new', '2026-12-20T00:00:00Z'), s('old', '2026-11-22T00:00:00Z'), s('unseen', '2026-11-22T00:00:00Z', true)])]
  assert.deepEqual(withoutOld(board(people, 1))[0].suggestions.map((x) => x.id), ['new', 'unseen'])
  assert.equal(people[0].suggestions.length, 3, 'the answer of the server is not changed')
})

test('a person of whom nothing else is left is not shown with an empty box', () => {
  const old = [s('old', '2026-11-22T00:00:00Z')]
  const people = [person('gone', old), person('connected', old, { agents: [{ client: 'Codex' }] })]
  assert.deepEqual(withoutOld(board(people, 2)).map((p) => p.userId), ['connected'])
})

test('with a server that does not count them they stay where they were', () => {
  const people = [person('ann', [s('old', '2026-11-22T00:00:00Z')])]
  assert.equal(withoutOld(board(people, undefined)), people)
})
