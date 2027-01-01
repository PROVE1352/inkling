import { assertWorkspaceGrowth, assertWorkspaceRoom, jsonBytes } from '../quota/room'
import { assertPlacement, lockRows, lockTree } from '../pageTree'
import type { Tx } from '../pageTree'
import { actorFor, assertAllEditable, assertPageEditable } from '../editLock'
import { gateWrite } from '../aclVersion'
import type { AclState } from '../aclVersion'
import { assertAgentAllowed } from '../agentAccess'
/**
 * Collection extension routes (registered from registerCollectionRoutes):
 *   GET   /pages/:id/collection/row-options   relation picker (visible rows, title search)
 *   GET   /pages/:id/collection/covers        gallery "first image" covers (one query)
 *   POST  /pages/:id/collection/rows/batch    batch insert (import / paste) — one transaction
 *   PATCH /pages/:id/collection/rows/batch    batch merge of props/title (paste) — one statement
 *   /pages/:id/collection/sheet-sync*         Google Sheets read sync — experimental `sheets-sync`
 *   GET   /pages/:id/collection/query, GET /pages/:id/row   agent reads (./collectionQuery.ts)
 *   /pages/:id/collection/row-templates, /pages/:id/collection/rows   row templates (./rowTemplates.ts)
 */
import { and, asc, count, eq, ilike, inArray, isNull, max, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  batchCreateRowsSchema,
  batchUpdateRowsSchema,
  COLLECTION_MAX_ROWS,
  isReadOnlyFieldType,
  wasPropKey,
} from '@inkling/shared'
import type { CollectionField, RowOptionsDTO, WorkspaceRole } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db, writeTx } from '../db/index'
import { collections, files, pages } from '../db/schema'
import { badRequest, forbidden } from '../errors'
import { agentChangeRefused, agentPolicyOf } from '../autoAccept'
import { isExperimentalEnabled } from '../features'
import { idParam, requireMembershipAcl } from '../helpers'
import { pageColumns, toRowDTO, visibleTo } from '../pageDto'
import { enqueueAssignments, newAssignees, taskAssignments } from '../notify/producers'
import { outboxCommitted } from '../outbox'
import { changedPropKeys, propsEventText, recordPageEvents } from '../context/changeLog'
import type { PageEvent } from '../context/changeLog'
import { actorOf } from '../context/attribution'
import type { OutboxTopic } from '../outbox'
import { escapeLike } from '../util'
import { requireCollectionPage } from './collections'
import { nonMemberPersonIds } from '../collectionRelations'
import { writingRows } from '../rowClaims'
import { connectionKey } from '../leases'
import { tasksClosed } from '../taskEnds'
import { assertMayStart, sayWhatCanStart, startsRow } from '../taskOrder'
import { rowCells } from '../rowHistory/record'
import { registerSheetSyncRoutes } from './sheetSync'
import { autoSourceColumns, fillAuto } from '../collectionQuery/autoValues'
import { serveProps } from '../collectionQuery/servedProps'
import { registerCollectionQueryRoutes } from './collectionQuery'
import { registerRowTemplateRoutes } from './rowTemplates'
import { checkFilesWrites } from '../filesField'

/** Batch bodies can be large (1000 rows × many columns). */
const BATCH_BODY_LIMIT = 16 * 1024 * 1024
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

async function loadFields(pageId: string): Promise<CollectionField[]> {
  const row = (
    await db
      .select({ fields: collections.fields })
      .from(collections)
      .where(eq(collections.pageId, pageId))
      .limit(1)
  )[0]
  return (row?.fields ?? []) as CollectionField[]
}

/**
 * Type-check batch prop values against the field definitions. Unknown keys, computed (rollup)
 * and relation keys are dropped (relations need per-row validation — use PATCH /pages/:id/props).
 * Files too: a new row has none, and an update of rows checks them against the row (docs/adr/2952-*).
 * Returns the keys to set and the keys to delete (null values).
 */
