// Offline copies on this device (docs/adr/2200-*, 2201-*).
//
// The storage layer behind an interface: the browser uses IndexedDB (idbStore.ts), node tests use the
// memory store below. Everything is keyed by the signed-in user, and the store has one owner at a
// time (meta 'owner'): a different user signing in wipes it before anything is read (ADR 2203). What
// stays is text the server never got, the pages written here (ADR 3042), out of reach for anybody else.
//
// A page's copy is a list of Yjs updates (append-only, so two tabs never overwrite each other's
// writes) plus one record with what the reconcile step needs: the server's document generation the
// copy was made from, and which local clients still hold edits the server has not acknowledged.
import type { NewPage } from './newPages'
import type { Base } from './reviveCanvas'

/**
 * Editing session (one tab's Y.Doc) → number of local edits it has stored. A counter, not a Yjs clock:
 * a delete-only edit does not advance the clock (ADR 1920), but it is an edit the server must get.
 */
export type PendingClients = Record<string, number>

export type DocRecord = {
  userId: string
  pageId: string
  wsId: string
  /** title when last seen, for the recovery and storage lists */
  title: string
  /** server document generation the stored state descends from (null = never synced) */
  gen: number | null
  /** local edits stored on this device and not acknowledged by the server */
  pending: PendingClients
  /** Yjs clientIDs that made those edits (their ops may be missing on the server; lineage check skips them) */
  localClients: number[]
  /**
   * Lowest document schema among the apps that made the pending edits (docs/adr/2425-*); absent on
   * copies written by 0.19 and older, which count as 1. Meaningless while nothing is pending.
   */
  schema?: number
  /**
   * Of `pending`: what a server has taken into memory but not yet said to be in its database (docs/adr/3110-*). It is
   * kept like the rest, a server that dies loses it, but nobody needs to be told that it waits.
   */
  sent?: PendingClients
  /** State vector of what the server last said is in its database. Absent: it never said, or the copy is of 0.36 or older. */
  stored?: Uint8Array
  /** Of a canvas: what the cards and lines with pending edits were before them (docs/adr/3146-*). */
  base?: Base
  /** Another one for each record made under the same page: a tab sees that its record went and this is a new one. */
  made?: string
  /** Kept only until the server has stored it: the setting is off, and the record goes with its last pending edit (docs/adr/3111-*). */
  temp?: true
  /** sum of the stored updates' byte lengths */
  bytes: number
  /** number of stored updates (compaction folds them into one) */
  updates: number
  /** last time the page was opened (eviction order) */
  openedAt: number
  /** last write */
  savedAt: number
}

/** A copy that was not merged (generation changed, page trashed, edit right lost): kept for the user. */
export type RecoveryItem = {
  id: string
  userId: string
  pageId: string
  wsId: string
  title: string
  reason: RecoveryReason
  /** full Yjs state of the device copy at the time */
  state: Uint8Array
  createdAt: number
  /** Yjs clientIDs that made its unsent edits: which paragraphs are this person's (docs/adr/3044-*). Absent on items of 0.29 and older. */
  localClients?: number[]
  /** of a canvas: what the changed cards and lines were before (docs/adr/3146-*) */
  base?: Base
}

/** `both`: the canvas has the rest, only the words that somebody else changed too are in the item (docs/adr/3146-*) */
export type RecoveryReason = 'restored' | 'replaced' | 'trashed' | 'readonly' | 'outdated' | 'unplaced' | 'both'

/** How long the unsent pages of somebody who is not signed in here stay (docs/adr/3042-*). */
export const KEEP_UNSENT_MS = 30 * 24 * 3_600_000

export type StoredDoc = { record: DocRecord; updates: Uint8Array[] }

/** Thrown by a store whose writes failed (quota, blocked IndexedDB). Callers keep editing. */
export class OfflineStoreError extends Error {
  kind: 'quota' | 'unavailable' | 'failed'
  constructor(kind: 'quota' | 'unavailable' | 'failed', message: string) {
    super(message)
    this.kind = kind
    this.name = 'OfflineStoreError'
  }
}

