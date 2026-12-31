// Offline copies: the one place that knows the store, the signed-in user and the device setting
// (docs/adr/2200-*, 2202-*, 2203-*). Components read `useOfflineStatus()`; api.ts calls the
// snapshot and wipe helpers; CollabEditor opens page copies through `openPageCopy()`.
import { useSyncExternalStore } from 'react'
import { createIdbStore, deleteIdbDatabase, hasIdbDatabase } from './idbStore'
import { fetchSyncCheck, setUntilMade } from './gate'
import { pickEvictions } from './limits'
import { createOutbox, type Server } from './outbox'
import { createPageCopy, recoveryState, type PageCopy } from './pageCopy'
import { defaultEnabled, isInstalledApp, readChoice, writeChoice } from './settings'
import { textIsStored } from './decide'
import { hasPending, hasUnsent, OfflineStoreError, type DocRecord, type OfflineStore, type RecoveryItem, type StoredDoc } from './store'
import type * as Y from 'yjs'

export type StorageState = 'off' | 'ok' | 'failed' | 'unavailable'

/**
 * A page whose edits are only on this device until somebody opens it (docs/adr/2780-*). `sent`: a server had them, only
 * its word that they are stored is missing (docs/adr/3110-*); looked after like the rest, but not worth a line.
 */
export type WaitingPage = { pageId: string; wsId: string; title: string; sent?: true }

export type OfflineStatus = {
  enabled: boolean
  storage: StorageState
  /** the browser says it has no network */
  offline: boolean
  /** the app was started from stored data (the server did not answer) */
  fromDevice: boolean
  /** pages with edits on this device that no server has had yet */
  pendingPages: number
  /** those of them no editor here is uploading, latest edit first */
  waiting: readonly WaitingPage[]
  recovery: number
  /** pages written here that the server refuses for now, and what it said */
  refused: { count: number; why: string } | null
  docs: number
  bytes: number
}

let state: OfflineStatus = {
  enabled: false,
  storage: 'off',
  offline: typeof navigator !== 'undefined' ? navigator.onLine === false : false,
  fromDevice: false,
  pendingPages: 0,
  waiting: [],
  recovery: 0,
  refused: null,
  docs: 0,
  bytes: 0,
}
const listeners = new Set<() => void>()
function set(patch: Partial<OfflineStatus>) {
  const next = { ...state, ...patch }
  if ((Object.keys(patch) as (keyof OfflineStatus)[]).every((k) => next[k] === state[k])) return
  state = next
  for (const l of listeners) l()
}
export const offlineStatus = () => state
export function subscribeOffline(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export function useOfflineStatus(): OfflineStatus {
  return useSyncExternalStore(subscribeOffline, offlineStatus, offlineStatus)
}

let storeFactory: () => Promise<OfflineStore> = createIdbStore
let storeExists: () => Promise<boolean> = hasIdbDatabase
let storePromise: Promise<OfflineStore | null> | null = null
let userId: string | null = null
/** page → how many editors and uploads of this tab hold it */
const openCount = new Map<string, number>()
const openPages = { has: (id: string) => openCount.has(id) }
let server: Server | null = null
/** the copies of the open pages: what they have queued is written when the tab is hidden or closed */
const openCopies = new Set<PageCopy>()

/**
 * The setting is at its default for a browser tab, off: no page is kept for reading, but an edit is until the server has
 * stored it (docs/adr/3111-*). Somebody who turned the setting off gets nothing kept at all.
 */
let onlyUnsent = false

/** Pages written here and texts nobody has open, on their way to the server (docs/adr/3041-*, 3044-*). */
export const outbox = createOutbox({
  store: () => heldStore(),
  user: () => userId,
  server: () => server,
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  isOpen: (id) => openCount.has(id),
  waiting: () => state.waiting,
  storageFailed,
  recount: () => void refreshCounts(),
})
setUntilMade(outbox.untilMade)

/** api.ts says how to reach the server; without it nothing is sent. */
export function connectOutbox(s: Server | null): void {
  server = s
}

// Another tab of this browser made, renamed or finished a page: read the list again.
let channel: BroadcastChannel | null = null
let hearing = false
function listenToTabs() {
  if (channel || typeof BroadcastChannel === 'undefined') return
  channel = new BroadcastChannel('inkling-new-pages')
  channel.onmessage = () => {
    hearing = true
    void outbox.load().finally(() => {
      hearing = false
    })
  }
  outbox.subscribe((e) => {
    if (!hearing && e.type === 'changed') channel?.postMessage(1)
  })
}

/** tests: use another store (memory) */
export function _setStoreFactoryForTests(f: () => Promise<OfflineStore>, enabled = true, exists = true, unsent = false) {
  onlyUnsent = unsent
  storeFactory = f
  storeExists = async () => exists
  storePromise = null
  userId = null
  set({ enabled, storage: enabled ? 'ok' : 'off' })
}

function enabledNow(): boolean {
  return defaultEnabled(readChoice(), isInstalledApp())
}

export function initOffline(): void {
  set({ enabled: enabledNow(), storage: enabledNow() ? 'ok' : 'off' })
  onlyUnsent = !state.enabled && readChoice() === null
  if (typeof window === 'undefined') return
  const flushAll = () => {
    for (const c of openCopies) void c.flush()
  }
  window.addEventListener('pagehide', flushAll)
  listenToTabs()
  const onNet = () => {
    set({ offline: navigator.onLine === false })
    if (navigator.onLine !== false) void outbox.run()
  }
  window.addEventListener('online', onNet)
  window.addEventListener('offline', onNet)
  // Another tab may have uploaded them since: look again when this one comes back into view.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return flushAll()
    if (state.waiting.length > 0) void refreshCounts()
    if (outbox.list().length > 0) void outbox.run()
  })
}

