/**
 * Chart aggregation (docs/adr/1602-*): group the rows of a collection (optionally through one of its
 * views' filters) or of a query block's result, and measure each group.
 *
 * Rows are read the way GET /pages/:id/collection reads them (children of the collection, live,
 * `visibleTo(viewer)`), but only the properties the chart needs are selected
 * (`jsonb_build_object`), inside a transaction with the collection query's statement timeout.
 * Relation cells are reduced to visible links and rollups computed by resolveRelations (only when
 * a relation or rollup field is involved); person groups are member names, never ids (C-L11). The
 * view filters, the keys and the measuring are the shared pure functions (packages/shared charts.ts),
 * so the web views and the chart agree on what a filter matches.
 *
 * query_rows' groupBy / measure (docs/adr/2870-*) read the same way through `groupRows`: its own
 * filter instead of a view's, the group optional, and the measure over all counted rows with it.
 *
 * A public viewer (share pages, routes/public.ts) reads `scope = 'shared'` rows and gets no
 * relation titles, like the public collection table (md/exporter.ts collectionTableMdShared).
 */
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import {
  aggregateItems,
  CHART_GROUP_TYPES,
  CHART_MEASURE_TYPES,
  CHART_TITLE_FIELD,
  chartMeasureOf,
  chartNumber,
  collectionKeys,
  dayInZone,
  formulaResultType,
  matchesViewFilter,
  viewFilterFieldIds,
  viewFilterOf,
  isAutoFieldType,
  isPersonLikeType,
  naturalOrder,
  queryCellKeys,
} from '@inkling/shared'
import type { ChartAggregateInput, ChartAxisDTO, ChartDataDTO, ChartDimension, ChartFn, ChartItem, ChartKey, ChartKeyDTO, ChartMeasure, CollectionField, ViewConfig } from '@inkling/shared'
import { db, pgCode, readTransaction } from '../db/index'
import { collections, pages, users } from '../db/schema'
import { AppError } from '../errors'
import { computeFormulas, isWorkspaceMember, resolveRelations } from '../collectionRelations'
import { visibleTo } from '../pageDto'
import { autoPropsSql } from '../collectionQuery/autoValues'
import { runWorkspaceQuery } from '../routes/query'
import { rangeCacheKey } from '../tokenRange'
import { currentConnectionKey } from '../agentAccess'
import { voteEpoch, workspaceVersion } from '../versions'
import { openToAllCond } from '../sight'

export const AGGREGATE_STATEMENT_TIMEOUT_MS = 3000
const CACHE_MAX = 200
const CACHE_TTL_MS = 60_000

/**
 * `ownVotes`: the answer goes to this person, so a view's filter "my vote" may use their votes. Never for a chart that
 * is made as a member and read by others: public pages, exports (docs/adr/2902-*).
 */
export type ChartViewer = { kind: 'user'; userId: string; ownVotes?: true } | { kind: 'public' }

export const invalidChart = (message: string) => new AppError(400, 'INVALID_CHART', message)

interface CacheEntry {
  at: number
  version: string
  result: ChartDataDTO
}
const cache = new Map<string, CacheEntry>()

function cacheGet(key: string, version: string): ChartDataDTO | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (hit.version !== version || Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key)
    return null
  }
  cache.delete(key)
  cache.set(key, hit)
  return hit.result
}

function cachePut(key: string, version: string, result: ChartDataDTO): void {
  cache.set(key, { at: Date.now(), version, result })
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

/** Tests: forget cached results. */
export function clearChartCache(): void {
  cache.clear()
}

type Dim = { field: CollectionField | typeof CHART_TITLE_FIELD; bucket?: ChartDimension['bucket'] }

/**
 * A formula groups and measures like a property of the type it yields (docs/adr/1827-*): number,
 * text, checkbox or date. The returned copy keeps the formula's id, so its computed value is read.
 */
export function asResultField(fields: CollectionField[], f: CollectionField): CollectionField {
  if (f.type !== 'formula') return f
  const t = formulaResultType(fields, f.id)
  return { id: f.id, name: f.name, type: t === 'boolean' ? 'checkbox' : t }
}

function resolveDimension(fields: CollectionField[], d: ChartDimension, what: string): Dim {
  if (d.field === CHART_TITLE_FIELD && !fields.some((f) => f.id === CHART_TITLE_FIELD)) return { field: CHART_TITLE_FIELD }
  const found = fields.find((x) => x.id === d.field)
  const f = found ? asResultField(fields, found) : undefined
  if (!f) throw invalidChart(`${what}: no property with id "${d.field}" in this collection`)
  if (!CHART_GROUP_TYPES.has(f.type)) throw invalidChart(`${what}: a ${f.type} property cannot group a chart`)
  if (d.bucket && f.type !== 'date' && f.type !== 'createdTime' && f.type !== 'editedTime') throw invalidChart(`${what}: day / week / month grouping needs a date property`)
  return { field: f, ...(d.bucket ? { bucket: d.bucket } : {}) }
}

function axis(dim: Dim): ChartAxisDTO {
  if (dim.field === CHART_TITLE_FIELD) return { field: CHART_TITLE_FIELD, name: 'Title', type: 'title' }
  return { field: dim.field.id, name: dim.field.name, type: dim.field.type, ...(dim.bucket ? { bucket: dim.bucket } : {}) }
}

export interface CollectionChartTarget {
  collectionId: string
  workspaceId: string
  title: string
  view?: { name: string; config: ViewConfig }
}

async function loadFields(collectionId: string): Promise<CollectionField[]> {
  const [def] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, collectionId)).limit(1)
  return (def?.fields ?? []) as CollectionField[]
}

