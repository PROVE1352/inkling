import { and, eq, inArray, isNull } from 'drizzle-orm'
import { db } from './db/index'
import { pages, workspaceMembers } from './db/schema'
import { CAP_EDIT, capsFor } from './editLock'
import { closeUserPageConnections, freezePageConnections, livePagesOf, reconnectUserInWorkspace, reconnectUserReadOnly } from './liveConnections'
import { visibleTo } from './pageDto'
import { peopleScopeFor, runAsGuest } from './pageGrants'

/**
 * A person's role or page rights in a workspace changed (docs/adr/2721-*): their open pages there get the
 * rights a new connection would get. Call after the change commits; it never throws.
 *
 *  - may no longer edit: read-only at once and in place, nothing is disconnected (as for a trashed page,
 *    docs/adr/2617-*); an edit still on its way is answered "not applied" and stays in the tab;
 *  - may edit now: the socket reconnects by itself and is authorised anew, with what the tab still holds;
 *  - may no longer see the page: closed as after any loss of access (docs/adr/0754-*);
 *  - unchanged: left alone, like everyone else's connections and the person's other workspaces.
 *
 * One at a time: each run reads the rights after the one before it was applied, so the last change wins.
 */
export function refreshUserAccess(userId: string, workspaceId: string): Promise<void> {
  const run = tail.then(() => refresh(userId, workspaceId))
  tail = run
  return run
}

let tail: Promise<void> = Promise.resolve()

async function refresh(userId: string, workspaceId: string): Promise<void> {
  try {
    const open = livePagesOf(userId)
    if (!open.length) return
    const here = (
      await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, open)))
    ).map((r) => r.id)
    if (!here.length) return
    const scope = await peopleScopeFor(userId, true, false)
    // the same questions as collab.ts onAuthenticate, for all of them at once
    await runAsGuest(scope, async () => {
      const [member] = await db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
        .limit(1)
      const visible =
        member || scope.workspaces.has(workspaceId)
          ? (await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, here), isNull(pages.deletedAt), visibleTo(userId)))).map((r) => r.id)
          : []
      const caps = await capsFor(db, visible, { userId, role: member?.role ?? 'guest', agent: false })
      const editable = visible.filter((id) => (caps.get(id) ?? 0) & CAP_EDIT)
      closeUserPageConnections(userId, here.filter((id) => !visible.includes(id)))
      freezePageConnections(visible.filter((id) => !editable.includes(id)), userId)
      reconnectUserReadOnly(userId, editable)
    })
  } catch (err) {
    // The change already committed: ask again through a reconnect rather than leave the old rights.
    console.error('[inkling] refreshUserAccess failed', err)
    reconnectUserInWorkspace(userId, workspaceId)
  }
}
