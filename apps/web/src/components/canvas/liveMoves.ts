// Cards someone is moving or resizing right now (docs/adr/2710-*). The document is written once, when the
// hand lets go; until then the boxes travel in the canvas's Yjs awareness, so they are never stored, never
// undone, and vanish with the connection that sent them. No React and no DOM here (liveMoves.test.ts).
import { safeCursorColor } from '../../lib/awarenessGuard'

/** Awareness field of the boxes. The server drops it from read-only connections (collabAwareness.ts). */
export const LIVE_FIELD = 'canvasMove'

export type Box = { x: number; y: number; width: number; height: number }
/** Who holds a card, as other people's screens show it. */
export type Holder = { name: string; color: string }
/** `[id, x, y]` for a card that moves, `[id, x, y, width, height]` for one that changes size. */
type LiveEntry = [string, number, number] | [string, number, number, number, number]
/**
 * Many cards moving together, in a few dozen bytes whatever their number: `m` marks them (one bit each, base64)
 * in the sorted list of the document's card ids, `k` is that list's check value (a screen whose document is not
 * the same yet draws nothing until it is), and `a` is where the first marked card is now. The others moved by as
 * much as it did, so once the document holds the new places the same message means "no further".
 */
type LiveGroup = { a: [number, number]; m: string; k: string }
export type LiveState = { n: LiveEntry[] } | { g: LiveGroup }
export type RemoteHold = { box: Partial<Box>; holder: Holder; clientId: number }

/** At most 20 messages a second; the other screens draw the frames in between (easeBox). */
export const LIVE_INTERVAL_MS = 50
/** A held card that does not move is sent again this often, so the others know the hand is still there. */
export const LIVE_KEEPALIVE_MS = 2_000
/** Without a word for this long, the holder is taken as gone (a cut line closes no socket for up to a minute). */
export const LIVE_STALE_MS = 5_000
/**
 * The server takes 16 KB a second per socket after a burst of 128 KB, drops what is past that, and closes the
 * socket on one state over 16 KB (ADR 2541). Stay well inside: the socket also carries the text cursors.
 */
export const LIVE_BYTES_PER_SEC = 10 * 1024
export const LIVE_BYTES_BURST = 48 * 1024
/** More cards than this that move alike go as a group. */
const GROUP_OVER = 8
/** Cards past this many bytes are left out of the live state; they arrive with the document write. */
export const LIVE_MAX_STATE_BYTES = 8 * 1024
/** What an awareness message carries besides the boxes (user name, colour, id, document name). */
const ENVELOPE_BYTES = 300
/** Coordinates outside this are not drawn (awareness is written by the other client). */
const MAX_COORD = 10_000_000

const bytesOf = (s: string) => new TextEncoder().encode(s).length

/** The document's cards, as both sides of a message need them. */
export type Cards = { ids: () => string[]; box: (id: string) => Box | undefined }

/** FNV-1a over the ids: tells two card lists apart, nothing more. */
function listKey(ids: readonly string[]): string {
  let h = 0x811c9dc5
  for (const id of ids) {
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193)
    h = Math.imul(h ^ 0x0a, 0x01000193)
  }
  return `${ids.length}.${(h >>> 0).toString(36)}`
}

function encodeGroup(held: ReadonlyMap<string, Partial<Box>>, cards: Cards): LiveGroup | null {
  const ids = cards.ids().sort()
  const bits = new Uint8Array(Math.ceil(ids.length / 8))
  let first: { x: number; y: number; dx: number; dy: number } | undefined
  let marked = 0
  for (let i = 0; i < ids.length; i++) {
    const b = held.get(ids[i])
    if (!b) continue
    const from = cards.box(ids[i])
    if (!from || b.x === undefined || b.y === undefined || b.width !== undefined) return null
    const [dx, dy] = [b.x - from.x, b.y - from.y]
    first ??= { x: b.x, y: b.y, dx, dy }
    if (Math.abs(dx - first.dx) > 1 || Math.abs(dy - first.dy) > 1) return null
    bits[i >> 3] |= 1 << (i & 7)
    marked++
  }
  if (!first || marked < held.size) return null
  return { a: [Math.round(first.x), Math.round(first.y)], m: btoa(String.fromCharCode(...bits)), k: listKey(ids) }
}

