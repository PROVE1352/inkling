import { eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { PageScope } from '@inkling/shared'

/**
 * The one place that says who may see a page (docs/adr/3010-*). Every read passes one of these:
 *
 *   - `visibleTo(userId)` (pageDto.ts) for queries on the `pages` table, and `findVisiblePage` for one page;
 *   - `seesPageSql(alias, person)` for raw statements that name `pages` by an alias, also when the person is
 *     a column (a notification with many recipients);
 *   - `seesLogSql(alias, person)` for rows of the change log, which carry the page's scope at the time and
 *     outlive the page;
 *   - `openToAllSql(alias)` / `openToAll(page)` for what goes to nobody in particular: public pages, webhooks,
 *     Slack, agent instructions. Only pages every member of the workspace may see.
 *
 * They judge by the person they are given, never by "the current request": notifications, mail, push and the
 * collaboration socket have none. What narrows a request further (a connection's range, a guest's pages,
 * pages hidden from AI) is `pageInRangeSql` (tokenRange.ts), which `visibleTo` includes.
 *
 * `sight.test.ts` fails when code spells `scope = 'shared'` itself, or when a new statement reads pages
 * without a door.
 */

/**
 * `pages.scope` as stored. 'limited' is a page in the shared section with a limit on it or above it. Outside the server it is
 * `scope: 'shared'` and `limited: true`.
 */
export type StoredScope = PageScope | 'limited'

/** The section of the sidebar a page stands in. A page and its parent are always in the same one. */
export function sectionOf(page: { scope: StoredScope }): PageScope {
  return page.scope === 'private' ? 'private' : 'shared'
}

/** Only some people see it (docs/adr/3012-*): there is a limit on it or above it. */
export function isLimited(page: { scope: StoredScope }): boolean {
  return page.scope === 'limited'
}

/** A person: an id, or the column that holds one. */
type Person = string | SQL | AnyPgColumn

/**
 * SQL: `person` may see the row of `pages` called `alias`, as far as the page's section and its limits go
 * (docs/adr/3012-*): shared, their own private page, or limited and every limit from the page up lets them pass.
 * Whether they are in the workspace is asked next to it. A person given by id is judged for all rows at once
 * (the pages hidden from them, found once in the statement); a column row by row (`inkling_sees`).
 */
export function seesPageSql(alias: SQL, person: Person): SQL {
  return sql`(${alias}.scope = 'shared' OR (${alias}.scope = 'private' AND ${alias}.created_by = ${person}) OR ${limitedOpenSql(sql`${alias}.scope`, sql`${alias}.id`, sql`${alias}.workspace_id`, person)})`
}

/** The same for a query built on the table itself. */
export function seesPageCond(t: { id: AnyPgColumn; workspaceId: AnyPgColumn; scope: AnyPgColumn; createdBy: AnyPgColumn }, person: string): SQL {
  return sql`(${t.scope} = 'shared' OR (${t.scope} = 'private' AND ${t.createdBy} = ${person}) OR ${limitedOpenSql(t.scope, t.id, t.workspaceId, person)})`
}

function limitedOpenSql(scope: SQL | AnyPgColumn, id: SQL | AnyPgColumn, ws: SQL | AnyPgColumn, person: Person): SQL {
  if (typeof person !== 'string') return sql`(${scope} = 'limited' AND inkling_sees(${id}, ${person}))`
  return sql`(${scope} = 'limited' AND ${ws} IN (SELECT inkling_places(${person}::uuid)) AND ${notLimitedAwaySql(id, person)})`
}

/**
 * SQL: no limit keeps the page in `id` from `person`, whatever else it is. For rows of other tables that carry a page id and
 * are read without `pages`, and for statistics. Alone it is no door: it does not know private pages.
 */
export function notLimitedAwaySql(id: SQL | AnyPgColumn, person: string): SQL {
  return sql`${id} NOT IN (SELECT inkling_limits_hide(${person}::uuid))`
}

/** One page: `person` may see the page in the column `id`, asked by walking up from it. */
export function seesOneCond(id: AnyPgColumn, person: string): SQL {
  return sql`inkling_sees(${id}, ${person}::uuid)`
}

/**
 * SQL: `person` may be told about the row of `page_changes` called `alias`. The log follows a limit put on the page later;
 * rows of a limited page that was deleted for good are shown to nobody ('closed'). `owner_id` is the page's author, whatever its
 * section: it counts for private rows only.
 */
export function seesLogSql(alias: SQL, person: Person): SQL {
  if (typeof person !== 'string') {
    return sql`(${alias}.scope = 'shared' OR (${alias}.scope = 'private' AND ${alias}.owner_id = ${person}) OR (${alias}.scope = 'limited' AND inkling_sees(${alias}.page_id, ${person})))`
  }
  // also for rows that still say 'shared': one written in the very moment the page was limited
  // a line from when the page was limited needs the page: gone, or in somebody's Private section by now, nobody can be asked for
  const there = sql`EXISTS (SELECT 1 FROM pages lp WHERE lp.id = ${alias}.page_id AND (lp.scope <> 'private' OR lp.created_by = ${person}))`
  return sql`((${alias}.scope = 'private' AND ${alias}.owner_id = ${person}) OR ((${alias}.scope = 'shared' OR (${alias}.scope = 'limited' AND ${there})) AND ${notLimitedAwaySql(sql`${alias}.page_id`, person)}))`
}

/** SQL: every member of the workspace may see the row of `pages` (or of `page_changes`) called `alias`. */
export function openToAllSql(alias: SQL): SQL {
  return sql`${alias}.scope = 'shared'`
}

/** SQL: the row of `pages` called `alias` stands in the Shared section. Not a door: a limit may keep it from somebody. */
export function notPrivateSql(alias: SQL): SQL {
  return sql`${alias}.scope <> 'private'`
}

/** The same for a query built on the table itself: `openToAllCond(pages.scope)`. */
export function openToAllCond(scope: AnyPgColumn): SQL {
  return eq(scope, 'shared')
}

/** Open to every member, or in the Private section of `person`: what they may publish without showing a limited page. */
export function openOrOwnCond(t: { scope: AnyPgColumn; createdBy: AnyPgColumn }, person: string): SQL {
  return sql`(${t.scope} = 'shared' OR (${t.scope} = 'private' AND ${t.createdBy} = ${person}))`
}

/** Every member of the workspace may see this page. */
export function openToAll(page: { scope: string }): boolean {
  return page.scope === 'shared'
}

/** In somebody's Private section. Every other page stands in the Shared section, whoever may see it. */
export function isPrivate(page: { scope: string }): boolean {
  return page.scope === 'private'
}