export interface OfflineStore {
  /** The user whose copies the store holds (null = empty). */
  owner(): Promise<string | null>
  /**
   * Records `userId` as the owner. When the store was somebody else's or nobody's, everything goes first
   * except pages the server never got (docs/adr/3042-*).
   */
  claim(userId: string): Promise<void>
  /**
   * Deletes every copy, snapshot and recovery item of every user, and the owner. `keep` names the users
   * whose pages that the server never got stay (docs/adr/3042-*). Says whether anything stayed.
   */
  wipe(keep?: (userId: string) => boolean): Promise<boolean>

  /** Pages made on this device that the server does not have in full yet (docs/adr/3041-*). */
  listNew(userId: string): Promise<NewPage[]>
  /** The record and the text of a new page, in one transaction; `dropSnapshot`: what it was written from goes with it. */
  addNew(userId: string, page: NewPage, body: { update: Uint8Array; meta: AppendMeta } | null, dropSnapshot?: string): Promise<void>
  /** Changes the record as it is now (null: deletes it) in one transaction; the record after it. */
  changeNew(userId: string, id: string, fn: (cur: NewPage) => NewPage | null): Promise<NewPage | null>

  getDoc(userId: string, pageId: string): Promise<StoredDoc | null>
  listDocs(userId: string): Promise<DocRecord[]>
  /**
   * Appends one update and updates the record in the same transaction. `pending` entries are merged
   * (max clock per client); `meta` fields overwrite.
   */
  append(
    userId: string,
    pageId: string,
    update: Uint8Array,
    meta: AppendMeta,
  ): Promise<DocRecord>
  /**
   * Replaces the updates with one merged update. `fold` receives the updates stored right now (inside
   * the same transaction, so an append from another tab is either folded in or lands after) and
   * returns the merged state; `meta` overwrites record fields.
   */
  compact(userId: string, pageId: string, fold: (updates: Uint8Array[]) => Uint8Array): Promise<DocRecord | null>
  /** Overwrites record fields (creates the record when missing, unless `existing`). */
  patch(userId: string, pageId: string, meta: PatchMeta): Promise<void>
  /**
   * Drops pending entries whose stored clock is ≤ the acknowledged clock (compare-and-delete). `stored`: what the server
   * said is in its database. A `temp` record without pending entries goes: null.
   */
  clearPending(userId: string, pageId: string, acked: PendingClients, stored?: Uint8Array): Promise<DocRecord | null>
  touch(userId: string, pageId: string, at: number): Promise<void>
  deleteDoc(userId: string, pageId: string): Promise<void>

  putSnapshot(userId: string, key: string, value: unknown): Promise<void>
  getSnapshot<T>(userId: string, key: string): Promise<T | null>
  /** Snapshots whose key starts with `prefix`. */
  listSnapshots<T>(userId: string, prefix: string): Promise<{ key: string; value: T }[]>
  /** Deletes a snapshot; with `same`, only while its value still passes. */
  deleteSnapshot<T>(userId: string, key: string, same?: (value: T) => boolean): Promise<void>

  /** Adds an item, or gives back the one that is there with the same content. */
  addRecovery(item: Omit<RecoveryItem, 'id'>): Promise<RecoveryItem>
  listRecovery(userId: string): Promise<RecoveryItem[]>
  deleteRecovery(userId: string, id: string): Promise<void>
}

/**
 * The same words of the same page, kept for the same reason: the page open in a tab and the upload behind it can both come to keep a copy
 * (docs/adr/3158-*). Looked up in the transaction that adds, so that two at once leave one item.
 */
export function sameRecovery(a: Omit<RecoveryItem, 'id'>, b: Omit<RecoveryItem, 'id'>): boolean {
  return (
    a.userId === b.userId && a.pageId === b.pageId && a.reason === b.reason &&
    a.state.length === b.state.length && a.state.every((x, i) => x === b.state[i])
  )
}

