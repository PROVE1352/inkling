import { isAgentVia } from './agentVia'
import { givenTo, marksGone, wasGiven } from './basisMarks'
import { BoundedLru } from './lru'

/**
 * The newest changes of a workspace, for the connections that read something in it (docs/adr/3180-*). A ring of RING_CELLS cells: where
 * something changed, by whom and when, never what it says. Written once, where the change log has stored a change (context/changeLog.ts). With each
 * answer a connection looks at the cells since its last one, and only at those that touch what it was given (basisMarks.ts).
 *
 * A cell is a hint to look, no more: what changed, and whether the connection may be told, is asked of the database at that moment
 * (unseen.ts). In memory: what was lost, by a restart, for want of memory or because the ring went round, is said (`gap`), never taken for "nothing changed".
 */

export const RING_CELLS = 1_024
const KEPT_MS = 24 * 60 * 60 * 1_000
const MAX_RINGS = 2_000
const MAX_CONNECTIONS = 5_000
/** Of the rings, and once more of the connections. */
const MAX_BYTES = 16 * 1024 * 1024
/** Of one connection: names of workers, pages it wrote, rows it closes, cells that were overwritten before it looked. */
const MAX_WORKERS = 200
const MAX_WROTE = 500
const MAX_HELD = 200
const MAX_LOST = 64
/** Changes a row was held for. */
const MAX_NAMED = 100
/** Changes that could not be told, of one worker: with more of them it is only said that not all is known. */
const MAX_AGAIN = 200
/** A row is held this often until it is closed, by whatever names its workers come. */
const MAX_HOLDS = 3
/** What goes for want of memory is said this often at most: the oldest reads go one by one. */
const GONE_EVERY_MS = 10 * 60 * 1_000
/** More places than this in one change: the page as a whole is compared. */
const MAX_PLACES = 60

export interface By {
  /** Null: not known, or several at once. */
  userId: string | null
  via: string | null
  conn?: string | null
  agent?: string | null
  /** `<workspace id>/<page id>` of the task the worker named (agentRun.ts). */
  run?: string | null
}
export type What = 'text' | 'cells' | 'props'
export interface Change {
  workspaceId: string
  pageId: string
  /** The database of a row. */
  above: string | null
  what: What
  /** Section anchors, before and after a new name; ids of properties of a row, names of those of a document. Null: too many to list. */
  places: readonly string[] | null
  by: By
  /** Whose private page it was then: a change nobody else is told of. */
  owner: string | null
  at: number
}
export interface Cell extends Change {
  /** Counts over all workspaces: the place of a cell in time. */
  n: number
}

interface Ring {
  /** Changes from this number on are in it. */
  born: number
  cells: Cell[]
  /** Where the next one goes, once it is full. */
  next: number
  bytes: number
  readAt: number
}
interface Connection {
  /** Workspaces it was given something of: where it began to count, and the last time. */
  read: Map<string, { since: number; at: number }>
  /** By the name of the worker ('' without one): cells from this number on were not looked at. */
  seen: Map<string, number>
  lost: Cell[]
  /** Changes before this number may have been missed, for one of the reasons above: each worker that has not looked since hears of it. */
  gap?: { n: number; at: number }
  /** Some more of what it read went out of the memory, to be said later. */
  gone?: boolean
  /** Pages it wrote: when first and last, by which worker and for which task. */
  wrote: Map<string, { first: number; last: number; agent: string | null; run: string | null }>
  /** By worker and row: rows it was asked to look again for before it closes them, and the changes that were named then. */
  held: Map<string, { open: boolean; named: Set<number>; at: number }>
  /** By worker: what was taken for an answer and could not be told. It comes again with the next one. */
  again: Map<string, { cells: Cell[]; lost: Cell[]; gap: boolean }>
}

const bytesOf = (c: Cell) => 260 + (c.places ?? []).reduce((n, p) => n + 24 + 2 * p.length, 0)
const rings = new BoundedLru<Ring>(MAX_RINGS, KEPT_MS, MAX_BYTES, (r) => r.bytes)
const weightOf = (c: Connection) =>
  400 + c.read.size * 150 + c.seen.size * 100 + c.lost.reduce((n, x) => n + bytesOf(x), 0) + c.wrote.size * 250 + [...c.held.values()].reduce((n, h) => n + 200 + h.named.size * 30, 0) +
  [...c.again.values()].reduce((n, x) => n + 100 + [...x.cells, ...x.lost].reduce((k, y) => k + bytesOf(y), 0), 0)
