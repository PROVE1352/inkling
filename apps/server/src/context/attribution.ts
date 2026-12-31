import { AsyncLocalStorage } from 'node:async_hooks'
import * as Y from 'yjs'
import type { AuthUser } from '../auth'
import { currentWorker } from '../rowHistory/call'
import { encodeStoredState } from '../yState'

/**
 * Whose a change of a page's body is, for the change log and the notifications (docs/adr/2935-*).
 *
 * REST and MCP writes run in `withEditActor`; what a browser types comes with the user of its connection. Every
 * change of an open document is noted under one of them (`trackEdits`). When the side that writes changes (from
 * typing to an agent, from one agent to another) the body as it was is kept, and the index passes go through these bodies in
 * order: so the change rows of an agent's write hold that write only. People who type at the same time share a
 * body; there, and where bodies had to be put together, the blocks each of them changed tell whose a section is.
 * A section that two of them changed is nobody's: no name is better than a wrong one.
 *
 * Single process, in memory, like the rest of the collab state.
 */

export interface EditActor {
  userId: string
  /** OAuth client name for MCP writes, null for a browser session. */
  via: string | null
  /** Set for writes a database automation made (docs/adr/2242-*): the loop marker the change log carries. */
  auto?: AutomationMarker
  /** The worker inside the connection as it called itself, and its task when known (docs/adr/3081-*). */
  agent?: string
  run?: string
  /** The connection it came through (`grant:<id>`): two of one person may have the same name (docs/adr/3180-*). Not in the log. */
  conn?: string
}

/** Which rule run made a write: depth and the rules already run in this chain (docs/adr/2242-*). */
export interface AutomationMarker {
  ruleId: string
  depth: number
  chain: string[]
}

export function actorOf(user: Pick<AuthUser, 'id' | 'via' | 'automation' | 'grantId' | 'tokenId'>): EditActor {
  if (user.automation) return { userId: user.id, via: user.via ?? null, auto: user.automation }
  const conn = user.grantId ? `grant:${user.grantId}` : user.tokenId ? `token:${user.tokenId}` : null
  return { userId: user.id, via: user.via ?? null, ...currentWorker(), ...(conn ? { conn } : {}) }
}

/** A request's write, or one person's typing; neither: not known. */
export interface Author {
  actor: EditActor | null
  typedBy: string | null
}
const NOBODY: Author = { actor: null, typedBy: null }

// ---------------------------------------------------------------------------
// the write that is being made
// ---------------------------------------------------------------------------

interface Scope {
  pages: ReadonlySet<string>
  actor: EditActor | null
  /** An index pass: whose changes it logs, and the top-level blocks of each section. */
  pass?: { edits: Edits; sections: ReadonlyMap<string, readonly string[]> }
  outer: Scope | undefined
}
const scopes = new AsyncLocalStorage<Scope>()

function scopeOf(pageId: string): Scope | undefined {
  let s = scopes.getStore()
  while (s && !s.pages.has(pageId)) s = s.outer
  return s
}

/** Document writes made in `fn`, and in what it calls, are `actor`'s. */
export function withEditActor<T>(pageIds: string[], actor: EditActor, fn: () => Promise<T>): Promise<T> {
  return scopes.run({ pages: new Set(pageIds), actor, outer: scopes.getStore() }, fn)
}

export function currentEditActor(pageId: string): EditActor | undefined {
  return scopeOf(pageId)?.actor ?? undefined
}

// ---------------------------------------------------------------------------
// what was changed since the last body that was indexed
// ---------------------------------------------------------------------------

export interface Edits {
  /** Changes of one lane share a body: all typing, or the writes of one actor. */
  lane: string
  /** By key, whoever wrote last comes last. */
  authors: Map<string, Author>
  /** Top-level blocks: who changed something in them. */
  touched: Map<string, Set<string>>
  /** Who took top-level blocks away. */
  removed: Set<string>
  /** Whose changes may be anywhere: not made in an open document, so no block is noted. */
  anywhere: Set<string>
}
/** A body, and whose changes made it out of the one before. */
export interface Step {
  state: Uint8Array
  edits: Edits
}

const TYPING = 'typing'
const UNKNOWN = 'unknown'
const STORED = 'stored'
const MIXED = 'mixed'

/** More bodies of one page than this are put together, the oldest first. */
export const MAX_STEPS = 8
const MAX_STEP_BYTES = 16 * 1024 * 1024
/** And more bytes than this in the lists of all pages (docs/adr/2937-*); tests lower it. */
export const stepLimit = { totalBytes: 64 * 1024 * 1024 }

