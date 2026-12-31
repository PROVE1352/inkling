import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { BOARD_EVIDENCE_FIELD, comesAfterOf, formatUniqueId, holdsUp, optionsOfState, stateOfRow, subItemsField, taskFlowOf } from '@inkling/shared'
import type { CollectionField, TaskFlow } from '@inkling/shared'
import type { AuthUser } from './auth'
import { idList } from './collectionRelations'
import { db } from './db/index'
import { pages } from './db/schema'
import { AppError } from './errors'
import { connectionKey } from './leases'
import { visibleTo } from './pageDto'
import { takenByOthers } from './rowClaims'

/**
 * What has to be done before what (docs/adr/3172-*, 3173-*). An agent does not start a task while something before it is not done; a
 * person is shown that and may start it all the same.
 *
 * Only rows the asking person or connection sees count here, those in the trash never: a refusal, or a task that is missing from a list,
 * would tell of a row they may not know of.
 */

type Exec = Pick<typeof db, 'execute'>
type Agent = Pick<AuthUser, 'id' | 'grantId' | 'tokenId'>

export interface OrderOf {
  collectionId: string
  fields: CollectionField[]
}

export interface OrderedRow {
  id: string
  title: string
  n: number | null
}

const uuids = (ids: readonly string[]): SQL => sql`${`{${ids.join(',')}}`}::uuid[]`
const status = (flow: Pick<TaskFlow, 'status'>) => sql`coalesce(${pages.props} ->> ${flow.status.id}::text, '')`
const isDone = (flow: Pick<TaskFlow, 'status'>) => sql`jsonb_exists(${JSON.stringify(optionsOfState(flow.status, 'done'))}::jsonb, ${status(flow)})`
/** A decision is a line of the board, not a task (docs/adr/3132-*). */
const isTask = (flow: TaskFlow) => (flow.decision ? sql`NOT (coalesce(${pages.props} ->> ${flow.decision.id}::text, '') <> '' AND ${status(flow)} = '')` : sql`true`)
/** `holdsUp` of the row, in SQL. */
const isOpen = (flow: TaskFlow) => sql`(NOT ${isDone(flow)} AND ${isTask(flow)})`
const links = (field: CollectionField) => sql`(CASE WHEN jsonb_typeof(${pages.props} -> ${field.id}::text) = 'array' THEN ${pages.props} -> ${field.id}::text ELSE '[]'::jsonb END)`

/**
 * Of the row of the statement around it (`pages`): nothing this person sees has to be done before it. What is open is gathered once for the
 * whole statement, as the keys of an object, because that SELECT names nothing of the row around it. Written as a join or as IN, it was up
 * to the planner to go over all open rows again for each row.
 */
export function nothingBeforeSql(flow: TaskFlow, collectionId: string, userId: string): SQL {
  return sql`(NOT EXISTS (SELECT 1 FROM jsonb_array_elements_text(${links(flow.after)}) e(v) WHERE jsonb_exists((
    SELECT coalesce(jsonb_object_agg(${pages.id}::text, 1), '{}'::jsonb) FROM ${pages}
     WHERE ${pages.parentId} = ${collectionId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)} AND ${isOpen(flow)}), e.v)))`
}

/** Which of these rows (ids of a relation cell) are not done. */
async function notDone(exec: Exec, o: OrderOf, flow: TaskFlow, ids: readonly string[], userId: string): Promise<OrderedRow[]> {
  if (!ids.length) return []
  return (await exec.execute(sql`
    SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.rowNumber} AS n FROM ${pages}
     WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${pages.parentId} = ${o.collectionId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)} AND ${isOpen(flow)}
     ORDER BY ${pages.sortOrder}, ${pages.createdAt}, ${pages.id}
  `)) as unknown as OrderedRow[]
}

/**
 * Tasks an agent could take now: to do, nothing before them open, no goal with tasks of its own, not in another's hands. `follows`: only
 * those that come after this row.
 */
export async function canStart(exec: Exec, user: Agent, o: OrderOf, limit: number, follows?: string): Promise<OrderedRow[]> {
  const flow = taskFlowOf(o.fields, o.collectionId)
  if (!flow) return []
  const other = JSON.stringify((['doing', 'blocked', 'review', 'done'] as const).flatMap((s) => optionsOfState(flow.status, s)))
  const parent = subItemsField(o.fields, o.collectionId)
  const taken = await takenByOthers(exec, user as AuthUser, o.collectionId)
  return (await exec.execute(sql`
    SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.rowNumber} AS n FROM ${pages}
     WHERE ${pages.parentId} = ${o.collectionId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(user.id)}
       AND NOT jsonb_exists(${other}::jsonb, ${status(flow)})
       AND ${isTask(flow)}
       ${taken.length ? sql`AND ${pages.id} <> ALL(${uuids(taken)})` : sql``}
       ${follows ? sql`AND jsonb_exists(${links(flow.after)}, ${follows}::text)` : sql``}
       ${
         parent
           ? sql`AND ${pages.id}::text NOT IN (SELECT coalesce(${pages.props} -> ${parent.id}::text ->> 0, '') FROM ${pages}
                  WHERE ${pages.parentId} = ${o.collectionId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(user.id)})`
           : sql``
       }
       AND ${nothingBeforeSql(flow, o.collectionId, user.id)}
     ORDER BY ${pages.sortOrder}, ${pages.createdAt}, ${pages.id} LIMIT ${limit}
  `)) as unknown as OrderedRow[]
}