export function sanitizeBatchProps(
  fields: Map<string, CollectionField>,
  props: Record<string, unknown> | undefined,
): { set: Record<string, unknown>; del: string[] } {
  const set: Record<string, unknown> = {}
  const del: string[] = []
  if (!props) return { set, del }
  for (const [key, value] of Object.entries(props)) {
    const f = fields.get(key)
    if (!f || f.type === 'rollup' || f.type === 'relation' || f.type === 'formula') continue
    if (value === null) {
      del.push(key)
      continue
    }
    switch (f.type) {
      case 'text':
      case 'url':
      case 'email':
      case 'phone':
        if (typeof value === 'string') set[key] = value.slice(0, 10_000)
        break
      // automatic values (createdTime … uniqueId, docs/adr/2140-*) have no case: never written
      case 'number':
        if (typeof value === 'number' && Number.isFinite(value)) set[key] = value
        break
      case 'checkbox':
        if (typeof value === 'boolean') set[key] = value
        break
      case 'date':
        if (typeof value === 'string' && DATE_RE.test(value)) set[key] = value
        break
      case 'select':
        if (typeof value === 'string' && f.options?.some((o) => o.id === value)) set[key] = value
        break
      case 'multiSelect':
        if (Array.isArray(value)) {
          const ok = value.filter(
            (v): v is string => typeof v === 'string' && !!f.options?.some((o) => o.id === v),
          )
          set[key] = [...new Set(ok)]
        }
        break
      case 'person':
        if (typeof value === 'string' && UUID_RE.test(value)) set[key] = value
        break
    }
  }
  return { set, del }
}

/**
 * Cells that `was` may ask about: every reader of the row sees these values as they are stored. A relation may name
 * pages the caller cannot see, votes may be cast without names, and the rest is computed.
 */
const comparable = (f: CollectionField | undefined): boolean => !!f && f.type !== 'relation' && !isReadOnlyFieldType(f.type)

