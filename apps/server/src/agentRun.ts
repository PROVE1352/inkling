import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { subItemsField } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'
import { hiddenTreeSql } from './aiScope'
import { db } from './db/index'
import { pages } from './db/schema'
import { badRequest } from './errors'
import { BoundedLru } from './lru'
import { visibleTo } from './pageDto'
import { agentLabel, currentRowCall } from './rowHistory/call'
import { openToAllSql, seesPageSql } from './sight'

/**
 * The names workers of one connection go by (docs/adr/3081-*): `as="TASK-12/2"` on the writing tools. Subagents share their
 * parent's connection, and nothing in a request tells them apart, so they say it themselves. The name is a label: no
 * right, limit or quarantine looks at it. `TASK-12` counts as the run only when it is a task (a row without a parent
 * item, in a database with IDs) that this same connection made, and only on what is written in the workspace of that task.
 * Two boards have a TASK-1 each, so the first 8 characters of the row's id, which the tools print, name it as well.
 */

/** Longest name taken from a tool call. */
export const MAX_WORKER_CHARS = 40

/** What `as` says of a rule that was learned on no goal. */
const NO_GOAL = 'no goal'

const known = new BoundedLru<{ run: string; task: string }>(5_000, 5 * 60_000)

interface Said {
  /** The whole label, and its parts before and after the slash. */
  agent: string
  ref: string
  worker: string | null
}

function saidBy(as: unknown): Said | null {
  const agent = typeof as === 'string' ? agentLabel(as) : null
  if (!agent) return null
  const slash = agent.indexOf('/')
  return { agent, ref: (slash < 0 ? agent : agent.slice(0, slash)).trim(), worker: slash < 0 ? null : agent.slice(slash + 1).trim() }
}

const numberIn = (ref: string) => /^(?:(.{1,12})-)?(\d{1,9})$/u.exec(ref)

/** SQL: ids that begin with `ref`, a page id or at least 8 characters of one; null for anything else. */
function idBegins(id: SQL | AnyPgColumn, ref: string): SQL | null {
  const hex = ref.replace(/-/g, '').toLowerCase()
  if (!/^[0-9a-f]{8,32}$/.test(hex)) return null
  return sql`${id} BETWEEN ${hex.padEnd(32, '0')}::uuid AND ${hex.padEnd(32, 'f')}::uuid`
}

export async function resolveWorker(as: unknown, user: { id: string }, conn: string | null): Promise<{ agent?: string; run?: string }> {
  const said = saidBy(as)
  if (!said || said.ref.toLowerCase() === NO_GOAL) return {}
  if (!conn) return { agent: said.agent }
  const key = `${conn}|${said.ref.toLowerCase()}`
  let hit = known.get(key)
  if (!hit) {
    const seen = (await tasksMadeBy(said.ref, user.id, conn)).filter((t) => t.seen)
    if (seen.length !== 1) return { agent: said.agent } // asked again next time: the row may be a second old, its history not stored yet
    known.set(key, (hit = { run: `${seen[0].workspaceId}/${seen[0].id}`, task: seen[0].task }))
  }
  return { agent: said.worker === null ? hit.task : `${hit.task}/${said.worker}`, run: hit.run }
}

interface Task {
  id: string
  workspaceId: string
  /** Its ID as people write it. */
  task: string
  /** There, and the person may see it. */
  seen: boolean
}

/** The tasks this can mean that the connection made, also those nobody can open now. Two boards may have the same prefix: then `TASK-1` names two. */
async function tasksMadeBy(ref: string, userId: string, conn: string): Promise<Task[]> {
  const m = numberIn(ref)
  if (m) {
    const made = await taskRows(sql`${pages.rowNumber} = ${Number(m[2])}`, userId, conn)
    const found = made.filter((t) => t.prefix.toLowerCase() === (m[1] ?? '').toLowerCase())
    if (found.length) return found
  }
  const begins = idBegins(pages.id, ref)
  return begins ? taskRows(begins, userId, conn) : []
}

