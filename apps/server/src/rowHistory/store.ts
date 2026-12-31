import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { RowCells } from '@inkling/shared'
import { db } from '../db/index'
import { AppError, errorMessage, errorText } from '../errors'
import { backoffMs, drainOutbox, failRow, wakeAt } from '../outbox'
import type { RetryPolicy } from '../outbox'
import { pages } from '../db/schema'
import { visibleTo } from '../pageDto'
import { HISTORY_KIND } from './record'
import type { HistoryOp } from './record'

/**
 * Storing the row history (docs/adr/2820-*). The lines arrive inside the change feed's ops and are taken out of them
 * first thing in a pass, before the feed looks at the op: neither can hold up the other.
 *  - A line that cannot be stored becomes a row of its own in the outbox (topic 'history') and is tried again there. The
 *    feed, webhooks and automations of that change go on.
 *  - Lines of one page are stored in the order of the writes: while one waits, later ones of that page wait behind it.
 *  - Values stay in the outbox only while they wait: a page deleted for good takes them along (forgetQueuedLines), and
 *    after the last try the row goes as well, instead of staying for inspection like other rows that gave up.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Exec = Pick<typeof db, 'execute'>
type Actor = { userId: string; via: string | null } | null

const RETRY: RetryPolicy = { baseMs: 500, factor: 2, capMs: 60_000, maxAttempts: 10 }
const BATCH = 200

/** A line on its way: p = row, c = its database, k = line kind, v = cells, o = owner when the page was private. */
interface QueuedLine {
  p: string
  c: string
  k: string
  v: RowCells | null
  o: string | null
}

/** Payload of a 'history' outbox row. */
interface HistoryRow {
  op: Omit<HistoryOp, 'cells'>
  actor: Actor
  rows: QueuedLine[]
}

/** The history keys of a queued change feed op, as recordPageEvents writes them (historyOfOp). */
export interface OpWithHistory {
  workspaceId: string
  actor: { userId: string; via: string | null } | null
  events: { pageId: string; kind: string; scope: string; ownerId: string | null }[]
  history?: HistoryOp
  above?: (string | null)[]
  ords?: number[] | null
}

/**
 * Only rows of a database count, and not when the database itself is among the events: trashing, restoring or copying a
 * whole database is one entry of its own, not one per row.
 */
function linesOf(op: OpWithHistory): HistoryRow | null {
  const { history, events, above = [], ords } = op
  if (!history) return null
  const inOp = new Set(events.map((e) => e.pageId))
  const rows = events.flatMap((e, at) => {
    const cells = history.cells[ords ? ords[at] : at]
    const c = above.length === 1 ? above[0] : above[at]
    if (cells === undefined || !c || inOp.has(c)) return []
    return [{ p: e.pageId, c, k: HISTORY_KIND[e.kind], v: cells, o: e.scope === 'private' ? e.ownerId : null }]
  })
  if (!rows.length) return null
  const { cells: _cells, ...rest } = history
  return { op: rest, actor: op.actor && { userId: op.actor.userId, via: op.actor.via }, rows }
}

/** Rows deleted for good meanwhile leave no line. */
async function insertLines(tx: Exec, { op, actor, rows }: HistoryRow): Promise<void> {
  await tx.execute(sql`
    INSERT INTO row_changes (page_id, collection_id, call_id, kind, cells, actor_id, via, conn, agent, run_id, source, undo_of, owner_id, at)
    SELECT p.id, r.c, ${op.call}::uuid, r.k, NULLIF(r.v, 'null'::jsonb), ${actor?.userId ?? null}::uuid, ${actor?.via ?? null}::text,
           ${op.conn}::text, ${op.agent ?? null}::text, CASE WHEN p.workspace_id::text = ${op.run?.split('/')[0] ?? ''}::text THEN ${op.run?.split('/')[1] ?? null}::uuid END, ${op.source}::text, ${op.undoOf}::uuid, r.o, ${op.at}::timestamptz
      FROM ROWS FROM (jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS (p uuid, c uuid, k text, v jsonb, o uuid)) WITH ORDINALITY AS r(p, c, k, v, o, ord)
      JOIN pages p ON p.id = r.p
      JOIN pages cp ON cp.id = r.c AND cp.kind = 'collection'
     ORDER BY r.ord`)
}

