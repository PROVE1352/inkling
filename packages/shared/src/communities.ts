/**
 * Groups of closely connected items (Louvain modularity, docs/adr/1123-*). Connected components
 * (unionFind.ts) answer "is there any way from a to b"; in a used workspace almost every linked page is
 * then in one component. Communities split such a component where few connections cross.
 *
 * Deterministic: items are visited in the given order and a tie keeps the smaller group number, so the
 * same input gives the same groups. O(passes x edges); plain arrays, no dependency. Used by the web graph.
 */

export type WeightedEdge = readonly [a: string, b: string, weight: number]

export interface Communities {
  /** Every item in exactly one group; largest group first, ties by the first item's position. */
  groups: string[][]
  /** Item -> index into `groups`. */
  indexOf: Map<string, number>
}

const MAX_PASSES = 12
const MAX_LEVELS = 8

export function communities(ids: readonly string[], edges: Iterable<WeightedEdge>, resolution = 1): Communities {
  const at = new Map(ids.map((id, i) => [id, i]))
  let n = ids.length
  // adjacency of the current level: neighbour -> weight (both directions), self loops kept apart
  let adj: Map<number, number>[] = Array.from({ length: n }, () => new Map())
  let loops = new Float64Array(n)
  let total = 0
  for (const [a, b, w] of edges) {
    const i = at.get(a)
    const j = at.get(b)
    if (i === undefined || j === undefined || i === j || !(w > 0)) continue
    adj[i].set(j, (adj[i].get(j) ?? 0) + w)
    adj[j].set(i, (adj[j].get(i) ?? 0) + w)
    total += w
  }
  // item -> node of the current level
  const node = Array.from({ length: n }, (_, i) => i)
  if (total > 0) {
    for (let level = 0; level < MAX_LEVELS; level++) {
      const { of, moved } = localMoves(adj, loops, total, resolution)
      if (!moved) break
      // renumber the groups by first appearance and collapse each into one node
      const names = new Map<number, number>()
      for (const g of of) if (!names.has(g)) names.set(g, names.size)
      const m = names.size
      const nextAdj: Map<number, number>[] = Array.from({ length: m }, () => new Map())
      const nextLoops = new Float64Array(m)
      for (let i = 0; i < n; i++) {
        const gi = names.get(of[i])!
        nextLoops[gi] += loops[i]
        for (const [j, w] of adj[i]) {
          const gj = names.get(of[j])!
          if (gi === gj) nextLoops[gi] += w / 2
          else nextAdj[gi].set(gj, (nextAdj[gi].get(gj) ?? 0) + w)
        }
      }
      for (let k = 0; k < node.length; k++) node[k] = names.get(of[node[k]])!
      if (m === n) break
      adj = nextAdj
      loops = nextLoops
      n = m
    }
  }
  const byNode = new Map<number, string[]>()
  ids.forEach((id, k) => {
    const list = byNode.get(node[k])
    if (list) list.push(id)
    else byNode.set(node[k], [id])
  })
  const groups = [...byNode.values()].sort((a, b) => b.length - a.length || at.get(a[0])! - at.get(b[0])!)
  const indexOf = new Map<string, number>()
  groups.forEach((g, i) => g.forEach((id) => indexOf.set(id, i)))
  return { groups, indexOf }
}

/** One level: move each node to the neighbouring group with the largest modularity gain until none moves. */
function localMoves(adj: Map<number, number>[], loops: Float64Array, total: number, resolution: number): { of: Int32Array; moved: boolean } {
  const n = adj.length
  const of = Int32Array.from({ length: n }, (_, i) => i)
  const degree = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let d = 2 * loops[i]
    for (const w of adj[i].values()) d += w
    degree[i] = d
  }
  const inGroup = Float64Array.from(degree)
  const m2 = 2 * total
  let moved = false
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let changes = 0
    for (let i = 0; i < n; i++) {
      if (adj[i].size === 0) continue
      const own = of[i]
      const to = new Map<number, number>()
      for (const [j, w] of adj[i]) to.set(of[j], (to.get(of[j]) ?? 0) + w)
      inGroup[own] -= degree[i]
      let best = own
      let bestGain = (to.get(own) ?? 0) - (resolution * degree[i] * inGroup[own]) / m2
      for (const [g, w] of to) {
        const gain = w - (resolution * degree[i] * inGroup[g]) / m2
        if (gain > bestGain + 1e-9 || (gain > bestGain - 1e-9 && g < best && best !== own)) {
          best = g
          bestGain = gain
        }
      }
      inGroup[best] += degree[i]
      if (best !== own) {
        of[i] = best
        changes++
        moved = true
      }
    }
    if (changes === 0) break
  }
  return { of, moved }
}
