import { copyAiAccess, followNewPlace, settleCreated, workspaceAiAccess } from '../aiAccess'
import { assertDividerMayMove, assertExceptionsStay, listsOf, placed, settleList, sortOf } from '../aiSections'
import { assertAiAddition } from '../aiFormat'
import { assertNothingHiddenBelow, workspaceHasRules } from '../aiRules'
import { assertWorkspaceGrowth, assertWorkspaceRoom, assertWorkspaceWritable, jsonBytes, copiedPageBytes, storageLimitBytes } from '../quota/room'
import { recountSoon } from '../quota/storage'
import { randomBytes, randomUUID } from 'node:crypto'
import { unlink } from 'node:fs/promises'
import { isGuestIn, memberOrGuestSql } from '../pageGrants'
import path from 'node:path'
import { and, asc, desc, eq, ilike, inArray, isNull, max, ne, notExists, or, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { clientPageId, createPageSchema, createShareSchema, duplicatePageSchema, updatePageSchema, updateShareSchema } from '@inkling/shared'
import type {
  CollectionField,
  PageMetaDTO,
  PageProperty,
  PageScope,
  RootSortDTO,
  ShareStatusDTO,
  ViewConfig,
} from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { flushLiveDocuments } from '../collab'
import { db, withSsdPlanCosts, writeTx } from '../db/index'
import {
  collectionViews,
  collections,
  pageDocs,
  pageLinks,
  pageTags,
  pageTexts,
  pages,
} from '../db/schema'
import { assertAgentMayRearrange } from '../autoAccept'
import { env } from '../env'
import { AppError, badRequest, conflict, forbidden, logSafeError, notFound } from '../errors'
import { idParam, requireMembership, requireMembershipAcl } from '../helpers'
import { requestLocale, type Locale } from '../i18n'
import { stateToBlocks } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { blocksToCanvasState } from '../md/expand'
import { reindexPageTasksForPages } from '../md/taskIndex'
import { loadSharedSubtree } from './public'
import { approvedSources, chartsByName, chartsEnabler, currentChartSources, shareChartCounts } from '../charts/publicCharts'
import { assertNotIntoPublicFolder, assertPlacement, descendantsCte, lockTree, withTreeLock } from '../pageTree'
import { findVisiblePage, pageColumns, toPageDTO, visibleTo } from '../pageDto'
import { hashShareToken, protectSecret, tryRevealSecret } from '../secretsAtRest'
import { hashSharePassword } from '../shareAccess'
import {
  CLEARED_SHARE_LINK,
  lockSharePolicy,
  readSharePolicy,
  assertShareWindow,
  resolveShareExpiry,
  resolveShareStart,
  sharePasswordPolicyError,
  shareLinkFields,
} from '../shareSettings'
import type { PageRow } from '../pageDto'
import { escapeLike } from '../util'
import { closeConnectionsLosingPrivateAccess, freezePageConnections, thawPageConnections } from '../liveConnections'
import { precheckEtag } from '../httpCache'
import { bumpTreeEpoch } from '../versions'
import { aiViewerKey } from '../aiScope'
import { pagesSince } from '../collectionDelta'
import { enqueueWebhookEvent } from '../webhooks'
import { outboxCommitted } from '../outbox'
import { isManagerRole, recordAudit } from '../workspaceAdmin'
import { actorOf, withEditActor } from '../context/attribution'
import { pageEditGate } from '../docWriteGate'
import { linkMentionInDoc } from '../md/linkMention'
import { assertCan, actorFor, assertPageEditable } from '../editLock'
import type { WorkspaceAccessRole, WorkspaceRole } from '@inkling/shared'
import { bumpAcl, gateWrite } from '../aclVersion'
import type { AclState } from '../aclVersion'
import { assertAgentAllowed } from '../agentAccess'
import { recordRename } from '../formerTitles'
import { writingRows } from '../rowClaims'
import { copyRowTemplates } from '../rowTemplates'
import { copiedCells, copiedFields, copiedView } from '../copyRelations'
import { hideParent } from '../collectionQuery/guestView'
import { purgePages } from '../fileUses'

/** Edit-lock guard inside a transaction (docs/adr/0970-*). */
function assertEditable(
  tx: Parameters<typeof assertCan>[0],
  pageId: string,
  userId: string,
  role: WorkspaceAccessRole,
  opts: { subtree?: boolean; acl?: AclState } = {},
): Promise<void> {
  return assertCan(tx, pageId, actorFor(userId, role), opts)
}
import { noteOwnProperties } from '../basis'
import { recordPageEvents } from '../context/changeLog'
import { applyFieldsUpdate, FieldConfigError, lockFieldTargets } from '../collectionRelations'
import { openVotes } from '../votes'
import { backlinkSections } from '../context/sectionLinks'
import type { PageEvent } from '../context/changeLog'
import { assertPlaceInRange, assertTopLevelInRange, currentRange, guestOutside, rangeCacheKey } from '../tokenRange'
import { agentDefaultParent, isTokenRequest } from '../agentDefaultParent'
import { rootSortFor } from './sidebarOrder'
import { orderPageTree } from '@inkling/shared'
import { workspaceMembers, workspaces } from '../db/schema'
import { clientGoneSignal, heavyJobs } from '../heavyJobs'
import { isLimited, isPrivate, openToAll, sectionOf } from '../sight'
import type { StoredScope } from '../sight'
import { assertAiKeepsAudience, assertAiKeepsScope, assertKeepsSight, assertNoInstructions, copyLimits, limitMarks, notPublic } from '../pageLimits'

const shortId = (): string => randomUUID().slice(0, 8)

/** The siblings of `page` are sorted by title: its parent's setting, or its section's top-level one. */
async function siblingsSortedByTitle(
  tx: Parameters<typeof assertCan>[0] & Pick<typeof db, 'select'>,
  page: { workspaceId: string; parentId: string | null; scope: StoredScope },
  userId?: string,
): Promise<boolean> {
  if (page.parentId) {
    const [p] = await tx.select({ s: pages.childSort }).from(pages).where(eq(pages.id, page.parentId)).limit(1)
    return p?.s === 'title'
  }
  if (!isPrivate(page)) {
    const [w] = await tx.select({ s: workspaces.rootChildSort }).from(workspaces).where(eq(workspaces.id, page.workspaceId)).limit(1)
    return w?.s === 'title'
  }
  if (!userId) return false
  const [m] = await tx
    .select({ s: workspaceMembers.privateChildSort })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, page.workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1)
  return m?.s === 'title'
}

/**
 * Names of things this route creates on the user's behalf (default fields, views, properties,
 * copy/map titles), in the creator's locale (docs/adr/0903-*). Stored as data, so existing rows
 * keep whatever language they were created in.
 */
const NAMES = {
  en: {
    status: 'Status',
    todo: 'To do',
    inProgress: 'In progress',
    done: 'Done',
    assignee: 'Assignee',
    due: 'Due',
    date: 'Date',
    tableView: 'Table',
    fullWidth: 'Full width',
    untitled: 'Untitled',
    copyOf: (title: string) => `Copy of ${title}`,
    mapOf: (title: string) => `${title} — map`,
  },
  ko: {
    status: '상태',
    todo: '할 일',
    inProgress: '진행 중',
    done: '완료',
    assignee: '담당',
    due: '마감',
    date: '날짜',
    tableView: '표',
    fullWidth: '전체 너비',
    untitled: '제목 없음',
    copyOf: (title: string) => `${title}의 사본`,
    mapOf: (title: string) => `${title} — 맵`,
  },
} satisfies Record<Locale, Record<string, string | ((title: string) => string)>>

/**
 * Public share token — an unguessable 128-bit random value (base64url).
 * pages.shareToken is unique, so retry on a clash (practically never happens).
 */
/** Number of subpages (viewable docs/collections) a folder share exposes — same subtree rule as the public routes. */
async function folderExposedCount(folderId: string, workspaceId: string): Promise<number> {
  const list = await loadSharedSubtree(folderId, workspaceId)
  return list.filter((p) => p.kind === 'doc' || p.kind === 'collection').length
}

/** The doc pages a link shows (the page itself; a folder: its doc pages inside the link) and a lookup of those pages. */
export async function linkDocPages(page: { id: string; kind: string; workspaceId: string }): Promise<{ docIds: string[]; inside?: (id: string) => SubtreePageRef | undefined }> {
  if (page.kind === 'doc') return { docIds: [page.id] }
  if (page.kind !== 'folder') return { docIds: [] }
  const list = await loadSharedSubtree(page.id, page.workspaceId)
  const byId = new Map(list.map((p) => [p.id, p]))
  return { docIds: list.filter((p) => p.kind === 'doc').map((p) => p.id), inside: (id) => byId.get(id) }
}

/**
 * The chart part of a share status (docs/adr/2440-*, 2444-*): whose access the link's charts use and how
 * many chart blocks of what the link shows the public page leaves out with the current setting, and how
 * many of those wait for a manager to approve their source. Counted from the configs and the access of
 * their sources; nothing is aggregated. Also answered before a link exists (the setting is off then).
 */
async function shareChartsStatus(
  page: { id: string; kind: string; workspaceId: string },
  setting: { includeCharts: boolean; chartsBy: string | null; chartSources?: unknown },
): Promise<Pick<ShareStatusDTO, 'chartsBy' | 'charts'>> {
  if (page.kind !== 'doc' && page.kind !== 'folder') return {}
  const enablerId = await chartsEnabler(page.workspaceId, setting)
  const { docIds, inside } = await linkDocPages(page)
  const charts = await shareChartCounts(docIds, {
    workspaceId: page.workspaceId,
    enablerId,
    approved: approvedSources(setting.chartSources),
    chartsOn: setting.includeCharts,
    ...(inside ? { inside } : {}),
  })
  return {
    ...(setting.includeCharts ? { chartsBy: await chartsByName(setting.chartsBy) } : {}),
    ...(charts ? { charts } : {}),
  }
}
type SubtreePageRef = { id: string; kind: string; title: string; workspaceId: string }

async function generateUniqueShareToken(tx: Pick<typeof db, 'select'>): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const token = randomBytes(16).toString('base64url')
    const clash = await tx
      .select({ id: pages.id })
      .from(pages)
      .where(eq(pages.shareToken, hashShareToken(token)))
      .limit(1)
    if (clash.length === 0) return token
  }
  return randomBytes(16).toString('base64url')
}

