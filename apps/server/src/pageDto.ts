import { and, eq, inArray, isNull, not, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { HIDDEN_RELATION_TARGET, WAS_PROP_PREFIX } from '@inkling/shared'
import type { PageKind, PageMetaDTO, RowDTO } from '@inkling/shared'
import { db } from './db/index'
import { pages } from './db/schema'
import { liveWorkspace } from './workspaceLive'
import { agentAllowedSql } from './agentAccess'
import { twoFactorBlockedSql, twoFactorRequired } from './twoFactorPolicy'
import { visibleRangeSql } from './tokenRange'
import { memberOrGuestSql } from './pageGrants'
import { isLimited, sectionOf, seesOneCond, seesPageCond } from './sight'
import type { StoredScope } from './sight'

/**
 * Shared projection that selects only the pages columns the API responses need.
 * List/create/update/trash/search/backlink/import responses all reuse this helper.
 */
export const pageColumns = {
  id: pages.id,
  workspaceId: pages.workspaceId,
  parentId: pages.parentId,
  kind: pages.kind,
  scope: pages.scope,
  title: pages.title,
  icon: pages.icon,
  coverUrl: pages.coverUrl,
  aliases: pages.aliases,
  sortOrder: pages.sortOrder,
  // Full width (M13): true when the properties array has {id:'fullWidth', value:true}.
  //   Only the derived boolean is sent instead of the whole properties array, keeping the response size unchanged.
  fullWidth: sql<boolean>`(${pages.properties} @> '[{"id":"fullWidth","value":true}]'::jsonb)`,
  createdAt: pages.createdAt,
  updatedAt: pages.updatedAt,
  deletedAt: pages.deletedAt,
  editLocked: pages.editLocked,
  pinned: pages.pinned,
  childSort: pages.childSort,
  dividerBefore: pages.dividerBefore,
  dividerLabel: pages.dividerLabel,
} as const

export type PageRow = {
  id: string
  workspaceId: string
  parentId: string | null
  kind: PageKind
  scope: StoredScope
  title: string
  icon: string | null
  coverUrl: string | null
  aliases: unknown
  sortOrder: number
  fullWidth: boolean
  createdAt: Date
  updatedAt: Date
  deletedAt: Date | null
  /** Own edit lock (docs/adr/0970-*); optional so hand-built rows need not carry it. */
  editLocked?: boolean
  /** Pinned above its siblings (docs/adr/2590-*); optional like editLocked. */
  pinned?: boolean
  /** Order of its children (docs/adr/2591-*); optional like editLocked. */
  childSort?: 'manual' | 'title'
  /** Sidebar divider above the page (docs/adr/2598-*); optional like editLocked. */
  dividerBefore?: boolean
  dividerLabel?: string | null
}

export function toPageDTO(row: PageRow): PageMetaDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    parentId: row.parentId,
    kind: row.kind,
    scope: sectionOf(row),
    title: row.title,
    icon: row.icon,
    coverUrl: row.coverUrl,
    aliases: Array.isArray(row.aliases) ? (row.aliases as string[]) : [],
    sortOrder: row.sortOrder,
    fullWidth: row.fullWidth === true,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
    ...(row.editLocked ? { editLocked: true as const } : {}),
    ...(isLimited(row) ? { limited: true as const } : {}),
    ...(row.pinned ? { pinned: true as const } : {}),
    ...(row.childSort === 'title' ? { childSort: 'title' as const } : {}),
    ...(row.dividerBefore ? { dividerBefore: true as const, ...(row.dividerLabel ? { dividerLabel: row.dividerLabel } : {}) } : {}),
  }
}

/**
 * Projection helper for collection rows (RowDTO).
 * pageColumns stays as is (keeps existing response sizes); props are added only in collection responses.
 */
export function toRowDTO(row: PageRow, props: Record<string, unknown>): RowDTO {
  // values a type change could not write stay on the server (docs/adr/2731-*)
  const was = Object.keys(props ?? {}).filter((k) => k.startsWith(WAS_PROP_PREFIX))
  if (was.length) props = Object.fromEntries(Object.entries(props).filter(([k]) => !k.startsWith(WAS_PROP_PREFIX)))
  return { ...toPageDTO(row), props: props ?? {} }
}

