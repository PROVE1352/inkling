import { inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { CollectionField, RowCells, RowUndoResultDTO, RowUndoSkipReason, WorkspaceAccessRole } from '@inkling/shared'
import { ROW_TITLE_CELL, taskFlowOf } from '@inkling/shared'
import { gateWrite } from '../aclVersion'
import { dropBasisOfCall } from '../basis'
import type { AclState } from '../aclVersion'
import { assertAgentAllowed, currentAgent } from '../agentAccess'
import { assertDividerMayMove, listsOf, placed, settleList } from '../aiSections'
import { effectivePolicies } from '../autoAccept'
import type { AuthUser } from '../auth'
import { flushLiveDocuments } from '../collab'
import { assertNoFlowLoop, assertNoSubItemCycle } from '../collectionQuery/rowFields'
import { startedTooEarly, startsRow } from '../taskOrder'
import { idList, isWorkspaceMember, normalizeRelationWrite, syncPairedLinks } from '../collectionRelations'
import { actorOf } from '../context/attribution'
import { drainChangeLog, propsEventText, recordPageEvents } from '../context/changeLog'
import type { PageEvent } from '../context/changeLog'
import { db, writeTx } from '../db/index'
import { pages, users } from '../db/schema'
import { docIndexIdle, flushDocIndex } from '../docIndexer'
import { actorFor, assertAllEditable, assertCan } from '../editLock'
import type { AccessActor } from '../editLock'
import { AppError, forbidden } from '../errors'
import { filesLeft } from '../filesField'
import { recordRename } from '../formerTitles'
import { freezePageConnections, liveDoc, liveDocChangedSinceStore, thawPageConnections } from '../liveConnections'
import { outboxCommitted } from '../outbox'
import { visibleTo } from '../pageDto'
import { descendantsCte, lockRows, lockTree } from '../pageTree'
import { assertWorkspaceGrowth, jsonBytes } from '../quota/room'
import { claimedByOthers } from '../rowClaims'
import { resolveAgentRefs } from '../teamAgents'
import { currentRowCall, currentWorker, runAsRowCall } from './call'
import { cellBlocked, fieldsOf, linkIds, netChange, readableLines, seenCell, visibleLinks, writtenSince } from './entries'
import type { LaterLine, Line, NetChange } from './entries'
import { isChangeSql, rowCells } from './record'
import { historyBehind, waitingLines } from './store'

/**
 * Undoing one call on the rows of a database (docs/adr/2820-*, 2823-*): all of it, one row, or some cells,
 * in one transaction. The rows are locked first; a cell goes back only while it still holds what the
 * call wrote and no other call has written it since. What was written since stays and is reported, whoever wrote it. The undo is itself a call
 * in the history (`undo_of`), so it can be undone. It starts no automation and sends no assignment.
 *
 * The caller has checked membership and the agent policy; edit rights are checked per row here, inside
 * the transaction, after the write gate.
 */

const MAX_SKIPPED = 50

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

export interface UndoArgs {
  user: AuthUser
  workspaceId: string
  role: WorkspaceAccessRole
  acl: AclState
  collectionId: string
  /** Only this row. */
  rowId?: string
  /** Only these cells. */
  fields?: string[]
  call: string
  /** The asking connection: it undoes its own calls only. null = a person. */
  conn: string | null
}

interface Current {
  id: string
  title: string
  props: Record<string, unknown> | null
  deleted: boolean
  editedBy: string | null
  editedVia: string | null
}

interface Skip {
  pageId: string
  field?: string
  reason: RowUndoSkipReason
}

/** A worker that gives its name undoes what it did, and what no worker put its name to (docs/adr/3081-*): never more than the connection may. */
function ownWorker(): SQL {
  const { agent } = currentWorker()
  return agent ? sql`AND (h.agent IS NULL OR h.agent = ${agent})` : sql``
}

const NOT_FOUND = () =>
  new AppError(404, 'ROW_CHANGE_NOT_FOUND', 'No such change here: it is not in the history of this database (or no longer kept)')

/** How many of its calls "last" goes back over when nothing of them can be undone any more. */
const LAST_TRIES = 10

/**
 * Undoes the caller's newest call here that still has something to undo. A call an undo stands for is passed over,
 * and so is one whose cells were all changed since: asked again, "last" always gets one further back. It does not go
 * on to a call that made, trashed or restored rows: whoever asked for a cell back did not mean whole rows.
 */
export async function undoLast(a: Omit<UndoArgs, 'call'>): Promise<RowUndoResultDTO> {
  let first: RowUndoResultDTO | null = null
  let before: string | null = null
  for (let i = 0; i < LAST_TRIES; i++) {
    const hit = await lastCall({ ...a, userId: a.user.id }, before)
    if (!hit || (first && hit.wholeRows)) break
    const done = await undoRowCall({ ...a, call: hit.id })
    // a change that is kept back because something comes first is the one that was meant, not an older one
    if (done.undoCall || done.skipped.some((s) => s.reason === 'waits')) return done
    first ??= done
    before = hit.at
  }
  if (first) return first
  throw new AppError(404, 'ROW_CHANGE_NOT_FOUND', 'Nothing left to undo here')
}

async function lastCall(a: Pick<UndoArgs, 'collectionId' | 'rowId' | 'conn'> & { userId: string }, before: string | null): Promise<{ id: string; at: string; wholeRows: boolean } | null> {
  const mine = sql`${readableLines(a.collectionId, a.userId)} ${a.rowId ? sql`AND h.page_id = ${a.rowId}::uuid` : sql``}`
  const worker = currentWorker().agent // its own last call, not one without a name
  const [hit] = (await db.execute(sql`
    SELECT h.call_id AS id, h.id::text AS at, EXISTS (SELECT 1 FROM row_changes w WHERE w.call_id = h.call_id AND w.page_id = h.page_id AND w.kind <> 'cells') AS "wholeRows"
      FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
     WHERE ${mine}
       AND ${a.conn !== null ? sql`h.conn = ${a.conn}` : sql`h.conn IS NULL AND h.source <> 'automation' AND h.actor_id = ${a.userId}::uuid`} ${worker ? sql`AND h.agent = ${worker}` : sql``}
       AND h.undo_of IS NULL ${before ? sql`AND h.id < ${before}::bigint AND h.call_id NOT IN (SELECT h.call_id FROM row_changes h JOIN pages ON ${pages.id} = h.page_id WHERE ${mine} AND h.id >= ${before}::bigint)` : sql``}
       AND NOT EXISTS (SELECT 1 FROM row_changes u WHERE u.undo_of = h.call_id AND u.page_id IN (SELECT ${pages.id} FROM pages WHERE ${visibleTo(a.userId)} AND ${pages.id} = u.page_id)
                          AND NOT EXISTS (SELECT 1 FROM row_changes r JOIN pages ON ${pages.id} = r.page_id WHERE r.undo_of = u.call_id AND ${visibleTo(a.userId)}))
     ORDER BY h.id DESC LIMIT 1
  `)) as unknown as { id: string; at: string; wholeRows: boolean }[]
  return hit ?? null
}

export async function undoRowCall(a: UndoArgs): Promise<RowUndoResultDTO> {
  const held = await heldByPolicy(a)
  if (!a.fields) await settleBodies(a)
  const source = currentRowCall()?.source ?? (a.conn ? 'api' : 'web')
  return runAsRowCall({ source, undoOf: a.call, ...currentWorker() }, async () => {
    const undoCall = currentRowCall()!.id
    const done = await writeTx((tx) => undoInTx(tx, a, held))
    if (done.logged) outboxCommitted(['change'])
    if (done.trashed.length) {
      // as DELETE /pages/:id: open tabs stop writing, what they typed until now is stored (docs/adr/2617-*)
      freezePageConnections(done.trashed)
      for (const id of done.trashed) await flushLiveDocuments([id]).catch((err) => console.error(`[inkling] storing trashed page ${id} failed`, err))
    }
    if (done.restored.length) thawPageConnections(done.restored)
    return {
      call: a.call,
      undoCall: done.logged ? undoCall : null,
      cells: done.cells,
      rowsTrashed: done.rowsTrashed,
      rowsRestored: done.rowsRestored,
      skippedCount: done.skipped.length,
      skipped: done.skipped.slice(0, MAX_SKIPPED).map((s) => ({ ...s, title: done.titles.get(s.pageId) ?? '' })),
    }
  })
}

/**
 * Stores, indexes and logs what was typed in the rows this undo would trash, so that othersWorked sees whose it is.
 * A failure is no error here: what is still unsettled then keeps its row.
 */
async function settleBodies(a: UndoArgs): Promise<void> {
  const rows = (await db.execute(sql`
    SELECT DISTINCT h.page_id AS id FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
     WHERE ${readableLines(a.collectionId, a.user.id)} AND h.call_id = ${a.call}::uuid AND h.kind IN ('added', 'restored') ${a.rowId ? sql`AND h.page_id = ${a.rowId}::uuid` : sql``}`)) as unknown as { id: string }[]
  if (!rows.length) return
  try {
    for (const { id } of rows) {
      await flushLiveDocuments([id])
      if (!docIndexIdle(id)) await flushDocIndex(id)
    }
    await drainChangeLog()
  } catch (err) {
    console.error('[inkling] storing the text of rows before an undo failed', err)
  }
}

/** Rows whose own lock makes agent edits wait for a person: such a cell has no suggestion form (docs/adr/2610-*, 2765-*). */
async function heldByPolicy(a: UndoArgs): Promise<Set<string>> {
  if (!currentAgent()) return new Set()
  const rows = (await db.execute(sql`
    SELECT DISTINCT h.page_id AS id FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
     WHERE ${readableLines(a.collectionId, a.user.id)} AND h.call_id = ${a.call}::uuid`)) as unknown as { id: string }[]
  if (!rows.length) return new Set()
  const policies = await effectivePolicies(rows.map((r) => ({ id: r.id, workspaceId: a.workspaceId })))
  return new Set(rows.filter((r) => (policies.get(r.id)?.level ?? 'direct') !== 'direct').map((r) => r.id))
}

async function undoInTx(tx: Tx, a: UndoArgs, held: Set<string>) {
  const userId = a.user.id
  const own = a.conn !== null ? sql`h.conn = ${a.conn} ${ownWorker()}` : sql`true`
  const lines = (await tx.execute(sql`
    SELECT h.id::text AS id, h.page_id AS "pageId", h.call_id AS "callId", h.kind, h.cells, ${own} AS own, h.conn, h.actor_id AS "actorId", h.via, h.at::text AS at
      FROM row_changes h JOIN pages ON ${pages.id} = h.page_id
     WHERE ${readableLines(a.collectionId, userId)} AND h.call_id = ${a.call}::uuid ${a.rowId ? sql`AND h.page_id = ${a.rowId}::uuid` : sql``}
     ORDER BY h.id`)) as unknown as (Line & Maker & { own: boolean; at: string })[]
  if (!lines.length) throw NOT_FOUND()
  if (lines.some((l) => !l.own)) {
    throw new AppError(403, 'ROW_CHANGE_NOT_YOURS', 'This connection (or worker) did not make that change, and undoes only its own. A person can undo it in the web app (Change history of the row or database)')
  }
  const byRow = new Map<string, NetChange>()
  for (const id of new Set(lines.map((l) => l.pageId))) byRow.set(id, netChange(lines.filter((l) => l.pageId === id)))
  const made = lines[0]
  const treeChange = !a.fields && [...byRow.values()].some((n) => n.event !== 'changed')

  // Lock order of every write: tree, access version, rows.
  if (treeChange) await lockTree(tx, a.workspaceId)
  const gate = await gateWrite(tx, a.workspaceId, userId)
  if (!gate.role) throw forbidden()
  if (gate.acl.version !== a.acl.version) await assertAgentAllowed(a.workspaceId, gate.acl.version, tx)
  const actor = actorFor(userId, gate.role)
  const ids = [...byRow.keys()].sort()
  // the rows, and those at the other end of their two-way links, before any is read (docs/adr/2824-*)
  await lockRows(tx, a.workspaceId, [...ids, ...[...byRow.values()].flatMap((n) => Object.values(n.cells).flatMap((c) => (c[2] === 'relation' ? [...idList(c[0]), ...idList(c[1])] : [])))])
  const rows = (await tx.execute(sql`
    SELECT id, title, props, deleted_at IS NOT NULL AS deleted, edited_by AS "editedBy", edited_via AS "editedVia"
      FROM pages WHERE id = ANY(${`{${ids.join(',')}}`}::uuid[]) AND parent_id = ${a.collectionId}::uuid
     ORDER BY id FOR NO KEY UPDATE`)) as unknown as Current[]
  const current = new Map(rows.map((r) => [r.id, r]))
  const fields = await fieldsOf(tx, a.collectionId)
  const byId = new Map(fields.map((f) => [f.id, f]))

  const skipped: Skip[] = []
  const skip = (pageId: string, reason: RowUndoSkipReason, field?: string) => void skipped.push({ pageId, reason, ...(field === undefined ? {} : { field }) })
  const locked = await lockedRows(tx, rows.map((r) => r.id), actor)
  for (const id of held) if (current.has(id)) locked.add(id)
  for (const id of await claimedByOthers(tx, a.user, ids)) if (current.has(id)) locked.add(id) // docs/adr/3080-*
  for (const id of locked) skip(id, 'locked')

  const events: PageEvent[] = []
  const trash: string[] = []
  const restore: string[] = []
  let writes: { id: string; row: Current; set: Record<string, unknown>; title: string | null; links: { field: CollectionField; oldIds: string[]; newIds: string[] }[] }[] = []
  let cells = 0

  const relations = fields.filter((f) => f.type === 'relation').map((f) => f.id)
  const links = await visibleLinks(tx, ids.flatMap((id) => relations.flatMap((k) => [...(byRow.get(id)!.cells[k]?.slice(0, 2) ?? []), current.get(id)?.props?.[k]])), userId)
  const { later, waits, calls: waitingCalls } = await laterLines(tx, a, ids)
  const people = await livePeople(tx, a.workspaceId, byId, [...byRow.values()])
  for (const id of ids) {
    const row = current.get(id)
    const net = byRow.get(id)!
    if (!row || locked.has(id)) continue
    if (net.event === 'added' && !a.fields) {
      // made by the call: to the trash, unless someone else has worked on it since. Its cells go with it.
      const why = row.deleted ? 'already' : waits.has(id) ? 'changed' : await othersWorked(tx, row, made, a.call, userId, null)
      if (why) skip(id, why)
      else trash.push(id)
      continue
    }
    if (net.event === 'trashed' && !a.fields) {
      if (!row.deleted) skip(id, 'already')
      else if (await othersTrashed(tx, id, made, a.call)) skip(id, 'changed')
      else restore.push(id)
    }
    if (net.event === 'restored' && !a.fields) {
      const why = row.deleted ? 'already' : waits.has(id) ? 'changed' : await othersWorked(tx, row, made, a.call, userId, lines.find((l) => l.pageId === id)!.at)
      if (why) skip(id, why)
      else trash.push(id)
    }
    if (row.deleted && net.event !== 'trashed') {
      // cells of a row in the trash stay as they are: bringing the row back is another decision
      if (Object.keys(net.cells).length) skip(id, 'changed')
      continue
    }

    const props = row.props ?? {}
    const w = { id, row, set: {} as Record<string, unknown>, title: null as string | null, links: [] as { field: CollectionField; oldIds: string[]; newIds: string[] }[] }
    for (const [key, cell] of Object.entries(net.cells)) {
      if (key.startsWith('agent:') || (a.fields && !a.fields.includes(key))) continue
      const field = byId.get(key)
      const name = key === ROW_TITLE_CELL ? '' : (field?.name ?? key)
      const since = writtenSince(a.call, key, later.get(id) ?? [], cell[2], links)
      const why = cellBlocked(key, cell, field, key === ROW_TITLE_CELL ? row.title : props[key], links, { cell: net.cells[`agent:${key}`], now: props[`agent:${key}`] }, since)
      if (why) {
        // a connection hears nothing of a property that is gone (docs/adr/2905-*)
        if (why === 'property_deleted' && a.conn !== null) continue
        // a cell that is back already is no news when the whole call is undone
        if (why !== 'already' || a.fields) skip(id, why, why === 'property_deleted' ? undefined : name)
        continue
      }
      if (key === ROW_TITLE_CELL) {
        w.title = String(cell[0] ?? '')
        cells++
        continue
      }
      const back = await oldValue(tx, a, id, field!, cell, props, { people, links }, actor)
      if ('why' in back) {
        skip(id, back.why, name)
        continue
      }
      w.set[key] = back.value
      if (back.link) w.links.push(back.link)
      if (field!.type === 'person') w.set[`agent:${key}`] = await oldAgent(tx, a.workspaceId, id, net.cells[`agent:${key}`], props[`agent:${key}`], back.value)
      cells++
    }
    if (w.title !== null || Object.keys(w.set).length) writes.push(w)
  }

  // An agent does not start what waits, by going back either (docs/adr/3173-*): the status stays, the other cells go back.
  if (a.conn !== null && writes.length) {
    const will = new Map(writes.map((w) => [w.id, { props: propsWith(w.row.props ?? {}, w.set), trashed: w.row.deleted && !restore.includes(w.id) }]))
    for (const id of trash) will.set(id, { props: current.get(id)?.props ?? {}, trashed: true })
    for (const id of restore) if (!will.has(id)) will.set(id, { props: current.get(id)?.props ?? {}, trashed: false })
    const status = taskFlowOf(fields, a.collectionId)?.status
    const starts = writes.filter((w) => status && status.id in w.set && startsRow(fields, a.collectionId, w.row.props ?? {}, will.get(w.id)!.props)).map((w) => w.id)
    const early = await startedTooEarly(tx, userId, { collectionId: a.collectionId, fields }, starts, will)
    for (const w of writes) {
      if (!early.has(w.id)) continue
      delete w.set[status!.id]
      cells--
      skip(w.id, 'waits', status!.name)
    }
    writes = writes.filter((w) => w.title !== null || Object.keys(w.set).length)
  }

  if (writes.length) {
    await assertWorkspaceGrowth(tx, a.workspaceId, jsonBytes(writes.map((w) => w.set)))
    const payload = writes.map((w) => ({
      id: w.id,
      title: w.title,
      set: Object.fromEntries(Object.entries(w.set).filter(([, v]) => v !== null)),
      // `was:<id>` is what a type change could not write; a cell written now does not go back to it
      del: Object.entries(w.set).flatMap(([k, v]) => (v === null ? [k, `was:${k}`] : [`was:${k}`])),
    }))
    const written = (await tx.execute(sql`
      UPDATE pages SET props = (pages.props || x.set) - x.del, title = coalesce(x.title, pages.title), updated_at = now()
        FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS x(id uuid, title text, set jsonb, del text[])
       WHERE pages.id = x.id
      RETURNING pages.id, pages.props`)) as unknown as { id: string; props: Record<string, unknown> }[]
    const after = new Map(written.map((r) => [r.id, r.props]))
    for (const w of writes) {
      for (const l of w.links) await syncPairedLinks(tx, l.field, w.id, l.oldIds, l.newIds)
      if (w.title !== null) {
        await recordRename(tx, a.workspaceId, w.id, w.row.title, w.title)
        events.push({ pageId: w.id, kind: 'page_renamed', before: w.row.title, after: w.title })
      }
      const keys = Object.keys(w.set).filter((k) => !k.startsWith('agent:'))
      // no `keys`: an undo starts no database automation (docs/adr/2823-*)
      if (keys.length) events.push({ pageId: w.id, kind: 'page_props', after: propsEventText(fields, keys), cells: rowCells(fields, w.row.props ?? {}, after.get(w.id) ?? {}, keys) })
    }
    if (!a.fields) await dropBasisOfCall(tx, a.call, writes.map((w) => w.id), waitingCalls) // docs/adr/3160-*
  }

  const trashed: string[] = []
  const restored: string[] = []
  let rowsTrashed = 0
  let rowsRestored = 0
  for (const [list, away] of [[trash, true], [restore, false]] as const) {
    for (const id of list) {
      try {
        await assertCan(tx, id, actor, { subtree: true })
        await assertDividerMayMove(tx, id, away ? 'leaves' : 'moves')
      } catch (err) {
        if (!isRefusal(err)) throw err
        skip(id, 'locked')
        continue
      }
      const [wasIn] = away ? await listsOf(tx, [id]) : []
      const moved = (await tx.execute(
        away
          ? sql`${descendantsCte(id)} UPDATE pages SET deleted_at = now() WHERE id IN (SELECT id FROM descendants) AND deleted_at IS NULL RETURNING id`
          : sql`${descendantsCte(id, { onlyDeleted: true })} UPDATE pages SET deleted_at = NULL WHERE id IN (SELECT id FROM descendants) AND deleted_at IS NOT NULL RETURNING id`,
      )) as unknown as { id: string }[]
      // as DELETE and restore of a page: the sections of the list it leaves or comes back to (docs/adr/2768-*)
      if (wasIn?.dividerBefore) await settleList(tx, wasIn)
      if (!away) await placed(tx, [id])
      ;(away ? trashed : restored).push(...moved.map((m) => m.id))
      if (away) rowsTrashed++
      else rowsRestored++
      events.push(...moved.map((m) => ({ pageId: m.id, kind: away ? ('page_trashed' as const) : ('page_restored' as const) })))
    }
  }
  if (events.length) await recordPageEvents(events, actorOf(a.user), tx)
  return { logged: events.length > 0, cells, rowsTrashed, rowsRestored, trashed, restored, skipped, titles: new Map(rows.map((r) => [r.id, r.title])) }
}

const isRefusal = (err: unknown): boolean => err instanceof AppError && (err.status === 403 || err.code === 'AI_PARTIAL_TREE')

/** The rows this actor may not edit. One statement when all are fine, one each otherwise. */
async function lockedRows(tx: Tx, ids: string[], actor: AccessActor): Promise<Set<string>> {
  const out = new Set<string>()
  try {
    await assertAllEditable(tx, ids, actor)
    return out
  } catch (err) {
    if (!isRefusal(err)) throw err
  }
  for (const id of ids) {
    try {
      await assertAllEditable(tx, [id], actor)
    } catch (err) {
      if (!isRefusal(err)) throw err
      out.add(id)
    }
  }
  return out
}

/** Who made the call that is undone. */
interface Maker {
  conn: string | null
  actorId: string | null
  via: string | null
}

/** Lines `h` of this row written after the call, by another connection or person. */
const othersSince = (pageId: string, made: Maker, call: string) => sql`
  h.page_id = ${pageId}::uuid AND ${isChangeSql} AND h.call_id <> ${call}::uuid AND h.undo_of IS NULL
    AND h.id > (SELECT max(m.id) FROM row_changes m WHERE m.page_id = ${pageId}::uuid AND m.call_id = ${call}::uuid)
    AND (h.conn IS DISTINCT FROM ${made.conn}::text OR h.actor_id IS DISTINCT FROM ${made.actorId}::uuid)`

/** Whether someone else put the row in the trash after the call did: their decision, not the call's any more. */
async function othersTrashed(tx: Tx, pageId: string, made: Maker, call: string): Promise<boolean> {
  const [r] = (await tx.execute(sql`SELECT EXISTS (SELECT 1 FROM row_changes h WHERE ${othersSince(pageId, made, call)} AND h.kind = 'trashed') AS b`)) as unknown as { b: boolean }[]
  return r.b
}

/**
 * Whether someone other than the maker worked on a row that undoing would trash (`since`: only from then on): a cell,
 * its text, handwriting or a comment by another connection or person, or pages under it (ones the caller does not see
 * are for assertCan to refuse, in its words). Text whose author is not settled yet counts as someone else's.
 * Handwriting has no connection: next to a call of a connection it is always a person's.
 */
async function othersWorked(tx: Tx, row: Current, made: Maker, call: string, userId: string, since: string | null): Promise<RowUndoSkipReason | null> {
  const open = liveDoc(row.id)
  if ((open && liveDocChangedSinceStore(open)) || !docIndexIdle(row.id)) return 'changed'
  const after = (at: SQL) => (since ? sql`AND ${at} >= ${since}::timestamptz` : sql``)
  if (row.editedBy && (row.editedBy !== made.actorId || (row.editedVia ?? null) !== (made.via ?? null))) return 'changed'
  const [r] = (await tx.execute(sql`
    SELECT EXISTS (SELECT 1 FROM row_changes h WHERE ${othersSince(row.id, made, call)})
           OR EXISTS (SELECT 1 FROM page_changes b WHERE b.page_id = ${row.id}::uuid AND b.anchor IS NOT NULL ${after(sql`b.changed_at`)}
                         AND (b.actor_id IS DISTINCT FROM ${made.actorId}::uuid OR b.via_client IS DISTINCT FROM ${made.via}::text OR NOT b.single_author))
           OR EXISTS (SELECT 1 FROM outbox o WHERE o.topic = 'change' AND o.state = 'pending' AND o.payload->>'op' <> 'events' AND o.payload->>'pageId' = ${row.id}::text)
           OR EXISTS (SELECT 1 FROM page_ink i WHERE i.page_id = ${row.id}::uuid AND i.strokes <> '[]'::jsonb ${after(sql`i.updated_at`)}
                         AND (${made.conn}::text IS NOT NULL OR i.updated_by IS DISTINCT FROM ${made.actorId}::uuid))
           OR EXISTS (SELECT 1 FROM comments c WHERE c.page_id = ${row.id}::uuid ${after(sql`c.created_at`)}
                         AND (c.author_id IS DISTINCT FROM ${made.actorId}::uuid OR c.via_client IS DISTINCT FROM ${made.via}::text)) AS others,
           EXISTS (SELECT 1 FROM pages WHERE ${pages.parentId} = ${row.id}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}) AS children
  `)) as unknown as { others: boolean; children: boolean }[]
  return r.others ? 'changed' : r.children ? 'has_subpages' : null
}

/**
 * What other calls did to these rows after this one, oldest first: stored lines, then what is still on its way (the rows are
 * locked, so nothing newer can come). Lines out of the reader's sight count as well: only that a cell was changed
 * since is told, of a row they see. `waits`: rows with something of another call on its way, which does not say whose.
 */
async function laterLines(tx: Tx, a: UndoArgs, ids: string[]): Promise<{ later: Map<string, LaterLine[]>; waits: Set<string>; calls: Set<string> }> {
  const waits = new Set<string>()
  const calls = new Set<string>()
  const out = new Map<string, LaterLine[]>()
  const add = (l: LaterLine & { pageId: string }) => {
    const of = out.get(l.pageId) ?? []
    out.set(l.pageId, of)
    of.push(l)
  }
  const rows = (await tx.execute(sql`
    SELECT h.page_id AS "pageId", h.call_id AS "callId", h.undo_of AS "undoOf", h.cells
      FROM (SELECT page_id, max(id) AS top FROM row_changes WHERE call_id = ${a.call}::uuid AND page_id = ANY(${`{${ids.join(',')}}`}::uuid[]) GROUP BY page_id) m
      JOIN row_changes h ON h.page_id = m.page_id AND h.id > m.top AND h.collection_id = ${a.collectionId}::uuid AND h.cells IS NOT NULL
     ORDER BY h.id`)) as unknown as (LaterLine & { pageId: string })[]
  rows.forEach(add)
  for (const w of await waitingLines(tx, a.workspaceId, ids)) {
    // part of the call itself is not stored yet: it would be undone by half
    if (w.callId === a.call) throw historyBehind()
    calls.add(w.callId)
    if (!w.undoOf) waits.add(w.pageId)
    if (w.cells) add(w)
  }
  return { later: out, waits, calls }
}

/** Members among the people the old values name. */
async function livePeople(tx: Tx, workspaceId: string, fields: Map<string, CollectionField>, nets: NetChange[]): Promise<Set<string>> {
  const ids = new Set<string>()
  for (const n of nets) for (const [k, c] of Object.entries(n.cells)) if (fields.get(k)?.type === 'person' && typeof c[0] === 'string' && /^[0-9a-f-]{36}$/i.test(c[0])) ids.add(c[0])
  if (!ids.size) return ids
  const rows = await tx.select({ id: users.id }).from(users).where(sql`${inArray(users.id, [...ids])} AND ${isWorkspaceMember(workspaceId)}`)
  return new Set(rows.map((r) => r.id))
}

/** The cells of a row after a write; null takes a cell out. */
function propsWith(props: Record<string, unknown>, set: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ ...props, ...set }).filter(([, v]) => v !== null))
}