/** The share token of a shared page for "copy link", or null when its copy cannot be opened (docs/adr/1110-*). */
function revealShareToken(pageId: string, enc: string | null): string | null {
  return tryRevealSecret('share-token', enc, pageId)
}

/** Max pages a single duplicate may create (runaway/DoS guard — lowered in audit F5) */
const MAX_DUPLICATE_PAGES = 500

/** The 3 default fields of a new kind='collection' page (Status select / Assignee person / Due date) */
function defaultCollectionFields(locale: Locale): CollectionField[] {
  const n = NAMES[locale]
  return [
    {
      id: shortId(),
      name: n.status,
      type: 'select',
      options: [
        { id: shortId(), name: n.todo, color: 'gray' },
        { id: shortId(), name: n.inProgress, color: 'blue' },
        { id: shortId(), name: n.done, color: 'green' },
      ],
    },
    { id: shortId(), name: n.assignee, type: 'person' },
    { id: shortId(), name: n.due, type: 'date' },
  ]
}

/** Used by duplicate: pageColumns + props projection and its row type. */
const treeRowCols = { ...pageColumns, props: pages.props }
type SrcRow = PageRow & { props: unknown }

/**
 * Subtree collection used by duplicate.
 * BFS from rootRow over live (not soft-deleted) descendants visible to me (visibleTo), in
 * topological order (a parent always precedes its children). Guards against cycles/runaway
 * (MAX_DUPLICATE_PAGES).
 */
async function collectSubtree(rootRow: SrcRow, userId: string): Promise<SrcRow[]> {
  const ordered: SrcRow[] = [rootRow]
  const seen = new Set<string>([rootRow.id])
  let frontier = [rootRow.id]
  while (frontier.length > 0) {
    const children = (await db
      .select(treeRowCols)
      .from(pages)
      .where(
        and(
          inArray(pages.parentId, frontier),
          isNull(pages.deletedAt),
          visibleTo(userId),
        ),
      )
      .orderBy(asc(pages.sortOrder), asc(pages.createdAt))) as SrcRow[]
    const next: string[] = []
    for (const c of children) {
      if (seen.has(c.id)) continue
      seen.add(c.id)
      ordered.push(c)
      next.push(c.id)
    }
    if (ordered.length > MAX_DUPLICATE_PAGES) {
      throw badRequest('Too many subpages to duplicate')
    }
    frontier = next
  }
  return ordered
}

/** Height of a subtree collected by collectSubtree (0 = root only). */
function orderedHeight(ordered: SrcRow[]): number {
  const depth = new Map<string, number>()
  let h = 0
  for (const p of ordered) {
    const d = depth.size === 0 ? 0 : (depth.get(p.parentId as string) ?? 0) + 1
    depth.set(p.id, d)
    if (d > h) h = d
  }
  return h
}

/** Postgres uuid[] literal for ids we generated or validated (uuid charset only). */
function uuidArray(ids: string[]): string {
  return `{${ids.join(',')}}`
}

type CopyTable = 'page_docs' | 'page_texts' | 'page_tags' | 'page_chunks'

/**
 * Copies per-page rows of `tables` from old ids to new ids entirely inside Postgres
 * (INSERT … SELECT joined to an unnest'ed id map). Large bytea/text never reach Node.
 */
async function copySubtreeRows(
  tx: Pick<typeof db, 'execute'>,
  idMap: Map<string, string>,
  tables: CopyTable[],
): Promise<void> {
  if (idMap.size === 0) return
  const olds = uuidArray([...idMap.keys()])
  const news = uuidArray([...idMap.values()])
  const m = sql`unnest(${olds}::uuid[], ${news}::uuid[]) AS m(old_id, new_id)`
  for (const t of tables) {
    if (t === 'page_docs') {
      // Format and state vector travel with the bytes (docs/adr/1101-*).
      await tx.execute(sql`INSERT INTO page_docs (page_id, state, state_format, state_vector)
        SELECT m.new_id, d.state, d.state_format, d.state_vector FROM ${m} JOIN page_docs d ON d.page_id = m.old_id`)
    } else if (t === 'page_texts') {
      await tx.execute(sql`INSERT INTO page_texts (page_id, text)
        SELECT m.new_id, x.text FROM ${m} JOIN page_texts x ON x.page_id = m.old_id`)
    } else if (t === 'page_chunks') {
      // Section index (docs/adr/0926-*): rows + marker copied server-side; anchors/hashes are content-derived.
      // The injection flags come along (docs/adr/2913-*): the next index pass skips rows whose hash is unchanged.
      await tx.execute(sql`INSERT INTO page_chunks (page_id, ord, workspace_id, anchor, block_id, heading_path,
          level, part, text, grams, token_estimate, suspicious, hash, section_hash)
        SELECT m.new_id, c.ord, p.workspace_id, c.anchor, c.block_id, c.heading_path, c.level, c.part, c.text,
          c.grams, c.token_estimate, c.suspicious, c.hash, c.section_hash
        FROM ${m} JOIN page_chunks c ON c.page_id = m.old_id JOIN pages p ON p.id = m.new_id`)
      await tx.execute(sql`INSERT INTO page_chunk_index (page_id, version, flags_version)
        SELECT m.new_id, x.version, x.flags_version FROM ${m} JOIN page_chunk_index x ON x.page_id = m.old_id`)
    } else {
      await tx.execute(sql`INSERT INTO page_tags (page_id, tag)
        SELECT m.new_id, g.tag FROM ${m} JOIN page_tags g ON g.page_id = m.old_id
        ON CONFLICT DO NOTHING`)
    }
  }
}

/** Title and aliases a text may name a page by: trimmed, two characters or more, each once. */
function mentionTerms(page: { title: string; aliases?: unknown }): string[] {
  const seen = new Set<string>()
  const terms: string[] = []
  for (const raw of [page.title, ...(Array.isArray(page.aliases) ? (page.aliases as unknown[]) : [])]) {
    if (typeof raw !== 'string') continue
    const trimmed = raw.trim()
    if (trimmed.length < 2) continue // noise guard: skip too-short terms
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    terms.push(trimmed)
  }
  return terms
}

/**
 * The page this person made with the same clientKey (docs/adr/3040-*), also when it is in the trash since.
 * One they can no longer see, or made in another workspace, is a conflict: the id is theirs either way.
 */
async function madeBefore(exec: Pick<typeof db, 'select'>, id: string, workspaceId: string, userId: string) {
  const [row] = await exec.select({ ...pageColumns, mine: sql<boolean>`${visibleTo(userId)}` }).from(pages).where(eq(pages.id, id)).limit(1)
  if (!row) return null
  const { mine, ...page } = row
  if (!mine || page.workspaceId !== workspaceId) throw conflict('CLIENT_KEY_USED', 'This page was already created somewhere else')
  return page
}

