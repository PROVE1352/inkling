import { authorOfSection } from './context/attribution'
import { INTRO_ANCHOR, PATH_SEP, sectionVersion } from './context/chunker'
import { BoundedLru } from './lru'
import type { TellRule } from './tellIf'

/**
 * What each connection was given of a page or row, as hashes (docs/adr/3161-*). When it names the page as a source, basis.ts compares them
 * with what stands there now, so a change counts whether or not anything logged it. In memory, for a day: after a restart the moment of the write
 * counts. Nothing here is told to anybody; unseen.ts asks it what a connection has not seen of a change (docs/adr/3180-*).
 */

/** A section as it stands: its heading block (INTRO_ANCHOR before the first heading), and the version agents are given. */
export interface Stands {
  id: string
  anchor: string
  path: string
  v: string
}
/** What could not be told for certain: equal to nothing. */
export const UNSURE = '?'

interface Text {
  v: string
  /** Its heading path then; null when only the version is known. */
  path: string | null
}
/** `given`: null = never given, a worker of the connection wrote it. `own`: how the connection's own edits left it (null = deleted), which only the worker that made them has seen. */
interface Kept<T> {
  given: T | null
  own?: { agent: string | null; now: T | null }
  at: number
  /** Given cut, or in pieces: not all of it was seen. */
  part?: boolean
}
interface Told {
  v: string
  nth: number
  at: number
}
interface Marks {
  userId: string
  via: string | null
  text: Map<string, Kept<Text> & { anchor: string }>
  /** Given as a whole at that time: a section that is not in `text` came later. */
  whole?: number
  /** The version of the page whose text was given in full last, as the answer printed it. */
  version?: string
  /** Which sections it had then is not known any more (`unsure`). */
  blurred?: boolean
  /** The properties of a document. */
  props?: Kept<string>
  /** The cells of a row. `only`: the properties that were shown in full, when not all were (docs/adr/3180-*). */
  cells?: { hash: string; at: number; nth: number; only?: ReadonlySet<string> }
  /** The rows of a database that was read as a table, null = too many to keep. `part`: the answer was cut, so which cells it had is not known. */
  rows?: { all: ReadonlyMap<string, string> | null; at: number; nth: number; part?: boolean }
  /** By worker and place: how it stood when the worker was told of a change there (docs/adr/3180-*). No news any more, and unread still. */
  told?: Map<string, Told>
  /** By worker: which later changes of the row it wants to hear of, said with the read `nth` (docs/adr/3224-*). */
  tellIf?: Map<string, Waits>
  bytes: number
}
/** `base`: what the worker knows of the property, and since when. */
export interface Waits {
  nth: number
  rules: Map<string, TellRule & { base: unknown; at: number }>
}
/** A person's connection; '' = a browser, of which nothing is kept. */
export interface Reader {
  conn: string
  id: string
  via: string | null
}

const KEPT_MS = 24 * 60 * 60 * 1_000
const MAX_BYTES = 32 * 1024 * 1024
/** Of one page, for all connections together. Tests lower it. */
export const marksLimit = { pageBytes: MAX_BYTES / 4 }
/** Places one connection was told of in one page. */
const MAX_TOLD = 200
/** Workers of one connection with a condition on one row. */
const MAX_WAITING = 50
/** Called with the connections of a page that had to go for the memory (changeRing.ts): what they read there is not known any more. */
export const marksGone: { of?: (conns: Iterable<string>) => void } = {}
const bytesOf = (all: ReadonlyMap<string, Marks>) => [...all.values()].reduce((n, m) => n + m.bytes, 0)
/** By page, then by connection, the one that read last at the end. */
const marks = new BoundedLru<Map<string, Marks>>(20_000, KEPT_MS, MAX_BYTES, bytesOf, (_page, all) => marksGone.of?.(all.keys()))
/** Reads of one millisecond have an order as well. */
let count = 0

