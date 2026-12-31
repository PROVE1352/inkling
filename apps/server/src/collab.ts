import { Hocuspocus } from '@hocuspocus/server'
import type { Extension } from '@hocuspocus/server'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import * as Y from 'yjs'
import type { WebSocket } from 'ws'
import { z } from 'zod'
import { getSessionUser, SESSION_COOKIE } from './auth'
import { hasRequestGates, runRequestGates } from './requestGates'
import { upgradeOriginAllowed } from './csrf'
import { db, pgCode } from './db/index'
import { pages, workspaceMembers } from './db/schema'
export { flushDocIndexes } from './docIndexer'
import { visibleTo } from './pageDto'
import { peopleScopeFor, runAsGuest } from './pageGrants'
import { CAP_EDIT, capsFor } from './editLock'
import { liveWorkspace } from './workspaceLive'
import { isTwoFactorBlocked } from './twoFactorPolicy'
import { docIndexIdle, flushDocIndex, flushDocIndexes, indexPassSeq, indexStoredBody, scheduleDocIndex } from './docIndexer'
import { noteLiveEdit, returnEdits, takeEdits, trackEdits } from './context/attribution'
import type { Edits, Step } from './context/attribution'
import { endSilentLines, keepOneDocument } from './collabUnload'
import { maybeAutoSnapshotStored, storeBodiesFirst } from './snapshotStore'
import { collabStorageReadOnly, noteBodyStore, noteBodyStoreWritten } from './quota/storage'
import {
  admitCollabUpdate,
  admitSocketFrame,
  collabGuardsOn,
  collabPendingBytes,
  newByteBucket,
  newSocketQueueGuard,
  SOCKET_BURST_BYTES,
  takeBytes,
  noteCollabApplied,
  noteCollabRefused,
  noteCollabStored,
  noteCollabUnloaded,
  noteSocketConnected,
  noteSocketDisconnected,
  settleCollabPage,
  syncGrowthBytes,
  collabFullInMemory,
  type ByteBucket,
  type SocketQueueGuard,
} from './quota/collabGrowth'
import { onInstanceFullChange } from './quota/instance'
import { liveStructCount, pendingUpdateBytes, structGrowthBound, syncUpdateBounds, updateShape } from './collabUpdateShape'
import { admitAwarenessFrame, frameDocName, frameMessageType, newSocketAwareness, releaseAwareness, type AwarenessLike, type SocketAwareness } from './collabAwareness'
import { forgetDoc, newSocketLimits, noteFrameName, readAtRate, withinDocLimit, type SocketLimits } from './collabSocketRate'
import { ipPrefixKey } from './ipPrefix'
import { refreshUserAccess } from './liveAccess'
import { liveDocChangedSinceStore, liveDocSeq, noteLiveStored, reconnectUserInWorkspace, registerHocuspocus, trackLiveDoc } from './liveConnections'
import { createHash } from 'node:crypto'
import { parseCookies } from './util'
import { trustedClientIp } from './guard'
import { lifecycle, withRetry } from './lifecycle'
import { applyStoredState, encodeStoredState, STATE_V1, STATE_V2, wholeStateFormat } from './yState'
import { DOC_SCHEMA_VERSION, parseSchemaVersion, SCHEMA_PARAM } from '@inkling/shared'
import { docSchemaNeeds, refreshDocSchema, schemaOfStoredState, watchDocSchema } from './docSchema'
import { kickLive, liveConnected } from './liveChanges'

// Lower case only (docs/adr/3150-*): PostgreSQL takes an id in either case, but documents, connections and locks are told apart by this
// name, and a page under a second name would be a second document that no lock and no removal of a member reaches.
const uuidSchema = z.uuid().regex(/^[0-9a-f-]+$/)

// inbox channel document-name convention: `inbox:<userId>`. An empty document used only for stateless notifications;
// it is never part of Yjs persistence (page_docs), snapshots, or backlink/text/tag indexing.
const INBOX_PREFIX = 'inbox:'

// Only page documents are persisted/indexed: those whose documentName is a plain UUID.
// Non-UUID names such as inbox:<uuid> can't even be parsed by the DB (pageDocs.pageId is a uuid column),
// so fetch/store and every store hook (snapshots, reindex*) must filter them out here as no-ops.
function isPageDocument(documentName: string): boolean {
  return uuidSchema.safeParse(documentName).success
}

/**
 * What page_docs holds for each loaded document (docs/adr/1042-*): the digest of the stored state
 * and its stamp (page_docs.updated_at as text). A store whose state has the same digest changes
 * nothing, so it skips the write and the re-index (a DirectConnection stores once on transact and
 * again on disconnect). Keyed by the document object, so an unload and reload of the same page
 * never mix their records.
 */
const persisted = new WeakMap<Y.Doc, { digest: string; stamp: string | null; legacy: boolean }>()
/** What the load saw, handed to afterLoadDocument of the same load. */
const loadedStamps = new Map<
  string,
  { stamp: string | null; indexed: boolean; digest: string | null; legacy: boolean; state: Uint8Array | null }
>()

function stateDigest(state: Uint8Array): string {
  return createHash('sha1').update(state).digest('base64')
}

/**
 * Yjs state persistence in page_docs.state (docs/adr/1101-*, 1102-*). An extension of our own
 * instead of @hocuspocus/extension-database: that one encodes the whole document (V1) before calling
 * `store`, which then had to encode it again from the live doc inside the serialised chain, so every
 * store paid two full encodes. Loads accept V1 and V2 rows; stores write V2.
 */
const persistence: Extension = {
  async onLoadDocument({ documentName, document }) {
    // Non-UUID documents such as inbox have no persisted state: load as an empty document.
    if (!isPageDocument(documentName)) return
    const [row] = (await db.execute(sql`
      SELECT d.state, d.updated_at::text AS stamp,
             -- of the state that is stored (as in staleIndex.ts)
             EXISTS (SELECT 1 FROM page_chunk_index m WHERE m.page_id = ${documentName}
                      AND (d.updated_at IS NULL OR CASE WHEN m.doc_updated_at IS NULL THEN d.updated_at <= m.indexed_at
                                                        ELSE d.updated_at = m.doc_updated_at END)) AS indexed
        FROM (SELECT 1) one LEFT JOIN page_docs d ON d.page_id = ${documentName}
    `)) as unknown as { state: Buffer | null; stamp: string | null; indexed: boolean }[]
    const state = row?.state && row.state.length > 0 ? row.state : null
    if (state) applyStoredState(document, state)
    // A V1 row is converted by the next store even when nothing changed (gradual conversion,
    // docs/adr/1101-*): remember the digest of its V2 encoding so that store recognises "unchanged".
    const legacy = !!state && wholeStateFormat(state) === STATE_V1
    loadedStamps.set(documentName, {
      stamp: row?.stamp ?? null,
      indexed: !!row?.indexed,
      digest: state ? stateDigest(legacy ? encodeStoredState(document) : state) : null,
      legacy,
      state,
    })
  },
  async onStoreDocument({ documentName, document, socketId }) {
    // Non-UUID documents such as inbox are never stored/snapshotted/indexed: skip every store hook.
    if (!isPageDocument(documentName)) return
    await storeFromHook(documentName, document, socketId)
  },
  /**
   * Unload guard (docs/adr/1921-*): a document that changed since its last successful store is
   * stored before it leaves memory. If that fails too it stays (a pin counts as a connection, so
   * Hocuspocus's own re-check after this hook keeps it) until the retry timer stores it.
   */
  async beforeUnloadDocument({ documentName }) {
    if (!isPageDocument(documentName)) return
    const document = hocuspocus.documents.get(documentName)
    if (!document || !loadedDocs.has(document)) return // never loaded: nothing of ours to lose
    if (!liveDocChangedSinceStore(document)) return
    const prev = persisted.get(document)
    if (prev && prev.digest === stateDigest(encodeStoredState(document))) return
    try {
      // again when someone came, typed and left meanwhile: their store may still wait behind this one, and
      // whoever opens the page after the unload reads what is stored by then
      do await storeLive(documentName, document, 'server')
      while (document.getConnectionsCount() === 0 && liveDocChangedSinceStore(document))
    } catch (err) {
      if (await pageIsGone(documentName, err)) return dropUnsaved(documentName, document)
      if (collabDestroying) {
        console.error(`[inkling] ${documentName}: unsaved changes lost at shutdown, the store failed`, err)
        return
      }
      console.error(`[inkling] ${documentName} has unsaved changes and the store failed; keeping it in memory`, err)
      pinUnsaved(documentName, document)
    }
  },
}

