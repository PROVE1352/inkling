import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { WorkspaceAccessRole, WorkspaceRole } from '@inkling/shared'
import { db, writeTx } from './db/index'
import { notAwaited } from './db/txGuard'
import { forbidden } from './errors'
import { isGuestIn } from './pageGrants'

/**
 * Workspace access version and write gate (docs/adr/1071-*).
 *
 * `workspace_acl_versions(workspace_id, version, locked_pages)` changes in the same transaction as
 * everything that can change a write decision in the workspace: edit locks and their rules
 * (applyLockChange), agent instruction designations, agent blocks, page owners and parent_id moves.
 * In-process caches over that state (lock chains, agent blocks, "has instructions") are keyed by
 * `version`; a reader always gets the version from the database first and only then the data, so a
 * cached entry is never newer-labelled than its content.
 *
 * Gate (the RW structure that closes the check-then-write race with lock changes):
 *   - transactional writers read the row `FOR SHARE` before any page row lock (`gateWrite`); in READ
 *     COMMITTED a locked row comes back at its latest committed version, so `version` and
 *     `locked_pages` are fresh even when the statement had to wait for a bumper;
 *   - bumpers upsert the row (`bumpAcl`, a row lock that conflicts with FOR SHARE) right after the
 *     page-tree / member advisory locks and before touching any page row, then commit.
 * Lock order: page-tree advisory → ws-members advisory → acl row → page rows. Nothing else reads or
 * writes this table, so it never meets FK checks, the collab store or review scoring.
 *
 * A missing row reads as version 0; writers create it on first use. Readers take "has a locked page"
 * live (EXISTS on a partial index); the gate also trusts `locked_pages`, which a bumper it waited for
 * may have changed after the statement's snapshot was taken.
 */

type Exec = Pick<typeof db, 'execute' | 'select'>

// Transactions that bumped a version: what they read is their own uncommitted state, labelled with
// a version other sessions only see after the commit — never cache it.
const bumpedTxs = new WeakSet<object>()

/** May data read through `exec` be cached under the version it read? */
export function cacheable(exec: object): boolean {
  return !bumpedTxs.has(exec)
}

export interface AclState {
  workspaceId: string
  version: number
  /** Some page of the workspace has edit_locked (false = the lock walk can be skipped). */
  hasLocks: boolean
}

/** "Some page of the workspace in `wsCol` is locked" (partial index pages_ws_locked_idx). */
export function hasLocksSql(wsCol: SQL): SQL {
  return sql`EXISTS (SELECT 1 FROM pages lq WHERE lq.workspace_id = ${wsCol} AND lq.edit_locked)`
}

/**
 * SQL fragments for a query that LEFT JOINs `workspace_acl_versions a` for workspace `wsCol`.
 * Readers without the gate take `hasLocks` live from the pages (same snapshot as the version).
 */
export function aclColumns(wsCol: SQL): { version: SQL; hasLocks: SQL } {
  return { version: sql`coalesce(a.version, 0)::bigint`, hasLocks: hasLocksSql(wsCol) }
}

export function toAcl(workspaceId: string, version: number | string | null, hasLocks: boolean | null): AclState {
  return { workspaceId, version: Number(version ?? 0), hasLocks: !!hasLocks }
}

/** Access state of the workspace of each page (one statement, no lock). */
export async function aclForPages(exec: Exec, pageIds: string[]): Promise<Map<string, AclState>> {
  const out = new Map<string, AclState>()
  if (!pageIds.length) return out
  const c = aclColumns(sql`p.workspace_id`)
  const rows = (await exec.execute(sql`
    SELECT p.id, p.workspace_id AS "workspaceId", ${c.version} AS version, ${c.hasLocks} AS "hasLocks"
      FROM pages p LEFT JOIN workspace_acl_versions a ON a.workspace_id = p.workspace_id
     WHERE p.id = ANY(${`{${pageIds.join(',')}}`}::uuid[])
  `)) as unknown as { id: string; workspaceId: string; version: string; hasLocks: boolean }[]
  for (const r of rows) out.set(r.id, toAcl(r.workspaceId, r.version, r.hasLocks))
  return out
}

/** Role of `userId` in the workspace of `pageId` and that workspace's access state (one statement). */
export async function pageAccess(
  exec: Exec,
  pageId: string,
  userId: string,
): Promise<{ role: WorkspaceRole | null; acl: AclState } | null> {
  const c = aclColumns(sql`p.workspace_id`)
  const [r] = (await exec.execute(sql`
    SELECT p.workspace_id AS "workspaceId", m.role, ${c.version} AS version, ${c.hasLocks} AS "hasLocks"
      FROM pages p
      LEFT JOIN workspace_acl_versions a ON a.workspace_id = p.workspace_id
      LEFT JOIN workspace_members m ON m.workspace_id = p.workspace_id AND m.user_id = ${userId}
     WHERE p.id = ${pageId}
  `)) as unknown as { workspaceId: string; role: WorkspaceRole | null; version: string; hasLocks: boolean }[]
  if (!r) return null
  return { role: r.role ?? null, acl: toAcl(r.workspaceId, r.version, r.hasLocks) }
}

