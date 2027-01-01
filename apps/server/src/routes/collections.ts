import { createHash } from 'node:crypto'
import { aiCacheKey, aiViewerKey } from '../aiScope'
import { actorFor, assertAllEditable, assertPageEditable } from '../editLock'
import { and, asc, eq, isNull, max, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  createViewSchema,
  updateFieldsSchema,
  updatePropsSchema,
  updateViewSchema,
} from '@inkling/shared'
import type {
  AutoSource,
  CollectionDTO,
  CollectionField,
  CollectionViewDTO,
  FieldTypeChangeDTO,
  RowDTO,
  RowRefDTO,
  ViewConfig,
  ViewType,
  WorkspaceAccessRole,
} from '@inkling/shared'
import { isAutoFieldType, patchViewConfig, subItemsField, VIA_PROP_PREFIX, viewConfigSchema, VOTED_PROP_PREFIX, VOTERS_PROP_PREFIX, WAS_PROP_PREFIX, wasPropKey } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import type { AuthUser } from '../auth'
import {
  applyFieldsUpdate,
  FieldConfigError,
  idList,
  lockFieldTargets,
  normalizeRelationWrite,
  resolveRelations,
  syncPairedLinks,
} from '../collectionRelations'
import { db, retryOnDeadlock, writeTx } from '../db/index'
import { ifNoneMatch } from '../httpCache'
import { voteEpoch, workspaceVersion } from '../versions'
import { collectionViews, collections, pages } from '../db/schema'
import { AppError, badRequest, forbidden, notFound } from '../errors'
import { rowVersionSql } from '../collectionQuery/compile'
import { actorOf, withEditActor } from '../context/attribution'
import { z } from 'zod'
import { idParam, requireMembership, requireMembershipAcl } from '../helpers'
import { gateWrite } from '../aclVersion'
import { assertAgentAllowed, currentConnectionKey } from '../agentAccess'
import { agentChangeRefused, agentPolicyOf } from '../autoAccept'
import { fieldsVersion, takenAway } from '../collectionFields'
import { fromBodySchema, resolveSources, staleSources, storeBasis } from '../basis'
import { chargePage } from '../requestLimit'
import { inOneCall, rowCells } from '../rowHistory/record'
import { registerBasisRoutes } from './basis'
import { registerRowHistoryRoutes } from './rowHistory'
import { convertCells, placeOf, registerFieldCheckRoute } from '../fieldConvert'
import { mergeFields } from '../fieldsMerge'
import { requestLocale } from '../i18n'
import { findVisiblePage, pageColumns, toRowDTO, visibleTo } from '../pageDto'
import { guestCacheKey, memberOrGuestSql } from '../pageGrants'
import { enqueueAssignments, newAssignees, taskAssignments } from '../notify/producers'
import { outboxCommitted } from '../outbox'
import type { OutboxTopic } from '../outbox'
import { changedPropKeys, propsEventText, recordPageEvents } from '../context/changeLog'
import type { PageRow } from '../pageDto'
import { registerCollectionExtRoutes } from './collectionsExt'
import { assertFormAsksKnown, assertFormAsksNoMore, assertPropertiesAskNoMore, assertFormDeadlineChange, registerFormRoutes } from './forms'
import { registerAutomationRoutes } from './automations'
import { nonMemberPersonIds } from '../collectionRelations'
import { lockRows } from '../pageTree'
import { connectionKey } from '../leases'
import { normalizeAgentProps } from '../teamAgents'
import { autoSourceColumns, fillAuto } from '../collectionQuery/autoValues'
import { assertNoFlowLoop, assertNoSubItemCycle, assertOrderHasNoLoop } from '../collectionQuery/rowFields'
import { assertHiddenPairsStay, fieldsForAi, guestPeopleNames, hideParent, redactHiddenTargets, redactViews, restoreHiddenTargets, restoreViewFilters, viewsForAi } from '../collectionQuery/guestView'
import { definedConfig, keepUnseen, serveProps } from '../collectionQuery/servedProps'
import { sinceAnswer } from '../collectionDelta'
import { rowsMark, rowsRead } from '../liveRows'
import { assertWorkspaceGrowth, jsonBytes } from '../quota/room'
import { recentEditsMark, rowClaimsMark, rowClaimsShown, rowEditsShown, writingRows } from '../rowClaims'
import { tasksClosed } from '../taskEnds'
import { assertMayStart, sayWhatCanStart, startsRow } from '../taskOrder'
import { openQuestionCounts, openQuestionsMark } from '../questions'
import { versionArg } from '../versionArg'
import { registerVoteRoutes, settleHiddenVotes, watchVotes } from '../votes'
import { assertMayWriteFiles, checkFilesWrites } from '../filesField'