async function storeFromHook(documentName: string, document: Y.Doc, socketId: string | undefined): Promise<void> {
  // Its load failed: it is empty, and storing it would replace the page's text with nothing.
  if (!loadedDocs.has(document)) {
    console.error(`[inkling] ${documentName} was not loaded and is not stored`)
    if (socketId === 'server') throw new Error(`document ${documentName} is not loaded`)
    return
  }
  try {
    await storeLive(documentName, document, socketId)
  } catch (err) {
    if (await pageIsGone(documentName, err)) {
      dropUnsaved(documentName, document)
      if (socketId === 'server') throw err
      return
    }
    // The write failed after its retries (docs/adr/1921-*). Hocuspocus would only store again on
    // the next change, and once the last client leaves nothing comes: a retry timer stores it,
    // and the unload guard keeps the document in memory until one store succeeds.
    console.error(`[inkling] collab store of ${documentName} failed; retrying in the background`, err)
    scheduleStoreRetry(documentName, document)
    // A DirectConnection write (REST/MCP) awaits this store: it must still see the failure.
    if (socketId === 'server') throw err
  }
}

/** Set while destroyCollab runs: the unload guard stores but no longer keeps documents. */
let collabDestroying = false

/** Documents whose load finished (a failed load must never be stored: it would write an empty doc). */
const loadedDocs = new WeakSet<Y.Doc>()

/**
 * Stores of one document are serialised: Hocuspocus only debounces *timers*, so a
 * DirectConnection store (debounce 0) can run while a client store is mid-flight, and the
 * one holding the older state could finish last and overwrite page_docs. Inside the chain
 * we encode from the live Y.Doc, so whichever store runs last writes the newest state.
 *
 * Resolves when the body is in the database and an index pass has covered it, its own or one for a newer body
 * (server writes answer after that). Only the body is waited for inside the chain (docs/adr/2933-*): an index
 * pass that waits for a transaction must not keep the next body out. So other stores, and people who come and
 * leave, can overtake the end of this function: what runs after it must not assume the document is still the
 * one in memory (collabUnload.ts).
 */
async function storeLive(documentName: string, document: Y.Doc & { getConnectionsCount?: () => number }, socketId: string | undefined): Promise<void> {
  await (await storeBody(documentName, document, socketId)).indexed
}

/** The body only; `indexed` is still to come. */
async function storeBody(documentName: string, document: Y.Doc & { getConnectionsCount?: () => number }, socketId: string | undefined): Promise<{ indexed: Promise<void> }> {
  let indexed!: Promise<void>
  await serialStore(documentName, async () => {
    // Update counter at encode time: the live doc equals what this store writes (docs/adr/1041-*).
    const seq = liveDocSeq(document)
    // the growth counted for the storage limit that this encode covers (quota/collabGrowth.ts)
    const pending = collabPendingBytes(documentName)
    const state = Buffer.from(encodeStoredState(document))
    const vector = Buffer.from(Y.encodeStateVector(document))
    const edits = takeEdits(document)
    const stored = await storeDocument(documentName, state, vector, document, socketId, document, seq, edits).catch((err) => {
      returnEdits(document, edits, state)
      throw err
    })
    indexed = stored.indexed
    noteCollabStored(documentName, state.length, pending, stored.used)
    storedVectors.set(document, vector)
    answerStored(document, seq)
    clearStoreRetry(documentName, document)
  })
  return { indexed }
}

// "Is it stored?" (docs/adr/3110-*). A client asks on its page's connection once its edits are acknowledged; the answer goes
// out when a store that covers them is in the database. Until then the browser keeps the edits: a killed server loses what
// it had only in memory.

/** State vector of what page_docs holds of each open document. */
const storedVectors = new WeakMap<Y.Doc, Uint8Array>()
type AskingConnection = { sendStateless: (payload: string) => void }
/** The last question of each connection, and the update that was the document's latest when it came. */
const storedAsks = new WeakMap<Y.Doc, Map<AskingConnection, { n: number; seq: number }>>()
/** When somebody who left the page had it stored at once; not more than once a second. */
const storedNow = new WeakMap<Y.Doc, number>()
const STORE_NOW_MS = 1_000

/** What page_docs holds of an open page that is ahead of it, or null. */
export function storedVectorIfBehind(pageId: string): Uint8Array | null {
  const doc = hocuspocus.documents.get(pageId)
  return doc && liveDocChangedSinceStore(doc) ? (storedVectors.get(doc) ?? null) : null
}

function sendStored(document: Y.Doc, connection: AskingConnection, n: number): void {
  try {
    const sv = storedVectors.get(document)
    connection.sendStateless(JSON.stringify({ t: 'stored', n, ...(sv ? { stored: Buffer.from(sv).toString('base64') } : {}) }))
  } catch {
    // the socket went away meanwhile
  }
}

/** A store of the document as it was at `seq` is in the database. */
function answerStored(document: Y.Doc, seq: number | null): void {
  const asks = storedAsks.get(document)
  if (!asks || seq === null) return
  for (const [connection, ask] of asks) {
    if (ask.seq > seq) continue
    asks.delete(connection)
    sendStored(document, connection, ask.n)
  }
}

function askStored(documentName: string, document: Y.Doc, connection: AskingConnection, payload: string): void {
  if (payload.length > 200) return
  let msg: { t?: unknown; n?: unknown; now?: unknown } | null
  try {
    msg = JSON.parse(payload)
  } catch {
    return
  }
  if (msg?.t !== 'stored?' || typeof msg.n !== 'number' || !isPageDocument(documentName) || !loadedDocs.has(document)) return
  if (!liveDocChangedSinceStore(document)) return sendStored(document, connection, msg.n)
  let asks = storedAsks.get(document)
  if (!asks) storedAsks.set(document, (asks = new Map()))
  asks.set(connection, { n: msg.n, seq: liveDocSeq(document) ?? 0 })
  if (msg.now !== true || Date.now() - (storedNow.get(document) ?? 0) < STORE_NOW_MS) return
  storedNow.set(document, Date.now())
  void storeFromHook(documentName, document, undefined).catch((err) => console.error('[inkling] store on request failed', documentName, err))
}

