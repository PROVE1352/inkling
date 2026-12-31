/**
 * Where the cards of a flow stand (docs/adr/3174-*). Pure: which card comes after which goes in, places and lines come out.
 *
 * A card stands one stage right of the last card before it. Lines that pass a stage take a place of their own there, so they run between the
 * cards and not over them. Within a stage the order is the one with the fewest crossings that some sweeps find, and
 * each card stands as near as it can to the middle of what it is joined to. Groups that nothing joins stand under each other.
 */
export interface FlowItem {
  id: string
  after: readonly string[]
  /** Its own height, where cards differ. */
  h?: number
}

export interface FlowLine {
  from: string
  to: string
  /** Stages it passes between the two cards: where, and at which height. */
  via: { x: number; y: number }[]
}

export interface FlowPlan {
  places: Map<string, { x: number; y: number; h: number; stage: number }>
  lines: FlowLine[]
  /** Ids by stage, from the top. */
  stages: string[][]
  /** Joined to nothing, in the order given. */
  loose: string[]
  width: number
  height: number
}

export interface FlowSize {
  w: number
  /** Of a card that says nothing else. */
  h: number
  /** Between stages, where the lines are. */
  gapX: number
  gapY: number
}

export const FLOW_SIZE: FlowSize = { w: 216, h: 58, gapX: 48, gapY: 12 }

/** Room for a line that passes a stage. */
const PASS_H = 12
const GROUP_GAP = 28
const SWEEPS = 10

interface Node {
  id: string | null
  stage: number
  h: number
  up: Node[]
  down: Node[]
  at: number
  y: number
}

/** What leads to this card and what follows from it, itself in both. */
export function flowPath(items: readonly FlowItem[], id: string): { up: Set<string>; down: Set<string> } {
  const walk = (dir: Map<string, readonly string[]>) => {
    const out = new Set([id])
    const todo = [id]
    for (let x = todo.pop(); x !== undefined; x = todo.pop())
      for (const y of dir.get(x) ?? [])
        if (!out.has(y)) {
          out.add(y)
          todo.push(y)
        }
    return out
  }
  return { up: walk(before(items)), down: walk(next(items)) }
}

const before = (items: readonly FlowItem[]): Map<string, readonly string[]> => new Map(items.map((i) => [i.id, i.after]))
function next(items: readonly FlowItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const i of items) for (const a of i.after) out.set(a, [...(out.get(a) ?? []), i.id])
  return out
}

/** `to` after `from` would close a loop: `from` comes, over others perhaps, after `to`. */
export function closesLoop(items: readonly FlowItem[], from: string, to: string): boolean {
  if (from === to) return true
  const dir = before(items)
  const seen = new Set<string>()
  const todo = [from]
  for (let x = todo.pop(); x !== undefined; x = todo.pop()) {
    if (x === to) return true
    if (seen.has(x)) continue
    seen.add(x)
    todo.push(...(dir.get(x) ?? []))
  }
  return false
}

