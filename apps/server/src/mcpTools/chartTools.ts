/**
 * Chart tools (docs/adr/1606-*): create_chart and create_view, and the data line read_page prints
 * under each chart token.
 *
 * create_chart writes nothing of its own: it maps names to ids, checks the config with the shared
 * schema and the data once through the aggregate route (as the token's user), then writes the
 * chart token through the routes patch_section / update_page use (POST /pages/:id/section, or
 * POST /pages/:id/content to append to the page). So the suggestion mode, edit policy, auto-accept
 * rules, locks and claims of 0.12 apply unchanged, and the token is parsed by the same notation
 * code as any other (md/notation.ts). create_view is POST /pages/:id/collection/views with the
 * new optional `config`, or, with `view`, PATCH /collection-views/:id with only the settings that
 * change (`configPatch`, docs/adr/2910-*).
 */
import { z } from 'zod'
import {
  CHART_BUCKETS,
  CHART_FNS,
  CHART_KINDS,
  CHART_SORTS,
  CHART_TITLE_FIELD,
  canonicalChartConfig,
  chartAggregateInput,
  chartBlockConfigSchema,
  chartOptionsSchema,
  chartSettingsSchema,
  chartSummaryLine,
  defaultFormSettings,
  FORM_FIELD_TYPES,
  formSettingsSchema,
  viewConfigPatchSchema,
  viewConfigSchema,
  viewFilterOf,
  viewTypeSchema,
} from '@inkling/shared'
import type { ChartBlockConfig, ChartDataDTO, ChartSettings, CollectionField, CollectionViewDTO, SuggestionDTO, ViewConfig, ViewConfigPatch } from '@inkling/shared'
import { AfterWrite, call, text, ToolError, wrapWrite, idArg } from './core'
import type { McpServer, ToolCtx } from './core'
import { contextAfterWrite, runAsConnection, withApplies } from './agentContext'
import { suggestionMadeText } from './collabTools'
import { cleanText, wrapUntrusted } from './trust'
import { findVisiblePage } from '../pageDto'

/** Charts annotated per read (each is one aggregate). */
const MAX_ANNOTATED = 20
const TOKEN_LINE = /^([ \t>]*)<!--[ \t]*inkling:chart[ \t]+(\{.*\})[ \t]*-->[ \t]*$/gm

/** Text that can sit inside an HTML comment (no `--`, one line). */
function commentSafe(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/-{2,}/g, (m) => m.split('').join(' '))
}

/** JSON for a token line: no `--` (so no `-->`) and no line breaks, as md/notation.ts writes it. */
function tokenJson(value: unknown): string {
  return JSON.stringify(value).replace(/--/g, '-\\u002d').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
}

async function aggregateFor(ctx: ToolCtx, workspaceId: string, cfg: ChartBlockConfig): Promise<{ data?: ChartDataDTO; error?: string }> {
  const res = await call(ctx, 'POST', `/api/workspaces/${workspaceId}/charts/aggregate`, {
    json: chartAggregateInput(cfg),
    passStatuses: [400, 403, 404],
  })
  if (res.statusCode === 200) return { data: res.json() as ChartDataDTO }
  if (res.statusCode === 404 || res.statusCode === 403) return { error: 'its data source is not visible to you (or was deleted)' }
  const body = res.json() as { error?: { message?: string } }
  return { error: body.error?.message ?? `HTTP ${res.statusCode}` }
}

/**
 * Under each chart token of a page read, one comment line with the chart's numbers for this
 * reader: `<!-- inkling:chart-data count by Status: Done 12, Todo 3 (15 rows) -->`. The line is an
 * HTML comment that is not a token, so writing the Markdown back drops it (the chart is unchanged).
 */
