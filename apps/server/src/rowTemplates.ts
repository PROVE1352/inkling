/**
 * Database row templates (docs/adr/1180-1184, docs/TEMPLATES.md "Row templates").
 *
 * A collection keeps up to ROW_TEMPLATES_MAX templates in `collection_row_templates`: a title
 * pattern, property defaults by field id and a body (Yjs V1 update of the 'document' fragment).
 * They are not pages, so search, backlinks, query blocks, the graph, webhooks and the MCP page
 * lists never see them; the only readers are the routes in routes/rowTemplates.ts and the
 * template/duplicate copies.
 *
 * `createRow` is the one way a row is made from a template (web "New row", board column "+",
 * calendar day "+", MCP create_row, REST POST /pages/:id/collection/rows): placement and the row
 * cap like the batch route, webhooks and createdVia like POST /pages, assignments for person
 * defaults, indexing after commit like instantiateTree.
 */
import { gateWrite } from './aclVersion'
import { assertAgentAllowed } from './agentAccess'
import { hideFromAi } from './aiAccess'
import { assertAiAddition } from './aiFormat'
import { currentAi } from './aiScope'
import { assertWorkspaceRoom } from './quota/room'
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { randomUUID } from 'node:crypto'
import * as Y from 'yjs'
import type { CollectionField, RowDTO, RowTemplateDTO, TemplateCursorDTO, TemplateInputDTO, WorkspaceAccessRole } from '@inkling/shared'
import { AGENT_PROP_PREFIX, agentPropKey, COLLECTION_MAX_ROWS, comesAfterField, holdsUp, taskFlowOf, ROW_TEMPLATE_BODY_MAX_BYTES, ROW_TEMPLATE_DATE_RE, ROW_TEMPLATES_MAX, WAS_PROP_PREFIX } from '@inkling/shared'
import { db } from './db/index'
import { collectionRowTemplates, collections, pageDocs, pages, workspaces } from './db/schema'
import { AppError, badRequest, forbidden, notFound } from './errors'
import type { AuthUser } from './auth'
import type { Locale } from './i18n'
import { stateToBlocks } from './md/convert'
import { reindexPageLinks } from './md/linkIndex'
import { reindexPageTags } from './md/tagIndex'
import { reindexPageTasks } from './md/taskIndex'
import { reindexPageText } from './md/textIndex'
import { reindexPageChunks } from './context/chunkIndex'
import { recordPageEvents } from './context/changeLog'
import { actorOf, withEditActor } from './context/attribution'
import { idList, nonMemberPersonIds, normalizeRelationWrite, syncPairedLinks } from './collectionRelations'
import { assertMayStart, sayWhatCanStart, startsRow } from './taskOrder'
import { actorFor, assertAllEditable } from './editLock'
import { sanitizeBatchProps } from './routes/collectionsExt'
import { connectionKey } from './leases'
import { normalizeAgentProps } from './teamAgents'
import { parseDateValue } from './collectionQuery/filter'
import { autoSourceColumns, fillAuto } from './collectionQuery/autoValues'
import { enqueueAssignments, newAssignees, taskAssignments } from './notify/producers'
import { enqueueWebhookEvent } from './webhooks'
import { outboxCommitted } from './outbox'
import type { OutboxTopic } from './outbox'
import { assertPlacement, lockRows, withTreeLock } from './pageTree'
import { pageColumns, toRowDTO } from './pageDto'
import type { PageRow } from './pageDto'
import { applyStoredState, toV1 } from './yState'
import { docTexts, transformDocState } from './templates/structure'
import { collectInputs, formatDate, renderString, wallClock } from './templates/variables'
import type { VarContext } from './templates/variables'
import { openToAll } from './sight'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type RowTemplateRow = typeof collectionRowTemplates.$inferSelect

// ---------------------------------------------------------------------------
// defaults: validation at save, resolution at create
// ---------------------------------------------------------------------------

/**
 * Keep only defaults that fit the field definitions: unknown fields, relations and rollups are
 * dropped; dates accept the relative forms; person accepts a member id or 'me'. Text/URL keep
 * their variables. Used when a template is saved and again when it is used (a field may have
 * changed type or lost an option since).
 */