/** Pages whose lines wait in the outbox. Read under the change-log lock, once per pass. */
export async function heldPages(tx: Exec): Promise<Set<string>> {
  const rows = (await tx.execute(sql`
    SELECT DISTINCT r->>'p' AS p FROM outbox o, jsonb_array_elements(o.payload->'rows') r WHERE o.topic = 'history' AND o.state = 'pending'`)) as unknown as { p: string }[]
  return new Set(rows.map((r) => r.p))
}

/**
 * Takes the lines out of one op and stores them. `isolate`: in a savepoint, and what fails is queued (false: a
 * failure is thrown, and the pass is done again with `isolate`). Returns whether anything was queued.
 */
export async function storeLines(tx: Tx, op: OpWithHistory, held: Set<string>, isolate: boolean, log: (msg: string) => void): Promise<boolean> {
  const h = linesOf(op)
  delete op.history
  delete op.above
  delete op.ords
  if (!h) return false
  let attempts = 0
  let failed: string | null = null
  if (!h.rows.some((r) => held.has(r.p))) {
    if (!isolate) {
      await insertLines(tx, h)
      return false
    }
    try {
      await tx.transaction((sp) => insertLines(sp, h))
      return false
    } catch (err) {
      attempts = 1
      failed = errorMessage(err).slice(0, 300)
      log(`[row-history] ${h.rows.length} line(s) not stored, trying again: ${errorText(err)}`)
    }
  }
  for (const r of h.rows) held.add(r.p)
  const wait = attempts ? backoffMs(attempts, RETRY) : 0
  await tx.execute(sql`
    INSERT INTO outbox (topic, workspace_id, payload, attempts, last_error, available_at)
    VALUES ('history', ${op.workspaceId}::uuid, ${JSON.stringify(h)}::jsonb, ${attempts}, ${failed}, now() + make_interval(secs => ${wait / 1000}))`)
  if (wait) wakeAt('history', wait) // what only waits behind others is looked at after the commit (changePass)
  return true
}

/** The op as it stays in the outbox when the feed has to wait: without the values, which are stored or queued by now. `above` is asked for when its turn comes (changesIn). */
export async function dropLinesOf(tx: Exec, outboxId: string): Promise<void> {
  await tx.execute(sql`UPDATE outbox SET payload = payload - '{history,ords}'::text[] WHERE id = ${outboxId}::bigint`)
}

/** One pass over the lines that wait, under the change-log lock (`lock`), so that none overtakes another. */
export async function runHistoryBatch(lock: SQL, log: (msg: string) => void): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.execute(lock)
    const rows = (await tx.execute(sql`
      SELECT id::text AS id, payload, attempts, available_at <= clock_timestamp() AS due FROM outbox
       WHERE topic = 'history' AND state = 'pending' ORDER BY outbox.id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`)) as unknown as { id: string; payload: HistoryRow; attempts: number; due: boolean }[]
    const blocked = new Set<string>()
    const done: string[] = []
    for (const r of rows) {
      const ids = r.payload.rows.map((x) => x.p)
      if (!r.due || ids.some((id) => blocked.has(id))) {
        for (const id of ids) blocked.add(id)
        continue
      }
      try {
        await tx.transaction((sp) => insertLines(sp, r.payload))
        done.push(r.id)
      } catch (err) {
        if (r.attempts + 1 >= RETRY.maxAttempts) {
          log(`[row-history] ${ids.length} line(s) given up after ${RETRY.maxAttempts} tries: ${errorText(err)}`)
          done.push(r.id)
          continue
        }
        for (const id of ids) blocked.add(id)
        await failRow(tx, 'history', Number(r.id), r.attempts + 1, err, RETRY)
      }
    }
    if (done.length) await tx.execute(sql`DELETE FROM outbox WHERE id = ANY(${`{${done.join(',')}}`}::bigint[])`)
    return done.length
  })
}

/** Key in `history.cells` of the event at place `e.at` (from 1) of a queued change op. */
const placeOf = (payload: SQL) => sql`(CASE WHEN jsonb_typeof(${payload}->'ords') = 'array' THEN ${payload}->'ords'->>(e.at - 1)::int ELSE (e.at - 1)::text END)`