export function planFlow(items: readonly FlowItem[], size: FlowSize = FLOW_SIZE): FlowPlan {
  const ids = new Set(items.map((i) => i.id))
  const links = items.flatMap((i) => [...new Set(i.after)].filter((a) => a !== i.id && ids.has(a)).map((a) => ({ from: a, to: i.id })))
  const joined = new Set(links.flatMap((l) => [l.from, l.to]))
  const loose = items.filter((i) => !joined.has(i.id)).map((i) => i.id)
  const placed = items.filter((i) => joined.has(i.id)).map((i) => i.id)
  const tall = new Map(items.map((i) => [i.id, i.h ?? size.h]))
  const stageOf = stagesOf(placed, links)

  const places: FlowPlan['places'] = new Map()
  const lines: FlowLine[] = []
  const stages: string[][] = []
  const step = size.w + size.gapX
  let top = 0
  for (const group of groupsOf(placed, links)) {
    const layers: Node[][] = []
    const add = (id: string | null, stage: number, h: number): Node => {
      const n: Node = { id, stage, h, up: [], down: [], at: 0, y: 0 }
      ;(layers[stage] ??= []).push(n)
      return n
    }
    const nodes = new Map(group.ids.map((id) => [id, add(id, stageOf.get(id)!, tall.get(id)!)]))
    const passes = new Map<string, Node>()
    const drawn: { from: string; to: string; via: Node[] }[] = []
    for (const l of group.links) {
      const via: Node[] = []
      let last = nodes.get(l.from)!
      const end = nodes.get(l.to)!
      // the lines of one card run together until they part
      for (let s = last.stage + 1; s < end.stage; s++) {
        const key = `${l.from} ${s}`
        let n = passes.get(key)
        if (!n) {
          passes.set(key, (n = add(null, s, PASS_H)))
          last.down.push(n)
          n.up.push(last)
        }
        via.push(n)
        last = n
      }
      // a line back (a loop that must not be there) is drawn and moves nothing
      if (end.stage > last.stage) {
        last.down.push(end)
        end.up.push(last)
      }
      drawn.push({ from: l.from, to: l.to, via })
    }
    order(layers)
    heights(layers, size.gapY)
    let lo = Infinity
    let hi = -Infinity
    for (const n of layers.flat()) {
      lo = Math.min(lo, n.y - n.h / 2)
      hi = Math.max(hi, n.y + n.h / 2)
    }
    const shift = top - lo
    layers.forEach((layer, stage) => {
      for (const n of layer)
        if (n.id !== null) {
          places.set(n.id, { x: stage * step, y: Math.round(n.y - n.h / 2 + shift), h: n.h, stage })
          ;(stages[stage] ??= []).push(n.id)
        }
    })
    for (const d of drawn) lines.push({ from: d.from, to: d.to, via: d.via.map((n) => ({ x: n.stage * step, y: Math.round(n.y + shift) })) })
    top += hi - lo + GROUP_GAP
  }
  return { places, lines, stages, loose, width: stages.length ? stages.length * step - size.gapX : 0, height: top ? Math.round(top - GROUP_GAP) : 0 }
}

/** The longest way to each card from one that comes after nothing. Cards in a loop count from where the loop is entered. */
function stagesOf(ids: string[], links: { from: string; to: string }[]): Map<string, number> {
  const out = new Map(ids.map((id) => [id, 0]))
  const down = new Map<string, string[]>()
  const open = new Map(ids.map((id) => [id, 0]))
  for (const l of links) {
    down.set(l.from, [...(down.get(l.from) ?? []), l.to])
    open.set(l.to, open.get(l.to)! + 1)
  }
  const done = new Set<string>()
  const todo = ids.filter((id) => !open.get(id))
  for (let n = 0; done.size < ids.length; ) {
    if (n >= todo.length) todo.push(ids.find((id) => !done.has(id))!) // only loops are left
    const id = todo[n++]
    if (done.has(id)) continue
    done.add(id)
    for (const to of down.get(id) ?? []) {
      if (done.has(to)) continue
      out.set(to, Math.max(out.get(to)!, out.get(id)! + 1))
      open.set(to, open.get(to)! - 1)
      if (!open.get(to)) todo.push(to)
    }
  }
  return out
}

function groupsOf(ids: string[], links: { from: string; to: string }[]): { ids: string[]; links: { from: string; to: string }[] }[] {
  const root = new Map(ids.map((id) => [id, id]))
  const find = (x: string): string => {
    while (root.get(x) !== x) {
      root.set(x, root.get(root.get(x)!)!)
      x = root.get(x)!
    }
    return x
  }
  for (const l of links) root.set(find(l.from), find(l.to))
  const out = new Map<string, { ids: string[]; links: { from: string; to: string }[] }>()
  for (const id of ids) {
    const r = find(id)
    if (!out.has(r)) out.set(r, { ids: [], links: [] })
    out.get(r)!.ids.push(id)
  }
  for (const l of links) out.get(find(l.from))!.links.push(l)
  return [...out.values()]
}

const number = (layer: Node[]) => layer.forEach((n, i) => (n.at = i))

