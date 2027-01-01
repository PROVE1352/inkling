// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apart, newlyApart } from './askedNow'

const q = (...ids) => ids.map((threadId) => ({ threadId }))
const runs = (...lists) => lists.map((asked, i) => ({ id: `r${i}`, asked }))

test('a question no goal has, and one a goal still counts', () => {
  assert.deepEqual(apart(q('a', 'b'), runs(['a'], ['c'])), ['+b', '-c'])
  assert.deepEqual(apart(q('a', 'c'), runs(['a'], ['c'])), [])
})
test('the board is asked once for each difference, and not for what was there at first', () => {
  const seen = { ids: null }
  const look = (questions, r) => newlyApart(seen, apart(questions, r))
  assert.equal(look(q('elsewhere'), runs([])), false, 'the screen has just read both')
  assert.equal(look(q('elsewhere'), runs([])), false)
  assert.equal(look(q('elsewhere', 'new'), runs([])), true, 'a question came')
  assert.equal(look(q('elsewhere', 'new'), runs([])), false, 'the answer is on its way, or it is on no goal')
  assert.equal(look(q('elsewhere', 'new'), runs(['new'])), false)
  assert.equal(look(q('elsewhere'), runs(['new'])), true, 'it was answered')
  assert.equal(look(q('elsewhere'), runs([])), false)
})