/** Connections that had to go: what they read is not known any more, which they are told when they come back. */
const gone = new BoundedLru<true>(4 * MAX_CONNECTIONS, KEPT_MS)
const connections = new BoundedLru<Connection>(MAX_CONNECTIONS, KEPT_MS, MAX_BYTES, weightOf, (conn) => gone.set(conn, true))
let serial = 1

/** For the memory-cache inventory, and tests. */
export const ringsSize = () => ({ rings: rings.size, bytes: rings.byteSize, connections: connections.size, connectionBytes: connections.byteSize })
/** Nothing of before is known: another process wrote the change log, or a test. */
export const forgetRings = () => rings.clear()
/** As after a restart (tests). */
export function forgetCursors(): void {
  rings.clear()
  connections.clear()
  gone.clear()
  recent.clear()
}

/** The oldest go first. */
function trim(all: Map<string, unknown>, max: number): void {
  for (const k of all.keys()) {
    if (all.size <= max) break
    all.delete(k)
  }
}

function connection(conn: string): Connection {
  const c: Connection = connections.get(conn) ?? { read: new Map(), seen: new Map(), lost: [], wrote: new Map(), held: new Map(), again: new Map() }
  if (gone.peek(conn)) {
    gone.deletePrefix(conn)
    missed(c)
  }
  connections.set(conn, c)
  return c
}
/** From here on not all is known to it of what was before. */
function missed(c: Connection): void {
  c.gap = { n: serial++, at: Date.now() }
  c.gone = false
}
marksGone.of = (conns) => {
  for (const conn of conns) {
    const c = connections.peek(conn)
    if (c) c.gone = true
  }
}
const newRing = (born: number): Ring => ({ born, cells: [], next: 0, bytes: 200, readAt: Date.now() })

// ---------------------------------------------------------------------------
// reading and writing
// ---------------------------------------------------------------------------

/** The connection was given something of these workspaces by a call that began at `began`. A workspace nobody reads with an agent has no ring. */
export function noteRead(conn: string, workspaceIds: Iterable<string>, began: number): void {
  const now = Date.now()
  for (const ws of new Set(workspaceIds)) {
    const ring = rings.peek(ws) ?? newRing(serial)
    ring.readAt = now
    rings.set(ws, ring)
    const c = connection(conn)
    const was = c.read.get(ws)
    if (was && now - was.at < KEPT_MS) {
      was.at = now
      continue
    }
    // what changed while it was being read counts as after it
    let since = serial
    for (const x of ring.cells) if (x.at >= began && x.n < since) since = x.n
    c.read.set(ws, { since: Math.max(since, ring.born), at: now })
  }
}

/** The connection was in use shortly before this process began (oauth.ts). Told once. */
export function usedBefore(conn: string): void {
  if (!connections.peek(conn)) missed(connection(conn))
}

/** Changes that are stored. Never throws: the write is done. */
export function noteChanges(list: readonly Change[]): void {
  try {
    for (const x of list) note(x)
  } catch (err) {
    console.error('[inkling] changes not kept for agents', err)
  }
}

function note(x: Change): void {
  const cell: Cell = { ...x, places: x.places && x.places.length <= MAX_PLACES ? x.places : null, n: serial++ }
  const { by } = x
  if (x.what === 'cells' && isAgentVia(by.via) && by.userId) recent.set(x.pageId, { above: x.above, userId: by.userId, via: by.via, at: x.at })
  const writer = by.conn ? connections.peek(by.conn) : undefined
  if (writer) {
    const was = writer.wrote.get(x.pageId)
    writer.wrote.delete(x.pageId)
    writer.wrote.set(x.pageId, { first: was?.first ?? x.at, last: x.at, agent: by.agent ?? null, run: by.run ?? null })
    trim(writer.wrote, MAX_WROTE)
    connections.set(by.conn!, writer)
  }
  const ring = rings.peek(x.workspaceId)
  if (!ring) return
  if (Date.now() - ring.readAt > KEPT_MS) return void rings.deletePrefix(x.workspaceId)
  if (ring.cells.length < RING_CELLS) ring.cells.push(cell)
  else {
    const old = ring.cells[ring.next]
    ring.bytes -= bytesOf(old)
    ring.cells[ring.next] = cell
    ring.next = (ring.next + 1) % RING_CELLS
    // only who was given what it touched loses something, so nobody learns from this how much goes on elsewhere
    for (const conn of givenTo(old)) {
      const c = connections.peek(conn)
      if (!c || isOwn(old, conn, null)) continue
      c.lost.push(old)
      if (c.lost.length > MAX_LOST) c.lost.shift()
    }
  }
  ring.bytes += bytesOf(cell)
  rings.set(x.workspaceId, ring)
}