interface StoreRetry {
  doc: Y.Doc
  attempt: number
  timer: NodeJS.Timeout | null
  /** The unload guard pinned the document (one direct-connection count) until a store succeeds. */
  pinned: boolean
}
/** Pending store retries by document name (docs/adr/1921-*). */
const storeRetries = new Map<string, StoreRetry>()

function scheduleStoreRetry(documentName: string, document: Y.Doc): void {
  let r = storeRetries.get(documentName)
  if (r && r.doc !== document) {
    clearStoreRetry(documentName, r.doc)
    r = undefined
  }
  if (!r) {
    r = { doc: document, attempt: 0, timer: null, pinned: false }
    storeRetries.set(documentName, r)
  }
  if (r.timer) return
  const wait = Math.min(collabStoreRetry.baseMs * 2 ** r.attempt, collabStoreRetry.maxMs)
  const entry = r
  entry.timer = setTimeout(() => {
    entry.timer = null
    void runStoreRetry(documentName, entry)
  }, wait)
  entry.timer.unref?.()
}

async function runStoreRetry(documentName: string, r: StoreRetry): Promise<void> {
  if (storeRetries.get(documentName) !== r) return
  const doc = r.doc as Y.Doc & { getConnectionsCount?: () => number; removeDirectConnection?: () => void }
  if (hocuspocus.documents.get(documentName) !== doc) {
    // unloaded (after a successful store) or replaced by a reload: nothing left to retry
    storeRetries.delete(documentName)
    return
  }
  try {
    await storeBody(documentName, doc, r.pinned ? 'server' : undefined)
  } catch (err) {
    if (await pageIsGone(documentName, err)) return dropUnsaved(documentName, doc)
    r.attempt++
    console.error(`[inkling] collab store retry ${r.attempt} of ${documentName} failed`, err)
    scheduleStoreRetry(documentName, doc)
  }
}

/**
 * Whether a store failed because the page was deleted for good. Only when Postgres says both that the body refers to
 * no page and, asked again, that there is none: any other failure, of the question too, means that the page may be there.
 */
async function pageIsGone(documentName: string, err: unknown): Promise<boolean> {
  if (pgCode(err) !== '23503') return false
  try {
    const rows = (await db.execute(sql`SELECT count(*)::int AS n FROM pages WHERE id = ${documentName}`)) as unknown as { n: number }[]
    return rows[0]?.n === 0
  } catch {
    return false
  }
}

/** The page is gone, so its unsaved changes have nowhere to go: no retry, and the document may leave memory. */
function dropUnsaved(documentName: string, document: Y.Doc): void {
  console.warn(`[inkling] ${documentName} was deleted for good; its unsaved changes are dropped`)
  noteLiveStored(document, liveDocSeq(document), null)
  clearStoreRetry(documentName, document)
  // also without a retry: the failed store of a server write ends before Hocuspocus's own unload
  unloadIfLeft(documentName, document)
}

/**
 * A store succeeded, or the page is gone: drop the retry. A pinned document is released, and a document nobody is on any
 * more (pinned, or left behind when a failed DirectConnection store skipped Hocuspocus's own
 * unload) is unloaded now that it is saved.
 */
function clearStoreRetry(documentName: string, document: Y.Doc): void {
  const r = storeRetries.get(documentName)
  if (!r || r.doc !== document) return
  storeRetries.delete(documentName)
  if (r.timer) clearTimeout(r.timer)
  const doc = document as Y.Doc & { getConnectionsCount: () => number; removeDirectConnection: () => void }
  if (r.pinned) doc.removeDirectConnection()
  unloadIfLeft(documentName, document)
}

/** Unloads a saved (or dropped) document that nobody is on. */
function unloadIfLeft(documentName: string, document: Y.Doc): void {
  const doc = document as Y.Doc & { getConnectionsCount: () => number }
  if (doc.getConnectionsCount() === 0 && hocuspocus.documents.get(documentName) === document) {
    // after the store chain step that called us, so the guard's own store does not wait on itself
    setImmediate(() => {
      if (doc.getConnectionsCount() !== 0 || hocuspocus.documents.get(documentName) !== document) return
      void hocuspocus.unloadDocument(document as Parameters<typeof hocuspocus.unloadDocument>[0]).catch((err: unknown) =>
        console.error('[inkling] unload after a retried store failed', documentName, err),
      )
    })
  }
}

function pinUnsaved(documentName: string, document: Y.Doc): void {
  scheduleStoreRetry(documentName, document)
  const r = storeRetries.get(documentName)!
  if (!r.pinned) {
    r.pinned = true
    ;(document as Y.Doc & { addDirectConnection: () => void }).addDirectConnection()
  }
}

/**
 * Stores and indexes the open documents among `pageIds` now (docs/adr/1923-*), for copies made in
 * Postgres (duplicate copies page_docs, page_texts and page_chunks row by row): without it the copy
 * misses what was typed within the store debounce (2–10 s). Unchanged documents only finish their
 * pending index pass. A store failure propagates: the caller must not copy a stale state silently.
 */
export async function flushLiveDocuments(pageIds: string[]): Promise<void> {
  for (const id of pageIds) {
    const doc = hocuspocus.documents.get(id)
    if (!doc || !loadedDocs.has(doc)) continue
    if (liveDocChangedSinceStore(doc)) await storeLive(id, doc, 'server')
    else await flushDocIndex(id)
  }
}

/** Documents kept in memory because their changes are not stored yet (shutdown log, tests). */
export function unsavedPinnedDocuments(): string[] {
  return [...storeRetries.entries()].filter(([, r]) => r.pinned).map(([name]) => name)
}

const storeChains = new Map<string, Promise<void>>()

function serialStore(name: string, run: () => Promise<void>): Promise<void> {
  const prev = storeChains.get(name) ?? Promise.resolve()
  const job = prev.catch(() => {}).then(run)
  storeChains.set(name, job)
  void job
    .catch(() => {})
    .finally(() => {
      if (storeChains.get(name) === job) storeChains.delete(name)
    })
  return job
}

