// The sync gate (docs/adr/2201-*): the provider's `token` callback.
//
// On every (re)connect Hocuspocus's provider awaits `token()` before it sends Auth and SyncStep1, and
// it answers the server's SyncStep1 with everything the local doc has. So the only place to decide
// whether a device copy (or a tab that typed through an outage) may merge is before Auth: here. A
// document that is still empty has nothing to merge and passes without a request. Otherwise the gate
// asks /sync-check, runs decide(), and either returns (merge) or throws, which makes the provider give
// the document up (authenticationFailed); the caller then reopens it from the server.
//
// Updates typed while the check runs are sent before Auth; the server queues them for that document
// on that socket and processes them only after an Auth that never comes when the gate throws. The
// caller never authenticates that name on the same socket again (collabSocket marks it denied).
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION, SCHEMA_PARAM } from '@inkling/shared'
import { decide, type Decision, type ServerCheck } from './decide'
import type { PageCopy } from './pageCopy'
import { isCanvas } from './reviveCanvas'

/** Thrown by `check` for an answer that says nothing about access (network, 5xx, 401, 2FA). */
export class CheckUnavailable extends Error {}

export const GATE_RETRIES = 3
/** Longest pause between two questions of a page that waits. */
export const GATE_PAUSE_MAX_MS = 30_000

/**
 * A page written on this device is made on the server before anybody asks about it (docs/adr/3041-*): a 404
 * for it would read as "no access" and delete the only copy. Set by runtime.ts.
 */
let untilMade: ((pageId: string) => Promise<'made' | 'gone'>) | null = null
export function setUntilMade(fn: typeof untilMade): void {
  untilMade = fn
}

export function docIsEmpty(doc: Y.Doc): boolean {
  return Y.encodeStateVector(doc).length <= 1
}

export function createGate(opts: {
  doc: Y.Doc
  copy: Pick<PageCopy, 'pending' | 'gen' | 'localClients'> & Partial<Pick<PageCopy, 'schema' | 'stored' | 'unsent'>>
  /** `state`: the answer is to bring the document along, for `rebase` */
  check: (state: boolean) => Promise<ServerCheck>
  /** a canvas with edits that wait here, right before it may merge: settles what the server has against them (docs/adr/3146-*) */
  rebase?: (state: Uint8Array) => Promise<void>
  /** carries out a non-merge decision (or 'retry') before the provider gives the document up */
  onBlocked: (d: Decision | { kind: 'retry' }) => Promise<void> | void
  /**
   * An open page: goes on asking while this is true, however long the server gives no answer. Nothing is sent and
   * nothing is let go meanwhile, so what was typed keeps its unsent mark (docs/adr/3046-*). Without it the gate
   * gives up after GATE_RETRIES.
   */
  waits?: () => boolean
  /** with `waits`: GATE_RETRIES questions in a row went without an answer (true), or one was answered again (false) */
  onUnanswered?: (unanswered: boolean) => void
  /** true: there is nothing to ask about (or nowhere to keep it), the document syncs as one without a copy */
  skip?: () => boolean
  sleep?: (ms: number) => Promise<void>
}): () => Promise<string> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const { waits } = opts
  // One question at a time: every new connection (and the watchdog) calls for a token of its own.
  let latest = 0
  let failed = 0
  return async () => {
    if (docIsEmpty(opts.doc) || opts.skip?.()) return 'cookie'
    const mine = ++latest
    const over = () => !!waits && mine !== latest
    let server: ServerCheck | null = null
    for (let attempt = 0; waits ? waits() : attempt < GATE_RETRIES; attempt++) {
      try {
        server = await opts.check(!!opts.rebase && isCanvas(opts.doc) && opts.copy.pending())
        break
      } catch (err) {
        if (!(err instanceof CheckUnavailable)) throw err
        if (over()) break
        if (++failed === GATE_RETRIES) opts.onUnanswered?.(true)
        if (waits) await sleep(Math.min(GATE_PAUSE_MAX_MS, 1000 * 2 ** (failed - 1)) * (0.75 + Math.random() / 2))
        else if (attempt < GATE_RETRIES - 1) await sleep(1000 * 2 ** attempt)
        if (over()) break
      }
    }
    // a later call has taken over: this one must not sign in a second time
    if (over()) return new Promise<never>(() => {})
    if (waits && !waits()) throw new Error('offline-gate:left')
    if (failed >= GATE_RETRIES) opts.onUnanswered?.(false)
    failed = 0
    if (!server) {
      await opts.onBlocked({ kind: 'retry' })
      throw new Error('offline-gate:retry')
    }
    const stored = opts.copy.stored?.()
    const d = decide(
      {
        pending: opts.copy.pending(),
        gen: opts.copy.gen(),
        sv: Y.decodeStateVector(Y.encodeStateVector(opts.doc)),
        localClients: opts.copy.localClients(),
        schema: opts.copy.schema?.(),
        stored: stored ? Y.decodeStateVector(stored) : null,
        sent: opts.copy.unsent?.() === false,
      },
      server,
      Y.decodeStateVector,
    )
    if (d.kind === 'merge') {
      if (server.kind === 'ok' && server.state) await opts.rebase?.(server.state)
      return 'cookie'
    }
    await opts.onBlocked(d)
    throw new Error(`offline-gate:${d.kind}`)
  }
}

/**
 * GET /api/pages/:id/sync-check as a ServerCheck; CheckUnavailable for anything that is not an answer about access.
 * `schema`: the document schema of the copy's unsent edits; below this build's, the server says what the page needs (docs/adr/2425-*).
 */
export async function fetchSyncCheck(pageId: string, fetchImpl: typeof fetch = fetch, schema?: number, state = false): Promise<ServerCheck> {
  if (untilMade && (await untilMade(pageId)) === 'gone') return { kind: 'gone' }
  let res: Response
  const asked = [...(schema !== undefined && schema < DOC_SCHEMA_VERSION ? [`${SCHEMA_PARAM}=${schema}`] : []), ...(state ? ['state=1'] : [])]
  const q = asked.length ? `?${asked.join('&')}` : ''
  try {
    res = await fetchImpl(`/api/pages/${encodeURIComponent(pageId)}/sync-check${q}`, { credentials: 'same-origin', cache: 'no-store' })
  } catch {
    throw new CheckUnavailable('network')
  }
  if (res.status === 403 || res.status === 404) {
    // 403 TWO_FACTOR_REQUIRED is about the session, not the page: not a reason to delete anything
    const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null
    if (body?.error?.code === 'TWO_FACTOR_REQUIRED') throw new CheckUnavailable('two-factor')
    return { kind: 'gone' }
  }
  if (!res.ok) throw new CheckUnavailable(`status ${res.status}`)
  const j = (await res.json()) as { gen: number; canEdit: boolean; trashed: boolean; sv: string; stored?: string; needs?: number; state?: string }
  return {
    kind: 'ok',
    gen: j.gen,
    canEdit: j.canEdit,
    trashed: j.trashed,
    sv: fromBase64(j.sv),
    ...(j.stored ? { stored: fromBase64(j.stored) } : {}),
    ...(typeof j.needs === 'number' ? { needs: j.needs } : {}),
    ...(j.state ? { state: fromBase64(j.state) } : {}),
  }
}

export function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
}
