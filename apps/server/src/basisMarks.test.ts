// The memory of what connections were given (docs/adr/3161-*) stays in its bounds, and forgets on the safe side.
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { forgetMarks, markSection, marksLimit, marksOf, marksSize, markWhole, missedText, ownEdits } from './basisMarks'
import type { Reader, Stands } from './basisMarks'
import { editsBy, indexingAs } from './context/attribution'

const limit = marksLimit.pageBytes
const reader = (n: number): Reader => ({ conn: `grant:${n}`, id: `u${n}`, via: 'Claude' })
const sections = (n: number): Stands[] => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, anchor: `s${i}`, path: `S${i}`, v: `v${i}` }))

describe('what connections were given, in memory', () => {
  afterEach(() => {
    forgetMarks()
    marksLimit.pageBytes = limit
  })

  it('one page has its own limit: who read it longest ago counts as having read something else, never as up to date', () => {
    marksLimit.pageBytes = 100_000
    const now = sections(100)
    for (let i = 0; i < 20; i++) markWhole(reader(i), 'p', now, 'x', 1)
    assert.ok(marksSize().bytes <= 100_000, `${marksSize().bytes}`)
    assert.ok(missedText(marksOf(reader(0), 'p')!, now, null).length > 0)
    assert.deepEqual(missedText(marksOf(reader(19), 'p')!, now, null), [])
    // alone more than the limit
    markWhole(reader(50), 'q', sections(5_000), 'x', 1)
    assert.ok(marksSize().bytes <= 200_000, `${marksSize().bytes}`)
    assert.ok(missedText(marksOf(reader(50), 'q')!, sections(5_000), null).length > 0)
  })

  it('all pages together stay in the limit', () => {
    for (let i = 0; i < 400; i++) markWhole(reader(1), `p${i}`, sections(1_000), 'x', 1)
    assert.ok(marksSize().bytes <= 32 * 1024 * 1024, `${marksSize().bytes}`)
    assert.ok(marksSize().pages < 400)
  })

  it('what the connection writes itself counts', async () => {
    marksLimit.pageBytes = 100_000
    markSection(reader(1), 'p', { id: 'b0', anchor: 's0', path: 'S0', v: 'v0' }, 1)
    const was = marksSize().bytes
    const state = (list: Stands[]) => list.map((s) => ({ anchor: s.anchor, headingPath: s.path, blockId: s.id, version: s.v }))
    const write = (before: Stands[], after: Stands[]) =>
      indexingAs('p', editsBy({ userId: 'u1', via: 'Claude' }), new Map(), async () => ownEdits({ pageId: 'p', before: state(before), after: state(after) }))
    await write(sections(1), sections(50))
    assert.ok(marksSize().bytes > was + 49 * 200, `${was} ${marksSize().bytes}`)
    assert.deepEqual(missedText(marksOf(reader(1), 'p')!, sections(50), null), [])
    await write(sections(50), sections(3_000))
    assert.ok(marksSize().bytes <= 100_000, `${marksSize().bytes}`)
    assert.ok(missedText(marksOf(reader(1), 'p')!, sections(3_000), null).length > 0)
  })
})
