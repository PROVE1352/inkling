import { WORKSPACE_GROUP_DEPTH_MAX, groupTree, type WorkspaceGroupDTO } from '@inkling/shared'

// Where a group dragged through the organizer goes (docs/adr/3171-*). As in the page tree, the middle of a heading
// means "inside it" and the space between two parts means "between them"; how far the pointer went sideways picks the
// level there, where there is more than one. The keys walk the same places. Pure: the component gives the boxes.

export interface GroupDrop {
  parentId: string | null
  /** the groups of `parentId` as they would be, the dragged one among them */
  ids: string[]
  /** the space it goes to, counted without the dragged group and what is inside it */
  gap: number
  depth: number
  /** the part the space comes after; null = the workspaces without a group */
  after: string | null
  /** the heading the pointer is on, when it means "inside it" */
  into: string | null
  /** nothing would change */
  stays: boolean
}

/** One part of the list on the screen: its heading from `top` to `head`, its own workspaces down to `bottom`. */
export interface PartBox {
  id: string | null
  top: number
  head: number
  bottom: number
}

function around(groups: readonly WorkspaceGroupDTO[], id: string) {
  const tree = groupTree(groups)
  const home = tree.findIndex((g) => g.group.id === id)
  if (home < 0) return null
  const depth = tree[home].depth
  let end = home + 1
  while (end < tree.length && tree[end].depth > depth) end++
  const levels = Math.max(...tree.slice(home, end).map((g) => g.depth)) - depth
  const rest = [...tree.slice(0, home), ...tree.slice(end)].map((g) => ({ id: g.group.id, depth: g.depth }))
  /** the levels a space offers: from that of the group after it to one inside the group before it */
  const range = (gap: number): [number, number] | null => {
    const min = rest[gap]?.depth ?? 0
    const max = Math.min(gap > 0 ? rest[gap - 1].depth + 1 : 0, WORKSPACE_GROUP_DEPTH_MAX - 1 - levels)
    return gap < 0 || gap > rest.length || min > max ? null : [min, max]
  }
  return { rest, home, depth, range }
}
type Around = NonNullable<ReturnType<typeof around>>

function dropAt(a: Around, id: string, gap: number, wish: number): GroupDrop | null {
  const r = a.range(gap)
  if (!r) return null
  const depth = Math.min(r[1], Math.max(r[0], wish))
  let above = gap - 1
  while (above >= 0 && a.rest[above].depth >= depth) above--
  let end = above + 1
  while (end < a.rest.length && (above < 0 || a.rest[end].depth > a.rest[above].depth)) end++
  const siblings = a.rest.slice(above + 1, end).filter((g) => g.depth === depth)
  const before = a.rest.slice(above + 1, gap).filter((g) => g.depth === depth).length
  const ids = siblings.map((g) => g.id)
  ids.splice(before, 0, id)
  return {
    parentId: above < 0 ? null : a.rest[above].id,
    ids,
    gap,
    depth,
    after: gap > 0 ? a.rest[gap - 1].id : null,
    into: null,
    stays: gap === a.home && depth === a.depth,
  }
}

/** Where it is now: what the keys start from. */
export function groupHome(groups: readonly WorkspaceGroupDTO[], id: string): GroupDrop | null {
  const a = around(groups, id)
  return a && dropAt(a, id, a.home, a.depth)
}

/** ↑/↓: the next space it may go to, on the same level where that is possible. ←/→: a level out or in, in the same space. */
export function stepDrop(groups: readonly WorkspaceGroupDTO[], id: string, now: GroupDrop, key: 'up' | 'down' | 'out' | 'in'): GroupDrop {
  const a = around(groups, id)
  if (!a) return now
  if (key === 'out' || key === 'in') return dropAt(a, id, now.gap, now.depth + (key === 'in' ? 1 : -1)) ?? now
  const by = key === 'down' ? 1 : -1
  for (let gap = now.gap + by; gap >= 0 && gap <= a.rest.length; gap += by) {
    const drop = dropAt(a, id, gap, now.depth)
    if (drop) return drop
  }
  return now
}

/** The place under the pointer; `steps` = how many levels it went to the right (left: below 0) since it took the group. */
export function dropAtPointer(groups: readonly WorkspaceGroupDTO[], id: string, boxes: readonly PartBox[], y: number, steps: number): GroupDrop | null {
  const a = around(groups, id)
  if (!a) return null
  const at = new Map(boxes.map((b) => [b.id, b]))
  const parts = [at.get(null), ...a.rest.map((g) => at.get(g.id))]
  // on a heading: inside that group, after the ones already there
  for (const [i, b] of parts.entries()) {
    if (!b || i === 0) continue
    const h = b.head - b.top
    if (y < b.top + h * 0.3 || y > (b.bottom > b.head ? b.head : b.head - h * 0.25)) continue
    const depth = a.rest[i - 1].depth
    let end = i
    while (end < a.rest.length && a.rest[end].depth > depth) end++
    const drop = dropAt(a, id, end, depth + 1)
    if (drop && drop.depth === depth + 1) return { ...drop, into: b.id, stays: drop.stays }
  }
  // else the nearest space that has room for it
  let best: { gap: number; far: number } | null = null
  for (let gap = 0; gap < parts.length; gap++) {
    if (!a.range(gap)) continue
    const from = parts[gap]?.bottom ?? -Infinity
    const to = parts[gap + 1]?.top ?? Infinity
    const far = y < from ? from - y : y > to ? y - to : 0
    if (!best || far < best.far) best = { gap, far }
  }
  return best && dropAt(a, id, best.gap, a.depth + steps)
}