async function storeDocument(
  documentName: string,
  state: Buffer,
  stateVector: Buffer,
  document: { getConnectionsCount?: () => number } | undefined,
  socketId: string | undefined,
  live: Y.Doc | null = null,
  seq: number | null = null,
  edits?: { before: Step[]; now: Edits },
): Promise<{ used: number | null; indexed: Promise<void> }> {
  const lastClientGone = document?.getConnectionsCount?.() === 0
  const immediate = socketId === 'server' || lastClientGone
  const digest = stateDigest(state)
  const prev = live ? persisted.get(live) : undefined
  if (prev && prev.digest === digest) {
    // Same bytes as page_docs already holds: no write, no snapshot, no re-index (docs/adr/1042-*).
    // A pass the previous store left debounced still runs now when this store would have run one.
    // A V1 row is rewritten as V2 here, keeping its stamp: same document, no snapshot, no
    // updated_at bump, no re-index (docs/adr/1101-*).
    if (prev.legacy) {
      prev.legacy = false
      await convertStoredState(documentName, state, stateVector, prev.stamp)
    }
    if (live) noteLiveStored(live, seq, prev.stamp)
    storeStats.skipped++
    return { used: null, indexed: immediate ? flushDocIndex(documentName) : Promise.resolve() }
  }
  storeStats.written++
  {
    // Auto snapshot of the state we are about to overwrite — decided and copied inside Postgres
    // (no full-state SELECT into Node), skipped from memory while the 10-min throttle is open.
    // Never throws (docs/adr/0750-*).
    const snapshotBytes = await maybeAutoSnapshotStored(documentName)
    // Storage limit (docs/adr/2506-*): the cached use follows the body and the version copy; never
    // throws, never refuses (what does not fit is refused on arrival, beforeHandleMessage).
    const used = await noteBodyStore(documentName, state.length + stateVector.length, snapshotBytes)

    // Persist the state and bump pages.updated_at in one round trip. A short database outage
    // must not drop edits: retry with backoff (3 retries, ~1.75 s total), then rethrow. The store
    // hook then arms a retry timer and the unload guard keeps the document in memory until a store
    // succeeds (B-H1, docs/adr/1921-*).
    let rows: { stamp: string }[]
    try {
      rows = (await withRetry(
        () =>
          db.execute(sql`
            WITH d AS (
              INSERT INTO page_docs (page_id, state, state_format, state_vector, updated_at)
              VALUES (${documentName}, ${state}, ${STATE_V2}, ${stateVector}, now())
              ON CONFLICT (page_id) DO UPDATE
                SET state = EXCLUDED.state, state_format = EXCLUDED.state_format,
                    state_vector = EXCLUDED.state_vector, updated_at = now()
              RETURNING page_id, updated_at
            ), u AS (
              UPDATE pages SET updated_at = now() WHERE id IN (SELECT page_id FROM d)
            )
            SELECT updated_at::text AS stamp FROM d
          `),
        {
          attempts: 4,
          onRetry: (err, n) =>
            console.error(`[inkling] collab store of ${documentName} failed (retry ${n}/3)`, err),
        },
      )) as unknown as { stamp: string }[]
    } catch (err) {
      // the storage limit's estimate of this store goes (the cache keeps its delta until a recount)
      noteBodyStoreWritten(documentName, indexPassSeq(), false)
      throw err
    }
    // The upsert is in: the storage limit's estimate of this store is armed with the index pass number
    // now, before the pass for this state is scheduled below (docs/adr/2548-*), and a stale cache is
    // recounted now that the new body is in page_docs. No limit → nothing.
    noteBodyStoreWritten(documentName, indexPassSeq())
    const stamp = rows[0]?.stamp ?? null
    if (live) {
      persisted.set(live, { digest, stamp, legacy: false })
      noteLiveStored(live, seq, stamp)
    }

    // Derived indexes (backlinks, search text, tags, dated tasks). Server-side DirectConnection
    // edits (REST/MCP/sync) and the final store after the last client leaves index right away;
    // live typing is debounced and diffed in docIndexer. Failures never fail the store.
    return { used, indexed: scheduleDocIndex(documentName, state, immediate, stamp, edits) }
  }
}

/**
 * Rewrites an unchanged V1 row as V2 (docs/adr/1101-*). Only when page_docs still holds the state
 * this document was loaded from (same stamp): any other writer in between wins. Never throws.
 */
async function convertStoredState(documentName: string, state: Buffer, stateVector: Buffer, stamp: string | null): Promise<void> {
  if (stamp === null) return
  try {
    const rows = (await db.execute(sql`
      UPDATE page_docs SET state = ${state}, state_format = ${STATE_V2}, state_vector = ${stateVector}
       WHERE page_id = ${documentName} AND updated_at::text = ${stamp}
      RETURNING 1 AS ok
    `)) as unknown as { ok: number }[]
    if (rows.length > 0) storeStats.converted++
  } catch (err) {
    console.error('[inkling] V2 conversion of page_docs failed', documentName, err)
  }
}

/** Retry timer of a failed store (docs/adr/1921-*): first wait, doubling up to the cap. Tests shorten it. */
export const collabStoreRetry = { baseMs: 5_000, maxMs: 60_000 }

/** Test/bench hook: stores written vs skipped as unchanged, V1 rows rewritten as V2 (docs/adr/1042-*, 1101-*). */
export const storeStats = { written: 0, skipped: 0, converted: 0 }

/**
 * Hocuspocus instance: used by the snapshots route to push a restore live into an open
 * document through openDirectConnection.
 */