export async function annotateCharts(ctx: ToolCtx, workspaceId: string, markdown: string): Promise<string> {
  if (!markdown.includes('inkling:chart')) return markdown
  const lines = [...markdown.matchAll(TOKEN_LINE)].slice(0, MAX_ANNOTATED)
  if (!lines.length) return markdown
  const notes = new Map<string, string>()
  for (const m of lines) {
    if (notes.has(m[0])) continue
    let raw: unknown
    try {
      raw = JSON.parse(m[2])
    } catch {
      continue
    }
    const parsed = chartBlockConfigSchema.safeParse(raw)
    let note: string
    if (!parsed.success) note = 'not set up yet'
    else {
      const r = await aggregateFor(ctx, workspaceId, parsed.data)
      note = r.data ? chartSummaryLine(r.data) : `unavailable: ${r.error}`
    }
    notes.set(m[0], `${m[1]}<!-- inkling:chart-data ${commentSafe(note)} -->`)
  }
  return markdown.replace(TOKEN_LINE, (line) => (notes.has(line) ? `${line}\n${notes.get(line)}` : line))
}

const dimSpec = z.string().trim().min(1).max(200)

interface CollectionDef {
  pageId: string
  fields: CollectionField[]
  views: CollectionViewDTO[]
}

type FormArgs = {
  title?: string
  description?: string
  fields: { property: string; required?: boolean; description?: string }[]
  submitLabel?: string
  successMessage?: string
  closesAt?: string
}

/** Form settings from names (docs/adr/1820-*): properties by name or id, 'title' for the row title. */
function toFormSettings(fields: CollectionField[], a: FormArgs) {
  const seen = new Set<string>()
  const out = a.fields.map((q) => {
    const id = fieldId(fields, q.property, 'form.fields')
    const f = fields.find((x) => x.id === id)
    if (f && !FORM_FIELD_TYPES.has(f.type)) {
      throw new ToolError(`form.fields: "${cleanText(f.name)}" is a ${f.type} property; a form asks for text, number, select, multiSelect, date, checkbox, url or person. Nothing was written.`)
    }
    if (seen.has(id)) throw new ToolError(`form.fields: "${cleanText(q.property)}" is listed twice. Nothing was written.`)
    seen.add(id)
    return { fieldId: id, ...(q.required ? { required: true } : {}), ...(q.description ? { description: q.description } : {}) }
  })
  const r = formSettingsSchema.safeParse({ ...a, fields: out })
  if (!r.success) throw new ToolError(`Invalid form settings: ${r.error.issues[0]?.message ?? 'bad settings'}. Nothing was written.`)
  return r.data
}

export async function loadCollection(ctx: ToolCtx, collectionId: string): Promise<CollectionDef> {
  try {
    const res = await call(ctx, 'GET', `/api/pages/${collectionId}/collection`, { query: { rows: '0' } })
    return (res.json() as { collection: CollectionDef }).collection
  } catch {
    throw new ToolError(`Collection ${collectionId} not found (not a collection you can see). Nothing was written.`)
  }
}

/** A view by id or (case-insensitive) name. */
function findView(def: CollectionDef, ref: string): CollectionViewDTO {
  const byName = def.views.filter((x) => x.name.toLowerCase() === ref.toLowerCase())
  const v = def.views.find((x) => x.id === ref) ?? byName[0]
  if (!v) throw new ToolError(`View "${cleanText(ref)}" not found; views: ${def.views.map((x) => `"${cleanText(x.name)}"`).join(', ')}. Nothing was written.`)
  if (v.id !== ref && byName.length > 1) throw new ToolError(`${byName.length} views are named "${cleanText(ref)}"; pass an id: ${byName.map((x) => `${x.id} (${x.type})`).join(', ')}. Nothing was written.`)
  return v
}

const FIELD_REFS = new Set(['fieldId', 'groupByFieldId', 'dateFieldId', 'startFieldId', 'endFieldId', 'field'])
const FIELD_LISTS = new Set(['hiddenFields', 'columnOrder', 'cardFieldIds'])