export function isOfflineEnabled(): boolean {
  return state.enabled
}

function storageFailed(err: unknown) {
  if (!state.enabled && !finishing) return // the page goes on as if nothing were kept
  const e = err instanceof OfflineStoreError ? err : new OfflineStoreError('failed', String(err))
  set({ storage: e.kind === 'unavailable' ? 'unavailable' : 'failed' })
}

/** The store, or null while the setting is off or IndexedDB cannot be used. */
export function getStore(): Promise<OfflineStore | null> {
  return state.enabled ? openStore() : Promise.resolve(null)
}

/**
 * The setting is off, and pages the signed-in person wrote here never reached the server: somebody else turned it
 * off after this person's session had ended (docs/adr/3042-*). The store serves until they are up, and nothing new
 * is kept.
 */
let finishing = false

/** The store for what is on this device already. */
const heldStore = (): Promise<OfflineStore | null> => (state.enabled || finishing || onlyUnsent ? openStore() : Promise.resolve(null))

/** The store whatever the setting says. With the setting off only if this browser has one: none is made then, unless `make`. */
async function storeLeftHere(make = false): Promise<OfflineStore | null> {
  if (!state.enabled && !make && !storePromise && !(await storeExists())) return null
  return openStore()
}

function openStore(): Promise<OfflineStore | null> {
  if (!storePromise) {
    storePromise = storeFactory().then(
      (s) => s,
      (err) => {
        storageFailed(err)
        return null
      },
    )
  }
  return storePromise
}

/** The store for something of `user` that is kept until the server has it (null: turned off, not usable, or not them any more). */
export const keepingStore = async (user: string): Promise<OfflineStore | null> => {
  const store = userId === user && (state.enabled || onlyUnsent) ? await openStore() : null
  return userId === user ? store : null
}

const adopted = new Set<() => void>()
/** Runs each time the server has said who is signed in and the store is theirs. */
export function onAdopt(fn: () => void): void {
  adopted.add(fn)
}

/** The user whose copies may be read and written (null before /auth/me answered or from the device). */
export const offlineUser = () => userId