export function sanitizeTemplateProps(
  fields: CollectionField[],
  props: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (!props) return out
  const byId = new Map(fields.map((f) => [f.id, f]))
  for (const [key, value] of Object.entries(props)) {
    const f = byId.get(key)
    if (!f || value === null || value === undefined) continue
    if (f.type === 'date') {
      if (typeof value === 'string' && ROW_TEMPLATE_DATE_RE.test(value.trim().toLowerCase())) out[key] = value.trim().toLowerCase()
      continue
    }
    if (f.type === 'person') {
      if (value === 'me' || (typeof value === 'string' && UUID_RE.test(value))) out[key] = value
      continue
    }
    // Everything else: the row value rules (relations/rollups are dropped there).
    const { set } = sanitizeBatchProps(new Map([[key, f]]), { [key]: value })
    if (key in set) out[key] = set[key]
  }
  return out
}

/**
 * Concrete row values from template defaults: relative dates against `today` (the creator's day),
 * 'me' → the creator, text variables rendered.
 */
export function resolveTemplateProps(
  fields: CollectionField[],
  defaults: Record<string, unknown>,
  opts: { today: string; userId: string; render: (s: string) => string },
): Record<string, unknown> {
  const clean = sanitizeTemplateProps(fields, defaults)
  const byId = new Map(fields.map((f) => [f.id, f]))
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(clean)) {
    const f = byId.get(key)!
    if (f.type === 'date') {
      const d = parseDateValue(String(value), opts.today)
      if (d) out[key] = d
    } else if (f.type === 'person') {
      out[key] = value === 'me' ? opts.userId : value
    } else if ((f.type === 'text' || f.type === 'url' || f.type === 'email' || f.type === 'phone') && typeof value === 'string') {
      out[key] = opts.render(value).slice(0, 10_000)
    } else {
      out[key] = value
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// DTO
// ---------------------------------------------------------------------------

const textDefaults = (props: unknown): string[] =>
  Object.values((props ?? {}) as Record<string, unknown>).filter((v): v is string => typeof v === 'string')

/** Inputs of a template: title, text defaults, then the body (order of first appearance). */
export function templateInputs(row: Pick<RowTemplateRow, 'title' | 'props' | 'state'>): TemplateInputDTO[] {
  const body = row.state && row.state.length ? docTexts(row.state) : []
  return collectInputs([row.title, ...textDefaults(row.props), ...body])
}

/** Whether a body has anything beyond one empty paragraph. */
export function bodyHasContent(state: Uint8Array | null): boolean {
  if (!state || state.length === 0) return false
  const doc = new Y.Doc()
  try {
    applyStoredState(doc, state)
    const frag = doc.getXmlFragment('document')
    // blockGroup > blockContainer*: more than one block, or one block with text/children.
    const group = frag.get(0)
    if (!(group instanceof Y.XmlElement)) return frag.length > 0
    if (group.length > 1) return true
    const only = group.get(0)
    if (!(only instanceof Y.XmlElement)) return false
    const content = only.get(0)
    if (only.length > 1) return true
    if (content instanceof Y.XmlElement) {
      if (content.nodeName !== 'paragraph') return true
      return content.toArray().some((c) => !(c instanceof Y.XmlText) || c.length > 0)
    }
    return false
  } finally {
    doc.destroy()
  }
}

export function toRowTemplateDTO(row: RowTemplateRow): RowTemplateDTO {
  return {
    id: row.id,
    collectionId: row.collectionId,
    name: row.name,
    icon: row.icon,
    title: row.title,
    // values a type change could not write stay on the server (docs/adr/2731-*)
    props: Object.fromEntries(Object.entries((row.props ?? {}) as Record<string, unknown>).filter(([k]) => !k.startsWith(WAS_PROP_PREFIX))),
    isDefault: row.isDefault,
    sortOrder: row.sortOrder,
    inputs: templateInputs(row),
    hasBody: bodyHasContent(row.state),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * SQL: the row templates the caller is told about. One made from a row AI connections do not see is left out for them, from
 * the list, by its id and as the default of new rows (docs/adr/2761-*).
 */
export function rowTemplateSeen(): SQL | undefined {
  return currentAi() ? eq(collectionRowTemplates.aiHidden, false) : undefined
}

export async function listRowTemplates(collectionId: string): Promise<RowTemplateRow[]> {
  return db
    .select()
    .from(collectionRowTemplates)
    .where(and(eq(collectionRowTemplates.collectionId, collectionId), rowTemplateSeen()))
    .orderBy(asc(collectionRowTemplates.sortOrder), asc(collectionRowTemplates.createdAt), asc(collectionRowTemplates.id))
}

// ---------------------------------------------------------------------------
// body updates
// ---------------------------------------------------------------------------

/**
 * Merge a client update into the stored body. Both are V1 updates of one Y.Doc's history, so a
 * merge keeps concurrent edits from two editors. Throws 400 on a damaged update or an oversized
 * result.
 */
export function mergeBody(stored: Uint8Array | null, update: Uint8Array): Buffer {
  const doc = new Y.Doc()
  try {
    if (stored && stored.length) applyStoredState(doc, stored)
    try {
      Y.applyUpdate(doc, update)
    } catch {
      throw new AppError(400, 'TEMPLATE_INVALID', 'The template body update is damaged')
    }
    const out = Buffer.from(Y.encodeStateAsUpdate(doc))
    if (out.length > ROW_TEMPLATE_BODY_MAX_BYTES) {
      throw new AppError(400, 'TEMPLATE_TOO_LARGE', 'The template body is too large')
    }
    return out
  } finally {
    doc.destroy()
  }
}

// ---------------------------------------------------------------------------
// create a row
// ---------------------------------------------------------------------------

export interface CreateRowArgs {
  collection: PageRow
  user: Pick<AuthUser, 'id' | 'name' | 'via' | 'automation' | 'grantId' | 'tokenId'>
  role: WorkspaceAccessRole
  /** undefined = the collection's default; null = empty row; id = that template. */
  template: string | null | undefined
  title?: string
  props?: Record<string, unknown>
  inputs?: Record<string, string>
  tz?: string
  locale: Locale
}

export interface CreateRowResult {
  row: RowDTO
  /** its template was made from a row hidden from AI, so the new row is hidden too */
  aiHidden?: true
  /** the database's properties when the row was made */
  fields: CollectionField[]
  templateId: string | null
  cursor?: TemplateCursorDTO
}

async function pickTemplate(collectionId: string, template: string | null | undefined): Promise<RowTemplateRow | null> {
  if (template === null) return null
  const cond =
    template === undefined
      ? and(eq(collectionRowTemplates.collectionId, collectionId), eq(collectionRowTemplates.isDefault, true))
      : and(eq(collectionRowTemplates.collectionId, collectionId), eq(collectionRowTemplates.id, template))
  const [row] = await db.select().from(collectionRowTemplates).where(and(cond, rowTemplateSeen())).limit(1)
  if (!row && template !== undefined) throw notFound('TEMPLATE_NOT_FOUND', 'Row template not found in this collection')
  return row ?? null
}

/** One of the rows of createRows; `template` and `inputs` are the batch's. */
export interface NewRow {
  title?: string
  props?: Record<string, unknown>
  /** Rows of the same call, by number from 1, that come before this one (docs/adr/3172-*). */
  after?: number[]
}

export interface CreateRowsArgs extends Omit<CreateRowArgs, 'title' | 'props'> {
  rows: NewRow[]
  /**
   * Several rows from one call (docs/adr/2643-*): a value that would be dropped (not a fit for its
   * property, a link to a row that is not there) is an error naming the row, and nothing is written.
   */
  strict?: boolean
  /** Ids of the rows (rowIdsOfKey), in order; absent = the database makes them. */
  ids?: string[]
  /** Under the tree lock, before anything is written: rows this key already made end the call. */
  already?: (tx: Exec) => Promise<boolean>
  /** With the rows, in their transaction and order. */
  then?: (tx: Exec, rowIds: string[]) => Promise<void>
}

export interface CreateRowsResult {
  rows: RowDTO[]
  aiHidden?: true
  fields: CollectionField[]
  templateId: string | null
  /** Where {{cursor}} was in the first row's body. */
  cursor?: TemplateCursorDTO
}

type Exec = Parameters<Parameters<typeof withTreeLock>[1]>[0]

/** What is wrong with which rows (1-based) of a batch; nothing was written. */
export function rowsInvalid(errors: { row: number; message: string }[]): AppError {
  const shown = errors.slice(0, 20).map((x) => `row ${x.row}: ${x.message}`)
  return new AppError(
    400,
    'ROWS_INVALID',
    `${shown.join('; ')}${errors.length > shown.length ? `; … ${errors.length - shown.length} more` : ''}. Nothing was written`,
    undefined,
    { rows: errors.slice(0, 200) },
  )
}

/** Files belong to the row they are uploaded to, so the row comes first (docs/adr/2952-*). */
export const FILES_AFTER_ROW = 'files are uploaded to a row that exists; add the row first, then upload to it and set the property'

/** Thrown inside the transaction when `already` says the rows are there. */
class AlreadyMade extends Error {}

export async function createRow(a: CreateRowArgs): Promise<CreateRowResult> {
  const r = await createRows({ ...a, rows: [{ title: a.title, props: a.props }] })
  return { row: r!.rows[0], fields: r!.fields, templateId: r!.templateId, ...(r!.aiHidden ? { aiHidden: true as const } : {}), ...(r!.cursor ? { cursor: r!.cursor } : {}) }
}

/** Template bodies indexed before a batch is answered; the rest follow one batch at a time. */
const INDEXED_BEFORE_ANSWER = 10
let indexQueue: Promise<void> = Promise.resolve()
/** Waits for the bodies still being indexed (tests, shutdown). */
export const rowIndexingIdle = (): Promise<void> => indexQueue

async function indexBody(rowId: string, state: Buffer, user: CreateRowArgs['user']): Promise<void> {
  try {
    const blocks = stateToBlocks(state)
    await reindexPageText(rowId, blocks)
    // the template body's sections are the row creator's in the change feed (docs/adr/1650-*)
    await withEditActor([rowId], actorOf(user), () => reindexPageChunks(rowId, blocks))
    await reindexPageTags(rowId, blocks)
    await reindexPageTasks(rowId, blocks)
    await reindexPageLinks(rowId, blocks)
  } catch (err) {
    console.error('[inkling] row template: indexing failed', rowId, err)
  }
}

/** Numbers (from 1) of the rows of a call that wait for each other in a circle, or for such rows. */
export function roundRows(rows: readonly Pick<NewRow, 'after'>[]): number[] {
  const left = new Set(rows.map((_, i) => i + 1))
  for (let again = true; again; ) {
    again = false
    for (const n of left)
      if (!(rows[n - 1].after ?? []).some((x) => left.has(x))) {
        left.delete(n)
        again = true
      }
  }
  return [...left]
}

interface PreparedRow {
  title: string
  props: Record<string, unknown>
  given: Record<string, unknown>
  state?: Buffer
  agentAssigned: Awaited<ReturnType<typeof normalizeAgentProps>>
}

/**
 * New rows of a collection, one or several, in one transaction: every row gets the template, its
 * defaults, links, assignments, webhook events and change log entry exactly like a single one (the
 * single create is this with one row). Null when `already` said the rows exist.
 */
export async function createRows(a: CreateRowsArgs): Promise<CreateRowsResult | null> {
  const coll = a.collection
  const many = a.rows.length > 1
  const tpl = await pickTemplate(coll.id, a.template)
  // Field definitions: to check the values and to answer with the row's automatic values (docs/adr/2140-*).
  const fields = (((
    await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, coll.id)).limit(1)
  )[0]?.fields ?? []) as CollectionField[])
  const byId = new Map(fields.map((f) => [f.id, f]))
  const relations = fields.filter((f) => f.type === 'relation' && f.relation?.targetPageId)
  const order = comesAfterField(fields, coll.id)
  const ids = a.ids ?? (order && a.rows.some((r) => r.after?.length) ? a.rows.map(() => randomUUID()) : undefined)
  const errors: { row: number; message: string }[] = []
  /** A refusal of one row: thrown as it is for a single row, collected with the row's number for several. */
  const refuse = (i: number, err: unknown) => {
    if (!a.strict || !(err instanceof AppError)) throw err
    errors.push({ row: i + 1, message: err.message })
  }

  // Explicit values: the batch rules, non-members → 400. Relation values are written below in the
  // rows' own transaction (docs/adr/1524-*), with the same rules as PATCH /pages/:id/props.
  // An agent connection next to a person cell (docs/adr/1864-*, 2612-*) is checked and stored with the
  // row, by the rules of PATCH /pages/:id/props; a refused one makes no row. The collection stands in for the
  // row in the range check: a new row is reached exactly when its collection is.
  const prepared: PreparedRow[] = []
  for (const [i, r] of a.rows.entries()) {
    const given = { ...(r.props ?? {}) }
    const withAgent = Object.keys(given).some((k) => k.startsWith(AGENT_PROP_PREFIX))
    if (withAgent && a.role === 'guest') throw new AppError(403, 'GUEST_PERSON', 'Guests cannot assign people')
    let agentAssigned: PreparedRow['agentAssigned'] = []
    if (withAgent) {
      try {
        agentAssigned = await normalizeAgentProps(db, coll.workspaceId, fields, {}, given, coll.id)
      } catch (err) {
        refuse(i, err)
      }
    }
    const explicit = sanitizeBatchProps(byId, given).set
    if (a.strict) {
      for (const [k, v] of Object.entries(given)) {
        if (v === null || k in explicit || k.startsWith(AGENT_PROP_PREFIX) || relations.some((f) => f.id === k)) continue
        const f = byId.get(k)
        errors.push({ row: i + 1, message: f?.type === 'files' ? `"${f.name}": ${FILES_AFTER_ROW}` : f ? `the value of "${f.name}" does not fit its type` : `there is no property ${k}` })
      }
    }
    if (r.after?.length) {
      if (!order) errors.push({ row: i + 1, message: 'this database has no property for the order of rows' })
      else if (r.after.some((n) => n > a.rows.length)) errors.push({ row: i + 1, message: `"${order.name}" names a row this call does not have` })
    }
    for (const x of agentAssigned) explicit[agentPropKey(x.fieldId)] = given[agentPropKey(x.fieldId)]
    prepared.push({ title: (r.title ?? '').trim().slice(0, 300), props: explicit, given, agentAssigned })
  }
  // a guest cannot see the member list, so it cannot assign people (docs/adr/2146-*); before the answer below, which tells members apart
  if (a.role === 'guest' && fields.some((f) => f.type === 'person' && prepared.some((r) => f.id in r.props))) {
    throw new AppError(403, 'GUEST_PERSON', 'Guests cannot assign people')
  }
  const strangers = await nonMemberPersonIds(coll.workspaceId, fields, prepared.map((r) => r.props))
  if (strangers.length) {
    const gone = new Set(strangers)
    prepared.forEach((r, i) => {
      if (Object.values(r.props).some((v) => typeof v === 'string' && gone.has(v))) refuse(i, badRequest('Person cells may only reference members of this workspace'))
    })
    if (!errors.length) throw badRequest('Person cells may only reference members of this workspace')
  }
  if (errors.length) throw rowsInvalid(errors)

  let cursor: { blockId: string; offset: number } | undefined
  if (tpl) {
    const ws = (await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, coll.workspaceId)).limit(1))[0]
    const now = wallClock(new Date(), a.tz)
    // A member removed since the template was saved: drop that default instead of failing. Person
    // defaults hold no variables, so they are the same for every row.
    let gone: Set<string> | null = null
    for (const [i, r] of prepared.entries()) {
      const ctx: VarContext = {
        title: '',
        author: a.user.name,
        workspace: ws?.name ?? '',
        locale: a.locale,
        now,
        inputs: a.inputs ?? {},
      }
      // Title first, so {{title}} in the body and the defaults is the row's title.
      if (!r.title) r.title = renderString(tpl.title, ctx).text.trim().slice(0, 300)
      ctx.title = r.title
      const defaults = resolveTemplateProps(fields, (tpl.props ?? {}) as Record<string, unknown>, {
        today: formatDate(now, 'YYYY-MM-DD', a.locale),
        userId: a.user.id,
        render: (s) => renderString(s, ctx).text,
      })
      gone ??= new Set(await nonMemberPersonIds(coll.workspaceId, fields, [defaults]))
      for (const [k, v] of Object.entries(defaults)) if (typeof v === 'string' && gone.has(v)) delete defaults[k]
      r.props = { ...defaults, ...r.props }
      if (tpl.state && tpl.state.length) {
        const t = transformDocState(tpl.state, {
          render: (s, allowCursor) => renderString(s, ctx, allowCursor),
          // Internal links keep their targets: the template is not a tree of its own.
          remapHref: () => null,
          wantCursor: i === 0,
        })
        r.state = t.state
        if (i === 0) cursor = t.cursor
        // bodies are rendered on the event loop: other requests get a turn between them
        if (many) await new Promise((next) => setImmediate(next))
      }
    }
  }

  let queued: OutboxTopic[] = []
  const plain = prepared.map((r) => r.props)
  const written = withTreeLock(coll.workspaceId, async (tx) => {
    if (a.already && (await a.already(tx))) throw new AlreadyMade()
    // Write gate (docs/adr/1071-*), read again at each try after a deadlock (docs/adr/2824-*): the role as it is now, and a
    // connection that was blocked meanwhile adds nothing.
    const gate = a.role === 'guest' ? await gateWrite(tx, coll.workspaceId, a.user.id, { guests: true }) : await gateWrite(tx, coll.workspaceId, a.user.id)
    if (!gate.role) throw forbidden()
    await assertAgentAllowed(coll.workspaceId, gate.acl.version, tx)
    // Placement re-checks the collection under the tree lock: live, editable for this person or
    // agent (edit lock, docs/adr/0970-*), within the depth cap. New rows add nothing public.
    const chain = await assertPlacement(tx, {
      workspaceId: coll.workspaceId,
      parentId: coll.id,
      role: gate.role,
      userId: a.user.id,
      publicRule: false,
      append: true,
    })
    // where AI connections may only add, new rows may need a set form (docs/adr/2762-*)
    for (const r of prepared) await assertAiAddition(tx, coll.id, { title: r.title, blocks: r.state ? stateToBlocks(r.state) : [] })
    // Row cap and next sort order in one pass over the collection's children.
    const [{ n, maxSort }] = await tx
      .select({ n: sql<number>`count(*) FILTER (WHERE ${pages.deletedAt} IS NULL)::int`, maxSort: max(pages.sortOrder) })
      .from(pages)
      .where(and(eq(pages.workspaceId, coll.workspaceId), eq(pages.parentId, coll.id)))
    if (n + prepared.length > COLLECTION_MAX_ROWS) throw badRequest(`A collection can hold at most ${COLLECTION_MAX_ROWS} rows`)
    // Relation links in the same transaction as the row: visible live rows of the target only
    // (others dropped, as PATCH /props does; an error for a batch); two-way targets must be editable,
    // or no row is made. Rows of a batch often link the same rows: each distinct cell is looked up once.
    const seen = new Map<string, string[]>()
    // what a first try left that a deadlock ended (writeTx)
    errors.length = 0
    for (const [i, r] of prepared.entries()) r.props = plain[i]
    const links: { field: CollectionField; ids: string[]; row: number }[] = []
    for (const [i, r] of prepared.entries()) {
      for (const f of relations) {
        const v = r.given[f.id]
        if (v === undefined || v === null) continue
        const key = `${f.id} ${JSON.stringify(v)}`
        let ids = seen.get(key)
        if (!ids) seen.set(key, (ids = await normalizeRelationWrite(tx, f, undefined, v, a.user.id)))
        if (a.strict && ids.length < new Set(Array.isArray(v) ? v : [v]).size) {
          errors.push({ row: i + 1, message: `"${f.name}" links a row that is not in its target database (or not visible to you)` })
        }
        // a new row's parent (sub-items, docs/adr/2144-*): one row; a new row has no sub-items, so no cycle
        if (f.relation?.subItems) ids = ids.slice(0, 1)
        if (ids.length) {
          r.props = { ...r.props, [f.id]: ids }
          links.push({ field: f, ids, row: i })
        }
      }
    }
    if (order && ids) {
      const stuck = roundRows(a.rows)
      if (stuck.length) for (const row of stuck) errors.push({ row, message: `"${order.name}" goes round in a circle` })
      else
        for (const [i, r] of a.rows.entries())
          if (r.after?.length) prepared[i].props = { ...prepared[i].props, [order.id]: [...new Set([...idList(prepared[i].props[order.id]), ...r.after.map((n) => ids[n - 1])])] }
    }
    if (errors.length) throw rowsInvalid(errors)
    // an agent does not start what waits for something (docs/adr/3173-*), in this call or before it
    if (order && connectionKey(a.user)) {
      const flow = taskFlowOf(fields, coll.id)
      for (const [i, r] of prepared.entries()) {
        if (!flow || !startsRow(fields, coll.id, {}, r.props)) continue
        const here = (a.rows[i].after ?? []).find((n) => holdsUp(prepared[n - 1].props, flow))
        if (here) throw new AppError(409, 'ROW_WAITS', `Row ${i + 1} comes after row ${here} of this call, which is not done; nothing was written. Add it as a task to do`)
        await assertMayStart(tx, a.user, { collectionId: coll.id, fields }, { label: many ? `Row ${i + 1}` : 'The new row' }, r.props)
      }
    }
    const mirrored = [...new Set(links.flatMap((l) => (l.field.relation?.twoWay ? l.ids : [])))]
    await lockRows(tx, coll.workspaceId, mirrored)
    if (mirrored.length) await assertAllEditable(tx, mirrored, actorFor(a.user.id, gate.role))
    // all rows or none (docs/adr/2505-*)
    await assertWorkspaceRoom(tx, coll.workspaceId, { pages: prepared.length, bytes: prepared.reduce((sum, r) => sum + (r.state?.length ?? 0), 0) })
    const made = await tx
      .insert(pages)
      .values(
        prepared.map((r, i) => ({
          ...(ids ? { id: ids[i] } : {}),
          workspaceId: coll.workspaceId,
          parentId: coll.id,
          kind: 'doc' as const,
          scope: chain[0].scope,
          title: r.title,
          // The template's icon becomes the row's icon, as a page made from a template keeps its icon.
          icon: tpl?.icon ?? null,
          props: r.props,
          sortOrder: (maxSort ?? 0) + 1000 * (i + 1),
          createdBy: a.user.id,
          createdVia: a.user.via ? a.user.via.slice(0, 100) : null,
        })),
      )
      .returning({ ...pageColumns, props: pages.props, ...autoSourceColumns })
    // in the order given, whatever order the insert answers in
    const created = [...made].sort((x, y) => x.sortOrder - y.sortOrder)
    if (tpl?.aiHidden) await hideFromAi(tx, coll.workspaceId, created.map((r) => r.id), a.user.id) // docs/adr/2761-*
    for (const l of links) await syncPairedLinks(tx, l.field, created[l.row].id, [], l.ids)
    if (a.then) await a.then(tx, created.map((r) => r.id))
    const docs = prepared.flatMap((r, i) => (r.state ? [{ pageId: created[i].id, state: r.state }] : []))
    if (docs.length) await tx.insert(pageDocs).values(docs)
    // Person defaults and values are assignments (docs/adr/1000-*); webhooks like POST /pages.
    // Both commit with the rows (docs/adr/1150-*).
    // A person assigned together with their agent hears about it as the agent's person (docs/adr/1863-*).
    queued = await enqueueAssignments(
      tx,
      prepared.flatMap((r, i) => [
        ...taskAssignments({
          workspaceId: coll.workspaceId,
          rowId: created[i].id,
          actorId: a.user.id,
          via: a.user.via ?? null,
          changes: newAssignees(fields, {}, r.props)
            .map((c) => ({ ...c, userIds: c.userIds.filter((u) => !r.agentAssigned.some((x) => x.field === c.field && x.conn.userId === u)) }))
            .filter((c) => c.userIds.length),
        }),
        ...r.agentAssigned
          .filter((x) => x.conn.key !== connectionKey(a.user))
          .map((x) => ({ workspaceId: coll.workspaceId, pageId: created[i].id, actorId: a.user.id, via: a.user.via ?? null, kind: 'task_assigned' as const, userIds: [x.conn.userId], field: x.field, connection: x.conn.key })),
      ]),
    )
    if (openToAll(chain[0])) {
      let hooks = 0
      for (const c of created) {
        const sent = await enqueueWebhookEvent(tx, { type: 'page_created', workspaceId: coll.workspaceId, pageId: c.id, actorId: a.user.id })
        hooks += sent
      }
      if (hooks > 0) queued = [...queued, 'webhook']
    }
    // Change feed (docs/adr/1650-*): the row is logged as added with it (and starts the database's
    // automations); a template body indexed after the commit follows as added sections.
    await recordPageEvents(created.map((c) => ({ pageId: c.id, kind: 'page_added' as const })), actorOf(a.user), tx)
    queued = [...queued, 'change']
    return created
  })
  let rows: Awaited<typeof written>
  try {
    rows = await sayWhatCanStart(() => written)
  } catch (err) {
    if (err instanceof AlreadyMade) return null
    throw err
  }
  outboxCommitted(queued)

  // Indexing after commit (best-effort, like instantiateTree): search, chunks, tags, tasks, links.
  // A body takes about 60 ms, so a large batch does not wait for all of them (docs/adr/2643-*).
  const bodies = rows.flatMap((row, i) => (prepared[i].state ? [{ id: row.id, state: prepared[i].state! }] : []))
  for (const b of bodies.slice(0, INDEXED_BEFORE_ANSWER)) await indexBody(b.id, b.state, a.user)
  const later = bodies.slice(INDEXED_BEFORE_ANSWER)
  if (later.length) {
    indexQueue = indexQueue.then(async () => {
      for (const b of later) await indexBody(b.id, b.state, a.user)
    })
  }
  const dtos = rows.map((row) => toRowDTO(row, { ...((row.props ?? {}) as Record<string, unknown>) }))
  // automatic values of the new rows (docs/adr/2140-*)
  await fillAuto(fields, dtos, rows, 'new')
  return {
    rows: dtos,
    fields,
    templateId: tpl?.id ?? null,
    ...(tpl?.aiHidden ? { aiHidden: true as const } : {}),
    ...(cursor ? { cursor: { pageId: rows[0].id, ...cursor } } : {}),
  }
}

