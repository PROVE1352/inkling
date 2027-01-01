import { sql } from 'drizzle-orm'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { getUser } from './auth'
import { broadcastToUser } from './collab'
import { db } from './db/index'
import { peopleOnline } from './liveConnections'

/**
 * `{t:'workspaces'}` on a person's inbox: their list of workspaces is another one now, so their open windows read it again
 * (docs/adr/3232-*). It says nothing else. Sent after the change committed, and not where `{t:'notifications'}` goes to the same
 * person anyway: the web app reads the list again for that one too.
 */
export function tellWorkspaceList(userId: string): void {
  broadcastToUser(userId, { t: 'workspaces' })
}

/** The same for everyone who has the workspace on their list and the app open: its name or icon changed. Never throws. */
export async function tellWorkspacePeople(workspaceId: string): Promise<void> {
  const people = peopleOnline()
  if (!people.length) return
  try {
    const rows = (await db.execute(sql`
      SELECT user_id AS id FROM workspace_members WHERE workspace_id = ${workspaceId} AND user_id = ANY(${`{${people.join(',')}}`}::uuid[])
      UNION SELECT g.user_id FROM page_grants g JOIN pages p ON p.id = g.page_id
       WHERE p.workspace_id = ${workspaceId} AND g.user_id = ANY(${`{${people.join(',')}}`}::uuid[])
    `)) as unknown as { id: string }[]
    for (const r of rows) tellWorkspaceList(r.id)
  } catch (err) {
    console.error('[inkling] tellWorkspacePeople failed', workspaceId, err)
  }
}

/** For routes with which a person arranges their own list: on the way out, when the change is done. */
export async function tellOwnWorkspaceList(req: FastifyRequest, reply: FastifyReply, payload: unknown): Promise<unknown> {
  if (reply.statusCode < 300) tellWorkspaceList(getUser(req).id)
  return payload
}
