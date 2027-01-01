// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { needTitle, nextStop, questionsByRun, runNeed, sortRuns, spreadOf, stopKey, waitingStops, withLooked } from './teamRuns'

const run = (id, over = {}) => ({ id, asked: [], blocked: 0, questions: 0, stopped: 0, done: false, connection: `grant:${id}`, lastAt: '2026-12-27T01:00:00Z', shown: [], ...over })

test('what asks me, then what stands still, then what goes on, then what is closed', () => {
  const held = { 'grant:flagged': { until: '' } }
  const runs = [
    run('closed', { done: true, asked: ['x'], blocked: 2 }),
    run('quiet'),
    run('newer', { lastAt: '2026-12-27T02:00:00Z' }),
    run('stopped', { stopped: 1 }),
    run('flagged'),
    run('blocked', { blocked: 1, lastAt: '2026-12-27T03:00:00Z' }),
    run('mine', { asked: ['q'], questions: 1, blocked: 1, lastAt: '2026-12-26T00:00:00Z' }),
  ]
  assert.deepEqual(sortRuns(runs, held).map((r) => r.id), ['mine', 'blocked', 'stopped', 'flagged', 'newer', 'quiet', 'closed'])
  assert.deepEqual(runs.map((r) => runNeed(r, held)), [null, null, null, 'stopped', 'held', 'blocked', 'asked'])
})

test('the line names the task it waits for, not the goal again', () => {
  const r = run('g', { blocked: 1, shown: [{ id: 'g', title: 'Goal', state: 'blocked' }] })
  assert.equal(needTitle(r, 'blocked'), '')
  r.shown = [{ id: 'a', title: 'A', state: 'doing', claim: { ended: true } }, { id: 'b', title: 'B', state: 'blocked' }]
  assert.deepEqual([needTitle(r, 'blocked'), needTitle(r, 'stopped'), needTitle(r, null)], ['B', 'A', ''])
})

test('a blocked task that got its answer is not why the goal waits', () => {
  const r = run('g', { blocked: 1, answered: 1, shown: [{ id: 'a', title: 'A', state: 'blocked', answered: true }, { id: 'b', title: 'B', state: 'blocked' }] })
  assert.equal(needTitle(r, 'blocked'), 'B')
  assert.equal(runNeed({ ...r, blocked: 0 }, undefined), null)
})

test('the card of the goals is as wide as the longest order in it', () => {
  const chain = (n) => ({ flow: Array.from({ length: n }, (_, i) => ({ id: `${i}`, after: i ? [`${i - 1}`] : [] })) })
  assert.equal(spreadOf([{}]), 0)
  assert.ok(spreadOf([chain(2)]) < 720 && spreadOf([chain(4)]) > 720)
  assert.equal(spreadOf([chain(2), chain(5), {}]), spreadOf([chain(5)]))
})

test('a result I have not looked at stands before what goes on, and keeps its place while I am here', () => {
  const fresh = run('fresh', { done: true, unseen: true, lastAt: '2026-12-26T00:00:00Z' })
  const runs = [run('going'), run('closed', { done: true }), fresh, run('blocked', { blocked: 1 })]
  assert.deepEqual(sortRuns(runs, undefined).map((r) => r.id), ['blocked', 'fresh', 'going', 'closed'])
  const looked = new Map([['fresh', fresh]])
  // the server says it is seen now, and a moment later (closed before today) says nothing of it
  const seen = runs.map((r) => (r.id === 'fresh' ? { ...r, unseen: undefined } : r))
  const gone = runs.filter((r) => r.id !== 'fresh')
  for (const list of [seen, gone]) assert.deepEqual(sortRuns(withLooked(list, looked), undefined, looked).map((r) => r.id), ['blocked', 'fresh', 'going', 'closed'])
})

test('next goes from questions to my stuck runs to new results, each once a round', () => {
  const me = { userId: 'me' }
  const runs = [
    run('result', { ...me, done: true, unseen: true }),
    run('stuck', { ...me, blocked: 1 }),
    run('theirs', { userId: 'bob', blocked: 1 }),
    run('others', { ...me, questions: 1 }),
    run('asks', { userId: 'bob', asked: ['q1'], questions: 1 }),
    run('answered', { ...me, asked: ['old'], questions: 1 }),
    run('going', me),
  ]
  const qs = [{ threadId: 'q1' }, { threadId: 'q2' }]
  const stops = (looked = new Map()) => waitingStops(runs, qs, undefined, 'me', looked)
  assert.deepEqual(stops().map(stopKey), ['asks', 'q2', 'stuck', 'result'])
  const been = new Set()
  assert.deepEqual([1, 2, 3, 4, 5].map(() => stopKey(nextStop(stops(), been))), ['asks', 'q2', 'stuck', 'result', 'asks'])
  // a result I opened does not come again; the round goes on where it was
  const looked = new Map([['result', runs[0]]])
  assert.deepEqual([1, 2, 3].map(() => stopKey(nextStop(stops(looked), been))), ['q2', 'stuck', 'asks'])
  assert.equal(nextStop([], been), undefined)
})

test('every question to me is somewhere, once', () => {
  const qs = ['1', '2', '3'].map((threadId) => ({ threadId }))
  const { of, rest } = questionsByRun(qs, [run('g', { asked: ['2', 'gone'] })])
  assert.deepEqual([...of].map(([k, v]) => [k, v.map((q) => q.threadId)]), [['g', ['2']]])
  assert.deepEqual(rest.map((q) => q.threadId), ['1', '3'])
})