/** Keys the server puts next to a cell: never taken from a write. */
const SERVED_ONLY = [VIA_PROP_PREFIX, WAS_PROP_PREFIX, VOTED_PROP_PREFIX, VOTERS_PROP_PREFIX]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Optional optimistic-concurrency check for PATCH /pages/:id/props (docs/adr/0934-*): the row
 * version from GET /pages/:id/collection/query or GET /pages/:id/row; for PUT …/collection/fields the
 * `fieldsVersion` of GET /pages/:id/collection (docs/adr/2613-*). Parsed separately so the
 * shared updatePropsSchema (and the web app, which never sends it) stays unchanged.
 */
const baseVersionSchema = z.object({ baseVersion: z.string().min(1).max(64).optional().transform(versionArg) })
/** PUT …/collection/fields: the list the editor started from (docs/adr/2720-*). */
const baseFieldsSchema = z.object({ baseFields: updateFieldsSchema.shape.fields.optional() })
/** Twice the default: the body holds the list twice. */
const FIELDS_BODY_LIMIT = 2 * 1024 * 1024

interface ViewRow {
  id: string
  name: string
  type: ViewType
  config: unknown
  sortOrder: number
}

function toViewDTO(row: ViewRow): CollectionViewDTO {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: (row.config ?? {}) as ViewConfig,
    sortOrder: row.sortOrder,
  }
}

const viewColumns = {
  id: collectionViews.id,
  name: collectionViews.name,
  type: collectionViews.type,
  config: collectionViews.config,
  sortOrder: collectionViews.sortOrder,
} as const

/** A collection definition (fields + views) as it is stored; `viewsFor` before the views are sent. */
export async function loadCollectionDTO(pageId: string): Promise<CollectionDTO> {
  const col = (
    await db
      .select({ fields: collections.fields })
      .from(collections)
      .where(eq(collections.pageId, pageId))
      .limit(1)
  )[0]
  const views = await db
    .select(viewColumns)
    .from(collectionViews)
    .where(eq(collectionViews.pageId, pageId))
    .orderBy(asc(collectionViews.sortOrder), asc(collectionViews.createdAt))
  return {
    pageId,
    fields: (col?.fields ?? []) as CollectionField[],
    views: views.map(toViewDTO),
  }
}

/**
 * Page lookup → membership → collection kind check (shared guard). `guests: true` lets a page guest
 * in (docs/adr/2146-*): findVisiblePage is already narrowed to the trees shared with them, so a
 * collection outside those trees is a 404 as for anyone else.
 */
export async function requireCollectionPage(pageId: string, userId: string, opts?: { guests: true }): Promise<PageRow & { role: WorkspaceAccessRole }> {
  const page = await findVisiblePage(pageId, userId)
  if (!page) throw notFound()
  const role = opts?.guests ? await requireMembership(page.workspaceId, userId, { guests: true }) : await requireMembership(page.workspaceId, userId)
  if (page.kind !== 'collection') throw badRequest('Not a collection page')
  return { ...page, role }
}

/**
 * Rows of one collection as a viewer gets them, for the whole collection and for one row alike
 * (GET /pages/:id/collection, GET /pages/:id/row?raw=1): automatic values, relation cells reduced to
 * visible links, rollups, formulas, and the guest rules.
 */
export async function rowsForViewer(
  /** the database */
  page: { id: string; workspaceId: string; role: WorkspaceAccessRole },
  fields: CollectionField[],
  rows: (Parameters<typeof toRowDTO>[0] & AutoSource & { props: unknown })[],
  user: AuthUser,
): Promise<{ fields: CollectionField[]; rows: RowDTO[]; refs: Record<string, RowRefDTO>; people?: Record<string, string> }> {
  const userId = user.id
  // relation cells → visible links only; rollups computed set-wise (no per-row queries).
  // Automatic values first (docs/adr/2140-*): formulas may read them.
  const dtos = rows.map((r) => toRowDTO(r, { ...((r.props ?? {}) as Record<string, unknown>) }))
  // a guest sees the counts of a vote and nothing else (docs/adr/2901-*)
  await fillAuto(fields, dtos, rows, { in: page.id, ...(page.role === 'guest' ? {} : { viewer: userId, membersOf: page.workspaceId }) })
  const { refs } = await resolveRelations(page.workspaceId, fields, dtos, userId)
  // questions of agents about these rows (docs/adr/3074-*)
  const ids = dtos.map((d) => d.id)
  const [asked, claims, edits] = await Promise.all([openQuestionCounts(ids), rowClaimsShown(ids, user, page.role), rowEditsShown(ids, user, page.role)])
  for (const d of dtos) {
    if (asked.has(d.id)) d.openQuestions = asked.get(d.id)
    const claim = claims.get(d.id)
    if (claim) d.claim = claim
    const edit = edits.get(d.id)
    if (edit) d.agentEdit = edit
  }
  // last: without the values nobody sees on the screen, for a guest and for a connection (docs/adr/2905-*)
  serveProps(fields, dtos, page.role)

  // A guest cannot read the member list (docs/adr/2146-*): the names of the people in the person
  // cells of these rows come with them, members only, names only.
  if (page.role === 'guest') {
    const people = await guestPeopleNames(page.workspaceId, fields, dtos, userId)
    return { fields: await redactHiddenTargets(fields, userId), rows: dtos, refs, people }
  }
  return { fields: await fieldsForAi(fields, userId), rows: dtos, refs }
}