export const hocuspocus = new Hocuspocus({
  debounce: 2000,
  maxDebounce: 10000,
  quiet: true,
  // Shutdown is coordinated together with fastify, so disable automatic signal handling
  stopOnSignals: false,
  extensions: [persistence],
  // Track updates of loaded page documents so reads know when the live doc still equals the
  // stored (and indexed) state (docs/adr/1041-*).
  async afterLoadDocument({ documentName, document }) {
    if (!isPageDocument(documentName)) return
    const loaded = loadedStamps.get(documentName)
    loadedStamps.delete(documentName)
    trackLiveDoc(document, loaded?.stamp ?? null)
    trackEdits(document, documentName)
    loadedDocs.add(document)
    storedVectors.set(document, Y.encodeStateVector(document))
    // What an update from a socket really added (0.22.1 N4, quota/collabGrowth.ts): Yjs encodes only the
    // new structs and deletions, and emits nothing for an update the document already held. Hocuspocus
    // listens to the same event, so the encoding is shared. A no-op without a storage limit.
    document.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin && typeof origin === 'object' && 'webSocket' in origin) noteCollabApplied(documentName, u.length)
    })
    // Document schema (docs/adr/2425-*): connections of older clients become read-only the moment
    // the page gains a node type they do not know.
    watchDocSchema(document, onSchemaRaised)
    if (loaded?.digest) persisted.set(document, { digest: loaded.digest, stamp: loaded.stamp, legacy: loaded.legacy })
    // A page never indexed (created without the indexer, or with no stored state yet), or whose last pass was
    // lost with the process, gets its current state indexed before the first edit, so that edit is diffed
    // against it in the change feed instead of being the silent first index. Not as the change of
    // whoever opens the page now, who did not write what it has (docs/adr/2937-*). Unchanged stores used to do this as a side
    // effect; they are skipped now (docs/adr/1042-*).
    // The bytes just loaded are that state: no re-encode (docs/adr/1102-*).
    if (loaded && !loaded.indexed && docIndexIdle(documentName)) {
      await indexStoredBody(documentName, loaded.state ?? encodeStoredState(document), true, loaded.stamp)
    }
  },

  // Who is typing where (docs/adr/1002-*): attributes body mentions and followed-page updates.
  async onChange(data) {
    const uid = (data.context as { userId?: unknown } | undefined)?.userId
    if (typeof uid === 'string' && isPageDocument(data.documentName)) noteLiveEdit(data.documentName, uid)
  },
  async onStateless({ connection, document, documentName, payload }) {
    askStored(documentName, document, connection, payload)
  },
  // The storage counters of a page leave with it (quota/collabGrowth.ts).
  async afterUnloadDocument({ documentName }) {
    if (isPageDocument(documentName)) noteCollabUnloaded(documentName)
  },
  async onDisconnect({ documentName, context }) {
    const ctx = context as { queueGuard?: SocketQueueGuard; awareness?: SocketAwareness; limits?: SocketLimits } | undefined
    if (ctx?.queueGuard) noteSocketDisconnected(ctx.queueGuard, documentName)
    if (ctx?.limits) forgetDoc(ctx.limits, documentName)
    if (ctx) releaseAwareness(ctx, ctx.awareness)
  },
  // Document schema guard (docs/adr/2425-*), before every message a connection sends: a client older
  // than the page's newest node type never writes it. Hocuspocus checks `readOnly` when it applies the
  // message, after this hook, so an update sent after the page gained such a node is dropped
  // (SyncStatus false) even when the connection was authorised before. Cheap for current clients.
  async beforeHandleMessage({ connection, context, document, documentName, update }) {
    const messageType = frameMessageType(update)
    // Stateless broadcasts (0.25.4, sec26 D-1): Hocuspocus hands a client's BroadcastStateless to every
    // connection of the document, read-only ones included, and the web app takes whatever arrives on that
    // channel as the server's own notices (`schema` turned every editor read-only, `gen` set offline edits
    // aside). Only the server sends them (broadcastToPage, sendStateless); no client of ours sends this
    // type (@hocuspocus/provider 2.15.3 has no call for it), so it is refused from anyone.
    if (messageType === BROADCAST_STATELESS_MESSAGE) refuseFrame(connection, 'a stateless broadcast')
    // Awareness (0.22.1 N1(c), collabAwareness.ts, every server): a message past the caps on client ids
    // or sizes is never applied, and the socket is closed. Read-only connections included: Hocuspocus
    // applies their awareness too.
    if (messageType === AWARENESS_MESSAGE) {
      const ctx = (context ?? {}) as { awareness?: SocketAwareness; userId?: string; name?: string }
      const sender = ctx.userId && ctx.name !== undefined ? { id: ctx.userId, name: ctx.name, again: (f: Uint8Array) => connection.handleMessage(f) } : undefined
      const why = admitAwarenessFrame(update, ctx, ctx.awareness, (document as unknown as { awareness?: AwarenessLike }).awareness, !!connection.readOnly, sender)
      if (why) refuseFrame(connection, `awareness ${why}`)
    }
    // The inbox (0.22.1 N1(b)): the server only sends on it (stateless notices) and the web app never
    // writes its empty document, but Hocuspocus applied whatever a client sent, and nothing ever stored or
    // dropped it. The connection is read-only (onAuthenticate), and any update that carries something is
    // refused here, before Hocuspocus decodes it (a read-only step 2 is decoded in full to compare).
    if (documentName.startsWith(INBOX_PREFIX)) {
      const b = syncUpdateBounds(update)
      if (b) {
        const shape = updateShape(update, b.start, b.end)
        if (!shape.parsed || shape.structs > 0 || shape.deleteRanges > 0) refuseFrame(connection, 'an update to the inbox')
      }
      return
    }
    // Storage limit and instance fuse (contract §14, docs/adr/2530-*): an update that does not fit is
    // never applied. Decided synchronously, before anything else here awaits.
    if (!connection.readOnly && collabGuardsOn() && isPageDocument(documentName) && loadedDocs.has(document)) {
      const bytes = syncGrowthBytes(update)
      const ws = (context as { workspaceId?: unknown } | undefined)?.workspaceId
      if (bytes > 0 && typeof ws === 'string') {
        // the structs it may add (0.22.1 N1(a)): read from its bytes, without decoding it
        const b = syncUpdateBounds(update)
        const growth = b ? structGrowthBound(updateShape(update, b.start, b.end)) : bytes
        const verdict = admitCollabUpdate(documentName, ws, bytes, () => encodeStoredState(document).length, {
          growth,
          live: () => liveStructCount(document) + pendingUpdateBytes(document),
        })
        if (verdict !== 'ok') {
          connection.readOnly = true
          if (verdict !== 'instance') noteCollabRefused(documentName, verdict, ws)
          reconnectForStorage(connection as unknown as SchemaConnection & { sendStateless?: (p: string) => void }, verdict)
          return
        }
        settleSoon(documentName, document)
      }
    }
    const client = (context as { schema?: unknown } | undefined)?.schema
    if (typeof client !== 'number' || client >= DOC_SCHEMA_VERSION || connection.readOnly) return
    if (!isPageDocument(documentName) || !loadedDocs.has(document)) return
    if (docSchemaNeeds(document) > client) {
      connection.readOnly = true
      reconnectForSchema([connection as unknown as SchemaConnection])
    }
  },
  onAuthenticate: (data) => withinDocLimit((data.context as { limits?: SocketLimits } | undefined)?.limits, data.documentName, async () => {
    // 1) Session -> user from the upgrade request cookie
    const cookies = parseCookies(data.requestHeaders.cookie)
    const token = cookies[SESSION_COOKIE]
    if (!token) throw new Error('Unauthorized')
    const user = await getSessionUser(token)
    if (!user) throw new Error('Unauthorized')
    // Request gates (docs/adr/2502-*): the same checks as REST, for every document and the inbox.
    if (hasRequestGates()) await runRequestGates({ user, req: null, via: 'collab', channel: 'collab' })

    // 1.5) inbox channel (`inbox:<userId>`): stateless notifications only.
    //      Only subscribing to your own inbox is allowed (others' inboxes are blocked). It is an empty doc with no Yjs content,
    //      so it never touches page_docs/snapshots/indexing (fetch/store skip it via the UUID guard).
    if (data.documentName.startsWith(INBOX_PREFIX)) {
      const inboxUserId = data.documentName.slice(INBOX_PREFIX.length)
      if (inboxUserId !== user.id) throw new Error('Forbidden')
      // nothing a client sends is applied to it (0.22.1 N1(b), beforeHandleMessage)
      data.connection.readOnly = true
      return { userId: user.id, name: user.name, sessionToken: token }
    }

    // 2) Check that documentName is a UUID
    const parsed = uuidSchema.safeParse(data.documentName)
    if (!parsed.success) throw new Error('Invalid document name')
    const pageId = parsed.data

    // 3) The page must be alive and visible to me (collab connections to private pages are owner-only, rule 4).
    //    Even if someone else knows the URL, a private page is rejected here as not found.
    //    An account with page rows runs the lookup in its guest scope (docs/adr/1252-*): in a workspace
    //    where it is a guest, only the pages under its rows exist.
    const seenAt = await accessVersionOfPage(pageId)
    const scope = await peopleScopeFor(user.id, !!user.hasGrants, false)
    const page = await runAsGuest(scope, async () =>
      (
        await db
          .select({ workspaceId: pages.workspaceId, docGen: pages.docGen })
          .from(pages)
          .where(and(eq(pages.id, pageId), isNull(pages.deletedAt), visibleTo(user.id), liveWorkspace(pages.workspaceId)))
          .limit(1)
      )[0],
    )
    if (!page) throw new Error('Page not found')

    const member = (
      await db
        .select({ userId: workspaceMembers.userId, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, page.workspaceId),
            eq(workspaceMembers.userId, user.id),
          ),
        )
        .limit(1)
    )[0]
    const guest = !member && scope.workspaces.has(page.workspaceId)
    if (!member && !guest) throw new Error('Forbidden')
    // "Require two-step verification" (docs/adr/1112-*): no live editing once the grace period is over.
    // Guests follow the workspace's rule too (docs/adr/1253-*).
    if (await isTwoFactorBlocked(db, page.workspaceId, user.id)) throw new Error('TWO_FACTOR_REQUIRED')

    // Edit lock (docs/adr/0970-*) and the page's people rows (docs/adr/1251-*): someone who may not
    // edit the page gets a read-only connection. Hocuspocus then answers their sync updates with
    // SyncStatus(false) and never applies them; the client learns the scope from the authenticated
    // message. Lock and people changes close the live sockets of the subtree, so a reconnect always
    // re-evaluates this.
    const caps = await runAsGuest(scope, () =>
      capsFor(db, [pageId], { userId: user.id, role: member ? member.role : 'guest', agent: false }),
    )
    if (!((caps.get(pageId) ?? 0) & CAP_EDIT)) data.connection.readOnly = true
    // Storage limit (docs/adr/2506-*): a full workspace, or a page past its body cap, is read-only.
    if (!data.connection.readOnly && (await collabStorageReadOnly(pageId, page.workspaceId))) data.connection.readOnly = true
    // A page refused lately or past its struct cap (0.22.1 N1(a)), also with only the instance fuse set
    if (!data.connection.readOnly && collabGuardsOn() && collabFullInMemory(pageId, page.workspaceId)) data.connection.readOnly = true

    // Document schema (docs/adr/2425-*): the client's version comes with the socket URL; 0.19 and
    // older send none (1). An older client than the page needs gets a read-only connection, decided
    // here because the scope goes out before the document is loaded. Only older clients pay the walk.
    const schema = parseSchemaVersion(data.requestParameters.get(SCHEMA_PARAM))
    let schemaNeeds: number | undefined
    if (schema < DOC_SCHEMA_VERSION) {
      const need = await pageSchemaNeeds(pageId)
      if (need > schema) {
        data.connection.readOnly = true
        schemaNeeds = need
      }
    }

    // sessionToken lets liveConnections close exactly the sockets of revoked sessions.
    // docGen is read here, before any content is sent to this connection, and handed to it in
    // `connected` (docs/adr/2201-*): a client never pairs a newer generation with older content.
    // workspaceId: the storage counters of live editing (quota/collabGrowth.ts) are per workspace
    // name: what the others see on this person's cursor (collabAwareness.ts)
    return { userId: user.id, name: user.name, sessionToken: token, docGen: page.docGen, schema, schemaNeeds, workspaceId: page.workspaceId, seenAt, ...(guest ? { guest: true } : {}) }
  }),
  // The page's document generation for device copies (docs/adr/2201-*). Older clients ignore it.
  // `stored`: what the database has of it, and the sign that this server answers "stored?" (docs/adr/3110-*).
  async connected({ context, connectionInstance, documentName }) {
    void followAccess(documentName, context as { userId?: string; workspaceId?: string; seenAt?: number })
    liveConnected(documentName, connectionInstance)
    const ctx = context as { docGen?: unknown; schemaNeeds?: unknown; queueGuard?: SocketQueueGuard } | undefined
    if (ctx?.queueGuard) noteSocketConnected(ctx.queueGuard, documentName)
    try {
      if (typeof ctx?.docGen === 'number') {
        const doc = hocuspocus.documents.get(documentName)
        const sv = doc ? storedVectors.get(doc) : undefined
        connectionInstance.sendStateless(JSON.stringify({ t: 'gen', gen: ctx.docGen, stored: Buffer.from(sv ?? [0]).toString('base64') }))
      }
      // read-only because the page needs a newer app (docs/adr/2425-*): clients that know the
      // message say so; 0.19 ignores unknown messages
      if (typeof ctx?.schemaNeeds === 'number') connectionInstance.sendStateless(JSON.stringify({ t: 'schema', needs: ctx.schemaNeeds }))
    } catch {
      // the socket went away meanwhile
    }
  },
})
keepOneDocument(hocuspocus)
endSilentLines(hocuspocus)

