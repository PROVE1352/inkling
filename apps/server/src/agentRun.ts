import { sql } from 'drizzle-orm'
import { subItemsField } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { db } from './db/index'
import { pages } from './db/schema'
import { BoundedLru } from './lru'
import { visibleTo } from './pageDto'
import { agentLabel } from './rowHistory/call'

/**
 * The names workers of one connection go by (docs/adr/3081-*): `as="TASK-12/2"` on the writing tools. Subagents share their
 * parent's connection, and nothing in a request tells them apart, so they say it themselves. The name is a label: no
 * right, limit or quarantine looks at it. `TASK-12` counts as the run only when it is a task (a row without a parent
 * item, in a database with IDs) that this same connection made, and only on what is written in the workspace of that task.
 */

/** Longest name taken from a tool call. */
export const MAX_WORKER_CHARS = 40

const known = new BoundedLru<{ run: string; task: string }>(5_000, 5 * 60_000)

export async function resolveWorker(as: unknown, user: { id: string }, conn: string | null): Promise<{ agent?: string; run?: string }> {
  const agent = typeof as === 'string' ? agentLabel(as) : null
  if (!agent) return {}
  const slash = agent.indexOf('/')
  const task = (slash < 0 ? agent : agent.slice(0, slash)).trim()
  const m = /^(?:(.{1,12})-)?(\d{1,9})$/u.exec(task)
  if (!m || !conn) return { agent }
  const key = `${conn}|${task.toLowerCase()}`
  let hit = known.get(key)
  if (!hit) {
    const found = await taskMadeBy(m[1] ?? '', Number(m[2]), user.id, conn)
    if (!found) return { agent } // asked again next time: the row may be a second old, its history not stored yet
    known.set(key, (hit = found))
  }
  return { agent: slash < 0 ? hit.task : `${hit.task}/${agent.slice(slash + 1).trim()}`, run: hit.run }
}

/** The one task with this ID that the connection made. Two of them (the same prefix in two databases) name neither. */
async function taskMadeBy(prefix: string, n: number, userId: string, conn: string): Promise<{ run: string; task: string } | null> {
  const rows = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.workspaceId} AS "workspaceId", ${pages.props} AS props, ${pages.parentId} AS "parentId", c.fields
      FROM workspace_members m
      JOIN pages cp ON cp.workspace_id = m.workspace_id AND cp.kind = 'collection' AND cp.deleted_at IS NULL
      JOIN collections c ON c.page_id = cp.id AND c.fields @> '[{"type":"uniqueId"}]'::jsonb
      JOIN pages ON ${pages.parentId} = cp.id AND ${pages.rowNumber} = ${n} AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}
     WHERE m.user_id = ${userId}
       AND EXISTS (SELECT 1 FROM row_changes h WHERE h.page_id = ${pages.id} AND h.kind = 'added' AND h.conn = ${conn})
     LIMIT 20
  `)) as unknown as { id: string; workspaceId: string; props: Record<string, unknown> | null; parentId: string; fields: CollectionField[] }[]
  const hits = rows.flatMap((r) => {
    const own = r.fields.find((f) => f.type === 'uniqueId')?.uniqueId?.prefix ?? ''
    if (own.toLowerCase() !== prefix.toLowerCase()) return []
    const parent = subItemsField(r.fields, r.parentId)
    const above = parent ? r.props?.[parent.id] : null
    return Array.isArray(above) && above.length ? [] : [{ run: `${r.workspaceId}/${r.id}`, task: own ? `${own}-${n}` : String(n) }]
  })
  return hits.length === 1 ? hits[0] : null
}