/** View settings with property and option names instead of ids: the form create_view takes (docs/adr/2910-*). */
export function settingsByName(fields: CollectionField[], config: object): Record<string, unknown> {
  const nameOf = (id: unknown) => {
    const f = fields.find((x) => x.id === id)
    if (!f) return id
    // a name that is not unique, or that reads as the row title, would come back as something else
    const plain = f.name.toLowerCase() !== CHART_TITLE_FIELD && fields.filter((x) => x.name.toLowerCase() === f.name.toLowerCase()).length === 1
    return plain ? f.name : `#${f.id}`
  }
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === 'string') return FIELD_REFS.has(key) ? nameOf(v) : v
    // a removed property stays in the stored lists; it has no name to send back
    if (Array.isArray(v)) return FIELD_LISTS.has(key) ? v.filter((x) => fields.some((f) => f.id === x)).map(nameOf) : v.map((x) => walk(x, ''))
    if (!v || typeof v !== 'object') return v
    const o = v as Record<string, unknown>
    if (key === 'columnWidths') return Object.fromEntries(Object.entries(o).map(([k, x]) => [String(nameOf(k)), x]))
    const out = Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x, k)]))
    const option = fields.find((f) => f.id === o.fieldId)?.options?.find((x) => x.id === o.value)
    return option ? { ...out, value: option.name } : out
  }
  return walk(config, '') as Record<string, unknown>
}

/** `Views` of query_rows describe=true: one line per view, its settings as create_view takes them. */
export function viewLines(def: Pick<CollectionDef, 'fields' | 'views'>): string[] {
  return [
    'Views (create_view view=<name or id> changes one):',
    ...def.views.map((v) => {
      // widths say nothing about what the view shows
      const { columnWidths: _w, titleWidth: _t, ...config } = v.config
      const settings = Object.keys(config).length ? ` ${JSON.stringify(settingsByName(def.fields, config))}` : ''
      return `- ${cleanText(v.name)} (${v.type})${def.views.filter((x) => x.name.toLowerCase() === v.name.toLowerCase()).length > 1 ? ` ${v.id}` : ''}${settings}`
    }),
  ]
}

/** A property by id (`#id` as the tools print it, or bare) or (case-insensitive) name; 'title' is the row title. */
function fieldId(fields: CollectionField[], raw: string, what: string): string {
  const ref = raw.trim()
  const byId = fields.find((f) => f.id === ref || `#${f.id}` === ref)
  if (byId) return byId.id
  const byName = fields.filter((f) => f.name.toLowerCase() === ref.toLowerCase())
  if (byName.length === 1) return byName[0].id
  if (ref.toLowerCase() === CHART_TITLE_FIELD) return CHART_TITLE_FIELD
  const names = fields.map((f) => `"${cleanText(f.name)}" (${f.type})`).join(', ')
  throw new ToolError(`${what}: no property "${cleanText(ref)}"${byName.length > 1 ? ' (several have that name; pass its id)' : ''}. Properties: ${names || '(none)'}, or "title". Nothing was written.`)
}

/**
 * A view filter's value on a select / multiSelect property: rows store option ids, so an option
 * name (case-insensitive) becomes its id. A value that already is an option id is kept as it is
 * (views the web app saved); an unknown name is refused with the options. Only the comparisons that
 * read ids are mapped: eq / ne, and contains on multiSelect.
 */
function optionFilterValue(fields: CollectionField[], c: Record<string, unknown>, what: string): Record<string, unknown> {
  const f = fields.find((x) => x.id === c.fieldId)
  if (!f || (f.type !== 'select' && f.type !== 'multiSelect') || typeof c.value !== 'string' || !c.value.trim()) return c
  if (!(c.op === 'eq' || c.op === 'ne' || (c.op === 'contains' && f.type === 'multiSelect'))) return c
  const opts = f.options ?? []
  if (opts.some((o) => o.id === c.value)) return c
  const name = c.value.trim().toLowerCase()
  const hit = opts.find((o) => o.name.toLowerCase() === name)
  if (hit) return { ...c, value: hit.id }
  const names = opts.map((o) => `"${cleanText(o.name)}"`).join(', ')
  throw new ToolError(`${what}: "${cleanText(f.name)}" has no option "${cleanText(c.value)}". Options: ${names || '(none)'}. Nothing was written.`)
}