function change(user: Reader, pageId: string, f: (m: Marks) => void): void {
  const { conn } = user
  if (!conn) return
  const all = marks.get(pageId) ?? new Map<string, Marks>()
  const m: Marks = all.get(conn) ?? { userId: user.id, via: user.via, text: new Map(), bytes: 0 }
  f(m)
  weigh(m)
  all.delete(conn)
  all.set(conn, m)
  keep(pageId, all)
}

function weigh(m: Marks): void {
  m.bytes = 300 + (m.rows?.all?.size ?? 0) * 160 + (m.told?.size ?? 0) * 200 + (m.cells?.only?.size ?? 0) * 60
  for (const w of m.tellIf?.values() ?? []) m.bytes += 100 + w.rules.size * 160
  for (const [id, k] of m.text) m.bytes += 200 + id.length + k.anchor.length + (k.given?.path?.length ?? 0) + (k.own?.now?.path?.length ?? 0)
}

/** Over the limit of one page the connections that read it longest ago keep only that they did: it counts as changed for them until they read it again. */
function keep(pageId: string, all: Map<string, Marks>): void {
  for (const m of all.values()) {
    if (bytesOf(all) <= marksLimit.pageBytes) break
    unsure(m, Date.now())
    weigh(m)
  }
  marks.set(pageId, all)
}

function unsure(m: Marks, at: number): void {
  m.text = new Map()
  m.whole = at
  m.blurred = true
  m.props = { given: UNSURE, at }
  if (m.cells) m.cells = { hash: UNSURE, at, nth: ++count }
  if (m.rows) m.rows = { all: null, at, nth: ++count }
}

type Touched = { pageId: string; above: string | null; what: 'text' | 'cells' | 'props' }
const holds = (m: Marks | undefined, x: Touched) => !!m && (x.what === 'text' ? !!m.whole || m.text.size > 0 : x.what === 'props' ? !!m.props : !!m.cells)
/** Whether the connection was given something this change may have touched (changeRing.ts). */
export const wasGiven = (conn: string, x: Touched): boolean =>
  holds(marks.peek(x.pageId)?.get(conn), x) || (x.what === 'cells' && !!x.above && !!marks.peek(x.above)?.get(conn)?.rows)
/** The connections that were. */
export function givenTo(x: Touched): string[] {
  const all = new Set([...(marks.peek(x.pageId)?.keys() ?? []), ...(x.what === 'cells' && x.above ? (marks.peek(x.above)?.keys() ?? []) : [])])
  return [...all].filter((conn) => wasGiven(conn, x))
}

export const marksOf = (user: Pick<Reader, 'conn'>, pageId: string): Marks | undefined => marks.peek(pageId)?.get(user.conn)
/** For the memory-cache inventory, and tests. */
export const marksSize = () => ({ pages: marks.size, bytes: marks.byteSize })
export const forgetMarks = () => marks.clear()

// ---------------------------------------------------------------------------
// what an answer gave
// ---------------------------------------------------------------------------

/** `part`: cut, or a piece. It counts only for what was never given in full, so an earlier read is not brought up to date by it. */
export function markWhole(user: Reader, pageId: string, sections: readonly Stands[], props: string, at: number, part = false, version?: string): void {
  change(user, pageId, (m) => {
    if (part && m.whole) return
    const had: Marks['text'] = part ? m.text : new Map()
    m.text = new Map(had)
    const anchors = new Set([...had.values()].filter((k) => k.given).map((k) => k.anchor))
    for (const s of sections) if (!had.get(s.id)?.given && !anchors.has(s.anchor)) m.text.set(s.id, { anchor: s.anchor, given: { v: s.v, path: s.path }, at, ...(part ? { part } : {}) })
    m.whole = at
    if (!part || !m.props) m.props = { given: props, at }
    if (!part) {
      untold(m, null)
      m.blurred = false
      m.version = version
      // the page of a row, read without a condition
      delete m.tellIf
    }
  })
}