// ---------------------------------------------------------------------------
// copies: duplicate a collection, save as / instantiate a structure template
// ---------------------------------------------------------------------------

/** Plain form of a row template inside a structure template tree (TNode.rowTemplates). */
export interface TRowTemplate {
  name: string
  icon: string | null
  title: string
  props: Record<string, unknown>
  /** base64 Yjs V1 update; missing = empty body */
  state?: string
  isDefault: boolean
  /** made from a row AI connections do not see */
  aiHidden?: true
}

/** Templates of these collections, for a snapshot. Person defaults other than 'me' are dropped. */
export async function snapshotRowTemplates(
  collectionIds: string[],
  fieldsOf: (collectionId: string) => CollectionField[],
): Promise<Map<string, TRowTemplate[]>> {
  const out = new Map<string, TRowTemplate[]>()
  if (collectionIds.length === 0) return out
  const rows = await db
    .select()
    .from(collectionRowTemplates)
    .where(and(inArray(collectionRowTemplates.collectionId, collectionIds), rowTemplateSeen()))
    .orderBy(asc(collectionRowTemplates.sortOrder), asc(collectionRowTemplates.createdAt), asc(collectionRowTemplates.id))
  for (const r of rows) {
    const fields = fieldsOf(r.collectionId)
    const persons = new Set(fields.filter((f) => f.type === 'person').map((f) => f.id))
    const props = { ...((r.props ?? {}) as Record<string, unknown>) }
    for (const k of Object.keys(props)) if (persons.has(k) && props[k] !== 'me') delete props[k]
    const list = out.get(r.collectionId) ?? []
    list.push({
      name: r.name,
      icon: r.icon,
      title: r.title,
      props,
      ...(r.state && r.state.length ? { state: Buffer.from(toV1(r.state)).toString('base64') } : {}),
      isDefault: r.isDefault,
      ...(r.aiHidden ? { aiHidden: true as const } : {}),
    })
    out.set(r.collectionId, list)
  }
  return out
}