/** `filters` (flat list) and `filter` (tree, docs/adr/2142-*) of a view config: names → ids. */
function mapViewFilters(fields: CollectionField[], c: Record<string, unknown>, id: (ref: unknown, what: string) => unknown): void {
  const cond = (x: unknown, what: string) =>
    x && typeof x === 'object' && !Array.isArray(x) ? optionFilterValue(fields, { ...x, fieldId: id((x as Record<string, unknown>).fieldId, `${what}.fieldId`) }, what) : x
  if (Array.isArray(c.filters)) c.filters = c.filters.map((x) => cond(x, 'filters'))
  const tree = c.filter as { items?: unknown } | undefined
  if (tree && typeof tree === 'object' && Array.isArray(tree.items)) {
    c.filter = {
      ...tree,
      items: tree.items.map((x) =>
        x && typeof x === 'object' && Array.isArray((x as { items?: unknown }).items)
          ? { ...x, items: ((x as { items: unknown[] }).items).map((y) => cond(y, 'filter')) }
          : cond(x, 'filter'),
      ),
    }
  }
}

/** A config key the server does not know would be dropped without a word (0.28.1): refuse it with the keys there are. */
function assertViewKeys(c: Record<string, unknown>): void {
  const known = Object.keys(viewConfigSchema.shape)
  const bad = Object.keys(c).filter((k) => !known.includes(k))
  if (!bad.length) return
  throw new ToolError(`config: unknown key ${bad.map((k) => `"${cleanText(k)}"`).join(', ')}. Keys: ${known.join(', ')}. Nothing was written.`)
}

/**
 * hiddenFields, columnOrder, cardFieldIds and the keys of columnWidths: names → ids (0.28.1; before, a
 * name was stored as it was and matched no column). The row title is not one of these columns.
 */
function mapViewColumns(fields: CollectionField[], c: Record<string, unknown>): void {
  const column = (ref: unknown, what: string) => {
    if (typeof ref !== 'string') return ref
    const id = fieldId(fields, ref, what)
    if (id !== CHART_TITLE_FIELD) return id
    throw new ToolError(`${what}: the row title is always shown first and is not a property${what === 'columnWidths' ? ' (its width is titleWidth)' : ''}; leave it out. Nothing was written.`)
  }
  for (const k of ['hiddenFields', 'columnOrder', 'cardFieldIds']) {
    if (Array.isArray(c[k])) c[k] = [...new Set((c[k] as unknown[]).map((x) => column(x, k)))]
  }
  const w = c.columnWidths
  if (w && typeof w === 'object' && !Array.isArray(w)) {
    c.columnWidths = Object.fromEntries(Object.entries(w).map(([k, v]) => [column(k, 'columnWidths'), v]))
  }
}

/** `chart` and `form` given inside config, as query_rows describe=true prints them: names → ids. */
function mapViewParts(fields: CollectionField[], c: Record<string, unknown>): void {
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  const ref = (o: unknown, key: string, what: string) => (isObject(o) && typeof o[key] === 'string' ? { ...o, [key]: fieldId(fields, o[key], what) } : o)
  if (isObject(c.chart)) {
    const parts = ['groupBy', 'series', 'measure'].filter((k) => c.chart && k in (c.chart as object))
    c.chart = { ...c.chart, ...Object.fromEntries(parts.map((k) => [k, ref((c.chart as Record<string, unknown>)[k], 'field', `chart.${k}`)])) }
  }
  if (isObject(c.form) && Array.isArray(c.form.fields)) c.form = { ...c.form, fields: c.form.fields.map((q) => ref(q, 'fieldId', 'form.fields')) }
}

/**
 * A chart through a filtered view that came back empty: say whether the filter is why, with the
 * rows the collection has without it (one more aggregate, only in this case).
 */
