import { sql } from 'drizzle-orm'
import { compareSiblings } from '@inkling/shared'
import type { SiblingLike } from '@inkling/shared'
import { isAiRequest } from './aiScope'
import type { db } from './db/index'
import { AppError } from './errors'
import { lockTree } from './pageTree'
import { isPrivate, sectionOf as placeOf } from './sight'
import type { StoredScope } from './sight'

/**
 * Which divider with a limit each page stands under (page_sections, docs/adr/2768-*). The database places a new
 * page and one with a new parent; what depends on the sidebar's order is placed here: a changed position, pin,
 * sort mode or title, a divider drawn, moved or removed, a page back from the trash.
 *
 * Whoever changes the order takes the tree lock first (`lockTree`), changes it, and calls `placed` (single
 * pages) or `settleList` (a divider or the order of the whole list). sections.guard.test.ts lists the code that writes the order.
 */

type Exec = Pick<typeof db, 'execute' | 'select'>

export interface ListKey {
  workspaceId: string
  parentId: string | null
  /** Every page that is not private stands in one list, limited or not (docs/adr/3012-*). */
  scope: StoredScope
  /** whose private section (top level of scope 'private') */
  createdBy: string | null
}

export type Sibling = SiblingLike & { dividerBefore: boolean; workspaceId: string; headId: string | null }

const uuids = (ids: (string | null)[]) => `{${ids.map((id) => id ?? 'NULL').join(',')}}`

/** The live pages of one list, ordered as the sidebar shows them (docs/adr/2591-*); with `only`, just its dividers and those pages. */
export async function siblingsOf(tx: Exec, l: ListKey, only?: string[]): Promise<Sibling[]> {
  const rows = (await tx.execute(sql`
    SELECT p.id, p.workspace_id AS "workspaceId", p.parent_id AS "parentId", p.scope, p.title, p.pinned, p.sort_order AS "sortOrder",
           p.created_at AS "createdAt", p.divider_before AS "dividerBefore", s.head_id AS "headId"
      FROM pages p LEFT JOIN page_sections s ON s.page_id = p.id
     WHERE p.workspace_id = ${l.workspaceId} AND ${l.parentId ? sql`p.parent_id = ${l.parentId}::uuid` : sql`p.parent_id IS NULL`} AND (p.scope = 'private') = (${l.scope} = 'private')
       AND p.deleted_at IS NULL AND (${l.scope} <> 'private' OR p.created_by IS NOT DISTINCT FROM ${l.createdBy}::uuid)
       ${only ? sql`AND (p.divider_before OR p.id = ANY(${uuids(only)}::uuid[]))` : sql``}
  `)) as unknown as (Sibling & { createdAt: string | Date; sortOrder: number | string })[]
  const mode = await sortOf(tx, l)
  return rows
    .map((r) => ({ ...r, sortOrder: Number(r.sortOrder), createdAt: new Date(r.createdAt).toISOString() }))
    .sort((a, b) => compareSiblings(a, b, mode))
}

/** How the list is sorted. `hold`: it stays so until the transaction ends. */
export async function sortOf(tx: Exec, l: ListKey, hold = false): Promise<'manual' | 'title'> {
  const share = hold ? sql`FOR SHARE` : sql``
  const [r] = (await tx.execute(
    l.parentId
      ? sql`SELECT child_sort AS mode FROM pages WHERE id = ${l.parentId} ${share}`
      : l.scope === 'private'
        ? sql`SELECT private_child_sort AS mode FROM workspace_members WHERE workspace_id = ${l.workspaceId} AND user_id = ${l.createdBy} ${share}`
        : sql`SELECT root_child_sort AS mode FROM workspaces WHERE id = ${l.workspaceId} ${share}`,
  )) as unknown as { mode: 'manual' | 'title' | null }[]
  return r?.mode === 'title' ? 'title' : 'manual'
}

/** The pages under the divider of `headId`: itself and what follows, up to the next divider. */
export function sectionOf<T extends { id: string; dividerBefore: boolean }>(list: T[], headId: string): T[] {
  const from = list.findIndex((p) => p.id === headId)
  if (from < 0) return []
  let to = from + 1
  while (to < list.length && !list[to].dividerBefore) to++
  return list.slice(from, to)
}