/** Pages deleted for good: their values leave the outbox in the same transaction (the stored lines go with the page row). */
export async function forgetQueuedLines(tx: Exec, pageIds: string[]): Promise<void> {
  if (!pageIds.length) return
  const ids = sql`${`{${pageIds.join(',')}}`}::text[]`
  await tx.execute(sql`
    UPDATE outbox SET payload = jsonb_set(payload, '{rows}', (SELECT coalesce(jsonb_agg(r), '[]') FROM jsonb_array_elements(payload->'rows') r WHERE r->>'p' <> ALL(${ids})))
     WHERE topic = 'history' AND EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'rows') r WHERE r->>'p' = ANY(${ids}))`)
  // ops the feed has not come to yet
  await tx.execute(sql`
    UPDATE outbox SET payload = jsonb_set(payload, '{history,cells}', (payload->'history'->'cells') - ARRAY(
             SELECT ${placeOf(sql`payload`)} FROM jsonb_array_elements(payload->'events') WITH ORDINALITY AS e(ev, at) WHERE e.ev->>'pageId' = ANY(${ids})))
     WHERE topic = 'change' AND payload ? 'history' AND EXISTS (SELECT 1 FROM jsonb_array_elements(payload->'events') e WHERE e->>'pageId' = ANY(${ids}))`)
}