/**
 * The server confirmed who is signed in: the store becomes theirs (another user's copies are deleted
 * first, ADR 2203) and their `me` is kept for an offline start.
 */
export async function adoptUser(me: { id: string }): Promise<void> {
  userId = me.id
  const store = await storeLeftHere(onlyUnsent)
  if (!store) return
  try {
    await store.claim(me.id)
    if (state.enabled) await store.putSnapshot(me.id, 'me', me)
    else if (onlyUnsent) finishing = false
    else if ((await store.listNew(me.id)).length + (await store.listRecovery(me.id)).length === 0) return
    else finishing = true
    await outbox.load()
    void refreshCounts().then(() => outbox.run())
    for (const fn of adopted) fn()
  } catch (err) {
    storageFailed(err)
  }
}

/** The `me` kept by the last online start, for starting without the server. */
export async function deviceMe<T>(): Promise<T | null> {
  const store = await getStore()
  if (!store) return null
  try {
    const owner = await store.owner()
    if (!owner) return null
    const me = await store.getSnapshot<T>(owner, 'me')
    if (me) {
      userId = owner
      set({ fromDevice: true })
      await outbox.load()
      void refreshCounts()
    }
    return me
  } catch {
    return null
  }
}

export async function saveSnapshot(key: string, value: unknown): Promise<void> {
  if (!userId) return
  const store = await getStore()
  if (!store) return
  try {
    await store.putSnapshot(userId, key, value)
  } catch (err) {
    storageFailed(err)
  }
}

export async function deviceSnapshot<T>(key: string): Promise<T | null> {
  if (!userId) return null
  const store = await getStore()
  if (!store) return null
  try {
    const v = await store.getSnapshot<T>(userId, key)
    if (v !== null) set({ fromDevice: true })
    return v
  } catch {
    return null
  }
}

/** The server answered again: stop saying the app runs from stored data, and send what waited for it. */
export function noteServerAnswered(): void {
  if (!state.fromDevice) return
  set({ fromDevice: false })
  void refreshCounts().then(() => outbox.run())
}

/**
 * After a start from stored data the lists are asked for again as soon as the network is back, not at the next poll: until
 * the server has answered the app says it is offline and does not offer what needs a connection. The first request after a
 * reconnect often still fails, so a few more follow while there is no answer.
 */
export function askWhenBack(ask: () => void, target: Pick<EventTarget, 'addEventListener'> = window, delays: readonly number[] = [0, 1_000, 3_000, 7_000]): void {
  let timers: ReturnType<typeof setTimeout>[] = []
  target.addEventListener('online', () => {
    timers.forEach(clearTimeout)
    timers = delays.map((ms) => setTimeout(() => state.fromDevice && ask(), ms))
  })
}

/** A fetch that failed without an HTTP answer (offline, server unreachable). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError
}

/**
 * Deletes every copy on this device: logout, a session the server no longer knows (expired,
 * "log out everywhere", password change), the setting turned off (ADR 2203).
 *
 * Pages the server never got stay for their author (ADR 3042) when nobody was asked: always those of another
 * account, and with 'expired' those of this one. A logout and "Delete now" asked, so this account's go.
 */
export async function wipeOffline(why: 'asked' | 'expired' = 'asked'): Promise<void> {
  const who = userId
  userId = null
  finishing = false
  outbox.reset()
  clearTimeout(settleTimer)
  let kept = false
  try {
    // also when it was not opened yet or the setting is off: it may hold what somebody else has not sent
    const store = await storeLeftHere()
    if (store) {
      const leaving = why === 'asked' ? (who ?? (await store.owner())) : null
      kept = await store.wipe((u) => u !== leaving)
    }
  } catch {
    // fall through to deleting the database
  }
  if (kept) {
    set({ pendingPages: 0, waiting: [], recovery: 0, refused: null, docs: 0, bytes: 0, fromDevice: false })
    return
  }
  if (storeFactory === createIdbStore && typeof indexedDB !== 'undefined') await deleteIdbDatabase()
  storePromise = null
  set({ pendingPages: 0, waiting: [], recovery: 0, refused: null, docs: 0, bytes: 0, fromDevice: false })
}