/**
 * The caller says it has this version, and is told that it is unchanged instead of being given the text once more. That is a read of all of it only when this
 * very version was given to the connection in full: an answer that was cut prints the version of the whole as well. `v` of a section: also one the connection wrote.
 */
export const hasPage = (user: Reader, pageId: string, version: string): boolean => marksOf(user, pageId)?.version === version
export const hasSection = (user: Reader, pageId: string, v: string): boolean =>
  [...(marksOf(user, pageId)?.text.values() ?? [])].some((k) => !k.part && (k.given?.v === v || k.own?.now?.v === v))

/** `id` null: a section that is not in the index yet, known by its anchor. */
export function markSection(user: Reader, pageId: string, s: { id: string | null; anchor: string; path: string | null; v: string }, at: number, part = false): void {
  change(user, pageId, (m) => {
    const id = s.id ?? `§${s.anchor}`
    const same = [...m.text].filter(([k, x]) => k === id || x.anchor === s.anchor)
    if (part && (m.whole || same.some(([, k]) => k.given))) return
    for (const [k] of same) m.text.delete(k)
    untold(m, [s.anchor, ...same.map(([, x]) => x.anchor)])
    m.text.set(id, { anchor: s.anchor, given: { v: s.v, path: s.path }, at, ...(part ? { part } : {}) })
  })
}

/** The connection was told that these sections of a page are gone: that they are is no change to it any more. */
export function forgetSections(user: Reader, pageId: string, anchors: readonly string[]): void {
  if (!marksOf(user, pageId)) return
  change(user, pageId, (m) => {
    for (const [id, k] of m.text) if (anchors.includes(k.anchor)) m.text.delete(id)
    untold(m, anchors)
  })
}

/** `only`: some cells were left out or cut, these properties were not. An earlier read in full is not brought up to date by it; one of no more properties is. */
export function markCells(user: Reader, rowId: string, parentId: string | null, hash: string, at: number, only?: readonly string[]): void {
  const had = marksOf(user, rowId)?.cells
  const table = parentId ? marksOf(user, parentId)?.rows : undefined
  let shown = only && new Set(only)
  if (shown) {
    if ((had && !had.only) || (table && !table.part)) return
    if (had?.only && had.hash === hash) shown = new Set([...had.only, ...shown])
    else if (had?.only && ![...had.only].every((id) => shown!.has(id))) return
  }
  change(user, rowId, (m) => void (m.cells = { hash, at, nth: ++count, ...(shown ? { only: shown } : {}) }))
}

export function markTable(user: Reader, collectionId: string, all: ReadonlyMap<string, string> | null, at: number, part = false): void {
  change(user, collectionId, (m) => {
    if (!part || !m.rows) m.rows = { all, at, nth: ++count, ...(part ? { part } : {}) }
  })
}

/** Said with a read of the row, after it was noted. Empty: a read without a condition, which ends those of every worker: the next change is told. */
export function markTellIf(user: Reader, rowId: string, agent: string | null, rules: readonly (TellRule & { base: unknown })[], at: number): void {
  if (!rules.length && !marksOf(user, rowId)?.tellIf) return
  change(user, rowId, (m) => {
    if (!rules.length) return void delete m.tellIf
    m.tellIf ??= new Map()
    m.tellIf.delete(agent ?? '')
    m.tellIf.set(agent ?? '', { nth: ++count, rules: new Map(rules.map((r) => [r.field, { ...r, at }])) })
    for (const k of m.tellIf.keys()) if (m.tellIf.size > MAX_WAITING) m.tellIf.delete(k)
  })
}
/** Null: none, or the row was given since without one (`after`, givenCells). */
export function tellIfOf(user: Reader, rowId: string, agent: string | null, after: number): Waits | null {
  const w = marksOf(user, rowId)?.tellIf?.get(agent ?? '')
  return w && w.nth > after ? w : null
}