export async function registerCollectionExtRoutes(app: FastifyInstance): Promise<void> {
  // agent-oriented reads: SQL filter/sort/keyset over rows, single row + version (docs/adr/0934-*)
  await registerCollectionQueryRoutes(app)
  // row templates + single-row create (docs/adr/1180-*)
  await registerRowTemplateRoutes(app)

  // ---- relation picker options ----
  const optionsQuery = z.object({
    q: z.string().max(200).optional(),
    // rows with exactly one of these titles (case ignored), for writes that name rows by title
    title: z.union([z.string().max(300), z.array(z.string().max(300)).max(200)]).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  app.get('/pages/:id/collection/row-options', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    // guests pick among the rows they can see (docs/adr/2146-*): visibleTo is narrowed to their trees
    await requireCollectionPage(id, user.id, { guests: true })
    const { q, title, limit = 50 } = optionsQuery.parse(req.query)
    const conds = [eq(pages.parentId, id), isNull(pages.deletedAt), visibleTo(user.id)]
    if (title !== undefined) {
      const names = sql.join([title].flat().map((t) => sql`lower(${t.trim()}::text)`), sql`, `)
      conds.push(sql`lower(btrim(${pages.title})) IN (${names})`)
      const rows = await db.select({ id: pages.id, title: pages.title, icon: pages.icon, parentId: pages.parentId }).from(pages).where(and(...conds)).orderBy(asc(pages.id)).limit(2_001)
      return { rows: rows.slice(0, 2_000), more: rows.length > 2_000 } satisfies RowOptionsDTO
    }
    if (q && q.trim()) conds.push(ilike(pages.title, `%${escapeLike(q.trim())}%`))
    const rows = await db
      .select({ id: pages.id, title: pages.title, icon: pages.icon, parentId: pages.parentId })
      .from(pages)
      .where(and(...conds))
      .orderBy(asc(pages.sortOrder), asc(pages.createdAt))
      .limit(limit + 1)
    const out: RowOptionsDTO = { rows: rows.slice(0, limit), more: rows.length > limit }
    return out
  })

  // ---- gallery covers: first uploaded image of each visible row (DISTINCT ON, one query) ----
  app.get('/pages/:id/collection/covers', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    await requireCollectionPage(id, user.id, { guests: true })
    const rows = await db
      .selectDistinctOn([files.pageId], { pageId: files.pageId, fileId: files.id })
      .from(files)
      .innerJoin(pages, eq(pages.id, files.pageId))
      .where(
        and(
          eq(pages.parentId, id),
          isNull(pages.deletedAt),
          visibleTo(user.id),
          sql`${files.mime} LIKE 'image/%'`,
        ),
      )
      .orderBy(files.pageId, asc(files.createdAt))
    const covers: Record<string, string> = {}
    for (const r of rows) if (r.pageId) covers[r.pageId] = `/files/${r.fileId}`
    return { covers }
  })

  // ---- batch insert ----
  app.post(
    '/pages/:id/collection/rows/batch',
    { preHandler: requireUser, bodyLimit: BATCH_BODY_LIMIT },
    async (req) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const page = await requireCollectionPage(id, user.id)
      const body = batchCreateRowsSchema.parse(req.body)
      const fieldList = await loadFields(id)
      const fields = new Map(fieldList.map((f) => [f.id, f]))
      const sanitized = body.rows.map((r) => sanitizeBatchProps(fields, r.props).set)
      if ((await nonMemberPersonIds(page.workspaceId, fieldList, sanitized)).length) {
        throw badRequest('Person cells may only reference members of this workspace')
      }

      let queued: OutboxTopic[] = []
      const created = await writeTx(async (tx) => {
        // The workspace tree lock serialises concurrent batch inserts into the same collection
        // (row cap + sortOrder) and keeps rows from landing under a collection that is being
        // trashed at the same moment (docs/adr/0800-*).
        await lockTree(tx, page.workspaceId)
        // Write gate (docs/adr/1071-*), read again at each try after a deadlock (docs/adr/2824-*): who left the workspace, or a
        // connection that was blocked since the checks above, adds nothing. The edit lock is looked at just below.
        const gate = await gateWrite(tx, page.workspaceId, user.id)
        if (!gate.role) throw forbidden()
        await assertAgentAllowed(page.workspaceId, gate.acl.version, tx)
        const chain = await assertPlacement(tx, {
          workspaceId: page.workspaceId,
          parentId: id,
          role: gate.role,
          userId: user.id,
          publicRule: false,
        })
        const [{ n }] = await tx
          .select({ n: count() })
          .from(pages)
          .where(and(eq(pages.parentId, id), isNull(pages.deletedAt)))
        if (n + body.rows.length > COLLECTION_MAX_ROWS) {
          throw badRequest(`A collection can hold at most ${COLLECTION_MAX_ROWS} rows`)
        }
        const [{ maxSort }] = await tx
          .select({ maxSort: max(pages.sortOrder) })
          .from(pages)
          .where(and(eq(pages.workspaceId, page.workspaceId), eq(pages.parentId, id)))
        const base = maxSort ?? 0
        await assertWorkspaceRoom(tx, page.workspaceId, { pages: body.rows.length }) // all rows or none (docs/adr/2505-*)
        const values = body.rows.map((r, i) => ({
          workspaceId: page.workspaceId,
          parentId: id,
          kind: 'doc' as const,
          scope: chain[0].scope,
          title: (r.title ?? '').trim(),
          props: sanitized[i],
          sortOrder: base + 1000 * (i + 1),
          createdBy: user.id,
        }))
        const rows = await tx
          .insert(pages)
          .values(values)
          .returning({ ...pageColumns, props: pages.props, ...autoSourceColumns })
        // New rows created with people in person cells are assignments too (docs/adr/1000-*); the
        // events commit with the rows (docs/adr/1150-*).
        queued = await enqueueAssignments(
          tx,
          rows.flatMap((r) =>
            taskAssignments({ workspaceId: page.workspaceId, rowId: r.id, actorId: user.id, via: user.via ?? null, changes: newAssignees(fieldList, {}, (r.props ?? {}) as Record<string, unknown>) }),
          ),
        )
        // Change feed (docs/adr/1650-*): the new rows are logged as added with them.
        // a pasted or imported batch starts no database automation (docs/adr/2240-*)
        await recordPageEvents(rows.map((r) => ({ pageId: r.id, kind: 'page_added' as const, noAuto: true })), actorOf(user), tx)
        queued = [...queued, 'change']
        return rows
      })
      outboxCommitted(queued)
      const dtos = created.map((r) => toRowDTO(r, { ...((r.props ?? {}) as Record<string, unknown>) }))
      // automatic values of the new rows (docs/adr/2140-*), as GET /collection serves them
      await fillAuto(fieldList, dtos, created, 'new')
      return { rows: dtos }
    },
  )

  // ---- batch merge update (single UPDATE … FROM jsonb_to_recordset) ----
  app.patch(
    '/pages/:id/collection/rows/batch',
    { preHandler: requireUser, bodyLimit: BATCH_BODY_LIMIT },
    async (req) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const page = await requireCollectionPage(id, user.id)
      const { role, acl } = await requireMembershipAcl(page.workspaceId, user.id)
      const body = batchUpdateRowsSchema.parse(req.body)
      // A row may carry a lock of its own. Rows the caller does not see are left alone below, and not spoken of (docs/adr/3012-*).
      const mayEdit = async (as: { role: WorkspaceRole; acl: AclState; exec?: Tx }) => {
        await assertPageEditable(id, user.id, as)
        const exec = as.exec ?? db
        const rows = await exec.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, body.rows.map((r) => r.id)), eq(pages.parentId, id), visibleTo(user.id)))
        await assertAllEditable(exec, rows.map((r) => r.id), actorFor(user.id, as.role))
      }
      await mayEdit({ role, acl })
      const assertPolicy = async (exec?: Tx) => {
        const refused = agentChangeRefused(await agentPolicyOf(page, exec), 'changing the cells of existing rows') // docs/adr/2610-*
        if (refused) throw refused
      }
      await assertPolicy()
      // Write gate (docs/adr/1071-*), before any row is locked: what changed since the checks above is checked again, at each
      // try after a deadlock too (docs/adr/2824-*); a change that starts now waits for this write.
      const gated = async (tx: Tx) => {
        const gate = await gateWrite(tx, page.workspaceId, user.id)
        if (gate.acl.version !== acl.version || gate.role !== role) {
          if (!gate.role) throw forbidden()
          await assertAgentAllowed(page.workspaceId, gate.acl.version, tx)
          await mayEdit({ role: gate.role, acl: gate.acl, exec: tx })
        }
        await assertPolicy(tx) // a policy has no version of its own
        await lockRows(tx, page.workspaceId, payload.map((p) => p.id))
        await writingRows(tx, user, payload.map((p) => p.id), id) // rows another agent has claimed (docs/adr/3080-*)
        // an agent does not start what waits for something (docs/adr/3173-*)
        const starts = connectionKey(user) ? payload.filter((p) => startsRow(fieldList, id, {}, p.set)) : []
        if (starts.length) {
          const now = await tx.select({ id: pages.id, n: pages.rowNumber, props: pages.props }).from(pages).where(and(inArray(pages.id, starts.map((p) => p.id)), eq(pages.parentId, id), isNull(pages.deletedAt), visibleTo(user.id)))
          for (const r of now) {
            const had = (r.props ?? {}) as Record<string, unknown>
            const will = { ...had, ...starts.find((p) => p.id === r.id)!.set }
            if (startsRow(fieldList, id, had, will)) await assertMayStart(tx, user, { collectionId: id, fields: fieldList }, r, will)
          }
        }
      }
      await assertWorkspaceGrowth(db, page.workspaceId, jsonBytes(body.rows)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)
      const fieldList = await loadFields(id)
      const fields = new Map(fieldList.map((f) => [f.id, f]))
      const payload = body.rows.map((r) => {
        const { set, del } = sanitizeBatchProps(fields, r.props)
        del.push(...Object.keys(r.props ?? {}).map(wasPropKey)) // docs/adr/2731-*
        return { id: r.id, set, del, title: r.title === undefined ? null : r.title.trim(), was: r.was, asked: Object.keys(r.props ?? {}).filter((k) => comparable(fields.get(k))) }
      })
      if ((await nonMemberPersonIds(page.workspaceId, fieldList, payload.map((p) => p.set))).length) {
        throw badRequest('Person cells may only reference members of this workspace')
      }
      // Files (docs/adr/2952-*): a list is checked as in PATCH /pages/:id/props; anything else fits no files cell and is left out.
      const fileCells = body.rows.flatMap((r, i) => fieldList.flatMap((f) => (f.type === 'files' && Array.isArray(r.props?.[f.id]) ? [{ i, id: r.id, f, value: r.props![f.id] }] : [])))
      if (fileCells.length) {
        const had = new Map(
          (
            await db
              .select({ id: pages.id, props: pages.props })
              .from(pages)
              .where(and(inArray(pages.id, [...new Set(fileCells.map((c) => c.id))]), eq(pages.parentId, id), isNull(pages.deletedAt), visibleTo(user.id)))
          ).map((r) => [r.id, r.props as Record<string, unknown> | null]),
        )
        const checked = await checkFilesWrites(db, { workspaceId: page.workspaceId, userId: user.id, role }, fileCells.map((c) => ({ field: c.f, value: c.value, had: had.get(c.id) })))
        fileCells.forEach((c, k) => {
          if (checked[k].length) payload[c.i].set[c.f.id] = checked[k]
          else payload[c.i].del.push(c.f.id)
        })
      }
      // `was` (docs/adr/2834-*): the rows are locked, and what no longer holds that value is taken out of the write.
      const conditional = payload.some((p) => p.was)
      const found = new Map<string, { id: string; title: string; props: Record<string, unknown> | null }>()
      const sent = payload.map((p) => ({ set: { ...p.set }, del: [...p.del], title: p.title }))
      const keepNewer = async (tx: Pick<typeof db, 'execute'>) => {
        if (!conditional) return
        // A try after a deadlock starts from what was sent: a cell the try before took out may hold `was` now (docs/adr/2824-*).
        found.clear()
        payload.forEach((p, i) => Object.assign(p, { set: { ...sent[i].set }, del: [...sent[i].del], title: sent[i].title }))
        const now = (await tx.execute(sql`
          SELECT id, title, props FROM pages
           WHERE id = ANY(${`{${payload.map((p) => p.id).join(',')}}`}::uuid[]) AND parent_id = ${id} AND deleted_at IS NULL AND ${visibleTo(user.id)}
           ORDER BY id FOR NO KEY UPDATE
        `)) as unknown as { id: string; title: string; props: Record<string, unknown> | null }[]
        for (const r of now) found.set(r.id, r)
        for (const p of payload) {
          const row = found.get(p.id)
          if (!p.was || !row) continue
          const newer = p.asked.filter((k) => !isDeepStrictEqual(row.props?.[k] ?? null, p.was?.props?.[k] ?? null))
          for (const k of newer) delete p.set[k]
          p.del = p.del.filter((k) => !newer.some((n) => k === n || k === wasPropKey(n)))
          if (p.title !== null && p.was.title !== undefined && row.title !== p.was.title) p.title = null
        }
      }
      const writes = (p: (typeof payload)[number]) => p.title !== null || p.del.length > 0 || Object.keys(p.set).length > 0
      const json = () => JSON.stringify(payload.filter((p) => !p.was || writes(p)).map(({ was: _was, asked: _asked, ...p }) => p))
      // The rows as they were before a conditional write: what is not `was` there was left alone. Only cells the
      // caller wrote to and may read as they are stored, filtered like every other answer (docs/adr/2905-*).
      const answer = (updated: number) => {
        if (!conditional) return { updated }
        const rows = payload.flatMap((p) => {
          const r = p.was && found.get(p.id)
          return r ? [{ id: r.id, title: r.title, props: Object.fromEntries(p.asked.map((k): [string, unknown] => [k, r.props?.[k] ?? null])) }] : []
        })
        serveProps(fieldList, rows, page.role)
        return { updated, rows }
      }
      const personTouched = fieldList.some((f) => f.type === 'person' && payload.some((p) => f.id in p.set))
      // The old title and props come along for the change feed's rename and property events (docs/adr/1650-*), the row
      // history (docs/adr/2820-*) and assignments. The rows are LOCKED before they are read, in id order as in every
      // write of several rows: read without the lock, "old" is from before another write that this one waited for, and that
      // person's cells would stand in this call's history and be taken back with it. A statement of its own: with the
      // lock inside the UPDATE, a paste came to wait for a row it had locked itself, behind a write that waited for the paste
      // (docs/adr/2824-*). IS NOT DISTINCT FROM: with `=` the planner takes the index on parent_id and walks the whole database
      // for each row.
      const update = (exec: Pick<typeof db, 'execute'>) =>
        exec.execute(sql`
          UPDATE pages SET
            props = (pages.props || x.set) - x.del,
            title = COALESCE(x.title, pages.title),
            updated_at = now()
          FROM (SELECT r.id, r.set, r.del, r.title, p0.title AS old_title, p0.props AS old_props
                  FROM jsonb_to_recordset(${json()}::jsonb) AS r(id uuid, set jsonb, del text[], title text)
                  JOIN pages p0 ON p0.id = r.id AND p0.parent_id IS NOT DISTINCT FROM ${id}) AS x
          WHERE pages.id = x.id
            AND pages.parent_id IS NOT DISTINCT FROM ${id}
            AND pages.deleted_at IS NULL
            AND ${visibleTo(user.id)}
          RETURNING pages.id, x.old_title AS "oldTitle", pages.title, x.old_props AS "oldProps", pages.props
        `) as unknown as Promise<{ id: string; oldTitle: string; title: string; oldProps: Record<string, unknown> | null; props: Record<string, unknown> | null }[]>
      const touchedOf = new Map<string, Set<string>>()
      for (const p of payload) touchedOf.set(p.id, new Set([...(touchedOf.get(p.id) ?? []), ...Object.keys(p.set), ...p.del]))
      const events = (rows: Awaited<ReturnType<typeof update>>): PageEvent[] =>
        rows.flatMap((r) => {
          const out: PageEvent[] = []
          if (r.oldTitle !== r.title) out.push({ pageId: r.id, kind: 'page_renamed', before: r.oldTitle, after: r.title })
          const touched = touchedOf.get(r.id) ?? new Set()
          const keys = changedPropKeys(r.oldProps ?? {}, r.props ?? {}).filter((k) => touched.has(k))
          if (keys.length) out.push({ pageId: r.id, kind: 'page_props', after: propsEventText(fieldList, keys), keys, cells: rowCells(fieldList, r.oldProps ?? {}, r.props ?? {}, touched) })
          return out
        })
      // how a task ended goes to who asked for it and to those next to it (docs/adr/3220-*)
      const closed = (tx: Tx, rows: Awaited<ReturnType<typeof update>>) =>
        tasksClosed(tx, user, { id, workspaceId: page.workspaceId, fields: fieldList }, rows.map((r) => ({ id: r.id, before: r.oldProps ?? {}, after: r.props ?? {} })))
      if (!personTouched) {
        // The events commit with the update (docs/adr/1150-*).
        let logged = false
        let told = false
        const n = await sayWhatCanStart(() => writeTx(async (tx) => {
          await gated(tx)
          await keepNewer(tx)
          const rows = await update(tx)
          const ev = events(rows)
          if (ev.length) await recordPageEvents(ev, actorOf(user), tx)
          logged = ev.length > 0
          told = await closed(tx, rows)
          return rows.length
        }))
        if (logged) outboxCommitted(told ? ['change', 'notify'] : ['change'])
        return answer(n)
      }
      // Assignments commit with the update (docs/adr/1150-*).
      let queued: OutboxTopic[] = []
      const updated = await sayWhatCanStart(() => writeTx(async (tx) => {
        queued = []
        await gated(tx)
        await keepNewer(tx)
        const rows = await update(tx)
        const ev = events(rows)
        if (ev.length) {
          await recordPageEvents(ev, actorOf(user), tx)
          queued = ['change']
        }
        // Who stood there when the rows were locked (docs/adr/1000-*): somebody that another write had just assigned is not told twice.
        const prevById = new Map(rows.map((r) => [r.id, r.oldProps ?? {}]))
        const done = new Set(rows.map((r) => r.id))
        queued = [
          ...queued,
          ...(await enqueueAssignments(
          tx,
          payload
            .filter((p) => done.has(p.id))
            .flatMap((p) =>
              taskAssignments({ workspaceId: page.workspaceId, rowId: p.id, actorId: user.id, via: user.via ?? null, changes: newAssignees(fieldList, prevById.get(p.id) ?? {}, p.set) }),
            ),
          )),
          ...((await closed(tx, rows)) ? (['notify'] as const) : []),
        ]
        return rows
      }))
      outboxCommitted(queued)
      return answer(updated.length)
    },
  )

  // ---- Google Sheets read sync (experimental) ----
  if (isExperimentalEnabled('sheets-sync')) {
    await registerSheetSyncRoutes(app)
  }
}
