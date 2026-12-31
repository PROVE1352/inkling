import { noteProperties } from '../basis'
import { SYNC_CLIENT_OUTDATED } from '@inkling/shared'
import { hidesPagesHere, assertNothingHiddenBelow } from '../aiRules'
import { settleCreated } from '../aiAccess'
import { assertDividerMayMove, listsOf, settleList } from '../aiSections'
import { assertAiAddition } from '../aiFormat'
import { assertWorkspaceWritable } from '../quota/room'
import { assertWorkspaceRoom } from '../quota/room'
import { createHash } from 'node:crypto'
import { assertPlacement, withTreeLock } from '../pageTree'
import { assertPageEditable } from '../editLock'
import { pageEditGate } from '../docWriteGate'
import { gatedTransact } from '../md/docWrite'
import { applyDocumentReplace, buildEchoIndex, readBlocks } from '../context/sectionPatch'
import { and, eq, gt, inArray, isNull, isNotNull, max, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import type { PageScope } from '@inkling/shared'
import { getUser, requireUser } from '../auth'
import { hocuspocus } from '../collab'
import { liveDoc } from '../liveConnections'
import { bumpDocGen } from '../docGen'
import { db } from '../db/index'
import { pageDocs, pageLinks, pages, pageSyncHashes } from '../db/schema'
import { AppError, badRequest, errorMessage, notFound } from '../errors'
import { idParam, requireMembership, requireMembershipAcl } from '../helpers'
import { memberOrGuestSql } from '../pageGrants'
import { blocksToStateBuffer, blocksToXmlFragment, extractInternalLinks, markdownToBlocks, stateToBlocks } from '../md/convert'
import type { AnyBlock } from '../md/convert'
import { getServerEditor } from '../md/editor'
import { buildTitleResolver } from '../md/importer'
import { visibleLinkTitles } from '../md/linkTitles'
import { forgetDocIndex } from '../docIndexer'
import { reindexPageLinks } from '../md/linkIndex'
import {
  contentHashOf,
  frontmatterToMeta,
  hoistInlineImages,
  isLegacyRevision,
  metaHash,
  parseFrontmatter,
  renderSyncMarkdown,
  revisionFromDoc,
  revisionFromState,
  revisionSvPart,
  splitRevision,
  unescapeLinkTargets,
  wikiTitleResolver,
} from '../md/syncMd'
import { reindexPageTags } from '../md/tagIndex'
import { reindexPageTasks } from '../md/taskIndex'
import { reindexPageChunks } from '../context/chunkIndex'
import { reindexPageText } from '../md/textIndex'
import { findVisiblePage, visibleTo } from '../pageDto'
import { assertTopLevelInRange } from '../tokenRange'
import { actorOf } from '../context/attribution'
import { recordPageEvents } from '../context/changeLog'
import { outboxCommitted } from '../outbox'
import type { ParsedFrontmatter } from '../md/syncMd'
import { sectionOf } from '../sight'

/**
 * Obsidian vault two-way sync — server side (experimental `vault-sync`, registered only when the
 * flag is on). Protocol: docs/adr/0200-vault-sync-protocol.md. Endpoints (all under /api):
 *
 *   GET    /workspaces/:id/sync/changes?since=<cursor>  page tree + revisions of changed docs
 *   POST   /workspaces/:id/sync/read  { ids }           canonical markdown for ≤100 pages
 *   POST   /workspaces/:id/sync/pages { … }             create doc/folder page (optionally with md)
 *   PUT    /pages/:id/sync/md { markdown, expectedRevision }  write; 412 on revision mismatch
 *   DELETE /pages/:id/sync?expectedRevision=…           trash a leaf page; 412 on mismatch
 *
 * Writes reuse the snapshot-restore path (Hocuspocus DirectConnection → BlockNote fragment), so
 * browsers editing the page receive the change live and the store hook re-indexes it.
 */

const MAX_LIST = 20_000
const MAX_READ_BATCH = 100
const MAX_MD_CHARS = 1_500_000
const TRASH_OVERLAP_MS = 10 * 60_000
const EMPTY_BLOCKS: AnyBlock[] = [{ type: 'paragraph', content: [] }]

const changesQuerySchema = z.object({
  since: z.iso.datetime({ offset: true }).optional(),
  /** the client keeps the files of pages that are missing from an answer marked `complete: false` (docs/adr/2761-*) */
  withheld: z.literal('1').optional(),
})
const readBodySchema = z.object({ ids: z.array(z.uuid().toLowerCase()).min(1).max(MAX_READ_BATCH) })
const writeBodySchema = z.object({
  markdown: z.string().max(MAX_MD_CHARS),
  expectedRevision: z.string().min(1).max(80),
})
const createBodySchema = z.object({
  parentId: z.uuid().toLowerCase().nullable().optional(),
  title: z.string().max(300),
  kind: z.enum(['doc', 'folder']),
  markdown: z.string().max(MAX_MD_CHARS).optional(),
  /** Retry key of this create (docs/adr/2166-*): the same key creates the page once. */
  clientKey: z.uuid().toLowerCase().optional(),
})
const deleteQuerySchema = z.object({ expectedRevision: z.string().min(1).max(80).optional() })

/**
 * Page id of a vault-sync create with a client key (docs/adr/2166-*): derived from the workspace and
 * the key, so a retried create finds the page the lost first attempt made, and the CLI can tell that
 * page apart from others before asking. The CLI computes the same value (apps/cli/src/sync/vault.ts
 * `syncCreateId`). The key is a random UUID the client keeps until the create succeeded; nobody can
 * pick a key that lands on a given existing id.
 */
export function syncCreateId(workspaceId: string, clientKey: string): string {
  const h = createHash('sha256').update(`inkling-vault-sync-create\u0000${workspaceId.toLowerCase()}\u0000${clientKey.toLowerCase()}`).digest()
  h[6] = (h[6] & 0x0f) | 0x40
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}

/**
 * Frontmatter keys of a note that the page does not store (docs/adr/2168-*): the parser's dropped
 * keys (nested maps, block scalars) plus keys that did not become a property (the reserved
 * `updated`, keys past the property limit). The CLI keeps them in the note instead of rewriting
 * them away.
 */
function droppedKeys(fm: ParsedFrontmatter, properties: { name: string }[]): string[] {
  const out = [...fm.dropped]
  const stored = new Set(properties.map((p) => p.name.toLowerCase()))
  for (const raw of fm.data.keys()) {
    const key = raw.trim()
    const lower = key.toLowerCase()
    if (!key || lower === 'inkling-id' || lower === 'aliases' || lower === 'alias') continue
    if (!stored.has(key.slice(0, 60).toLowerCase())) out.push(raw)
  }
  return out
}

interface MetaRow {
  id: string
  workspaceId: string
  kind: string
  properties: unknown
  aliases: unknown
}

async function loadState(pageId: string): Promise<Uint8Array | null> {
  const row = (
    await db.select({ state: pageDocs.state }).from(pageDocs).where(eq(pageDocs.pageId, pageId)).limit(1)
  )[0]
  return row?.state ?? null
}

/**
 * `targetId:title|…` of each page's live link targets that the reader may see (from the page_links
 * index kept by the store hook). One grouped query for any number of pages. The titles a reader may
 * not see are not in their text either (`linkTitles`), so two readers have the same revision only
 * when they have the same text, and nobody learns that a page hidden from them was renamed
 * (docs/adr/2850-*).
 */
async function linkSigs(ids: string[], userId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 1000) {
    const rows = await db
      .select({
        id: pageLinks.sourcePageId,
        sig: sql<string>`string_agg(${pageLinks.targetPageId}::text || ':' || ${pages.title}, '|' ORDER BY ${pageLinks.targetPageId})`,
      })
      .from(pageLinks)
      .innerJoin(pages, eq(pages.id, pageLinks.targetPageId))
      .where(and(inArray(pageLinks.sourcePageId, ids.slice(i, i + 1000)), isNull(pages.deletedAt), visibleTo(userId)))
      .groupBy(pageLinks.sourcePageId)
    for (const r of rows) out.set(r.id, r.sig)
  }
  return out
}