const newEdits = (lane: string): Edits => ({ lane, authors: new Map(), touched: new Map(), removed: new Set(), anywhere: new Set() })

/** All of a body that was not made in an open document. */
export function editsBy(actor: EditActor | undefined): Edits {
  const e = newEdits(actor ? keyOf(actor) : UNKNOWN)
  e.authors.set(e.lane, actor ? { actor, typedBy: null } : NOBODY)
  e.anywhere.add(e.lane)
  return e
}

const noEdits = (): Edits => newEdits(UNKNOWN)

/** A body that is indexed as it is stored, not after a change: whose it is may still be known (docIndexer.ts, `owed`). */
export function editsStored(): Edits {
  const e = newEdits(STORED)
  e.authors.set(STORED, NOBODY)
  e.anywhere.add(STORED)
  return e
}

/** The same without the mark of a stored body: its authors are known. */
export function withoutStored(edits: Edits): Edits {
  if (!edits.authors.has(STORED)) return edits
  const e = joined(noEdits(), edits)
  e.authors.delete(STORED)
  e.anywhere.delete(STORED)
  return e
}

/** All of a body that these people typed. */
export function editsTypedBy(...userIds: string[]): Edits {
  const e = newEdits(TYPING)
  for (const id of userIds) {
    e.authors.set(`typed ${id}`, { actor: null, typedBy: id })
    e.anywhere.add(`typed ${id}`)
  }
  return e
}

const keyOf = (a: EditActor) => `by ${a.userId} ${a.auto ? `${a.auto.ruleId} ${a.auto.depth} ` : ''}${a.via ?? ''}${a.conn ? ` ${a.conn}` : ''}${a.agent ? `\n${a.agent}` : ''}`

/** The changes of `a` and then those of `b`, as of one body. */
export function joined(a: Edits, b: Edits): Edits {
  const authors = new Map(a.authors)
  for (const [k, who] of b.authors) {
    authors.delete(k)
    authors.set(k, who)
  }
  const touched = new Map([...a.touched].map(([id, by]) => [id, new Set(by)]))
  for (const [id, by] of b.touched) touched.set(id, new Set([...(touched.get(id) ?? []), ...by]))
  const lane = !a.authors.size ? b.lane : !b.authors.size || a.lane === b.lane ? a.lane : MIXED
  return { lane, authors, touched, removed: new Set([...a.removed, ...b.removed]), anywhere: new Set([...a.anywhere, ...b.anywhere]) }
}

/** One body can stand for both: they have the same author or authors, or one of them has no change. */
export function sameLane(a: Edits, b: Edits): boolean {
  return a.lane === b.lane || !a.authors.size || !b.authors.size
}

/** Adds `next` to `steps`, in place, to the last one when it can. `join` tells how the rest of a step is put together. */
export function addStep<T extends Step>(steps: T[], next: T, join: (older: T, newer: T) => T): void {
  const both = (a: T, b: T): T => ({ ...join(a, b), state: b.state, edits: joined(a.edits, b.edits) })
  const last = steps.at(-1)
  if (last && sameLane(last.edits, next.edits)) steps[steps.length - 1] = both(last, next)
  else steps.push(next)
  while (steps.length > 2 && (steps.length > MAX_STEPS || bytesOf(steps) > MAX_STEP_BYTES)) steps.splice(0, 2, both(steps[0], steps[1]))
  lists.set(steps, () => void steps.splice(0, 2, both(steps[0], steps[1])))
  shrinkAll()
}
export const plainJoin = (_older: Step, newer: Step) => newer

const bytesOf = (steps: readonly Step[]) => steps.reduce((n, s) => n + s.state.byteLength, 0)

/** Every list of bodies that wait, of all pages, with what puts its two oldest together. */
const lists = new Map<Step[], () => void>()

/** The list is used up, or handed on: its bodies count no more. */
export function forgetSteps(steps: Step[]): void {
  lists.delete(steps)
}

/** Bytes of the bodies that wait (tests, docs/OPERATIONS.md). */
export function waitingStepBytes(): number {
  let n = 0
  for (const steps of lists.keys()) n += bytesOf(steps)
  return n
}

/** Over the limit of all pages, the largest list with more than one body gives way first. One body of a page stays. */
function shrinkAll(): void {
  let total = 0
  const sizes: [Step[], number][] = []
  for (const steps of lists.keys()) {
    if (!steps.length) {
      lists.delete(steps)
      continue
    }
    const n = bytesOf(steps)
    total += n
    if (steps.length > 1) sizes.push([steps, n])
  }
  while (total > stepLimit.totalBytes && sizes.length) {
    let i = 0
    for (let k = 1; k < sizes.length; k++) if (sizes[k][1] > sizes[i][1]) i = k
    const [steps, was] = sizes[i]
    lists.get(steps)!()
    const now = bytesOf(steps)
    total -= was - now
    if (steps.length > 1) sizes[i][1] = now
    else sizes.splice(i, 1)
  }
}