async function accessVersionOfPage(pageId: string): Promise<number> {
  const [r] = (await db.execute(sql`
    SELECT a.version::float8 AS v FROM pages p JOIN workspace_acl_versions a ON a.workspace_id = p.workspace_id WHERE p.id = ${pageId}
  `)) as unknown as { v: number }[]
  return r?.v ?? 0
}

/**
 * Rights are read while a connection opens and followed once it is there (docs/adr/2721-*). A change in between would reach neither:
 * the version read first is compared once the connection can be found (docs/adr/3015-*).
 */
async function followAccess(pageId: string, ctx: { userId?: string; workspaceId?: string; seenAt?: number }): Promise<void> {
  if (!ctx.userId || !ctx.workspaceId || ctx.seenAt === undefined) return
  try {
    if ((await accessVersionOfPage(pageId)) !== ctx.seenAt) await refreshUserAccess(ctx.userId, ctx.workspaceId)
  } catch (err) {
    console.error('[inkling] reading the access version of a new connection failed', err)
    reconnectUserInWorkspace(ctx.userId, ctx.workspaceId)
  }
}

registerHocuspocus(hocuspocus)

type SchemaConnection = { readOnly: boolean; context?: unknown; webSocket?: { close: (code?: number, reason?: string) => void } }

/**
 * The schema a page needs (docs/adr/2425-*): from the live document when it is loaded (walked again,
 * so a group removed since counts), otherwise from page_docs.
 */
export async function pageSchemaNeeds(pageId: string): Promise<number> {
  const live = hocuspocus.documents.get(pageId)
  if (live && loadedDocs.has(live)) return refreshDocSchema(live)
  const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer | null }[]
  return schemaOfStoredState(row?.state ?? null)
}

/**
 * A page just gained a node type (docs/adr/2425-*): every connection of an older client becomes
 * read-only now (synchronously, so the deletion its editor answers with is never applied), and its
 * socket is closed so the client reconnects and learns the read-only scope.
 */
function onSchemaRaised(doc: Y.Doc, need: number): void {
  const hit: SchemaConnection[] = []
  for (const conn of (doc as unknown as { getConnections: () => SchemaConnection[] }).getConnections()) {
    const client = (conn.context as { schema?: unknown } | undefined)?.schema
    if (typeof client !== 'number' || client >= need || conn.readOnly) continue
    conn.readOnly = true
    hit.push(conn)
  }
  if (hit.length) reconnectForSchema(hit)
}

/** Close code of that reconnect: an ordinary close, so the provider connects again at once (not 4401/4403). */
export const SCHEMA_RECONNECT_CODE = 4000

function reconnectForSchema(conns: SchemaConnection[]): void {
  setImmediate(() => {
    for (const c of conns) {
      try {
        c.webSocket?.close(SCHEMA_RECONNECT_CODE, 'document-schema')
      } catch {
        // already closed
      }
    }
  })
}
/** Hocuspocus's message type of awareness frames. */
const AWARENESS_MESSAGE = 1
/** Hocuspocus's BroadcastStateless: a client asking the server to pass a payload to every connection. */
const BROADCAST_STATELESS_MESSAGE = 6

/** Close code of a socket that sent what no client of ours sends (an awareness flood, an update to the inbox, a stateless broadcast). */
export const REFUSED_FRAME_CODE = 4400

/**
 * A frame past the caps (0.22.1 N1): never applied. The socket is terminated (not closed: the frames it
 * already sent must not be handled while a close handshake runs), and the thrown error stops Hocuspocus
 * from handling this one (it closes the document's connection).
 */