/** The views as this reader gets them: a filter names no page they do not see; a guest and a connection also without what else is not theirs. */
async function viewsFor(role: WorkspaceAccessRole, views: CollectionViewDTO[], fields: CollectionField[], rows: RowDTO[], userId: string): Promise<CollectionViewDTO[]> {
  if (role === 'guest') return redactViews(views, fields, rows)
  if (currentConnectionKey() === null) return viewsForAi(views, userId)
  return viewsForAi(views.map((v) => ({ ...v, config: definedConfig(v.config, fields) })), userId)
}

/** View id → the view and its page, or null (→ 404) */
async function findView(id: string): Promise<{ id: string; pageId: string; type: string; config: unknown } | null> {
  const rows = await db
    .select({ id: collectionViews.id, pageId: collectionViews.pageId, type: collectionViews.type, config: collectionViews.config })
    .from(collectionViews)
    .where(eq(collectionViews.id, id))
    .limit(1)
  return rows[0] ?? null
}

export async function collectionEtag(
  workspaceId: string,
  pageId: string,
  userId: string,
  rowsParam: string,
): Promise<string> {
  const votes = voteEpoch(pageId)
  const told = rowsMark(pageId, userId)
  const [questions, claims, edits, ws, views] = await Promise.all([
    openQuestionsMark(pageId, userId),
    rowClaimsMark(pageId, userId),
    recentEditsMark(pageId, userId),
    workspaceVersion(workspaceId),
    db.execute(sql`
      SELECT coalesce(md5(string_agg(
        id::text || '|' || name || '|' || type || '|' || sort_order::text || '|' || config::text,
        ',' ORDER BY id)), '') AS v
      FROM collection_views WHERE page_id = ${pageId}
    `) as unknown as Promise<{ v: string }[]>,
  ])
  const h = createHash('sha1')
    // what is shared with a guest decides which links they see, and changes without any page changing
    .update(`${userId}|${aiCacheKey(userId)}|${pageId}|${rowsParam}|${ws}|${views[0]?.v ?? ''}|${votes}|${questions}|${claims}|${edits}|${guestCacheKey(userId)}${told ? `|${told}` : ''}`)
    .digest('base64url')
  return `W/"col-${h}"`
}

