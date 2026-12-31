import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { OpenQuestionDTO } from '@inkling/shared'
import { waitingRows } from './openQuestions'

const q = (threadId: string, createdAt: string): OpenQuestionDTO => ({
  threadId,
  createdAt,
  pageId: 'p',
  pageTitle: 'Plan',
  blockId: 'b',
  text: 'Which?',
  options: ['28', '30'],
  client: 'Claude Code',
  ofOther: null,
})
const [a, b, c] = [q('a', '2026-12-25T01:00:00Z'), q('b', '2026-12-25T02:00:00Z'), q('c', '2026-12-25T03:00:00Z')]
const shown = (rows: ReturnType<typeof waitingRows>) => rows.map((r) => `${r.q.threadId}:${r.answered ? (r.answered.text ?? 'words') : '-'}`)

describe('questions on top of the Threads view', () => {
  it('an answered one keeps its place, before and after the list is read again', () => {
    const done = new Map([['b', { q: b, text: '30' }]])
    assert.deepEqual(shown(waitingRows([a, b, c], done)), ['a:-', 'b:30', 'c:-'])
    assert.deepEqual(shown(waitingRows([a, c], done)), ['a:-', 'b:30', 'c:-'])
  })
  it('in words, and with nothing waiting', () => {
    assert.deepEqual(shown(waitingRows([], new Map([['a', { q: a, text: null }]]))), ['a:words'])
    assert.deepEqual(waitingRows([], new Map()), [])
  })
})