/** The change is this worker's own: the same connection, unless both have a name and it is not the same one (docs/adr/3081-*). */
const isOwn = (x: Change, conn: string, agent: string | null) => x.by.conn === conn && (!x.by.agent || !agent || x.by.agent === agent)

// ---------------------------------------------------------------------------
// looking
// ---------------------------------------------------------------------------

export interface Look {
  /** Changes by others to something the connection was given, oldest first. */
  cells: Cell[]
  /** Not all is known: the server began anew, or gave the memory back. */
  gap: boolean
  /** Changes that were overwritten before anybody looked. */
  lost: Cell[]
  /** It was not told after all. */
  undo: () => void
}

/** What happened since this worker's last answer; from now on it counts as looked at. Null: nothing, which costs no question to the database. */
export function takeChanges(conn: string, agent: string | null): Look | null {
  const c = connections.peek(conn) ?? (gone.peek(conn) ? connection(conn) : undefined)
  if (!c) return null
  const name = agent ?? ''
  const was = c.seen.get(name)
  if (c.gone && !(c.gap && Date.now() - c.gap.at < GONE_EVERY_MS)) missed(c)
  const again = c.again.get(name)
  c.again.delete(name)
  const cells: Cell[] = []
  const named = c.held.size ? [...c.held].flatMap(([k, h]) => (k.startsWith(`${name}\n`) ? [h.named] : [])) : []
  const mine = (x: Cell) => isOwn(x, conn, agent) || named.some((h) => h.has(x.n))
  for (const [ws, r] of c.read) {
    if (Date.now() - r.at > KEPT_MS) {
      c.read.delete(ws)
      continue
    }
    const from = Math.max(was ?? 0, r.since)
    const ring = rings.peek(ws)
    if (!ring || ring.born > from) {
      missed(c)
      r.since = serial
      if (!ring) rings.set(ws, newRing(serial))
    }
    if (ring) for (const x of since(ring, from)) if (wasGiven(conn, x) && !mine(x)) cells.push(x)
  }
  const lost = c.lost.filter((x) => x.n >= Math.max(was ?? 0, c.read.get(x.workspaceId)?.since ?? Infinity) && !mine(x))
  if (again) for (const x of again.cells) if (!cells.includes(x) && wasGiven(conn, x) && !mine(x)) cells.push(x)
  if (again) lost.push(...again.lost)
  const gap = !!again?.gap || (!!c.gap && Date.now() - c.gap.at < KEPT_MS && (was === undefined || was <= c.gap.n))
  const now = serial
  c.seen.delete(name)
  c.seen.set(name, now)
  trim(c.seen, MAX_WORKERS)
  if (!cells.length && !gap && !lost.length) return null
  return {
    cells: cells.sort((a, b) => a.n - b.n),
    gap,
    lost,
    undo: () => {
      // another call of this worker may have looked since: its place stays, and these come beside what is new then
      const had = c.again.get(name)
      const all = { cells: [...(had?.cells ?? []), ...cells], lost: [...(had?.lost ?? []), ...lost], gap: gap || !!had?.gap }
      const many = all.cells.length + all.lost.length > MAX_AGAIN
      c.again.set(name, many ? { cells: [], lost: [], gap: true } : all)
      trim(c.again, MAX_WORKERS)
    },
  }
}

/** Whether the connection wrote the page since it is known here. */
export const wrote = (conn: string, pageId: string): boolean => !!connections.peek(conn)?.wrote.has(pageId)

/** From the newest back, so what was looked at costs nothing. */
function since(ring: Ring, from: number): Cell[] {
  const out: Cell[] = []
  const len = ring.cells.length
  for (let i = 1; i <= len; i++) {
    const x = ring.cells[(ring.next - i + 2 * len) % len]
    if (x.n < from) break
    out.push(x)
  }
  return out
}