function refuseFrame(connection: unknown, why: string): never {
  console.warn(`[inkling] collab socket closed: ${why}`)
  try {
    ;(connection as { webSocket?: { terminate?: () => void } }).webSocket?.terminate?.()
  } catch {
    // already gone
  }
  throw Object.assign(new Error(why), { code: REFUSED_FRAME_CODE, reason: 'refused' })
}

/** Pages with admitted updates waiting to be settled (quota/collabGrowth.ts settleCollabPage). */
const settling = new Set<string>()

/**
 * After an admitted update: Hocuspocus applies it in this turn of the event loop (its hook chain is
 * promises only), so on the next turn the page's counters can swap the frame's upper bounds for what the
 * document really holds (0.22.1 N1(a), N4).
 */
function settleSoon(documentName: string, document: Y.Doc): void {
  if (settling.has(documentName)) return
  settling.add(documentName)
  setImmediate(() => {
    settling.delete(documentName)
    if (hocuspocus.documents.get(documentName) !== document) return
    settleCollabPage(documentName, pendingUpdateBytes(document), liveStructCount(document))
  })
}

/** Close code of the storage reconnect: ordinary, so the provider connects again and is authorised read-only. */
export const STORAGE_RECONNECT_CODE = 4000

/**
 * An update did not fit (docs/adr/2530-*): the connection is read-only already (so nothing more from it
 * is applied); tell the client why and close its socket, so it reconnects and learns the read-only scope.
 */
function reconnectForStorage(conn: SchemaConnection & { sendStateless?: (p: string) => void }, why: string): void {
  try {
    conn.sendStateless?.(JSON.stringify({ t: 'storage', why }))
  } catch {
    // the socket is going away
  }
  setImmediate(() => {
    try {
      conn.webSocket?.close(STORAGE_RECONNECT_CODE, 'storage-full')
    } catch {
      // already closed
    }
  })
}

/**
 * The instance fuse (quota/instance.ts) tripped or cleared: live editing connections close so they come
 * back read-only, or read-only ones close so they are authorised anew. Only registered listeners run,
 * and the fuse only measures with LIMIT_INSTANCE_STORAGE_MB set.
 */
onInstanceFullChange((full) => {
  const sockets = new Set<{ close: (code?: number, reason?: string) => void }>()
  try {
    for (const [name, doc] of hocuspocus.documents) {
      if (!isPageDocument(name)) continue
      for (const conn of doc.getConnections()) {
        if (full === conn.readOnly) continue
        if (full) conn.readOnly = true
        const ws = (conn as unknown as SchemaConnection).webSocket
        if (ws) sockets.add(ws)
      }
    }
  } catch (err) {
    console.error('[inkling] instance fuse: collecting live connections failed', err)
  }
  setImmediate(() => {
    for (const ws of sockets) {
      try {
        ws.close(STORAGE_RECONNECT_CODE, full ? 'instance-full' : 'instance-room')
      } catch {
        // already closed
      }
    }
  })
})

/**
 * Broadcast a stateless message to the collab clients that have the page open.
 * No-op if the document is not in memory (= nobody has it open); only clients with it open need it.
 * Fully isolated so a broadcast failure never breaks the caller (REST API).
 * `membersOnly`: page guests on the document do not get it, for changes of something a guest cannot read.
 */
export function broadcastToPage(pageId: string, msg: object, opts: { membersOnly?: boolean } = {}): void {
  try {
    const filter = opts.membersOnly ? (c: { context?: unknown }) => !(c.context as { guest?: boolean } | undefined)?.guest : undefined
    hocuspocus.documents.get(pageId)?.broadcastStateless(JSON.stringify(msg), filter)
    kickLive()
  } catch (err) {
    console.error('[inkling] broadcastToPage failed', pageId, err)
  }
}

/**
 * Broadcast a stateless message to a user's inbox channel (`inbox:<userId>`).
 * No-op if the user isn't subscribed to the inbox; the next poll (the fallback) picks it up.
 */
export function broadcastToUser(userId: string, msg: object): void {
  try {
    hocuspocus.documents
      .get(`${INBOX_PREFIX}${userId}`)
      ?.broadcastStateless(JSON.stringify(msg))
    kickLive()
  } catch (err) {
    console.error('[inkling] broadcastToUser failed', userId, err)
  }
}

// Yjs updates are small: a 2 MB cap blocks abuse with huge frames.
const MAX_PAYLOAD = 2 * 1024 * 1024
// Max concurrent collab sockets per IP (upgrade rejected beyond it).
// Audit F2: behind the proxy (Caddy) the client IP is restored from XFF, so per-client isolation holds.
// Set generously so normal users (many tabs) aren't blocked; only runaway clients are.
const MAX_CONN_PER_IP = 40
// Audit F3: limit upgrade attempts themselves per IP with a sliding window (mitigates auth floods).
const UPGRADE_WINDOW_MS = 10_000
const MAX_UPGRADES_PER_WINDOW = 30
// Hardening H2: upgrades rejected with 401/429 never go through the ws.on('close') cleanup path, so
// upgradeHits entries linger. When the map grows past this threshold, an upgrade attempt sweeps
// every entry once against the window (drops expired timestamps + deletes empty arrays).
const UPGRADE_HITS_SWEEP_THRESHOLD = 1024

/**
 * Client IP of an upgrade request: X-Forwarded-For is honoured only through the TRUST_PROXY hops,
 * exactly like Fastify's trustProxy for HTTP requests (C-L3). Trusting XFF unconditionally let a
 * direct client pick any IP and dodge the per-IP limits below.
 */
function clientIp(req: IncomingMessage): string {
  return trustedClientIp(req.socket.remoteAddress, req.headers['x-forwarded-for'])
}