/**
 * Format of the sync Markdown, part of every revision's metadata half: a token issued for another
 * format never matches, so a client holding text in the old form merges with the current form
 * instead of writing it over the page. `2` (0.17): blocks without a plain form as block tokens
 * (docs/adr/2169-*); before it the half had no marker.
 */
const SYNC_MD_FORMAT = 'md2'
const metaOf = (properties: unknown, aliases: unknown, sig: string) => metaHash(properties, aliases, `${SYNC_MD_FORMAT}|${sig}`)

async function pageMetaHash(page: MetaRow, userId: string): Promise<string> {
  const sig = (await linkSigs([page.id], userId)).get(page.id) ?? ''
  return metaOf(page.properties, page.aliases, sig)
}

/** The metadata half as servers before 0.17 wrote it (DELETE accepts it, docs/adr/2169-*). */
async function pageMetaHashBefore017(page: MetaRow, userId: string): Promise<string> {
  const sig = (await linkSigs([page.id], userId)).get(page.id) ?? ''
  return metaHash(page.properties, page.aliases, sig)
}

/** Current blocks + revision, read at the same instant (live doc preferred over page_docs). */
async function snapshotPage(page: MetaRow, userId: string): Promise<{ blocks: AnyBlock[]; revision: string }> {
  const meta = await pageMetaHash(page, userId)
  const live = liveDoc(page.id)
  if (live) {
    // Copy read: yDocToBlocks on the live doc deletes nodes the server schema does not know.
    const blocks = readBlocks(live)
    return { blocks, revision: revisionFromDoc(live, meta) }
  }
  const state = await loadState(page.id)
  return {
    blocks: state && state.length ? stateToBlocks(state) : EMPTY_BLOCKS,
    revision: revisionFromState(state, meta),
  }
}