export async function registerPageRoutes(app: FastifyInstance): Promise<void> {
  // Pages of a workspace (soft-deleted excluded)
  app.get('/workspaces/:id/pages', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const workspaceId = idParam(req.params)
    // Guests get the pages under their rows (visibleTo is narrowed by their scope, docs/adr/1252-*).
    const { role, acl } = await requireMembershipAcl(workspaceId, user.id, { guests: true })
    const { since } = z.object({ since: z.string().max(64).optional() }).parse(req.query)
    // ?since=<rev of the list the screen has, or 0>: only what changed (docs/adr/3155-*). Without it, as ever.
    // The tag is made of the answer. The marker of the workspace (versions.ts) would be cheaper and also moves with
    // pages this person does not see: it would tell when somebody works on one (docs/adr/3156-*).
    const answer = (body: { pages: PageMetaDTO[]; rootSort?: RootSortDTO }) => {
      const a = since === undefined ? body : pagesSince(`${user.id}|${role}|${rangeCacheKey(user.id, aiViewerKey(user.id))}|${workspaceId}`, since, body)
      return precheckEtag(req, reply, [JSON.stringify(a)]) ? reply : a
    }
    const rootSort = role === 'guest' ? {} : await rootSortFor(workspaceId, user.id)

    const rows = await db
      .select(pageColumns)
      .from(pages)
      .where(
        and(
          eq(pages.workspaceId, workspaceId),
          isNull(pages.deletedAt),
          visibleTo(user.id),
        ),
      )
      // id last: a total order, so the same tree always serialises the same way (docs/adr/0937-*)
      .orderBy(asc(pages.sortOrder), asc(pages.createdAt), asc(pages.id))

    if (role === 'guest') {
      // The pages shared with a guest are the tops of their tree: their real parents do not exist for them.
      const ids = new Set(rows.map((r) => r.id))
      return answer({ pages: orderPageTree(rows.map((r) => toPageDTO(r.parentId && !ids.has(r.parentId) ? { ...r, parentId: null } : r))) })
    }
    // Pinned pages first, title-sorted parents by title (docs/adr/2590-*, 2591-*): the same function
    // the web app orders its copy with, so the sidebar, list_pages and drag targets agree.
    const ordered = orderPageTree(rows.map(toPageDTO), rootSort)
    // the levels people set for AI connections, for the sidebar's marks and list_pages (docs/adr/2760-*); absent when none
    if (await workspaceHasRules(db, acl)) {
      const byId = new Map(ordered.map((p) => [p.id, p]))
      for (const a of await workspaceAiAccess(workspaceId, user.id)) {
        const p = byId.get(a.pageId)
        if (p) p[a.target === 'section' ? 'aiSection' : 'ai'] = { level: a.level, format: a.format, ...(a.opens ? { opens: true as const } : {}) }
      }
    }
    // the pages with a limit of their own, for the sidebar's marks (docs/adr/3012-*)
    if (ordered.some((p) => p.limited)) {
      const marks = await limitMarks(db, workspaceId)
      for (const p of ordered) if (marks.has(p.id)) p.limitedTo = marks.get(p.id)
    }
    return answer({ pages: ordered, ...(rootSort.shared || rootSort.private ? { rootSort } : {}) })
  })

  // Create a page (optional kind/title)
  app.post('/pages', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const body = createPageSchema.parse(req.body)
    // Guests create only under pages shared with them where they can edit (assertPlacement; the
    // top level is refused by assertTopLevelInRange for their scope, docs/adr/1252-*).
    const role = await requireMembership(body.workspaceId, user.id, { guests: true })
    // A page the browser may have asked for before (docs/adr/3040-*). For people's own sessions only: a
    // connection has a range and pages it may not see, and nothing to send twice.
    if (body.clientKey && req.authVia === 'bearer') throw forbidden('Only the web app sends a clientKey')
    const id = body.clientKey ? clientPageId(user.id, body.clientKey) : undefined
    // Asked before the parent is looked at: the page may exist and its parent be gone since.
    if (id) {
      const made = await madeBefore(db, id, body.workspaceId, user.id)
      if (made) return { page: toPageDTO(made) }
    }

    // A token's shared top-level page goes under the workspace's default place for agents' pages, when
    // one is set and the token may write there; `parentId: null` asks for the top level on purpose (docs/adr/2592-*).
    const defaultParent = body.parentId
      ? null
      : await agentDefaultParent(req, body.workspaceId, { explicitTop: body.parentId === null, scope: body.scope ?? 'shared' })
    const parentId = body.parentId ?? defaultParent?.id ?? null
    // a subtree-limited connection creates only under its subtree (docs/adr/1202-*)
    if (!parentId) assertTopLevelInRange(body.workspaceId, user.id)
    // scope: with a parent, the parent's scope is forced (body.scope ignored); at the root, body.scope (default shared)
    if (parentId) {
      const parent = await findVisiblePage(parentId, user.id)
      if (!parent || parent.workspaceId !== body.workspaceId) {
        throw badRequest('Parent page is invalid')
      }
    }
    const kind = body.kind ?? 'doc'
    // The first properties and views of a new database (docs/adr/2670-*); a guest does not define them, as
    // on PUT …/collection/fields and POST …/collection/views.
    if (body.fields || body.views) {
      if (kind !== 'collection') throw badRequest('fields and views are for kind "collection"')
      if (role === 'guest') throw guestOutside()
    }
    // Default names (date property, collection fields/view) in the creator's locale — looked up only when used.
    const locale: Locale = kind === 'collection' || (body.date && kind === 'doc') ? await requestLocale(req, user.id) : 'en'
    const names = NAMES[locale]

    // Creation under a parent is a tree change (docs/adr/0800-*): the parent must still be live,
    // within the depth cap and not inside a public folder the actor may not publish into — all
    // checked under the workspace tree lock so a concurrent delete/move cannot slip in between.
    const { queued, logged, ...row } = await withTreeLock(body.workspaceId, async (tx) => {
      // the same request twice at once: the second one waited for the lock and finds the page
      const made = id ? await madeBefore(tx, id, body.workspaceId, user.id) : null
      if (made) return { ...made, queued: 0, logged: false }
      let scope: PageScope = body.scope ?? 'shared'
      let underCollection = false
      if (parentId) {
        const chain = await assertPlacement(tx, {
          workspaceId: body.workspaceId,
          parentId,
          role,
          userId: user.id,
          append: true,
        })
        await assertAiAddition(tx, parentId, { title: body.title ?? '' })
        // written on a device for the private section, and its folder has been shared since: not even the title goes there
        if (body.clientKey && body.scope === 'private' && !isPrivate(chain[0])) throw badRequest('The folder is not in the private section any more')
        scope = sectionOf(chain[0])
        underCollection = chain[0].kind === 'collection'
      }
      const parentCond = parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId)
      const [{ maxSort }] = await tx
        .select({ maxSort: max(pages.sortOrder) })
        .from(pages)
        .where(and(eq(pages.workspaceId, body.workspaceId), parentCond))
      const sortOrder = (maxSort ?? 0) + 1000
      const insertValues = {
        ...(id ? { id } : {}),
        workspaceId: body.workspaceId,
        parentId,
        kind,
        scope,
        title: body.title ?? '',
        sortOrder,
        createdBy: user.id,
        // Agent provenance (docs/adr/1005-*): the client this page was created through.
        createdVia: user.via ? user.via.slice(0, 100) : null,
        // Global calendar "new page on this date" — a date property shaped like a template's withDate.
        ...(body.date && kind === 'doc'
          ? { properties: [{ id: 'date', name: names.date, type: 'date', value: body.date }] }
          : {}),
      }
      // LIMIT_PAGES / LIMIT_STORAGE (docs/adr/2505-*); given properties and views count at once (docs/adr/2533-*)
      await assertWorkspaceRoom(tx, body.workspaceId, { pages: 1, ...(body.fields || body.views ? { bytes: jsonBytes([body.fields, body.views]) } : {}) })
      const [page] = await tx.insert(pages).values(insertValues).returning(pageColumns)
      await settleCreated(tx, page.id) // the sidebar section it landed in (docs/adr/2762-*)
      // A collection page gets its properties and views (given or default) in the same transaction
      if (kind === 'collection') {
        let fields = defaultCollectionFields(locale)
        if (body.fields) {
          // a two-way relation writes to its target: under the write gate, like the fields PUT (docs/adr/1071-*)
          if (body.fields.some((f) => f.type === 'relation')) {
            const gate = await gateWrite(tx, body.workspaceId, user.id)
            if (!gate.role) throw forbidden()
            await assertAgentAllowed(body.workspaceId, gate.acl.version, tx)
            await lockFieldTargets(tx, page.id, body.fields)
          }
          try {
            fields = await applyFieldsUpdate(tx, { ...page, role }, [], body.fields, user.id)
          } catch (err) {
            if (err instanceof FieldConfigError) throw badRequest(err.message)
            throw err
          }
        }
        await tx.insert(collections).values({ pageId: page.id, fields })
        const views = body.views ?? [{ name: names.tableView, type: 'table' as const, config: {} }]
        await tx
          .insert(collectionViews)
          .values(views.map((v, i) => ({ pageId: page.id, name: v.name, type: v.type, config: v.config ?? {}, sortOrder: 1000 * (i + 1) })))
      }
      // Change feed (docs/adr/1650-*): a document page is logged as added when its first body is
      // indexed; a collection, or a row made here under one, may never get a body, so it is logged now.
      const logNow = kind === 'collection' || underCollection
      if (logNow) await recordPageEvents([{ pageId: page.id, kind: 'page_added' }], actorOf(user), tx)
      // Workspace webhooks: new pages in the shared section only (re-checked at delivery); queued
      // in the page's transaction (docs/adr/1150-*).
      const queued =
        openToAll(page)
          ? await enqueueWebhookEvent(tx, { type: 'page_created', workspaceId: body.workspaceId, pageId: page.id, actorId: user.id })
          : 0
      return { ...page, queued, logged: logNow }
    })
    if (queued > 0) outboxCommitted(['webhook'])
    if (logged) outboxCommitted(['change'])
    return { page: toPageDTO(row), ...(defaultParent ? { defaultParent } : {}) }
  })

  // Update a page (title/icon/parent/order/section move)
  //  One transaction: the page row is locked (NO KEY, docs/adr/2824-*) so concurrent property edits (fullWidth,
  //  date, done) merge instead of overwriting each other (A-M5), and parent/scope changes run
  //  under the workspace tree lock with a single ancestor walk (docs/adr/0800-*).
  app.patch('/pages/:id', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = updatePageSchema.parse(req.body)

    const visible = await findVisiblePage(id, user.id)
    if (!visible) throw notFound()
    // A guest (docs/adr/1252-*) may rename and decorate pages shared with them, nothing that moves,
    // re-scopes, reorders or re-labels them for the workspace.
    const guest = isGuestIn(visible.workspaceId, user.id)
    if (body.aiAccess !== undefined && req.authVia !== 'cookie') throw forbidden('Only a person can let a moved page take the AI access of its new place, in the web app')
    if (guest) {
      const allowed = new Set(['title', 'icon', 'coverUrl', 'fullWidth'])
      if (Object.keys(body).some((k) => !allowed.has(k) && (body as Record<string, unknown>)[k] !== undefined)) {
        throw guestOutside()
      }
    }
    // Title, icon, cover, aliases and the date property are stored with the page; moving, reordering and
    // the other switches are not refused // full workspace: LIMIT_STORAGE, and the bytes count at once
    // (docs/adr/2533-*). Only after an edit check (0.22.1, review N7): someone who may only read the page
    // neither moves the workspace's cached use nor learns it from the 413. Before the transaction, as on
    // the other write routes (assertWorkspaceGrowth takes its own connection and may recount); the
    // transaction checks again under the write gate. No storage limit → nothing here, as before.
    if (
      storageLimitBytes() != null &&
      (body.title !== undefined || body.icon || body.coverUrl || body.aliases !== undefined || body.dateProperty !== undefined)
    ) {
      const { role: r0, acl: a0 } = await requireMembershipAcl(visible.workspaceId, user.id, { guests: true })
      await assertPageEditable(id, user.id, { role: r0, acl: a0 })
      await assertWorkspaceGrowth(db, visible.workspaceId, jsonBytes([body.title, body.icon, body.coverUrl, body.aliases, body.dateProperty]))
    }
    const treeChange = body.parentId !== undefined || body.scope !== undefined
    // where agent edits wait for a person, so do moves and renames (docs/adr/2765-*)
    await assertAgentMayRearrange(visible, treeChange ? 'moving a page' : body.title !== undefined ? 'renaming a page' : 'changing a page\'s settings')
    // Names of properties this request may add (fullWidth / date / done), in the editor's locale.
    // Resolved before the transaction so the row lock is not held across the lookup.
    const addsProperty =
      body.fullWidth === true || (body.dateProperty !== undefined && body.dateProperty.value !== null) || body.done === true
    const names = NAMES[addsProperty ? await requestLocale(req, user.id) : 'en']

    const { row, privatized, logged, properties } = await writeTx(async (tx) => {
      // Order before anything is read (docs/adr/2768-*). A new title moves the page only in a list sorted by title; the
      // sort mode is read with a share lock, so that it does not change under a rename that did not wait for the tree.
      const byTitle = async (hold: boolean) => {
        const [l] = await listsOf(tx, [id])
        return !!l && (await sortOf(tx, l, hold)) === 'title'
      }
      const rearranges = treeChange || body.sortOrder !== undefined || (body.title !== undefined && ((await byTitle(false)) || (await byTitle(true))))
      if (rearranges) await lockTree(tx, visible.workspaceId)
      const [wasIn] = rearranges ? await listsOf(tx, [id]) : []
      // A move changes the lock chain of the moved subtree: new access version, exclusive gate
      // (docs/adr/1071-*). Before any page row lock (lock order: tree → acl → pages).
      if (body.parentId !== undefined) await bumpAcl(tx, visible.workspaceId)
      // Membership, agent block and the workspace's lock state, read under the write gate in this
      // transaction: a lock change waits for this write, or this write sees it (docs/adr/1071-*).
      const gate = guest
        ? await gateWrite(tx, visible.workspaceId, user.id, { guests: true })
        : await gateWrite(tx, visible.workspaceId, user.id)
      if (!gate.role) throw forbidden()
      await assertAgentAllowed(visible.workspaceId, gate.acl.version, tx)
      const role = gate.role
      const [page] = await tx
        .select({ ...pageColumns, properties: pages.properties })
        .from(pages)
        .where(and(eq(pages.id, id), isNull(pages.deletedAt), visibleTo(user.id)))
        .limit(1)
        .for('no key update')
      if (!page) throw notFound()
      // Edit lock (docs/adr/0970-*): any change of the page needs edit rights; a move to the top
      // level or a scope change carries the whole subtree along, so it needs them on every lock
      // below as well (moves under a parent are checked by assertPlacement).
      const carriesSubtree = (body.parentId === null && page.parentId !== null) || body.scope !== undefined
      await assertEditable(tx, id, user.id, role, { subtree: carriesSubtree, acl: gate.acl })
      if (rearranges) await assertDividerMayMove(tx, id)
      if (page.parentId && (treeChange || body.title !== undefined)) await writingRows(tx, user, [id]) // a claimed row (docs/adr/3080-*)
      if ((body.parentId !== undefined && body.parentId !== page.parentId) || (body.scope !== undefined && body.scope !== sectionOf(page))) await assertExceptionsStay(tx, [id])

      const updates: Partial<typeof pages.$inferInsert> = {}
      // Dragging a page to another place is not an edit of it: its time stays, so it does not come up as
      // recently edited (docs/adr/2782-*). A change of section keeps moving it: caches of what a person may
      // see go by that time.
      const keys = Object.keys(body)
      const onlyArranged = keys.length > 0 && keys.every((k) => k === 'parentId' || k === 'sortOrder')

      // Title order (docs/adr/2591-*): a reorder among siblings sorted by title would change nothing anyone
      // sees, so it is refused; a move to another parent (or section) keeps working.
      if (body.sortOrder !== undefined && (body.parentId === undefined || body.parentId === page.parentId) && body.scope === undefined) {
        if (await siblingsSortedByTitle(tx, page, user.id)) {
          throw new AppError(409, 'SORTED_BY_TITLE', 'These pages are sorted by title; turn off "Sort subpages by title" to arrange them by hand')
        }
      }

      if (body.title !== undefined) updates.title = body.title
      if (body.icon !== undefined) updates.icon = body.icon
      if (body.coverUrl !== undefined) updates.coverUrl = body.coverUrl
      if (body.sortOrder !== undefined) {
        assertPlaceInRange(id, user.id)
        updates.sortOrder = body.sortOrder
      }
      // Aliases (alternate names for [[alias]] wikilinks): trim, drop empties, dedupe (case-insensitive, first spelling wins).
      if (body.aliases !== undefined) {
        const seen = new Set<string>()
        const cleaned: string[] = []
        for (const raw of body.aliases) {
          const trimmed = raw.trim()
          if (!trimmed) continue
          const key = trimmed.toLowerCase()
          if (seen.has(key)) continue
          seen.add(key)
          cleaned.push(trimmed)
        }
        updates.aliases = cleaned
      }

      // Partial properties update — applied on the locked row's current value in the order fullWidth → date → done.
      let props: PageProperty[] | null = null
      const baseProps = (): PageProperty[] =>
        props ?? (Array.isArray(page.properties) ? (page.properties as PageProperty[]) : [])
      // Full width (M13) — true adds/keeps a checkbox property, false removes it.
      if (body.fullWidth !== undefined) {
        const rest = baseProps().filter((p) => p?.id !== 'fullWidth')
        props = body.fullWidth
          ? [...rest, { id: 'fullWidth', name: names.fullWidth, type: 'checkbox', value: true }]
          : rest
      }
      // Update one date property (global calendar drag) — other properties are kept.
      if (body.dateProperty !== undefined) {
        const base = baseProps()
        const propId = body.dateProperty.id ?? 'date'
        const value = body.dateProperty.value
        const idx = base.findIndex((p) => p?.id === propId)
        if (value === null) {
          props = base.filter((p) => p?.id !== propId)
        } else if (idx >= 0) {
          if (base[idx].type !== 'date') throw badRequest('Not a date property')
          props = base.map((p, i) => (i === idx ? { ...p, value } : p))
        } else {
          props = [...base, { id: propId, name: names.date, type: 'date', value }]
        }
      }
      // Done mark (checked in the Due view) — the 'done' checkbox property.
      if (body.done !== undefined) {
        const rest = baseProps().filter((p) => p?.id !== 'done')
        props = body.done
          ? [...rest, { id: 'done', name: names.done, type: 'checkbox', value: true }]
          : rest
      }
      if (props) updates.properties = props

      // ── Section (scope) computation ──────────────────────────────────
      const scopeChanging = body.scope !== undefined && body.scope !== sectionOf(page)
      const finalScope: PageScope = body.scope ?? sectionOf(page)

      // Parent change checks: cycle, depth, trash and public-folder rules, all at once under the tree lock.
      let newParentScope: PageScope | null = null
      if (body.parentId !== undefined) {
        const newParentId = body.parentId
        if (newParentId === null) {
          // moving to the top level leaves every subtree range (docs/adr/1202-*)
          assertTopLevelInRange(page.workspaceId, user.id)
          updates.parentId = null
        } else {
          if (newParentId === id) throw badRequest('A page cannot be its own parent')
          const [vp] = await tx
            .select({ id: pages.id })
            .from(pages)
            // same workspace: a parent elsewhere gets the same answer as a missing one (docs/adr/1301-*)
            .where(and(eq(pages.id, newParentId), eq(pages.workspaceId, page.workspaceId), isNull(pages.deletedAt), visibleTo(user.id)))
            .limit(1)
          if (!vp) throw badRequest('Parent page is invalid')
          const chain = await assertPlacement(tx, {
            workspaceId: page.workspaceId,
            parentId: newParentId,
            movingId: id,
            role,
            userId: user.id,
          })
          newParentScope = sectionOf(chain[0])
          updates.parentId = newParentId
        }
      }

      // The scope of the final parent must equal finalScope (child = parent scope invariant).
      //  - new parent given: new parent's scope === finalScope (a parentId-only move is caught here too)
      //  - parent unchanged + scope changed: existing parent's scope (= page.scope) !== finalScope → 400
      const finalParentId = body.parentId !== undefined ? body.parentId : page.parentId
      if (finalParentId !== null) {
        const parentScope: PageScope = newParentScope ?? sectionOf(page)
        if (parentScope !== finalScope) {
          throw badRequest("The parent page's section (shared/private) does not match")
        }
      }

      // ── Apply the scope change: page + all descendants in one recursive CTE ──
      let privatized: string[] = []
      let scopeChanged: string[] = []
      if (scopeChanging) {
        await assertAiKeepsScope(tx, id)
        if (finalScope === 'private') {
          // shared → private: the whole subtree must be mine (or ownerless) so others' pages cannot be made private.
          const subtree = (await tx.execute(sql`
            ${descendantsCte(id)}
            SELECT p.id, p.created_by FROM pages p JOIN descendants d ON d.id = p.id
          `)) as unknown as { id: string; created_by: string | null }[]
          // Ownerless pages (author deleted) are the team's: only owners/admins may take them private.
          const foreign = subtree.filter(
            (r) => (r.created_by === null ? !isManagerRole(role) : r.created_by !== user.id),
          )
          // 403 if the target page itself is someone else's (no privatizing), 400 if such pages are among its descendants.
          if (foreign.some((r) => r.id === id)) {
            throw forbidden("You can't move a page another member created to Private")
          }
          if (foreign.length > 0) {
            throw badRequest("Can't move to Private: it contains subpages other members created")
          }
        }
        // private → shared: the locked row passed visibleTo, so only the author gets here.
        await assertAiKeepsScope(tx, id, true)

        // Ownerless pages (author deleted) are claimed by the mover when they become private:
        // an ownerless private page is visible to nobody (pageDto.visibleTo).
        const changed = (await tx.execute(sql`
          ${descendantsCte(id)}
          UPDATE pages SET scope = ${finalScope}, updated_at = now(),
                 created_by = CASE WHEN ${finalScope} = 'private'
                                   THEN coalesce(created_by, ${user.id}::uuid) ELSE created_by END
          WHERE id IN (SELECT id FROM descendants)
          RETURNING id
        `)) as unknown as { id: string }[]
        if (finalScope === 'private') privatized = changed.map((r) => r.id)
        scopeChanged = changed.map((r) => r.id)
      }

      if (body.parentId !== undefined) await assertAiKeepsAudience(tx, page.parentId, body.parentId)
      const [row] = await tx
        .update(pages)
        .set({ ...updates, updatedAt: onlyArranged ? sql`${pages.updatedAt}` : new Date() })
        .where(eq(pages.id, id))
        .returning(pageColumns)
      // It stands under a divider: its section limits what AI may do there. What limited it where it was is kept unless
      // a person said to take the level of the new place (docs/adr/2762-*, 2768-*).
      if (rearranges) {
        // a divider that left its list: the pages after it stand under the one before it now
        if (wasIn?.dividerBefore && (row.parentId !== page.parentId || sectionOf(row) !== sectionOf(page))) await settleList(tx, wasIn)
        await placed(tx, [id], row.parentId !== page.parentId ? 'moved' : undefined)
        await assertDividerMayMove(tx, id) // the list it came to
        if (body.aiAccess === 'follow') await followNewPlace(tx, [id], user, role === 'guest' ? null : role)
      }
      // A page keeps the limits of the place it leaves and comes under those of the new one (docs/adr/3014-*).
      if (row.parentId !== page.parentId || scopeChanging) {
        if (isLimited(row)) await assertKeepsSight(tx, id, user.id, role)
        if (isLimited(row) && openToAll(page)) {
          await assertNoInstructions(tx, id)
          await recordAudit(tx, { workspaceId: page.workspaceId, actor: user, action: 'page.limited', target: { type: 'page', id, label: row.title || 'Untitled' }, after: { by: 'move' } })
        }
      }
      // Old name keeps resolving [[old name]] to this page (docs/adr/1121-*).
      if (row.title !== page.title) await recordRename(tx, page.workspaceId, id, page.title, row.title)
      // Change feed (docs/adr/0932-*): page-level events commit with the change (docs/adr/1150-*).
      const events: PageEvent[] = []
      if (row.title !== page.title) events.push({ pageId: id, kind: 'page_renamed', before: page.title, after: row.title })
      if (row.parentId !== page.parentId) {
        events.push({ pageId: id, kind: 'page_moved', before: page.parentId ?? '', after: row.parentId ?? '' })
      }
      for (const pid of scopeChanged) events.push({ pageId: pid, kind: 'page_visibility', before: page.scope, after: row.scope })
      if (events.length) await recordPageEvents(events, actorOf(user), tx)
      return { row, privatized, logged: events.length > 0, properties: { was: page.properties, now: props } }
    })
    if (properties.now) noteOwnProperties(user, id, properties.was, properties.now) // docs/adr/3161-*
    if (body.parentId !== undefined || body.sortOrder !== undefined) bumpTreeEpoch(visible.workspaceId)
    if (logged) outboxCommitted(['change'])

    // Live collab sockets of members who just lost sight of the subtree (docs/adr/0754-*).
    if (privatized.length) await closeConnectionsLosingPrivateAccess(privatized)
    const dto = toPageDTO(row)
    if (guest) await hideParent(dto, user.id)
    return { page: dto }
  })

  // Delete a page (soft delete of the page and all descendants)
  app.delete('/pages/:id', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)

    await assertAgentMayRearrange(page, 'moving a page to the trash') // docs/adr/2765-*
    const trashed = (await withTreeLock(page.workspaceId, async (tx) => {
      // Trashing carries the subtree: every lock in it must allow the actor (docs/adr/0970-*).
      await assertEditable(tx, id, user.id, role, { subtree: true })
      await assertDividerMayMove(tx, id, 'leaves')
      const [wasIn] = await listsOf(tx, [id])
      const rows = (await tx.execute(sql`
        ${descendantsCte(id)}
        UPDATE pages
        SET deleted_at = now()
        WHERE id IN (SELECT id FROM descendants) AND deleted_at IS NULL
        RETURNING id
      `)) as unknown as { id: string }[]
      await writingRows(tx, user, rows.map((r) => r.id)) // rows another agent has claimed: thrown, so nothing is trashed (docs/adr/3080-*)
      if (wasIn?.dividerBefore) await settleList(tx, wasIn) // the pages after it stand under the divider before it
      // Change feed events commit with the trash (docs/adr/1150-*).
      await recordPageEvents(rows.map((r) => ({ pageId: r.id, kind: 'page_trashed' as const })), actorOf(user), tx)
      return rows
    })) as unknown as { id: string }[]
    if (trashed.length) outboxCommitted(['change'])

    // Open tabs stop writing now (docs/adr/2617-*). First that, then the store: what they typed until
    // here is in page_docs before we answer, not only after the store debounce (2–10 s).
    const ids = trashed.map((r) => r.id)
    freezePageConnections(ids)
    for (const pid of ids) {
      try {
        await flushLiveDocuments([pid])
      } catch (err) {
        // The trash is committed; the document stays open and its own store tries again (docs/adr/1921-*).
        req.log.error(err, `[inkling] storing trashed page ${pid} failed`)
      }
    }

    return reply.code(204).send()
  })

  // ── Public web sharing (M15) ─────────────────────────────────────
  // Owners and admins turn a public link on/off (docs/adr/0945-*). Private pages cannot be shared.
  // A workspace with public sharing disabled refuses new links (docs/adr/0949-*).
  // One token per page (idempotent) — an existing one is reused, and the body (expiry, password,
  // docs/adr/1170-*, 1171-*) only applies to a new link; later changes go through PATCH.
  app.post('/pages/:id/share', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = createShareSchema.parse(req.body ?? {})

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    if (!isManagerRole(role)) throw forbidden('Only owners and admins can publish pages')
    if (isPrivate(page)) throw badRequest("Private pages can't be shared")
    if (!openToAll(page)) throw notPublic()
    await assertWorkspaceWritable(db, page.workspaceId) // full workspace: LIMIT_STORAGE (docs/adr/2533-*)
    const requestedExpiry = resolveShareExpiry(body)
    const requestedStart = resolveShareStart(body) ?? null
    // argon2 outside the transaction: no row lock is held for its ~50 ms.
    const passwordHash = body.password !== undefined ? await hashSharePassword(body.password, req) : null

    const result = await writeTx(async (tx) => {
      // FOR SHARE on the workspace row: a concurrent "disable public sharing" (FOR UPDATE) waits or wins.
      const policy = await lockSharePolicy(tx, page.workspaceId)
      const [current] = await tx
        .select({
          shareToken: pages.shareToken,
          scope: pages.scope,
          enc: pages.shareTokenEnc,
          shareExpiresAt: pages.shareExpiresAt,
          shareStartsAt: pages.shareStartsAt,
          sharePasswordHash: pages.sharePasswordHash,
          shareAllowDownload: pages.shareAllowDownload,
          shareIncludeCharts: pages.shareIncludeCharts,
          shareChartsBy: pages.shareChartsBy,
          shareChartSources: pages.shareChartSources,
        })
        .from(pages)
        .where(eq(pages.id, id))
        .for('update') // the token is a key: writing it takes this lock anyway
        .limit(1)
      if (current && !openToAll(current)) throw notPublic() // limited meanwhile
      // Already shared: hand back the same link. When its copy cannot be opened (APP_SECRET_KEY
      // changed or removed), a new link replaces it — the only way to get a link to show again.
      const existing = current?.shareToken ? revealShareToken(id, current.enc) : null
      if (existing) {
        return { token: existing, link: shareLinkFields(current!), charts: { includeCharts: current!.shareIncludeCharts, chartsBy: current!.shareChartsBy, chartSources: current!.shareChartSources }, policy }
      }
      if (policy.publicSharingDisabled) {
        throw new AppError(403, 'PUBLIC_SHARING_DISABLED', 'Public web links are turned off in this workspace')
      }
      if (policy.passwordRequired && !passwordHash) throw sharePasswordPolicyError()
      // Not asked: the workspace default for new links (docs/adr/1172-*), else no expiry.
      const shareExpiresAt =
        requestedExpiry !== undefined
          ? requestedExpiry
          : policy.defaultExpiryDays
            ? new Date(Date.now() + policy.defaultExpiryDays * 86_400_000)
            : null
      // A scheduled link opens before it expires (docs/adr/1844-*).
      assertShareWindow(requestedStart, shareExpiresAt)
      const token = await generateUniqueShareToken(tx)
      await tx
        .update(pages)
        .set({
          shareToken: hashShareToken(token),
          shareTokenEnc: protectSecret('share-token', token, id),
          shareExpiresAt,
          shareStartsAt: requestedStart,
          sharePasswordHash: passwordHash,
          // a new link never lets visitors download (docs/adr/2362-*) and shows no charts (docs/adr/2440-*)
          shareAllowDownload: false,
          shareIncludeCharts: false,
          shareChartsBy: null,
          shareChartSources: null,
        })
        .where(eq(pages.id, id))
      await recordAudit(tx, {
        workspaceId: page.workspaceId,
        actor: user,
        action: 'share.published',
        target: { type: 'page', id, label: page.title },
        // Whether a password was set, never the password or its hash.
        after:
          shareExpiresAt || passwordHash || requestedStart
            ? {
                expiresAt: shareExpiresAt ? shareExpiresAt.toISOString() : null,
                password: passwordHash !== null,
                ...(requestedStart ? { startsAt: requestedStart.toISOString() } : {}),
              }
            : null,
      })
      return {
        token,
        link: shareLinkFields({ shareExpiresAt, shareStartsAt: requestedStart, sharePasswordHash: passwordHash }),
        charts: { includeCharts: false, chartsBy: null, chartSources: null },
        policy,
      }
    })

    const { publicSharingDisabled: _off, ...policy } = result.policy
    const dto: ShareStatusDTO = { shared: true, token: result.token, ...result.link, policy, ...(await shareChartsStatus(page, result.charts)) }
    if (page.kind === 'folder') dto.exposedCount = await folderExposedCount(page.id, page.workspaceId)
    return dto
  })

  // Change an existing link's expiry or password (owner/admin; docs/adr/1170-*, 1171-*). Omitted
  // fields stay; `expiresAt: null` / `password: null` remove them. An expired link can be extended
  // or made permanent here. Every change is audited; the password never is.
  app.patch('/pages/:id/share', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)
    const body = updateShareSchema.parse(req.body ?? {})

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    if (!isManagerRole(role)) throw forbidden('Only owners and admins can change public links')
    const nextExpiry = resolveShareExpiry(body)
    const nextStart = resolveShareStart(body)
    const nextHash =
      body.password === undefined ? undefined : body.password === null ? null : await hashSharePassword(body.password, req)
    // the chart sources the link's pages use now: what turning charts on (or approving) publishes
    // (docs/adr/2444-*); read before the transaction like the password hash
    const sourcesNow = body.includeCharts === true || body.approveChartSources ? await currentChartSources((await linkDocPages(page)).docIds) : null

    const result = await writeTx(async (tx) => {
      const policy = await lockSharePolicy(tx, page.workspaceId)
      const [cur] = await tx
        .select({
          shareToken: pages.shareToken,
          scope: pages.scope,
          enc: pages.shareTokenEnc,
          shareExpiresAt: pages.shareExpiresAt,
          shareStartsAt: pages.shareStartsAt,
          sharePasswordHash: pages.sharePasswordHash,
          shareAllowDownload: pages.shareAllowDownload,
          shareIncludeCharts: pages.shareIncludeCharts,
          shareChartsBy: pages.shareChartsBy,
          shareChartSources: pages.shareChartSources,
        })
        .from(pages)
        .where(eq(pages.id, id))
        .for('no key update')
        .limit(1)
      if (!cur?.shareToken) throw new AppError(409, 'NOT_SHARED', 'This page has no public link')
      if (nextHash === null && policy.passwordRequired) throw sharePasswordPolicyError()

      const set: {
        shareExpiresAt?: Date | null
        shareStartsAt?: Date | null
        sharePasswordHash?: string | null
        shareAllowDownload?: boolean
        shareIncludeCharts?: boolean
        shareChartsBy?: string | null
        shareChartSources?: string[] | null
      } = {}
      const target = { type: 'page', id, label: page.title }
      // The window after this change: a start must stay before the expiry (docs/adr/1844-*).
      assertShareWindow(
        nextStart !== undefined ? nextStart : cur.shareStartsAt,
        nextExpiry !== undefined ? nextExpiry : cur.shareExpiresAt,
      )
      const startBefore = cur.shareStartsAt ? cur.shareStartsAt.toISOString() : null
      const startAfter = nextStart === undefined ? startBefore : nextStart ? nextStart.toISOString() : null
      if (nextStart !== undefined && startAfter !== startBefore) {
        set.shareStartsAt = nextStart
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'share.start_changed',
          target,
          before: { startsAt: startBefore },
          after: { startsAt: startAfter },
        })
      }
      const before = cur.shareExpiresAt ? cur.shareExpiresAt.toISOString() : null
      const after = nextExpiry === undefined ? before : nextExpiry ? nextExpiry.toISOString() : null
      if (nextExpiry !== undefined && after !== before) {
        set.shareExpiresAt = nextExpiry
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'share.expiry_changed',
          target,
          before: { expiresAt: before },
          after: { expiresAt: after },
        })
      }
      const had = cur.sharePasswordHash !== null
      if (nextHash !== undefined && (nextHash !== null || had)) {
        set.sharePasswordHash = nextHash
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: nextHash === null ? 'share.password_removed' : had ? 'share.password_changed' : 'share.password_set',
          target,
        })
      }
      // visitors' Markdown download (docs/adr/2362-*), audited like the other link settings
      if (body.allowDownload !== undefined && body.allowDownload !== cur.shareAllowDownload) {
        set.shareAllowDownload = body.allowDownload
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'share.download_changed',
          target,
          before: { allowDownload: cur.shareAllowDownload },
          after: { allowDownload: body.allowDownload },
        })
      }
      // the public page's charts (docs/adr/2440-*): aggregated as the manager who turns them on, so
      // turning on records that person; sending true while on keeps whoever turned it on
      // turning on also approves the sources the charts use now; turning off forgets them (docs/adr/2444-*)
      if (body.includeCharts !== undefined && body.includeCharts !== cur.shareIncludeCharts) {
        set.shareIncludeCharts = body.includeCharts
        set.shareChartsBy = body.includeCharts ? user.id : null
        set.shareChartSources = body.includeCharts ? sourcesNow : null
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'share.charts_changed',
          target,
          before: { includeCharts: cur.shareIncludeCharts },
          after: { includeCharts: body.includeCharts, ...(body.includeCharts ? { sources: sourcesNow?.length ?? 0 } : {}) },
        })
      }
      // "Publish these charts too": approve the sources used now, aggregated as this manager from now on
      if (body.approveChartSources) {
        const on = set.shareIncludeCharts ?? cur.shareIncludeCharts
        if (!on) throw new AppError(409, 'CHARTS_OFF', 'Turn charts on for this link first')
        if (set.shareIncludeCharts === undefined) {
          set.shareChartsBy = user.id
          set.shareChartSources = sourcesNow
          await recordAudit(tx, {
            workspaceId: page.workspaceId,
            actor: user,
            action: 'share.charts_changed',
            target,
            before: { includeCharts: true, sources: approvedSources(cur.shareChartSources).size },
            after: { includeCharts: true, sources: sourcesNow?.length ?? 0 },
          })
        }
      }
      if (Object.keys(set).length > 0) await tx.update(pages).set(set).where(eq(pages.id, id))
      const charts = {
        includeCharts: set.shareIncludeCharts !== undefined ? set.shareIncludeCharts : cur.shareIncludeCharts,
        chartsBy: set.shareChartsBy !== undefined ? set.shareChartsBy : cur.shareChartsBy,
        chartSources: set.shareChartSources !== undefined ? set.shareChartSources : cur.shareChartSources,
      }
      const link = shareLinkFields({
        shareExpiresAt: set.shareExpiresAt !== undefined ? set.shareExpiresAt : cur.shareExpiresAt,
        shareStartsAt: set.shareStartsAt !== undefined ? set.shareStartsAt : cur.shareStartsAt,
        sharePasswordHash: set.sharePasswordHash !== undefined ? set.sharePasswordHash : cur.sharePasswordHash,
        shareAllowDownload: set.shareAllowDownload !== undefined ? set.shareAllowDownload : cur.shareAllowDownload,
        shareIncludeCharts: charts.includeCharts,
      })
      return { token: revealShareToken(id, cur.enc), link, charts, policy }
    })

    const { publicSharingDisabled: _off, ...policy } = result.policy
    const dto: ShareStatusDTO = { shared: Boolean(result.token), token: result.token, ...result.link, policy, ...(await shareChartsStatus(page, result.charts)) }
    if (page.kind === 'folder') dto.exposedCount = await folderExposedCount(page.id, page.workspaceId)
    return dto
  })

  // Stop sharing (owner/admin) — removes the token; existing links stop working at once (404).
  app.delete('/pages/:id/share', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    const role = await requireMembership(page.workspaceId, user.id)
    if (!isManagerRole(role)) throw forbidden('Only owners and admins can stop sharing')

    await writeTx(async (tx) => {
      // Expiry and password go with the token: a later link starts from the workspace defaults.
      const cleared = await tx
        .update(pages)
        .set(CLEARED_SHARE_LINK)
        .where(and(eq(pages.id, id), sql`${pages.shareToken} IS NOT NULL`))
        .returning({ id: pages.id })
      if (cleared.length > 0) {
        await recordAudit(tx, {
          workspaceId: page.workspaceId,
          actor: user,
          action: 'share.unpublished',
          target: { type: 'page', id, label: page.title },
        })
      }
    })

    const dto: ShareStatusDTO = { shared: false, token: null }
    return dto
  })

  // Current share status (members) — the token is shown only to members of that workspace.
  app.get('/pages/:id/share', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id)

    const current = (
      await db
        .select({
          shareToken: pages.shareToken,
          scope: pages.scope,
          enc: pages.shareTokenEnc,
          shareExpiresAt: pages.shareExpiresAt,
          shareStartsAt: pages.shareStartsAt,
          sharePasswordHash: pages.sharePasswordHash,
          shareAllowDownload: pages.shareAllowDownload,
          shareIncludeCharts: pages.shareIncludeCharts,
          shareChartsBy: pages.shareChartsBy,
          shareChartSources: pages.shareChartSources,
        })
        .from(pages)
        .where(eq(pages.id, id))
        .limit(1)
    )[0]
    // A link whose copy cannot be opened reads as "not shared" here; publishing again replaces it.
    const token = current?.shareToken ? revealShareToken(id, current.enc) : null

    const dto: ShareStatusDTO = {
      shared: Boolean(token),
      token,
      ...(token && current
        ? shareLinkFields(current)
        : { expiresAt: null, expired: false, hasPassword: false, startsAt: null, notStarted: false }),
      // The rules a new link would get (the dialog pre-selects the default expiry).
      policy: await readSharePolicy(db, page.workspaceId),
      // charts the public page leaves out (docs/adr/2440-*); before a link exists, with the setting off
      ...(await shareChartsStatus(
        page,
        token && current
          ? { includeCharts: current.shareIncludeCharts, chartsBy: current.shareChartsBy, chartSources: current.shareChartSources }
          : { includeCharts: false, chartsBy: null },
      )),
    }
    // For folders, also return the number of viewable subpages that are (or would be, if published) exposed.
    if (page.kind === 'folder') dto.exposedCount = await folderExposedCount(page.id, page.workspaceId)
    return dto
  })

  // A workspace's web shares (members) — for the sidebar "Web shares" screen.
  // Only live pages visible to me that have a shareToken. Folders include their currently exposed subpage count.
  // canManage = may stop sharing (owner/admin) — same rule as the per-page share routes.
  app.get('/workspaces/:id/shared', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const wsId = idParam(req.params)
    const role = await requireMembership(wsId, user.id)

    const rows = await db
      .select({
        id: pages.id,
        title: pages.title,
        icon: pages.icon,
        kind: pages.kind,
        parentId: pages.parentId,
        shareTokenEnc: pages.shareTokenEnc,
        shareExpiresAt: pages.shareExpiresAt,
        shareStartsAt: pages.shareStartsAt,
        sharePasswordHash: pages.sharePasswordHash,
        updatedAt: pages.updatedAt,
      })
      .from(pages)
      .where(
        and(
          eq(pages.workspaceId, wsId),
          isNull(pages.deletedAt),
          sql`${pages.shareToken} IS NOT NULL`,
          visibleTo(user.id),
        ),
      )
      .orderBy(asc(pages.title))

    const items = await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        title: r.title,
        icon: r.icon,
        kind: r.kind,
        parentId: r.parentId,
        // '' when the copy cannot be opened (key changed): the row still lets a manager stop sharing.
        token: revealShareToken(r.id, r.shareTokenEnc) ?? '',
        updatedAt: r.updatedAt.toISOString(),
        // Expired links stay listed so a manager can extend or remove them (docs/adr/1170-*).
        ...shareLinkFields(r),
        exposedCount: r.kind === 'folder' ? await folderExposedCount(r.id, wsId) : undefined,
      })),
    )
    return { canManage: isManagerRole(role), items }
  })

  // Backlinks: live pages that link to this (target) page
  app.get('/pages/:id/backlinks', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)

    // The target page must be visible to me (404 otherwise),
    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    // Guests: sources come through visibleTo, narrowed to the pages shared with them (docs/adr/1252-*).
    await requireMembership(page.workspaceId, user.id, { guests: true })

    // and only source pages visible to me are listed (hidden even if someone's private page links here).
    const rows = await db
      .select({ ...pageColumns, linkSections: pageLinks.sections })
      .from(pageLinks)
      .innerJoin(pages, eq(pages.id, pageLinks.sourcePageId))
      .where(
        and(
          eq(pageLinks.targetPageId, id),
          isNull(pages.deletedAt),
          visibleTo(user.id),
        ),
      )
      .orderBy(desc(pages.updatedAt))

    // Which headings of this page each source's section links name, as they are called now
    // (docs/adr/2101-*, 2102-*); only for sources that have section links.
    const sections = await backlinkSections(page.id, page.kind, rows)
    const extra = sections ? { sections } : {}
    // A guest is not told where a source sits in the tree (its parent may be outside their pages).
    if (isGuestIn(page.workspaceId, user.id)) return { pages: rows.map(({ linkSections: _s, ...r }) => toPageDTO({ ...r, parentId: null })), ...extra }
    return { pages: rows.map(({ linkSections: _s, ...r }) => toPageDTO(r)), ...extra }
  })

  // One unlinked mention made a link (docs/adr/2633-*): the first place where the source page writes this
  // page's title or alias. An edit of the source page, so its lock and level decide; browser sessions
  // only (an agent edits with patch_section, where its rules and suggestions apply).
  app.post(
    '/pages/:id/unlinked/:source/link',
    { preHandler: requireUser, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req) => {
      const user = getUser(req)
      const { id, source } = z.object({ id: z.uuid().toLowerCase(), source: z.uuid().toLowerCase() }).parse(req.params)
      if (user.via || user.tokenId) throw forbidden('Only a signed-in browser session can do this')
      const [target, from] = [await findVisiblePage(id, user.id), await findVisiblePage(source, user.id)]
      if (!target || !from || target.workspaceId !== from.workspaceId || target.id === from.id) throw notFound()
      const { role, acl } = await requireMembershipAcl(from.workspaceId, user.id)
      await assertPageEditable(from.id, user.id, { role, acl })
      if (from.kind !== 'doc') throw badRequest('Not a document page')
      const gate = pageEditGate(from.id, from.workspaceId, user.id, { role, acl })
      const linked = await withEditActor([from.id], actorOf(user), () => linkMentionInDoc(from.id, mentionTerms(target), `/w/${target.workspaceId}/p/${target.id}`, gate))
      if (!linked) throw new AppError(409, 'MENTION_GONE', 'The title is no longer in that page as plain text')
      return { ok: true }
    },
  )

  // Unlinked mentions: visible pages whose text mentions the target's title/aliases (page_texts ILIKE)
  // but that have no wikilink (page_links) to this page yet.
  //  - excludes the page itself, updatedAt desc, limit 30.
  //  - terms are trimmed and must be 2+ characters (1-character titles/aliases are noise), lowercase dedupe.
  //  - no terms to match → empty list.
  app.get('/pages/:id/unlinked', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const page = await findVisiblePage(id, user.id)
    if (!page) throw notFound()
    await requireMembership(page.workspaceId, user.id)

    const terms = mentionTerms(page)
    if (terms.length === 0) return { pages: [] }

    const patterns = terms.map((t) => ilike(pageTexts.text, `%${escapeLike(t)}%`))
    const textMatch = patterns.length === 1 ? patterns[0] : or(...patterns)
    // Probe page_texts through the trigram index first (94 ms → 1.1 ms on 5k pages, ADR 0755).
    const textIds = sql`${pages.id} IN (SELECT ${pageTexts.pageId} FROM ${pageTexts} WHERE ${textMatch})`

    // Exclude candidates that already link to the target (page_links (source, thisId)).
    const alreadyLinked = notExists(
      db
        .select({ one: sql<number>`1` })
        .from(pageLinks)
        .where(
          and(
            eq(pageLinks.sourcePageId, pages.id),
            eq(pageLinks.targetPageId, id),
          ),
        ),
    )

    const rows = await withSsdPlanCosts((tx) =>
      tx
        .select(pageColumns)
        .from(pages)
        .where(
          and(
            eq(pages.workspaceId, page.workspaceId),
            isNull(pages.deletedAt),
            visibleTo(user.id),
            ne(pages.id, id), // exclude the page itself
            textIds,
            alreadyLinked,
          ),
        )
        .orderBy(desc(pages.updatedAt))
        .limit(30),
    )

    return { pages: rows.map(toPageDTO) }
  })

  // Restore: the page + descendants get deleted_at=null. If the parent is still deleted, move to the root.
  //  One transaction under the tree lock; the UPDATE only touches rows that are still deleted, so a
  //  concurrent purge either ran first (404) or waits and finds nothing to purge (A-M11).
  app.post('/pages/:id/restore', { preHandler: requireUser }, async (req) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const target = (
      await db
        .select({ workspaceId: pages.workspaceId })
        .from(pages)
        // outside the workspace: "not found", like a missing id (docs/adr/1301-*)
        .where(and(eq(pages.id, id), visibleTo(user.id), memberOrGuestSql(pages.workspaceId, user.id, false)))
        .limit(1)
    )[0]
    if (!target) throw notFound()
    const role = await requireMembership(target.workspaceId, user.id)

    await assertAgentMayRearrange({ id, workspaceId: target.workspaceId }, 'taking a page out of the trash') // docs/adr/2765-*

    let restored: { id: string }[] = []
    const row = await withTreeLock(target.workspaceId, async (tx) => {
      const [cur] = await tx
        .select({ parentId: pages.parentId, deletedAt: pages.deletedAt })
        .from(pages)
        .where(and(eq(pages.id, id), visibleTo(user.id)))
        .limit(1)
      if (!cur) throw notFound()
      if (!cur.deletedAt) throw badRequest('This page is not deleted')
      // May be promoted to the root below (leaves its old lock chain): new access version first.
      if (cur.parentId) await bumpAcl(tx, target.workspaceId)
      // Restoring writes the subtree back into place: the locks on its path and inside it apply.
      await assertEditable(tx, id, user.id, role, { subtree: true })
      await assertDividerMayMove(tx, id)

      restored = (await tx.execute(sql`
        ${descendantsCte(id, { onlyDeleted: true })}
        UPDATE pages
        SET deleted_at = NULL
        WHERE id IN (SELECT id FROM descendants) AND deleted_at IS NOT NULL
        RETURNING id
      `)) as unknown as { id: string }[]

      // Promote to the root when the parent is gone or still deleted
      let promoted = false
      if (cur.parentId) {
        const [parent] = await tx
          .select({ deletedAt: pages.deletedAt })
          .from(pages)
          .where(eq(pages.id, cur.parentId))
          .limit(1)
        if (!parent || parent.deletedAt) {
          // promotion leaves a subtree range unless the page is the range's root (docs/adr/1202-*)
          if (currentRange(user.id)?.rootPageId !== id) assertTopLevelInRange(target.workspaceId, user.id)
          await assertExceptionsStay(tx, [id])
          await assertAiKeepsAudience(tx, cur.parentId, null)
          await tx.update(pages).set({ parentId: null }).where(eq(pages.id, id))
          promoted = true
        }
      }
      // back in a list whose sections may have changed meanwhile (docs/adr/2762-*)
      await placed(tx, [id], promoted ? 'moved' : undefined)
      const [r] = await tx.select(pageColumns).from(pages).where(eq(pages.id, id)).limit(1)
      // Change feed events commit with the restore (docs/adr/1150-*).
      await recordPageEvents(restored.map((x) => ({ pageId: x.id, kind: 'page_restored' as const })), actorOf(user), tx)
      return r
    })
    if (restored.length) outboxCommitted(['change'])
    thawPageConnections(restored.map((r) => r.id)) // tabs that stayed open may write again (docs/adr/2617-*)
    return { page: toPageDTO(row) }
  })

  // Delete forever: trashed (deleted) pages only. Hard delete of the page + descendants (cascade).
  app.delete('/pages/:id/purge', { preHandler: requireUser }, async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)

    const target = (
      await db
        .select({ workspaceId: pages.workspaceId })
        .from(pages)
        // outside the workspace: "not found", like a missing id (docs/adr/1301-*)
        .where(and(eq(pages.id, id), visibleTo(user.id), memberOrGuestSql(pages.workspaceId, user.id, false)))
        .limit(1)
    )[0]
    if (!target) throw notFound()
    const role = await requireMembership(target.workspaceId, user.id)

    // Before looking for other uses of the attachments (fileUses.ts), and again inside the tree lock.
    const check = async (exec: Pick<typeof db, 'select' | 'execute'>): Promise<string[]> => {
      const [cur] = await exec
        .select({ deletedAt: pages.deletedAt })
        .from(pages)
        .where(eq(pages.id, id))
        .limit(1)
      if (!cur) throw notFound()
      if (!cur.deletedAt) {
        throw badRequest('Only pages in the trash can be deleted forever')
      }
      await assertEditable(exec, id, user.id, role, { subtree: true })
      return [id]
    }
    await check(db)
    // Files that other pages still use move to one of them (docs/adr/2606-*).
    const { fileIds, refused } = await purgePages(target.workspaceId, [id], check)
    if (refused) req.log.info({ files: refused }, '[inkling] purge: deleted attachments that only pages with a wider audience still name')

    // Clean up blobs on disk (best-effort, failures isolated)
    for (const fid of fileIds) {
      try {
        await unlink(path.join(env.dataDir, 'uploads', fid))
      } catch {
        // already gone or could not delete — ignore (best-effort)
      }
    }
    recountSoon(target.workspaceId) // freed storage counts at once (docs/adr/2506-*)

    return reply.code(204).send()
  })

  // Duplicate a page (template) — recursively copies the target + its descendant tree.
  //  - root: same parentId and scope, title "Copy of …" (creator's locale), sortOrder = siblings' max + 1000.
  //  - descendants: under the new parent (the copy), keeping relative structure/sortOrder/scope.
  //  - copies page_docs.state / props / kind / icon / page_texts; for collections also fields, views and row templates.
  //  - relations between copied collections lead into the copy (docs/adr/3116-*).
  //  - wikilink hrefs are not rewritten in v1 (they keep pointing at the original pages).
  //  - a body (duplicatePageSchema, docs/adr/2913-*) names the copy, leaves the descendants out or puts it elsewhere.
  app.post(
    '/pages/:id/duplicate',
    {
      preHandler: requireUser,
      // Hardening H5: curb amplification abuse via mass tree copies — 20/min per IP for authenticated members.
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
    const user = getUser(req)
    const id = idParam(req.params)

    // Visibility guard (404 if not visible). The data is re-read below, including props.
    const guard = await findVisiblePage(id, user.id)
    if (!guard) throw notFound()
    const role = await requireMembership(guard.workspaceId, user.id)
    const body = duplicatePageSchema.parse(req.body ?? {})
    if (body.workspaceId && body.workspaceId !== guard.workspaceId) throw badRequest('A page is copied inside its own workspace')
    if (body.scope && body.parentId !== null) throw badRequest('scope is only for a copy at the top level (parentId null)')

    // The copy runs in a heavy-job slot (docs/adr/1240-*).
    return heavyJobs.run(user.id, 'duplicate', async () => {
      const [rootRow] = (await db
        .select(treeRowCols)
        .from(pages)
        .where(and(eq(pages.id, id), isNull(pages.deletedAt)))
        .limit(1)) as SrcRow[]
      if (!rootRow) throw notFound()
      // the page alone leaves nothing out: that some of its subpages are hidden is not said (docs/adr/2761-*)
      if (body.subpages !== false) await assertNothingHiddenBelow(db, id, user.id)

      // Collect descendants (BFS → topological order, parents always before children). Cycle/runaway guard.
      // Audit F1: visibleTo keeps others' private pages inside the subtree from leaking (inside collectSubtree).
      const ordered = body.subpages === false ? [rootRow] : await collectSubtree(rootRow, user.id)
      // Open documents first store (and index) what was typed within the store debounce: the copy
      // below reads page_docs / page_texts / page_chunks (docs/adr/1923-*).
      await flushLiveDocuments(ordered.map((p) => p.id))

      // old id → new id map
      const idMap = new Map<string, string>()
      for (const p of ordered) idMap.set(p.id, randomUUID())

      const parentId = body.parentId === undefined ? rootRow.parentId : body.parentId
      const moved = parentId !== rootRow.parentId
      const parent = moved && parentId ? await findVisiblePage(parentId, user.id) : null
      if (moved && parentId && parent?.workspaceId !== rootRow.workspaceId) throw badRequest('Parent page is invalid')
      const scope: PageScope = parent ? sectionOf(parent) : (body.scope ?? sectionOf(rootRow))
      // a copy is no way to show a private page to the workspace
      if (isPrivate(rootRow) && scope === 'shared') throw badRequest('A copy of a private page stays in the private section')

      // root sortOrder = max among siblings + 1000
      const siblingCond = parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId)
      const [{ maxSort }] = await db
        .select({ maxSort: max(pages.sortOrder) })
        .from(pages)
        .where(and(eq(pages.workspaceId, rootRow.workspaceId), siblingCond))
      const rootSortOrder = (maxSort ?? 0) + 1000
      const rootTitle = body.title ?? NAMES[await requestLocale(req, user.id)].copyOf(rootRow.title)

      const inserts = (fieldsOf: Map<string, CollectionField[]>) => ordered.map((p) => {
        const isRoot = p.id === rootRow.id
        const cells = fieldsOf.get(p.parentId ?? '')
        return {
          id: idMap.get(p.id)!,
          workspaceId: rootRow.workspaceId,
          // The root goes under an existing page (its original's parent, or the one asked for); descendants under their copied parents.
          parentId: isRoot ? parentId : idMap.get(p.parentId as string)!,
          kind: p.kind,
          scope,
          title: isRoot ? rootTitle : p.title,
          // cells belong to the database the row is in
          props: isRoot && moved ? {} : cells ? copiedCells((p.props ?? {}) as Record<string, unknown>, cells, idMap) : p.props,
          icon: p.icon,
          sortOrder: isRoot ? rootSortOrder : p.sortOrder,
          createdBy: user.id,
          createdVia: user.via ? user.via.slice(0, 100) : null,
        }
      })

      const oldIds = ordered.map((p) => p.id)

      // a copy of a top-level page is a new top-level page (docs/adr/1202-*); under a parent,
      // assertPlacement checks the range
      if (!parentId) assertTopLevelInRange(rootRow.workspaceId, user.id)
      const result = await withTreeLock(rootRow.workspaceId, async (tx) => {
        // The parent must still be live (tree lock, ADR 0800). Next to its original a copy exposes nothing new.
        if (parentId) {
          const chain = await assertPlacement(tx, {
            workspaceId: rootRow.workspaceId,
            parentId,
            role,
            userId: user.id,
            height: orderedHeight(ordered),
            publicRule: moved,
          })
          if (sectionOf(chain[0]) !== scope) throw badRequest("The parent page's section (shared/private) does not match")
          // an owner may publish by hand; a connection does not do it for them (docs/adr/2913-*)
          if (moved && isTokenRequest(req)) await assertNotIntoPublicFolder(tx, id, chain)
        }
        // 1) Insert pages first (satisfies child-table FKs). FKs are checked at statement end, so a
        //    child referencing its parent within one multi-row VALUES is safe; BFS order is kept anyway.
        const cols = (
          await tx
            .select({ pageId: collections.pageId, fields: collections.fields })
            .from(collections)
            .where(inArray(collections.pageId, oldIds))
        ).map((c) => ({ pageId: c.pageId, fields: (c.fields ?? []) as CollectionField[] }))
        const fieldsOf = new Map(cols.map((c) => [c.pageId, c.fields]))
        // the whole copy or nothing (docs/adr/2505-*)
        await assertWorkspaceRoom(tx, rootRow.workspaceId, { pages: ordered.length, bytes: await copiedPageBytes(tx, oldIds) })
        const inserted = await tx.insert(pages).values(inserts(fieldsOf)).returning(pageColumns)
        await settleCreated(tx, idMap.get(id)!)
        await copyAiAccess(tx, idMap, id) // a copy is open to AI at most as its original (docs/adr/2762-*)
        // and seen by at most the people who see the original (docs/adr/3014-*)
        const limited = await copyLimits(tx, rootRow.workspaceId, idMap, id)
        if (limited) await assertKeepsSight(tx, idMap.get(id)!, user.id, role)

        // 2) page_docs.state + 3) page_texts — copied inside Postgres (INSERT … SELECT over
        //    an old→new id map), so Yjs states / search text of the whole subtree never pass
        //    through Node memory (docs/adr/0751-*).
        await copySubtreeRows(tx, idMap, ['page_docs', 'page_texts', 'page_chunks'])

        // 4) copy collections (fields)
        if (cols.length > 0) {
          await tx
            .insert(collections)
            .values(cols.map((c) => ({ pageId: idMap.get(c.pageId)!, fields: openVotes(copiedFields(c.fields, idMap)) })))
        }

        // 5) copy collection_views (new view ids)
        const views = await tx
          .select({
            pageId: collectionViews.pageId,
            name: collectionViews.name,
            type: collectionViews.type,
            config: collectionViews.config,
            sortOrder: collectionViews.sortOrder,
          })
          .from(collectionViews)
          .where(inArray(collectionViews.pageId, oldIds))
        if (views.length > 0) {
          await tx.insert(collectionViews).values(
            views.map((v) => ({
              pageId: idMap.get(v.pageId)!,
              name: v.name,
              type: v.type,
              config: copiedView((v.config ?? {}) as ViewConfig, fieldsOf.get(v.pageId) ?? [], idMap),
              sortOrder: v.sortOrder,
            })),
          )
        }

        // 6) copy row templates of the copied collections (docs/adr/1183-*)
        await copyRowTemplates(tx, idMap, cols.map((c) => c.pageId), user.id)

        // Change feed: the copies are new pages; the events commit with them (docs/adr/1150-*).
        await recordPageEvents([...idMap.values()].map((pid) => ({ pageId: pid, kind: 'page_added' as const })), actorOf(user), tx)

        // Response: root first, then descendants (BFS order). returning order is not guaranteed, so map by id.
        const rows = limited ? await tx.select(pageColumns).from(pages).where(inArray(pages.id, [...idMap.values()])) : inserted
        const byId = new Map(rows.map((r) => [r.id, r]))
        return ordered.map((p) => toPageDTO(byId.get(idMap.get(p.id)!)!))
      })
      outboxCommitted(['change'])

      // After commit: task index of the copied docs (best-effort, does not block the response)
      void reindexPageTasksForPages([...idMap.values()])

      return { pages: result }
    }, clientGoneSignal(reply.raw))
  })

  // Expand to canvas (M13) — analyzes a doc page's block structure and creates a new ontology map (canvas).
  //  - creates a "<original title> — map" canvas page (creator's locale) under the same parent/scope (original untouched).
  //  - nodes/edges are encoded into a new Y.Doc (cnodes/cedges) and stored straight into page_docs.state
  //    (a brand-new document nobody has open, so no need to go through collab — same pattern as duplicate).
  app.post(
    '/pages/:id/expand-canvas',
    {
      preHandler: requireUser,
      // Curb document-conversion amplification — 20/min per IP for authenticated members (same as duplicate).
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
    },
    async (req) => {
      const user = getUser(req)
      const id = idParam(req.params)

      const page = await findVisiblePage(id, user.id)
      if (!page) throw notFound()
      const role = await requireMembership(page.workspaceId, user.id)
      if (page.kind !== 'doc') {
        throw badRequest('Only document pages can be expanded to a canvas')
      }

      // Source doc state → blocks (no doc → empty body = root node only)
      const cur = (
        await db
          .select({ state: pageDocs.state })
          .from(pageDocs)
          .where(eq(pageDocs.pageId, id))
          .limit(1)
      )[0]
      let blocks: AnyBlock[] = []
      if (cur) {
        try {
          blocks = stateToBlocks(cur.state)
        } catch (err) {
          req.log.error({ err: logSafeError(err), pageId: id }, '[inkling] expand to canvas: document conversion failed')
          blocks = []
        }
      }

      const names = NAMES[await requestLocale(req, user.id)]
      const rootTitle = page.title || names.untitled
      // Encode outside the transaction first — so a failure creates no page.
      const state = blocksToCanvasState(rootTitle, blocks)

      // sortOrder = max among siblings under the same parent + 1000
      const parentCond = page.parentId
        ? eq(pages.parentId, page.parentId)
        : isNull(pages.parentId)
      const [{ maxSort }] = await db
        .select({ maxSort: max(pages.sortOrder) })
        .from(pages)
        .where(and(eq(pages.workspaceId, page.workspaceId), parentCond))
      const sortOrder = (maxSort ?? 0) + 1000

      if (!page.parentId) assertTopLevelInRange(page.workspaceId, user.id)
      const row = await withTreeLock(page.workspaceId, async (tx) => {
        if (page.parentId) {
          await assertPlacement(tx, {
            workspaceId: page.workspaceId,
            parentId: page.parentId,
            role,
            userId: user.id,
            publicRule: false,
          })
        }
        await assertWorkspaceRoom(tx, page.workspaceId, { pages: 1, bytes: state.length }) // docs/adr/2505-*
        const [created] = await tx
          .insert(pages)
          .values({
            workspaceId: page.workspaceId,
            parentId: page.parentId,
            kind: 'canvas',
            scope: page.scope, // same scope as the parent/original (keeps the child = parent invariant)
            title: names.mapOf(rootTitle),
            sortOrder,
            createdBy: user.id,
          })
          .returning(pageColumns)
        await tx.insert(pageDocs).values({ pageId: created.id, state })
        await settleCreated(tx, created.id)
        await copyAiAccess(tx, new Map([[id, created.id]]), id) // docs/adr/2762-*
        // the map says what the page says, so it is for the same people (docs/adr/3014-*)
        if (await copyLimits(tx, page.workspaceId, new Map([[id, created.id]]), id)) {
          await assertKeepsSight(tx, created.id, user.id, role)
          const [now] = await tx.select(pageColumns).from(pages).where(eq(pages.id, created.id))
          return now
        }
        return created
      })

      return { page: toPageDTO(row) }
    },
  )
}
