/**
 * Chart blocks outside the app (docs/adr/1605-*): plain Markdown exports and public share pages get
 * the chart's numbers as a table, computed for whoever is reading.
 *
 *  - export (`exportFor`): the exporting member, through the same checks as the aggregate route
 *    (visible collection of the page's workspace, a view of it, query run as the member);
 *  - public page (`publicFor`): only a collection that is itself inside what the link shares
 *    (the folder's current subtree), rows with `scope = 'shared'`, no relation titles
 *    (docs/adr/1302-* — nothing outside the link). Query sources and anything else are left out;
 *  - a public link with "include charts" on (docs/adr/2440-*, charts/publicCharts.ts): `exportFor` as
 *    the manager who turned it on, while that person is a member.
 *
 * A chart whose data cannot be shown is removed (its children stay), like embeds on these paths.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { chartAggregateInput, chartTableMarkdown, parseChartBlockConfig } from '@inkling/shared'
import type { ChartBlockConfig, ChartDataDTO, CollectionField, ViewConfig } from '@inkling/shared'
import { db } from '../db/index'
import { collections, collectionViews, pages } from '../db/schema'
import { markdownToBlocks } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { findVisiblePage, visibleTo } from '../pageDto'
import { queryDay } from '../serverDay'
import { isPrivate, openToAll } from '../sight'
import type { StoredScope } from '../sight'
import { workspaceHasLimits } from '../pageLimits'
import { runInRange } from '../tokenRange'
import { aggregateCollection, aggregateQuery } from './aggregate'

export type ChartDataFn = (cfg: ChartBlockConfig) => Promise<ChartDataDTO | null>

/** Any chart block at any depth (callers skip their chart work, and its queries, without one). */
export function hasChartBlocks(blocks: AnyBlock[]): boolean {
  return blocks.some((b) => b.type === 'chart' || (Array.isArray(b.children) && hasChartBlocks(b.children)))
}

async function loadView(viewId: string, collectionId: string): Promise<{ name: string; config: ViewConfig } | null> {
  const [v] = await db
    .select({ pageId: collectionViews.pageId, name: collectionViews.name, config: collectionViews.config })
    .from(collectionViews)
    .where(eq(collectionViews.id, viewId))
    .limit(1)
  return v && v.pageId === collectionId ? { name: v.name, config: (v.config ?? {}) as ViewConfig } : null
}

/**
 * Replaces each chart block (any depth) with what `build` gives for its config, or removes it when
 * `build` gives null or fails (its children stay). Returns the list (mutated in place).
 */
export async function replaceChartBlocks(blocks: AnyBlock[], build: (cfg: ChartBlockConfig) => Promise<AnyBlock[] | null>): Promise<AnyBlock[]> {
  if (!hasChartBlocks(blocks)) return blocks
  const walk = async (list: AnyBlock[]): Promise<AnyBlock[]> => {
    const out: AnyBlock[] = []
    for (const b of list) {
      if (b.type !== 'chart') {
        if (Array.isArray(b.children) && b.children.length) b.children = await walk(b.children)
        out.push(b)
        continue
      }
      const children = Array.isArray(b.children) ? await walk(b.children) : []
      const cfg = parseChartBlockConfig(b.props?.config)
      let made: AnyBlock[] | null = null
      if (cfg) {
        try {
          made = await build(cfg)
        } catch {
          made = null
        }
      }
      if (made) out.push(...made)
      out.push(...children)
    }
    return out
  }
  const next = await walk(blocks)
  blocks.splice(0, blocks.length, ...next)
  return blocks
}

