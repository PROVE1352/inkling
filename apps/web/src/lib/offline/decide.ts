// Whether a device copy may sync with the server (docs/adr/2201-*). Pure: no IndexedDB, no socket.
//
// Every server write edits the page's one Y.Doc, so merging a device copy can neither revive text the
// server deleted nor double the body. What a blind merge can do is lose edits without a word: an edit
// made offline inside a block that a version restore, an AI-edit revert, a split or a full rewrite
// removed lands in a deleted block. Those writes bump the page's generation; unsent edits based on an
// older generation are kept as a recovery item instead. A copy holding ops the server no longer has
// (a database restored from a backup, a crash that lost acknowledged but unstored edits) is kept as a
// recovery item too: merging it would quietly push newer content back over the restored state.
// Unsent edits made by an app older than the page's newest node type (docs/adr/2425-*) are kept too:
// that app's editor deleted the nodes it did not know, and merging would send those deletions.

/** What GET /api/pages/:id/sync-check answered (or why it did not). */
export type ServerCheck =
  /** `needs`: the document schema the page needs (docs/adr/2425-*), only when the copy's edits are older than this build */
  /** `stored`: state vector of its database, only when what it has in memory (`sv`) is ahead of that (docs/adr/3110-*) */
  /** `state`: the document itself, where asked for: a canvas with edits that wait here (docs/adr/3146-*) */
  | { kind: 'ok'; gen: number; canEdit: boolean; trashed: boolean; sv: Uint8Array; stored?: Uint8Array; needs?: number; state?: Uint8Array }
  /** 403 / 404: no access any more (member removed, page made private, guest row gone, purged) */
  | { kind: 'gone' }

export type LocalCopy = {
  /** unsent local edits exist (this tab's or ones stored on the device) */
  pending: boolean
  /** generation the copy descends from (null: never learned, e.g. an older server) */
  gen: number | null
  /** state vector of the local document */
  sv: Map<number, number>
  /** clientIDs whose ops may legitimately be missing on the server (they made the unsent edits) */
  localClients: ReadonlySet<number>
  /** document schema of the oldest app that made the unsent edits (docs/adr/2425-*); 1 for copies of 0.19 and older */
  schema?: number
  /** state vector of what the server last said is in its database (null: it never did, 0.36 and older) */
  stored?: Map<number, number> | null
  /** a server had every pending edit in memory once; what it had not stored when it died is lost there (docs/adr/3110-*) */
  sent?: boolean
}

export type Decision =
  /** sync as usual: the copy's unsent edits (if any) go to the server */
  | { kind: 'merge' }
  /** do not sync this document: keep its unsent edits as a recovery item, start over from the server */
  | { kind: 'recover'; reason: 'replaced' | 'restored' | 'readonly' | 'trashed' | 'outdated' }
  /** do not sync: nothing unsent and the page is in the trash, or no text is missing there: drop the copy, start over */
  | { kind: 'reset'; reason: 'trashed' | 'stored' }
  /** no access: delete the copy (unsent edits included, ADR 2203) */
  | { kind: 'forget' }

/** True when the server has every op of `local` except those of `skip` (same history). */
export function serverHasHistory(server: Map<number, number>, local: Map<number, number>, skip: ReadonlySet<number>): boolean {
  for (const [client, clock] of local) {
    if (skip.has(client)) continue
    if ((server.get(client) ?? 0) < clock) return false
  }
  return true
}

/** Whether the server's database has everything the pending edits wrote. What they deleted it cannot say. */
export function textIsStored(local: Pick<LocalCopy, 'sv' | 'localClients'>, stored: Map<number, number>): boolean {
  if (!local.localClients.size) return false // an old copy that does not say who wrote them
  for (const c of local.localClients) if ((stored.get(c) ?? 0) < (local.sv.get(c) ?? 0)) return false
  return true
}

export function decide(local: LocalCopy, server: ServerCheck, decodeSv: (sv: Uint8Array) => Map<number, number>): Decision {
  if (server.kind === 'gone') return { kind: 'forget' }
  // The tab was closed between the last letter and the server's word that it is stored: nothing to keep or to ask about.
  const known = local.pending && textIsStored(local, decodeSv(server.stored ?? server.sv))
  if (server.trashed) return local.pending && !known ? { kind: 'recover', reason: 'trashed' } : { kind: 'reset', reason: 'trashed' }
  // Even without unsent marks: those ops were acknowledged once and the server lost them since. Where it says what it has
  // stored, only that counts: what it lost of the last seconds in a crash, anybody's, goes back up (docs/adr/3110-*).
  if (local.stored ? !serverHasHistory(decodeSv(server.sv), local.stored, new Set()) : !serverHasHistory(decodeSv(server.sv), local.sv, local.localClients))
    return { kind: 'recover', reason: 'replaced' }
  if (!local.pending || (known && local.sent)) return { kind: 'merge' }
  if (known && ((server.needs !== undefined && (local.schema ?? 1) < server.needs) || (local.gen !== null && server.gen !== local.gen) || !server.canEdit))
    return { kind: 'reset', reason: 'stored' }
  // Made by an app that did not know every node type now on the page (docs/adr/2425-*): its editor
  // deleted what it could not show, and those deletions are among the unsent edits.
  if (server.needs !== undefined && (local.schema ?? 1) < server.needs) return { kind: 'recover', reason: 'outdated' }
  // Unknown generation on either side (older server, copy never synced): the history check above is all we have.
  if (local.gen !== null && server.gen !== local.gen) return { kind: 'recover', reason: 'restored' }
  // The server would drop these edits (SyncStatus false) on every reconnect: stop and show them instead.
  if (!server.canEdit) return { kind: 'recover', reason: 'readonly' }
  return { kind: 'merge' }
}

/**
 * Whether an open page has to say that there is nothing to show without the server: no copy on this device
 * and the server's document never arrived. A page that did load keeps its editor when the line drops;
 * what is typed then is stored and uploaded like any other edit (docs/adr/2202-*).
 */
export function nothingToShow(s: { hadCopy: boolean; loaded: boolean; unreachable: boolean }): boolean {
  return s.unreachable && !s.hadCopy && !s.loaded
}
