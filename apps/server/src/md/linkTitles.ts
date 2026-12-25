import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from '../db/index'
import { pages } from '../db/schema'
import { visibleTo } from '../pageDto'
import { extractInternalLinks } from './convert'
import type { AnyBlock } from './convert'

/**
 * Current titles of the pages `blocks` link to, by lower-case id, for writing the links as Markdown
 * (docs/adr/2741-*). Only live pages of the workspace the reader may see: any other target stays out
 * and its link is written by its shown text, so a hidden page's name never leaves.
 */
export async function visibleLinkTitles(blocks: AnyBlock[], workspaceId: string, userId: string): Promise<Map<string, string>> {
  const ids = extractInternalLinks(blocks)
  const map = new Map<string, string>()
  if (!ids.length) return map
  const rows = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(inArray(pages.id, ids), eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), visibleTo(userId)))
  for (const r of rows) map.set(r.id.toLowerCase(), r.title)
  return map
}
