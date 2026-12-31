import { AsyncLocalStorage } from 'node:async_hooks'
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { currentAgent, currentConnection } from './agentAccess'
import { AppError } from './errors'

/**
 * Pages AI connections do not see (docs/adr/2760-*, 2761-*).
 *
 * Every bearer request (OAuth and agent tokens through MCP, personal API tokens, and with them
 * inklingctl and vault sync) runs inside `runAsAi`, entered next to the agent and connection scopes:
 * `requireUser` (auth.ts) for REST and `agentScopeOf` (mcpTools/agentContext.ts) for the reads MCP
 * tools make in process. `visibleTo` and `pageInRangeSql` (tokenRange.ts) add `aiVisibleSql` for it, so
 * every path that narrows to a connection's range also leaves these pages out.
 *
 * `hidden` comes with the token lookup: false = no page is hidden in any workspace of the person, and
 * no SQL is added at all. Undefined (a scope entered without the lookup, or a bearer request that
 * somehow has none) adds the condition: not knowing never shows a page.
 *
 * Browser sessions, background jobs and the collab socket (cookie only) have no scope.
 */
export interface AiScope {
  userId: string
  hidden: boolean | undefined
}

const store = new AsyncLocalStorage<AiScope>()

export function runAsAi<T>(scope: AiScope, fn: () => T): T {
  return store.run(scope, fn)
}

/** The AI scope of the current request; with `userId`, only when it belongs to that person. */
export function currentAi(userId?: string): AiScope | null {
  let s = store.getStore() ?? null
  if (!s) {
    const c = currentConnection() ?? currentAgent()
    if (c) s = { userId: c.userId, hidden: undefined }
  }
  if (!s || (userId !== undefined && s.userId !== userId)) return null
  return s
}

/** Is a bearer connection asking? (false while an auto-accept writes as the person, `outsideAgent`) */
export function isAiRequest(): boolean {
  return currentConnection() !== null || currentAgent() !== null
}

const memberWs = (userId: SQL | AnyPgColumn) => sql`(SELECT hm.workspace_id FROM workspace_members hm WHERE hm.user_id = ${userId})`

/** SQL boolean column for the token lookups: some page is (or was, when deleted for good) hidden from AI in a workspace of the person. */
export function aiHiddenAnywhereSql(userIdCol: AnyPgColumn): SQL<boolean> {
  return sql<boolean>`inkling_access_hides('ai', ${userIdCol})`
}

/** Depth cap of the walk; equals TREE_MAX_DEPTH in pageTree.ts (import cycle). */
const MAX_DEPTH = 64

/**
 * SQL: the pages of workspaces `ws` (an IN list) that are hidden at their own place: by a limit of their own, or by
 * their section unless a person opened the page itself. Everything under them is hidden too.
 */
export function hiddenRootsSql(ws: SQL): SQL {
  return sql`SELECT hr.page_id AS id FROM page_role_access hr WHERE hr.role = 'ai' AND hr.slot = 'page' AND hr.level = 'none' AND hr.workspace_id IN ${ws}
      UNION ALL
      SELECT hs.page_id FROM page_role_access hr JOIN page_sections hs ON hs.head_id = hr.page_id
       WHERE hr.role = 'ai' AND hr.slot = 'section' AND hr.level = 'none' AND hr.workspace_id IN ${ws}
         AND NOT EXISTS (SELECT 1 FROM page_role_access ho WHERE ho.page_id = hs.page_id AND ho.role = 'ai' AND ho.slot = 'page' AND ho.opens)`
}

/** SQL: the ids of `hiddenRootsSql` with everything under them. One walk per statement. */
export function hiddenTreeSql(ws: SQL): SQL {
  return sql`(WITH RECURSIVE ink_ai_hidden(id, depth) AS (
      SELECT r.id, 0 FROM (${hiddenRootsSql(ws)}) r
      UNION
      SELECT hc.id, hs.depth + 1 FROM pages hc JOIN ink_ai_hidden hs ON hc.parent_id = hs.id WHERE hs.depth < ${MAX_DEPTH}
    ) SELECT id FROM ink_ai_hidden)`
}

/** SQL: ids of the pages hidden from AI in the person's workspaces, with everything under them, and those that were when they were deleted for good. */
export function aiHiddenIdsSql(userId: string): SQL {
  return sql`(${hiddenTreeSql(memberWs(sql`${userId}::uuid`))}
      UNION ALL SELECT hg.page_id FROM page_role_hidden_gone hg WHERE hg.role = 'ai' AND hg.workspace_id IN ${memberWs(sql`${userId}::uuid`)})`
}

/** SQL: the page in `idCol` is not hidden from the AI connection asking. null = nothing to add. */
export function aiVisibleSql(idCol: AnyPgColumn | SQL, userId?: string): SQL | null {
  const s = currentAi(userId)
  if (!s || s.hidden === false) return null
  return sql`${idCol} NOT IN ${aiHiddenIdsSql(s.userId)}`
}

/** `aiVisibleSql` for a statement of its own (`true` when nothing is added). */
export function aiVisibleOr(idCol: AnyPgColumn | SQL, userId?: string): SQL {
  return aiVisibleSql(idCol, userId) ?? sql`true`
}

/** Part of the keys of caches kept per person. '' = no AI scope, or nothing is hidden. */
export function aiCacheKey(userId?: string): string {
  const s = currentAi(userId)
  return !s || s.hidden === false ? '' : 'ai'
}

/**
 * Whether this is an AI connection at all. For what is kept for one viewer and compared by its content: `aiCacheKey` turns when the first
 * page somewhere is hidden from AI, which would tell the connection so (docs/adr/3156-*).
 */
export const aiViewerKey = (userId: string): string => (currentAi(userId) ? 'ai' : '')

/**
 * 403 AI_PARTIAL_TREE: the change would carry pages this connection cannot see (or may not change).
 * Never says how many or which.
 */
export function partialTree(): AppError {
  return new AppError(
    403,
    'AI_PARTIAL_TREE',
    'Not done: an AI connection cannot move, copy, export, split or delete this page as a whole, because part of what is under it is not open to AI connections. A person can do it in the web app',
  )
}