/**
 * M6 visibility condition (drizzle expression).
 * A page is visible to `userId` when:
 *   scope='shared'
 *   OR (scope='private' AND created_by = userId)   <- the private section is author-only
 *   OR (scope='limited' AND every limit from the page up lets userId pass)   <- docs/adr/3012-*
 *
 * A private page whose author was deleted (created_by IS NULL) is visible to nobody — admins and
 * workspace owners included (C-H1, docs/adr/0803-*). Forced deletion moves such pages to the trash
 * where the 30-day purge removes them; they are never re-shared.
 *
 * Reused by every path that exposes pages (list / single-page guard / search / trash / backlinks / export tree / collab).
 * Inside a request of a range-limited connection it also requires the page to be in that range.
 * It references the pages table, so use it only in the where clause of queries that FROM/JOIN pages.
 */
export function visibleTo(userId: string): SQL {
  return ranged(seesPageCond(pages, userId), userId)
}

/** `visibleTo` for one page (or a handful, found by id): the limits are asked by walking up from it. */
export function visibleOne(userId: string): SQL {
  return ranged(seesOneCond(pages.id, userId), userId)
}

function ranged(visible: SQL, userId: string): SQL {
  // A connection limited to some workspaces or one subtree (docs/adr/1200-*): every path that uses
  // this condition is narrowed with it. Nothing is added for browser sessions and unlimited tokens.
  const range = visibleRangeSql(userId)
  return range ? (and(visible, range) as SQL) : visible
}

/** Size of a page's stored state, 0 without one; reads the TOAST header, never the state. After the access check. */
export async function storedBytes(id: string): Promise<number> {
  const [row] = (await db.execute(sql`SELECT octet_length(state) AS n FROM page_docs WHERE page_id = ${id}`)) as unknown as { n: number | null }[]
  return row?.n ?? 0
}

/**
 * Fetch one page that is alive and visible to `userId` (null if missing or not visible).
 * The guard of every single-page access: there is none that leaves out the person.
 * Returns null for invisible private pages to hide that they exist at all (the caller answers 404),
 * and for pages of a workspace the user is neither a member nor a guest of: an outsider gets the
 * same 404 as for an id that does not exist, never 403 or TWO_FACTOR_REQUIRED (docs/adr/1301-*).
 * Callers still run requireMembership for the role, range and agent checks.
 */
export async function findVisiblePage(
  id: string,
  userId: string,
  exec: Pick<typeof db, 'select'> = db,
): Promise<PageRow | null> {
  const rows = await exec
    .select({
      ...pageColumns,
      // "Require two-step verification" (docs/adr/1112-*): 403, not 404, so the client can say why.
      // Only members and guests get here (memberOrGuestSql below), so it never tells an outsider
      // that the page exists.
      twoFactorBlocked: sql<boolean>`${twoFactorBlockedSql(pages.workspaceId, userId)}`,
    })
    .from(pages)
    .where(
      and(
        eq(pages.id, id),
        isNull(pages.deletedAt),
        visibleOne(userId),
        memberOrGuestSql(pages.workspaceId, userId),
        liveWorkspace(pages.workspaceId),
        // a page in a workspace that blocked the current agent connection is "not found" (docs/adr/0947-*)
        agentAllowedSql(pages.workspaceId),
      ),
    )
    .limit(1)
  const row = rows[0]
  if (!row) return null
  const { twoFactorBlocked, ...page } = row
  if (twoFactorBlocked) throw twoFactorRequired(page.workspaceId)
  return page
}

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/**
 * Settings that somebody else stored and that name pages by id (the actions of an automation, a filter), as `userId` may read them: the ids
 * of pages they do not see become the zero id, as in a relation field whose database is hidden (docs/adr/3012-*).
 */
export async function maskUnseenIds<T>(exec: Pick<typeof db, 'select'>, value: T, userId: string): Promise<T> {
  const text = JSON.stringify(value) ?? ''
  const ids = [...new Set(text.match(UUIDS) ?? [])]
  if (!ids.length) return value
  const unseen = await exec.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, ids), not(visibleTo(userId))))
  if (!unseen.length) return value
  const hide = new Set(unseen.map((p) => p.id))
  return JSON.parse(text.replace(UUIDS, (x) => (hide.has(x) ? HIDDEN_RELATION_TARGET : x))) as T
}
