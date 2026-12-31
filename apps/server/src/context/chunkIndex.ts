import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { recordAudit } from '../workspaceAdmin'
import { db, writeTx } from '../db/index'
import { pageChunkIndex, pageChunks, pageDocs, pages } from '../db/schema'
import type { AnyBlock } from '../md/convert'
import { stateToBlocks } from '../md/convert'
import { blocksToPlainText, reindexPageText, TEXT_CUT_MARK } from '../md/textIndex'
import { bumpChunkEpoch, bumpIndexEpoch } from '../versions'
import { outboxCommitted } from '../outbox'
import { ownEdits } from '../basisMarks'
import { recordSectionChanges } from './changeLog'
import { INJECTION_RULES_VERSION } from './injectionScan'
import type { PageSectionDelta, SectionState } from './changeLog'
import type { Chunk } from './chunker'
import { CHUNKER_VERSION, chunkBlocks, chunkHash, joinParts, scanChunk } from './chunker'

/**
 * Section index maintenance (docs/adr/0926-*).
 *
 * reindexPageChunks diffs the new chunk list against the stored rows by position and writes only
 * rows whose hash changed (typing in one section rewrites one row and its GIN entries), deletes
 * rows past the new end, and stamps the marker. It never throws (logs only), like the other
 * derived indexes, so a store or import never fails because of it.
 */

const UPSERT_BATCH = 400
/** Caps of CHUNKER_VERSION 2 (a version-2 index under both was complete). */
const V2_TEXT_CAP_BYTES = 200 * 1024
const V2_MAX_CHUNKS = 2_000

interface ExistingRow {
  ord: number
  hash: string
  anchor: string
  sectionHash: string
  headingPath: string
  blockId: string | null
  level: number
  suspicious: string[]
}

export interface ReindexOptions {
  /** false for the boot backfill: re-indexing old pages must not flood the change feed. */
  log?: boolean
  /** Chunks already computed by the caller (docIndexer computes them for its signature). */
  chunks?: Chunk[]
}

/** Test/bench hook. */
export const chunkIndexStats = { runs: 0, rowsWritten: 0, rowsDeleted: 0, skipped: 0 }

function sectionsOfRows(rows: { anchor: string; headingPath: string; blockId: string | null; sectionHash: string; level: number }[]) {
  const out: { anchor: string; headingPath: string; blockId: string | null; version: string; level: number }[] = []
  for (const r of rows) {
    const last = out[out.length - 1]
    if (last && last.anchor === r.anchor) continue
    out.push({ anchor: r.anchor, headingPath: r.headingPath, blockId: r.blockId, version: r.sectionHash, level: r.level })
  }
  return out
}

function sectionsOfChunks(chunks: Chunk[]): SectionState[] {
  const out: SectionState[] = []
  const parts: string[][] = []
  for (const c of chunks) {
    const last = out[out.length - 1]
    if (last && last.anchor === c.anchor) {
      parts[parts.length - 1].push(c.text)
      continue
    }
    parts.push([c.text])
    out.push({
      anchor: c.anchor,
      headingPath: c.headingPath,
      blockId: c.blockId,
      text: c.text,
      version: c.sectionHash,
      order: out.length,
      level: c.level,
    })
  }
  for (const [i, s] of out.entries()) s.text = joinParts(parts[i], s.headingPath, s.version)
  return out
}

/**
 * Returns true when page_chunks matches `blocks` afterwards (written or already equal), false when
 * the page is gone or the write failed (the outline/section freshness record relies on it,
 * docs/adr/1041-*).
 */