async function taskRows(which: SQL, userId: string, conn: string): Promise<(Task & { prefix: string })[]> {
  const rows = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.workspaceId} AS "workspaceId", ${pages.rowNumber} AS n, ${pages.props} AS props, ${pages.parentId} AS "parentId", c.fields,
           (${pages.deletedAt} IS NULL AND cp.deleted_at IS NULL AND ${visibleTo(userId)}) AS seen
      FROM workspace_members m
      JOIN pages cp ON cp.workspace_id = m.workspace_id AND cp.kind = 'collection'
      JOIN collections c ON c.page_id = cp.id AND c.fields @> '[{"type":"uniqueId"}]'::jsonb
      JOIN pages ON ${pages.parentId} = cp.id AND ${pages.rowNumber} IS NOT NULL AND ${which}
     WHERE m.user_id = ${userId}
       AND EXISTS (SELECT 1 FROM row_changes h WHERE h.page_id = ${pages.id} AND h.kind = 'added' AND h.conn = ${conn})
     ORDER BY seen DESC LIMIT 200
  `)) as unknown as { id: string; workspaceId: string; n: number; props: Record<string, unknown> | null; parentId: string; fields: CollectionField[]; seen: boolean }[]
  return rows.flatMap((r) => {
    const prefix = r.fields.find((f) => f.type === 'uniqueId')?.uniqueId?.prefix ?? ''
    const parent = subItemsField(r.fields, r.parentId)
    const above = parent ? r.props?.[parent.id] : null
    return Array.isArray(above) && above.length ? [] : [{ id: r.id, workspaceId: r.workspaceId, task: prefix ? `${prefix}-${r.n}` : String(r.n), prefix, seen: r.seen }]
  })
}

/** How far back work counts that a rule without a goal may have come from. */
const LEARNED_WITHIN = sql`interval '30 days'`

/**
 * The goal a rule proposed in `workspaceId` was learned on (docs/adr/3225-*), null for none. Who may read the rule hangs on it, so nothing is guessed:
 * `as` is the id of the goal's row or its first 8 characters, or "no goal". An ID like TASK-1 is refused, whatever it may mean: another connection's goal,
 * one from before the prefix changed and one on a deleted board all look like one of this connection's own. Refused as well: nothing said, while the
 * connection has lately worked on rows that not everybody here may see. The refusal is the same for all of these, and tells of no goal.
 */
export async function goalOfRule(as: unknown, user: { id: string }, conn: string, workspaceId: string): Promise<string | null> {
  const said = saidBy(as)
  if (said?.ref.toLowerCase() === NO_GOAL) return null
  if (said) {
    const begins = idBegins(pages.id, said.ref)
    const rows = begins ? await rowsHere(begins, user.id, workspaceId) : []
    const goal = rows.length === 1 ? await narrowestOf(rows[0], user.id, workspaceId) : null
    if (!goal) throw whichGoal()
    return goal
  }
  const [far] = (await db.execute(sql`
    SELECT 1 FROM workspace_members m JOIN pages p ON p.workspace_id = m.workspace_id JOIN collections c ON c.page_id = p.parent_id
     WHERE m.user_id = ${user.id} AND p.updated_at > now() - ${LEARNED_WITHIN}
       AND (p.workspace_id <> ${workspaceId}::uuid OR NOT ${openToAllSql(sql`p`)} OR p.id IN ${hiddenTreeSql(sql`(${workspaceId}::uuid)`)})
       AND EXISTS (SELECT 1 FROM row_changes h WHERE h.page_id = p.id AND h.conn = ${conn} AND h.at > now() - ${LEARNED_WITHIN})
     LIMIT 1`)) as unknown as unknown[]
  if (far) throw whichGoal()
  return null
}

interface RowHere {
  id: string
  /** The rows it is a part of. */
  above: string[]
}

/** Rows of databases in this workspace that the person and the connection see now. */
async function rowsHere(which: SQL, userId: string, workspaceId: string): Promise<RowHere[]> {
  const rows = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.parentId} AS "parentId", ${pages.props} AS props, c.fields
      FROM pages JOIN collections c ON c.page_id = ${pages.parentId} JOIN pages cp ON cp.id = c.page_id AND cp.deleted_at IS NULL
     WHERE ${which} AND ${pages.workspaceId} = ${workspaceId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)} LIMIT 50`)) as unknown as { id: string; parentId: string; props: Record<string, unknown> | null; fields: CollectionField[] }[]
  return rows.map((r) => {
    const parent = subItemsField(r.fields, r.parentId)
    const above = parent ? r.props?.[parent.id] : null
    return { id: r.id, above: Array.isArray(above) ? above.filter((x): x is string => typeof x === 'string' && /^[0-9a-f-]{36}$/.test(x)) : [] }
  })
}

