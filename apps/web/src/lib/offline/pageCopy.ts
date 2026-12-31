// A page's device copy bound to its Y.Doc (docs/adr/2200-*).
//
// - load(): applies the stored updates to the (empty) doc before the provider exists, so nothing of
//   it counts as a local edit and the editor shows it at once, also offline.
// - Every doc update after that is appended (batched); a local one (origin not the provider) bumps
//   this session's counter, which marks the copy as holding unsent edits.
// - uploaded(): the provider is back at 0 unsynced changes: the server has this session's edits and the ones it
//   adopted from the device at load, in memory. confirmed(): it has them in its database (docs/adr/3110-*); only then
//   are their counters cleared, compare-and-delete, so a newer edit stored meanwhile (or another tab's) stays marked.
// - `onlyUnsent` (the setting is off, docs/adr/3111-*): nothing is written until there is an edit; then the whole document
//   goes in once and what follows is appended, and the record goes when the server has stored its last edit.
// - Write failures (quota, blocked IndexedDB) never stop editing: `state` turns 'failed' and the
//   leave guard is armed again (the edits then live only in this tab, as before 0.18).
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION } from '@inkling/shared'
import { changedIn, isCanvas, REBASE_ORIGIN, type Base } from './reviveCanvas'
import { applyClear, hasPending, OfflineStoreError, subtractPending, type DocRecord, type OfflineStore, type PendingClients } from './store'

/** Origin of the updates load() applies (not an edit). */
export const LOAD_ORIGIN = Symbol('offline-load')

/** Fold stored updates into one after this many appends. */
export const COMPACT_AFTER = 64
/** Batch window for appends (ms). Typing produces one update per keystroke. */
export const APPEND_BATCH_MS = 120
/** The same with the setting off, where every open page writes while somebody types. */
export const UNSENT_BATCH_MS = 400

export type CopyState = 'idle' | 'stored' | 'failed'

export type PageCopy = {
  /** applies the stored copy; returns what it found */
  load: () => Promise<DocRecord | null>
  /** starts writing doc updates (call after load, before the provider is created) */
  start: (isRemote: (origin: unknown) => boolean) => void
  /** start() was called: the provider that uses it disposes it */
  started: () => boolean
  /** local edits, this session's or adopted from the device, that the server has not said are in its database */
  pending: () => boolean
  /** some of them have not even been acknowledged */
  unsent: () => boolean
  /** the provider has no unacknowledged change: what that covers, for confirmed() */
  uploaded: () => PendingClients
  /** notes on the device that a server has these in memory (they stay pending) */
  keepSent: (mark: PendingClients) => void
  /** state vector of the document now: what a question to the server is about */
  now: () => Uint8Array
  /** how many updates of others came in */
  received: () => number
  /** the server has these in its database (`stored`: its state vector there): clear them. An empty mark only notes `stored`. */
  confirmed: (mark: PendingClients, stored?: Uint8Array) => Promise<void>
  /** both at once, for a server that does not say when it has stored (0.36 and older) */
  acked: () => Promise<void>
  /** generation of the content now in the doc, and what the server has in its database */
  setGen: (gen: number, stored?: Uint8Array) => void
  /** state vector of what the server last said is in its database (null: it never did) */
  stored: () => Uint8Array | null
  gen: () => number | null
  localClients: () => Set<number>
  /** of a canvas: what the cards and lines with pending edits were before them (docs/adr/3146-*) */
  base: () => Base
  /** right before a change by `rebase`, which says itself what the cards were */
  setBase: (base: Base) => void
  /** document schema of the oldest app whose unsent edits the copy holds (this build's when none) (docs/adr/2425-*) */
  schema: () => number
  setTitle: (title: string) => void
  /** writes everything queued; resolves when stored (or failed) */
  flush: () => Promise<void>
  /** 'stored' once a write succeeded and none failed since */
  state: () => CopyState
  /** the setting is off and there is no unsent edit here, or nowhere to keep one: the page syncs as without a copy */
  idle: () => boolean
  /** pending edits are all written to the device: what is there is enough to bring them back */
  durable: () => boolean
  /**
   * Closing the tab does not have to ask. With the setting off it asks about edits no server has had, as it always did:
   * they would come back, but not if the session ends before (docs/adr/3111-*).
   */
  leaveSafe: () => boolean
  subscribe: (fn: () => void) => () => void
  dispose: () => void
}

