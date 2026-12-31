// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { claimLeft, workerName } from './rowClaim'
import { agentsOfPerson } from './teamBoard'

test('a claim ends by the clock of the reader, not when the server is asked again', () => {
  const c = { ended: false, expiresAt: '2026-12-25T10:10:00Z' }
  assert.deepEqual(claimLeft(c, Date.parse('2026-12-25T10:02:00Z')), { ended: false, minutes: 8 })
  assert.deepEqual(claimLeft(c, Date.parse('2026-12-25T10:09:50Z')), { ended: false, minutes: 1 })
  assert.equal(claimLeft(c, Date.parse('2026-12-25T10:10:00Z')).ended, true)
  assert.equal(claimLeft({ ...c, ended: true }, 0).ended, true)
})

test('the name of a worker, and of a worker of a task the server knows', () => {
  assert.equal(workerName('design-1', false), 'design-1')
  assert.equal(workerName('TASK-12/2', true), 'TASK-12 · 2')
  assert.equal(workerName('TASK-12/2', false), 'TASK-12/2')
  assert.equal(workerName(undefined, true), '')
})

const did = (client, over = {}) => ({ client, connections: [`token:${client}`], edits: 0, created: 0, suggestions: 0, reverted: 0, recentPages: [], lastAt: null, ...over })
const claim = (client, agent, pageId, over = {}) => ({ client, agent, pageId, expiresAt: '2026-12-25T10:10:00Z', ...over })

test('a person: AIs with work in hand first, each with its own rows by worker, the idle ones by name only', () => {
  const p = {
    agents: [did('Idle'), did('Edited', { edits: 2 }), did('Conductor'), did('Flagged')],
    claims: [claim('Conductor', 'w10', 'a'), claim('Conductor', 'w1', 'd', { ended: true }), claim('Conductor', 'w2', 'b'), claim('Conductor', undefined, 'c'), claim('Gone', 'w', 'e')],
    suggestions: [{ client: 'Edited', id: 's' }],
  }
  const { busy, resting } = agentsOfPerson(p, { 'token:Flagged': { until: '' } })
  assert.deepEqual(busy.map((a) => a.client), ['Conductor', 'Gone', 'Edited', 'Flagged'])
  assert.deepEqual(busy[0].claims.map((c) => c.pageId), ['b', 'a', 'c', 'd'])
  assert.equal(busy[2].suggestions.length, 1)
  assert.deepEqual(resting, ['Idle'])
  // nothing is lost between the board of the server and this one
  assert.equal(busy.flatMap((a) => a.claims).length, p.claims.length)
})