export async function reindexPageChunks(
  pageId: string,
  blocks: AnyBlock[],
  opts: ReindexOptions = {},
): Promise<boolean> {
  try {
    chunkIndexStats.runs++
    const chunks = opts.chunks ?? chunkBlocks(blocks)
    const [page] = await db
      .select({
        workspaceId: pages.workspaceId,
        scope: pages.scope,
        createdBy: pages.createdBy,
        version: pageChunkIndex.version,
        flagsVersion: pageChunkIndex.flagsVersion,
      })
      .from(pages)
      .leftJoin(pageChunkIndex, eq(pageChunkIndex.pageId, pages.id))
      .where(eq(pages.id, pageId))
      .limit(1)
    if (!page) return false // page gone (purged meanwhile)
    const existing: ExistingRow[] = await db
      .select({
        ord: pageChunks.ord,
        hash: pageChunks.hash,
        anchor: pageChunks.anchor,
        sectionHash: pageChunks.sectionHash,
        headingPath: pageChunks.headingPath,
        blockId: pageChunks.blockId,
        level: pageChunks.level,
        suspicious: pageChunks.suspicious,
      })
      .from(pageChunks)
      .where(eq(pageChunks.pageId, pageId))
      .orderBy(asc(pageChunks.ord))

    // The hash covers the flags, but a copy made before 0.29 kept the hash and lost them (docs/adr/2914-*).
    const changed = chunks.filter((c) => {
      const old = existing[c.ord]
      return old?.hash !== c.hash || old.suspicious.join(',') !== c.suspicious.join(',')
    })
    const removedFrom = chunks.length
    const hasRemoved = existing.length > removedFrom
    if (changed.length === 0 && !hasRemoved && page.version === CHUNKER_VERSION && page.flagsVersion === INJECTION_RULES_VERSION) {
      chunkIndexStats.skipped++
      return true
    }

    // Old text of sections whose version changed or that disappeared (for the change feed).
    const logIt = opts.log !== false
    const after = sectionsOfChunks(chunks)
    const afterByAnchor = new Map(after.map((s) => [s.anchor, s]))
    const oldSections = sectionsOfRows(existing)
    const staleAnchors = oldSections
      .filter((s) => afterByAnchor.get(s.anchor)?.version !== s.version)
      .map((s) => s.anchor)
    const oldText = new Map<string, string>()
    if (logIt && staleAnchors.length) {
      const rows = await db
        .select({ anchor: pageChunks.anchor, text: pageChunks.text })
        .from(pageChunks)
        .where(and(eq(pageChunks.pageId, pageId), inArray(pageChunks.anchor, staleAnchors)))
        .orderBy(asc(pageChunks.ord))
      const parts = new Map<string, string[]>()
      for (const r of rows) {
        const list = parts.get(r.anchor)
        if (list) list.push(r.text)
        else parts.set(r.anchor, [r.text])
      }
      for (const s of oldSections) {
        const list = parts.get(s.anchor)
        if (list) oldText.set(s.anchor, joinParts(list, s.headingPath, s.version))
      }
    }

    // Change-feed entry (docs/adr/0932-*, 1080-*): computed before, queued in the same transaction
    // as the chunk rows, so a crash can never keep the new index and lose the change.
    const delta: PageSectionDelta | null = logIt
      ? {
          pageId,
          workspaceId: page.workspaceId,
          scope: page.scope,
          ownerId: page.createdBy,
          firstIndex: page.version === null,
          before: oldSections.map((s, i) => ({
            anchor: s.anchor,
            headingPath: s.headingPath,
            blockId: s.blockId,
            text: oldText.get(s.anchor) ?? afterByAnchor.get(s.anchor)?.text ?? '',
            version: s.version,
            order: i,
            level: s.level,
          })),
          after,
        }
      : null
    await writeTx(async (tx) => {
      for (let i = 0; i < changed.length; i += UPSERT_BATCH) {
        const batch = changed.slice(i, i + UPSERT_BATCH)
        await tx
          .insert(pageChunks)
          .values(
            batch.map((c) => ({
              pageId,
              ord: c.ord,
              workspaceId: page.workspaceId,
              anchor: c.anchor,
              blockId: c.blockId,
              headingPath: c.headingPath,
              level: c.level,
              part: c.part,
              text: c.text,
              grams: c.grams,
              tokenEstimate: c.tokens,
              suspicious: c.suspicious,
              hash: c.hash,
              sectionHash: c.sectionHash,
            })),
          )
          .onConflictDoUpdate({
            target: [pageChunks.pageId, pageChunks.ord],
            set: {
              anchor: sql`excluded.anchor`,
              blockId: sql`excluded.block_id`,
              headingPath: sql`excluded.heading_path`,
              level: sql`excluded.level`,
              part: sql`excluded.part`,
              text: sql`excluded.text`,
              grams: sql`excluded.grams`,
              tokenEstimate: sql`excluded.token_estimate`,
              suspicious: sql`excluded.suspicious`,
              hash: sql`excluded.hash`,
              sectionHash: sql`excluded.section_hash`,
              updatedAt: sql`now()`,
            },
          })
      }
      if (hasRemoved) {
        await tx.delete(pageChunks).where(and(eq(pageChunks.pageId, pageId), gte(pageChunks.ord, removedFrom)))
      }
      await tx
        .insert(pageChunkIndex)
        .values({ pageId, version: CHUNKER_VERSION, flagsVersion: INJECTION_RULES_VERSION })
        .onConflictDoUpdate({
          target: pageChunkIndex.pageId,
          set: { version: CHUNKER_VERSION, flagsVersion: INJECTION_RULES_VERSION, indexedAt: sql`now()` },
        })
      if (delta) {
        // In a savepoint: a failed log write never fails the index (it is logged, like before).
        try {
          await tx.transaction((sp) => recordSectionChanges(delta, sp))
        } catch (err) {
          console.error('[inkling] change feed write failed', pageId, err)
        }
      }
    })
    if (delta) outboxCommitted(['change'])
    if (delta) ownEdits(delta) // docs/adr/3161-*
    // First detection per page and rule goes to the audit log (docs/adr/0977-*); best effort.
    const flagged = [...new Set(chunks.flatMap((c) => c.suspicious))]
    if (flagged.length) await auditSuspicious(pageId, page.workspaceId, flagged, chunks)
    chunkIndexStats.rowsWritten += changed.length
    chunkIndexStats.rowsDeleted += Math.max(0, existing.length - removedFrom)
    bumpIndexEpoch()
    // find_context cache of this workspace (docs/adr/1550-*)
    bumpChunkEpoch(page.workspaceId)

    return true
  } catch (err) {
    console.error('[inkling] page_chunks reindex failed', pageId, err)
    return false
  }
}