/** An account that is deleted: lines that wait lose the person, like the stored ones (account/deletion.ts). */
export async function forgetQueuedActor(tx: Exec, userId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE outbox SET payload = jsonb_set(payload || '{"actor": null}', '{op,agent}', 'null')
     WHERE topic = 'history' AND payload->'actor'->>'userId' = ${userId}`)
}

// ---------------------------------------------------------------------------
// readers
// ---------------------------------------------------------------------------

/** How long a reader waits for lines of earlier writes before it answers with what is there. */
const READ_WAIT_MS = 2_000

const DUE = sql`topic IN ('change', 'history') AND state = 'pending' AND available_at <= now()`

let passing: Promise<number> | null = null
/** One pass for all readers that wait at the moment. */
const onePass = (): Promise<number> =>
  (passing ??= (async () => (await drainOutbox('change', 1)) + (await drainOutbox('history', 1)))().finally(() => {
    passing = null
  }))

/**
 * Waits until the lines of the writes committed before this call are stored, at most READ_WAIT_MS. Lines that wait after a
 * failure are not waited for, nor do they stop the others.
 */
export async function catchUp(waitMs = READ_WAIT_MS): Promise<void> {
  const until = Date.now() + waitMs
  const [{ top }] = (await db.execute(sql`SELECT max(id)::text AS top FROM outbox WHERE ${DUE}`)) as unknown as { top: string | null }[]
  if (top === null) return
  for (;;) {
    const joined = passing !== null
    const left = until - Date.now()
    if (left <= 0) return
    let timer: NodeJS.Timeout | undefined
    const n = await Promise.race([onePass(), new Promise<null>((ok) => (timer = setTimeout(() => ok(null), left)))]).finally(() => clearTimeout(timer))
    if (n === null) return
    const [{ more }] = (await db.execute(sql`SELECT EXISTS (SELECT 1 FROM outbox WHERE ${DUE} AND id <= ${top}::bigint) AS more`)) as unknown as { more: boolean }[]
    // nothing finished in a pass of our own: the rest waits behind something that failed
    if (!more || (n === 0 && !joined)) return
  }
}

/** Ops looked at when asking what is not stored yet; with more waiting the answer is "yes". */
const LOOK = 500

const waiting = (workspaceId: string, limit: number) => sql`(
  SELECT id, topic, payload FROM outbox WHERE state = 'pending' AND workspace_id = ${workspaceId}::uuid AND (topic = 'history' OR (topic = 'change' AND payload ? 'history'))
   ORDER BY id DESC LIMIT ${limit})`

/** One line per page of what waits: `ev` = `{pageId, …}` of a change op or `{p, v, …}` of a history row, `at` its place. */
const waitingPages = (workspaceId: string, limit: number) => sql`
  ${waiting(workspaceId, limit)} o CROSS JOIN LATERAL jsonb_array_elements(CASE o.topic WHEN 'history' THEN o.payload->'rows' ELSE o.payload->'events' END) WITH ORDINALITY AS e(ev, at)`

/**
 * Whether a change of a row this reader sees now is still on its way, so a list may be behind. Rows out of sight are not
 * looked at: that something waits would tell of them (docs/adr/2822-*). Only with more than LOOK ops waiting in the
 * workspace is it "yes" without a look.
 */
export async function behind(a: { workspaceId: string; collectionId: string; rowId?: string; userId: string }): Promise<boolean> {
  const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM ${waiting(a.workspaceId, LOOK + 1)} o`)) as unknown as { n: number }[]
  if (n === 0) return false
  if (n > LOOK) return true
  const [r] = (await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM ${waitingPages(a.workspaceId, LOOK)} JOIN pages ON ${pages.id} = coalesce(e.ev->>'p', e.ev->>'pageId')::uuid
       WHERE ${pages.parentId} IS NOT DISTINCT FROM ${a.collectionId}::uuid ${a.rowId ? sql`AND ${pages.id} = ${a.rowId}::uuid` : sql``} AND ${visibleTo(a.userId)}
         AND coalesce(CASE o.topic WHEN 'history' THEN e.ev->>'o' ELSE CASE WHEN e.ev->>'scope' = 'private' THEN e.ev->>'ownerId' END END, ${a.userId}::text) = ${a.userId}::text
    ) AS b`)) as unknown as { b: boolean }[]
  return r.b
}

export const historyBehind = () =>
  new AppError(409, 'ROW_HISTORY_BEHIND', 'The newest changes are still being stored. Nothing was undone; try again in a few seconds', 3)

/** What waits for these rows, oldest first: writes later than every stored line of theirs. */
export interface WaitingLine {
  pageId: string
  callId: string
  undoOf: string | null
  cells: RowCells | null
}

/** Refuses (ROW_HISTORY_BEHIND) when too much waits to look through. */
export async function waitingLines(exec: Exec, workspaceId: string, pageIds: string[]): Promise<WaitingLine[]> {
  if (!pageIds.length) return []
  const [{ n }] = (await exec.execute(sql`SELECT count(*)::int AS n FROM ${waiting(workspaceId, LOOK + 1)} o`)) as unknown as { n: number }[]
  if (n === 0) return []
  if (n > LOOK) throw historyBehind()
  return (await exec.execute(sql`
    SELECT coalesce(e.ev->>'p', e.ev->>'pageId') AS "pageId", coalesce(o.payload->'op'->>'call', o.payload->'history'->>'call') AS "callId",
           coalesce(o.payload->'op'->>'undoOf', o.payload->'history'->>'undoOf') AS "undoOf",
           NULLIF(CASE o.topic WHEN 'history' THEN e.ev->'v' ELSE o.payload->'history'->'cells'->
             ${placeOf(sql`o.payload`)} END, 'null'::jsonb) AS cells
      FROM ${waitingPages(workspaceId, LOOK)}
     WHERE coalesce(e.ev->>'p', e.ev->>'pageId') = ANY(${`{${pageIds.join(',')}}`}::text[])
     ORDER BY o.topic DESC, o.id, e.at`)) as unknown as WaitingLine[]
}

/** Whether a call of this caller is still on its way: "last" would otherwise go to an older one, and a call by id be unknown. */
export async function callWaits(a: { workspaceId: string; collectionId: string; userId: string; conn: string | null; call: string }): Promise<boolean> {
  const head = (key: string) => sql`coalesce(o.payload->'op'->>${key}, o.payload->'history'->>${key})`
  const who = a.conn !== null ? sql`${head('conn')} = ${a.conn}` : sql`${head('conn')} IS NULL AND ${head('source')} <> 'automation' AND o.payload->'actor'->>'userId' = ${a.userId}`
  const here = sql`(o.payload->'above' @> to_jsonb(${a.collectionId}::text) OR o.payload->'rows' @> jsonb_build_array(jsonb_build_object('c', ${a.collectionId}::text)))`
  const [r] = (await db.execute(sql`
    SELECT EXISTS (SELECT 1 FROM outbox o WHERE o.state = 'pending' AND o.workspace_id = ${a.workspaceId}::uuid AND (o.topic = 'history' OR (o.topic = 'change' AND o.payload ? 'history'))
                      AND ${a.call === 'last' ? sql`${who} AND ${here} AND ${head('undoOf')} IS NULL` : sql`${head('call')} = ${a.call}`}) AS w`)) as unknown as { w: boolean }[]
  return r.w
}