/** Insert rows for TRowTemplate lists (inside the caller's transaction). At most one default each. */
export async function insertRowTemplates(
  tx: Pick<typeof db, 'insert'>,
  entries: { collectionId: string; templates: TRowTemplate[]; userId: string; remapHref?: (href: string) => string | null }[],
): Promise<void> {
  const values: (typeof collectionRowTemplates.$inferInsert)[] = []
  for (const e of entries) {
    let seenDefault = false
    e.templates.slice(0, ROW_TEMPLATES_MAX).forEach((t, i) => {
      let state: Buffer | null = t.state ? Buffer.from(t.state, 'base64') : null
      // Links between pages of a structure template point at the new pages; variables stay
      // (they are filled when a row is created, not when the structure is).
      if (state && e.remapHref) state = transformDocState(state, { render: (s) => ({ text: s }), remapHref: e.remapHref, wantCursor: false }).state
      const isDefault = t.isDefault && !seenDefault
      if (isDefault) seenDefault = true
      values.push({
        collectionId: e.collectionId,
        name: t.name.slice(0, 60) || 'Template',
        icon: t.icon,
        title: t.title.slice(0, 300),
        props: t.props,
        state,
        isDefault,
        aiHidden: t.aiHidden === true,
        sortOrder: (i + 1) * 1000,
        createdBy: e.userId,
      })
    })
  }
  for (let i = 0; i < values.length; i += 100) await tx.insert(collectionRowTemplates).values(values.slice(i, i + 100))
}

/**
 * Duplicate (POST /pages/:id/duplicate): copy the templates of copied collections inside Postgres
 * (old → new collection id map), like the page bodies. Links in the bodies keep pointing at the
 * originals, as in the copied pages (duplicate does not rewrite links).
 */
export async function copyRowTemplates(
  tx: Pick<typeof db, 'execute'>,
  idMap: Map<string, string>,
  collectionIds: string[],
  userId: string,
): Promise<void> {
  if (collectionIds.length === 0) return
  const map = JSON.stringify(Object.fromEntries(collectionIds.map((id) => [id, idMap.get(id)])))
  await tx.execute(sql`
    INSERT INTO collection_row_templates
      (collection_id, name, icon, title, props, state, is_default, ai_hidden, sort_order, created_by)
    SELECT m.new_id::uuid, t.name, t.icon, t.title, t.props, t.state, t.is_default, t.ai_hidden, t.sort_order, ${userId}
      FROM collection_row_templates t
      JOIN jsonb_each_text(${map}::jsonb) AS m(old_id, new_id) ON t.collection_id = m.old_id::uuid
     ${currentAi() ? sql`WHERE NOT t.ai_hidden` : sql``}
  `)
}