/** Creates the row of `workspaceId` when it is missing (count of locked pages taken live). */
async function ensureAclRow(exec: Exec, workspaceId: string): Promise<void> {
  await exec.execute(sql`
    INSERT INTO workspace_acl_versions (workspace_id, version, locked_pages)
    SELECT ${workspaceId}::uuid, 0, count(*)::int FROM pages WHERE workspace_id = ${workspaceId} AND edit_locked
    ON CONFLICT (workspace_id) DO NOTHING
  `)
}

/**
 * The gate statement: the acl row FOR SHARE (held until the end of the transaction) with the fresh
 * version, "has locks" and the caller's role. Also used as a CTE by writers that check and write in
 * one statement (`gatedWriteSql`).
 */
export function gateSelectSql(workspaceId: string, userId: string): SQL {
  // locked_pages: fresh even after waiting for a bumper (the locked row is re-read at its latest
  // version); EXISTS: same snapshot as the statement, catches edit_locked written without a bump.
  // The role comes from the statement's snapshot: after a wait for a bumper (member removal, role
  // change) it can be older than the version. "snapVersion" (the version in that snapshot) tells:
  // when it differs from `version`, the caller reads again in a new statement (docs/adr/1150-*).
  return sql`
      SELECT a.version, (a.locked_pages > 0 OR ${hasLocksSql(sql`a.workspace_id`)}) AS "hasLocks", m.role,
             (SELECT s.version FROM workspace_acl_versions s WHERE s.workspace_id = a.workspace_id) AS "snapVersion"
        FROM workspace_acl_versions a
        LEFT JOIN workspace_members m ON m.workspace_id = a.workspace_id AND m.user_id = ${userId}
       WHERE a.workspace_id = ${workspaceId}
         FOR SHARE OF a`
}

/**
 * Write gate for a transaction that is about to check and write in `workspaceId`: holds the acl row
 * FOR SHARE until commit (a lock change, block or move waits for this write; this write waits for one
 * in progress) and returns the fresh state plus the caller's role there. Call it before any page
 * row lock of the transaction (after lockTree when the transaction takes it).
 */
export async function gateWrite(
  tx: Exec,
  workspaceId: string,
  userId: string,
): Promise<{ role: WorkspaceRole | null; acl: AclState }>
export async function gateWrite(
  tx: Exec,
  workspaceId: string,
  userId: string,
  opts: { guests: true },
): Promise<{ role: WorkspaceAccessRole | null; acl: AclState }>
export async function gateWrite(
  tx: Exec,
  workspaceId: string,
  userId: string,
  opts?: { guests: true },
): Promise<{ role: WorkspaceAccessRole | null; acl: AclState }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [r] = (await tx.execute(gateSelectSql(workspaceId, userId))) as unknown as {
      version: string
      hasLocks: boolean
      role: WorkspaceRole | null
      snapVersion: string | null
    }[]
    if (!r) {
      await ensureAclRow(tx, workspaceId)
      continue
    }
    // Waited for a bumper: the role was read before its commit. The share lock is held now, so the
    // next statement sees the committed state without waiting.
    if (r.snapVersion !== r.version) continue
    // Not a member: a guest of this workspace on a route that lets guests in (docs/adr/1252-*). Their
    // rows are re-checked by the caller's assertCan, whose level cache is keyed by this version.
    const role = r.role ?? (opts?.guests && isGuestIn(workspaceId, userId) ? 'guest' : null)
    return { role, acl: toAcl(workspaceId, r.version, r.hasLocks) }
  }
  throw new Error(`workspace_acl_versions row for ${workspaceId} could not be read`)
}

/** What a writer checked before its write: the role and the access version it decided on. */
export interface CheckedAccess {
  role: WorkspaceAccessRole | null
  acl: AclState
}

/**
 * Gate CTEs for a writer that checks before and writes in ONE statement (docs/adr/1150-*):
 * `gate` takes the acl row FOR SHARE (fresh version and role, see gateSelectSql); `gate_ok` has a
 * row only while both are what the caller checked. The caller's data-modifying CTEs select
 * `FROM gate_ok` / `WHERE EXISTS (SELECT 1 FROM gate_ok)` and the statement returns
 * `gateColumns`; when `ok` is false nothing was written and the caller re-checks under `gateWrite`
 * in a transaction (also when the workspace has no acl row yet).
 */