function crossings(layers: Node[][]): number {
  let all = 0
  for (const layer of layers) {
    const ends = layer.flatMap((n) => n.down.map((d) => d.at).sort((a, b) => a - b))
    if (ends.length < 2) continue
    // pairs in the wrong order, counted while they are added (Fenwick)
    const size = Math.max(...ends) + 1
    const tree = new Array<number>(size + 1).fill(0)
    ends.forEach((e, seen) => {
      let smaller = 0
      for (let i = e + 1; i > 0; i -= i & -i) smaller += tree[i]
      all += seen - smaller
      for (let i = e + 1; i <= size; i += i & -i) tree[i]++
    })
  }
  return all
}

/** Sweeps over the stages, each card to the mean place of its neighbours; the best order seen stays. */
function order(layers: Node[][]): void {
  layers.forEach(number)
  let best = crossings(layers)
  let kept = layers.map((l) => [...l])
  for (let s = 0; s < SWEEPS && best > 0; s++) {
    const down = s % 2 === 0
    for (const layer of down ? layers : [...layers].reverse()) {
      const want = new Map(
        layer.map((n) => {
          const near = down ? n.up : n.down
          return [n, near.length ? near.reduce((sum, x) => sum + x.at, 0) / near.length : n.at]
        }),
      )
      layer.sort((a, b) => want.get(a)! - want.get(b)! || a.at - b.at)
      number(layer)
    }
    const now = crossings(layers)
    if (now < best) {
      best = now
      kept = layers.map((l) => [...l])
    }
  }
  kept.forEach((l, i) => {
    layers[i] = l
    number(l)
  })
}

/** Heights: as near to the middle of the neighbours as the order and the gaps allow. */
function heights(layers: Node[][], gap: number): void {
  const need = (a: Node, b: Node) => (a.h + b.h) / 2 + gap
  for (const layer of layers) layer.forEach((n, i) => (n.y = i ? layer[i - 1].y + need(layer[i - 1], n) : 0))
  const settle = (layer: Node[], near: (n: Node) => Node[]) => {
    // blocks of cards that touch, each at the mean of what its cards want (pool adjacent violators)
    const blocks: { sum: number; weight: number; n: number }[] = []
    let off = 0
    const offs = layer.map((n, i) => (off += i ? need(layer[i - 1], n) : 0))
    layer.forEach((n, i) => {
      const to = near(n)
      const want = to.length ? to.reduce((s, x) => s + x.y, 0) / to.length : n.y
      const weight = !to.length ? 0.1 : n.id === null ? 4 : 1
      blocks.push({ sum: (want - offs[i]) * weight, weight, n: 1 })
      while (blocks.length > 1) {
        const b = blocks[blocks.length - 1]
        const a = blocks[blocks.length - 2]
        if (a.sum / a.weight <= b.sum / b.weight) break
        blocks.splice(-2, 2, { sum: a.sum + b.sum, weight: a.weight + b.weight, n: a.n + b.n })
      }
    })
    let i = 0
    for (const b of blocks) for (let k = 0; k < b.n; k++, i++) layer[i].y = b.sum / b.weight + offs[i]
  }
  for (let round = 0; round < 8; round++) {
    for (const l of layers) settle(l, (n) => n.up)
    for (const l of [...layers].reverse()) settle(l, (n) => n.down)
  }
  for (const l of layers) settle(l, (n) => [...n.up, ...n.down])
}

/** The line as an SVG path: level through the stages it passes, bent between them. */
export function flowCurve(line: FlowLine, places: FlowPlan['places'], size: FlowSize = FLOW_SIZE): { d: string; mid: { x: number; y: number } } {
  const a = places.get(line.from)!
  const b = places.get(line.to)!
  let x = a.x + size.w
  let y = a.y + a.h / 2
  let d = `M${x} ${y}`
  const bend = (tx: number, ty: number) => {
    const c = Math.max(24, Math.abs(tx - x) / 2)
    d += ty === y && tx > x ? `H${tx}` : `C${x + c} ${y} ${tx - c} ${ty} ${tx} ${ty}`
    x = tx
    y = ty
  }
  for (const p of line.via) {
    bend(p.x, p.y)
    x = p.x + size.w
    d += `H${x}`
  }
  // the place to press "remove": in the last gap, where the line belongs to this card alone
  const mid = { x: (x + b.x) / 2, y: (y + b.y + b.h / 2) / 2 }
  bend(b.x, b.y + b.h / 2)
  return { d, mid }
}
