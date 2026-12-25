import { and, eq, isNull } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { db } from './db/index'
import { pageLinks, pages } from './db/schema'
import { visibleTo } from './pageDto'
import { aliasList, mentionKey, outermost } from './titleMentions'
import { titleHits } from './mentionIndex'

/**
 * The dotted lines of the graph view, as one viewer sees them (docs/adr/2631-*): pages whose text has
 * another page's title without a link. A pair that is linked or parent and child has its connection
 * already and is left out, and so are database rows (the graph's node rule).
 *
 * Permissions: the node set is read first, with the same condition as every page list (live pages,
 * visibleTo: private pages, connection range, guest scope), and a line is kept only when both ends are
 * in it. Whether a title is unique, and whether it is common, is judged among the pages this viewer
 * sees, so a page they cannot see changes nothing they are told.
 *
 * Nothing is cached per workspace here except the raw text facts of mentionIndex.ts, which are never
 * returned without this filter.
 */

export interface GraphMention {
  /** The page whose text has the title. */
  source: string
  /** The page of that title. */
  target: string
}

interface MentionNode {
  id: string
  title: string
  aliases: unknown
  parentId: string | null
  row: boolean
}

/** A title in more texts than this is a phrase, not a reference: 20, or 3 % of the pages. */
const COMMON_MIN = 20
const COMMON_SHARE = 0.03

const pair = (a: string, b: string) => `${a}>${b}`

export async function graphMentions(workspaceId: string, userId: string): Promise<GraphMention[]> {
  const parent = alias(pages, 'parent')
  const rows = await db
    .select({ id: pages.id, title: pages.title, aliases: pages.aliases, parentId: pages.parentId, parentKind: parent.kind })
    .from(pages)
    .leftJoin(parent, eq(pages.parentId, parent.id))
    .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), visibleTo(userId)))
  const nodes = new Map<string, MentionNode>(rows.map(({ parentKind, ...r }) => [r.id, { ...r, row: parentKind === 'collection' }]))

  const src = alias(pages, 'src')
  const [links, hits] = await Promise.all([
    db
      .select({ from: pageLinks.sourcePageId, to: pageLinks.targetPageId })
      .from(pageLinks)
      .innerJoin(src, eq(src.id, pageLinks.sourcePageId))
      .where(and(eq(src.workspaceId, workspaceId), isNull(src.deletedAt))),
    titleHits(workspaceId),
  ])
  const connected = new Set(links.map((l) => pair(l.from, l.to)))
  for (const n of nodes.values()) {
    if (!n.parentId) continue
    connected.add(pair(n.id, n.parentId))
    connected.add(pair(n.parentId, n.id))
  }
  return mentions(nodes, hits).filter((m) => !connected.has(pair(m.source, m.target)) && !nodes.get(m.source)!.row)
}

/** Title mentions between visible pages: the title belongs to exactly one of them and is not a common phrase. */
function mentions(nodes: Map<string, MentionNode>, hits: Map<string, Map<string, number>>): GraphMention[] {
  const owner = new Map<string, string | null>()
  for (const n of nodes.values()) {
    // rows of a database are named after their content ("Milk", "Meeting"), not things a text refers to
    if (n.row) continue
    for (const k of new Set([n.title, ...aliasList(n.aliases)].map(mentionKey))) if (k) owner.set(k, owner.has(k) && owner.get(k) !== n.id ? null : n.id)
  }
  const seen = new Map<string, number>()
  for (const [id, keys] of hits) if (nodes.has(id)) for (const k of keys.keys()) if (owner.has(k)) seen.set(k, (seen.get(k) ?? 0) + 1)
  const common = Math.max(COMMON_MIN, nodes.size * COMMON_SHARE)
  const out: GraphMention[] = []
  for (const [id, keys] of hits) {
    if (!nodes.has(id)) continue
    const visibleKeys = new Map([...keys].filter(([k]) => owner.has(k)))
    const targets = new Set<string>()
    for (const k of outermost(visibleKeys).keys()) {
      const to = owner.get(k)
      if (to && to !== id && seen.get(k)! <= common) targets.add(to)
    }
    for (const to of targets) out.push({ source: id, target: to })
  }
  return out.sort((a, b) => (a.source < b.source ? -1 : a.source > b.source ? 1 : a.target < b.target ? -1 : 1))
}