async function cacheHash(pageId: string, revision: string, contentHash: string): Promise<void> {
  await db
    .insert(pageSyncHashes)
    .values({ pageId, revision, contentHash })
    .onConflictDoUpdate({
      target: pageSyncHashes.pageId,
      set: { revision, contentHash, updatedAt: new Date() },
    })
}

/**
 * True when page_links names every page of this workspace the blocks link to. The index is rebuilt a
 * few seconds after an edit; until then the revision does not name the titles in the text, so two
 * readers could have one revision and two texts, and the hash must not be stored under it
 * (docs/adr/2850-*).
 */
async function linksIndexed(page: MetaRow, blocks: AnyBlock[]): Promise<boolean> {
  const ids = extractInternalLinks(blocks).filter((id) => id !== page.id)
  if (!ids.length) return true
  const [late] = await db
    .select({ id: pages.id })
    .from(pages)
    .where(
      and(
        inArray(pages.id, ids),
        eq(pages.workspaceId, page.workspaceId),
        isNull(pages.deletedAt),
        sql`NOT EXISTS (SELECT 1 FROM page_links l WHERE l.source_page_id = ${page.id} AND l.target_page_id = ${pages.id})`,
      ),
    )
    .limit(1)
  return !late
}

async function importBlocks(
  markdownBody: string,
  workspaceId: string,
  userId: string,
): Promise<AnyBlock[]> {
  const resolve = wikiTitleResolver(await buildTitleResolver(workspaceId, new Map(), userId))
  const blocks = await markdownToBlocks(hoistInlineImages(markdownBody), resolve)
  unescapeLinkTargets(blocks)
  return blocks.length ? blocks : EMPTY_BLOCKS
}

async function renderPage(page: MetaRow, userId: string) {
  const { blocks, revision } = await snapshotPage(page, userId)
  const markdown = await renderSyncMarkdown(page, blocks, await visibleLinkTitles(blocks, page.workspaceId, userId))
  const contentHash = contentHashOf(markdown)
  if (await linksIndexed(page, blocks)) await cacheHash(page.id, revision, contentHash)
  return { revision, contentHash, markdown }
}

/**
 * Fingerprint of a page's stored properties and aliases. PUT writes them only while it is still the
 * one it read (docs/adr/2851-*); text of the jsonb, so a value JavaScript cannot hold exactly
 * compares equal to itself.
 */
const metaSum = sql<string>`md5(concat(${pages.properties}::text, chr(10), ${pages.aliases}::text))`

async function loadMetaRow(pageId: string, userId: string): Promise<(MetaRow & { metaSum: string }) | null> {
  const row = (
    await db
      .select({
        id: pages.id,
        workspaceId: pages.workspaceId,
        kind: pages.kind,
        properties: pages.properties,
        aliases: pages.aliases,
        metaSum,
      })
      .from(pages)
      // outside the workspace: "not found", like a missing id (docs/adr/1301-*)
      .where(and(eq(pages.id, pageId), isNull(pages.deletedAt), visibleTo(userId), memberOrGuestSql(pages.workspaceId, userId, false)))
      .limit(1)
  )[0]
  return row ?? null
}