/** The divider each page of an ordered list stands under. */
export function headsOf(list: { id: string; dividerBefore: boolean }[]): Map<string, string | null> {
  const out = new Map<string, string | null>()
  let head: string | null = null
  for (const p of list) {
    if (p.dividerBefore) head = p.id
    out.set(p.id, head)
  }
  return out
}

/** The list a page stands in, and whether it starts a section there. */
export async function listsOf(tx: Exec, ids: string[]): Promise<(ListKey & { id: string; dividerBefore: boolean })[]> {
  if (!ids.length) return []
  return (await tx.execute(sql`
    SELECT id, divider_before AS "dividerBefore", workspace_id AS "workspaceId", parent_id AS "parentId", scope, created_by AS "createdBy"
      FROM pages WHERE id = ANY(${uuids(ids)}::uuid[]) AND deleted_at IS NULL
  `)) as unknown as (ListKey & { id: string; dividerBefore: boolean })[]
}

export async function listOf(tx: Exec, pageId: string): Promise<ListKey | null> {
  return (await listsOf(tx, [pageId]))[0] ?? null
}

/** The dividers of a list that carry a limit. The only cost of a list without any. */
export async function limitedHeads(tx: Exec, l: ListKey): Promise<Set<string>> {
  const rows = (await tx.execute(sql`
    SELECT DISTINCT d.id FROM pages d JOIN page_role_access a ON a.page_id = d.id AND a.role = 'ai' AND a.slot = 'section'
     WHERE d.workspace_id = ${l.workspaceId} AND d.divider_before AND ${l.parentId ? sql`d.parent_id = ${l.parentId}::uuid` : sql`d.parent_id IS NULL`} AND (d.scope = 'private') = (${l.scope} = 'private')
       AND (${l.scope} <> 'private' OR d.created_by IS NOT DISTINCT FROM ${l.createdBy}::uuid)
  `)) as unknown as { id: string }[]
  return new Set(rows.map((r) => r.id))
}