interface Track {
  /** Bodies that ended when the lane changed. */
  before: Step[]
  /** Changes since the last of them, or since the last store. */
  now: Edits | null
}
const tracks = new WeakMap<Y.Doc, Track>()
/** How often a body was kept (tests: it costs an encode of the page). */
export const attributionStats = { kept: 0 }

/** Notes from now on who changes `doc`, the open document of the page. */
export function trackEdits(doc: Y.Doc, pageId: string): void {
  if (tracks.has(doc)) return
  const t: Track = { before: [], now: null }
  tracks.set(doc, t)
  /** The body before the transaction that runs, when another lane made it. */
  let kept: Uint8Array | null = null

  const who = (tr: Y.Transaction): { lane: string; key: string; author: Author } => {
    // Yjs tidies up after a transaction in one of its own, without an origin: that is part of the first one.
    const cause = (doc as unknown as { _transactionCleanups: Y.Transaction[] })._transactionCleanups[0] ?? tr
    const uid = (cause.origin as { context?: { userId?: unknown } } | null)?.context?.userId
    if (typeof uid === 'string') return { lane: TYPING, key: `typed ${uid}`, author: { actor: null, typedBy: uid } }
    const actor = currentEditActor(pageId)
    if (actor) return { lane: keyOf(actor), key: keyOf(actor), author: { actor, typedBy: null } }
    return { lane: UNKNOWN, key: UNKNOWN, author: NOBODY }
  }
  doc.on('beforeTransaction', (tr: Y.Transaction) => {
    if (kept || !t.now || t.now.lane === who(tr).lane) return
    attributionStats.kept++
    kept = encodeStoredState(doc)
  })
  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.changed.size === 0 && tr.deleteSet.clients.size === 0) return
    const { lane, key, author } = who(tr)
    if (t.now && t.now.lane !== lane && kept) {
      addStep(t.before, { state: kept, edits: t.now }, plainJoin)
      t.now = null
    }
    kept = null
    const now = (t.now ??= newEdits(lane))
    now.authors.delete(key)
    now.authors.set(key, author)
    noteBlocks(doc, tr, now, key)
  })
  doc.on('destroy', () => forgetSteps(t.before))
}

/**
 * The changes since the last call, for a store that encodes the document now: the bodies before the
 * last change of lane, and whose the rest is. Who has used `before` up calls `forgetSteps`.
 */
export function takeEdits(doc: Y.Doc): { before: Step[]; now: Edits } {
  const t = tracks.get(doc)
  const out = { before: t?.before ?? [], now: t?.now ?? noEdits() }
  if (t) {
    t.before = []
    t.now = null
  }
  return out
}

/** The store of what `takeEdits` gave has failed: `state`, which it was to store, is due again. */
export function returnEdits(doc: Y.Doc, taken: { before: Step[]; now: Edits }, state: Uint8Array): void {
  const t = tracks.get(doc)
  if (!t || (!taken.before.length && !taken.now.authors.size)) return
  const since = t.before
  forgetSteps(since)
  t.before = taken.before
  if (!since.length && (!t.now || sameLane(t.now, taken.now))) {
    t.now = t.now ? joined(taken.now, t.now) : taken.now
    return
  }
  addStep(t.before, { state, edits: taken.now }, plainJoin)
  for (const s of since) addStep(t.before, s, plainJoin)
}

/** Changes that no store has taken yet. */
export function hasPendingEdits(doc: Y.Doc | null | undefined): boolean {
  const t = doc && tracks.get(doc)
  return !!t && (!!t.now || t.before.length > 0)
}

type Node = Y.AbstractType<unknown> & { _item: Y.Item | null; _start: Y.Item | null }
const idOf = (item: Y.Item | null) => {
  const el = item && !item.deleted ? (item.content as { type?: unknown }).type : null
  const id = el instanceof Y.XmlElement ? el.getAttribute('id') : null
  return typeof id === 'string' ? id : null
}