/** What was given could not be noted: it counts as changed until it is read again. */
export function markUnsure(user: Reader, pageId: string, at: number): void {
  change(user, pageId, (m) => {
    m.cells = m.cells ?? { hash: UNSURE, at, nth: 0 }
    m.rows = m.rows ?? { all: null, at, nth: 0 }
    unsure(m, at)
  })
}

// ---------------------------------------------------------------------------
// the connection's own edits
// ---------------------------------------------------------------------------

const told = <T>(k: Kept<T> | undefined, agent: string | null): T | null => (k ? (k.own && k.own.agent === agent ? k.own.now : k.given) : null)

/**
 * An index pass has written the sections of a page: the changes a connection made itself bring what it was given up to date, for the worker that made
 * them. Only from the very text it had: where somebody changed it in between, it stays as it was, and so counts as changed.
 * Called in the pass, which knows whose each change is (context/attribution.ts).
 */
export function ownEdits(delta: { pageId: string; before: readonly SectionLike[]; after: readonly SectionLike[] }): void {
  const all = marks.peek(delta.pageId)
  if (!all) return
  const moved = new Set<Marks>()
  const [before, after] = [delta.before, delta.after].map((list) => new Map(list.map((s) => [s.blockId ?? INTRO_ANCHOR, s])))
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const [b, a] = [before.get(id), after.get(id)]
    if (b?.version === a?.version && b?.anchor === a?.anchor) continue
    const { actor } = authorOfSection(delta.pageId, (a ?? b)!.anchor, !a)
    if (!actor || actor.auto) continue
    const agent = actor.agent ?? null
    for (const [conn, m] of all) {
      if (actor.conn ? conn !== actor.conn : m.userId !== actor.userId || m.via !== actor.via) continue
      const k = m.text.get(id) ?? [...m.text.values()].find((x) => b && x.anchor === b.anchor)
      toldMoves(m, agent, [(b ?? a)!.anchor, b?.version ?? ''], [(a ?? b)!.anchor, a?.version ?? ''])
      const now = a ? { v: a.version, path: a.headingPath } : null
      if (told(k, agent)?.v === b?.version) {
        moved.add(m)
        if (k) k.own = { agent, now }
        else m.text.set(id, { anchor: a!.anchor, given: null, own: { agent, now }, at: Date.now() })
      }
    }
  }
  if (!moved.size) return
  moved.forEach(weigh)
  keep(delta.pageId, all)
}
interface SectionLike {
  anchor: string
  headingPath: string
  blockId: string | null
  version: string
}

/** The same for the properties of a document, by their hash before and after. */
export function ownProps(user: Reader, pageId: string, agent: string | null, was: string, now: string): void {
  const m = marksOf(user, pageId)
  if (m) toldMoves(m, agent, [PROPS_PLACE, was], [PROPS_PLACE, now])
  if (m?.props && told(m.props, agent) === was) m.props.own = { agent, now }
}

// ---------------------------------------------------------------------------
// what is not as it was given
// ---------------------------------------------------------------------------

/** `anchor`: of the section, null for the properties or cells. `at`: when it was given. */
export interface Miss {
  anchor: string | null
  at: number
}

/** The last heading of a path. */
export const lastOf = (path: string) => path.slice(path.lastIndexOf(PATH_SEP) + (path.includes(PATH_SEP) ? PATH_SEP.length : 0))

/** The sections that were given and do not stand there as they were given, and those that are new in a page given as a whole. */
export function missedText(m: Marks, now: readonly Stands[], agent: string | null): Miss[] {
  const left = new Map<string, number>()
  for (const s of now) left.set(s.v, (left.get(s.v) ?? 0) + 1)
  const out: Miss[] = []
  for (const k of m.text.values()) {
    const t = told(k, agent)
    if (!t) continue
    const n = left.get(t.v) ?? 0
    if (n > 0) left.set(t.v, n - 1)
    else out.push({ anchor: k.anchor, at: k.at })
  }
  if (m.whole) for (const s of now) if (left.get(s.v)) out.push({ anchor: s.anchor, at: m.whole })
  return out
}