function preconditionFailed(reply: FastifyReply, current: Record<string, unknown>) {
  return reply.code(412).send({
    error: {
      code: 'REVISION_MISMATCH',
      message: 'The page changed on the server since your last sync',
    },
    current,
  })
}

async function reindexAll(pageId: string, blocks: AnyBlock[]): Promise<void> {
  forgetDocIndex(pageId) // out-of-band rewrite: the live indexer must not trust its signatures
  await reindexPageLinks(pageId, blocks)
  await reindexPageText(pageId, blocks)
  await reindexPageChunks(pageId, blocks)
  await reindexPageTags(pageId, blocks)
  await reindexPageTasks(pageId, blocks)
}

export async function registerSyncRoutes(app: FastifyInstance): Promise<void> {
  // ---------------------------------------------------------------------------
  // change feed
  // ---------------------------------------------------------------------------
  app.get(
    '/workspaces/:id/sync/changes',
    { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } },
    async (req) => {
      const user = getUser(req)
      const workspaceId = idParam(req.params)
      await requireMembership(workspaceId, user.id)
      const { since, withheld } = changesQuerySchema.parse(req.query)
      // Pages this token does not see are left out like pages that do not exist. A client from before 0.29 takes
      // a page it once synced and no longer finds for deleted: it would move the note away, or upload an edited
      // one as a new page that every token sees. Such a client gets nothing instead (docs/adr/2761-*).
      const partial = await hidesPagesHere(db, workspaceId, user.id)
      if (partial && !withheld) {
        throw new AppError(409, SYNC_CLIENT_OUTDATED, 'This version of inklingctl is too old for this workspace: it would take notes this token cannot see for deleted ones. Nothing was changed. Update inklingctl and run sync again')
      }
      const sinceDate = since ? new Date(since) : null
      // cursor overlaps by a few seconds so commits racing this read are seen next time
      const cursor = new Date(Date.now() - 5000).toISOString()

      const rows = await db
        .select({
          id: pages.id,
          parentId: pages.parentId,
          kind: pages.kind,
          title: pages.title,
          updatedAt: pages.updatedAt,
          properties: pages.properties,
          aliases: pages.aliases,
        })
        .from(pages)
        .where(and(eq(pages.workspaceId, workspaceId), isNull(pages.deletedAt), visibleTo(user.id)))
        .orderBy(pages.sortOrder, pages.createdAt)
        .limit(MAX_LIST + 1)
      if (rows.length > MAX_LIST) {
        throw new AppError(413, 'TOO_MANY_PAGES', `Workspace has more than ${MAX_LIST} pages`)
      }

      // revisions only for docs changed since the cursor (or all docs on a first sync)
      // + docs linking to anything renamed/changed/trashed since the cursor (their exported
      //   [[Title]] text changes even though their own document did not)
      const referrers = new Set<string>()
      if (sinceDate) {
        const touched = rows.filter((r) => r.updatedAt > sinceDate).map((r) => r.id)
        const trashedIds = (
          await db
            .select({ id: pages.id })
            .from(pages)
            .where(and(eq(pages.workspaceId, workspaceId), isNotNull(pages.deletedAt), gt(pages.deletedAt, sinceDate), visibleTo(user.id)))
            .limit(MAX_LIST)
        ).map((x) => x.id)
        const targets = [...touched, ...trashedIds]
        for (let i = 0; i < targets.length; i += 1000) {
          const refs = await db
            .select({ id: pageLinks.sourcePageId })
            .from(pageLinks)
            .where(inArray(pageLinks.targetPageId, targets.slice(i, i + 1000)))
          for (const r of refs) referrers.add(r.id)
        }
      }
      const changed = rows.filter(
        (r) => r.kind === 'doc' && (!sinceDate || r.updatedAt > sinceDate || referrers.has(r.id)),
      )
      const sigs = await linkSigs(changed.map((r) => r.id), user.id)
      const revisions = new Map<string, string>()
      const needState: typeof changed = []
      for (const r of changed) {
        const live = liveDoc(r.id)
        if (live) revisions.set(r.id, revisionFromDoc(live, metaOf(r.properties, r.aliases, sigs.get(r.id) ?? '')))
        else needState.push(r)
      }
      // page_docs in bounded chunks — only the state vector is derived, the doc is never built
      for (let i = 0; i < needState.length; i += 200) {
        const chunk = needState.slice(i, i + 200)
        const states = await db
          .select({ pageId: pageDocs.pageId, state: pageDocs.state })
          .from(pageDocs)
          .where(inArray(pageDocs.pageId, chunk.map((c) => c.id)))
        const byId = new Map(states.map((s) => [s.pageId, s.state]))
        for (const r of chunk) {
          revisions.set(r.id, revisionFromState(byId.get(r.id) ?? null, metaOf(r.properties, r.aliases, sigs.get(r.id) ?? '')))
        }
      }
      const hashes = new Map<string, { revision: string; contentHash: string }>()
      const ids = [...revisions.keys()]
      for (let i = 0; i < ids.length; i += 1000) {
        const cached = await db
          .select({
            pageId: pageSyncHashes.pageId,
            revision: pageSyncHashes.revision,
            contentHash: pageSyncHashes.contentHash,
          })
          .from(pageSyncHashes)
          .where(inArray(pageSyncHashes.pageId, ids.slice(i, i + 1000)))
        for (const c of cached) hashes.set(c.pageId, c)
      }

      let trashed: { id: string; deletedAt: string }[] = []
      if (sinceDate) {
        const t = await db
          .select({ id: pages.id, deletedAt: pages.deletedAt })
          .from(pages)
          .where(
            and(
              eq(pages.workspaceId, workspaceId),
              isNotNull(pages.deletedAt),
              // deleted_at is the start of its transaction, which may have waited for the tree lock
              // past the cursor's overlap; a page missed here would keep its note in the vault
              gt(pages.deletedAt, new Date(sinceDate.getTime() - TRASH_OVERLAP_MS)),
              visibleTo(user.id),
            ),
          )
          .limit(MAX_LIST)
        trashed = t.map((x) => ({ id: x.id, deletedAt: (x.deletedAt as Date).toISOString() }))
      }

      return {
        cursor,
        // false: some pages are not shown to this token; a page missing here was not necessarily deleted
        complete: !partial,
        pages: rows.map((r) => {
          const revision = revisions.get(r.id) ?? null
          const cached = hashes.get(r.id)
          return {
            id: r.id,
            parentId: r.parentId,
            kind: r.kind,
            title: r.title,
            updatedAt: r.updatedAt.toISOString(),
            revision,
            contentHash: revision && cached?.revision === revision ? cached.contentHash : null,
          }
        }),
        trashed,
      }
    },
  )

  // ---------------------------------------------------------------------------
  // batch read
  // ---------------------------------------------------------------------------
  app.post(
    '/workspaces/:id/sync/read',
    // a POST that only reads: open to read-only tokens, which can read the same pages elsewhere
    { preHandler: requireUser, config: { rateLimit: { max: 120, timeWindow: '1 minute' }, bearerReadOnlyOk: true } },
    async (req) => {
      const user = getUser(req)
      const workspaceId = idParam(req.params)
      await requireMembership(workspaceId, user.id)
      const { ids } = readBodySchema.parse(req.body)
      const rows = await db
        .select({
          id: pages.id,
          workspaceId: pages.workspaceId,
          kind: pages.kind,
          properties: pages.properties,
          aliases: pages.aliases,
        })
        .from(pages)
        .where(
          and(
            inArray(pages.id, ids),
            eq(pages.workspaceId, workspaceId),
            eq(pages.kind, 'doc'),
            isNull(pages.deletedAt),
            visibleTo(user.id),
          ),
        )
      const out = []
      for (const r of rows) out.push({ id: r.id, ...(await renderPage(r, user.id)) })
      const found = new Set(rows.map((r) => r.id))
      return { pages: out, missing: ids.filter((id) => !found.has(id)) }
    },
  )

  // ---------------------------------------------------------------------------
  // write with optimistic concurrency
  // ---------------------------------------------------------------------------
  app.put(
    '/pages/:id/sync/md',
    {
      preHandler: requireUser,
      bodyLimit: 4 * 1024 * 1024,
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const body = writeBodySchema.parse(req.body)
      const page = await loadMetaRow(id, user.id)
      if (!page) throw notFound()
      const checked = await requireMembershipAcl(page.workspaceId, user.id)
      await assertPageEditable(id, user.id, checked)
      if (page.kind !== 'doc') throw badRequest('Only document pages hold markdown')

      // A token from before 0.15.1 (no deletion half, docs/adr/1920-*) never matches below: the
      // client gets the current version with the 412 and merges, so a deletion it never saw survives.
      const expected = splitRevision(body.expectedRevision)

      // (1) parse outside the document lock (async BlockNote parser)
      const fm = parseFrontmatter(body.markdown)
      const meta = frontmatterToMeta(fm, page.properties, page.aliases)
      const incoming = await importBlocks(fm.body, page.workspaceId, user.id)
      blocksToStateBuffer(incoming) // throws on unconvertible input — live doc untouched

      // A stale token is refused (412 with the current version), except when the page already holds
      // exactly this note: a retried write whose first answer was lost (docs/adr/2166-*). Nothing is
      // written then, so nothing can be lost.
      const stale = async () => {
        const now = await loadMetaRow(id, user.id) // as it is by now, properties included
        if (!now) throw notFound()
        const cur = await renderPage(now, user.id)
        const titles = await visibleLinkTitles(incoming, page.workspaceId, user.id)
        const asSent = await renderSyncMarkdown({ id: page.id, properties: meta.properties, aliases: meta.aliases }, incoming, titles)
        if (contentHashOf(asSent) === cur.contentHash) return { ...cur, droppedFrontmatterKeys: droppedKeys(fm, meta.properties) }
        return preconditionFailed(reply, cur)
      }

      // (2) metadata half of the token — properties/aliases
      if (expected.meta !== (await pageMetaHash(page, user.id))) return stale()

      // a full workspace takes no body write (LIMIT_STORAGE, docs/adr/2506-*)
      await assertWorkspaceWritable(db, page.workspaceId, id)
      // (3) compare-and-write on the live document in ONE synchronous Yjs section
      let mismatch = false
      let rewrote = false
      let updated: (MetaRow & { scope: string }) | undefined
      const conn = await hocuspocus.openDirectConnection(id)
      try {
        // Echo of the current blocks (async, before the synchronous section): lets the minimal
        // replace recognise blocks the note left alone through the Markdown round trip.
        const echo = conn.document
          ? await buildEchoIndex(readBlocks(conn.document), wikiTitleResolver(await buildTitleResolver(page.workspaceId, new Map(), user.id)), {}, incoming).catch(() => null)
          : null
        // Properties changed while the note was parsed and compared: refused before anything is written.
        mismatch = (await loadMetaRow(id, user.id))?.metaSum !== page.metaSum
        if (mismatch) return await stale()
        // under the write gate: a page hidden or locked since the check above is not written (docs/adr/1150-*)
        await gatedTransact(conn, (doc) => {
          const current = splitRevision(revisionFromDoc(doc, expected.meta)).doc
          if (current !== expected.doc) {
            mismatch = true
            return
          }
          const frag = doc.getXmlFragment('document')
          // A minimal edit of the whole document (the update_page replace path, docs/adr/1500-*):
          // blocks the note did not change keep their nodes, so typing still on its way from a
          // browser into them survives instead of landing in deleted text (docs/adr/1920-*).
          if (frag.length > 0) {
            try {
              applyDocumentReplace(doc, incoming, echo)
              return
            } catch (err) {
              // validated on a copy first: nothing was written; rewrite as before
              console.warn(`[vault-sync] minimal replace not applied (${errorMessage(err)}); rewriting the document`)
            }
          }
          rewrote = frag.length > 0
          doc.transact(() => {
            frag.delete(0, frag.length)
            blocksToXmlFragment(incoming, frag)
          })
        }, pageEditGate(id, page.workspaceId, user.id, checked))
        // (4) metadata (frontmatter), only over the properties the note was compared with. Someone who
        // changed them since the check above keeps their change: the body is in, the answer is 412 with
        // the current version, and the client merges its frontmatter with it (docs/adr/2851-*).
        if (!mismatch) {
          ;[updated] = await db
            .update(pages)
            .set({ properties: meta.properties, aliases: meta.aliases, updatedAt: new Date() })
            .where(and(eq(pages.id, id), sql`${metaSum} = ${page.metaSum}`))
            .returning({
              id: pages.id,
              workspaceId: pages.workspaceId,
              kind: pages.kind,
              properties: pages.properties,
              aliases: pages.aliases,
              scope: pages.scope,
            })
        }
      } finally {
        await conn.disconnect()
      }
      if (mismatch) return stale()
      // a full rewrite takes the body away wholesale: device copies must not merge blindly (docs/adr/2201-*)
      if (rewrote) await bumpDocGen(id)

      if (!updated) return stale()
      noteProperties(user, updated, page.properties, updated.properties) // docs/adr/3180-*
      const result = await renderPage(updated, user.id)
      return { ...result, droppedFrontmatterKeys: droppedKeys(fm, meta.properties) }
    },
  )

  // ---------------------------------------------------------------------------
  // create
  // ---------------------------------------------------------------------------
  app.post(
    '/workspaces/:id/sync/pages',
    {
      preHandler: requireUser,
      bodyLimit: 4 * 1024 * 1024,
      config: { rateLimit: { max: 600, timeWindow: '1 minute' } },
    },
    async (req) => {
      const user = getUser(req)
      const workspaceId = idParam(req.params)
      const role = await requireMembership(workspaceId, user.id)
      const body = createBodySchema.parse(req.body)

      const parentId = body.parentId ?? null
      // a subtree-limited connection creates only under its subtree (docs/adr/1202-*)
      if (!parentId) assertTopLevelInRange(workspaceId, user.id)
      if (parentId) {
        const parent = await findVisiblePage(parentId, user.id)
        if (!parent || parent.workspaceId !== workspaceId) throw badRequest('Invalid parent page')
      }

      let properties: unknown = []
      let aliases: unknown = []
      let blocks: AnyBlock[] = EMPTY_BLOCKS
      let dropped: string[] = []
      if (body.kind === 'doc' && body.markdown !== undefined) {
        const fm = parseFrontmatter(body.markdown)
        const meta = frontmatterToMeta(fm, [], [])
        properties = meta.properties
        aliases = meta.aliases
        dropped = droppedKeys(fm, meta.properties)
        blocks = await importBlocks(fm.body, workspaceId, user.id)
      }
      const state = body.kind === 'doc' ? blocksToStateBuffer(blocks) : null

      // A retried create (docs/adr/2166-*): the page the first attempt made is answered again, as it is
      // now. Only a live page of this workspace, kind and author counts; otherwise a fresh id is used.
      let wantedId = body.clientKey ? syncCreateId(workspaceId, body.clientKey) : null
      if (wantedId) {
        const prev = await findVisiblePage(wantedId, user.id)
        const [own] = prev
          ? await db.select({ createdBy: pages.createdBy }).from(pages).where(eq(pages.id, wantedId)).limit(1)
          : []
        if (prev && prev.workspaceId === workspaceId && prev.kind === body.kind && own?.createdBy === user.id) {
          const pageOut = { id: prev.id, parentId: prev.parentId, kind: prev.kind, title: prev.title, updatedAt: new Date(prev.updatedAt).toISOString() }
          if (body.kind !== 'doc') return { page: pageOut, replayed: true }
          const meta = await loadMetaRow(prev.id, user.id)
          if (meta) return { page: pageOut, replayed: true, ...(await renderPage(meta, user.id)), droppedFrontmatterKeys: dropped }
        }
        // the id is taken by something else (a trashed page, another kind): an ordinary new id
        if (prev || (await db.select({ id: pages.id }).from(pages).where(eq(pages.id, wantedId)).limit(1)).length) wantedId = null
      }

      // Tree change: parent liveness, depth cap and public-folder rule under the tree lock
      // (docs/adr/0800-*).
      const created = await withTreeLock(workspaceId, async (tx) => {
        let scope: PageScope = 'shared'
        if (parentId) {
          const chain = await assertPlacement(tx, { workspaceId, parentId, role, userId: user.id, append: true })
          await assertAiAddition(tx, parentId, { title: body.title, blocks })
          scope = sectionOf(chain[0])
        }
        const parentCond = parentId ? eq(pages.parentId, parentId) : isNull(pages.parentId)
        const [{ maxSort }] = await tx
          .select({ maxSort: max(pages.sortOrder) })
          .from(pages)
          .where(and(eq(pages.workspaceId, workspaceId), parentCond))
        await assertWorkspaceRoom(tx, workspaceId, { pages: 1 }) // docs/adr/2505-*
        const [row] = await tx
          .insert(pages)
          .values({
            ...(wantedId ? { id: wantedId } : {}),
            workspaceId,
            parentId,
            kind: body.kind,
            scope,
            title: body.title,
            sortOrder: (maxSort ?? 0) + 1000,
            createdBy: user.id,
            properties,
            aliases,
          })
          .returning({
            id: pages.id,
            workspaceId: pages.workspaceId,
            parentId: pages.parentId,
            kind: pages.kind,
            title: pages.title,
            updatedAt: pages.updatedAt,
            properties: pages.properties,
            aliases: pages.aliases,
          })
        if (state) await tx.insert(pageDocs).values({ pageId: row.id, state })
        await settleCreated(tx, row.id) // docs/adr/2762-*
        return row
      })
      if (body.kind !== 'doc') {
        return {
          page: {
            id: created.id,
            parentId: created.parentId,
            kind: created.kind,
            title: created.title,
            updatedAt: created.updatedAt.toISOString(),
          },
        }
      }
      await reindexAll(created.id, blocks)
      const result = await renderPage(created, user.id)
      return {
        page: {
          id: created.id,
          parentId: created.parentId,
          kind: created.kind,
          title: created.title,
          updatedAt: created.updatedAt.toISOString(),
        },
        ...result,
        droppedFrontmatterKeys: dropped,
      }
    },
  )

  // ---------------------------------------------------------------------------
  // delete (trash) — only a leaf page, only if unchanged since the client's last sync
  // ---------------------------------------------------------------------------
  app.delete(
    '/pages/:id/sync',
    { preHandler: requireUser, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const user = getUser(req)
      const id = idParam(req.params)
      const { expectedRevision } = deleteQuerySchema.parse(req.query)
      const page = await loadMetaRow(id, user.id)
      if (!page) throw notFound()
      await requireMembership(page.workspaceId, user.id)
      await assertPageEditable(id, user.id)

      if (page.kind === 'doc') {
        if (!expectedRevision) throw badRequest('expectedRevision is required for documents')
        const { revision } = await snapshotPage(page, user.id)
        // A token from before 0.15.1 has no deletion half (docs/adr/1920-*). Trashing is still safe
        // when nothing was inserted or reformatted since (same state vector, same metadata): only
        // deletions can have happened, and the whole page goes to the trash anyway.
        // A token from before 0.17 has the metadata half without the format marker (docs/adr/2169-*):
        // the same page state, so trashing is as safe as with a current token.
        const exp = splitRevision(expectedRevision)
        const cur = splitRevision(revision)
        const metaOk = exp.meta === cur.meta || exp.meta === (await pageMetaHashBefore017(page, user.id))
        const legacyOk =
          metaOk &&
          (exp.doc === cur.doc || (isLegacyRevision(expectedRevision) && revisionSvPart(expectedRevision) === revisionSvPart(revision)))
        if (revision !== expectedRevision && !legacyOk) return preconditionFailed(reply, await renderPage(page, user.id))
      }
      // Leaf check and trash in one transaction under the tree lock, so a child created
      // concurrently is either seen here (409) or refused by its own placement check.
      let trashed = 0
      await withTreeLock(page.workspaceId, async (tx) => {
        // before the answer below, which asks for sub-pages this connection may not see (docs/adr/2761-*)
        await assertNothingHiddenBelow(tx, id, user.id)
        const child = await tx
          .select({ id: pages.id })
          .from(pages)
          .where(and(eq(pages.parentId, id), isNull(pages.deletedAt)))
          .limit(1)
        if (child.length) {
          throw new AppError(409, 'HAS_CHILDREN', 'The page has sub-pages; delete them first')
        }
        await assertDividerMayMove(tx, id, 'leaves')
        const [wasIn] = await listsOf(tx, [id])
        const rows = await tx
          .update(pages)
          .set({ deletedAt: sql`now()` })
          .where(and(eq(pages.id, id), isNull(pages.deletedAt)))
          .returning({ id: pages.id })
        if (wasIn?.dividerBefore) await settleList(tx, wasIn)
        // the change feed sees a vault delete like a trash from the web app (docs/adr/1150-*)
        await recordPageEvents(rows.map((r) => ({ pageId: r.id, kind: 'page_trashed' as const })), actorOf(user), tx)
        trashed = rows.length
      })
      if (trashed) outboxCommitted(['change'])
      return reply.code(204).send()
    },
  )
}