/** Which of these rows are to do and have something before them that is not done. By id, so that a few rows of a long board cost little. */
export async function waitingAmong(exec: Exec, userId: string, o: OrderOf, ids: readonly string[]): Promise<Set<string>> {
  const flow = taskFlowOf(o.fields, o.collectionId)
  if (!flow || !ids.length) return new Set()
  const other = JSON.stringify((['doing', 'blocked', 'review', 'done'] as const).flatMap((s) => optionsOfState(flow.status, s)))
  const rows = (await exec.execute(sql`
    SELECT ${pages.id} AS id, ${links(flow.after)} AS after FROM ${pages}
     WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${visibleTo(userId)} AND NOT jsonb_exists(${other}::jsonb, ${status(flow)}) AND ${isTask(flow)}
  `)) as unknown as { id: string; after: unknown }[]
  const open = new Set((await notDone(exec, o, flow, [...new Set(rows.flatMap((r) => idList(r.after)))], userId)).map((r) => r.id))
  return new Set(rows.filter((r) => idList(r.after).some((id) => open.has(id))).map((r) => r.id))
}

/** `TASK-3 (3f2a1b9c)`: from the server alone, no word somebody wrote. */
export function orderedName(fields: CollectionField[], r: Pick<OrderedRow, 'id' | 'n'>): string {
  const uid = fields.find((f) => f.type === 'uniqueId')
  const name = uid && r.n !== null ? formatUniqueId(uid, r.n) : ''
  return name ? `${name} (${r.id.slice(0, 8)})` : r.id.slice(0, 8)
}

const SHOWN = 5
const some = (fields: CollectionField[], rows: OrderedRow[]) => `${rows.slice(0, SHOWN).map((r) => orderedName(fields, r)).join(', ')}${rows.length > SHOWN ? ` and ${rows.length - SHOWN} more` : ''}`

/** Whether this write puts the row to work. */
export function startsRow(fields: CollectionField[], collectionId: string, before: Record<string, unknown>, after: Record<string, unknown>): boolean {
  const flow = taskFlowOf(fields, collectionId)
  return !!flow && stateOfRow(after, flow.status) === 'doing' && stateOfRow(before, flow.status) !== 'doing'
}

/** The refusal as it is decided, with rows locked. `sayWhatCanStart` adds what to take instead, for which the whole board is read. */
class RowWaits extends AppError {
  constructor(
    head: string,
    readonly user: Agent,
    readonly order: OrderOf,
  ) {
    super(409, 'ROW_WAITS', head)
  }
}

/** Around a write that may be refused with ROW_WAITS, outside of its transaction. */
export async function sayWhatCanStart<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (err) {
    if (!(err instanceof RowWaits)) throw err
    // the refusal stands whether or not this can be read
    const free = await canStart(db, err.user, err.order, 3).catch(() => null)
    const next = !free ? '' : free.length ? `. Can start now: ${some(err.order.fields, free)}` : '. Nothing else here can start now'
    throw new AppError(409, 'ROW_WAITS', `${err.message}${next}`)
  }
}

/**
 * Before an agent starts a row (in the transaction of the write): throws ROW_WAITS when something it sees has to be done first, and says what.
 * Nothing for people. `props`: the row as it will be. `label`: how to call a row that is not there yet.
 */
export async function assertMayStart(exec: Exec, user: Agent, o: OrderOf, row: { id: string; n: number | null } | { label: string }, props: Record<string, unknown>): Promise<void> {
  if (!connectionKey(user as AuthUser)) return
  const flow = taskFlowOf(o.fields, o.collectionId)
  if (!flow) return
  const open = await notDone(exec, o, flow, idList(comesAfterOf(props, flow.after)), user.id)
  if (!open.length) return
  const name = 'label' in row ? row.label : `Row ${orderedName(o.fields, row)}`
  throw new RowWaits(`${name} comes after ${some(o.fields, open)}, not done yet; nothing was written`, user, o)
}

/** A row as a write of several rows leaves it. */
export interface RowAfter {
  props: Record<string, unknown>
  trashed: boolean
}

