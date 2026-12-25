import { sql } from 'drizzle-orm'
import { db } from './db/index'
import { BoundedLru } from './lru'

/**
 * Which threads lost the block they were written on (docs/adr/2652-*), for lists that span pages.
 *
 * The comment panel asks the open editor. A list cannot build a document per page on every poll, so it
 * looks for the block id in the bytes of the stored state: block ids are attribute values, which both
 * Yjs encodings write as plain UTF-8, and the text of a deleted block is garbage-collected from the
 * state (the attributes with it). Undo or a restored version brings the same id back.
 *
 * The answer per page version is remembered (`xmin` changes with every write of the row), so polling
 * an unchanged list reads no state.
 */

interface Anchor {
  threadId: string
  pageId: string
  blockId: string
  /** When the thread was started. */
  rootAt: Date | string
}

/** page → row version and, per block id looked up in that version, whether it is there */
const looked = new BoundedLru<{ version: string; has: Map<string, boolean> }>(2_000, 60 * 60_000)

/** Reads of a stored state (tests: an unchanged list reads none). */
export const anchorStats = { stateReads: 0 }

/** Thread ids whose block is not in the page's stored body. The caller has checked who may see the pages. */
export async function goneAnchors(anchors: Anchor[]): Promise<Set<string>> {
  const gone = new Set<string>()
  const pageIds = [...new Set(anchors.map((a) => a.pageId))]
  if (pageIds.length === 0) return gone
  const docs = (await db.execute(sql`
    SELECT page_id AS "pageId", xmin::text AS version, updated_at AS "updatedAt" FROM page_docs
     WHERE page_id = ANY(${`{${pageIds.join(',')}}`}::uuid[])
  `)) as unknown as { pageId: string; version: string; updatedAt: Date | string }[]
  for (const d of docs) {
    // A thread newer than the stored body may be on a block that is still on its way: not known yet.
    const known = anchors.filter((a) => a.pageId === d.pageId && +new Date(a.rootAt) <= +new Date(d.updatedAt))
    if (known.length === 0) continue
    let seen = looked.get(d.pageId)
    if (seen?.version !== d.version) seen = undefined
    const missing = known.filter((a) => !seen?.has.has(a.blockId))
    if (missing.length > 0) {
      const [row] = (await db.execute(sql`
        SELECT state, xmin::text AS version FROM page_docs WHERE page_id = ${d.pageId}
      `)) as unknown as { state: Buffer; version: string }[]
      if (!row) continue
      anchorStats.stateReads++
      if (seen?.version !== row.version) seen = { version: row.version, has: new Map() }
      const bytes = Buffer.from(row.state.buffer, row.state.byteOffset, row.state.byteLength)
      for (const a of missing) seen.has.set(a.blockId, bytes.includes(a.blockId, 0, 'utf8'))
      looked.set(d.pageId, seen)
    }
    for (const a of known) if (seen?.has.get(a.blockId) === false) gone.add(a.threadId)
  }
  return gone
}
