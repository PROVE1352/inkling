/**
 * Row template routes (docs/adr/1180-1184), registered from registerCollectionExtRoutes:
 *   GET    /pages/:id/collection/row-templates          list (anyone who can see the collection)
 *   POST   /pages/:id/collection/row-templates          create (collection editable)
 *   GET    /collection-row-templates/:tid               one template with its body
 *   PATCH  /collection-row-templates/:tid               name/icon/title/props/body/default/order
 *   DELETE /collection-row-templates/:tid
 *   POST   /pages/:id/collection/rows                   one new row, from a template or empty
 *   POST   /pages/:id/collection/rows/many              up to 200 new rows, all or none (docs/adr/2643-*)
 *
 * Reading follows the collection's visibility (requireCollectionPage); every write checks the
 * collection's edit lock (assertPageEditable), the same rule as fields and views.
 */
import { and, eq, max, ne, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  createRowSchema,
  createRowsSchema,
  createRowTemplateSchema,
  ROW_TEMPLATES_MAX,
  updateRowTemplateSchema,
} from '@inkling/shared'
import type { CollectionField, CreateRowsResultDTO, RowTemplateBodyDTO, RowTemplateDTO, RowTemplateListDTO } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { db, writeTx } from '../db/index'
import { collectionRowTemplates, collections, pageDocs, pages } from '../db/schema'
import { AppError, badRequest, notFound } from '../errors'
import { idParam, requireMembership } from '../helpers'
import { resolveSources, rowsFromBodySchema, sourcesOf, staleSources, storeBasis } from '../basis'
import { assertPageEditable } from '../editLock'
import { hidesFromAi } from '../aiRules'
import { requestLocale } from '../i18n'
import { chargePage } from '../requestLimit'
import { inOneCall } from '../rowHistory/record'
import { findVisiblePage } from '../pageDto'
import { toV1 } from '../yState'
import { DOC_SCHEMA_VERSION, parseSchemaVersion } from '@inkling/shared'
import { schemaOfStoredState } from '../docSchema'
import {
  createRow,
  createRows,
  listRowTemplates,
  mergeBody,
  rowTemplateSeen,
  sanitizeTemplateProps,
  toRowTemplateDTO,
} from '../rowTemplates'
import type { RowTemplateRow } from '../rowTemplates'
import { findKeyRow, keyRowIds, rowsById } from '../rowKeys'
import { requireCollectionPage } from './collections'
import { templateForGuest } from '../collectionQuery/guestView'
import { serveProps } from '../collectionQuery/servedProps'
import { isAiRequest } from '../aiScope'
import { resolveRelations } from '../collectionRelations'
import { assertWorkspaceGrowth, jsonBytes } from '../quota/room'
import { limitedApartFrom } from '../pageLimits'

async function loadFields(pageId: string): Promise<CollectionField[]> {
  const [row] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, pageId)).limit(1)
  return (row?.fields ?? []) as CollectionField[]
}

/** Template id → the template, after the collection visibility check (404 otherwise). */
async function requireTemplate(tid: string, userId: string): Promise<RowTemplateRow> {
  const [row] = await db.select().from(collectionRowTemplates).where(and(eq(collectionRowTemplates.id, tid), rowTemplateSeen())).limit(1)
  if (!row) throw notFound('TEMPLATE_NOT_FOUND', 'Row template not found')
  try {
    await requireCollectionPage(row.collectionId, userId)
  } catch (err) {
    if (err instanceof AppError && err.status === 404) throw notFound('TEMPLATE_NOT_FOUND', 'Row template not found')
    throw err
  }
  return row
}

/** For a member's app as it is stored; for a connection without values of removed properties (docs/adr/2905-*). */
function served(row: RowTemplateRow, fields: CollectionField[]): RowTemplateDTO {
  const dto = toRowTemplateDTO(row)
  serveProps(fields, [dto], 'member')
  return dto
}

const bodyOf = (row: RowTemplateRow): string => (row.state && row.state.length ? Buffer.from(toV1(row.state)).toString('base64') : '')

