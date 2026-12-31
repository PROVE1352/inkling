import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from './db/index'
import { chunkBlocks, splitSections } from './context/chunker'
import { reindexPageChunks } from './context/chunkIndex'
import { docToBlocks } from './md/convert'
import { docFromStoredState } from './yState'
import { extractInternalLinks, extractLinkSections } from './md/convert'
import { reindexPageLinks } from './md/linkIndex'
import { blocksToTagText, extractTags, reindexPageTags } from './md/tagIndex'
import { extractTasks, reindexPageTasks } from './md/taskIndex'
import { blocksToPlainText, reindexPageText } from './md/textIndex'
import { actorOfBlock, addStep, currentEditActor, editsBy, editsStored, forgetSteps, hasPendingEdits, indexingAs, joined, plainJoin, withoutStored } from './context/attribution'
import type { Edits, Step } from './context/attribution'
import { liveDoc } from './liveConnections'
import { lifecycle } from './lifecycle'
import { mentionSignature, syncDocMentions } from './notify/producers'
// a function called only once a pass has run (no use while modules load, so a cycle through it is harmless)
import { noteIndexPassDone } from './quota/storage'

/**
 * Derived-index pipeline for live collaborative documents (docs/adr/0750-*).
 *
 * The Hocuspocus store hook persists the Yjs state every 2–10 s while someone types. Rebuilding
 * the derived indexes (page_links, page_texts, page_tags, page_tasks, page_chunks) on every store meant a
 * full Yjs→BlockNote conversion plus ~30 SQL statements per store. This module:
 *
 *  1. debounces indexing per page (trailing INDEX_DEBOUNCE_MS, at most INDEX_MAX_WAIT_MS behind),
 *     keeping only the newest state buffer per page;
 *  2. indexes immediately when the store came from a server-side DirectConnection (REST/MCP edits
 *     expect fresh indexes when the request returns) or when the last client left the document;
 *  3. skips each index write whose derived value did not change since the last run (signature
 *     cache), so typing only rewrites page_texts and leaves links/tags/tasks alone;
 *  4. serialises runs per page so two runs never interleave their delete+insert.
 *
 * Single-instance assumption (like the rest of the in-memory state): indexes of a page edited on
 * another instance would be rebuilt by that instance.
 */

const INDEX_DEBOUNCE_MS = 8_000
const INDEX_MAX_WAIT_MS = 30_000
/** Signature entries older than this force a full rewrite (self-heals any drift). */
const SIGNATURE_TTL_MS = 10 * 60_000
/** Upper bound of remembered signatures (LRU by insertion order). */
const MAX_SIGNATURES = 2_000
/** Upper bound of pages waiting for a debounced pass (each holds its newest state buffer). */
const MAX_PENDING = 200

interface Pending {
  /** Bodies in their order, each with whose changes it has; the last one is the newest. */
  steps: Step[]
  /** page_docs.updated_at (text) of the stored state, or null when unknown (docs/adr/1041-*). */
  stamp: string | null
  firstAt: number
  timer: NodeJS.Timeout
}

interface Signature {
  links: string
  text: string
  tags: string
  tasks: string
  chunks: string
  /** Sorted mentioned user ids (docs/adr/1002-*). */
  mentions: string
  at: number
}

/** The signature of a step that failed. */
const FAILED = '\u0000failed'

const pending = new Map<string, Pending>()
const running = new Map<string, Promise<void>>()
const signatures = new Map<string, Signature>()
/**
 * Freshness record (docs/adr/1041-*): page → stamp (page_docs.updated_at as text) of the stored
 * state whose section index pass completed last. Outline/section reads answer from page_chunks
 * only while this equals the current stored (or live, unchanged) state and no pass is queued.
 */
const indexedStamps = new Map<string, string>()

function digest(s: string): string {
  return createHash('sha1').update(s).digest('base64')
}

/** Test/bench hook: counters of what the pipeline actually did. */
export const docIndexStats = { runs: 0, conversions: 0, links: 0, text: 0, tags: 0, tasks: 0, chunks: 0, mentions: 0 }