export function createPageCopy(opts: {
  store: OfflineStore
  userId: string
  pageId: string
  wsId: string
  doc: Y.Doc
  /** this tab's editing session (random) */
  session: string
  title?: string
  /** returns false while the device setting is off: nothing is written */
  enabled?: () => boolean
  /** keep edits only until the server has stored them */
  onlyUnsent?: boolean
  onError?: (err: OfflineStoreError) => void
}): PageCopy {
  const { store, userId, pageId, wsId, doc, session } = opts
  let title = opts.title ?? ''
  let gen: number | null = null
  let count = 0 // local edits of this session (monotonic: the stored counter is compared against it)
  let writtenCount = 0 // local edits of this session already stored
  let ackedCount = 0 // local edits of this session the server acknowledged
  let storedCount = 0 // local edits of this session the server has in its database
  let adopted: PendingClients = {}
  let adoptedSent: PendingClients = {}
  let vector: Uint8Array | null = null
  const temp = !!opts.onlyUnsent
  // temp: the record lacks something of the document, or is not there, or may go without this tab: the next write is the whole
  // document. An edit alone could be a piece that fits nowhere. Whenever nothing is pending this is true.
  let needBase = temp
  let made: string | undefined // which record it was, as the store says
  let received = 0
  let localClients = new Set<number>()
  // schema of the unsent edits adopted from the device (this session's are this build's)
  let adoptedSchema = DOC_SCHEMA_VERSION
  let base: Base = new Map()
  /** baseKey → this session's edit that changed it last */
  let baseAt = new Map<string, number>()
  let queue: Uint8Array[] = []
  let queueLocal = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let chain: Promise<void> = Promise.resolve()
  let state: CopyState = 'idle'
  let failed = false
  let appends = 0
  let disposed = false
  let startedFlag = false
  let isRemote: (origin: unknown) => boolean = () => false
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const l of listeners) l()
  }
  const enabled = () => !disposed && (opts.enabled ? opts.enabled() : true)

  const fail = (err: unknown) => {
    const e = err instanceof OfflineStoreError ? err : new OfflineStoreError('failed', String(err))
    failed = true
    needBase = temp
    state = 'failed'
    opts.onError?.(e)
    emit()
  }

  const write = (fn: () => Promise<void>) => {
    chain = chain.then(fn).catch(fail)
    return chain
  }

  const flushNow = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!queue.length) return chain
    const updates = queue
    const local = queueLocal
    const n = count
    queue = []
    queueLocal = false
    if (!enabled()) {
      needBase = temp
      return chain
    }
    return write(async () => {
      // Nothing of this tab is in the record (any more), and this brings nothing that waits: somebody else's words, or an
      // edit the server has stored meanwhile. A record made for it would have nobody to delete it.
      if (temp && needBase && (!local || n <= storedCount)) return
      const meta = {
        wsId,
        title,
        ...(temp ? { temp: true as const, gen, ...(vector ? { stored: vector } : {}) } : {}),
        ...(local ? { local: { session, count: n, client: doc.clientID, schema: DOC_SCHEMA_VERSION, ...(base.size ? { base: new Map(base) } : {}) } } : {}),
      }
      const whole = needBase
      needBase = false // now, not after the write: what is passed over meanwhile sets it again
      const record = await store.append(userId, pageId, whole ? Y.encodeStateAsUpdate(doc) : updates.length === 1 ? updates[0] : Y.mergeUpdates(updates), meta)
      // another tab let go of the record in between, and this is a new one
      if (temp && !whole && record.made !== made) await store.append(userId, pageId, Y.encodeStateAsUpdate(doc), meta)
      made = record.made
      if (local) writtenCount = Math.max(writtenCount, n)
      if (!failed) state = 'stored'
      appends++
      if (appends >= COMPACT_AFTER) {
        appends = 0
        await store.compact(userId, pageId, (all) => Y.mergeUpdates(all))
      }
      emit()
    })
  }

  const onUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === LOAD_ORIGIN || disposed) return
    const local = !isRemote(origin)
    if (!local) received++
    if (temp && !local && !pending()) {
      needBase = true
      return
    }
    queue.push(update)
    if (local) {
      count++
      queueLocal = true
      localClients.add(doc.clientID)
      emit()
    }
    // a canvas has waited for the typing to rest already, and a drag comes as one change
    if (!timer) timer = setTimeout(() => void flushNow(), temp ? (isCanvas(doc) ? 0 : UNSENT_BATCH_MS) : APPEND_BATCH_MS)
  }

  // the last moment the old value of a card can be read; the edit itself is counted by onUpdate, which comes next
  const onChange = (tr: Y.Transaction) => {
    if (disposed || tr.origin === LOAD_ORIGIN || tr.origin === REBASE_ORIGIN || isRemote(tr.origin) || !tr.changed.size || !isCanvas(doc)) return
    for (const [key, was, added] of changedIn(tr)) {
      // made again after it was deleted here: a new card
      if (base.get(key) === undefined || added) base.set(key, was)
      baseAt.set(key, count + 1)
    }
  }

  const pending = () => count > storedCount || hasPending({ pending: adopted })

  const durable = () => !failed && state === 'stored' && writtenCount >= count && queue.length === 0

  const uploaded = () => {
    ackedCount = count
    adoptedSent = { ...adopted }
    // every local edit so far and everything adopted at load
    return { ...adopted, ...(count > storedCount ? { [session]: count } : {}) }
  }

  const confirmed = async (mark: PendingClients, stored?: Uint8Array) => {
    if (stored) vector = stored
    if (!Object.keys(mark).length) {
      if (stored && !temp && enabled()) await write(() => store.patch(userId, pageId, { wsId, stored, existing: true }))
      return
    }
    const mine = mark[session] ?? storedCount
    if (needBase && mine === count && !hasPending({ pending: adopted })) {
      // stored there before it was written here
      if (timer) clearTimeout(timer)
      timer = null
      queue = []
      queueLocal = false
      writtenCount = Math.max(writtenCount, count)
      state = failed ? state : 'stored'
    } else {
      await flushNow()
      if (!enabled()) return
      await write(async () => {
        await store.clearPending(userId, pageId, mark, stored)
        // nothing of this tab holds the record any more
        if (temp && writtenCount <= mine) needBase = true
      })
    }
    // only what this call covered: edits typed while it ran stay counted
    const r = { pending: { ...adopted }, localClients: [] as number[] }
    applyClear(r as DocRecord, mark)
    adopted = r.pending
    storedCount = Math.max(storedCount, mine)
    if (!Object.keys(adopted).length) {
      adoptedSchema = DOC_SCHEMA_VERSION
      localClients = new Set(count > storedCount ? [doc.clientID] : [])
      if (count <= storedCount) base.clear()
      // undefined and not gone: the next write takes it off the record too
      else for (const k of base.keys()) if ((baseAt.get(k) ?? 0) <= storedCount) base.set(k, undefined)
    }
    emit()
  }

  return {
    async load() {
      let stored: Awaited<ReturnType<OfflineStore['getDoc']>> = null
      try {
        stored = await store.getDoc(userId, pageId)
      } catch (err) {
        fail(err)
        return null
      }
      // a clean one is another window's, where the setting is on
      if (!stored || (temp && !hasPending(stored.record))) return null
      needBase = false
      made = stored.record.made
      if (stored.updates.length) {
        Y.applyUpdate(doc, stored.updates.length === 1 ? stored.updates[0] : Y.mergeUpdates(stored.updates), LOAD_ORIGIN)
      }
      gen = stored.record.gen
      if (stored.record.title) title = title || stored.record.title
      adopted = { ...stored.record.pending }
      adoptedSent = { ...stored.record.sent }
      vector = stored.record.stored ?? null
      localClients = new Set(stored.record.localClients)
      base = new Map(stored.record.base)
      adoptedSchema = hasPending(stored.record) ? (stored.record.schema ?? 1) : DOC_SCHEMA_VERSION
      appends = stored.record.updates
      state = 'stored'
      void store.touch(userId, pageId, Date.now()).catch(() => {})
      emit()
      return stored.record
    },
    start(remote) {
      isRemote = remote
      startedFlag = true
      doc.on('afterTransaction', onChange)
      doc.on('update', onUpdate)
    },
    started: () => startedFlag,
    pending,
    unsent: () => count > ackedCount || hasPending({ pending: subtractPending(adopted, adoptedSent) }),
    uploaded,
    keepSent(sent) {
      if (!enabled() || !Object.keys(sent).length) return
      void flushNow()
      void write(async () => {
        if (!needBase) await store.patch(userId, pageId, { wsId, sent, existing: true })
      })
    },
    now: () => Y.encodeStateVector(doc),
    received: () => received,
    confirmed,
    acked: () => confirmed(uploaded()),
    setGen(g, stored) {
      gen = g
      if (stored) vector = stored
      if (!enabled()) return
      const meta = { wsId, title, gen: g, ...(stored ? { stored } : {}) }
      void write(async () => {
        if (!needBase) await store.patch(userId, pageId, temp ? { ...meta, existing: true } : meta)
      })
    },
    stored: () => vector,
    gen: () => gen,
    localClients: () => new Set(localClients),
    base: () => base,
    setBase(b) {
      base = b
      baseAt = new Map([...b.keys()].map((k) => [k, count + 1]))
    },
    schema: () => (hasPending({ pending: adopted }) ? Math.min(adoptedSchema, DOC_SCHEMA_VERSION) : DOC_SCHEMA_VERSION),
    setTitle(t) {
      title = t
    },
    flush: () => flushNow(),
    state: () => state,
    idle: () => temp && (failed || !pending()),
    durable,
    leaveSafe: () => !temp && durable(),
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    dispose() {
      void flushNow()
      disposed = true
      doc.off('afterTransaction', onChange)
      doc.off('update', onUpdate)
      listeners.clear()
    },
  }
}

/**
 * What a recovery item keeps (docs/adr/2201-*): this tab's document merged with everything stored for
 * the page, so another tab's unsent edits on the same page go into the item too before the copy is
 * deleted.
 */
export async function recoveryState(store: OfflineStore, userId: string, pageId: string, doc: Y.Doc): Promise<Uint8Array> {
  const own = Y.encodeStateAsUpdate(doc)
  try {
    const stored = await store.getDoc(userId, pageId)
    return stored && stored.updates.length ? Y.mergeUpdates([...stored.updates, own]) : own
  } catch {
    return own
  }
}