export function gatedWriteSql(workspaceId: string, userId: string, checked: CheckedAccess): { ctes: SQL; columns: SQL } {
  return {
    ctes: sql`gate AS (${gateSelectSql(workspaceId, userId)}),
      gate_ok AS (SELECT 1 FROM gate WHERE gate.version = ${checked.acl.version}::bigint AND gate.role IS NOT DISTINCT FROM ${checked.role === 'guest' ? null : checked.role}::text)`,
    columns: sql`EXISTS (SELECT 1 FROM gate_ok) AS ok`,
  }
}

/**
 * Write gate for a write that is not an SQL statement (a Yjs document edit, docs/adr/1150-*): in a
 * short transaction, take the gate, re-check with `recheck` when the version or role changed since
 * `checked` (null role = no longer a member: 403), then run `apply` — synchronously, before the
 * commit. `apply` must not wait for the pool (the transaction holds a connection): open documents
 * before, persist after. Its return value is handed back after the commit (never awaited inside).
 */
export async function underWriteGate<T>(
  workspaceId: string,
  userId: string,
  checked: CheckedAccess,
  recheck: (fresh: { role: WorkspaceAccessRole; acl: AclState }, tx: Exec) => Promise<void>,
  apply: () => T,
): Promise<T> {
  const box = await writeTx(async (tx) => {
    // A guest's write (docs/adr/1252-*) stays a guest's: the gate maps "no member row" to guest only then.
    const gate = checked.role === 'guest' ? await gateWrite(tx, workspaceId, userId, { guests: true }) : await gateWrite(tx, workspaceId, userId)
    if (gate.acl.version !== checked.acl.version || gate.role !== checked.role) {
      if (!gate.role) throw forbidden()
      await recheck({ role: gate.role, acl: gate.acl }, tx)
    }
    // Boxed: a promise returned from here would be awaited before the commit. The edit can start the
    // store of the open document, which takes its own connections; nothing here waits for it.
    return { value: notAwaited(apply) }
  })
  return box.value
}

/**
 * Bumps the access version of `workspaceId` and takes its gate exclusively until commit. Call it in
 * the transaction of the change, right after lockTree / lockWorkspaceMembers and before any page row
 * is touched (see the lock order above).
 */
export async function bumpAcl(tx: Exec, workspaceId: string): Promise<void> {
  bumpedTxs.add(tx)
  const [r] = (await tx.execute(sql`
    INSERT INTO workspace_acl_versions (workspace_id, version, locked_pages)
    SELECT ${workspaceId}::uuid, 1, count(*)::int FROM pages WHERE workspace_id = ${workspaceId} AND edit_locked
    ON CONFLICT (workspace_id) DO UPDATE SET version = workspace_acl_versions.version + 1
    RETURNING version::float8 AS v
  `)) as unknown as { v: number }[]
  bumped(workspaceId, r.v)
}

let bumped: (workspaceId: string, version: number) => void = () => {}

/** Told of every bump, before its transaction commits (liveAccess.ts: open connections follow once it has). */
export function onAccessBump(fn: typeof bumped): void {
  bumped = fn
}

/** Recounts locked pages (after edit_locked changed in this transaction; bumpAcl must have run). */
export async function recountLockedPages(tx: Exec, workspaceId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE workspace_acl_versions
       SET locked_pages = (SELECT count(*)::int FROM pages WHERE workspace_id = ${workspaceId} AND edit_locked)
     WHERE workspace_id = ${workspaceId}
  `)
}

/**
 * Boot pass: creates missing rows and corrects locked_pages wherever it disagrees with the pages
 * (bumping the version of those workspaces). Idempotent; a corrected count means something changed
 * edit_locked outside applyLockChange.
 */
export async function reconcileAclVersions(): Promise<number> {
  await db.execute(sql`
    INSERT INTO workspace_acl_versions (workspace_id, version, locked_pages)
    SELECT w.id, 0, 0 FROM workspaces w
    ON CONFLICT (workspace_id) DO NOTHING
  `)
  const rows = (await db.execute(sql`
    UPDATE workspace_acl_versions a
       SET locked_pages = c.n, version = a.version + 1
      FROM (SELECT w.id, (SELECT count(*)::int FROM pages p WHERE p.workspace_id = w.id AND p.edit_locked) AS n
              FROM workspaces w) c
     WHERE c.id = a.workspace_id AND a.locked_pages <> c.n
    RETURNING a.workspace_id
  `)) as unknown as { workspace_id: string }[]
  return rows.length
}