export async function registerRowTemplateRoutes(app: FastifyInstance): Promise<void> {
  app.get('/pages/:id/collection/row-templates', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    // a guest who can see the collection may use its templates (docs/adr/2146-*)
    const { role } = await requireCollectionPage(id, user.id, { guests: true })
    const rows = await listRowTemplates(id)
    const fields = await loadFields(id)
    const out: RowTemplateListDTO = {
      templates: rows.map((r) => (role === 'guest' ? templateForGuest(toRowTemplateDTO(r)) : served(r, fields))),
      defaultId: rows.find((r) => r.isDefault)?.id ?? null,
    }
    return out
  })

  app.post(
    '/pages/:id/collection/row-templates',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const coll = await requireCollectionPage(id, user.id)
      await assertPageEditable(id, user.id)
      const body = createRowTemplateSchema.parse(req.body)
      await assertWorkspaceGrowth(db, coll.workspaceId, jsonBytes(body)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)
      const fields = await loadFields(id)

      let title = body.title ?? ''
      let props = sanitizeTemplateProps(fields, body.props)
      let state: Buffer | null = null
      let aiHidden = false
      if (body.fromRowId) {
        // A row of this collection the creator can see: its title, values and body.
        const src = await findVisiblePage(body.fromRowId, user.id)
        if (!src || src.parentId !== id) throw badRequest('That page is not a row of this collection')
        aiHidden = await hidesFromAi(db, src.id) // docs/adr/2761-*
        const [p] = await db.select({ props: pages.props, apart: limitedApartFrom(sql`${pages.id}`, id) }).from(pages).where(eq(pages.id, src.id)).limit(1)
        // everyone who sees the database gets its templates (docs/adr/3014-*)
        if (p?.apart) throw badRequest('Only some people can see this row, so it cannot become a template for everyone')
        const [d] = await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, src.id)).limit(1)
        if (body.title === undefined) title = src.title
        if (body.props === undefined) props = sanitizeTemplateProps(fields, (p?.props ?? {}) as Record<string, unknown>)
        if (d?.state?.length) state = mergeBody(null, toV1(d.state))
      }

      const row = await writeTx(async (tx) => {
        // One writer at a time per collection (cap, sort order, default flag).
        await tx.execute(sql`SELECT 1 FROM collections WHERE page_id = ${id} FOR UPDATE`)
        const [{ n, maxSort }] = await tx
          .select({ n: sql<number>`count(*)::int`, maxSort: max(collectionRowTemplates.sortOrder) })
          .from(collectionRowTemplates)
          .where(and(eq(collectionRowTemplates.collectionId, id), rowTemplateSeen())) // the limit does not tell a connection of others
        if (n >= ROW_TEMPLATES_MAX) throw badRequest(`A database can have at most ${ROW_TEMPLATES_MAX} row templates`)
        if (body.isDefault) {
          await tx.update(collectionRowTemplates).set({ isDefault: false }).where(eq(collectionRowTemplates.collectionId, id))
        }
        const [created] = await tx
          .insert(collectionRowTemplates)
          .values({
            collectionId: id,
            name: body.name,
            icon: body.icon ?? null,
            title: title.slice(0, 300),
            props,
            state,
            isDefault: body.isDefault === true,
            aiHidden,
            sortOrder: (maxSort ?? 0) + 1000,
            createdBy: user.id,
          })
          .returning()
        return created
      })
      return { template: served(row, fields) }
    },
  )

  app.get('/collection-row-templates/:id', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const row = await requireTemplate(idParam(req.params), user.id)
    const out: RowTemplateBodyDTO = { template: served(row, await loadFields(row.collectionId)), state: bodyOf(row) }
    return out
  })

  app.patch(
    '/collection-row-templates/:id',
    // The editor autosaves (debounced), so this is generous.
    { preHandler: requireUser, bodyLimit: 4 * 1024 * 1024, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req) => {
      const user = getUser(req)
      const tid = idParam(req.params)
      const found = await requireTemplate(tid, user.id)
      await assertPageEditable(found.collectionId, user.id)
      const body = updateRowTemplateSchema.parse(req.body)
      await assertWorkspaceGrowth(db, (await requireCollectionPage(found.collectionId, user.id)).workspaceId, jsonBytes(body)) // full workspace: LIMIT_STORAGE, and the bytes count at once (docs/adr/2533-*)
      const fields = await loadFields(found.collectionId)

      const row = await writeTx(async (tx) => {
        await tx.execute(sql`SELECT 1 FROM collections WHERE page_id = ${found.collectionId} FOR UPDATE`)
        const [cur] = await tx
          .select()
          .from(collectionRowTemplates)
          .where(eq(collectionRowTemplates.id, tid))
          .for('update')
        if (!cur) throw notFound('TEMPLATE_NOT_FOUND', 'Row template not found')
        const set: Partial<typeof collectionRowTemplates.$inferInsert> = { updatedAt: new Date() }
        if (body.name !== undefined) set.name = body.name
        if (body.icon !== undefined) set.icon = body.icon
        if (body.title !== undefined) set.title = body.title
        if (body.props !== undefined) set.props = sanitizeTemplateProps(fields, body.props)
        if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder
        if (body.update !== undefined && body.update.length > 0) {
          // A template body is edited in the browser like a page (docs/adr/2425-*): an app older than
          // the body's newest node type would send the deletion of what it cannot show.
          if (parseSchemaVersion(body.schema) < DOC_SCHEMA_VERSION && schemaOfStoredState(cur.state) > parseSchemaVersion(body.schema)) {
            throw new AppError(409, 'SCHEMA_OUTDATED', 'This template has content that needs a newer version of the app. Reload the page.')
          }
          set.state = mergeBody(cur.state, new Uint8Array(Buffer.from(body.update, 'base64')))
        }
        if (body.isDefault === true) {
          await tx
            .update(collectionRowTemplates)
            .set({ isDefault: false })
            .where(and(eq(collectionRowTemplates.collectionId, cur.collectionId), ne(collectionRowTemplates.id, tid)))
          set.isDefault = true
        } else if (body.isDefault === false) {
          set.isDefault = false
        }
        const [updated] = await tx.update(collectionRowTemplates).set(set).where(eq(collectionRowTemplates.id, tid)).returning()
        return updated
      })
      return { template: served(row, fields) }
    },
  )

  app.delete('/collection-row-templates/:id', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const tid = idParam(req.params)
    const found = await requireTemplate(tid, user.id)
    await assertPageEditable(found.collectionId, user.id)
    await db.delete(collectionRowTemplates).where(eq(collectionRowTemplates.id, tid))
    return reply.code(204).send()
  })

  // One new row. Same path for the web (new row, board column, calendar day), MCP create_row and
  // REST clients, so a template applies the same way everywhere.
  app.post(
    '/pages/:id/collection/rows',
    { preHandler: requireUser, config: { rateLimit: { max: 300, timeWindow: '1 minute' } } },
    async (req) => {
      const user = getUser(req)
      const id = idParam(req.params)
      // requireCollectionPage without its membership query: the role is needed here anyway.
      const coll = await findVisiblePage(id, user.id)
      if (!coll) throw notFound()
      // Page guests with edit on the collection add rows (docs/adr/2146-*): assertPlacement keeps them
      // inside the trees shared with them at edit level.
      const role = await requireMembership(coll.workspaceId, user.id, { guests: true })
      if (coll.kind !== 'collection') throw badRequest('Not a collection page')
      const body = createRowSchema.parse(req.body ?? {})
      const result = await createRow({
        collection: coll,
        user,
        role,
        template: body.template,
        title: body.title,
        props: body.props,
        inputs: body.inputs,
        tz: body.tz,
        locale: await requestLocale(req, user.id),
      })
      serveProps(result.fields, [result.row], role)
      return { row: result.row, templateId: result.templateId, ...(result.aiHidden ? { aiHidden: true as const } : {}), ...(result.cursor ? { cursor: result.cursor } : {}) }
    },
  )

  // Several new rows in one transaction (docs/adr/2643-*): the single create for each, all or none, and
  // a value the single route would drop is an error that names the row.
  app.post(
    '/pages/:id/collection/rows/many',
    { preHandler: requireUser, bodyLimit: 8 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply): Promise<CreateRowsResultDTO> => {
      const user = getUser(req)
      const id = idParam(req.params)
      const coll = await findVisiblePage(id, user.id)
      if (!coll) throw notFound()
      const role = await requireMembership(coll.workspaceId, user.id, { guests: true })
      if (coll.kind !== 'collection') throw badRequest('Not a collection page')
      const { key, ...body } = createRowsSchema.parse(req.body ?? {})
      const from = rowsFromBodySchema.parse(req.body) // docs/adr/3160-*
      const ids = key ? keyRowIds({ userId: user.id, collectionId: id, key, content: body, count: body.rows.length }) : undefined

      const repeated = async (): Promise<CreateRowsResultDTO | null> => {
        const first = ids && (await findKeyRow(db, ids[0]))
        if (!first) return null
        if (first.id !== ids[0]) {
          throw new AppError(409, 'ROWS_KEY_USED', `The key "${key}" already added other rows here at ${first.createdAt.toISOString()}. Nothing was written now; use a new key for new rows`)
        }
        const rows = await rowsById(id, user.id, ids)
        const fields = await loadFields(id)
        // links someone made since: only to rows the guest, or the connection, can see
        if (role === 'guest' || isAiRequest()) await resolveRelations(coll.workspaceId, fields, rows, user.id)
        serveProps(fields, rows, role)
        return { rows, templateId: null, repeated: { at: first.createdAt.toISOString(), gone: ids.length - rows.length } }
      }
      const before = await repeated()
      if (before) return before
      // a row's own sources, and those of all rows
      const sources = await resolveSources(user, [...(from.from ?? []), ...from.rows.flatMap((r) => r.from ?? [])], (bytes) => chargePage(req, reply, user, 'read', bytes))
      const made = await inOneCall(async () => createRows({
        collection: coll,
        user,
        role,
        ...body,
        ...(sources.length ? { then: (tx: Parameters<typeof storeBasis>[0], rowIds: string[]) => storeBasis(tx, user.id, rowIds.map((pageId, i) => ({ pageId, fresh: true, sources: sourcesOf(sources, [...(from.from ?? []), ...(from.rows[i].from ?? [])]) }))) } : {}),
        template: body.template,
        strict: true,
        locale: await requestLocale(req, user.id),
        ...(ids ? { ids, already: async (tx) => !!(await findKeyRow(tx, ids[0])) } : {}),
      }))
      // the same call, sent twice at once: the other one was first
      if (!made) return (await repeated())!
      // the rows are committed: a failed read of their versions must not look like a failed write (docs/adr/2612-*)
      const stored = await rowsById(id, user.id, made.rows.map((r) => r.id)).catch(() => [])
      const versions = new Map(stored.map((r) => [r.id, r.version]))
      serveProps(made.fields, made.rows, role)
      return { rows: made.rows.map((r) => ({ ...r, version: versions.get(r.id) ?? '' })), templateId: made.templateId, ...(made.aiHidden ? { aiHidden: true as const } : {}), ...staleSources(sources) }
    },
  )
}
