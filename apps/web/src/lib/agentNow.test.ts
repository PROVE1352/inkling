import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isNow, NOW_MS, nowText } from './agentNow'

describe('where an agent wrote a moment ago (docs/adr/3182-*)', () => {
  it('for a minute, also with a clock that is a little off, then not any more', () => {
    const now = Date.parse('2026-12-31T12:00:00Z')
    const at = (ms: number) => new Date(now - ms).toISOString()
    assert.deepEqual([0, NOW_MS - 1, -5_000].map((ms) => isNow(at(ms), now)), [true, true, true])
    assert.deepEqual([NOW_MS, 10 * NOW_MS, -2 * NOW_MS].map((ms) => isNow(at(ms), now)), [false, false, false])
    assert.equal(isNow('nonsense', now), false)
  })
  it('says whose agent it is, and only as far as the reader was told', () => {
    assert.match(nowText({ client: 'Claude Code', own: true }), /Claude Code, /)
    assert.match(nowText({ client: 'Claude Code', person: 'Ann' }), /Ann.*Claude Code, /)
    for (const e of [{}, { client: 'Claude Code' }, { person: 'Ann' }]) assert.doesNotMatch(nowText(e), /Claude Code|Ann/)
  })
})