/** A section that is not as the connection was given it: its anchor now, or the last one it had. */
export interface Unread {
  anchor: string
  was: string | null
  kind: 'changed' | 'added' | 'removed'
  /** The version that stands there. */
  v: string | null
}
/** As missedText, section by section with what became of each (docs/adr/3180-*). */
export function unreadText(m: Marks, now: readonly Stands[], agent: string | null): Unread[] {
  const [byId, byAnchor] = [new Map(now.map((s) => [s.id, s])), new Map(now.map((s) => [s.anchor, s]))]
  const left = new Set(now)
  const gone: [Text, string][] = []
  const out: Unread[] = []
  for (const [id, k] of m.text) {
    const t = told(k, agent)
    if (!t) continue // written by another worker, or deleted by this one: new to it when it stands there
    const at = byAnchor.get(k.anchor)
    const s = byId.get(id) ?? (at && !m.text.has(at.id) ? at : undefined)
    if (s) left.delete(s)
    if (!s) gone.push([t, k.anchor])
    else if (s.v !== t.v) out.push({ anchor: s.anchor, was: k.anchor, kind: 'changed', v: s.v })
  }
  // the same text under another heading block: it was moved, or pasted anew
  for (const [t, anchor] of gone) {
    const same = [...left].find((s) => s.v === t.v)
    if (same) left.delete(same)
    else out.push({ anchor, was: anchor, kind: 'removed', v: null })
  }
  if (m.whole) for (const s of left) out.push({ anchor: s.anchor, was: null, kind: m.blurred ? 'changed' : 'added', v: s.v })
  return out
}

const toldKey = (agent: string | null, place: string) => `${agent ?? ''}\n${place}`
/** The worker was told that these places stand so now; '' = that it is gone. It has not read them. */
export function markTold(user: Reader, pageId: string, agent: string | null, places: readonly (readonly [place: string, v: string])[]): void {
  if (!places.length) return
  change(user, pageId, (m) => {
    m.told ??= new Map()
    for (const [place, v] of places) {
      const k = toldKey(agent, place)
      m.told.delete(k)
      m.told.set(k, { v, nth: ++count, at: Date.now() })
    }
    for (const k of m.told.keys()) {
      if (m.told.size <= MAX_TOLD) break
      m.told.delete(k)
      forget(m, k.slice(k.indexOf('\n') + 1))
      marksGone.of?.([user.conn])
    }
  })
}
/** What was told of the place is not known any more, so whether it stands as the connection knows it is not either: changed, until it is read again. */
function forget(m: Marks, place: string): void {
  if (place.startsWith(cellPlace(''))) m.cells = { hash: UNSURE, at: m.cells?.at ?? Date.now(), nth: ++count }
  else if (place === PROPS_PLACE) m.props = { given: UNSURE, at: m.props?.at ?? Date.now() }
  else for (const [id, k] of m.text) if (k.anchor === place) m.text.set(id, { ...k, given: { v: UNSURE, path: null }, own: undefined })
}
/** How the place stood when the worker was last told of it, if it was not given it since. `after`: when that was (givenCells). */
export function toldOf(m: Marks | undefined, agent: string | null, place: string, after = 0): Told | undefined {
  const t = m?.told?.get(toldKey(agent, place))
  return t && t.nth > after ? t : undefined
}
/** Sections this worker was told of that do not stand there as it was told; `v` null = gone. A row and the properties of a document are asked for by toldOf. */
export function toldOtherwise(m: Marks, now: readonly Stands[], agent: string | null): { anchor: string; v: string | null; at: number }[] {
  if (!m.told?.size) return []
  const key = toldKey(agent, '')
  return [...m.told].flatMap(([k, t]) => {
    const place = k.slice(key.length)
    if (!k.startsWith(key) || place === PROPS_PLACE || place.startsWith(cellPlace(''))) return []
    const v = now.find((s) => s.anchor === place)?.v ?? null
    return (v ?? '') === t.v ? [] : [{ anchor: place, v, at: [...m.text.values()].find((x) => x.anchor === place)?.at ?? m.whole ?? t.at }]
  })
}
/** The worker changed what it was told of itself: from there on it knows the place as it left it. */
function toldMoves(m: Marks, agent: string | null, [place, was]: [string, string], [to, now]: [string, string]): void {
  const t = m.told?.get(toldKey(agent, place))
  if (t?.v !== was) return
  m.told!.delete(toldKey(agent, place))
  m.told!.set(toldKey(agent, to), { v: now, nth: ++count, at: Date.now() })
}
/** The properties of a document as a place: no section has this anchor. */
export const PROPS_PLACE = '(properties)'
/** A property of a row as a place. The text of the row's page does not give it. */
export const cellPlace = (fieldId: string) => `cell ${fieldId}`
/** Given again, to every worker. Null: the page as a whole. */
function untold(m: Marks, places: readonly string[] | null): void {
  for (const k of m.told?.keys() ?? []) {
    const place = k.slice(k.indexOf('\n') + 1)
    if (places ? places.includes(place) : !place.startsWith(cellPlace(''))) m.told!.delete(k)
  }
}

