/**
 * Server side of the 0.17 sub-items (docs/adr/2144-*). Unique ID numbers are handed out by the
 * triggers of migration 0051 (docs/adr/2140-*), not here.
 *  - sub-items: one parent per row, never a cycle, and the descendants of a row for query_rows.
 *  - the order of rows (docs/adr/3172-*): any number of rows before one, never a cycle.
 */
import { sql } from 'drizzle-orm'
import type { CollectionField } from '@inkling/shared'
import { SUB_ITEMS_MAX_DEPTH } from '@inkling/shared'
import { AppError, badRequest } from '../errors'
import type { db } from '../db/index'

type Exec = Pick<typeof db, 'execute'>

/** Advisory lock key space for changes of parent and order in one collection (any constant unique in the app). */
const SUBITEMS_LOCK = 2144

/**
 * A row's new parent must not be the row itself or one of its descendants. Parent changes in one
 * collection are serialized by a transaction-scoped advisory lock, so two concurrent moves cannot
 * close a loop that neither saw.
 */
export async function assertNoSubItemCycle(tx: Exec, collectionId: string, field: CollectionField, rowId: string, parentId: string | null): Promise<void> {
  if (!parentId) return
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${SUBITEMS_LOCK}, hashtext(${collectionId}::text))`)
  if (parentId === rowId) throw subItemCycle()
  // walk up from the new parent; finding the row means the row would become its own ancestor
  const [hit] = (await tx.execute(sql`
    WITH RECURSIVE up(id, depth) AS (
      SELECT ${parentId}::uuid, 0
      UNION ALL
      SELECT (p.props -> ${field.id}::text ->> 0)::uuid, up.depth + 1
        FROM up JOIN pages p ON p.id = up.id
       WHERE p.parent_id = ${collectionId}::uuid
         AND jsonb_typeof(p.props -> ${field.id}::text) = 'array'
         AND (p.props -> ${field.id}::text ->> 0) ~ '^[0-9a-f-]{36}$'
         AND up.depth < 1000
    ) CYCLE id SET looped USING path
    SELECT 1 AS hit FROM up WHERE id = ${rowId}::uuid LIMIT 1
  `)) as unknown as { hit: number }[]
  if (hit) throw subItemCycle()
}

export function subItemCycle(): AppError {
  return new AppError(400, 'SUBITEM_CYCLE', 'A row cannot be placed under itself or under one of its own sub-items; choose another parent')
}

/** The ids in a relation cell of `p`, as rows e(id); anything that is no id is passed over. */
const linksOf = (field: CollectionField) =>
  sql`(SELECT x.v::uuid AS id FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p.props -> ${field.id}::text) = 'array' THEN p.props -> ${field.id}::text ELSE '[]'::jsonb END) x(v)
        WHERE x.v ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') e`

/**
 * The rows this row is to come after must not come after it themselves. The same lock as for parents, so of two concurrent links that
 * would close a loop together the second one sees the first. Rows in the trash, rows that are in another database now and rows the writer does
 * not see count: they can come back with their links, and a loop would keep every agent waiting for good. The answer is the same for any loop.
 */
export async function assertNoFlowLoop(tx: Exec, collectionId: string, field: CollectionField, rowId: string, after: readonly string[]): Promise<void> {
  if (!after.length) return
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${SUBITEMS_LOCK}, hashtext(${collectionId}::text))`)
  if (after.includes(rowId)) throw flowLoop()
  // UNION: a row is looked at once, so this ends
  const [hit] = (await tx.execute(sql`
    WITH RECURSIVE up(id) AS (
      SELECT unnest(${`{${after.join(',')}}`}::uuid[])
      UNION
      SELECT e.id FROM up JOIN pages p ON p.id = up.id CROSS JOIN LATERAL ${linksOf(field)}
    )
    SELECT 1 AS hit FROM up WHERE id = ${rowId}::uuid LIMIT 1
  `)) as unknown as { hit: number }[]
  if (hit) throw flowLoop()
}

export function flowLoop(): AppError {
  return new AppError(400, 'FLOW_LOOP', 'A row cannot come after itself, or after a row that comes after it; nothing was written')
}

/**
 * After the properties of a database changed: one that is the order now and was not before (another type, a relation without the mark, not there)
 * may bring links that were stored when nobody looked for a loop. Asked when the cells hold what they will hold.
 */
export async function assertOrderHasNoLoop(tx: Exec, collectionId: string, before: CollectionField[], now: CollectionField[]): Promise<void> {
  const field = now.find((f) => f.type === 'relation' && f.relation?.comesAfter)
  if (!field || before.some((f) => f.id === field.id && f.type === 'relation' && f.relation?.comesAfter)) return
  if (await hasFlowLoop(tx, collectionId, field)) throw badRequest(`"${field.name}": its links go round in a circle, so it cannot be the order`)
}

/** Whether the links of this property go round in a circle somewhere, over rows that left the database too. */
async function hasFlowLoop(tx: Exec, collectionId: string, field: CollectionField): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${SUBITEMS_LOCK}, hashtext(${collectionId}::text))`)
  const rows = (await tx.execute(sql`
    WITH RECURSIVE r(id) AS (
      SELECT id FROM pages WHERE parent_id = ${collectionId}::uuid
      UNION
      SELECT e.id FROM r JOIN pages p ON p.id = r.id CROSS JOIN LATERAL ${linksOf(field)}
    )
    SELECT p.id, e.id AS before FROM r JOIN pages p ON p.id = r.id CROSS JOIN LATERAL ${linksOf(field)}
  `)) as unknown as { id: string; before: string }[]
  // take away what comes after nothing that is left; what stays is a circle or follows one
  const waits = new Map<string, number>()
  const next = new Map<string, string[]>()
  for (const r of rows) {
    waits.set(r.id, (waits.get(r.id) ?? 0) + 1)
    if (!waits.has(r.before)) waits.set(r.before, 0)
    next.set(r.before, [...(next.get(r.before) ?? []), r.id])
  }
  const free = [...waits].filter(([, n]) => !n).map(([id]) => id)
  let left = waits.size
  for (let id = free.pop(); id !== undefined; id = free.pop()) {
    left--
    for (const n of next.get(id) ?? []) {
      waits.set(n, waits.get(n)! - 1)
      if (!waits.get(n)) free.push(n)
    }
  }
  return left > 0
}

/**
 * Ids of the rows under `rootId` down to `depth` levels (1 = children), live rows only, following
 * the stored parent links. Visibility is applied by the caller's query (this only narrows).
 */
export function descendantsSql(collectionId: string, field: CollectionField, rootId: string, depth: number) {
  const d = Math.max(1, Math.min(depth, SUB_ITEMS_MAX_DEPTH))
  return sql`(
    WITH RECURSIVE down(id, depth) AS (
      SELECT p.id, 1 FROM pages p
       WHERE p.parent_id = ${collectionId}::uuid AND p.deleted_at IS NULL
         AND (p.props -> ${field.id}::text ->> 0) = ${rootId}::text
      UNION ALL
      SELECT p.id, down.depth + 1 FROM down JOIN pages p
        ON (p.props -> ${field.id}::text ->> 0) = down.id::text
       WHERE p.parent_id = ${collectionId}::uuid AND p.deleted_at IS NULL AND down.depth < ${d}
    ) CYCLE id SET looped USING path
    SELECT id FROM down
  )`
}
