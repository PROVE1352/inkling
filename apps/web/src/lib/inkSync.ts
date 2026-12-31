// Ink layer sync rules — kept free of React so they can be tested on their own.
// See docs/adr/0815-* (412 merge), 0854-* (single in-flight save), 1340-* (no save before load) and 3007-* (a save
// whose answer never came).
import type { InkStroke } from '@inkling/shared'

/** Server version the local strokes are based on: `updatedAt` (null = no ink yet) and its stroke ids. */
export interface InkBase {
  updatedAt: string | null
  ids: Set<string>
  /**
   * Strokes added or erased by saves on this version that got no answer: the server may have done it or not. The
   * next answer brings another version, and with it a base that knows (a save on the old one can no longer succeed).
   */
  unsure?: Set<string>
}

/** The base after a save of `sent` on it got no answer. */
export function unanswered(base: InkBase, sent: InkStroke[]): InkBase {
  const ids = new Set(sent.map((s) => s.id))
  const unsure = new Set(base.unsure)
  for (const id of ids) if (!base.ids.has(id)) unsure.add(id)
  for (const id of base.ids) if (!ids.has(id)) unsure.add(id)
  return { ...base, unsure }
}

/**
 * First load of a page's ink. Strokes drawn while the GET was still on its way are kept on top of the
 * server's list instead of being replaced by it.
 */
export function mergeLoaded(server: InkStroke[], local: InkStroke[]): InkStroke[] {
  if (local.length === 0) return server
  const serverIds = new Set(server.map((s) => s.id))
  return [...server, ...local.filter((s) => !serverIds.has(s.id))]
}

/**
 * 412 INK_CONFLICT merge: the server's strokes, minus those that were in the base and were erased
 * here, plus strokes added here that the server does not have. A stroke of the base that the server no longer has
 * was erased by somebody else and goes, unless it is `unsure`: then a save of our own may have erased it, and
 * what is on this screen now counts (erased, answer lost, undone: it is wanted).
 */
export function mergeConflict(server: InkStroke[], local: InkStroke[], base: Set<string>, unsure: Set<string> = new Set()): InkStroke[] {
  const localIds = new Set(local.map((s) => s.id))
  const serverIds = new Set(server.map((s) => s.id))
  return [
    ...server.filter((s) => localIds.has(s.id) || !(base.has(s.id) || unsure.has(s.id))),
    ...local.filter((s) => (!base.has(s.id) || unsure.has(s.id)) && !serverIds.has(s.id)),
  ]
}

/**
 * The server's ink changed while the layer is open (another device or member, docs/adr/2813-*): the same
 * merge as after a 412, or null when `server` is not newer than what the local strokes are based on (the
 * answer to our own save, or a read that was already on its way when we saved).
 */
export function mergeNewer(
  server: { strokes: InkStroke[]; updatedAt: string | null },
  local: InkStroke[],
  base: InkBase,
): { strokes: InkStroke[]; base: InkBase } | null {
  const time = (at: string | null) => (at ? Date.parse(at) : 0)
  if (time(server.updatedAt) <= time(base.updatedAt)) return null
  return {
    strokes: mergeConflict(server.strokes, local, base.ids, base.unsure),
    base: { updatedAt: server.updatedAt, ids: new Set(server.strokes.map((s) => s.id)) },
  }
}

/** Pause after the last change before a save; a long list (a PUT sends all of it) waits longer. */
export function inkSaveDelay(strokes: number): number {
  return strokes > 1000 ? 1200 : 500
}

/**
 * A save may go out only once the layer knows which server version it is editing. Without a base the
 * PUT would carry no `expectedUpdatedAt` and replace the page's ink with whatever is local (often
 * nothing), so the save waits for the load instead.
 */
export function canSaveInk(base: InkBase | undefined): base is InkBase {
  return base !== undefined
}
