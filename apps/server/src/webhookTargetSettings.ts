import { inArray, sql } from 'drizzle-orm'
import type { PageTargetDTO, WebhookEvent } from '@inkling/shared'
import { PATH_SEP } from './context/chunker'
import { readOutline } from './context/sectionSource'
import { db } from './db/index'
import { pages } from './db/schema'
import type { workspaceWebhooks } from './db/schema'
import { badRequest } from './errors'
import { findVisiblePage } from './pageDto'
import type { HookTarget } from './webhookTargets'
import { openToAll, seesOneCond } from './sight'

/** Choosing and showing a webhook's target (docs/adr/2600-*); used by the settings routes only. */

type HookRow = typeof workspaceWebhooks.$inferSelect

/** Which events go with which target; throws 400. */
export function assertEventsFitTarget(events: WebhookEvent[], target: HookTarget | null): void {
  if (!target) {
    if (events.includes('page_updated')) throw badRequest('The page_updated event needs a target page')
    return
  }
  if (!target.blockId) return
  if (target.subtree) throw badRequest('A section target cannot include subpages')
  if (events.length !== 1 || events[0] !== 'page_updated') throw badRequest('A webhook for a section takes only the page_updated event')
}

/**
 * The columns of a target chosen by `userId`: a live page of the shared section of this workspace that
 * the person can see, and a heading that is on it now (the same list the picker shows). Throws 400.
 */
export async function targetColumns(workspaceId: string, userId: string, target: HookTarget | null) {
  if (!target) return { targetPageId: null, targetSubtree: '0' as const, targetBlockId: null, targetHeading: null }
  const page = await findVisiblePage(target.pageId, userId)
  if (!page || page.workspaceId !== workspaceId || !openToAll(page)) {
    throw badRequest('The target must be a page in the shared section of this workspace')
  }
  let heading: string | null = null
  if (target.blockId) {
    const section = page.kind === 'doc' ? (await readOutline(page.id)).find((s) => s.level > 0 && s.blockId === target.blockId) : undefined
    if (!section) throw badRequest('The target section is not on the page')
    heading = section.headingPath[section.headingPath.length - 1] ?? ''
  }
  return {
    targetPageId: page.id,
    targetSubtree: target.subtree ? ('1' as const) : ('0' as const),
    targetBlockId: target.blockId,
    targetHeading: heading,
  }
}

/**
 * Targets of hooks as `userId` may see them: the title and heading of now. A page that became someone
 * else's private page keeps neither (only that it is missing), like everywhere else.
 */
export async function targetDTOs(
  hooks: Pick<HookRow, 'id' | 'workspaceId' | 'targetPageId' | 'targetSubtree' | 'targetBlockId' | 'targetHeading'>[],
  userId: string,
): Promise<Map<string, PageTargetDTO & { subtree: boolean }>> {
  const out = new Map<string, PageTargetDTO & { subtree: boolean }>()
  const targeted = hooks.filter((h) => h.targetPageId)
  if (targeted.length === 0) return out
  const rows = await db
    .select({ id: pages.id, title: pages.title, scope: pages.scope, deletedAt: pages.deletedAt, workspaceId: pages.workspaceId, seen: sql<boolean>`${seesOneCond(pages.id, userId)}` })
    .from(pages)
    .where(inArray(pages.id, [...new Set(targeted.map((h) => h.targetPageId!))]))
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const h of targeted) {
    const p = byId.get(h.targetPageId!)
    const inWorkspace = !!p && p.workspaceId === h.workspaceId
    const readable = inWorkspace && p.seen
    const live = inWorkspace && !p.deletedAt && openToAll(p)
    let heading = h.targetBlockId ? h.targetHeading : null
    let missing: PageTargetDTO['missing'] = live ? null : 'page'
    if (live && h.targetBlockId) {
      const now = await currentHeading(p.id, h.targetBlockId)
      if (now === null) missing = 'section'
      else heading = now
    }
    out.set(h.id, {
      pageId: h.targetPageId!,
      title: readable ? p.title : '',
      blockId: h.targetBlockId,
      heading,
      missing,
      subtree: h.targetSubtree === '1',
    })
  }
  return out
}

/** Text of a heading block now; null when it is not on the page. */
async function currentHeading(pageId: string, blockId: string): Promise<string | null> {
  const [row] = (await db.execute(sql`
    SELECT heading_path AS path FROM page_chunks WHERE page_id = ${pageId}::uuid AND block_id = ${blockId} AND level > 0 ORDER BY ord LIMIT 1
  `)) as unknown as { path: string }[]
  if (row) return row.path.split(PATH_SEP).pop() ?? ''
  // Typed a moment ago and not indexed yet: ask the document, as the picker did.
  const section = (await readOutline(pageId)).find((s) => s.level > 0 && s.blockId === blockId)
  return section ? (section.headingPath[section.headingPath.length - 1] ?? '') : null
}