type Back = { value: unknown; link?: { field: CollectionField; oldIds: string[]; newIds: string[] } } | { why: RowUndoSkipReason }

/** The old value as it can be written now (null = empty), checked like PATCH /pages/:id/props checks a new one. */
async function oldValue(tx: Tx, a: UndoArgs, rowId: string, field: CollectionField, cell: RowCells[string], props: Record<string, unknown>, { people, links }: { people: Set<string>; links: Set<string> }, actor: AccessActor): Promise<Back> {
  const old = cell[0]
  switch (field.type) {
    case 'select':
      return old === null || field.options?.some((o) => o.id === old) ? { value: old } : { why: 'value_gone' }
    case 'multiSelect':
      return old === null || (Array.isArray(old) && old.every((v) => field.options?.some((o) => o.id === v))) ? { value: old } : { why: 'value_gone' }
    case 'person':
      return old === null || people.has(String(old)) ? { value: old } : { why: 'value_gone' }
    case 'files': {
      // a file goes with the page it was uploaded to when that is deleted for good
      const left = await filesLeft(tx, a.workspaceId, old)
      if (old !== null && !left.length) return { why: 'value_gone' }
      return { value: left.length ? left : null }
    }
    case 'relation': {
      if (!field.relation?.targetPageId) return { why: 'value_gone' }
      const was = idList(props[field.id])
      let next = await normalizeRelationWrite(tx, field, props[field.id], old, a.user.id)
      if (field.relation.subItems) {
        const wanted = idList(old)
        next = next.filter((x) => wanted.includes(x)).slice(0, 1)
      }
      if (linkIds(old).length && !(seenCell('relation', next, links) as string[]).length) return { why: 'value_gone' }
      if (field.relation.subItems && field.relation.targetPageId === a.collectionId) {
        try {
          await assertNoSubItemCycle(tx, a.collectionId, field, rowId, next[0] ?? null)
        } catch (err) {
          if (err instanceof AppError && err.code === 'SUBITEM_CYCLE') return { why: 'changed' }
          throw err
        }
      }
      if (field.relation.comesAfter && field.relation.targetPageId === a.collectionId) {
        try {
          await assertNoFlowLoop(tx, a.collectionId, field, rowId, next.filter((x) => !was.includes(x)))
        } catch (err) {
          if (err instanceof AppError && err.code === 'FLOW_LOOP') return { why: 'changed' }
          throw err
        }
      }
      // two-way links are mirrored onto the other rows, which must be editable as well
      const touched = field.relation.twoWay ? [...was, ...next].filter((r) => !(was.includes(r) && next.includes(r))) : []
      if ((await lockedRows(tx, touched, actor)).size) return { why: 'locked' }
      return { value: next.length ? next : null, link: { field, oldIds: was, newIds: next } }
    }
    default:
      return { value: old }
  }
}

/** The agent that stood next to a person cell: back only when its connection still is there and its person is in the cell. */
async function oldAgent(tx: Tx, workspaceId: string, rowId: string, cell: RowCells[string] | undefined, now: unknown, person: unknown): Promise<unknown> {
  const wanted = cell ? cell[0] : now
  if (typeof wanted !== 'string' || typeof person !== 'string' || !wanted.toLowerCase().startsWith(person.toLowerCase())) return null
  try {
    const [conn] = await resolveAgentRefs(workspaceId, [wanted], tx, rowId)
    return conn?.ref ?? null
  } catch (err) {
    if (err instanceof AppError) return null
    throw err
  }
}
