/**
 * Charts on public share pages (docs/adr/2440-*, amends 1605).
 *
 * A chart block becomes two ordinary blocks, a bold title (if it has one) and a table of its aggregate,
 * whose block ids are a per-render anchor (`anchor`, `anchor-t`), plus one `PublicChartDTO` (labels and
 * numbers only, `publicChartOf`) in the page response. The viewer draws the chart there and hides the
 * table from the screen; without the chart chunk (no script, a crawler, an old client) the table stays.
 * The config (source, collection / view / field ids, query text, options) never leaves the server, and
 * `md/convert.ts publicBlocks` still drops any chart block that is left.
 *
 * Where the numbers come from, per chart, first match:
 *  1. the link has "include charts" on, the manager who turned it on (`pages.share_charts_by`) is still
 *     a member of the workspace, and the chart's source is one that manager approved
 *     (`pages.share_chart_sources`, docs/adr/2444-*): `exportForAll` for that person, the Markdown export's
 *     path (a collection of this workspace they can see and a view of it, or a query). In a workspace with limits it is made
 *     of the pages every member sees (`publicReader`, docs/adr/3012-*). A chart
 *     added later by an editor over another database or query waits for a manager's approval;
 *  2. a folder link: `publicFor`, a collection inside the link (shared rows, no relation titles);
 *  3. nothing: the chart is left out, with no title.
 */
import { createHash, randomBytes } from 'node:crypto'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { chartDataOfPublic, chartTableMarkdown, parseChartBlockConfig, publicChartOf } from '@inkling/shared'
import type { ChartBlockConfig, PublicChartDTO } from '@inkling/shared'
import { db } from '../db/index'
import { pageDocs, pages, users, workspaceMembers } from '../db/schema'
import { markdownToBlocks, stateToBlocks } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { openOrOwnCond, openToAllCond } from '../sight'
import { chartTitleMarkdown, exportForAll, exportTarget, publicFor, publicReader, publicTarget, replaceChartBlocks } from './render'
import type { ChartDataFn, SharedLookup } from './render'

/** The link's chart setting as stored on the shared page. */
export interface ShareChartsSetting {
  includeCharts: boolean
  chartsBy: string | null
}

/**
 * The approval key of a chart's source (docs/adr/2444-*): its collection (a view of it counts as the
 * collection), or the sha-256 of its query text with runs of white space made one space and the ends trimmed.
 */
export function chartSourceKey(cfg: ChartBlockConfig): string {
  if (cfg.source.type === 'collection') return `c:${cfg.source.collectionId}`
  return `q:${createHash('sha256').update(cfg.source.query.replace(/\s+/g, ' ').trim()).digest('hex')}`
}

/** The approved keys as stored (`pages.share_chart_sources`), never trusting the column's shape. */
export function approvedSources(stored: unknown): ReadonlySet<string> {
  return new Set(Array.isArray(stored) ? stored.filter((k): k is string => typeof k === 'string') : [])
}

/** A short fingerprint of an approval list for the render cache key ('' when none). */
export function approvalFingerprint(approved: ReadonlySet<string>): string {
  return approved.size ? createHash('sha1').update([...approved].sort().join(',')).digest('base64url').slice(0, 16) : ''
}

/**
 * The account whose access public charts use: the manager who turned "include charts" on, while they
 * are a member of the workspace (a guest's page grants do not count). Null when off or no longer valid.
 * Checked on every request, before the render cache (docs/adr/2440-*).
 */
export async function chartsEnabler(workspaceId: string, setting: ShareChartsSetting): Promise<string | null> {
  if (!setting.includeCharts || !setting.chartsBy) return null
  const [m] = await db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, setting.chartsBy)))
    .limit(1)
  return m ? m.userId : null
}

export interface PublicChartSources {
  workspaceId: string
  /** chart data as this member ("include charts" on and still a member) */
  enablerId?: string | null
  /** the sources approved for `enablerId` (docs/adr/2444-*); anything else is not aggregated as them */
  approved?: ReadonlySet<string>
  /** receives the pages whose data was shown as `enablerId` (`stillVisible`) */
  used?: Set<string>
  /** pages inside a folder link (its collections' charts show without the setting) */
  inside?: SharedLookup
}

