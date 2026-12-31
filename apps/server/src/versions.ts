import { aiCacheKey } from './aiScope'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { db } from './db/index'

/**
 * Change markers used for cheap cache validation (docs/adr/0752-*, 0753-*).
 *
 * indexEpoch: bumped by every write to a derived index (page_links/texts/tags/tasks). Live
 * typing bumps pages.updated_at at store time but the derived indexes follow later (debounced,
 * docs/adr/0750-*), so caches over index-backed data must include this as well.
 */
let epoch = 0
/** Distinguishes epochs of different processes (the counter restarts at 0 on boot). */
const BOOT_ID = randomUUID().slice(0, 8)

export function bumpIndexEpoch(): void {
  epoch++
}

export function indexEpoch(): string {
  return `${BOOT_ID}:${epoch}`
}

/**
 * Section index (page_chunks) rewrites per workspace, for the find_context cache
 * (docs/adr/1550-*): finer than indexEpoch, which every link/tag/task write anywhere moves.
 * Process-local like indexEpoch; one small number per workspace that was reindexed since boot.
 */
const chunkEpochs = new Map<string, number>()

export function bumpChunkEpoch(workspaceId: string): void {
  chunkEpochs.set(workspaceId, (chunkEpochs.get(workspaceId) ?? 0) + 1)
}

export function chunkEpoch(workspaceId: string): string {
  return `${BOOT_ID}:${chunkEpochs.get(workspaceId) ?? 0}`
}

/**
 * How the pages of a workspace are arranged (order, parent, pin, child order, dividers): these changes
 * leave pages.updated_at alone, since nobody edited the page (docs/adr/2782-*), so the marker below
 * counts them here. Call it after the commit: a request in between keeps the old tag and asks again.
 */
const treeEpochs = new Map<string, number>()

export function bumpTreeEpoch(workspaceId: string): void {
  treeEpochs.set(workspaceId, (treeEpochs.get(workspaceId) ?? 0) + 1)
}

/**
 * Votes (docs/adr/2904-*), per database and for its workspace together (query blocks may read any). Kept out of the
 * marker below: a vote changes the answers that hold votes, not the page list or another database.
 */
const voteEpochs = new Map<string, number>()

export function bumpVoteEpoch(collectionId: string, workspaceId: string): void {
  for (const id of [collectionId, workspaceId]) voteEpochs.set(id, (voteEpochs.get(id) ?? 0) + 1)
}

/** `id`: a database, or a workspace for all its databases. Read before the rows, called after the commit. */
export function voteEpoch(id: string): string {
  return `${BOOT_ID}:${voteEpochs.get(id) ?? 0}`
}

/**
 * Cheap change marker for a workspace: any page edit (doc store bumps pages.updated_at), trash /
 * restore, creation, rearranging, or collection field change alters it. One indexed aggregate over the
 * workspace's pages (pages_workspace_deleted_idx).
 * Hiding a page from AI touches no page row, and neither does taking a role from someone. So for a connection with
 * hidden pages, and in a workspace with limited pages, the access version is part of it: an answer kept from before the change
 * is not given again (docs/adr/2761-*, 3012-*).
 */
export async function workspaceVersion(workspaceId: string): Promise<string> {
  const access = sql`(SELECT version::text FROM workspace_acl_versions WHERE workspace_id = ${workspaceId}${aiCacheKey() ? sql`` : sql` AND EXISTS (SELECT 1 FROM page_limits WHERE workspace_id = ${workspaceId})`})`
  // read before the rows, like every marker here
  const tree = `${BOOT_ID}:${treeEpochs.get(workspaceId) ?? 0}`
  const rows = (await db.execute(sql`
    SELECT
      (SELECT max(greatest("updated_at", coalesce("deleted_at", "updated_at")))::text FROM "pages" WHERE "workspace_id" = ${workspaceId}) AS "a",
      (SELECT count(*)::text FROM "pages" WHERE "workspace_id" = ${workspaceId} AND "deleted_at" IS NULL) AS "b",
      (SELECT max("c"."updated_at")::text FROM "collections" "c" JOIN "pages" "p" ON "p"."id" = "c"."page_id" WHERE "p"."workspace_id" = ${workspaceId}) AS "c",
      ${access} AS "d"
  `)) as unknown as { a: string | null; b: string | null; c: string | null; d: string | null }[]
  const r = rows[0]
  return `${r?.a ?? ''}|${r?.b ?? ''}|${r?.c ?? ''}|${tree}${r?.d ? `|ai${r.d}` : ''}`
}