async function emptyFilterNote(ctx: ToolCtx, workspaceId: string, cfg: ChartBlockConfig, data: ChartDataDTO, view: CollectionViewDTO | undefined): Promise<string> {
  if (data.rowCount > 0 || cfg.source.type !== 'collection' || !view || !viewFilterOf(view.config)) return ''
  const all = await aggregateFor(ctx, workspaceId, { ...cfg, source: { type: 'collection', collectionId: cfg.source.collectionId } })
  const n = all.data?.rowCount ?? 0
  return n > 0 ? `\nnote: no rows match the view's filter (${n} row${n === 1 ? '' : 's'} without it)` : ''
}

const settingsInput = {
  kind: z.enum(CHART_KINDS).describe('barH is horizontal; heatmap needs series'),
  groupBy: dimSpec.describe('Property (name or id, "title" for the row title) or query column to group by'),
  bucket: z.enum(CHART_BUCKETS).optional().describe('date grouping'),
  series: dimSpec.optional().describe('Second grouping (stacked / grouped bars, several lines)'),
  seriesBucket: z.enum(CHART_BUCKETS).optional(),
  measure: z.enum(CHART_FNS).optional().describe('count (default), or an aggregate of measureField'),
  measureField: dimSpec.optional().describe('Number property (or query column) for sum / avg / min / max'),
  sort: z.enum(CHART_SORTS).optional().describe('auto (default): option / date order, else largest first'),
  limit: z.number().int().min(1).max(100).optional().describe('Groups drawn at most (default 12 for pies, 30 otherwise)'),
  title: z.string().trim().max(120).optional(),
  options: chartOptionsSchema.optional().describe('Chart library options, e.g. {"showLabels": false, "unit": "h"}'),
}
type SettingsArgs = {
  kind: ChartSettings['kind']
  groupBy: string
  bucket?: (typeof CHART_BUCKETS)[number]
  series?: string
  seriesBucket?: (typeof CHART_BUCKETS)[number]
  measure?: (typeof CHART_FNS)[number]
  measureField?: string
  sort?: (typeof CHART_SORTS)[number]
  limit?: number
  title?: string
  options?: Record<string, unknown>
}

/** Agent arguments → chart settings, names mapped to ids with `map` (identity for query columns). */
function toSettings(a: SettingsArgs, map: (ref: string, what: string) => string): ChartSettings {
  const measure = a.measure ?? 'count'
  if (measure !== 'count' && !a.measureField) throw new ToolError(`measure=${measure} needs measureField (a number property). Nothing was written.`)
  const s = {
    kind: a.kind,
    groupBy: { field: map(a.groupBy, 'groupBy'), ...(a.bucket ? { bucket: a.bucket } : {}) },
    ...(a.series ? { series: { field: map(a.series, 'series'), ...(a.seriesBucket ? { bucket: a.seriesBucket } : {}) } } : {}),
    ...(measure !== 'count' ? { measure: { fn: measure, field: map(a.measureField!, 'measureField') } } : {}),
    ...(a.sort ? { sort: a.sort } : {}),
    ...(a.limit ? { limit: a.limit } : {}),
    ...(a.title ? { title: a.title } : {}),
    ...(a.options ? { options: a.options } : {}),
  }
  const r = chartSettingsSchema.safeParse(s)
  if (!r.success) throw new ToolError(`Invalid chart: ${r.error.issues[0]?.message ?? 'bad settings'}. Nothing was written.`)
  return r.data
}

