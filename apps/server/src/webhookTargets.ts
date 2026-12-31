import { and, eq, sql } from 'drizzle-orm'
import { db } from './db/index'
import { workspaceWebhooks } from './db/schema'
import { isFeatureDisabled } from './limits'
import type { Exec } from './outbox'
import { TREE_MAX_DEPTH } from './pageTree'
import { liveWorkspace } from './workspaceLive'
import { openToAllSql } from './sight'

/**
 * Webhooks tied to a page, a page and everything below it, or one section (docs/adr/2600-*), and the
 * cached list of a workspace's enabled hooks every producer asks first.
 *
 * A hook with a target never falls back to the whole workspace: whether an event is inside the target
 * is decided at delivery, against the page tree of that moment, and a target that is gone, in the
 * trash or in a private section lets nothing through. Choosing and showing a target:
 * webhookTargetSettings.ts.
 */

type HookRow = typeof workspaceWebhooks.$inferSelect

export interface HookTarget {
  pageId: string
  subtree: boolean
  /** Heading block id of one section (page_updated only). */
  blockId: string | null
}

export interface CachedHook {
  id: string
  events: string[]
  target: HookTarget | null
}

export function hookTarget(h: Pick<HookRow, 'targetPageId' | 'targetSubtree' | 'targetBlockId'>): HookTarget | null {
  return h.targetPageId ? { pageId: h.targetPageId, subtree: h.targetSubtree === '1', blockId: h.targetBlockId } : null
}

// ---------------------------------------------------------------------------
// enabled hooks of a workspace (cached)
// ---------------------------------------------------------------------------

const hookCache = new Map<string, { at: number; hooks: CachedHook[] }>()
export const HOOK_CACHE_TTL_MS = 60_000

export function invalidateWebhookCache(workspaceId: string): void {
  hookCache.delete(workspaceId)
}

/** `exec`: the caller's transaction when it has one (a cache miss must not wait for a second pool connection). */
export async function enabledHooks(workspaceId: string, exec: Pick<typeof db, 'select'> = db): Promise<CachedHook[]> {
  // webhooks turned off (DISABLED_FEATURES, docs/adr/2507-*): no hook takes events; the hooks are kept
  if (isFeatureDisabled('webhooks')) return []
  const hit = hookCache.get(workspaceId)
  if (hit && Date.now() - hit.at < HOOK_CACHE_TTL_MS) return hit.hooks
  const rows = await exec
    .select({
      id: workspaceWebhooks.id,
      events: workspaceWebhooks.events,
      targetPageId: workspaceWebhooks.targetPageId,
      targetSubtree: workspaceWebhooks.targetSubtree,
      targetBlockId: workspaceWebhooks.targetBlockId,
    })
    .from(workspaceWebhooks)
    .where(
      and(
        eq(workspaceWebhooks.workspaceId, workspaceId),
        eq(workspaceWebhooks.enabled, '1'),
        // nothing is sent for a soft-deleted workspace (ADR 0910); the cache is invalidated on delete/restore
        liveWorkspace(workspaceWebhooks.workspaceId),
      ),
    )
  const hooks = rows.map((r) => ({ id: r.id, events: Array.isArray(r.events) ? (r.events as string[]) : [], target: hookTarget(r) }))
  hookCache.set(workspaceId, { at: Date.now(), hooks })
  if (hookCache.size > 10_000) hookCache.delete(hookCache.keys().next().value as string)
  return hooks
}

// ---------------------------------------------------------------------------
// is a page inside a target?
// ---------------------------------------------------------------------------

/**
 * Which of `pageIds` are inside which targets now: the target page itself, or with `subtree` any page
 * below it. Targets that are not live shared pages of the workspace cover nothing. One query, the
 * walk goes up from the pages (a page has few ancestors, a target may have thousands of children).
 */
export async function targetCoverage(
  exec: Exec,
  workspaceId: string,
  targets: HookTarget[],
  pageIds: string[],
): Promise<{ covers: (t: HookTarget, pageId: string) => boolean; exists: (pageId: string) => boolean }> {
  const ids = [...new Set(pageIds)]
  const roots = [...new Set(targets.map((t) => t.pageId))]
  if (ids.length === 0 || roots.length === 0) return { covers: () => false, exists: () => false }
  const rows = (await exec.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id AS page_id, id, parent_id, 0 AS depth FROM pages WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[])
      UNION ALL
      SELECT up.page_id, p.id, p.parent_id, up.depth + 1
        FROM up JOIN pages p ON p.id = up.parent_id
       WHERE up.depth < ${TREE_MAX_DEPTH}
    )
    SELECT up.page_id AS "pageId", up.id, up.depth,
           (t.deleted_at IS NULL AND ${openToAllSql(sql`t`)} AND t.workspace_id = ${workspaceId}::uuid) AS live
      FROM up JOIN pages t ON t.id = up.id
     WHERE up.depth = 0 OR up.id = ANY(${`{${roots.join(',')}}`}::uuid[])
  `)) as unknown as { pageId: string; id: string; depth: number; live: boolean }[]
  const known = new Set(rows.map((r) => r.pageId))
  const direct = new Set<string>()
  const below = new Set<string>()
  for (const r of rows) {
    if (!r.live) continue
    if (Number(r.depth) === 0) direct.add(r.id)
    below.add(`${r.id}:${r.pageId}`)
  }
  return {
    covers: (t, pageId) => (t.subtree ? below.has(`${t.pageId}:${pageId}`) : t.pageId === pageId && direct.has(pageId)),
    exists: (pageId) => known.has(pageId),
  }
}

/** The section still exists on the page (its heading block is in the section index). */
export async function sectionExists(pageId: string, blockId: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT 1 AS x FROM page_chunks WHERE page_id = ${pageId}::uuid AND block_id = ${blockId} AND level > 0 LIMIT 1
  `)) as unknown as unknown[]
  return rows.length > 0
}