export async function setOfflineEnabled(on: boolean): Promise<void> {
  writeChoice(on ? 'on' : 'off')
  onlyUnsent = false
  if (!on) {
    await wipeOffline()
    set({ enabled: false, storage: 'off' })
    return
  }
  set({ enabled: true, storage: 'ok' })
}

/**
 * An edit written this recently may still be on its way up (another tab that is typing, a page just
 * left), so its page is counted as waiting only after that.
 */
export const SETTLE_MS = 10_000

export function waitingPages(
  docs: DocRecord[],
  open: Pick<ReadonlySet<string>, 'has'>,
  now: number,
  /** written here and not made on the server yet: nothing else can be sending it */
  unmade: (pageId: string) => boolean = () => false,
): { waiting: WaitingPage[]; unsettled: boolean } {
  const left = docs.filter((d) => hasPending(d) && !open.has(d.pageId)).sort((a, b) => b.savedAt - a.savedAt)
  const settled = left.filter((d) => unmade(d.pageId) || now - d.savedAt >= SETTLE_MS)
  return { waiting: settled.map((d) => ({ pageId: d.pageId, wsId: d.wsId, title: d.title, ...(hasUnsent(d) ? {} : { sent: true as const }) })), unsettled: settled.length < left.length }
}

let settleTimer: ReturnType<typeof setTimeout> | undefined
function setWaiting(next: WaitingPage[]) {
  if (JSON.stringify(next) !== JSON.stringify(state.waiting)) set({ waiting: next })
}

/** Recounts pending pages, recovery items and size; evicts what is over the limits. */
export async function refreshCounts(): Promise<{ docs: DocRecord[]; recovery: RecoveryItem[] } | null> {
  const store = await heldStore()
  if (!store || !userId) return null
  try {
    let docs = await store.listDocs(userId)
    const evict = pickEvictions(
      docs.map((d) => ({ pageId: d.pageId, bytes: d.bytes, openedAt: d.openedAt, pending: hasPending(d) })),
      openPages,
    )
    for (const id of evict) await store.deleteDoc(userId, id)
    if (evict.length) docs = docs.filter((d) => !evict.includes(d.pageId))
    const recovery = await store.listRecovery(userId)
    const { waiting, unsettled } = waitingPages(docs, openPages, Date.now(), outbox.unmade)
    setWaiting(waiting)
    clearTimeout(settleTimer)
    if (unsettled) settleTimer = setTimeout(() => void refreshCounts().then(() => (state.waiting.length ? outbox.run() : undefined)), SETTLE_MS)
    const refused = outbox.list().filter((n) => n.refused)
    if (refused.length !== (state.refused?.count ?? 0)) set({ refused: refused.length ? { count: refused.length, why: refused[0].refused! } : null })
    set({
      pendingPages: docs.filter(hasUnsent).length,
      recovery: recovery.length,
      docs: docs.length,
      bytes: docs.reduce((n, d) => n + d.bytes, 0),
    })
    if (finishing && !state.enabled && !outbox.list().length && !recovery.length && !docs.some(hasPending)) await finished(store, userId)
    return { docs, recovery }
  } catch (err) {
    storageFailed(err)
    return null
  }
}

/** The last unsent page is up and the setting is off: nothing of this person stays. */
async function finished(store: OfflineStore, who: string): Promise<void> {
  finishing = false
  set({ docs: 0, bytes: 0 })
  if (await store.wipe((u) => u !== who)) return
  storePromise = null
  if (storeFactory === createIdbStore) await deleteIdbDatabase()
}

/** With the setting off a page does not wait longer than this for the device's storage to open. */
const STORE_WAIT_MS = 800