/** Whether the person, whatever the connection may see, can see one of these, in the trash as well. */
async function knownTo(ids: string[], userId: string, workspaceId: string): Promise<boolean> {
  const rows = (await db.execute(sql`
    SELECT 1 FROM pages p WHERE p.id = ANY(${`{${ids.join(',')}}`}::uuid[]) AND p.workspace_id = ${workspaceId}::uuid AND ${seesPageSql(sql`p`, userId)} LIMIT 1`)) as unknown as unknown[]
  return rows.length > 0
}

/** Steps up from a task to its goal. */
const MAX_ABOVE = 10

/**
 * A task and the goals it is a part of: the one that the fewest people see, and the goal rather than its task when the same people do. Null when none
 * of them is seen only by people who see the others too: then the rule belongs to no single one. Null as well when one of the goals is in the trash or
 * hidden from AI: it may be the one that closes the rule off. One the person cannot see is left out, for a refusal would tell that it is there.
 */
async function narrowestOf(row: RowHere, userId: string, workspaceId: string): Promise<string | null> {
  const line = [row.id]
  for (let next = row.above, i = 0; next.length && i < MAX_ABOVE; i++) {
    const ids = [...new Set(next)].filter((id) => !line.includes(id)).slice(0, 50)
    const rows = ids.length ? await rowsHere(sql`${pages.id} = ANY(${`{${ids.join(',')}}`}::uuid[])`, userId, workspaceId) : []
    const missing = ids.filter((id) => !rows.some((r) => r.id === id))
    if (missing.length && (await knownTo(missing, userId, workspaceId))) return null
    line.unshift(...rows.map((r) => r.id))
    next = rows.flatMap((r) => r.above)
  }
  if (line.length === 1) return row.id
  const seen = (await db.execute(sql`
    SELECT p.id, ARRAY(SELECT m.user_id::text FROM workspace_members m WHERE m.workspace_id = p.workspace_id AND ${seesPageSql(sql`p`, sql`m.user_id`)}) AS by
      FROM pages p WHERE p.id = ANY(${`{${line.join(',')}}`}::uuid[])`)) as unknown as { id: string; by: string[] }[]
  const by = new Map(seen.map((s) => [s.id, new Set(s.by)]))
  return line.find((id) => line.every((other) => [...(by.get(id) ?? [])].every((u) => by.get(other)?.has(u)))) ?? null
}

/** Over HTTP one address takes `as` (routes/sectionBatch.ts), and the refusal may come from another. */
const whichGoal = () =>
  badRequest(
    currentRowCall()?.source === 'mcp'
      ? `Say with as= which goal this was learned on: the first 8 characters of its row's id (query_rows shows it; an ID like TASK-1 is not enough), a goal in this workspace. Learned on no goal: as="${NO_GOAL}"`
      : `Send this to POST /api/pages/:id/sections, and say with "as" in its body which goal it was learned on: the first 8 characters of its row's id (an ID like TASK-1 is not enough), a goal in this workspace. Learned on no goal: "as": "${NO_GOAL}"`,
  )