/**
 * Version 2 → 3 only lifted the 200 KB text cap (docs/adr/1040-*). A version-2 index whose rows
 * stay under that cap was never cut, so it equals what version 3 would write: stamp it as current
 * instead of decoding every page again at boot. Only pages that may have been cut are re-indexed.
 */
async function promoteUncutIndexes(): Promise<number> {
  const rows = (await db.execute(sql`
    UPDATE page_chunk_index m SET version = 3
     WHERE m.version = 2
       AND NOT EXISTS (
         SELECT 1 FROM page_chunks c WHERE c.page_id = m.page_id
          GROUP BY c.page_id HAVING sum(octet_length(c.text)) > ${V2_TEXT_CAP_BYTES} OR count(*) >= ${V2_MAX_CHUNKS}
       )
    RETURNING m.page_id
  `)) as unknown as unknown[]
  return rows.length
}

/**
 * Version 3 → 4 only taught the chunker the nodes the server schema gained (callout, mention, page /
 * link embed, plugin block; docs/adr/1500-*): a document holding none of them chunks exactly as in
 * version 3. Yjs keeps node names as plain UTF-8 in both update encodings (the test the mention
 * index already relies on, docs/adr/1002-*), so a state without any of these names is stamped as
 * current; the rest are re-indexed. A name in ordinary text only costs that page a re-index.
 */
async function promoteWithoutNewNodes(): Promise<number> {
  const names = ['callout', 'mention', 'pageEmbed', 'linkEmbed', 'pluginBlock']
  const any = sql.join(
    names.map((n) => sql`position(${Buffer.from(n)}::bytea in d.state) > 0`),
    sql` OR `,
  )
  const rows = (await db.execute(sql`
    UPDATE page_chunk_index m SET version = 4
     WHERE m.version = 3
       AND NOT EXISTS (SELECT 1 FROM page_docs d WHERE d.page_id = m.page_id AND (${any}))
    RETURNING m.page_id
  `)) as unknown as unknown[]
  return rows.length
}