/** Chart data for a public page, in the order above. */
export function publicChartData(src: PublicChartSources): ChartDataFn {
  const asEnabler = src.enablerId ? exportForAll(src.enablerId, src.workspaceId, src.used) : null
  const inside = src.inside ? publicFor(src.workspaceId, src.inside) : null
  return async (cfg) => {
    if (asEnabler && src.approved?.has(chartSourceKey(cfg))) {
      try {
        const d = await asEnabler(cfg)
        if (d) return d
      } catch {
        // fall through: an error is "not available" for this source
      }
    }
    return inside ? inside(cfg) : null
  }
}

/**
 * Whether every page a rendered link took chart data from is still there and open to every member, or private to `userId`, who approved it: asked before a kept
 * render is served again (docs/adr/2791-*, 3012-*), so a database made private, limited or trashed takes its chart with it
 * at once. A row that left the numbers that way changes the key (`limitsMark`). That the numbers may be some minutes old is accepted (ADR 2443); this is not about that.
 */
export async function stillOpen(userId: string, workspaceId: string, pageIds: readonly string[]): Promise<boolean> {
  if (!pageIds.length) return true
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pages)
    .where(and(inArray(pages.id, [...pageIds]), eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), openOrOwnCond(pages, userId)))
  return r.n === pageIds.length
}

/** Changes with every limit and every move in the workspace (docs/adr/1071-*): part of the key of a kept render with charts. */
export async function limitsMark(workspaceId: string): Promise<string> {
  const [r] = (await db.execute(sql`SELECT version::text AS v FROM workspace_acl_versions WHERE workspace_id = ${workspaceId}`)) as unknown as { v: string }[]
  return r?.v ?? '0'
}

/**
 * How many charts on published pages take data from `pageId` or something under it, now that everybody sees it: they lose it when the
 * page is limited (docs/adr/3012-*). Said before the limit is set.
 */
export async function publicChartsFrom(
  page: { id: string; workspaceId: string },
  linkDocPages: (root: { id: string; kind: string; workspaceId: string }) => Promise<{ docIds: string[] }>,
): Promise<number> {
  const roots = await db
    .select({ id: pages.id, kind: pages.kind, workspaceId: pages.workspaceId, includeCharts: pages.shareIncludeCharts, chartsBy: pages.shareChartsBy, chartSources: pages.shareChartSources })
    .from(pages)
    .where(and(eq(pages.workspaceId, page.workspaceId), isNotNull(pages.shareToken), eq(pages.shareIncludeCharts, true), isNull(pages.deletedAt), openToAllCond(pages.scope)))
  if (!roots.length) return 0
  const under = (await db.execute(sql`
    WITH RECURSIVE down(id) AS (SELECT ${page.id}::uuid UNION SELECT p.id FROM pages p JOIN down d ON p.parent_id = d.id)
    SELECT id, false AS above FROM down UNION SELECT parent_id, true FROM pages WHERE id = ${page.id} AND parent_id IS NOT NULL
  `)) as unknown as { id: string; above: boolean }[]
  const ids = new Set(under.map((r) => r.id)) // with the database a limited row stands in
  const gone = new Set(under.filter((r) => !r.above).map((r) => r.id)) // their own links go off
  let n = 0
  for (const root of roots) {
    const enablerId = await chartsEnabler(root.workspaceId, root)
    if (!enablerId) continue
    const approved = approvedSources(root.chartSources)
    const { docIds } = await linkDocPages(root)
    for (const cfg of await linkChartConfigs(docIds.filter((id) => !gone.has(id)))) {
      if (!cfg || !approved.has(chartSourceKey(cfg))) continue
      const used = new Set<string>()
      const data = await exportForAll(enablerId, root.workspaceId, used)(cfg).catch(() => null)
      if (data && [...used].some((id) => ids.has(id))) n++
    }
  }
  return n
}

/** Would the public page show this chart (its source resolves)? The share dialog's count; nothing is aggregated. */
async function publicChartShown(src: PublicChartSources, cfg: ChartBlockConfig): Promise<boolean> {
  if (src.enablerId && src.approved?.has(chartSourceKey(cfg))) {
    try {
      const target = await exportTarget(src.enablerId, src.workspaceId, cfg)
      if (target && (await publicReader(target, src.enablerId, src.workspaceId))) return true
    } catch {
      // two-step verification required of the enabler and the like: not shown that way
    }
  }
  return src.inside ? (await publicTarget(src.workspaceId, src.inside, cfg)) !== null : false
}