/**
 * The same for one section, by its heading block, else by its anchor: `body` gives its text now. Its own heading and text count, not the names of the
 * headings above it. Null: it is as it was given, or was never given.
 */
export async function missedSection(m: Marks, s: Stands, now: readonly Stands[], agent: string | null, body: () => Promise<string>): Promise<Miss | null> {
  let text: string | undefined
  const same = async (t: Text) => {
    if (t.v === s.v) return true
    if (t.path === null || t.path === s.path || lastOf(t.path) !== lastOf(s.path)) return false
    text ??= await body()
    return sectionVersion([t.path], text) === t.v
  }
  const [ids, anchors] = [new Set(now.map((x) => x.id)), new Set(now.map((x) => x.anchor))]
  const own = m.text.get(s.id)
  const k = told(own, agent) ? own : [...m.text].find(([id, x]) => x.anchor === s.anchor && !ids.has(id) && told(x, agent))?.[1]
  if (k) return (await same(told(k, agent)!)) ? null : { anchor: s.anchor, at: k.at }
  // Another block under another name: a new section, or one that was given and lost both. Only its text can tell.
  const lost = [...m.text].filter(([id, x]) => !ids.has(id) && !anchors.has(x.anchor) && told(x, agent)).map(([, x]) => x)
  if (!m.whole && !lost.length) return null
  for (const x of m.text.values()) {
    const t = told(x, agent)
    if (t && (await same(t))) return null
  }
  return { anchor: s.anchor, at: m.whole ?? Math.min(...lost.map((x) => x.at)) }
}

export function missedProps(m: Marks, now: string, agent: string | null): Miss | null {
  return m.props && told(m.props, agent) !== now ? { anchor: null, at: m.props.at } : null
}

/** The cells as they were given, from the row or its table, whichever was read last; null = never. */
export function givenCells(user: Reader, rowId: string, parentId: string | null): { hash: string; at: number; nth: number; only?: ReadonlySet<string> } | null {
  const own = marksOf(user, rowId)?.cells
  const table = parentId ? marksOf(user, parentId)?.rows : undefined
  if (!table || (own && (table.part || own.nth > table.nth))) return own ?? null
  const hash = table.all ? table.all.get(rowId) : UNSURE
  return hash ? { hash, at: table.at, nth: table.nth, ...(table.part ? { only: new Set<string>() } : {}) } : (own ?? null)
}