export type PatchMeta = {
  wsId: string
  title?: string
  gen?: number | null
  stored?: Uint8Array
  /** merged into the record's, for entries that are still pending */
  sent?: PendingClients
  existing?: true
}

export type AppendMeta = {
  wsId: string
  title?: string
  gen?: number | null
  stored?: Uint8Array
  /** a record this append makes is `temp`; one that is there stays what it is. Without it a `temp` one becomes a full copy. */
  temp?: true
  /**
   * a local edit: the session's counter after it, the Yjs clientID that made it and the document
   * schema of the app that made it (docs/adr/2425-*). `others`: clients whose text a new page brings along.
   * `base`: written over the record's, undefined takes an entry off.
   */
  local?: { session: string; count: number; client: number; schema?: number; others?: number[]; base?: Base }
}

export function mergePending(a: PendingClients, b: PendingClients | undefined): PendingClients {
  if (!b) return a
  const out = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, v)
  return out
}

/** `pending` minus the entries `acked` covers (acked clock ≥ stored clock). */
export function subtractPending(pending: PendingClients, acked: PendingClients): PendingClients {
  const out: PendingClients = {}
  for (const [k, v] of Object.entries(pending)) {
    const a = acked[k]
    if (a === undefined || a < v) out[k] = v
  }
  return out
}

export const hasPending = (r: Pick<DocRecord, 'pending'> | null | undefined) =>
  !!r && Object.keys(r.pending).length > 0

/** Whether some of them never reached a server. */
export const hasUnsent = (r: Pick<DocRecord, 'pending' | 'sent'> | null | undefined) =>
  !!r && Object.keys(subtractPending(r.pending, r.sent ?? {})).length > 0

function newRecord(userId: string, pageId: string, wsId: string, now: number): DocRecord {
  return {
    userId,
    pageId,
    wsId,
    title: '',
    gen: null,
    pending: {},
    localClients: [],
    bytes: 0,
    updates: 0,
    openedAt: now,
    savedAt: now,
  }
}

export const copyRecord = (r: DocRecord): DocRecord => ({ ...r, pending: { ...r.pending }, localClients: [...r.localClients], ...(r.sent ? { sent: { ...r.sent } } : {}) })

let seq = 0
const newId = () => `${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`

/** Record changes of one append (shared by both stores, so they behave the same). `fresh`: the record was made for it. */
export function applyAppend(r: DocRecord, update: Uint8Array, meta: AppendMeta, at: number, fresh: boolean): void {
  applyPatch(r, meta)
  r.made ??= newId()
  if (!meta.temp) delete r.temp
  else if (fresh) r.temp = true
  if (meta.local) {
    // the copy's pending edits are as old as the oldest app that made one of them (absent = 1)
    const schema = meta.local.schema ?? 1
    r.schema = Object.keys(r.pending).length === 0 ? schema : Math.min(r.schema ?? 1, schema)
    r.pending = mergePending(r.pending, { [meta.local.session]: meta.local.count })
    r.localClients = [...new Set([...r.localClients, meta.local.client, ...(meta.local.others ?? [])])]
    if (meta.local.base) r.base = new Map([...(r.base ?? []), ...meta.local.base].filter(([k]) => meta.local!.base!.get(k) !== undefined || !meta.local!.base!.has(k)))
  }
  r.bytes += update.byteLength
  r.savedAt = at
}

export function applyPatch(r: DocRecord, meta: Omit<PatchMeta, 'existing'>): void {
  r.wsId = meta.wsId
  if (meta.title !== undefined && meta.title !== '') r.title = meta.title
  if (meta.gen !== undefined) r.gen = meta.gen
  if (meta.stored) r.stored = meta.stored
  if (meta.sent) r.sent = mergePending(r.sent ?? {}, Object.fromEntries(Object.entries(meta.sent).filter(([k]) => r.pending[k] !== undefined)))
}