export function registerChartTools(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'create_chart',
    {
      title: 'Create chart',
      description:
        'Insert a chart block into a document page. Its data is a collection (optionally through one of its views\' filters) or a ' +
        'query block query, grouped by a property and counted or summed — always computed for whoever looks, never stored. ' +
        'Properties by name. section = §anchor to put it at the end of that section (placement=start: right after its heading, ' +
        'after: as new content after the section); without section it is appended to the page. Like patch_section, it may be ' +
        'kept as a suggestion (suggest=true, or the page/workspace policy). read_page shows charts as `<!-- inkling:chart {…} -->` ' +
        'with a data line under it.',
      inputSchema: {
        pageId: idArg('page').describe('Document page to insert into'),
        section: z.string().trim().min(1).max(500).optional().describe('Section anchor; omit to append to the page'),
        placement: z.enum(['end', 'start', 'after']).optional().describe('In the section: end (default), start, or after the section'),
        collectionId: idArg('page').optional().describe('Data source: a collection (use this or query)'),
        view: z.string().trim().min(1).max(100).optional().describe("Use this view's filters (view name or id of the collection)"),
        query: z.string().trim().min(1).max(2000).optional().describe('Data source: a query block query, e.g. TABLE Status, Points FROM "Roadmap"'),
        ...settingsInput,
        suggest: z.boolean().optional().describe('true: leave it as a suggestion for a person (needs section)'),
      },
    },
    wrapWrite(ctx, async (args: SettingsArgs & { pageId: string; section?: string; placement?: 'end' | 'start' | 'after'; collectionId?: string; view?: string; query?: string; suggest?: boolean }) => {
      if (!!args.collectionId === !!args.query) throw new ToolError('Give exactly one data source: collectionId or query. Nothing was written.')
      if (args.suggest && !args.section) throw new ToolError('suggest needs a section (§anchor) to suggest into. Nothing was written.')
      // as this connection (range, agent blocks): a page outside them reads as not found (C-mcp I1)
      const page = await runAsConnection(ctx, () => findVisiblePage(args.pageId, ctx.user.id))
      if (!page) throw new ToolError('Page not found or not visible to you; use find_context to get a valid id. Nothing was written.')
      if (page.kind !== 'doc') throw new ToolError(`Charts go into document pages; this page is a ${page.kind}. For a collection use create_view(type="chart"). Nothing was written.`)

      let cfg: ChartBlockConfig
      let chartView: CollectionViewDTO | undefined
      if (args.collectionId) {
        const def = await loadCollection(ctx, args.collectionId)
        let viewId: string | undefined
        if (args.view) {
          const v = findView(def, args.view)
          viewId = v.id
          chartView = v
        }
        const settings = toSettings(args, (ref, what) => fieldId(def.fields, ref, what))
        cfg = { source: { type: 'collection', collectionId: def.pageId, ...(viewId ? { viewId } : {}) }, ...settings }
      } else {
        cfg = { source: { type: 'query', query: args.query! }, ...toSettings(args, (ref) => ref) }
      }
      cfg = canonicalChartConfig(chartBlockConfigSchema.parse(cfg))

      // the data once, as this user: a source they cannot see or a bad field writes nothing
      const check = await aggregateFor(ctx, page.workspaceId, cfg)
      if (!check.data) throw new ToolError(`Cannot chart this: ${cleanText(check.error ?? '')}. Nothing was written.`)
      const emptyNote = await emptyFilterNote(ctx, page.workspaceId, cfg, check.data, chartView)

      const markdown = `<!-- inkling:chart ${tokenJson(cfg)} -->`
      let written
      if (args.section) {
        const mode = args.placement === 'start' ? 'prepend' : args.placement === 'after' ? 'insert_after' : 'append'
        written = await call(ctx, 'POST', `/api/pages/${page.id}/section`, {
          json: { ref: args.section, markdown, mode, ...(args.suggest ? { suggest: true } : {}) },
        })
      } else {
        written = await call(ctx, 'POST', `/api/pages/${page.id}/content`, { json: { markdown, mode: 'append' } })
      }
      if (written.statusCode === 202) return text(suggestionMadeText((written.json() as { suggestion: SuggestionDTO }).suggestion))
      const done = new AfterWrite()
      const ac = await contextAfterWrite(ctx, [page.id], done)
      const where = args.section ? `§${(written.json() as { section?: { anchor: string } | null }).section?.anchor ?? args.section}` : 'the end of the page'
      return text(
        withApplies(
          ac,
          `Chart inserted at ${where}.\ndata: ` +
            wrapUntrusted(chartSummaryLine(check.data), { source: 'page', id: page.id }) +
            emptyNote +
            `\ntoken: ${markdown}` +
            done.tail(),
        ),
      )
    }),
  )

  server.registerTool(
    'create_view',
    {
      title: 'Create view',
      description:
        'Add a view to a collection, or change one (view): only what you pass changes, null clears a setting. ' +
        'In config, property names go wherever a field id does. type=chart needs chart; it draws the ' +
        "rows the view's filters keep. type=form takes form (default: the title and the first properties); " +
        'a form adds rows, and an owner or admin turns on its public link in the app.',
      inputSchema: {
        collectionId: idArg('page'),
        view: z.string().trim().min(1).max(100).optional().describe('Name or id of the view to change'),
        type: viewTypeSchema.optional().describe('For a new view'),
        name: z.string().trim().min(1).max(60).optional(),
        config: z.record(z.string(), z.unknown()).optional().describe('sorts, filters, groupByFieldId, hiddenFields, columnOrder, …'),
        // create_chart's settings, checked in the handler (docs/adr/1945-*: one copy in the tool list)
        chart: z.record(z.string(), z.unknown()).optional().describe("create_chart's settings: kind, groupBy, bucket, series, measure, measureField, sort, limit, title, options"),
        form: z
          .object({
            title: z.string().max(200).optional(),
            description: z.string().max(2000).optional(),
            fields: z
              .array(
                z.object({
                  property: z.string().min(1).max(60).describe('Property name or id, or "title" for the row title'),
                  required: z.boolean().optional(),
                  description: z.string().max(500).optional().describe('Help text under the question'),
                }),
              )
              .max(50),
            submitLabel: z.string().max(60).optional(),
            successMessage: z.string().max(500).optional(),
            closesAt: z.string().max(40).optional().describe('ISO time with offset: the public link stops then'),
          })
          .optional()
          .describe('type=form: the questions, in order (text, number, select, multiSelect, date, checkbox, url, person)'),
      },
    },
    wrapWrite(ctx, async ({ collectionId, view: viewRef, type: typeArg, name, config, chart: chartRaw, form }: { collectionId: string; view?: string; type?: z.infer<typeof viewTypeSchema>; name?: string; config?: Record<string, unknown>; chart?: Record<string, unknown>; form?: FormArgs }) => {
      let chart: SettingsArgs | undefined
      if (chartRaw) {
        const p = z.object(settingsInput).safeParse(chartRaw)
        if (!p.success) {
          const i = p.error.issues[0]
          throw new ToolError(`Invalid chart settings: ${i ? `${i.path.join('.')}: ${i.message}` : 'bad settings'}. Nothing was written.`)
        }
        chart = p.data as SettingsArgs
      }
      if (!viewRef && (!typeArg || !name)) throw new ToolError('a new view needs type and name; to change one, pass view (its name or id). Nothing was written.')
      const def = await loadCollection(ctx, collectionId)
      const old = viewRef ? findView(def, viewRef) : null
      if (old && typeArg && typeArg !== old.type) throw new ToolError(`"${cleanText(old.name)}" is a ${old.type} view and stays one; add a ${typeArg} view instead. Nothing was written.`)
      if (old && !name && !Object.keys(config ?? {}).length && !chart && !form) throw new ToolError('Nothing to change: pass name, config, chart or form')
      const type = old?.type ?? typeArg!
      if (chart && type !== 'chart') throw new ToolError('chart settings are for type="chart". Nothing was written.')
      if (form && type !== 'form') throw new ToolError('form settings are for type="form". Nothing was written.')
      if (type === 'chart' && !chart && !config?.chart && !old) throw new ToolError('type="chart" needs chart settings (at least kind and groupBy). Nothing was written.')
      const id = (ref: unknown, what: string) => (typeof ref === 'string' ? fieldId(def.fields, ref, what) : ref)
      const c: Record<string, unknown> = { ...(config ?? {}) }
      assertViewKeys(c)
      for (const k of ['groupByFieldId', 'dateFieldId', 'startFieldId', 'endFieldId']) if (c[k] != null) c[k] = id(c[k], k)
      mapViewColumns(def.fields, c)
      if (Array.isArray(c.sorts)) c.sorts = (c.sorts as Record<string, unknown>[]).map((x) => (x && typeof x === 'object' ? { ...x, fieldId: id(x.fieldId, 'sorts.fieldId') } : x))
      // filter values on select / multiSelect: option names → ids, as rows store them
      mapViewFilters(def.fields, c, id)
      mapViewParts(def.fields, c)
      if (chart) c.chart = canonicalChartConfig(toSettings(chart, (ref, what) => fieldId(def.fields, ref, what)))
      // of a form, what is not passed stays (its closing date, docs/adr/2811-*)
      if (form) c.form = { ...old?.config.form, ...toFormSettings(def.fields, form) }
      else if (type === 'form' && !old && !c.form) c.form = defaultFormSettings(def.fields)
      // a tree wins over a flat list, so one of them replaces the other (docs/adr/2142-*)
      if (old && 'filters' in c && !('filter' in c)) c.filter = null
      else if (old && 'filter' in c && !('filters' in c)) c.filters = null
      const parsed = (old ? viewConfigPatchSchema : viewConfigSchema).safeParse(c)
      if (!parsed.success) {
        const i = parsed.error.issues[0]
        throw new ToolError(`Invalid view config: ${i ? `${i.path.join('.')}: ${i.message}` : 'bad config'}. Nothing was written.`)
      }
      const res = old
        ? await call(ctx, 'PATCH', `/api/collection-views/${old.id}`, {
            json: { ...(name ? { name } : {}), ...(Object.keys(c).length ? { configPatch: parsed.data as ViewConfigPatch } : {}) },
          })
        : await call(ctx, 'POST', `/api/pages/${collectionId}/collection/views`, { json: { name, type, config: parsed.data as ViewConfig } })
      const view = (res.json() as { view: CollectionViewDTO }).view
      const done = new AfterWrite()
      const ac = await contextAfterWrite(ctx, [collectionId], done)
      let tail = ''
      if (view.type === 'chart' && view.config.chart) {
        const cfg: ChartBlockConfig = { source: { type: 'collection', collectionId, viewId: view.id }, ...view.config.chart }
        tail = await done.read(
          "the chart's numbers",
          async () => {
            const wsId = (await runAsConnection(ctx, () => findVisiblePage(collectionId, ctx.user.id)))?.workspaceId ?? ''
            const r = await aggregateFor(ctx, wsId, cfg)
            return r.data
              ? `\ndata: ${wrapUntrusted(chartSummaryLine(r.data), { source: 'page', id: collectionId })}${await emptyFilterNote(ctx, wsId, cfg, r.data, view)}`
              : `\ndata: unavailable (${r.error})`
          },
          '',
        )
      }
      if (view.type === 'form') {
        const asked = (view.config.form?.fields ?? []).map((q) => {
          const f = def.fields.find((x) => x.id === q.fieldId)
          return `${f ? cleanText(f.name) : 'Title'}${q.required ? '*' : ''}`
        })
        tail = `\nasks: ${asked.join(', ') || '(nothing)'} (* = required). Members fill it in the app; an owner or admin can turn on its public link.`
      }
      if (old) {
        // views have no versions: what was there is the way back
        const was = Object.fromEntries(Object.keys(c).filter((k) => JSON.stringify(old.config[k as keyof ViewConfig]) !== JSON.stringify(view.config[k as keyof ViewConfig])).map((k) => [k, old.config[k as keyof ViewConfig] ?? null]))
        const before = { ...(view.name !== old.name ? { name: old.name } : {}), ...settingsByName(def.fields, was) }
        const same = Object.keys(before).length === 0
        return text(
          withApplies(
            ac,
            `View "${cleanText(view.name)}" (${view.type}) ${same ? 'was like that already' : 'changed'}: id ${view.id}.` +
              (same ? '' : `\n${wrapUntrusted(`before: ${JSON.stringify(before)}`, { source: 'rows', id: collectionId })}`) +
              tail +
              done.tail(),
          ),
        )
      }
      return text(withApplies(ac, `View "${cleanText(view.name)}" (${view.type}) created: id ${view.id}.${tail}${done.tail()}`))
    }),
  )
}