/** Everything that is still known of changes by others to these pages, whether it was told or not. */
export function changesOf(conn: string, agent: string | null, about: (pageId: string) => boolean): Cell[] {
  const c = connections.peek(conn)
  if (!c) return []
  const out: Cell[] = []
  for (const [ws, r] of c.read) for (const x of rings.peek(ws)?.cells ?? []) if (x.n >= r.since && about(x.pageId) && !isOwn(x, conn, agent) && wasGiven(conn, x)) out.push(x)
  return out.sort((a, b) => a.n - b.n)
}

// ---------------------------------------------------------------------------
// before a task is closed (docs/adr/3181-*)
// ---------------------------------------------------------------------------

const heldKey = (agent: string | null, rowId: string) => `${agent ?? ''}\n${rowId}`

/** Pages this worker wrote for the task `run` (`<workspace>/<row>`) since `start`, or since it first wrote the row itself. */
export function wroteFor(conn: string, agent: string | null, run: string, rowId: string, start: number | null): string[] {
  const c = connections.peek(conn)
  if (!c) return []
  const from = start ?? c.wrote.get(rowId)?.first ?? Infinity
  return [...c.wrote].filter(([, w]) => w.last >= from && (w.run ? w.run === run : !w.agent || !agent || w.agent === agent)).map(([id]) => id)
}

export const tracks = (conn: string) => !!connections.peek(conn)
/**
 * This worker was asked to look again for the row, which is not closed since: the next call goes through, whatever changed meanwhile. The same when it was
 * asked for MAX_HOLDS times under other names, or when so many rows are held that this one would be forgotten and held again.
 */
export function isHeld(conn: string, agent: string | null, rowId: string): boolean {
  const c = connections.peek(conn)
  if (!c) return false
  // nobody came back for a day: as if it had not been asked
  for (const [k, h] of c.held) if (Date.now() - h.at > KEPT_MS) c.held.delete(k)
  if (c.held.get(heldKey(agent, rowId))?.open) return true
  let [n, all] = [0, 0]
  for (const [k, h] of c.held) {
    if (!h.open) continue
    all++
    if (k.endsWith(`\n${rowId}`)) n++
  }
  return n >= MAX_HOLDS || all >= MAX_HELD
}
/** Changes this row was held for already are no reason to hold it again. */
export const newFor = (conn: string, agent: string | null, rowId: string, cells: readonly Cell[]): Cell[] => {
  const named = connections.peek(conn)?.held.get(heldKey(agent, rowId))?.named
  return cells.filter((x) => !named?.has(x.n))
}
/** `cells`: the changes that were named to it. */
export function hold(conn: string, agent: string | null, rowId: string, cells: readonly Cell[]): void {
  const c = connection(conn)
  const key = heldKey(agent, rowId)
  const h = c.held.get(key) ?? { open: true, named: new Set<number>(), at: 0 }
  h.open = true
  h.at = Date.now()
  for (const x of cells) h.named.add(x.n)
  for (const n of h.named) if (h.named.size > MAX_NAMED) h.named.delete(n)
  c.held.delete(key)
  c.held.set(key, h)
  for (const [k, x] of c.held) if (c.held.size > MAX_HELD && !x.open) c.held.delete(k)
  trim(c.held, MAX_HELD)
}
export function closed(conn: string, rowId: string): void {
  for (const [k, h] of connections.peek(conn)?.held ?? []) if (k.endsWith(`\n${rowId}`)) h.open = false
}

// ---------------------------------------------------------------------------
// where agents write now (docs/adr/3182-*)
// ---------------------------------------------------------------------------

/** Rows whose cells an agent changed within a minute, for the screen. */
const recent = new BoundedLru<{ above: string | null; userId: string; via: string; at: number }>(5_000, 60_000)
export const recentEdit = (rowId: string) => recent.peek(rowId)
/** Row of this database → when. Of all its rows: what a reader is told of goes through rowClaims.ts recentEditsMark. */
export function recentEdits(collectionId: string): Map<string, number> {
  const out = new Map<string, number>()
  if (!recent.size) return out
  for (const id of [...recent.keys()].sort()) {
    const r = recent.peek(id)
    if (r?.above === collectionId) out.set(id, r.at)
  }
  return out
}