/**
 * Boot pass for flags the injection rules no longer give (docs/adr/0979-*). page_chunks.suspicious is
 * computed when a page is indexed, so a narrower rule (INJECTION_RULES_VERSION 2) would leave the old flag
 * on a section until someone edits that page — and every connection that reads it turns suggest-only
 * (docs/adr/2040-*). Re-judges only the flagged rows (an unflagged row cannot gain a flag from a rule that
 * only narrowed), writes the new flags and the hash the chunker would now give (so the next index pass
 * sees no change), and leaves a row alone when an index pass rewrote it meanwhile (hash compare). Runs at
 * every boot; with nothing to change it is one sequential scan of page_chunks for rows with flags (no index
 * on the column; flagged rows are few). Returns how many rows changed.
 */
export async function rescanFlaggedChunks(log: (msg: string) => void = console.log, batch = 500): Promise<number> {
  const BATCH = Math.max(1, batch)
  let changed = 0
  let after: { pageId: string; ord: number } | null = null
  const workspaces = new Set<string>()
  try {
    for (;;) {
      const rows = (await db.execute(sql`
        SELECT page_id AS "pageId", ord, workspace_id AS "workspaceId", anchor, block_id AS "blockId",
               heading_path AS "headingPath", level, part, text, suspicious, hash, section_hash AS "sectionHash"
          FROM page_chunks
         WHERE cardinality(suspicious) > 0
           ${after ? sql`AND (page_id, ord) > (${after.pageId}::uuid, ${after.ord})` : sql``}
         ORDER BY page_id, ord
         LIMIT ${BATCH}
      `)) as unknown as {
        pageId: string
        ord: number
        workspaceId: string
        anchor: string
        blockId: string | null
        headingPath: string
        level: number
        part: number
        text: string
        suspicious: string[]
        hash: string
        sectionHash: string
      }[]
      for (const r of rows) {
        const now = scanChunk(r.headingPath, r.part, r.text)
        if (now.join(',') === r.suspicious.join(',')) continue
        const res = (await db.execute(sql`
          UPDATE page_chunks SET suspicious = ${`{${now.join(',')}}`}::text[], hash = ${chunkHash(r, now)}
           WHERE page_id = ${r.pageId} AND ord = ${r.ord} AND hash = ${r.hash}
          RETURNING 1 AS one
        `)) as unknown as unknown[]
        if (res.length) {
          changed++
          workspaces.add(r.workspaceId)
        }
      }
      if (rows.length < BATCH) break
      const last = rows[rows.length - 1]
      after = { pageId: last.pageId, ord: last.ord }
      await new Promise((resolve) => setImmediate(resolve))
    }
    if (changed > 0) {
      bumpIndexEpoch()
      for (const w of workspaces) bumpChunkEpoch(w)
      log(`[inkling] page_chunks: ${changed} section flags re-judged with injection rules version ${INJECTION_RULES_VERSION}`)
    }
  } catch (err) {
    console.error('[inkling] page_chunks flag re-scan failed', err)
  }
  return changed
}

type JudgedRow = Parameters<typeof chunkHash>[0] & { pageId: string; ord: number; workspaceId: string; suspicious: string[]; hash: string }

/**
 * Judges every section of the pages whose flags are not known to be complete (page_chunk_index.flags_version
 * below the rules' version, docs/adr/2914-*): copies made before 0.29 have none although their text calls for
 * them. Pages are taken `batch` at a time and marked when done, so a restart goes on where it stopped and a
 * later boot finds nothing to do. No transaction is held: each row that changes is one update, guarded by the
 * hash it was read with (an index pass that rewrote it meanwhile judged it itself).
 */