/** Aggregate one collection for a viewer whose access to it the caller has checked. */
export async function aggregateCollection(
  target: CollectionChartTarget,
  input: Omit<ChartAggregateInput, 'source'>,
  viewer: ChartViewer,
  /** the viewer's IANA zone, for the day of created / edited time (docs/adr/2740-*); the server's when absent */
  timeZone?: string,
): Promise<ChartDataDTO> {
  const t0 = performance.now()
  const fields = await loadFields(target.collectionId)
  const group = resolveDimension(fields, input.groupBy, 'groupBy')
  const series = input.series ? resolveDimension(fields, input.series, 'series') : null
  const measure = chartMeasureOf(input)
  let measureField: CollectionField | null = null
  if (measure.fn !== 'count') {
    const m = fields.find((f) => f.id === measure.field)
    measureField = m ? asResultField(fields, m) : null
    if (!measureField) throw invalidChart(`measure: no property with id "${measure.field}" in this collection`)
    if (!CHART_MEASURE_TYPES.has(measureField.type)) throw invalidChart(`measure: ${measure.fn} needs a number property, "${measureField.name}" is ${measureField.type}`)
  }
  if (viewer.kind === 'public' && [group, series].some((d) => d && d.field !== CHART_TITLE_FIELD && d.field.type === 'relation')) {
    throw invalidChart('relation groups are not shown on public pages')
  }

  // the view's filter tree (OR groups, NOT; the flat list read as AND), the one evaluator the web uses (docs/adr/2142-*)
  const filter = viewFilterOf(target.view?.config)
  const version = `${await workspaceVersion(target.workspaceId)}|${voteEpoch(target.collectionId)}`
  const viewerKey = viewer.kind === 'user' ? `${viewer.userId}|${rangeCacheKey(viewer.userId)}|${currentConnectionKey() ? 'c' : ''}|${viewer.ownVotes ? 'v' : ''}` : 'public'
  const key = `c|${viewerKey}|${target.collectionId}|${JSON.stringify(input)}|${JSON.stringify(filter)}|${target.view?.name ?? ''}|${timeZone ?? ''}`
  const hit = cacheGet(key, version)
  if (hit) return { ...hit, cached: true }

  const items = await collectionItems(target, { fields, group, series, measureField, filter, timeZone }, viewer)
  const agg = aggregateItems(items, {
    fn: measure.fn,
    sort: input.sort,
    limit: input.limit,
    naturalGroups: naturalDim(group),
    naturalSeries: !!series && naturalDim(series),
  })
  const result: ChartDataDTO = {
    source: { type: 'collection', id: target.collectionId, title: target.title, ...(target.view ? { viewName: target.view.name } : {}) },
    group: axis(group),
    ...(series ? { series: axis(series) } : {}),
    measure: { fn: measure.fn, ...(measureField ? { field: measureField.id, name: measureField.name } : {}) },
    groups: agg.groups,
    ...(agg.seriesKeys ? { seriesKeys: agg.seriesKeys } : {}),
    values: agg.values,
    rowCount: items.length,
    omittedGroups: agg.omittedGroups,
    omittedSeries: agg.omittedSeries,
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
  }
  cachePut(key, version, result)
  return result
}

const naturalDim = (d: Dim) => d.field !== CHART_TITLE_FIELD && naturalOrder(d.field.type)