/** A chart's public stand-in: [title], table, with the anchor ids the viewer looks for. */
async function placeholderBlocks(chart: PublicChartDTO): Promise<AnyBlock[]> {
  const out: AnyBlock[] = []
  if (chart.title) {
    const [title] = await markdownToBlocks(chartTitleMarkdown(chart.title), () => null)
    if (title) out.push({ ...title, id: chart.anchor })
  }
  // the table is written from the public form, so it carries exactly what the chart does
  const table = await markdownToBlocks(chartTableMarkdown(chartDataOfPublic(chart), { empty: 'No value' }), () => null)
  table.forEach((b, i) => out.push(i === 0 ? { ...b, id: `${chart.anchor}-t` } : b))
  return out
}

/**
 * Replaces chart blocks with their public stand-ins and collects the charts into `out` (one list per
 * response, so anchors stay unique across embedded pages). Charts without data are left out.
 */
export function publicChartPlacer(dataFor: ChartDataFn, out: PublicChartDTO[]): (blocks: AnyBlock[]) => Promise<AnyBlock[]> {
  // anchors are new for every render: a block id written into a page cannot stand in for a chart
  const nonce = randomBytes(6).toString('hex')
  return (blocks) =>
    replaceChartBlocks(blocks, async (cfg) => {
      const data = await dataFor(cfg)
      if (!data) return null
      const chart = publicChartOf(`ic-${nonce}-${out.length}`, cfg, data)
      out.push(chart)
      return placeholderBlocks(chart)
    })
}

// ---------------------------------------------------------------------------
// Share dialog: how many charts the public page leaves out (docs/adr/2440-*)
// ---------------------------------------------------------------------------

/** At most this many pages of a folder link are read for the count. */
const COUNT_PAGE_CAP = 300

function chartConfigs(blocks: AnyBlock[], out: (ChartBlockConfig | null)[]): void {
  for (const b of blocks) {
    if (b.type === 'chart') out.push(parseChartBlockConfig(b.props?.config))
    if (Array.isArray(b.children) && b.children.length) chartConfigs(b.children, out)
  }
}

/**
 * The chart configs of `docIds` (the page of a single-page link, the doc pages of a folder link, at most
 * 300 read); null for a block whose config does not parse.
 */
export async function linkChartConfigs(docIds: string[]): Promise<(ChartBlockConfig | null)[]> {
  const ids = docIds.slice(0, COUNT_PAGE_CAP)
  if (!ids.length) return []
  // only documents whose bytes hold the block name: the Yjs state stores it as plain UTF-8 (a page that
  // merely says "chart" in its text is decoded for nothing, which is still correct)
  const rows = await db
    .select({ state: pageDocs.state })
    .from(pageDocs)
    .where(and(inArray(pageDocs.pageId, ids), sql`position(convert_to('chart', 'UTF8') in ${pageDocs.state}) > 0`))
  const configs: (ChartBlockConfig | null)[] = []
  for (const r of rows) {
    try {
      chartConfigs(stateToBlocks(r.state), configs)
    } catch {
      // an unreadable document shows nothing publicly either
    }
  }
  return configs
}

/** The approval list for a link's charts as they are now (docs/adr/2444-*): sorted, unique source keys. */
export async function currentChartSources(docIds: string[]): Promise<string[]> {
  const keys = new Set<string>()
  for (const cfg of await linkChartConfigs(docIds)) if (cfg) keys.add(chartSourceKey(cfg))
  return [...keys].sort()
}

/**
 * Chart blocks on `docIds` and how many of them the public page leaves out (`hidden`); of those, with
 * charts on (`chartsOn`), how many wait for approval because their source is not approved (`pending`).
 * Undefined when there are none.
 */
export async function shareChartCounts(
  docIds: string[],
  src: PublicChartSources & { chartsOn?: boolean },
): Promise<{ total: number; hidden: number; pending: number } | undefined> {
  const configs = await linkChartConfigs(docIds)
  if (!configs.length) return undefined
  let hidden = 0
  let pending = 0
  for (const cfg of configs) {
    if (cfg && (await publicChartShown(src, cfg))) continue
    hidden++
    if (cfg && src.chartsOn && !src.approved?.has(chartSourceKey(cfg))) pending++
  }
  return { total: configs.length, hidden, pending }
}

/** Display name of the member whose access a link's charts use (the share dialog), or null. */
export async function chartsByName(userId: string | null): Promise<string | null> {
  if (!userId) return null
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, userId)).limit(1)
  return u?.name ?? null
}