/** Compare-and-delete of acknowledged sessions; once nothing is pending the local clients are on the server too. */
export function applyClear(r: DocRecord, acked: PendingClients, stored?: Uint8Array): void {
  r.pending = subtractPending(r.pending, acked)
  if (stored) r.stored = stored
  if (Object.keys(r.pending).length === 0) {
    r.localClients = []
    delete r.schema
    delete r.sent
    delete r.base
  }
}

/** What of a store outlives its owner (docs/adr/3042-*). */
export function outlives(newPages: { userId: string; page: NewPage }[], keep: (userId: string) => boolean, now: number) {
  const pages = newPages.filter((n) => keep(n.userId) && now - n.page.createdAt < KEEP_UNSENT_MS)
  const ids = new Set(pages.map((n) => `${n.userId} ${n.page.id}`))
  return {
    pages,
    doc: (userId: string, pageId: string) => ids.has(`${userId} ${pageId}`),
    recovery: (r: RecoveryItem) => r.reason === 'unplaced' && keep(r.userId) && now - r.createdAt < KEEP_UNSENT_MS,
  }
}

/**
 * In-memory store for tests (and the fallback when IndexedDB is unavailable is *no* store, not this
 * one: a memory copy would make "stored on this device" a lie). `failWith` makes every write throw.
 */
