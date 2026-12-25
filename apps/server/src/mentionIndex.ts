import { setImmediate as yieldLoop } from 'node:timers/promises'
import { sql } from 'drizzle-orm'
import { db, withSsdPlanCosts } from './db/index'
import { escapeLike } from './util'
import { addTitle, aliasList, findTitles, mentionKey, titleDictionary } from './titleMentions'
import type { TitleDictionary } from './titleMentions'

/**
 * Which page titles stand in which page texts, per workspace (docs/adr/2631-*). Kept in memory and
 * brought up to date when someone asks, not when a page is stored: a store would have to look at every
 * other page when a title changes, and most workspaces are never asked.
 *
 * First question about a workspace: every text is read once, in batches, giving the event loop back
 * between them. After that a question reads one line per page (title, aliases, page_texts.updated_at),
 * then only the texts that changed, and for new titles only the texts that a trigram probe finds.
 * Titles that are gone stay in the dictionary: whether a title counts is decided by the reader.
 *
 * RAW FACTS: this covers every live page of the workspace, private ones included. Nothing here may be
 * returned or counted without the viewer's node set (graphMentions.ts).
 */

interface WorkspaceIndex {
  dict: TitleDictionary
  /** page -> stamp of the text the hits were read from, and title key -> count. */
  pages: Map<string, { stamp: string; hits: Map<string, number> }>
  usedAt: number
}

const MAX_WORKSPACES = 40
const BATCH = 100
/** More new titles than this at once: reading every text again is cheaper than a probe each. */
const MAX_PROBES = 40

const indexes = new Map<string, WorkspaceIndex>()
const running = new Map<string, Promise<Map<string, Map<string, number>>>>()

/** Work done so far, for tests and benchmarks. */
export const mentionIndexStats = { texts: 0, probes: 0 }

export function _resetMentionIndex(): void {
  indexes.clear()
  mentionIndexStats.texts = 0
  mentionIndexStats.probes = 0
}

/** page -> title keys in its text, for every live page of the workspace. See RAW FACTS above. */
export async function titleHits(workspaceId: string): Promise<Map<string, Map<string, number>>> {
  // one pass at a time per workspace; a question that waited looks again (cheap when nothing changed)
  for (let before = running.get(workspaceId); before; before = running.get(workspaceId)) await before.catch(() => {})
  const job = refresh(workspaceId)
  running.set(workspaceId, job)
  try {
    return await job
  } finally {
    running.delete(workspaceId)
  }
}

async function refresh(workspaceId: string): Promise<Map<string, Map<string, number>>> {
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.aliases, t.updated_at::text AS stamp
      FROM pages p LEFT JOIN page_texts t ON t.page_id = p.id
     WHERE p.workspace_id = ${workspaceId} AND p.deleted_at IS NULL
  `)) as unknown as { id: string; title: string; aliases: unknown; stamp: string | null }[]
  const keys = new Set<string>()
  for (const r of rows) {
    for (const name of [r.title, ...aliasList(r.aliases)]) {
      const k = mentionKey(name)
      if (k) keys.add(k)
    }
  }
  let ix = indexes.get(workspaceId)
  const fresh = ix ? [...keys].filter((k) => !ix!.dict.keys.has(k)) : []
  if (!ix || fresh.length > MAX_PROBES) ix = { dict: titleDictionary(keys), pages: new Map(), usedAt: 0 }

  const live = new Set(rows.map((r) => r.id))
  for (const id of ix.pages.keys()) if (!live.has(id)) ix.pages.delete(id)
  // new titles: the texts that may hold them, looked at for these titles only
  const unchanged = rows.filter((r) => r.stamp !== null && ix!.pages.get(r.id)?.stamp === r.stamp).map((r) => r.id)
  if (fresh.length && ix.pages.size) {
    for (const k of fresh) addTitle(ix.dict, k)
    const only = titleDictionary(fresh)
    for (const id of await probe(unchanged, fresh)) {
      const text = await textOf(id)
      const entry = ix.pages.get(id)
      if (entry) for (const [k, n] of findTitles(text, only)) entry.hits.set(k, n)
    }
  }
  const known = new Set(unchanged)
  const changed = rows.filter((r) => r.stamp !== null && !known.has(r.id)).map((r) => r.id)
  for (let i = 0; i < changed.length; i += BATCH) {
    const texts = (await db.execute(sql`
      SELECT page_id AS id, text, updated_at::text AS stamp FROM page_texts WHERE page_id = ANY(${`{${changed.slice(i, i + BATCH).join(',')}}`}::uuid[])
    `)) as unknown as { id: string; text: string; stamp: string }[]
    let spent = 0
    for (const t of texts) {
      ix.pages.set(t.id, { stamp: t.stamp, hits: findTitles(t.text, ix.dict) })
      mentionIndexStats.texts++
      spent += t.text.length
      if (spent > 100_000) {
        spent = 0
        await yieldLoop()
      }
    }
    await yieldLoop()
  }
  ix.usedAt = Date.now()
  indexes.set(workspaceId, ix)
  if (indexes.size > MAX_WORKSPACES) {
    const oldest = [...indexes].reduce((a, b) => (a[1].usedAt <= b[1].usedAt ? a : b))[0]
    indexes.delete(oldest)
  }
  return new Map([...ix.pages].map(([id, p]) => [id, p.hits]))
}

/** Of `ids`, the pages whose text may hold one of the titles: its longest word through the trigram index. */
async function probe(ids: string[], keys: string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const allowed = new Set(ids)
  const out = new Set<string>()
  for (const k of keys) {
    mentionIndexStats.probes++
    const longest = k.split(' ').reduce((a, b) => (b.length > a.length ? b : a))
    // a word under three characters has no trigram: the whole title as written then
    const pattern = [...longest].length >= 3 ? longest : k
    // the trigram index even for a common word: a scan would decompress every text (docs/adr/0755-*)
    const rows = (await withSsdPlanCosts((tx) => tx.execute(sql`SELECT page_id AS id FROM page_texts WHERE text ILIKE ${`%${escapeLike(pattern)}%`}`))) as unknown as { id: string }[]
    for (const r of rows) if (allowed.has(r.id)) out.add(r.id)
  }
  return [...out]
}

async function textOf(id: string): Promise<string> {
  mentionIndexStats.texts++
  const [r] = (await db.execute(sql`SELECT text FROM page_texts WHERE page_id = ${id}`)) as unknown as { text: string }[]
  return r?.text ?? ''
}