interface ItemsPlan {
  fields: CollectionField[]
  /** null: no groups, every row only counts and is measured (`groupRows` without groupBy) */
  group: Dim | null
  series: Dim | null
  measureField: CollectionField | null
  /** a view's filter tree, decided in memory */
  filter?: ReturnType<typeof viewFilterOf>
  /**
   * query_rows' filter: more conditions on the `pages` row, on top of the viewer's own rows, and the
   * source of those rows when a condition reads automatic values (its rowSource, also named pages)
   */
  rows?: { from: SQL; where: SQL }
  now?: Date
  /** whose day a created / edited time falls on (docs/adr/2740-*); the server's when absent */
  timeZone?: string
}

/** The viewer's rows of a collection that pass the filter, as chart items (one per row). */
async function collectionItems(target: CollectionChartTarget, plan: ItemsPlan, viewer: ChartViewer): Promise<ChartItem[]> {
  const { fields, group, series, measureField, filter } = plan
  const filterIds = viewFilterFieldIds(filter ?? null).filter((fid) => fields.some((x) => x.id === fid))
  // properties the chart reads; a rollup needs its relation
  const need = new Map<string, CollectionField>()
  const want = (f: CollectionField | typeof CHART_TITLE_FIELD | null | undefined) => {
    if (!f || f === CHART_TITLE_FIELD) return
    need.set(f.id, f)
    if (f.type === 'rollup' && f.rollup) {
      const rel = fields.find((x) => x.id === f.rollup!.relationFieldId)
      if (rel) need.set(rel.id, rel)
    }
  }
  want(group?.field)
  want(series?.field)
  want(measureField)
  for (const fid of filterIds) want(fields.find((x) => x.id === fid))
  // a formula may read any property of the row (and rollups): read the whole row then
  const formulaIds = new Set([group?.field, series?.field, measureField].filter((f): f is CollectionField => !!f && f !== CHART_TITLE_FIELD).map((f) => f.id))
  for (const fid of filterIds) formulaIds.add(fid)
  const withFormulas = fields.some((f) => f.type === 'formula' && formulaIds.has(f.id))
  if (withFormulas) for (const f of fields) need.set(f.id, f)
  const needed = [...need.values()]

  const storedSql: SQL = withFormulas
    ? sql`${pages.props}`
    : needed.length
    ? sql`jsonb_build_object(${sql.join(
        needed.map((f) => sql`${f.id}::text, ${pages.props} -> ${f.id}::text`),
        sql`, `,
      )})`
    : sql`'{}'::jsonb`
  // automatic values (docs/adr/2140-*) come from the page itself, never from props
  const autoNeeded = withFormulas ? fields : needed
  const propsSql: SQL = autoNeeded.some((f) => isAutoFieldType(f.type)) ? sql`(${storedSql} || ${autoPropsSql(autoNeeded, viewer.kind === 'user' && viewer.ownVotes ? viewer.userId : null)})` : storedSql
  const rowGate: SQL = viewer.kind === 'user' ? visibleTo(viewer.userId) : openToAllCond(pages.scope)

  let raw: { id: string; title: string | null; props: Record<string, unknown> | null }[]
  try {
    raw = await readTransaction(async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${AGGREGATE_STATEMENT_TIMEOUT_MS}`))
      await tx.execute(sql.raw('SET LOCAL jit = off'))
      return (await tx.execute(sql`
        SELECT ${pages.id} AS id, ${pages.title} AS title, ${propsSql} AS props
          FROM ${plan.rows?.from ?? sql`${pages}`}
         WHERE ${pages.parentId} = ${target.collectionId}::uuid
           AND ${pages.deletedAt} IS NULL
           AND ${rowGate}
           AND ${plan.rows?.where ?? sql`true`}
      `)) as unknown as typeof raw
    })
  } catch (err) {
    if (pgCode(err) === '57014') {
      throw new AppError(400, 'QUERY_TIMEOUT', plan.rows ? 'The query took too long; narrow the filter' : 'The chart took too long to compute; add a filter to its view')
    }
    throw err
  }

  const rows = raw.map((r) => {
    const props: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r.props ?? {})) if (v !== null) props[k] = v
    return { id: r.id, title: r.title ?? '', props }
  })

  const refTitles = new Map<string, string>()
  const relFields = needed.filter((f) => f.type === 'relation' || f.type === 'rollup')
  const now = plan.now ?? new Date()
  if (relFields.length) {
    if (viewer.kind === 'user') {
      // formulas are computed after the rollups they may read (docs/adr/1827-*)
      const { refs } = await resolveRelations(target.workspaceId, needed, rows, viewer.userId, { now })
      for (const [id, ref] of Object.entries(refs)) refTitles.set(id, ref.title)
    } else {
      // public: no linked titles; rollups are not computed (as the public table)
      for (const r of rows) for (const f of needed) if (f.type === 'rollup') delete r.props[f.id]
      if (withFormulas) computeFormulas(needed, rows, now)
    }
  } else if (withFormulas) {
    computeFormulas(needed, rows, now)
  }

  const dayOf = dayInZone(plan.timeZone)
  const kept = filter ? rows.filter((r) => matchesViewFilter(r.props, fields, filter, dayOf)) : rows

  const memberNames = new Map<string, string>()
  const people = [group?.field, series?.field].filter((f): f is CollectionField => !!f && f !== CHART_TITLE_FIELD && isPersonLikeType(f.type))
  if (people.length) {
    const ids = new Set<string>()
    for (const r of kept)
      for (const f of people) {
        const v = r.props[f.id]
        for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x)) ids.add(x)
      }
    if (ids.size) {
      // member names only (C-L11): a person cell holding any other user's id reveals nothing
      const us = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(inArray(users.id, [...ids]), isWorkspaceMember(target.workspaceId)))
      for (const u of us) memberNames.set(u.id, u.name)
    }
  }
  const resolvers = { memberName: (id: string) => memberNames.get(id), refTitle: (id: string) => refTitles.get(id), dayOf }

  const keysOf = (d: Dim, r: (typeof kept)[number]) => collectionKeys(d.field, d.field === CHART_TITLE_FIELD ? null : r.props[d.field.id], r.title, d.bucket, resolvers)
  return kept.map((r) => ({
    groups: group ? keysOf(group, r) : [],
    ...(series ? { series: keysOf(series, r) } : {}),
    value: measureField ? chartNumber(r.props[measureField.id]) : null,
  }))
}

export interface RowGroups {
  /** the grouped property; absent without groupBy */
  group?: ChartAxisDTO
  measure: { fn: ChartFn; name?: string }
  /** groups in order: how many rows each has and, for sum / avg / min / max, their number (null: no number in it) */
  groups: (ChartKeyDTO & { rows: number; value?: number | null })[]
  omittedGroups: number
  /** some row is in more than one group (multi-select, relation) */
  overlap: boolean
  /** counted rows, and the measure over all of them */
  rowCount: number
  value?: number | null
}

const ALL_ROWS: ChartKey = { key: 'all', label: 'all', order: 0 }

/**
 * Counts and measures for query_rows (docs/adr/2870-*): the rows `userId` can see that pass `rows`
 * (query_rows' conditions on the `pages` row), grouped like a chart. `groupBy` and `measure` name properties the
 * caller has checked. Not cached: the filter may read the clock and the connection.
 */
export async function groupRows(
  target: CollectionChartTarget,
  input: { groupBy?: ChartDimension; measure?: ChartMeasure; limit?: number; rows: { from: SQL; where: SQL }; now: Date },
  userId: string,
): Promise<RowGroups> {
  const fields = await loadFields(target.collectionId)
  const group = input.groupBy ? resolveDimension(fields, input.groupBy, 'groupBy') : null
  const measure = chartMeasureOf(input)
  const m = measure.fn === 'count' ? undefined : fields.find((f) => f.id === measure.field)
  const measureField = m ? asResultField(fields, m) : null
  if (measure.fn !== 'count' && !measureField) throw invalidChart(`measure: no property with id "${measure.field}" in this collection`)
  const items = await collectionItems(target, { fields, group, series: null, measureField, rows: input.rows, now: input.now }, { kind: 'user', userId })
  const all = aggregateItems(items.map((it) => ({ groups: [ALL_ROWS], value: it.value })), { fn: measure.fn, naturalGroups: true })
  const overall = measureField ? { value: (all.values as (number | null)[])[0] ?? (measure.fn === 'sum' ? 0 : null) } : {}
  const head = { measure: { fn: measure.fn, ...(m ? { name: m.name } : {}) }, rowCount: items.length, ...overall }
  if (!group) return { ...head, groups: [], omittedGroups: 0, overlap: false }
  const agg = aggregateItems(items, { fn: measure.fn, limit: input.limit, naturalGroups: naturalDim(group) })
  // the rows of each shown group, next to its measured number
  const n = new Map<string | null, number>()
  for (const it of items) for (const g of it.groups) n.set(g.key, (n.get(g.key) ?? 0) + 1)
  return {
    ...head,
    group: axis(group),
    groups: agg.groups.map((g, i) => ({ ...g, rows: n.get(g.key) ?? 0, ...(measureField ? { value: (agg.values as (number | null)[])[i] } : {}) })),
    omittedGroups: agg.omittedGroups,
    overlap: items.some((it) => it.groups.length > 1),
  }
}

/** The column of a query result named by a dimension (case-insensitive; 'title' = the row's page). */
function columnIndex(columns: string[], name: string): number | 'title' | -1 {
  const i = columns.findIndex((c) => c === name)
  if (i >= 0) return i
  const j = columns.findIndex((c) => c.toLowerCase() === name.toLowerCase())
  if (j >= 0) return j
  return name.toLowerCase() === CHART_TITLE_FIELD ? 'title' : -1
}

/** Aggregate a query block's result (run as the viewer, in a workspace whose membership is checked). */
export async function aggregateQuery(
  userId: string,
  workspaceId: string,
  query: string,
  input: Omit<ChartAggregateInput, 'source'>,
  today: string,
  tz: number,
  /** Receives the pages whose rows or titles the chart shows (`exportFor`). */
  used?: Set<string>,
): Promise<ChartDataDTO> {
  const t0 = performance.now()
  const res = await runWorkspaceQuery(userId, workspaceId, query, today, tz)
  const cols = res.type === 'LIST' && res.columns.length === 0 ? [] : res.columns
  const pick = (d: ChartDimension, what: string) => {
    const at = columnIndex(cols, d.field)
    if (at === -1) {
      throw invalidChart(`${what}: the query has no column "${d.field}" (columns: ${['title', ...cols].map((c) => `"${c}"`).join(', ')})`)
    }
    return at
  }
  const gi = pick(input.groupBy, 'groupBy')
  const si = input.series ? pick(input.series, 'series') : null
  const measure = chartMeasureOf(input)
  const mi = measure.fn === 'count' ? null : pick({ field: measure.field! }, 'measure')
  const cell = (row: (typeof res.rows)[number], at: number | 'title') => (at === 'title' ? { ref: 'page', pageId: row.pageId, title: row.title } : row.cells[at])
  const items: ChartItem[] = res.rows.map((row) => ({
    groups: queryCellKeys(cell(row, gi), input.groupBy.bucket),
    ...(si !== null ? { series: queryCellKeys(cell(row, si), input.series?.bucket) } : {}),
    value: mi === null ? null : chartNumber(cell(row, mi)),
  }))
  if (used) {
    for (const row of res.rows) {
      used.add(row.pageId)
      for (const at of [gi, si]) {
        const v = at === null ? null : cell(row, at)
        for (const c of Array.isArray(v) ? v : [v]) {
          const o = c as { ref?: unknown; pageId?: unknown } | null | undefined
          if (o && typeof o === 'object' && o.ref === 'page' && typeof o.pageId === 'string') used.add(o.pageId)
        }
      }
    }
  }
  const dated = (bucket: unknown, at: number | 'title') => !!bucket || (at !== 'title' && res.rows.length > 0 && res.rows.every((r) => typeof r.cells[at] !== 'string' || /^\d{4}-\d{2}-\d{2}/.test(r.cells[at] as string)))
  const agg = aggregateItems(items, {
    fn: measure.fn,
    sort: input.sort,
    limit: input.limit,
    naturalGroups: dated(input.groupBy.bucket, gi),
    naturalSeries: si !== null && dated(input.series?.bucket, si),
  })
  const colName = (at: number | 'title') => (at === 'title' ? 'Title' : cols[at])
  return {
    source: { type: 'query' },
    group: { field: input.groupBy.field, name: colName(gi), type: 'column', ...(input.groupBy.bucket ? { bucket: input.groupBy.bucket } : {}) },
    ...(si !== null && input.series ? { series: { field: input.series.field, name: colName(si), type: 'column', ...(input.series.bucket ? { bucket: input.series.bucket } : {}) } } : {}),
    measure: { fn: measure.fn, ...(mi !== null ? { field: measure.field, name: colName(mi) } : {}) },
    groups: agg.groups,
    ...(agg.seriesKeys ? { seriesKeys: agg.seriesKeys } : {}),
    values: agg.values,
    rowCount: res.rows.length,
    omittedGroups: agg.omittedGroups,
    omittedSeries: agg.omittedSeries,
    ...(res.truncated ? { truncated: true } : {}),
    elapsedMs: Math.round((performance.now() - t0) * 10) / 10,
    ...(res.cached ? { cached: true } : {}),
  }
}
