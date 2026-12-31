// Undo of what is done in a database, inside a page (docs/adr/2831-*) or on its own page (2954-*). The page's
// own undo (Yjs) knows nothing of it, and ⌘Z in the table must not take back text of the page. Each entry is
// what one action changed: the cells of one row, or of several (clearing a range), or a row that was added or
// moved to the trash. A cell is put back only while it still holds what the action wrote, so nobody else's
// later edit is lost.

/** The key a row's title goes under, next to its property ids. */
export const TITLE_KEY = '\u0000title'

export type CellChange = { rowId: string; before: Record<string, unknown>; after: Record<string, unknown> }
export type Row = { id: string; title: string; props: Record<string, unknown> }
/** `was`: what the cells must still hold for the patch to be right. */
export type CellPatch = { rowId: string; patch: Record<string, unknown>; was: Record<string, unknown> }
/** A row the action added (`made`, as it was then), or moved to the trash. */
export type RowChange = { rowId: string; made?: Row }
type Entry = CellChange[] | RowChange

const LIMIT = 100

/** An empty cell is written in several ways. */
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const valueOf = (row: Row, key: string) => (key === TITLE_KEY ? row.title : (row.props[key] ?? null))

/** What `patch` changes on the row, or null when it changes nothing. */
export function changeOf(row: Row, patch: Record<string, unknown>): CellChange | null {
  const before: Record<string, unknown> = {}
  const after: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(patch)) {
    const now = valueOf(row, k)
    if (same(now, v)) continue
    before[k] = now
    after[k] = v ?? null
  }
  return Object.keys(after).length ? { rowId: row.id, before, after } : null
}

/** The part of `patch` whose cells still hold `was`, or null. */
export function stillRight(row: Row, { patch, was }: CellPatch): Record<string, unknown> | null {
  const keys = Object.keys(patch).filter((k) => same(valueOf(row, k), was[k]))
  return keys.length ? Object.fromEntries(keys.map((k) => [k, patch[k]])) : null
}

/** Whether the row still has the title and the cells it had. */
export const sameRow = (a: Row, b: Row, keys: string[]): boolean => [TITLE_KEY, ...keys].every((k) => same(valueOf(a, k), valueOf(b, k)))

export function createCellUndo() {
  const done: Entry[] = []
  const undone: Entry[] = []
  let open: CellChange[] | null = null
  const add = (entry: Entry) => {
    undone.length = 0
    done.push(entry)
    if (done.length > LIMIT) done.shift()
  }
  const step = (from: Entry[], to: Entry[], back: boolean, rows: Row[]) => {
    open = null
    const entry = from.at(-1)
    if (!entry || !Array.isArray(entry)) return null
    from.pop()
    const byId = new Map(rows.map((r) => [r.id, r]))
    const patches: CellPatch[] = []
    const kept: CellChange[] = []
    let skipped = 0
    // last written first: one action may write a cell twice
    for (const c of back ? [...entry].reverse() : entry) {
      const [was, next] = back ? [c.after, c.before] : [c.before, c.after]
      const row = byId.get(c.rowId)
      const keys = Object.keys(was).filter((k) => row && same(valueOf(row, k), was[k]))
      skipped += Object.keys(was).length - keys.length
      if (!keys.length) continue
      const pick = (o: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, o[k]]))
      patches.push({ rowId: c.rowId, patch: pick(next), was: pick(was) })
      kept.push({ rowId: c.rowId, before: pick(c.before), after: pick(c.after) })
    }
    if (kept.length) to.push(back ? kept.reverse() : kept)
    return { patches, skipped }
  }
  return {
    /** Changes added before the running task ends are one step (a cleared range is one write per row). */
    add(change: CellChange | null) {
      if (!change) return
      const same = open?.find((c) => c.rowId === change.rowId)
      if (same) {
        // written twice in one action: from the first value to the last
        same.before = { ...change.before, ...same.before }
        same.after = { ...same.after, ...change.after }
        return
      }
      if (open) return void open.push(change)
      open = [change]
      add(open)
      setTimeout(() => (open = null), 0)
    },
    addStep(changes: CellChange[]) {
      open = null
      if (changes.length) add(changes)
    },
    addRow(change: RowChange) {
      open = null
      add(change)
    },
    /** What the next step writes, for cells that still hold `was`. It is taken with the rows as they were found. */
    next(dir: 'undo' | 'redo'): CellPatch[] {
      const entry = (dir === 'undo' ? done : undone).at(-1)
      if (!Array.isArray(entry)) return []
      return entry.map((c) => (dir === 'undo' ? { rowId: c.rowId, patch: c.before, was: c.after } : { rowId: c.rowId, patch: c.after, was: c.before }))
    },
    /** The next step when it is about a whole row, and whether it takes that row away. */
    nextRow(dir: 'undo' | 'redo'): (RowChange & { away: boolean }) | null {
      const entry = (dir === 'undo' ? done : undone).at(-1)
      return !entry || Array.isArray(entry) ? null : { ...entry, away: !!entry.made === (dir === 'undo') }
    },
    /** That step is over: it was taken, or (`taken` false) it can never be. */
    passRow(dir: 'undo' | 'redo', taken: boolean) {
      open = null
      const [from, to] = dir === 'undo' ? [done, undone] : [undone, done]
      if (!from.length || Array.isArray(from.at(-1))) return
      const entry = from.pop()!
      if (taken) to.push(entry)
    },
    undo: (rows: Row[]) => step(done, undone, true, rows),
    redo: (rows: Row[]) => step(undone, done, false, rows),
  }
}
export type CellUndo = ReturnType<typeof createCellUndo>