/** Opens the device copy of a page for an editor (null: setting off by choice, no user yet, or storage unusable). */
export async function openPageCopy(opts: { pageId: string; wsId: string; doc: Y.Doc; session: string; title?: string; background?: boolean }): Promise<PageCopy | null> {
  const late = new Promise<null>((r) => onlyUnsent && setTimeout(r, STORE_WAIT_MS, null))
  const store = await Promise.race([heldStore(), late])
  if (!store || !userId || !(state.enabled || onlyUnsent || outbox.has(opts.pageId))) return null
  const uid = userId
  const temp = !state.enabled && !outbox.has(opts.pageId)
  openCount.set(opts.pageId, (openCount.get(opts.pageId) ?? 0) + 1)
  setWaiting(state.waiting.filter((w) => w.pageId !== opts.pageId))
  const copy = createPageCopy({
    store,
    userId: uid,
    pageId: opts.pageId,
    wsId: opts.wsId,
    doc: opts.doc,
    session: opts.session,
    title: opts.title,
    onlyUnsent: temp,
    enabled: () => userId === uid && (state.enabled || onlyUnsent || outbox.has(opts.pageId)),
    onError: storageFailed,
  })
  openCopies.add(copy)
  const { dispose, acked, confirmed } = copy
  // a page written here: with its text stored on the server the record is done (docs/adr/3041-*)
  const done = async () => {
    if (!outbox.has(opts.pageId) || copy.pending() || !(await outbox.finish(opts.pageId))) return
    // with the setting off its text goes too
    if (onlyUnsent) await store.deleteDoc(uid, opts.pageId).catch(() => {})
  }
  copy.acked = () => acked().then(done)
  copy.confirmed = (mark, stored) => confirmed(mark, stored).then(done)
  let disposed = false
  copy.dispose = () => {
    if (!disposed) {
      disposed = true
      openCopies.delete(copy)
      const n = (openCount.get(opts.pageId) ?? 1) - 1
      if (n > 0) openCount.set(opts.pageId, n)
      else openCount.delete(opts.pageId)
    }
    dispose()
    // after the last edits are written, or they would be missed
    void copy.flush().then(refreshCounts).then(() => {
      if (!opts.background && (outbox.has(opts.pageId) || state.waiting.length > 0)) void outbox.run()
    })
  }
  return copy
}

/** False: it could not be kept. `localClients` and `base` are the copy's unless the item says them. */
export async function keepRecovery(item: Omit<RecoveryItem, 'id' | 'userId' | 'createdAt'>): Promise<boolean> {
  const store = await heldStore()
  if (!store || !userId) return false
  let kept = true
  try {
    // the same item once more (the connection went before the answer was used, or the upload was here first) stays one
    const { localClients, base } = (await store.getDoc(userId, item.pageId))?.record ?? {}
    await store.addRecovery({ ...(localClients ? { localClients } : {}), ...(base ? { base } : {}), ...item, userId, createdAt: Date.now() })
  } catch (err) {
    storageFailed(err)
    kept = false
  }
  void refreshCounts()
  return kept
}

/** For `rebase` (docs/adr/3146-*): the words on cards both sides wrote on go into the recovery list. */
export const keepWords =
  ({ user, ...page }: { pageId: string; wsId: string; title: string; user: string }) =>
  (item: Pick<RecoveryItem, 'state' | 'localClients' | 'base'>): Promise<boolean> => {
    // signed out since, perhaps somebody else is in: the device's store is theirs now
    if (offlineUser() !== user) throw new Error('offline-gate:left')
    return keepRecovery({ ...page, reason: 'both', ...item })
  }

/** The device state of a page for a recovery item: this tab's document plus every stored update of it. */
export async function deviceStateWith(pageId: string, doc: Y.Doc): Promise<Uint8Array> {
  const store = await heldStore()
  if (!store || !userId) {
    const { encodeStateAsUpdate } = await import('yjs')
    return encodeStateAsUpdate(doc)
  }
  return recoveryState(store, userId, pageId, doc)
}

export async function forgetCopy(pageId: string): Promise<void> {
  const store = await heldStore()
  if (!store || !userId) return
  // written here and never taken by the server: kept as a recovery item, not deleted with the access
  if (outbox.has(pageId) && (await outbox.takeOut(pageId))) return
  await store.deleteDoc(userId, pageId).catch(() => {})
  void refreshCounts()
}