function rememberStamp(pageId: string, stamp: string | null): void {
  indexedStamps.delete(pageId)
  if (stamp === null) return
  indexedStamps.set(pageId, stamp)
  if (indexedStamps.size > MAX_SIGNATURES) {
    const oldest = indexedStamps.keys().next().value
    if (oldest !== undefined) indexedStamps.delete(oldest)
  }
}

async function runIndex(pageId: string, pass: Pass): Promise<void> {
  if (await runIndexPass(pageId, pass)) forgetRetry(pageId)
  else if (!pass.isRetry) retryLater(pageId)
}

/** A pass that failed is run once more after this time (docs/adr/2933-*); tests shorten it. */
export const docIndexRetry = { ms: 3 * 60_000 }
const retries = new Map<string, NodeJS.Timeout>()

function forgetRetry(pageId: string): void {
  clearTimeout(retries.get(pageId))
  retries.delete(pageId)
}

/** Once: after that the next edit or the next boot indexes the page. */
function retryLater(pageId: string): void {
  if (!retries.has(pageId)) armRetry(pageId)
}

function armRetry(pageId: string, isSecond = false): void {
  const timer = setTimeout(() => {
    retries.delete(pageId)
    void indexAgain(pageId).catch((err) => {
      console.error('[inkling] index retry failed', pageId, err)
      // the state could not even be read: the database is away still, or again
      if (!isSecond && !retries.has(pageId)) armRetry(pageId, true)
    })
  }, docIndexRetry.ms * (1 + Math.random() / 2))
  timer.unref?.()
  retries.set(pageId, timer)
}