export async function judgeUnjudgedPages(
  log: (msg: string) => void = console.log,
  opts: { batch?: number; pauseMs?: number; maxPages?: number; pageIds?: string[]; shouldStop?: () => boolean } = {},
): Promise<{ pages: number; changed: number }> {
  const BATCH = opts.batch ?? 50
  const ROWS = 200 // judged in about 20 ms
  const pause = () => new Promise((resolve) => setTimeout(resolve, opts.pauseMs ?? 50))
  const max = opts.maxPages ?? Infinity
  let done = 0
  let changed = 0
  let after: string | null = null
  const list = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`
  try {
    while (done < max && !opts.shouldStop?.()) {
      const ids: string[] = ((await db.execute(sql`
        SELECT page_id AS id FROM page_chunk_index
         WHERE flags_version < ${INJECTION_RULES_VERSION}
           ${after ? sql`AND page_id > ${after}::uuid` : sql``}
           ${opts.pageIds ? sql`AND page_id = ANY(${list(opts.pageIds)})` : sql``}
         ORDER BY page_id LIMIT ${Math.min(BATCH, max - done)}
      `)) as unknown as { id: string }[]).map((r) => r.id)
      if (!ids.length) break
      after = ids[ids.length - 1]
      const workspaces = new Set<string>()
      const found = new Map<string, { workspaceId: string; chunks: { anchor: string; suspicious: string[] }[] }>()
      let row: { pageId: string; ord: number } | null = null
      for (;;) {
        const rows = (await db.execute(sql`
          SELECT page_id AS "pageId", ord, workspace_id AS "workspaceId", anchor, block_id AS "blockId",
                 heading_path AS "headingPath", level, part, text, suspicious, hash, section_hash AS "sectionHash"
            FROM page_chunks
           WHERE page_id = ANY(${list(ids)})
             ${row ? sql`AND (page_id, ord) > (${row.pageId}::uuid, ${row.ord})` : sql``}
           ORDER BY page_id, ord LIMIT ${ROWS}
        `)) as unknown as JudgedRow[]
        for (const r of rows) {
          const now = scanChunk(r.headingPath, r.part, r.text)
          if (now.join(',') === r.suspicious.join(',')) continue
          const res = (await db.execute(sql`
            UPDATE page_chunks SET suspicious = ${`{${now.join(',')}}`}::text[], hash = ${chunkHash(r, now)}
             WHERE page_id = ${r.pageId} AND ord = ${r.ord} AND hash = ${r.hash}
            RETURNING 1 AS one
          `)) as unknown as unknown[]
          if (!res.length) continue
          changed++
          workspaces.add(r.workspaceId)
          const f = found.get(r.pageId) ?? { workspaceId: r.workspaceId, chunks: [] }
          f.chunks.push({ anchor: r.anchor, suspicious: now })
          found.set(r.pageId, f)
        }
        if (rows.length < ROWS) break
        const last: JudgedRow = rows[rows.length - 1]
        row = { pageId: last.pageId, ord: last.ord }
        await pause()
      }
      await db.execute(sql`
        UPDATE page_chunk_index SET flags_version = ${INJECTION_RULES_VERSION}
         WHERE page_id = ANY(${list(ids)}) AND flags_version < ${INJECTION_RULES_VERSION}
      `)
      done += ids.length
      if (workspaces.size) {
        bumpIndexEpoch()
        for (const w of workspaces) bumpChunkEpoch(w)
        for (const [pageId, f] of found) {
          await auditSuspicious(pageId, f.workspaceId, [...new Set(f.chunks.flatMap((c) => c.suspicious))], f.chunks)
        }
      }
      await pause()
    }
    if (changed > 0) log(`[inkling] page_chunks: ${changed} section flags set right on ${done} pages judged again`)
  } catch (err) {
    console.error('[inkling] page_chunks flag pass failed; it goes on at the next boot', err)
  }
  return { pages: done, changed }
}

/** Boot hook of judgeUnjudgedPages, after the other passes had their start; the returned function stops it (shutdown). */
export function startFlagPass(log: (msg: string) => void, delayMs = 20_000): () => void {
  let stopped = false
  const timer = setTimeout(() => void judgeUnjudgedPages(log, { shouldStop: () => stopped }), delayMs)
  timer.unref?.()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}

/**
 * Boot backfill: pages with a document but no current section-index marker, 50 per batch, yielding
 * to the event loop between batches and stopping after `maxPages` (the rest continue next boot or
 * on their next edit). Failed pages are still stamped so they are not reselected forever.
 */
export async function backfillPageChunks(
  log: (msg: string) => void = console.log,
  maxPages = 50_000,
): Promise<number> {
  const BATCH = 50
  let total = 0
  // flags of sections indexed under older, wider injection rules (docs/adr/0979-*)
  await rescanFlaggedChunks(log)
  try {
    if (CHUNKER_VERSION === 4) {
      const promoted = await promoteUncutIndexes()
      if (promoted > 0) log(`[inkling] page_chunks: ${promoted} complete version-2 indexes kept as version 3`)
      const kept = await promoteWithoutNewNodes()
      if (kept > 0) log(`[inkling] page_chunks: ${kept} version-3 indexes without callouts, mentions or embeds kept as version 4`)
    }
    while (total < maxPages) {
      const rows = await db
        .select({ pageId: pageDocs.pageId, state: pageDocs.state })
        .from(pageDocs)
        .leftJoin(pageChunkIndex, eq(pageChunkIndex.pageId, pageDocs.pageId))
        .where(or(isNull(pageChunkIndex.pageId), lt(pageChunkIndex.version, CHUNKER_VERSION)))
        .limit(BATCH)
      if (rows.length === 0) break
      for (const row of rows) {
        try {
          const blocks = stateToBlocks(row.state)
          await reindexPageChunks(row.pageId, blocks, { log: false })
          // A page cut by the old 200 KB cap also gets the head + tail body text (docs/adr/1040-*).
          const text = blocksToPlainText(blocks)
          if (text.includes(TEXT_CUT_MARK)) await reindexPageText(row.pageId, blocks, text)
        } catch (err) {
          console.error('[inkling] page_chunks backfill failed for page', row.pageId, err)
        }
        // reindexPageChunks swallows its own errors; make sure the page is not picked again
        await db
          .insert(pageChunkIndex)
          .values({ pageId: row.pageId, version: CHUNKER_VERSION })
          .onConflictDoUpdate({ target: pageChunkIndex.pageId, set: { version: CHUNKER_VERSION } })
          .catch(() => {})
      }
      total += rows.length
      if (rows.length < BATCH) break
      await new Promise((resolve) => setImmediate(resolve))
    }
    if (total > 0) log(`[inkling] page_chunks backfill done — ${total} pages`)
  } catch (err) {
    console.error('[inkling] page_chunks backfill failed', err)
  }
  return total
}

/** Records `content.suspicious` once per (page, rule); later detections of the same rule are not repeated. */
async function auditSuspicious(pageId: string, workspaceId: string, rules: string[], chunks: { anchor: string; suspicious: string[] }[]) {
  try {
    const seen = (await db.execute(sql`
      SELECT DISTINCT after->>'rule' AS rule FROM workspace_audit_events
       WHERE workspace_id = ${workspaceId} AND action = 'content.suspicious' AND target_id = ${pageId}
    `)) as unknown as { rule: string | null }[]
    const known = new Set(seen.map((r) => r.rule))
    const fresh = rules.filter((r) => !known.has(r)).sort()
    if (!fresh.length) return
    const [p] = await db.select({ title: pages.title }).from(pages).where(eq(pages.id, pageId)).limit(1)
    for (const rule of fresh) {
      const anchors = [...new Set(chunks.filter((c) => c.suspicious.includes(rule)).map((c) => c.anchor))].slice(0, 10)
      await recordAudit(db, {
        workspaceId,
        actor: null,
        action: 'content.suspicious',
        target: { type: 'page', id: pageId, label: p?.title || 'Untitled' },
        after: { rule, sections: anchors },
      })
    }
  } catch (err) {
    console.error('[inkling] suspicious-content audit failed', pageId, err)
  }
}