/** The awareness value for the cards held here, or null when none is. Whole pixels: halves are not visible. */
export function encodeLive(held: ReadonlyMap<string, Partial<Box>>, cards: Cards): { state: LiveState | null; bytes: number } {
  const g = held.size > GROUP_OVER ? encodeGroup(held, cards) : null
  // (a list of tens of thousands of cards is over the limit even as bits: no live moves there)
  if (g) return g.m.length > LIVE_MAX_STATE_BYTES ? { state: null, bytes: 0 } : { state: { g }, bytes: g.m.length + 60 + ENVELOPE_BYTES }
  const n: LiveEntry[] = []
  let bytes = 8
  for (const [id, b] of held) {
    if (b.x === undefined || b.y === undefined) continue
    const at = [Math.round(b.x), Math.round(b.y)] as const
    const entry: LiveEntry =
      b.width !== undefined && b.height !== undefined ? [id, ...at, Math.round(b.width), Math.round(b.height)] : [id, ...at]
    const size = bytesOf(JSON.stringify(entry)) + 1
    if (bytes + size > LIVE_MAX_STATE_BYTES) break
    bytes += size
    n.push(entry)
  }
  return { state: n.length > 0 ? { n } : null, bytes: bytes + ENVELOPE_BYTES }
}

const coord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= MAX_COORD
const side = (v: unknown): v is number => coord(v) && v > 0

/** The boxes of a group message, or nothing when it does not fit this document. */
function decodeGroup(raw: unknown, cards: Cards, sorted: () => { ids: string[]; key: string }): [string, Partial<Box>][] {
  const g = raw as { a?: unknown; m?: unknown; k?: unknown } | null | undefined
  if (!g || !Array.isArray(g.a) || !coord(g.a[0]) || !coord(g.a[1]) || typeof g.m !== 'string') return []
  const { ids, key } = sorted()
  if (g.k !== key) return []
  let bits: string
  try {
    bits = atob(g.m)
  } catch {
    return []
  }
  const out: [string, Partial<Box>][] = []
  let by: { x: number; y: number } | undefined
  for (let i = 0; i < ids.length; i++) {
    if (!((bits.charCodeAt(i >> 3) || 0) & (1 << (i & 7)))) continue
    const from = cards.box(ids[i])
    if (!from) continue
    by ??= { x: g.a[0] - from.x, y: g.a[1] - from.y }
    out.push([ids[i], { x: from.x + by.x, y: from.y + by.y }])
  }
  return out
}

type AwarenessLike = {
  clientID: number
  getStates: () => Map<number, unknown>
  meta?: Map<number, { lastUpdated: number }>
}

/**
 * The cards other people hold, from their awareness states. Everything is checked: the states are written by
 * the other clients. When two people hold one card, the lower client id wins on every screen.
 */