/** The stored state again, unless a pass for something newer is due anyway. Whose it is stands in `owed`. */
async function indexAgain(pageId: string): Promise<void> {
  const [row] = (await db.execute(sql`SELECT state, updated_at::text AS stamp FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer; stamp: string }[]
  if (!row || lifecycle.shuttingDown || !docIndexIdle(pageId) || hasPendingEdits(liveDoc(pageId))) return
  indexedStamps.delete(pageId)
  await runSerial(pageId, [{ state: row.state, edits: editsStored() }], row.stamp, true)
}

/**
 * Whose changes a pass was to log or to notify of and did not (docs/adr/2937-*). The next pass finds them in its
 * body, so they are its changes too: as its own author's alone, an agent's write would take the typing before it along.
 */
const owed = new Map<string, { chunks?: Edits; mentions?: Edits }>()

function owe(pageId: string, edits: Edits): { chunks: Edits; mentions: Edits } {
  const o = owed.get(pageId)
  if (o) edits = withoutStored(edits)
  const all = { chunks: o?.chunks ? joined(o.chunks, edits) : edits, mentions: o?.mentions ? joined(o.mentions, edits) : edits }
  owed.delete(pageId)
  owed.set(pageId, all)
  if (owed.size > MAX_SIGNATURES) owed.delete(owed.keys().next().value!)
  return all
}

function settle(pageId: string, step: 'chunks' | 'mentions'): void {
  const o = owed.get(pageId)
  if (!o) return
  delete o[step]
  if (!o.chunks && !o.mentions) owed.delete(pageId)
}

/** False: a step could not be written. */
async function runIndexPass(pageId: string, { state, stamp, edits }: Pass): Promise<boolean> {
  docIndexStats.runs++
  const { chunks: chunkEdits, mentions: mentionEdits } = owe(pageId, edits)
  // One decode per pass (docs/adr/1102-*): the mention walk reads the Yjs tree first, then BlockNote
  // reads the same throwaway doc (its read deletes nodes the server schema lacks, mention chips among
  // them). The live document is never read here: copying it costs as much as decoding the state.
  // The throwaway doc is left to the GC, as stateToBlocks always did.
  const decoded = docFromStoredState(state)
  const mention = mentionSignature(state, decoded)
  const blocks = docToBlocks(decoded)
  docIndexStats.conversions++
  const text = blocksToPlainText(blocks)
  const links = extractInternalLinks(blocks).filter((t) => t !== pageId).sort()
  // the headings section links name are part of the link index (page_links.sections, docs/adr/2101-*)
  const linkSections = [...extractLinkSections(blocks).entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  // tags come from a separate walk that skips code (blocks and inline spans)
  const tagText = blocksToTagText(blocks)
  const tags = extractTags(tagText)
  const tasks = extractTasks(blocks)
  const chunks = chunkBlocks(blocks)
  const next: Signature = {
    links: linkSections.length ? `${links.join(',')}|${JSON.stringify(linkSections)}` : links.join(','),
    text: digest(text),
    tags: tags.join('\u0000'),
    tasks: digest(JSON.stringify(tasks)),
    chunks: digest(chunks.map((c) => c.hash).join(',')),
    mentions: mention.sig,
    at: Date.now(),
  }
  const prev = signatures.get(pageId)
  const fresh = prev && next.at - prev.at < SIGNATURE_TTL_MS ? prev : undefined
  // A step that fails must not be remembered as done (docs/adr/2933-*): its signature is one no page has, so
  // the next pass writes it again, and without the stamp the page counts as stale at the next boot.
  let ok = true
  const failed = (step: 'links' | 'text' | 'tags' | 'tasks' | 'chunks' | 'mentions') => {
    next[step] = FAILED
    ok = false
  }
  if (!fresh || fresh.links !== next.links) {
    docIndexStats.links++
    if (!(await reindexPageLinks(pageId, blocks))) failed('links')
  }
  if (!fresh || fresh.text !== next.text) {
    docIndexStats.text++
    if (!(await reindexPageText(pageId, blocks, text))) failed('text')
  }
  if (!fresh || fresh.tags !== next.tags) {
    docIndexStats.tags++
    if (!(await reindexPageTags(pageId, blocks, tagText))) failed('tags')
  }
  if (!fresh || fresh.tasks !== next.tasks) {
    docIndexStats.tasks++
    if (!(await reindexPageTasks(pageId, blocks))) failed('tasks')
  }
  if (!fresh || fresh.chunks !== next.chunks) {
    // Section index for agent retrieval + change feed (docs/adr/0926-*, 0932-*); diffed per row inside.
    docIndexStats.chunks++
    const sections = new Map(splitSections(blocks).map((s) => [s.anchor, blocks.slice(s.start, s.end).flatMap((b) => b.id ?? [])]))
    if (!(await indexingAs(pageId, chunkEdits, sections, () => reindexPageChunks(pageId, blocks, { chunks })))) failed('chunks')
  }
  if (next.chunks !== FAILED) settle(pageId, 'chunks')
  if (!fresh || fresh.mentions !== next.mentions) {
    // @mentions in the body → notifications for people newly mentioned (docs/adr/1002-*).
    docIndexStats.mentions++
    const actorAt = (top: number) => actorOfBlock(pageId, blocks[top]?.id)
    await indexingAs(pageId, mentionEdits, new Map(), () => syncDocMentions(pageId, blocks, mention.mentions, actorAt)).catch((err) => {
      console.error('[inkling] mention sync failed', pageId, err)
      failed('mentions')
    })
  }
  if (next.mentions !== FAILED) settle(pageId, 'mentions')
  // Keep the signature's age from the last full rewrite so the TTL really forces one.
  if (fresh) next.at = fresh.at
  signatures.delete(pageId)
  signatures.set(pageId, next)
  if (signatures.size > MAX_SIGNATURES) {
    const oldest = signatures.keys().next().value
    if (oldest !== undefined) signatures.delete(oldest)
  }
  rememberStamp(pageId, ok ? stamp : null)
  // The pass is complete: record which stored state the indexes reflect, so
  // a boot after a crash can tell the pages whose queued pass was lost (docs/adr/1924-*).
  // One that is not leaves a mark older than any state: the index of a new page has none, which reads as current.
  if (stamp !== null) {
    await db
      .execute(ok
        ? sql`UPDATE page_chunk_index SET doc_updated_at = ${stamp}::timestamptz
               WHERE page_id = ${pageId} AND (doc_updated_at IS NULL OR doc_updated_at < ${stamp}::timestamptz)`
        : sql`UPDATE page_chunk_index SET doc_updated_at = 'epoch' WHERE page_id = ${pageId} AND doc_updated_at IS NULL`)
      .catch((err: unknown) => console.error('[inkling] index stamp write failed', pageId, err))
  }
  return ok
}

/**
 * Index passes are numbered when their state is chosen (0.22.1, docs/adr/2548-*): the storage limit's
 * estimate of a store's index rows (quota/storage.ts) stands until a pass numbered after that store has
 * written its rows (noteIndexPassDone, which returns at once without a storage limit).
 */
let passSeq = 0
/** The number the next index pass will be given is greater than this. */
export function indexPassSeq(): number {
  return passSeq
}

interface Pass extends Step {
  stamp: string | null
  /** The state is newer than the body with `stamp`: one that has no stamp took the place of a store. */
  ahead: boolean
  /** The last one of its call, for the state that was stored. */
  final: boolean
  isRetry: boolean
  seq: number
  waiters: (() => void)[]
}
const joinPasses = (older: Pass, newer: Pass): Pass => ({
  ...newer,
  stamp: newer.stamp ?? older.stamp,
  ahead: newer.stamp === null ? older.stamp !== null : newer.ahead,
  final: older.final || newer.final,
  isRetry: older.isRetry && newer.isRetry,
  waiters: [...older.waiters, ...newer.waiters],
})
/** The passes of a page that wait for the one that runs. */
const waiting = new Map<string, Pass[]>()
/** The one that runs. */
const current = new Map<string, Pass>()

/**
 * Runs index passes for the page after those in flight. Of one author's writes at most one waits: a newer state
 * takes its place, number included, and everyone who waited for it waits for that. Twenty quick writes to a
 * large page would else decode and index it twenty times, and keep as many copies of it in memory
 * (docs/adr/2933-*). States with changes of different authors each get their pass, up to a number (docs/adr/2935-*).
 */
function runSerial(pageId: string, steps: Step[], stamp: string | null, isRetry = false): Promise<void> {
  const line = waiting.get(pageId) ?? []
  waiting.set(pageId, line)
  return new Promise<void>((done) => {
    for (const [i, step] of steps.entries()) {
      const final = i === steps.length - 1
      addStep(line, { ...step, stamp: final ? stamp : null, ahead: false, final, isRetry, seq: ++passSeq, waiters: final ? [done] : [] }, joinPasses)
    }
    forgetSteps(steps)
    if (!running.has(pageId)) running.set(pageId, Promise.resolve().then(() => runLine(pageId, line)))
  })
}

async function runLine(pageId: string, line: Pass[]): Promise<void> {
  for (let pass = line.shift(); pass; pass = line.shift()) {
    current.set(pageId, pass)
    try {
      await runIndex(pageId, pass)
      if (pass.ahead) indexedStamps.delete(pageId)
      if (pass.final) noteIndexPassDone(pageId, pass.seq)
    } catch (err) {
      console.error('[inkling] store indexing failed', pageId, err)
    }
    for (const done of pass.waiters) done()
  }
  forgetSteps(line)
  current.delete(pageId)
  waiting.delete(pageId)
  running.delete(pageId)
}

/**
 * Schedules (or, with immediate=true, runs and awaits) derived-index maintenance for a page.
 * The newest state always wins; an immediate run supersedes a pending debounced one.
 * `stamp` identifies the stored state (page_docs.updated_at as text) for the freshness record. `edits`: whose
 * changes the state has, after the bodies in `before` (context/attribution.ts); else the caller's.
 */
export function scheduleDocIndex(
  pageId: string,
  state: Uint8Array,
  immediate: boolean,
  stamp: string | null = null,
  edits: { before: Step[]; now: Edits } = { before: [], now: editsBy(currentEditActor(pageId)) },
): Promise<void> {
  const p = pending.get(pageId)
  // Until a pass for this state completes, the section index may trail the document.
  indexedStamps.delete(pageId)
  const steps = p?.steps ?? []
  for (const step of [...edits.before, { state, edits: edits.now }]) addStep(steps, step, plainJoin)
  forgetSteps(edits.before)
  if (immediate) {
    if (p) {
      clearTimeout(p.timer)
      pending.delete(pageId)
    }
    return runSerial(pageId, steps, stamp)
  }
  const now = Date.now()
  const firstAt = p?.firstAt ?? now
  if (p) clearTimeout(p.timer)
  const wait = Math.max(0, Math.min(INDEX_DEBOUNCE_MS, firstAt + INDEX_MAX_WAIT_MS - now))
  if (!p && pending.size >= MAX_PENDING) {
    // Bound memory (one state buffer per pending page): run the oldest pending pass now.
    const oldest = pending.keys().next().value
    if (oldest !== undefined) {
      const o = pending.get(oldest)!
      clearTimeout(o.timer)
      pending.delete(oldest)
      void runSerial(oldest, o.steps, o.stamp)
    }
  }
  const timer = setTimeout(() => {
    const cur = pending.get(pageId)
    if (!cur) return
    pending.delete(pageId)
    void runSerial(pageId, cur.steps, cur.stamp)
  }, wait)
  timer.unref?.()
  pending.set(pageId, { steps, stamp, firstAt, timer })
  return Promise.resolve()
}

/** Indexes the stored body again, because its last pass is missing or was lost: not the change of who asks for it (docs/adr/2937-*). */
export function indexStoredBody(pageId: string, state: Uint8Array, immediate: boolean, stamp: string | null): Promise<void> {
  return scheduleDocIndex(pageId, state, immediate, stamp, { before: [], now: editsStored() })
}

/**
 * Runs the page's pending (debounced) pass now, if there is one, and waits for the page's passes that are due now:
 * they have all that was stored so far. Not for those that come meanwhile, which on a busy page never end (docs/adr/2937-*).
 * The store hook calls it when it skips an unchanged state that would have indexed immediately.
 */
export function flushDocIndex(pageId: string): Promise<void> {
  const p = pending.get(pageId)
  if (p) {
    clearTimeout(p.timer)
    pending.delete(pageId)
    return runSerial(pageId, p.steps, p.stamp)
  }
  const last = waiting.get(pageId)?.at(-1) ?? current.get(pageId)
  return last ? new Promise<void>((done) => last.waiters.push(done)) : Promise.resolve()
}

/** Drops cached signatures (e.g. after an out-of-band reindex) so the next run rewrites all. */
export function forgetDocIndex(pageId: string): void {
  signatures.delete(pageId)
  indexedStamps.delete(pageId)
}

/**
 * Stamp of the stored state the page's section index reflects, or null when unknown or when a
 * pass is queued or running (the index may trail the document then). docs/adr/1041-*.
 */
export function indexedStamp(pageId: string): string | null {
  if (pending.has(pageId) || running.has(pageId)) return null
  return indexedStamps.get(pageId) ?? null
}

/** No index pass queued or running for the page. */
export function docIndexIdle(pageId: string): boolean {
  return !pending.has(pageId) && !running.has(pageId)
}

/**
 * Records that page_chunks was verified equal to the stored state `stamp` (a read decoded that
 * state and compared chunk hashes). Ignored while a pass is queued or running.
 */
export function adoptIndexedStamp(pageId: string, stamp: string): void {
  if (pending.has(pageId) || running.has(pageId)) return
  rememberStamp(pageId, stamp)
}

/** Runs every pending index pass now and waits for all in-flight passes (shutdown / tests). */
export async function flushDocIndexes(): Promise<void> {
  for (const [pageId, p] of [...pending]) {
    clearTimeout(p.timer)
    pending.delete(pageId)
    void runSerial(pageId, p.steps, p.stamp)
  }
  await Promise.all([...running.values()])
}

/** Introspection for the memory-cache inventory (docs/OPERATIONS.md). */
export function docIndexerSizes(): { pending: number; running: number; signatures: number; indexedStamps: number } {
  return { pending: pending.size, running: running.size, signatures: signatures.size, indexedStamps: indexedStamps.size }
}