export function createMemoryStore(opts: { now?: () => number } = {}): OfflineStore & {
  failWith: OfflineStoreError | null
  /** bytes per user (tests) */
  dump: () => { docs: Map<string, StoredDoc>; snapshots: Map<string, unknown>; recovery: Map<string, RecoveryItem> }
} {
  const now = opts.now ?? (() => Date.now())
  let owner: string | null = null
  const docs = new Map<string, StoredDoc>()
  const snapshots = new Map<string, unknown>()
  const recovery = new Map<string, RecoveryItem>()
  const news = new Map<string, { userId: string; page: NewPage }>()
  const key = (u: string, p: string) => `${u}\u0000${p}`
  const store = {
    failWith: null as OfflineStoreError | null,
    dump: () => ({ docs, snapshots, recovery }),
    check() {
      if (store.failWith) throw store.failWith
    },
    /** tests: who owns the store (the IndexedDB store keeps it in its meta store) */
    async owner() {
      return owner
    },
    async claim(userId: string) {
      store.check()
      if (owner !== userId) await store.wipe(() => true)
      owner = userId
    },
    async wipe(keep: (userId: string) => boolean = () => false) {
      const stays = outlives([...news.values()], keep, now())
      for (const [k, d] of docs) if (!stays.doc(d.record.userId, d.record.pageId)) docs.delete(k)
      snapshots.clear()
      for (const [k, r] of recovery) if (!stays.recovery(r)) recovery.delete(k)
      news.clear()
      for (const n of stays.pages) news.set(key(n.userId, n.page.id), n)
      owner = null
      return news.size + recovery.size > 0
    },
    async listNew(userId: string) {
      return [...news.values()].filter((n) => n.userId === userId).map((n) => structuredClone(n.page))
    },
    async addNew(userId: string, page: NewPage, body: { update: Uint8Array; meta: AppendMeta } | null, dropSnapshot?: string) {
      store.check()
      if (owner !== userId) throw new OfflineStoreError('failed', 'store owned by another user')
      if (news.has(key(userId, page.id))) return
      news.set(key(userId, page.id), { userId, page: structuredClone(page) })
      if (body) await store.append(userId, page.id, body.update, body.meta)
      if (dropSnapshot) snapshots.delete(key(userId, dropSnapshot))
    },
    async changeNew(userId: string, id: string, fn: (cur: NewPage) => NewPage | null) {
      store.check()
      if (owner !== userId) throw new OfflineStoreError('failed', 'store owned by another user')
      const cur = news.get(key(userId, id))
      if (!cur) return null
      const next = fn(structuredClone(cur.page))
      if (next) news.set(key(userId, id), { userId, page: next })
      else news.delete(key(userId, id))
      return next
    },
    async getDoc(userId: string, pageId: string) {
      const d = docs.get(key(userId, pageId))
      return d ? { record: copyRecord(d.record), updates: [...d.updates] } : null
    },
    async listDocs(userId: string) {
      return [...docs.values()].filter((d) => d.record.userId === userId).map((d) => copyRecord(d.record))
    },
    async append(userId: string, pageId: string, update: Uint8Array, meta: AppendMeta) {
      store.check()
      // like the IndexedDB store: a write for someone who no longer owns the store is dropped
      if (owner !== userId) throw new OfflineStoreError('failed', 'store owned by another user')
      const k = key(userId, pageId)
      const fresh = !docs.has(k)
      const d = docs.get(k) ?? { record: newRecord(userId, pageId, meta.wsId, now()), updates: [] }
      d.updates.push(update)
      applyAppend(d.record, update, meta, now(), fresh)
      d.record.updates = d.updates.length
      docs.set(k, d)
      return copyRecord(d.record)
    },
    async compact(userId: string, pageId: string, fold: (u: Uint8Array[]) => Uint8Array) {
      store.check()
      const d = docs.get(key(userId, pageId))
      if (!d) return null
      const merged = fold(d.updates)
      d.updates = [merged]
      d.record.bytes = merged.byteLength
      d.record.updates = 1
      return copyRecord(d.record)
    },
    async patch(userId: string, pageId: string, { existing, ...meta }: PatchMeta) {
      store.check()
      if (owner !== userId) throw new OfflineStoreError('failed', 'store owned by another user')
      const k = key(userId, pageId)
      if (existing && !docs.has(k)) return
      const d = docs.get(k) ?? { record: newRecord(userId, pageId, meta.wsId, now()), updates: [] }
      applyPatch(d.record, meta)
      if (!existing) delete d.record.temp
      docs.set(k, d)
    },
    async clearPending(userId: string, pageId: string, acked: PendingClients, stored?: Uint8Array) {
      store.check()
      const d = docs.get(key(userId, pageId))
      if (!d) return null
      applyClear(d.record, acked, stored)
      if (d.record.temp && !hasPending(d.record)) {
        docs.delete(key(userId, pageId))
        return null
      }
      return copyRecord(d.record)
    },
    async touch(userId: string, pageId: string, at: number) {
      const d = docs.get(key(userId, pageId))
      if (d) d.record.openedAt = at
    },
    async deleteDoc(userId: string, pageId: string) {
      docs.delete(key(userId, pageId))
    },
    async listSnapshots<T>(userId: string, prefix: string) {
      const from = key(userId, prefix)
      return [...snapshots].filter(([k]) => k.startsWith(from)).map(([k, v]) => ({ key: k.slice(userId.length + 1), value: structuredClone(v) as T }))
    },
    async deleteSnapshot<T>(userId: string, k: string, same?: (value: T) => boolean) {
      const v = snapshots.get(key(userId, k))
      if (v !== undefined && (!same || same(v as T))) snapshots.delete(key(userId, k))
    },
    async putSnapshot(userId: string, k: string, value: unknown) {
      store.check()
      if (owner !== userId) throw new OfflineStoreError('failed', 'store owned by another user')
      snapshots.set(key(userId, k), structuredClone(value))
    },
    async getSnapshot<T>(userId: string, k: string) {
      const v = snapshots.get(key(userId, k))
      return v === undefined ? null : (structuredClone(v) as T)
    },
    async addRecovery(item: Omit<RecoveryItem, 'id'>) {
      store.check()
      const there = [...recovery.values()].find((r) => sameRecovery(r, item))
      if (there) return there
      const full = { ...item, id: newId() }
      recovery.set(full.id, full)
      return full
    },
    async listRecovery(userId: string) {
      return [...recovery.values()].filter((r) => r.userId === userId).sort((a, b) => b.createdAt - a.createdAt)
    },
    async deleteRecovery(userId: string, id: string) {
      const r = recovery.get(id)
      if (r && r.userId === userId) recovery.delete(id)
    },
  }
  return store
}

export const _newIdForTests = newId