/** The body is document > blockGroup > blocks; notes the blocks (of the top level) that `tr` changed. */
function noteBlocks(doc: Y.Doc, tr: Y.Transaction, edits: Edits, key: string): void {
  const body = doc.share.get('document') as unknown as Node | undefined
  if (!body) return
  const touch = (id: string | null) => {
    if (id === null) return
    const by = edits.touched.get(id)
    if (by) by.add(key)
    else edits.touched.set(id, new Set([key]))
  }
  for (const changed of tr.changed.keys()) {
    const path: Node[] = [changed as unknown as Node]
    while (path[0]._item) path.unshift(path[0]._item.parent as unknown as Node)
    if (path[0] !== body) continue
    if (path.length > 2) {
      touch(idOf(path[2]._item))
      continue
    }
    // Blocks came or went. One that went leaves its mark on the block before it, which has its place in the text.
    let live: Y.Item | null = null
    let gone = false
    for (let item = path[path.length - 1]._start; item; item = item.right) {
      if (item.deleted) {
        if (item.id.clock < (tr.beforeState.get(item.id.client) ?? 0) && Y.isDeleted(tr.deleteSet, item.id)) {
          edits.removed.add(key)
          if (live) touch(idOf(live))
          else gone = true
        }
        continue
      }
      if (gone || item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0)) touch(idOf(item))
      gone = false
      live = item
    }
  }
}

// ---------------------------------------------------------------------------
// index passes
// ---------------------------------------------------------------------------

/** Runs an index pass: what it logs is whose `edits` says. `sections`: the ids of the top-level blocks of each section. */
export function indexingAs<T>(pageId: string, edits: Edits, sections: ReadonlyMap<string, readonly string[]>, fn: () => Promise<T>): Promise<T> {
  const only = edits.authors.size === 1 ? [...edits.authors.values()][0] : NOBODY
  return scopes.run({ pages: new Set([pageId]), actor: only.actor, pass: { edits, sections }, outer: undefined }, fn)
}

/** The one author of everything the pass or the write in progress changes. */
export function authorOfAll(pageId: string): Author {
  const s = scopeOf(pageId)
  if (!s?.pass) return s?.actor ? { actor: s.actor, typedBy: null } : NOBODY
  const { authors } = s.pass.edits
  return authors.size === 1 ? [...authors.values()][0] : NOBODY
}

function onlyOne(edits: Edits, keys: Iterable<string>): Author {
  const list = [...new Set(keys)]
  return (list.length === 1 && edits.authors.get(list[0])) || NOBODY
}

/** Whose the change of a section is (`gone`: the page has it no more). */
export function authorOfSection(pageId: string, anchor: string, gone: boolean): Author {
  const pass = scopeOf(pageId)?.pass
  if (!pass || pass.edits.authors.size <= 1) return authorOfAll(pageId)
  const { anywhere } = pass.edits
  if (gone) return onlyOne(pass.edits, [...pass.edits.removed, ...anywhere])
  return onlyOne(pass.edits, [...anywhere, ...(pass.sections.get(anchor) ?? []).flatMap((id) => [...(pass.edits.touched.get(id) ?? [])])])
}

/** Whose the change of a top-level block is, as an actor (typing has no client). */
export function actorOfBlock(pageId: string, blockId: string | null | undefined): EditActor | null {
  const pass = scopeOf(pageId)?.pass
  const a = pass && pass.edits.authors.size > 1 ? onlyOne(pass.edits, [...pass.edits.anywhere, ...((blockId && pass.edits.touched.get(blockId)) || [])]) : authorOfAll(pageId)
  return a.actor ?? (a.typedBy ? { userId: a.typedBy, via: null } : null)
}

// ---------------------------------------------------------------------------
// who types
// ---------------------------------------------------------------------------

/**
 * People typing in the browser editor, per page (docs/adr/1002-*): the collab `onChange` hook notes who changed the
 * document, to leave the editors themselves out of "page you follow changed". Bounded and short-lived.
 */
const LIVE_TTL_MS = 2 * 60_000
const MAX_LIVE_PAGES = 5_000
const live = new Map<string, Map<string, number>>()

export function noteLiveEdit(pageId: string, userId: string, now = Date.now()): void {
  let m = live.get(pageId)
  if (!m) {
    if (live.size >= MAX_LIVE_PAGES) {
      const oldest = live.keys().next().value
      if (oldest !== undefined) live.delete(oldest)
    }
    m = new Map()
    live.set(pageId, m)
  }
  m.delete(userId)
  m.set(userId, now)
}

/** Users who typed in the page within the last two minutes, most recent last. */
export function liveEditors(pageId: string, now = Date.now()): string[] {
  const m = live.get(pageId)
  if (!m) return []
  for (const [u, at] of m) if (now - at > LIVE_TTL_MS) m.delete(u)
  if (m.size === 0) {
    live.delete(pageId)
    return []
  }
  return [...m.keys()]
}