/** Does a page of the list still point at a divider? (one that lost its limit, moved away or went to the trash) */
async function listPoints(tx: Exec, l: ListKey): Promise<boolean> {
  const [r] = (await tx.execute(sql`
    SELECT EXISTS (SELECT 1 FROM page_sections s JOIN pages p ON p.id = s.page_id
                    WHERE p.workspace_id = ${l.workspaceId} AND ${l.parentId ? sql`p.parent_id = ${l.parentId}::uuid` : sql`p.parent_id IS NULL`} AND (p.scope = 'private') = (${l.scope} = 'private')) AS yes
  `)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/**
 * How the pages came to where they are: `made` = just now; `moved` = by another parent, so the database has put them somewhere
 * already; `set` = they stood there, and the section has got a level.
 */
type Fresh = 'made' | 'moved' | 'set'

async function settle(tx: Exec, l: ListKey, only?: string[], fresh?: Fresh): Promise<void> {
  await lockTree(tx, l.workspaceId) // again for a caller that has it; the order read below must not change under us
  const heads = await limitedHeads(tx, l)
  if (!heads.size && !(await listPoints(tx, l))) return
  // In a list sorted by title the database only guesses the section: a guess is taken back, not left behind and kept
  if (only?.length && (fresh === 'made' || (fresh === 'moved' && (await sortOf(tx, l)) === 'title'))) {
    await tx.execute(sql`DELETE FROM page_sections WHERE page_id = ANY(${uuids(only)}::uuid[]) AND head_id <> page_id`)
  }
  const list = await siblingsOf(tx, l, only)
  const under = headsOf(list)
  const wanted = only ? new Set(only) : null
  const ids: string[] = []
  const to: (string | null)[] = []
  for (const p of list) {
    if (wanted && !wanted.has(p.id)) continue
    const head = under.get(p.id) ?? null
    const next = head && heads.has(head) ? head : null
    if (p.headId === next) continue
    ids.push(p.id)
    to.push(next)
  }
  if (!only) {
    // pages in the trash have no place, and come back to one: until then they keep the limits of a divider that is gone from here
    const lost = (await tx.execute(sql`
      SELECT s.page_id AS id FROM page_sections s JOIN pages p ON p.id = s.page_id
       WHERE p.workspace_id = ${l.workspaceId} AND ${l.parentId ? sql`p.parent_id = ${l.parentId}::uuid` : sql`p.parent_id IS NULL`} AND (p.scope = 'private') = (${l.scope} = 'private')
         AND p.deleted_at IS NOT NULL AND (${l.scope} <> 'private' OR p.created_by IS NOT DISTINCT FROM ${l.createdBy}::uuid) AND s.head_id <> ALL(${uuids([...heads])}::uuid[])
    `)) as unknown as { id: string }[]
    for (const r of lost) {
      ids.push(r.id)
      to.push(null)
    }
  }
  // an exception ends where another section begins
  await assertExceptionsStay(tx, ids.filter((_, i) => to[i]))
  if (ids.length) await tx.execute(sql`SELECT inkling_sections_point(${uuids(ids)}::uuid[], ${uuids(to)}::uuid[], ${fresh === 'made' || fresh === 'set'})`)
}

/** Places every page of a list: its dividers or its order changed. */
export const settleList = (tx: Exec, l: ListKey): Promise<void> => settle(tx, l)

/** The same after the level of a section was set: its pages take that level, whatever limits the place has. */
export const settleSection = (tx: Exec, l: ListKey): Promise<void> => settle(tx, l, undefined, 'set')

/**
 * Places pages that were made, moved, renamed or restored. A page that starts a section itself changes where the
 * others stand, so its whole list is placed.
 */
export async function placed(tx: Exec, ids: string[], fresh?: Fresh): Promise<void> {
  const lists = new Map<string, { list: ListKey; ids: string[]; all: boolean }>()
  for (const p of await listsOf(tx, ids)) {
    const key = JSON.stringify([p.workspaceId, p.parentId, placeOf(p), p.parentId || !isPrivate(p) ? null : p.createdBy])
    const at = lists.get(key) ?? { list: p, ids: [], all: false }
    at.ids.push(p.id)
    at.all ||= p.dividerBefore
    lists.set(key, at)
  }
  for (const at of lists.values()) {
    if (at.all && fresh) await settle(tx, at.list, at.ids, fresh)
    await settle(tx, at.list, at.all ? undefined : at.ids, at.all ? undefined : fresh)
  }
}

/**
 * Where the dividers of a list stand decides what AI may do on the pages that come later. In a list where any of
 * them carries a limit, a connection changes neither their places nor the order they follow (docs/adr/2768-*).
 */
export async function assertListOrderIsOpen(tx: Exec, l: ListKey): Promise<void> {
  if (!isAiRequest() || !(await limitedHeads(tx, l)).size) return
  throw new AppError(
    403,
    'AI_ACCESS_LIMITED',
    'Not done: a divider in this list sets what AI connections may do in its section, so a person changes the order of the list and the places of its dividers in the web app',
  )
}

/**
 * A page that a person opened to AI further than its place allows (docs/adr/2768-*) keeps that until a person changes it: a
 * connection neither moves it away nor draws, removes or re-sorts a divider so that it would stand in another section.
 */
export async function assertExceptionsStay(tx: Exec, ids: string[]): Promise<void> {
  if (!ids.length || !isAiRequest()) return
  const [hit] = (await tx.execute(sql`
    SELECT 1 AS one FROM page_role_access WHERE page_id = ANY(${uuids(ids)}::uuid[]) AND role = 'ai' AND slot = 'page' AND opens LIMIT 1
  `)) as unknown as unknown[]
  if (!hit) return
  throw new AppError(
    403,
    'AI_ACCESS_LIMITED',
    'Not done: a person opened a page here to AI further than the place allows, and this change would end that. A person makes it in the web app',
  )
}

/** The same for one page: only when it starts a section. `leaves`: it goes away (off, trash), which matters for a divider with a limit only. */
export async function assertDividerMayMove(tx: Exec, pageId: string, how: 'moves' | 'leaves' = 'moves'): Promise<void> {
  if (!isAiRequest()) return
  // a page in the trash counts too: taking it out puts its divider back
  const [p] = (await tx.execute(sql`
    SELECT id, divider_before AS "dividerBefore", workspace_id AS "workspaceId", parent_id AS "parentId", scope, created_by AS "createdBy" FROM pages WHERE id = ${pageId}
  `)) as unknown as (ListKey & { dividerBefore: boolean })[]
  if (!p?.dividerBefore) return
  if (how === 'moves') return assertListOrderIsOpen(tx, p)
  if ((await limitedHeads(tx, p)).has(pageId)) {
    throw new AppError(403, 'AI_ACCESS_LIMITED', 'Not done: this divider sets what AI connections may do in its section, so a person moves or removes it in the web app')
  }
}