export function readRemoteHolds(awareness: AwarenessLike, cards: Cards, now = Date.now()): Map<string, RemoteHold> {
  const out = new Map<string, RemoteHold>()
  let list: { ids: string[]; key: string } | undefined
  const sorted = () => {
    if (!list) {
      const ids = cards.ids().sort()
      list = { ids, key: listKey(ids) }
    }
    return list
  }
  for (const [clientId, raw] of awareness.getStates()) {
    if (clientId === awareness.clientID || !raw || typeof raw !== 'object') continue
    const st = raw as { user?: { name?: unknown; color?: unknown }; [LIVE_FIELD]?: { n?: unknown; g?: unknown } | null }
    const live = st[LIVE_FIELD]
    if (!live || typeof live !== 'object') continue
    const heard = awareness.meta?.get(clientId)?.lastUpdated
    if (heard !== undefined && now - heard > LIVE_STALE_MS) continue
    const holder: Holder = {
      name: typeof st.user?.name === 'string' ? st.user.name.slice(0, 80) : '',
      color: safeCursorColor(st.user?.color),
    }
    const boxes = decodeGroup(live.g, cards, sorted)
    for (const e of Array.isArray(live.n) ? (live.n as unknown[]) : []) {
      if (!Array.isArray(e) || typeof e[0] !== 'string' || !coord(e[1]) || !coord(e[2])) continue
      const box: Partial<Box> = { x: e[1], y: e[2] }
      if (side(e[3]) && side(e[4])) {
        box.width = e[3]
        box.height = e[4]
      }
      boxes.push([e[0], box])
    }
    for (const [id, box] of boxes) {
      const cur = out.get(id)
      if (!cur || clientId < cur.clientId) out.set(id, { box, holder, clientId })
    }
  }
  return out
}

/** Time constant of the easing: two thirds of the way in this long, so 20 messages a second read as one motion. */
const EASE_MS = 45

/** One drawn frame of `from` on its way to `to`, `dt` ms after the last. Lands exactly once it is within half a pixel. */
export function easeBox(from: Box, to: Box, dt: number): { box: Box; arrived: boolean } {
  const k = 1 - Math.exp(-Math.max(0, dt) / EASE_MS)
  const step = (a: number, b: number) => (Math.abs(b - a) < 0.5 ? b : a + (b - a) * k)
  const box = { x: step(from.x, to.x), y: step(from.y, to.y), width: step(from.width, to.width), height: step(from.height, to.height) }
  return { box, arrived: box.x === to.x && box.y === to.y && box.width === to.width && box.height === to.height }
}

type Timers = { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void }
const realTimers: Timers = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
}

/**
 * Sends the held boxes: the first at once, then at most every LIVE_INTERVAL_MS and never past the byte budget
 * (many cards at once are sent less often), always ending on the newest. `stop` clears them at once.
 */
export function createLiveSender(send: (state: LiveState | null) => void, cards: Cards, timers: Timers = realTimers) {
  let held: ReadonlyMap<string, Partial<Box>> = new Map()
  let timer: unknown
  let live = false
  let last = -Infinity
  let budget = LIVE_BYTES_BURST
  let budgetAt = timers.now()
  /** The pending timer is the keep-alive, not a message on its way: newer boxes do not wait for it. */
  let idle = false

  const flush = () => {
    timer = undefined
    const { state, bytes } = encodeLive(held, cards)
    if (!state) return
    const now = timers.now()
    budget = Math.min(LIVE_BYTES_BURST, budget + ((now - budgetAt) / 1000) * LIVE_BYTES_PER_SEC)
    budgetAt = now
    const wait = Math.max(last + LIVE_INTERVAL_MS - now, ((bytes - budget) / LIVE_BYTES_PER_SEC) * 1000)
    if (wait > 0) {
      timer = timers.set(flush, Math.ceil(wait))
      return
    }
    budget -= bytes
    last = now
    live = true
    send(state)
    timer = timers.set(flush, LIVE_KEEPALIVE_MS)
    idle = true
  }
  return {
    push(next: ReadonlyMap<string, Partial<Box>>) {
      held = next
      if (timer !== undefined && !idle) return
      if (timer !== undefined) timers.clear(timer)
      idle = false
      flush()
    },
    stop() {
      if (timer !== undefined) timers.clear(timer)
      timer = undefined
      idle = false
      held = new Map()
      if (live) send(null)
      live = false
    },
  }
}

/** Black or white, whichever reads better on a person's colour (their name on it). */
export function inkOn(color: string): string {
  const h = color.length === 4 ? [...color.slice(1)].map((c) => c + c).join('') : color.slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff'
}