export async function listRecovery(): Promise<RecoveryItem[]> {
  const store = await heldStore()
  if (!store || !userId) return []
  return store.listRecovery(userId).catch(() => [])
}

export async function deleteRecovery(id: string): Promise<void> {
  const store = await heldStore()
  if (!store || !userId) return
  await store.deleteRecovery(userId, id).catch(() => {})
  void refreshCounts()
}

export async function listCopies(): Promise<DocRecord[]> {
  const r = await refreshCounts()
  return r?.docs ?? []
}

/**
 * The pages of a workspace the server just listed: copies of pages that are no longer there are
 * checked one by one (trashed → kept for recovery if they hold unsent edits; no access → deleted).
 * The check itself is the caller's (`check`), so this stays testable.
 */
export async function sweepWorkspace(
  wsId: string,
  listed: ReadonlySet<string>,
  check: (pageId: string) => Promise<PageFate>,
): Promise<void> {
  const store = await heldStore()
  if (!store || !userId) return
  const uid = userId
  let docs: DocRecord[]
  try {
    docs = (await store.listDocs(uid)).filter(
      (d) => d.wsId === wsId && !listed.has(d.pageId) && !openPages.has(d.pageId) && !outbox.unmade(d.pageId),
    )
  } catch {
    return
  }
  for (const d of docs) {
    const r = await check(d.pageId).catch(() => 'unknown' as const)
    if (r === 'gone') await forgetCopy(d.pageId).catch(() => {})
    else if (r === 'trashed' || typeof r === 'object') {
      if (hasPending(d)) {
        const stored = await store.getDoc(uid, d.pageId).catch(() => null)
        if (stored && stored.updates.length && !(typeof r === 'object' && (await hasText(stored, r.trashed)))) {
          const { mergeUpdates } = await import('yjs')
          await store
            .addRecovery({ userId: uid, pageId: d.pageId, wsId, title: d.title, reason: 'trashed', state: mergeUpdates(stored.updates), createdAt: Date.now(), localClients: d.localClients, ...(d.base ? { base: d.base } : {}) })
            .catch(() => {})
        }
      }
      await store.deleteDoc(uid, d.pageId).catch(() => {})
    }
  }
  void refreshCounts()
}

/** Workspaces the server listed: copies of any other workspace (left, removed, deleted) are deleted. */
export async function sweepWorkspaces(listed: ReadonlySet<string>): Promise<void> {
  const store = await heldStore()
  if (!store || !userId) return
  const uid = userId
  try {
    for (const d of await store.listDocs(uid)) {
      if (!listed.has(d.wsId) && !openPages.has(d.pageId)) await forgetCopy(d.pageId)
    }
    for (const n of outbox.list()) if (!listed.has(n.wsId) && !openPages.has(n.id)) await outbox.takeOut(n.id)
  } catch {
    // next time
  }
  void refreshCounts()
}

/** `trashed` as a state vector: what of the page the server has stored */
export type PageFate = 'live' | 'trashed' | 'gone' | 'unknown' | { trashed: Uint8Array }

/** Whether the server has stored all the text that is pending here (docs/adr/3110-*). */
async function hasText(d: StoredDoc, sv: Uint8Array): Promise<boolean> {
  const Y = await import('yjs')
  const local = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(Y.mergeUpdates(d.updates)))
  return textIsStored({ sv: local, localClients: new Set(d.record.localClients) }, Y.decodeStateVector(sv))
}

/** For sweepWorkspace: what the server says about a page missing from its tree. */
export async function pageStillThere(pageId: string): Promise<PageFate> {
  try {
    const r = await fetchSyncCheck(pageId)
    if (r.kind === 'gone') return 'gone'
    return r.trashed ? { trashed: r.stored ?? r.sv } : 'live'
  } catch {
    return 'unknown'
  }
}
