// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { toAnswer } from './aiRequests'

const r = (id, pageId, canDecide) => ({ id, pageId, canDecide })

describe('AI access requests that wait for this person', () => {
  const all = [r('1', 'a', false), r('2', 'a', true), r('3', 'b', true)]
  it('none for who cannot answer, and none before anything is known', () => {
    assert.deepEqual(toAnswer([r('1', 'a', false)]), [])
    assert.deepEqual(toAnswer(undefined), [])
  })
  it('of the workspace, or of one page', () => {
    assert.deepEqual(toAnswer(all).map((x) => x.id), ['2', '3'])
    assert.deepEqual(toAnswer(all, 'a').map((x) => x.id), ['2'])
    assert.deepEqual(toAnswer(all, 'c'), [])
  })
})
