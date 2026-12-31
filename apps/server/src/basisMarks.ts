import { authorOfSection } from './context/attribution'
import { INTRO_ANCHOR, PATH_SEP, sectionVersion } from './context/chunker'
import { BoundedLru } from './lru'

/**
 * What each connection was given of a page or row, as hashes (docs/adr/3161-*). When it names the page as a source, basis.ts compares them
 * with what stands there now, so a change counts whether or not anything logged it. In memory, for a day: after a restart the moment of the write
 * counts. Nothing here is told to anybody.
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
}
interface Marks {
  userId: string
  via: string | null
  text: Map<string, Kept<Text> & { anchor: string }>
  /** Given as a whole at that time: a section that is not in `text` came later. */
  whole?: number
  /** The properties of a document. */
  props?: Kept<string>
  /** The cells of a row. */
  cells?: { hash: string; at: number; nth: number }
  /** The rows of a database that was read as a table, null = too many to keep. */
  rows?: { all: ReadonlyMap<string, string> | null; at: number; nth: number }
  bytes: number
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
const bytesOf = (all: ReadonlyMap<string, Marks>) => [...all.values()].reduce((n, m) => n + m.bytes, 0)
/** By page, then by connection, the one that read last at the end. */
const marks = new BoundedLru<Map<string, Marks>>(20_000, KEPT_MS, MAX_BYTES, bytesOf)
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
  m.bytes = 300 + (m.rows?.all?.size ?? 0) * 160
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
  m.props = { given: UNSURE, at }
  if (m.cells) m.cells = { hash: UNSURE, at, nth: ++count }
  if (m.rows) m.rows = { all: null, at, nth: ++count }
}

export const marksOf = (user: Reader, pageId: string): Marks | undefined => marks.peek(pageId)?.get(user.conn)
/** For the memory-cache inventory, and tests. */
export const marksSize = () => ({ pages: marks.size, bytes: marks.byteSize })
export const forgetMarks = () => marks.clear()

// ---------------------------------------------------------------------------
// what an answer gave
// ---------------------------------------------------------------------------

/** `part`: cut, or a piece. It counts only for what was never given in full, so an earlier read is not brought up to date by it. */
export function markWhole(user: Reader, pageId: string, sections: readonly Stands[], props: string, at: number, part = false): void {
  change(user, pageId, (m) => {
    if (part && m.whole) return
    const had: Marks['text'] = part ? m.text : new Map()
    m.text = new Map(had)
    const anchors = new Set([...had.values()].filter((k) => k.given).map((k) => k.anchor))
    for (const s of sections) if (!had.get(s.id)?.given && !anchors.has(s.anchor)) m.text.set(s.id, { anchor: s.anchor, given: { v: s.v, path: s.path }, at })
    m.whole = at
    if (!part || !m.props) m.props = { given: props, at }
  })
}

/** `id` null: a section that is not in the index yet, known by its anchor. */
export function markSection(user: Reader, pageId: string, s: { id: string | null; anchor: string; path: string | null; v: string }, at: number, part = false): void {
  change(user, pageId, (m) => {
    const id = s.id ?? `§${s.anchor}`
    const same = [...m.text].filter(([k, x]) => k === id || x.anchor === s.anchor)
    if (part && (m.whole || same.some(([, k]) => k.given))) return
    for (const [k] of same) m.text.delete(k)
    m.text.set(id, { anchor: s.anchor, given: { v: s.v, path: s.path }, at })
  })
}

/** The connection was told that these sections of a page are gone: that they are is no change to it any more. */
export function forgetSections(user: Reader, pageId: string, anchors: readonly string[]): void {
  if (!marksOf(user, pageId)) return
  change(user, pageId, (m) => {
    for (const [id, k] of m.text) if (anchors.includes(k.anchor)) m.text.delete(id)
  })
}

export function markCells(user: Reader, rowId: string, parentId: string | null, hash: string, at: number, part = false): void {
  if (part && (marksOf(user, rowId)?.cells || (parentId && marksOf(user, parentId)?.rows))) return
  change(user, rowId, (m) => void (m.cells = { hash, at, nth: ++count }))
}

export function markTable(user: Reader, collectionId: string, all: ReadonlyMap<string, string> | null, at: number, part = false): void {
  change(user, collectionId, (m) => {
    if (!part || !m.rows) m.rows = { all, at, nth: ++count }
  })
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
    for (const m of all.values()) {
      if (m.userId !== actor.userId || m.via !== actor.via) continue
      const k = m.text.get(id) ?? [...m.text.values()].find((x) => b && x.anchor === b.anchor)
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
  const k = marksOf(user, pageId)?.props
  if (k && told(k, agent) === was) k.own = { agent, now }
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
export function givenCells(user: Reader, rowId: string, parentId: string | null): { hash: string; at: number } | null {
  const own = marksOf(user, rowId)?.cells
  const table = parentId ? marksOf(user, parentId)?.rows : undefined
  if (!table || (own && own.nth > table.nth)) return own ?? null
  const hash = table.all ? table.all.get(rowId) : UNSURE
  return hash ? { hash, at: table.at } : (own ?? null)
}