export async function registerCollectionRoutes(app: FastifyInstance): Promise<void> {
  // relations/rollups helpers, batch rows, covers, sheets sync (experimental) — collectionsExt.ts
  await registerCollectionExtRoutes(app)
  // what a change of the properties would do to the cells (docs/adr/2730-*)
  registerFieldCheckRoute(app)
  // form views: public links and public answers (docs/adr/1820-*)
  await registerFormRoutes(app)
  // database automations and the server side of button blocks (docs/adr/2240-*, 2244-*)
  await registerAutomationRoutes(app)
  // what was done to rows, and undoing it (docs/adr/2820-*)
  registerRowHistoryRoutes(app)
  registerBasisRoutes(app)
  // a person's own vote on a row (docs/adr/2900-*)
  registerVoteRoutes(app)

  // Collection definition + rows
  app.get('/pages/:id/collection', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const page = await requireCollectionPage(id, user.id, { guests: true })

    // Conditional GET (docs/adr/0752-*): the response is a pure function of the viewer, the
    // workspace's pages/collections (rows, relation targets and rollup sources live in the same
    // workspace) and this collection's views. The web app polls this every 15 s; when nothing
    // changed we answer 304 before loading/serialising up to 10k rows (~4.4 MB).
    const rowsParam = (req.query as { rows?: string } | undefined)?.rows === '0' ? '0' : '1'
    // a member's screen hears of changes from here on (docs/adr/3183-*)
    const told = page.role !== 'guest' && rowsParam === '1' && currentConnectionKey() === null
    const began = performance.now()
    if (told) rowsRead(id, user.id)
    const etag = await collectionEtag(page.workspaceId, id, user.id, rowsParam)
    reply.header('Cache-Control', 'private, no-cache')
    reply.header('ETag', etag)
    if (ifNoneMatch(req.headers['if-none-match'], etag)) {
      watchVotes(id, user.id, null)
      return reply.code(304).send()
    }

    const collection = await loadCollectionDTO(id)
    // for PUT …/collection/fields with baseVersion (docs/adr/2613-*); guests do not edit properties
    const version = page.role === 'guest' ? {} : { fieldsVersion: fieldsVersion(collection.fields) }
    // ?rows=0 → definition only (field pickers for relation/rollup targets)
    if ((req.query as { rows?: string } | undefined)?.rows === '0') {
      const fields = page.role === 'guest' ? await redactHiddenTargets(collection.fields, user.id) : await fieldsForAi(collection.fields, user.id)
      const views = await viewsFor(page.role, collection.views, fields, [], user.id)
      return { collection: { ...collection, fields, views }, rows: [], refs: {}, ...version }
    }
    // Collection access is already guarded. Rows (children) inherit the parent's scope, but apply
    // visibleTo once more defensively so nobody else's private rows leak.
    const rows = await db
      .select({ ...pageColumns, props: pages.props, ...autoSourceColumns })
      .from(pages)
      .where(and(eq(pages.parentId, id), isNull(pages.deletedAt), visibleTo(user.id)))
      .orderBy(asc(pages.sortOrder), asc(pages.createdAt))

    watchVotes(id, user.id, collection.fields, Date.now(), rows.length)
    const { fields, ...seen } = await rowsForViewer(page, collection.fields, rows, user)
    const views = await viewsFor(page.role, collection.views, fields, seen.rows, user.id)
    const body = { collection: { ...collection, fields, views }, ...seen, ...version }
    // ?since=<rev of the answer the screen has, or 0>: only what changed (docs/adr/3118-*). Without it, as ever.
    const { since } = z.object({ since: z.string().max(64).optional() }).parse(req.query)
    const answer = since === undefined ? body : sinceAnswer(`${user.id}|${page.role}|${aiViewerKey(user.id)}|${guestCacheKey(user.id)}|${id}`, since, body)
    if (told) rowsRead(id, user.id, performance.now() - began)
    return answer
  })

  // Replace all fields
  app.put('/pages/:id/collection/fields', { preHandler: requireUser, bodyLimit: FIELDS_BODY_LIMIT }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const page = await requireCollectionPage(id, user.id)
    const { role, acl } = await requireMembershipAcl(page.workspaceId, user.id)
    await assertPageEditable(id, user.id, { role, acl })

    const body = updateFieldsSchema.parse(req.body)
    const { baseVersion } = baseVersionSchema.parse(req.body)
    const { baseFields } = baseFieldsSchema.parse(req.body)
    // an agent where edits wait for a person: adding is open, taking away is not (docs/adr/2610-*)
    const policy = await agentPolicyOf(page)
    await assertWorkspaceGrowth(db, page.workspaceId, jsonBytes(body.fields)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)

    // relation/rollup validation + two-way pairing run in one transaction with the write; every
    // collection the update may touch (this one + old/new relation targets) is locked up front.
    const at = placeOf(page, user.id, (await requestLocale(req, user.id)) === 'ko')
    let changes: FieldTypeChangeDTO[] = []
    try {
      await retryOnDeadlock(() =>
        db.transaction(async (tx) => {
          // Write gate (docs/adr/1071-*, 1523-*): a lock, block or role change that committed since the
          // check above is re-checked here, before any row lock; one that starts now waits for this write.
          const gate = await gateWrite(tx, page.workspaceId, user.id)
          if (gate.acl.version !== acl.version || gate.role !== role) {
            if (!gate.role) throw forbidden()
            await assertAgentAllowed(page.workspaceId, gate.acl.version, tx)
            await assertPageEditable(id, user.id, { role: gate.role, acl: gate.acl, exec: tx })
          }
          const [pre] = (await tx.execute(
            sql`SELECT fields FROM collections WHERE page_id = ${id}`,
          )) as unknown as { fields: unknown }[]
          const incoming = await restoreHiddenTargets((pre?.fields ?? []) as CollectionField[], body.fields as CollectionField[], user.id, tx)
          const locked = await lockFieldTargets(tx, id, (pre?.fields ?? []) as CollectionField[], incoming)
          const oldFields = (locked.find((r) => r.pageId === id)?.fields ?? []) as CollectionField[]
          // the whole list is replaced: a caller that read an older one must not undo what came since (docs/adr/2613-*)
          const currentVersion = fieldsVersion(oldFields)
          let input = incoming
          if (baseFields && baseVersion !== currentVersion) {
            // what the editor changed, on top of what is stored now (docs/adr/2720-*)
            const base = await restoreHiddenTargets((pre?.fields ?? []) as CollectionField[], baseFields as CollectionField[], user.id, tx)
            const merged = mergeFields(base, input, oldFields)
            if ('conflicts' in merged) {
              // `current` is what is stored: a relation to a database hidden from AI names none here either (docs/adr/2761-*)
              const shown = new Map((await fieldsForAi(oldFields, user.id, tx)).map((f) => [f.id, f]))
              const conflicts = merged.conflicts.map((c) => ({ ...c, current: c.current && (shown.get(c.id) ?? null) }))
              throw new AppError(409, 'FIELDS_CONFLICT', 'Someone else changed the same property', undefined, { currentVersion, conflicts })
            }
            input = updateFieldsSchema.parse({ fields: merged.fields }).fields // both sides' additions together may pass a limit
          } else if (baseVersion !== undefined && baseVersion !== currentVersion) {
            throw new AppError(409, 'FIELDS_CHANGED', 'The properties changed since you read them', undefined, { currentVersion })
          }
          await assertHiddenPairsStay(oldFields, input, user.id, tx)
          const taken = policy ? takenAway(oldFields, input) : null
          const refused = taken ? agentChangeRefused(policy, taken) : null
          if (refused) throw refused
          const next = await applyFieldsUpdate(tx, page, oldFields, input, user.id)
          // a property of another type takes its values along (docs/adr/2730-*)
          const converted = await convertCells(tx, at, oldFields, next)
          const { fields } = converted
          await assertOrderHasNoLoop(tx, id, oldFields, fields) // docs/adr/3172-*: what the cells hold now
          if (req.authVia !== 'cookie') await assertPropertiesAskNoMore(tx, id, oldFields, fields) // docs/adr/2910-*
          await settleHiddenVotes(tx, id, fields, oldFields) // names stay hidden once hidden (docs/adr/2902-*)
          changes = converted.changes
          await tx
            .update(collections)
            .set({ fields, updatedAt: new Date() })
            .where(eq(collections.pageId, id))
          // A new ID property: the collections trigger of migration 0051 numbers the rows that have none
          // in this same statement (docs/adr/2140-*); later rows get theirs from the pages insert trigger.
        }),
      )
    } catch (err) {
      if (err instanceof FieldConfigError) throw badRequest(err.message)
      throw err
    }

    const collection = await loadCollectionDTO(id)
    const fields = await fieldsForAi(collection.fields, user.id)
    const views = await viewsFor(role, collection.views, fields, [], user.id)
    return { collection: { ...collection, fields, views }, fieldsVersion: fieldsVersion(collection.fields), ...(changes.length ? { changes } : {}) }
  })

  // Add a view
  app.post('/pages/:id/collection/views', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const coll = await requireCollectionPage(id, user.id)
    await assertPageEditable(id, user.id)

    const body = createViewSchema.parse(req.body)
    await assertWorkspaceGrowth(db, coll.workspaceId, jsonBytes(body)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)
    const { fields } = await loadCollectionDTO(id)
    if (body.config?.form && req.authVia !== 'cookie') assertFormAsksKnown(body.config, fields)
    const [{ maxSort }] = await db
      .select({ maxSort: max(collectionViews.sortOrder) })
      .from(collectionViews)
      .where(eq(collectionViews.pageId, id))
    const sortOrder = (maxSort ?? 0) + 1000

    const [row] = await db
      .insert(collectionViews)
      .values({ pageId: id, name: body.name, type: body.type, config: body.config ?? {}, sortOrder })
      .returning(viewColumns)

    return { view: (await viewsFor(coll.role, [toViewDTO(row)], fields, [], user.id))[0] }
  })

  // Update a view (config is replaced as a whole)
  app.patch('/collection-views/:id', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const viewId = idParam(req.params)

    const view = await findView(viewId)
    if (!view) throw notFound()
    const page = await findVisiblePage(view.pageId, user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    await assertPageEditable(view.pageId, user.id)

    // a view has no versions to go back to: where agent edits wait for a person it is not theirs to change (docs/adr/2910-*)
    const refused = agentChangeRefused(await agentPolicyOf(page), 'changing an existing view')
    if (refused) throw refused

    const body = updateViewSchema.parse(req.body)
    await assertWorkspaceGrowth(db, page.workspaceId, jsonBytes(body)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)
    const updates: Partial<typeof collectionViews.$inferInsert> = {}
    if (body.name !== undefined) updates.name = body.name
    if (body.config !== undefined) updates.config = await restoreViewFilters(view.config, body.config, user.id)
    if (body.sortOrder !== undefined) updates.sortOrder = body.sortOrder

    const connection = currentConnectionKey() !== null
    const { row, fields } = await writeTx(async (tx) => {
      const [of] = connection ? await tx.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, view.pageId)) : []
      const fields = (of?.fields ?? []) as CollectionField[]
      if (body.configPatch || (body.config !== undefined && (connection || view.type === 'form'))) {
        const [cur] = await tx
          .select({ id: collectionViews.id, type: collectionViews.type, config: collectionViews.config })
          .from(collectionViews)
          .where(eq(collectionViews.id, viewId))
          .for('update')
        if (!cur) throw notFound()
        if (body.configPatch) {
          // the settings that change, on top of what is stored now: someone else may just have changed another (docs/adr/2722-*)
          const config = patchViewConfig((cur.config ?? {}) as ViewConfig, await restoreViewFilters(cur.config, body.configPatch, user.id, tx))
          viewConfigSchema.shape.columnWidths.parse(config.columnWidths) // the limit is on all widths together
          updates.config = config
        }
        // a connection read the view without its conditions on removed properties: they stay as they are (docs/adr/2905-*)
        if (connection) updates.config = keepUnseen((cur.config ?? {}) as ViewConfig, updates.config as ViewConfig, fields)
        // the whole result, however it was sent: a patch must not reopen a form either (docs/adr/2811-*)
        if (cur.type === 'form') {
          const browser = req.authVia === 'cookie'
          await assertFormDeadlineChange(tx, cur, updates.config as ViewConfig, { role, browser })
          await assertFormAsksNoMore(tx, cur, updates.config as ViewConfig, { browser })
        }
      }
      const [r] = await tx.update(collectionViews).set(updates).where(eq(collectionViews.id, viewId)).returning(viewColumns)
      if (!r) throw notFound()
      return { row: r, fields }
    })

    return { view: (await viewsFor(role, [toViewDTO(row)], fields, [], user.id))[0] }
  })

  // Delete a view (400 if it is the last one)
  app.delete('/collection-views/:id', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const viewId = idParam(req.params)

    const view = await findView(viewId)
    if (!view) throw notFound()
    const page = await findVisiblePage(view.pageId, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id)
    await assertPageEditable(view.pageId, user.id)

    const refused = agentChangeRefused(await agentPolicyOf(page), 'removing a view') // docs/adr/2910-*
    if (refused) throw refused

    const siblings = await db
      .select({ id: collectionViews.id })
      .from(collectionViews)
      .where(eq(collectionViews.pageId, view.pageId))
    if (siblings.length <= 1) {
      throw badRequest("The last view can't be deleted")
    }

    await db.delete(collectionViews).where(eq(collectionViews.id, viewId))
    return reply.code(204).send()
  })

  // Merge row properties (a null value deletes the key). Allowed even when the parent is not a collection.
  //  The merge happens in SQL — `(props || $set) - $del` — on a row locked FOR NO KEY UPDATE inside the
  //  transaction, so two clients editing different cells of the same row both win (A-M4) and the
  //  relation diff for two-way pairing is computed from the value actually being replaced.
  app.patch('/pages/:id/props', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const target = (
      await db
        .select({ ...pageColumns })
        .from(pages)
        // memberOrGuestSql: someone outside the workspace gets the same 404 as for an id that does not
        // exist, not a 403 that says the page is there (docs/adr/1301-*)
        .where(
          and(
            eq(pages.id, id),
            isNull(pages.deletedAt),
            visibleTo(user.id),
            memberOrGuestSql(pages.workspaceId, user.id),
          ),
        )
        .limit(1)
    )[0]
    if (!target) throw notFound()
    // Page guests with edit on the row edit its cells (docs/adr/2146-*); the grant level is checked
    // by assertPageEditable like for any page.
    const { role, acl } = await requireMembershipAcl(target.workspaceId, user.id, { guests: true })
    await assertPageEditable(id, user.id, { role, acl })

    // stored cells are not an agent's to overwrite where its edits wait for a person (docs/adr/2610-*)
    const refused = agentChangeRefused(await agentPolicyOf({ id, workspaceId: target.workspaceId }), 'changing the cells of an existing row')
    if (refused) throw refused

    const body = updatePropsSchema.parse(req.body)
    const { baseVersion } = baseVersionSchema.parse(req.body)
    const { from } = fromBodySchema.parse(req.body) // docs/adr/3160-*
    const sources = await resolveSources(user, from, (bytes) => chargePage(req, reply, user, 'read', bytes), id)
    await assertWorkspaceGrowth(db, target.workspaceId, jsonBytes(body.props)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)

    // Parent collection fields: rollups are computed (never stored), relations are validated
    // and two-way relations mirror their diff onto the paired field.
    const parentFields: CollectionField[] = target.parentId
      ? (((
          await db
            .select({ fields: collections.fields })
            .from(collections)
            .where(eq(collections.pageId, target.parentId))
            .limit(1)
        )[0]?.fields ?? []) as CollectionField[])
      : []
    const fieldById = new Map(parentFields.map((f) => [f.id, f]))
    // A guest cannot see the member list, so it cannot assign people either (no member oracle).
    if (role === 'guest' && parentFields.some((f) => f.type === 'person' && (f.id in body.props || `agent:${f.id}` in body.props))) {
      throw new AppError(403, 'GUEST_PERSON', 'Guests cannot assign people')
    }
    assertMayWriteFiles(role, parentFields, body.props)
    const parentField = target.parentId ? subItemsField(parentFields, target.parentId) : null

    const bad = await nonMemberPersonIds(target.workspaceId, parentFields, [body.props])
    if (bad.length) throw badRequest('Only members of this workspace can be assigned')

    // withEditActor: the edit is attributed to the user / MCP client (docs/adr/0934-*)
    const { row, merged, version, queued } = await sayWhatCanStart(() => withEditActor([id], actorOf(user), () =>
      inOneCall(() => retryOnDeadlock(() =>
      db.transaction(async (tx) => {
        // Write gate (docs/adr/1071-*): an access change that committed since the check above is
        // re-checked here; one that starts now waits for this write.
        const gate = role === 'guest' ? await gateWrite(tx, target.workspaceId, user.id, { guests: true }) : await gateWrite(tx, target.workspaceId, user.id)
        if (gate.acl.version !== acl.version || gate.role !== role) {
          if (!gate.role) throw forbidden()
          await assertAgentAllowed(target.workspaceId, gate.acl.version, tx)
          await assertPageEditable(id, user.id, { role: gate.role, acl: gate.acl, exec: tx })
        }
        // A two-way link is written on both sides: all these rows first, in one order (docs/adr/2824-*). Links that
        // another write adds in between are locked as they are written.
        const twoWay = Object.keys(body.props).filter((k) => fieldById.get(k)?.relation?.twoWay)
        if (twoWay.length) {
          const [now] = await tx.select({ props: pages.props }).from(pages).where(eq(pages.id, id)).limit(1)
          const linked = twoWay.flatMap((k) => [...idList((now?.props as Record<string, unknown> | null)?.[k]), ...idList(body.props[k])])
          await lockRows(tx, target.workspaceId, [id, ...linked])
        }
        const [cur] = (await tx.execute(
          sql`SELECT props, row_number AS n, ${rowVersionSql()} AS version FROM pages WHERE id = ${id} AND deleted_at IS NULL FOR NO KEY UPDATE`,
        )) as unknown as { props: Record<string, unknown> | null; n: number | null; version: string }[]
        if (!cur) throw notFound()
        if (target.parentId) await writingRows(tx, user, [id]) // claimed by another agent (docs/adr/3080-*)
        if (baseVersion !== undefined && cur.version !== baseVersion) {
          throw new AppError(409, 'ROW_VERSION_CONFLICT', 'The row changed since you read it', undefined, {
            currentVersion: cur.version,
          })
        }
        const oldProps = (cur.props ?? {}) as Record<string, unknown>
        // A person's agent connection next to a person cell (docs/adr/1861-*, 1864-*): checked here,
        // stored as `agent:<fieldId>`; a refused one writes nothing.
        const agentAssigned = await normalizeAgentProps(tx, target.workspaceId, parentFields, oldProps, body.props, id)
        const set: Record<string, unknown> = {}
        const del: string[] = []
        const pairSyncs: { field: CollectionField; oldIds: string[]; newIds: string[] }[] = []
        for (const [key, value] of Object.entries(body.props)) {
          const field = fieldById.get(key)
          // computed and automatic values are never stored (docs/adr/2140-*), nor the via labels served next to them
          if (field?.type === 'rollup' || field?.type === 'formula' || isAutoFieldType(field?.type) || SERVED_ONLY.some((p) => key.startsWith(p))) continue
          del.push(wasPropKey(key)) // a cell written now does not go back to an older value (docs/adr/2731-*)
          if (field && field === parentField) {
            // sub-items (docs/adr/2144-*): one parent, never the row itself or one of its sub-items
            let next = await normalizeRelationWrite(tx, field, oldProps[key], value, user.id)
            const submitted = idList(value)
            if (next.length > 1) next = submitted.length ? next.filter((x) => submitted.includes(x)).slice(0, 1) : next.slice(0, 1)
            await assertNoSubItemCycle(tx, target.parentId!, field, id, next[0] ?? null)
            if (next.length === 0) del.push(key)
            else set[key] = next
            continue
          }
          if (field?.type === 'relation' && field.relation?.targetPageId) {
            const next = await normalizeRelationWrite(tx, field, oldProps[key], value, user.id)
            // the order of rows (docs/adr/3172-*): only what is new can close a loop
            if (field.relation.comesAfter && field.relation.targetPageId === target.parentId) await assertNoFlowLoop(tx, target.parentId, field, id, next.filter((x) => !idList(oldProps[key]).includes(x)))
            if (next.length === 0) del.push(key)
            else set[key] = next
            pairSyncs.push({ field, oldIds: idList(oldProps[key]), newIds: next })
            continue
          }
          if (field?.type === 'files' && value !== null) {
            // what an app from before this type sends is text: refused, so the files stay (docs/adr/2952-*)
            const [next] = await checkFilesWrites(tx, { workspaceId: target.workspaceId, userId: user.id, role: gate.role ?? role }, [{ field, value, had: oldProps }])
            if (next.length === 0) del.push(key)
            else set[key] = next
            continue
          }
          if (value === null) del.push(key)
          else set[key] = value
        }
        // an agent does not start what waits for something (docs/adr/3173-*)
        if (target.parentId) {
          const will = { ...oldProps, ...set }
          for (const k of del) if (!(k in set)) delete will[k]
          if (startsRow(parentFields, target.parentId, oldProps, will)) await assertMayStart(tx, user, { collectionId: target.parentId, fields: parentFields }, { id, n: cur.n }, will)
        }
        const [updated] = (await tx.execute(sql`
          UPDATE pages SET props = (props || ${JSON.stringify(set)}::jsonb)
                   - ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(del)}::jsonb)),
                 updated_at = now()
           WHERE id = ${id}
          RETURNING props
        `)) as unknown as { props: Record<string, unknown> }[]
        // Two-way links are mirrored onto the target rows: those rows must be editable as well.
        const mirrored = pairSyncs.flatMap((p) =>
          p.field.relation?.twoWay ? [...p.oldIds, ...p.newIds].filter((r) => !(p.oldIds.includes(r) && p.newIds.includes(r))) : [],
        )
        if (mirrored.length) await assertAllEditable(tx, mirrored, actorFor(user.id, gate.role))
        for (const p of pairSyncs) await syncPairedLinks(tx, p.field, id, p.oldIds, p.newIds)
        if (from) await storeBasis(tx, user.id, [{ pageId: id, sources, fresh: !from.length }])
        // version read after the pair sync (a self-referencing two-way relation may touch this row)
        const [r] = await tx
          .select({ ...pageColumns, version: rowVersionSql(), ...autoSourceColumns })
          .from(pages)
          .where(eq(pages.id, id))
          .limit(1)
        // Task assignment (docs/adr/1000-*): people newly put in a person cell hear about it; the
        // events commit with the write (docs/adr/1150-*).
        // A person assigned together with their agent hears nothing as a person: the agent's inbox
        // gets the assignment (and the person a copy with their setting, docs/adr/1863-*).
        const assigned = newAssignees(parentFields, oldProps, set)
          .map((a) => ({ ...a, userIds: a.userIds.filter((u) => !agentAssigned.some((x) => x.field === a.field && x.conn.userId === u)) }))
          .filter((a) => a.userIds.length)
        const toAgents = agentAssigned
          .filter((x) => x.conn.key !== connectionKey(user))
          .map((x) => ({ workspaceId: target.workspaceId, pageId: id, actorId: user.id, via: user.via ?? null, kind: 'task_assigned' as const, userIds: [x.conn.userId], field: x.field, connection: x.conn.key }))
        const queued: OutboxTopic[] = assigned.length || toAgents.length
          ? await enqueueAssignments(tx, [...taskAssignments({ workspaceId: target.workspaceId, rowId: id, actorId: user.id, via: user.via ?? null, changes: assigned }), ...toAgents])
          : []
        // Change feed (docs/adr/1650-*): which properties changed, committed with the write.
        // an agent next to a person cell is a change of that cell (docs/adr/1861-*)
        const changedKeys = [...new Set(changedPropKeys(oldProps, (updated?.props ?? {}) as Record<string, unknown>).map((k) => (k.startsWith('agent:') ? k.slice(6) : k)))]
        if (changedKeys.length) {
          await recordPageEvents([{ pageId: id, kind: 'page_props', after: propsEventText(parentFields, changedKeys), keys: changedKeys, cells: rowCells(parentFields, oldProps, (updated?.props ?? {}) as Record<string, unknown>, [...Object.keys(set), ...del]) }], actorOf(user), tx)
          queued.push('change')
        }
        // how a task ended goes to who asked for it and to those next to it (docs/adr/3220-*)
        if (target.parentId && (await tasksClosed(tx, user, { id: target.parentId, workspaceId: target.workspaceId, fields: parentFields }, [{ id, before: oldProps, after: (updated?.props ?? {}) as Record<string, unknown> }]))) queued.push('notify')
        return {
          row: r,
          merged: (updated?.props ?? {}) as Record<string, unknown>,
          version: r?.version,
          queued,
        }
      }),
      )),
    ))
    outboxCommitted(queued)
    // Relation cells return only visible links (hidden links stay stored but are never exposed in the response).
    const dto = toRowDTO(row, { ...merged })
    // automatic values as of this write; the last editor is set by the change log in the same transaction
    if (target.parentId) await fillAuto(parentFields, [dto], [row], { in: target.parentId, ...(role === 'guest' ? {} : { viewer: user.id, membersOf: target.workspaceId }) })
    if (target.parentId && parentFields.length) {
      await resolveRelations(target.workspaceId, parentFields, [dto], user.id)
    }
    serveProps(parentFields, [dto], role)
    // a guest of the row alone is not told its database, nor the values it has there
    if (role === 'guest' && (await hideParent(dto, user.id))) dto.props = {}
    // `version` only for callers that use the version check (response unchanged for the web app)
    return { row: dto, ...(baseVersion !== undefined ? { version } : {}), ...staleSources(sources) }
  })
}