/** Escapes a chart title for a bold Markdown line. */
export function chartTitleMarkdown(title: string): string {
  return `**${title.replace(/[*_`[\]\\]/g, '\\$&')}**`
}

/**
 * Replaces each chart block (any depth) with a table of its data, or removes it when `dataFor`
 * gives null or fails. Returns the list (mutated in place).
 */
export async function chartsToTables(blocks: AnyBlock[], dataFor: ChartDataFn): Promise<AnyBlock[]> {
  return replaceChartBlocks(blocks, async (cfg) => {
    const data = await dataFor(cfg)
    if (!data) return null
    const title = cfg.title ? `${chartTitleMarkdown(cfg.title)}\n\n` : ''
    return markdownToBlocks(`${title}${chartTableMarkdown(data, { empty: 'No value' })}`, () => null)
  })
}

type ChartTarget = { kind: 'query'; query: string } | { kind: 'collection'; id: string; title: string; scope: StoredScope; view?: { name: string; config: ViewConfig } }

/**
 * Where a member's chart takes its data from, or null when the member cannot use it: a collection of
 * `workspaceId` the member can see (and a view of it), or a query run as the member. Nothing is
 * aggregated here (the share dialog counts charts with it, docs/adr/2440-*).
 */
export async function exportTarget(userId: string, workspaceId: string, cfg: ChartBlockConfig): Promise<ChartTarget | null> {
  if (cfg.source.type === 'query') return { kind: 'query', query: cfg.source.query }
  const page = await findVisiblePage(cfg.source.collectionId, userId)
  if (!page || page.kind !== 'collection' || page.workspaceId !== workspaceId) return null
  const view = cfg.source.viewId ? await loadView(cfg.source.viewId, page.id) : undefined
  if (view === null) return null
  return { kind: 'collection', id: page.id, title: page.title, scope: page.scope, ...(view ? { view } : {}) }
}

/** Data of a chart for a member exporting a page of `workspaceId`. */
export function exportFor(userId: string, workspaceId: string): ChartDataFn {
  return async (cfg) => {
    const target = await exportTarget(userId, workspaceId, cfg)
    return target ? targetData(target, cfg, workspaceId, userId) : null
  }
}

/** No account has this id: `visibleTo` of it is the pages every member sees. The caller holds it to a workspace or to what a link shares. */
export const PUBLIC_READER_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Whose eyes a chart that `userId` approved for a public page is made with, or null when it stays out. In a workspace without limits
 * theirs, as they approved it. With limits (docs/adr/3012-*) the numbers come from the pages every member sees, so no limited page comes
 * into a number, a rollup or a name; a database of their own Private section is still theirs to publish while it links to no other.
 */
export async function publicReader(target: ChartTarget, userId: string, workspaceId: string): Promise<string | null> {
  if (!(await workspaceHasLimits(db, workspaceId))) return userId
  if (target.kind === 'query' || openToAll(target)) return PUBLIC_READER_ID
  return isPrivate(target) && !(await linkedCollections(target.id, workspaceId, userId)).length ? userId : null
}

/** Data of a chart that `userId` lets a public page show, read as `publicReader` says. `used`: see `targetData`. */
export function exportForAll(userId: string, workspaceId: string, used?: Set<string>): ChartDataFn {
  return async (cfg) => {
    const target = await exportTarget(userId, workspaceId, cfg)
    const reader = target && (await publicReader(target, userId, workspaceId))
    if (!reader) return null
    if (reader === userId) return targetData(target, cfg, workspaceId, userId, used)
    return runInRange({ userId: reader, kind: 'workspaces', workspaceIds: [workspaceId], rootPageId: null }, () => targetData(target, cfg, workspaceId, reader, used))
  }
}

/**
 * The collections `collectionId` links to that the reader sees. Their values reach a chart through a rollup it
 * groups by, measures or filters on, or through a formula reading one, so all of them count, used or not: a
 * wrong guess would leave a hidden database's values on a public page, a spare one costs one more render.
 */
async function linkedCollections(collectionId: string, workspaceId: string, userId: string): Promise<string[]> {
  const [def] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, collectionId)).limit(1)
  const ids = [...new Set(((def?.fields ?? []) as CollectionField[]).flatMap((f) => (f.type === 'relation' && f.relation ? [f.relation.targetPageId] : [])))]
  if (!ids.length) return []
  const rows = await db
    .select({ id: pages.id })
    .from(pages)
    .where(and(inArray(pages.id, ids), eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), visibleTo(userId)))
  return rows.map((r) => r.id)
}

/**
 * Data of a chart as `userId` reads it. `used` receives the pages the data came
 * from: the collection, the collections it links to and the linked pages named by its groups, or the rows of the query and the pages they
 * name. A public page keeps them to check that they are still visible (charts/publicCharts.ts).
 */
async function targetData(target: ChartTarget, cfg: ChartBlockConfig, workspaceId: string, userId: string, used?: Set<string>): Promise<ChartDataDTO> {
  const { source: _source, ...rest } = chartAggregateInput(cfg)
  if (target.kind === 'query') {
    const { today, tz } = queryDay()
    return aggregateQuery(userId, workspaceId, target.query, rest, today, tz, used)
  }
  // read before the data: a database hidden in between is then still in the list, and noticed
  const linked = used ? await linkedCollections(target.id, workspaceId, userId) : []
  const data = await aggregateCollection(
    { collectionId: target.id, workspaceId, title: target.title, ...(target.view ? { view: target.view } : {}) },
    rest,
    { kind: 'user', userId },
  )
  if (used) {
    for (const id of linked) used.add(id)
    used.add(target.id)
    if (data.group.type === 'relation') for (const g of data.groups) if (g.key) used.add(g.key)
    if (data.series?.type === 'relation') for (const g of data.seriesKeys ?? []) if (g.key) used.add(g.key)
  }
  return data
}

/** The pages a public link shares, by id (`publicFor`). */
export type SharedLookup = (pageId: string) => { id: string; kind: string; title: string; workspaceId: string } | null | undefined

/** Where a public chart inside the link takes its data from (`publicFor`), or null. Nothing is aggregated. */
export async function publicTarget(workspaceId: string, shared: SharedLookup, cfg: ChartBlockConfig): Promise<ChartTarget | null> {
  if (cfg.source.type !== 'collection') return null
  const page = shared(cfg.source.collectionId)
  if (!page || page.kind !== 'collection' || page.workspaceId !== workspaceId) return null
  const view = cfg.source.viewId ? await loadView(cfg.source.viewId, page.id) : undefined
  if (view === null) return null
  return { kind: 'collection', id: page.id, title: page.title, scope: 'shared', ...(view ? { view } : {}) }
}

/**
 * Data of a chart on a public page. `shared(id)` answers the collection page when it is inside
 * what the link shares (a live, shared page of the same workspace), else null.
 */
export function publicFor(workspaceId: string, shared: SharedLookup): ChartDataFn {
  return async (cfg) => {
    const target = await publicTarget(workspaceId, shared, cfg)
    if (!target || target.kind !== 'collection') return null
    const { source: _source, ...rest } = chartAggregateInput(cfg)
    return aggregateCollection(
      { collectionId: target.id, workspaceId, title: target.title, ...(target.view ? { view: target.view } : {}) },
      rest,
      { kind: 'public' },
    )
  }
}
