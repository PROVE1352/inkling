import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from '../db/index'
import { BoundedLru } from '../lru'
import { snapshotBlocks } from '../snapshotStore'
import { blocksToMarkdown, stateToBlocks } from './convert'
import type { NotationMode } from './notation'

/**
 * The Markdown of a document's bytes, made once (docs/adr/3121-*).
 *
 * What is shared is only what says nothing about the reader: the key is a digest of the very bytes
 * the caller holds, so it had to pass the page's permission check and read them first, and the text
 * depends on nothing but those bytes and the notation. Everything that differs from reader to reader
 * (names of link targets, chart data, view names, claims, `can:`) is put in by the caller afterwards,
 * into its own copy (a string). Exports with `linkTitles` or charts as tables do not come here.
 *
 * Calls for the same bytes while the text is being made wait for that one.
 */

type Notation = Extract<NotationMode, 'plain' | 'agent'>

const texts = new BoundedLru<string>(500, 10 * 60_000, 16 * 1024 * 1024, (s) => 200 + s.length * 2)
const making = new Map<string, Promise<string | null>>()

/** Test/bench hook. */
export const stateMarkdownStats = { made: 0, reused: 0 }

/** Introspection for the memory-cache inventory (docs/OPERATIONS.md). */
export function stateMarkdownSize(): { entries: number; bytes: number; making: number } {
  return { entries: texts.size, bytes: texts.byteSize, making: making.size }
}

export function clearStateMarkdown(): void {
  texts.clear()
}

function once(key: string, make: () => Promise<string | null>): Promise<string | null> {
  const hit = texts.get(key)
  if (hit !== undefined) {
    stateMarkdownStats.reused++
    return Promise.resolve(hit)
  }
  const running = making.get(key)
  if (running) {
    stateMarkdownStats.reused++
    return running
  }
  const p = (async () => {
    try {
      const text = await make()
      stateMarkdownStats.made++
      if (text !== null) texts.set(key, text)
      return text
    } finally {
      making.delete(key)
    }
  })()
  // set before `make` can finish: it always waits at least once
  making.set(key, p)
  return p
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Markdown of a stored (or live, encoded) Yjs state. Lets other requests in between the steps. */
export async function stateMarkdown(state: Uint8Array, notation: Notation): Promise<string> {
  const text = await once(`${notation}:${createHash('sha256').update(state).digest('base64url')}`, async () => {
    const blocks = stateToBlocks(state)
    await turn()
    return (await blocksToMarkdown(blocks, { assetMode: 'absolute', notation, inPieces: true })).markdown
  })
  return text!
}

/**
 * Plain Markdown of a version of a page; null when the page has no such version (now). A version is
 * never changed (its row may be packed differently, docs/adr/1100-*), so its id stands for its text.
 * The caller has checked that the person sees the page.
 */
export async function snapshotMarkdown(pageId: string, sid: string): Promise<string | null> {
  const there = await db.execute(sql`SELECT 1 FROM page_snapshots WHERE id = ${sid} AND page_id = ${pageId}`)
  if (!(there as unknown as unknown[]).length) return null
  return once(`version:${pageId}:${sid}`, async () => {
    const blocks = await snapshotBlocks(pageId, sid)
    if (!blocks) return null
    await turn()
    return (await blocksToMarkdown(blocks, { assetMode: 'absolute', notation: 'plain', inPieces: true })).markdown
  })
}