/**
 * Which rows a write of several rows would put to work while something its agent sees before them is not done (docs/adr/3173-*). `after`: every
 * row it writes, as it will be: the same write may close what comes first, or open it again.
 */
export async function startedTooEarly(exec: Exec, userId: string, o: OrderOf, starts: readonly string[], after: Map<string, RowAfter>): Promise<Set<string>> {
  const flow = taskFlowOf(o.fields, o.collectionId)
  if (!flow || !starts.length) return new Set()
  const linksOf = (id: string) => idList(comesAfterOf(after.get(id)?.props ?? {}, flow.after))
  const ids = [...new Set(starts.flatMap(linksOf))]
  if (!ids.length) return new Set()
  const rows = (await exec.execute(sql`
    SELECT ${pages.id} AS id, ${pages.props} AS props, ${pages.deletedAt} IS NOT NULL AS trashed FROM ${pages}
     WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${pages.parentId} = ${o.collectionId}::uuid AND ${visibleTo(userId)}
  `)) as unknown as { id: string; props: Record<string, unknown> | null; trashed: boolean }[]
  const open = new Set(
    rows
      .filter((r) => {
        const will = after.get(r.id) ?? { props: r.props ?? {}, trashed: r.trashed }
        return !will.trashed && holdsUp(will.props, flow)
      })
      .map((r) => r.id),
  )
  return new Set(starts.filter((id) => linksOf(id).some((x) => open.has(x))))
}

/** The same before an agent claims a row that is to do or blocked. One that is at work already, put there by a person perhaps, may be claimed. */
export async function assertMayClaim(exec: Exec, user: AuthUser, rowId: string): Promise<void> {
  if (!connectionKey(user)) return
  const r = await orderRow(exec, user.id, rowId)
  const flow = r && taskFlowOf(r.fields, r.collectionId)
  if (!r || !flow || !['todo', 'blocked'].includes(stateOfRow(r.props, flow.status))) return
  await assertMayStart(exec, user, r, r, r.props)
}

/** A row with the properties of its database. */
export async function orderRow(exec: Exec, userId: string, rowId: string): Promise<(OrderOf & { id: string; n: number | null; props: Record<string, unknown> }) | null> {
  const [r] = (await exec.execute(sql`
    SELECT ${pages.id} AS id, ${pages.rowNumber} AS n, ${pages.props} AS props, c.page_id AS "collectionId", c.fields
      FROM ${pages} JOIN collections c ON c.page_id = ${pages.parentId} WHERE ${pages.id} = ${rowId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}
  `)) as unknown as { id: string; n: number | null; props: Record<string, unknown> | null; collectionId: string; fields: CollectionField[] }[]
  return r ? { ...r, props: r.props ?? {} } : null
}

export interface ResultBefore extends OrderedRow {
  /** What somebody wrote down as the proof that it is done. */
  evidence: string
}

const RESULTS = 5
const STEPS = 3

/**
 * What the tasks before this one came to, the nearest first (docs/adr/3173-*). The way back goes over rows this person sees only: what lies
 * behind a hidden one is not joined to this row as far as they know.
 */
export async function resultsBefore(exec: Exec, userId: string, rowId: string): Promise<{ row: OrderOf; rows: ResultBefore[]; more: number } | null> {
  const row = await orderRow(exec, userId, rowId)
  const flow = row && taskFlowOf(row.fields, row.collectionId)
  if (!row || !flow) return null
  const proof = row.fields.find((f) => f.id === BOARD_EVIDENCE_FIELD && f.type === 'text')
  const seen = new Set([row.id])
  const out: ResultBefore[] = []
  let next = idList(comesAfterOf(row.props, flow.after))
  for (let step = 0; step < STEPS && next.length; step++) {
    const ids = next.filter((id) => !seen.has(id))
    if (!ids.length) break
    const rows = (await exec.execute(sql`
      SELECT ${pages.id} AS id, ${pages.title} AS title, ${pages.rowNumber} AS n, ${links(flow.after)} AS after, ${isDone(flow)} AS done,
             ${proof ? sql`coalesce(${pages.props} ->> ${proof.id}::text, '')` : sql`''`} AS evidence
        FROM ${pages} WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${pages.parentId} = ${row.collectionId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}
       ORDER BY ${pages.sortOrder}, ${pages.createdAt}, ${pages.id}
    `)) as unknown as (ResultBefore & { after: unknown; done: boolean })[]
    for (const id of ids) seen.add(id)
    out.push(...rows.filter((r) => r.done).map(({ id, title, n, evidence }) => ({ id, title, n, evidence })))
    next = rows.flatMap((r) => idList(r.after))
  }
  return { row, rows: out.slice(0, RESULTS), more: Math.max(0, out.length - RESULTS) }
}
