import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { workspaceRestoreDays } from './limits'

/**
 * "The workspace in `workspaceIdCol` is not soft-deleted" (docs/adr/0910-*), as a correlated
 * EXISTS on the workspaces primary key. Every read path that reaches workspace content without
 * going through `requireMembership` (which checks it itself) adds this to its WHERE clause:
 * single-page guards (pageDto), public share tokens, collab authentication, notifications,
 * reminders, webhook delivery and the sheet-sync scheduler. One fragment keeps the list greppable:
 * `grep -rn liveWorkspace apps/server/src`.
 */
export function liveWorkspace(workspaceIdCol: AnyPgColumn | SQL): SQL {
  return sql`exists (select 1 from workspaces lw where lw.id = ${workspaceIdCol} and lw.deleted_at is null)`
}

/**
 * Days an owner can restore a deleted workspace before housekeeping removes it for good:
 * WORKSPACE_RESTORE_DAYS (limits.ts, default 30). Read at call time so tests can change it.
 */
export function workspaceRestoreMs(): number {
  return workspaceRestoreDays() * 24 * 60 * 60 * 1_000
}

/**
 * Days during which a deleted workspace with other members cannot be deleted for good by hand
 * (docs/adr/2810-*): the other members were just told, and any owner can still restore it. Never
 * longer than the restore window itself, after which housekeeping removes the workspace anyway.
 */
export const SHARED_PURGE_GRACE_DAYS = 7

export function sharedPurgeGraceDays(): number {
  return Math.min(SHARED_PURGE_GRACE_DAYS, workspaceRestoreDays())
}

/**
 * When a workspace deleted at `deletedAt` may be deleted for good by hand: at once (null) without
 * other members or once the grace is over, otherwise the end of the grace.
 */
export function permanentDeleteFrom(deletedAt: Date, otherMembers: number, now = Date.now()): Date | null {
  if (otherMembers <= 0) return null
  const from = new Date(deletedAt.getTime() + sharedPurgeGraceDays() * 24 * 60 * 60 * 1_000)
  return from.getTime() > now ? from : null
}
