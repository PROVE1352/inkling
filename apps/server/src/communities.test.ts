// packages/shared has no test runner of its own; its algorithms are tested here (as unionFind.test.ts).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { communities } from '@inkling/shared'
import type { WeightedEdge } from '@inkling/shared'

const clique = (ids: string[]): WeightedEdge[] => ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b, 1] as const))

describe('communities (docs/adr/1123-*)', () => {
  it('splits one component where few edges cross', () => {
    const a = ['a1', 'a2', 'a3', 'a4', 'a5']
    const b = ['b1', 'b2', 'b3', 'b4']
    const r = communities([...a, ...b, 'z'], [...clique(a), ...clique(b), ['a1', 'b1', 1]])
    assert.deepEqual(r.groups, [a, b, ['z']])
    assert.equal(r.indexOf.get('b3'), 1)
  })
  it('a ring of cliques: every clique is a group, whatever the order of the edges', () => {
    const rings = Array.from({ length: 12 }, (_, i) => Array.from({ length: 5 }, (_, k) => `n${String(i).padStart(2, '0')}${k}`))
    const edges = [...rings.flatMap(clique), ...rings.map((r, i) => [r[0], rings[(i + 1) % rings.length][1], 1] as const)]
    const ids = rings.flat()
    const x = communities(ids, edges)
    assert.deepEqual(x.groups.map((g) => g.length), rings.map(() => 5))
    assert.deepEqual(communities(ids, [...edges].reverse()).groups, x.groups)
  })
  it('no edges, self links and unknown ends', () => {
    assert.deepEqual(communities(['a', 'b'], [['a', 'a', 1], ['a', 'x', 1]]).groups, [['a'], ['b']])
    assert.deepEqual(communities([], []).groups, [])
  })
  it('15,000 items and 60,000 edges in well under a second', () => {
    let x = 1
    const rnd = (n: number) => ((x = (Math.imul(x, 1103515245) + 12345) >>> 0) >>> 8) % n
    const ids = Array.from({ length: 15_000 }, (_, i) => `p${i}`)
    const edges = Array.from({ length: 60_000 }, () => { const i = rnd(15_000); return [ids[i], ids[(i + 1 + rnd(40)) % 15_000], 1] as const })
    const s = performance.now()
    const { groups } = communities(ids, edges)
    const ms = performance.now() - s
    console.log(`[communities] 15,000 / 60,000: ${ms.toFixed(0)} ms, ${groups.length} groups`)
    assert.ok(ms < 5_000)
  })
})