/** Wire the HTTP server's /collab upgrades to Hocuspocus. */
export function attachCollab(httpServer: HttpServer): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD,
    // Opening a large document (multi-MB Yjs state) used to send the first sync uncompressed; measured 3.7 MB -> 0.78 MB.
    perMessageDeflate: { threshold: 1024 },
  })

  // Active connection count per client IP.
  const connCountByIp = new Map<string, number>()
  // Storage guards (docs/adr/2530-*): the byte rate bucket per client IP.
  const bucketByIp = new Map<string, ByteBucket>()
  // Recent upgrade-attempt timestamps per client IP (sliding window).
  const upgradeHits = new Map<string, number[]>()

  // Don't propagate errors of the WebSocketServer itself (e.g. during upgrade handling) to the process.
  wss.on('error', (err) => {
    console.error('[inkling] collab wss error', err)
  })

  wss.on('connection', (socket: WebSocket, request: IncomingMessage) => {
    // the awareness each socket keeps (0.22.1 N1(c), every server)
    const awareness = newSocketAwareness()
    // and how fast it may speak (docs/adr/3117-*). Before Hocuspocus listens, as below.
    const limits = newSocketLimits()
    readAtRate(socket, limits)
    socket.on('message', (data: Buffer) => {
      const name = frameDocName(data)
      if (name === null || noteFrameName(limits, name)) return
      console.warn('[inkling] collab socket closed: it names too many documents')
      limits.cut = true
      socket.terminate()
    })
    if (!collabGuardsOn()) {
      hocuspocus.handleConnection(socket, request, { awareness, limits })
      return
    }
    // Storage limit or instance fuse set (docs/adr/2530-*): bound the bytes a socket sends per second
    // and the frames Hocuspocus queues for documents not connected on it (it keeps them without
    // limit). Listening before Hocuspocus does, so this runs first for every frame.
    // IPv6 per /64 (0.22.1 N1): one subscriber holds at least a /64
    const ip = ipPrefixKey(clientIp(request), 64)
    // kept after the last socket closes (a reconnect must not refill it); a bucket that has refilled
    // completely says nothing and goes when the map grows
    if (bucketByIp.size > 1024) for (const [k, b] of bucketByIp) if (!connCountByIp.has(k) && takeBytes(b, 0) && b.tokens >= SOCKET_BURST_BYTES) bucketByIp.delete(k)
    let bucket = bucketByIp.get(ip)
    if (!bucket) bucketByIp.set(ip, (bucket = newByteBucket()))
    const queueGuard = newSocketQueueGuard(bucket)
    let closing = false
    socket.on('message', (data: Buffer) => {
      if (closing) return
      const why = admitSocketFrame(queueGuard, data)
      if (!why) return
      closing = true
      limits.cut = true
      console.warn(`[inkling] collab socket closed: ${why === 'rate' ? 'it sent faster than the storage guard allows' : 'too many bytes for documents it has not opened'}`)
      // terminate, not close: the frames already received must not be handled while a close handshake runs
      socket.terminate()
    })
    hocuspocus.handleConnection(socket, request, { queueGuard, awareness, limits })
  })

  const reject = (socket: Duplex, status: string): void => {
    try {
      if (socket.writable) socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
    } catch {
      // ignore — destroyed below
    }
    socket.destroy()
  }

  httpServer.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    // A socket error before the WebSocket exists must not become an unhandled 'error' event.
    socket.on('error', () => socket.destroy())
    void (async () => {
      // Shutting down: no new collaborators while documents are being flushed (B-H2).
      if (lifecycle.shuttingDown) {
        reject(socket, '503 Service Unavailable')
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      if (pathname !== '/collab') {
        socket.destroy()
        return
      }

      const ip = clientIp(req)
      // The upgrade throttle and the connection cap count an IPv6 client per /64 (0.22.1 N1, every server:
      // the cap is), like the request limit (requestLimit.ts) and the byte bucket above; IPv4 (mapped ones
      // too) per address.
      const connKey = ipPrefixKey(ip, 64)

      // 0) Audit F3: sliding-window throttle on upgrade attempts (regardless of auth,
      //    blocked before any DB round trip; mitigates auth floods).
      const now = Date.now()
      // H2: rejection paths (401/429) skip the close cleanup, so upgradeHits can leak.
      //     When the map passes the threshold, sweep expired entries in bulk (delete empty arrays).
      if (upgradeHits.size > UPGRADE_HITS_SWEEP_THRESHOLD) {
        for (const [k, ts] of upgradeHits) {
          const fresh = ts.filter((t) => now - t < UPGRADE_WINDOW_MS)
          if (fresh.length === 0) upgradeHits.delete(k)
          else upgradeHits.set(k, fresh)
        }
      }
      const hits = (upgradeHits.get(connKey) ?? []).filter(
        (t) => now - t < UPGRADE_WINDOW_MS,
      )
      hits.push(now)
      upgradeHits.set(connKey, hits)
      if (hits.length > MAX_UPGRADES_PER_WINDOW) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n')
        socket.destroy()
        return
      }

      // 0) Cross-site WebSocket hijacking (C-L4, docs/adr/1062-*): a browser always sends Origin on
      //    the handshake, and the session cookie rides along, so another site's page must not open it.
      if (!upgradeOriginAllowed(req.headers).ok) {
        reject(socket, '403 Forbidden')
        return
      }

      // 1) Cookie auth at upgrade time: removes the pre-auth queuing window for anonymous sockets.
      //    (Per-document authorization is checked again in onAuthenticate: defense in depth.)
      const cookies = parseCookies(req.headers.cookie)
      const token = cookies[SESSION_COOKIE]
      const user = token ? await getSessionUser(token) : null
      if (!user) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }

      // 2) Per-IP connection cap: reject beyond it
      if ((connCountByIp.get(connKey) ?? 0) >= MAX_CONN_PER_IP) {
        socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n')
        socket.destroy()
        return
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        connCountByIp.set(connKey, (connCountByIp.get(connKey) ?? 0) + 1)
        // Always attach a listener so socket-level errors such as exceeding maxPayload don't kill
        // the process as an unhandled 'error' (prevents one-shot crashes from malicious clients).
        ws.on('error', (err) => {
          console.error('[inkling] collab ws error', err)
        })
        ws.on('close', () => {
          const n = (connCountByIp.get(connKey) ?? 1) - 1
          if (n <= 0) connCountByIp.delete(connKey)
          else connCountByIp.set(connKey, n)
          // Keep the upgradeHits map from growing without bound: clear expired records of IPs with no connections
          if (!connCountByIp.has(connKey)) {
            const fresh = (upgradeHits.get(connKey) ?? []).filter(
              (t) => Date.now() - t < UPGRADE_WINDOW_MS,
            )
            if (fresh.length === 0) upgradeHits.delete(connKey)
            else upgradeHits.set(connKey, fresh)
          }
        })
        wss.emit('connection', ws, req)
      })
    })().catch((err: unknown) => {
      // e.g. the session lookup failed because the database is down (B-H1): answer 503 instead
      // of leaving an unhandled rejection behind.
      console.error('[inkling] collab upgrade failed', err)
      reject(socket, '503 Service Unavailable')
    })
  })
}

/** Clean up Hocuspocus on shutdown */
export async function destroyCollab(): Promise<void> {
  storeBodiesFirst(true)
  try {
    await flushCollab()
  } finally {
    storeBodiesFirst(false)
  }
}

async function flushCollab(): Promise<void> {
  // Documents waiting for a store retry (docs/adr/1921-*): one last attempt each, now.
  for (const [name, r] of [...storeRetries]) {
    if (r.timer) clearTimeout(r.timer)
    r.timer = null
    await runStoreRetry(name, r)
  }
  const unsaved = unsavedPinnedDocuments()
  // From here the unload guard no longer pins: hocuspocus.destroy() waits for every document to
  // unload, and the derived-index flush below must still run. What could not be stored is named.
  collabDestroying = true
  if (unsaved.length) {
    console.error(`[inkling] shutting down with unsaved changes in ${unsaved.length} document(s): ${unsaved.join(', ')}`)
    for (const name of unsaved) {
      const r = storeRetries.get(name)
      storeRetries.delete(name)
      if (r?.timer) clearTimeout(r.timer)
      const doc = r?.doc as (Y.Doc & { removeDirectConnection: () => void; getConnectionsCount: () => number }) | undefined
      if (!doc) continue
      doc.removeDirectConnection()
      if (doc.getConnectionsCount() === 0) await hocuspocus.unloadDocument(doc as Parameters<typeof hocuspocus.unloadDocument>[0]).catch(() => {})
    }
  }
  try {
    await hocuspocus.destroy()
  } finally {
    collabDestroying = false
  }
  // Debounced derived-index passes must not be lost on shutdown.
  await flushDocIndexes()
}
