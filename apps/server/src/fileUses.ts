import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import * as Y from 'yjs'
import { db } from './db/index'
import { conflict } from './errors'
import { unstoredPageDocs } from './liveConnections'
import { purgeDeletedSubtrees, TREE_MAX_DEPTH, withTreeLock, type AttachedFile, type FilesSettled, type Tx } from './pageTree'
import { snapshotDoc } from './snapshotStore'
import { applyStoredState } from './yState'
import { isPrivate, openToAll } from './sight'
import type { StoredScope } from './sight'

/**
 * Files other pages still use when their page is deleted forever (docs/adr/2606-*).
 *
 * `files.page_id` is the page a file was uploaded to: it decides who may download the file and when
 * it goes. Duplicating, pasting, splitting and templates copy the `/files/<id>` URL, not the row, so
 * deleting the first page used to take the pictures of every copy with it. `purgePages` therefore
 *
 *  1. looks, without any lock, for other pages of the workspace that use the files (stored bodies,
 *     cover, icon, properties, row templates, version history) and for page templates that do;
 *  2. takes the tree lock and looks again only at what was written since (row versions newer than
 *     the first look, and open documents that are not stored yet);
 *  3. moves each used file to one of those pages when nobody gains access by it (`placeFile`),
 *     deletes the others, and deletes the pages, all in that transaction.
 */

type Exec = Pick<typeof db, 'execute'>

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const URL_PREFIX = Buffer.from('/files/')
/** Pages whose rows are listed per statement, and bytes of documents read per statement. */
const PAGES_PER_STEP = 500
const BYTES_PER_STEP = 8 * 1024 * 1024
/** What the second look may read while the tree lock is held; more than that starts over without it. */
const RECHECK_MAX_PAGES = 500
const RECHECK_MAX_BYTES = 32 * 1024 * 1024
const ATTEMPTS = 3

/** Keys whose strings are something a person reads, not a link: a typed address uses no file. */
const TEXT_KEYS = new Set(['text', 'name', 'caption', 'title', 'label', 'alt'])

function uuidArray(ids: Iterable<string>): string {
  return `{${[...ids].join(',')}}`
}

// ---------------------------------------------------------------------------
// Reading documents
// ---------------------------------------------------------------------------

/** The `wanted` ids whose `/files/<id>` occurs anywhere in the bytes (Yjs V1 and V2 keep URLs whole). */
export function fileIdsInBytes(bytes: Uint8Array, wanted: ReadonlySet<string>): Set<string> {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out = new Set<string>()
  for (let at = buf.indexOf(URL_PREFIX); at >= 0; at = buf.indexOf(URL_PREFIX, at + URL_PREFIX.length)) {
    const from = at + URL_PREFIX.length
    const id = buf.toString('latin1', from, from + 36).toLowerCase()
    if (wanted.has(id)) out.add(id)
  }
  return out
}

function collectFromValue(value: unknown, key: string, wanted: ReadonlySet<string>, out: Set<string>): void {
  if (typeof value === 'string') {
    if (TEXT_KEYS.has(key) || !value.includes('/files/')) return
    for (const m of value.matchAll(new RegExp(`/files/(${UUID})`, 'gi'))) {
      const id = m[1].toLowerCase()
      if (wanted.has(id)) out.add(id)
    }
  } else if (Array.isArray(value)) {
    for (const v of value) collectFromValue(v, key, wanted, out)
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) collectFromValue(v, k, wanted, out)
  }
}

/** Strings that are exactly `/files/<id>`, whatever their key (cover, icon, property values). */
function collectWhole(value: unknown, wanted: ReadonlySet<string>, out: Set<string>): void {
  if (typeof value === 'string') {
    const id = value.startsWith('/files/') ? value.slice('/files/'.length).toLowerCase() : ''
    if (wanted.has(id)) out.add(id)
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectWhole(v, wanted, out)
  }
}

function collectFromXml(node: unknown, wanted: ReadonlySet<string>, out: Set<string>): void {
  if (node instanceof Y.XmlText) {
    // marks (links) are attributes of the runs; the text itself is not looked at
    for (const run of node.toDelta() as { attributes?: unknown }[]) collectFromValue(run.attributes, '', wanted, out)
    return
  }
  if (node instanceof Y.XmlElement) collectFromValue(node.getAttributes(), '', wanted, out)
  if (node instanceof Y.XmlFragment) for (const child of node.toArray()) collectFromXml(child, wanted, out)
}

/**
 * The `wanted` files a document uses: attachment blocks, links and canvas pictures, read from the
 * Yjs tree so that blocks the server's editor schema does not know count too.
 */
export function filesUsedByDoc(doc: Y.Doc, wanted: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  collectFromXml(doc.getXmlFragment('document'), wanted, out)
  collectFromValue(doc.getMap('cnodes').toJSON(), '', wanted, out)
  return out
}

/** Same for a stored whole-document state. A state that cannot be read counts as using what it names. */
export function filesUsedByState(state: Uint8Array, wanted: ReadonlySet<string>): Set<string> {
  const named = fileIdsInBytes(state, wanted)
  if (named.size === 0) return named
  const doc = new Y.Doc()
  try {
    applyStoredState(doc, state)
    if (doc.store.pendingStructs) return named
    return filesUsedByDoc(doc, named)
  } catch {
    return named
  } finally {
    doc.destroy()
  }
}

/** Template content: blocks (legacy) or a page tree whose bodies are base64 Yjs states. */
export function filesUsedByTemplate(content: unknown, wanted: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(walk)
    if (!v || typeof v !== 'object') return
    for (const [k, x] of Object.entries(v)) {
      if (k === 'state' && typeof x === 'string') {
        for (const id of filesUsedByState(Buffer.from(x, 'base64'), wanted)) out.add(id)
      } else if (typeof x === 'string') collectFromValue(x, k, wanted, out)
      else walk(x)
    }
  }
  walk(content)
  return out
}

// ---------------------------------------------------------------------------
// Looking for uses
// ---------------------------------------------------------------------------

export interface FileUses {
  /** File id → pages that use it. */
  pages: Map<string, Set<string>>
  /** Files a page template uses. */
  templates: Set<string>
}

interface Search {
  workspaceId: string
  files: ReadonlySet<string>
  /** The pages being deleted. */
  exclude: string[]
  /** Set when every file sits on private pages: only private pages of these authors can take them. */
  owners: string[] | null
}

function addUse(uses: FileUses, fileId: string, pageId: string): void {
  const set = uses.pages.get(fileId)
  if (set) set.add(pageId)
  else uses.pages.set(fileId, new Set([pageId]))
}

function searchedPages(s: Search): SQL {
  const owners = s.owners ? sql`AND p.scope = 'private' AND p.created_by = ANY(${uuidArray(s.owners)}::uuid[])` : sql``
  return sql`p.workspace_id = ${s.workspaceId} AND p.id <> ALL(${uuidArray(s.exclude)}::uuid[]) ${owners}`
}

interface SizedRow {
  id: string
  bytes: number | string
}

/** Ids in groups whose documents add up to at most BYTES_PER_STEP (a bigger one is alone). */
function* bySize(rows: SizedRow[]): Generator<string[]> {
  let group: string[] = []
  let bytes = 0
  for (const r of rows) {
    const n = Number(r.bytes)
    if (group.length && bytes + n > BYTES_PER_STEP) {
      yield group
      group = []
      bytes = 0
    }
    group.push(r.id)
    bytes += n
  }
  if (group.length) yield group
}

/** Uses in the given pages. `position` keeps documents without any attachment inside Postgres. */
async function searchPages(exec: Exec, s: Search, pageIds: string[], uses: FileUses): Promise<void> {
  const namesFile = sql`position(convert_to('/files/', 'UTF8') IN x.state) > 0`
  for (let i = 0; i < pageIds.length; i += PAGES_PER_STEP) {
    const step = uuidArray(pageIds.slice(i, i + PAGES_PER_STEP))

    // Cover, icon and property values count when the value is the address itself.
    const fields = (await exec.execute(sql`
      SELECT id, cover_url AS cover, icon, props, properties FROM pages
       WHERE id = ANY(${step}::uuid[])
         AND (cover_url LIKE '/files/%' OR icon LIKE '/files/%' OR props::text LIKE '%/files/%' OR properties::text LIKE '%/files/%')
    `)) as unknown as { id: string; cover: string | null; icon: string | null; props: unknown; properties: unknown }[]
    for (const f of fields) {
      const found = new Set<string>()
      collectWhole([f.cover, f.icon, f.props, f.properties], s.files, found)
      for (const id of found) addUse(uses, id, f.id)
    }

    const docs = (await exec.execute(sql`
      SELECT page_id AS id, octet_length(state) AS bytes FROM page_docs WHERE page_id = ANY(${step}::uuid[])
    `)) as unknown as SizedRow[]
    for (const group of bySize(docs)) {
      const rows = (await exec.execute(sql`
        SELECT x.page_id AS id, x.state FROM page_docs x WHERE x.page_id = ANY(${uuidArray(group)}::uuid[]) AND ${namesFile}
      `)) as unknown as { id: string; state: Uint8Array }[]
      for (const r of rows) for (const id of filesUsedByState(r.state, s.files)) addUse(uses, id, r.id)
    }

    const rowTemplates = (await exec.execute(sql`
      SELECT x.collection_id AS id, x.state FROM collection_row_templates x
       WHERE x.collection_id = ANY(${step}::uuid[]) AND x.state IS NOT NULL AND ${namesFile}
    `)) as unknown as { id: string; state: Uint8Array }[]
    for (const r of rowTemplates) for (const id of filesUsedByState(r.state, s.files)) addUse(uses, id, r.id)

    // Version history: a picture that was removed from the body comes back with a restore. Rows are
    // diffs (docs/adr/1100-*), so a row that names a file is rebuilt before it counts.
    const versions = (await exec.execute(sql`
      SELECT id, octet_length(state) AS bytes FROM page_snapshots WHERE page_id = ANY(${step}::uuid[])
    `)) as unknown as SizedRow[]
    for (const group of bySize(versions)) {
      const rows = (await exec.execute(sql`
        SELECT x.id, x.page_id AS "pageId", x.state FROM page_snapshots x WHERE x.id = ANY(${uuidArray(group)}::uuid[]) AND ${namesFile}
      `)) as unknown as { id: string; pageId: string; state: Uint8Array }[]
      for (const r of rows) {
        const named = fileIdsInBytes(r.state, s.files)
        for (const id of [...named]) if (uses.pages.get(id)?.has(r.pageId)) named.delete(id)
        if (named.size === 0) continue
        let found = named
        try {
          const doc = await snapshotDoc(r.pageId, r.id, exec)
          if (doc) {
            found = filesUsedByDoc(doc, named)
            doc.destroy()
          }
        } catch {
          // a version that cannot be rebuilt counts as using what it names
        }
        for (const id of found) addUse(uses, id, r.pageId)
      }
    }
  }
}

async function searchTemplates(exec: Exec, s: Search, uses: FileUses, writtenSince: SQL = sql``): Promise<void> {
  if (s.owners) return // a template cannot hold a file, and a private page's file never becomes everyone's
  const ids = (await exec.execute(sql`SELECT t.id FROM templates t WHERE t.workspace_id = ${s.workspaceId} ${writtenSince}`)) as unknown as { id: string }[]
  for (const { id } of ids) {
    const rows = (await exec.execute(sql`SELECT content FROM templates WHERE id = ${id}`)) as unknown as { content: unknown }[]
    for (const r of rows) for (const f of filesUsedByTemplate(r.content, s.files)) uses.templates.add(f)
  }
}

export interface FilePlan {
  search: Search
  /** Files of the pages at the first look, with the audience of their page. */
  attached: Map<string, AttachedFile>
  uses: FileUses
  /** Oldest transaction still running at the first look: rows from it or later are read again. */
  horizon: string
}

/** The state moved under the plan: look again without the lock. */
class StalePlan extends Error {}

/** SQL: ids of the trashed subtrees under `rootIds` (the walk of purgeDeletedSubtrees). */
function trashedSubtrees(rootIds: string[]): SQL {
  return sql`WITH RECURSIVE d AS (
      SELECT id, 0 AS depth FROM pages WHERE id = ANY(${uuidArray(rootIds)}::uuid[]) AND deleted_at IS NOT NULL
      UNION ALL
      SELECT p.id, d.depth + 1 FROM pages p JOIN d ON p.parent_id = d.id
       WHERE d.depth < ${TREE_MAX_DEPTH} AND p.deleted_at IS NOT NULL
    )`
}

/** The first look (no lock). Without attachments on the pages it is one query. */
export async function planFiles(workspaceId: string, rootIds: string[]): Promise<FilePlan> {
  const [{ horizon }] = (await db.execute(sql`SELECT pg_snapshot_xmin(pg_current_snapshot())::xid::text AS horizon`)) as unknown as { horizon: string }[]
  const attached = (await db.execute(sql`
    ${trashedSubtrees(rootIds)}
    SELECT f.id, f.page_id AS "pageId", p.scope, p.created_by AS "createdBy"
      FROM files f JOIN pages p ON p.id = f.page_id WHERE f.page_id IN (SELECT id FROM d)
  `)) as unknown as AttachedFile[]
  const search: Search = { workspaceId, files: new Set(attached.map((f) => f.id)), exclude: [], owners: null }
  const plan: FilePlan = { search, attached: new Map(attached.map((f) => [f.id, f])), uses: { pages: new Map(), templates: new Set() }, horizon }
  if (attached.length === 0) return plan
  search.exclude = ((await db.execute(sql`${trashedSubtrees(rootIds)} SELECT DISTINCT id FROM d`)) as unknown as { id: string }[]).map((r) => r.id)
  if (attached.every((f) => isPrivate(f))) {
    search.owners = [...new Set(attached.flatMap((f) => (f.createdBy ? [f.createdBy] : [])))]
    if (search.owners.length === 0) return plan
  }
  const pages = (await db.execute(sql`SELECT p.id FROM pages p WHERE ${searchedPages(search)} ORDER BY p.id`)) as unknown as { id: string }[]
  await searchPages(db, search, pages.map((p) => p.id), plan.uses)
  await searchTemplates(db, search, plan.uses)
  return plan
}

/** The second look, inside the tree lock: only what was written since the first one. */
async function recheck(tx: Exec, plan: FilePlan): Promise<void> {
  const { search, uses, horizon } = plan
  // Transaction ids count in a circle of 2^32: "at or after the horizon, before this statement".
  const since = (xmin: SQL) => sql`((${xmin})::text::bigint - ${horizon}::bigint + 4294967296) % 4294967296
    < (pg_snapshot_xmax(pg_current_snapshot())::xid::text::bigint - ${horizon}::bigint + 4294967296) % 4294967296`
  const changed = (await tx.execute(sql`
    SELECT p.id, coalesce(octet_length(d.state), 0) AS bytes FROM pages p LEFT JOIN page_docs d ON d.page_id = p.id
     WHERE ${searchedPages(search)}
       AND (${since(sql`p.xmin`)} OR (d.page_id IS NOT NULL AND ${since(sql`d.xmin`)})
         OR (p.kind = 'collection' AND EXISTS (SELECT 1 FROM collection_row_templates t WHERE t.collection_id = p.id AND ${since(sql`t.xmin`)})))
     LIMIT ${RECHECK_MAX_PAGES + 1}
  `)) as unknown as SizedRow[]
  if (changed.length > RECHECK_MAX_PAGES || changed.reduce((n, r) => n + Number(r.bytes), 0) > RECHECK_MAX_BYTES) throw new StalePlan()
  await searchPages(tx, search, changed.map((r) => r.id), uses)
  await searchTemplates(tx, search, uses, sql`AND ${since(sql`t.xmin`)}`)

  // Open documents whose last edits are not stored yet (the store debounce, docs/adr/0750-*).
  const open = new Map(unstoredPageDocs().map((d) => [d.pageId, d.doc]))
  if (open.size === 0) return
  const ours = (await tx.execute(sql`
    SELECT p.id FROM pages p WHERE ${searchedPages(search)} AND p.id = ANY(${uuidArray(open.keys())}::uuid[])
  `)) as unknown as { id: string }[]
  for (const { id } of ours) {
    for (const f of filesUsedByState(Y.encodeStateAsUpdate(open.get(id)!), search.files)) addUse(uses, f, id)
  }
}

// ---------------------------------------------------------------------------
// Where a used file goes
// ---------------------------------------------------------------------------

/** A limit (docs/adr/3012-*): its roles, and who passes it by an invitation to its page. */
export interface LimitAudience {
  id: string
  roles: string[]
  people: string[]
}

/** Who can open a page: its scope and author, and who gets in from outside the workspace. */
export interface PageAudience {
  id: string
  scope: StoredScope
  createdBy: string | null
  trashed: boolean
  /** The limits on it and above it: whoever sees the page passes all of them (docs/adr/3012-*). */
  limits?: LimitAudience[]
  /** People with a page row on the page or above who are not members (docs/adr/1252-*). */
  guests: string[]
  /** Public links that show the page: its own and those of the folders above it. */
  links: string[]
}

export type Placement = { to: 'page'; pageId: string } | { to: 'workspace' } | { to: 'delete' }

const within = (a: string[], b: string[]) => a.every((x) => b.includes(x))

/**
 * Whoever passes the limits `on` a page passes those of the page the file is `from`: each of them stands above both, or there is one
 * that lets nobody else through. A copy has limits of its own with the roles of the original (docs/adr/3014-*).
 */
const covered = (from: LimitAudience[] = [], on: LimitAudience[] = []) =>
  from.every((f) => on.some((l) => l.id === f.id || (within(l.roles, f.roles) && within(l.people, f.people))))

/**
 * Where the file of `from` (a page being deleted) goes, given the pages that use it. Never to a
 * place where someone sees it who could not see `from`: a use is only a URL in a document, and
 * anyone who knows an id can write one (docs/adr/2606-*). `users` in order of preference (oldest first).
 *
 *  - From a private page: a private page of the same author, else deleted.
 *  - From a limited page: a page whose limits let nobody else through, else deleted.
 *  - From a shared page: a shared page that no further guest or public link reaches. Without one, the
 *    author of the only private pages that use it, else no page at all (`files.page_id` null: every
 *    member and nobody else), unless a page on a further public link uses it, which would publish it.
 */
export function placeFile(from: PageAudience, users: PageAudience[], inTemplate: boolean): Placement {
  const pick = (list: PageAudience[]): Placement | null => {
    const page = list.find((p) => !p.trashed) ?? list[0]
    return page ? { to: 'page', pageId: page.id } : null
  }
  const own = users.filter((p) => isPrivate(p) && p.createdBy !== null)
  if (isPrivate(from)) {
    return pick(own.filter((p) => p.createdBy === from.createdBy)) ?? { to: 'delete' }
  }
  const shared = users.filter((p) => !isPrivate(p))
  const safe = shared.filter((p) => within(p.guests, from.guests) && within(p.links, from.links) && covered(from.limits, p.limits))
  // the page with the fewest limits first: on a more limited one, fewer readers of the others get the file
  const live = safe.filter((p) => !p.trashed).sort((a, b) => (a.limits?.length ?? 0) - (b.limits?.length ?? 0))[0]
  if (!openToAll(from)) return live ? { to: 'page', pageId: live.id } : { to: 'delete' }
  if (live && (openToAll(live) || shared.length === 1)) return { to: 'page', pageId: live.id }
  if (own.length + shared.length === 0 && !inTemplate) return { to: 'delete' }
  if (!inTemplate) {
    if (shared.length === 0 && new Set(own.map((p) => p.createdBy)).size === 1) return pick(own)!
    if (own.length === 0 && safe.length > 0 && shared.every((p) => p.trashed)) return pick(safe)!
  }
  if (shared.every((p) => within(p.links, from.links))) return { to: 'workspace' }
  return pick([...own, ...safe]) ?? { to: 'delete' }
}

async function audiences(tx: Exec, workspaceId: string, pageIds: Iterable<string>): Promise<PageAudience[]> {
  return (await tx.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id AS page, id, parent_id, kind, share_token, 0 AS depth FROM pages
       WHERE id = ANY(${uuidArray(pageIds)}::uuid[]) AND workspace_id = ${workspaceId}
      UNION ALL
      SELECT u.page, p.id, p.parent_id, p.kind, p.share_token, u.depth + 1
        FROM pages p JOIN up u ON p.id = u.parent_id WHERE u.depth < ${TREE_MAX_DEPTH}
    )
    SELECT p.id, p.scope, p.created_by AS "createdBy", p.deleted_at IS NOT NULL AS trashed,
           ARRAY(SELECT DISTINCT g.user_id::text FROM up u JOIN page_grants g ON g.page_id = u.id
                  WHERE u.page = p.id AND NOT EXISTS (
                    SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${workspaceId} AND m.user_id = g.user_id)) AS guests,
           ARRAY(SELECT u.id::text FROM up u
                  WHERE u.page = p.id AND u.share_token IS NOT NULL AND (u.depth = 0 OR u.kind = 'folder')) AS links,
           (SELECT coalesce(jsonb_agg(jsonb_build_object('id', l.id,
                     'roles', ARRAY(SELECT lr.role_id::text FROM page_limit_roles lr WHERE lr.limit_id = l.id),
                     'people', ARRAY(SELECT g.user_id::text FROM page_grants g WHERE g.page_id = l.page_id AND (l.origin = 'own' OR g.updated_at > l.set_at)))), '[]')
              FROM up u JOIN page_limits l ON l.page_id = u.id WHERE u.page = p.id) AS limits
      FROM pages p WHERE p.id IN (SELECT page FROM up)
     ORDER BY p.created_at, p.id
  `)) as unknown as PageAudience[]
}

/**
 * Inside the tree lock, before the pages go: moves the files other pages use and returns the rest,
 * which purgeDeletedSubtrees deletes. Throws StalePlan when the pages or their files are not the planned ones.
 */
async function settleFiles(tx: Exec, plan: FilePlan, rootIds: string[], attached: AttachedFile[]): Promise<FilesSettled> {
  for (const f of attached) {
    const was = plan.attached.get(f.id)
    if (!was || was.scope !== f.scope || was.createdBy !== f.createdBy) throw new StalePlan()
  }
  if (attached.length === 0) return { remove: [], refused: 0 }
  // A page restored since the first look is one that can use the files, not one that goes.
  const going = (await tx.execute(sql`${trashedSubtrees(rootIds)} SELECT DISTINCT id FROM d`)) as unknown as { id: string }[]
  const gone = new Set(plan.search.exclude)
  if (going.length !== gone.size || going.some((p) => !gone.has(p.id))) throw new StalePlan()
  if (!plan.search.owners || plan.search.owners.length > 0) await recheck(tx, plan)

  const { uses, search } = plan
  const ids = new Set(attached.map((f) => f.pageId))
  for (const set of uses.pages.values()) for (const id of set) ids.add(id)
  const pages = await audiences(tx, search.workspaceId, ids)
  const byId = new Map(pages.map((p) => [p.id, p]))
  const remove: string[] = []
  const moved: { id: string; pageId: string | null }[] = []
  let refused = 0
  for (const f of attached) {
    const usedBy = uses.pages.get(f.id)
    const inTemplate = uses.templates.has(f.id)
    const place = placeFile(byId.get(f.pageId)!, usedBy ? pages.filter((p) => usedBy.has(p.id) && !gone.has(p.id)) : [], inTemplate)
    if (place.to === 'delete') {
      remove.push(f.id)
      if (usedBy || inTemplate) refused++
    } else moved.push({ id: f.id, pageId: place.to === 'page' ? place.pageId : null })
  }
  if (moved.length) {
    await tx.execute(sql`
      UPDATE files f SET page_id = m.page_id
        FROM jsonb_to_recordset(${JSON.stringify(moved.map((m) => ({ id: m.id, page_id: m.pageId })))}::jsonb) AS m(id uuid, page_id uuid)
       WHERE f.id = m.id
    `)
  }
  return { remove, refused }
}

/** purgeDeletedSubtrees with the files settled by `plan`; the caller holds the tree lock. */
export function purgeWithPlan(tx: Tx, rootIds: string[], plan: FilePlan) {
  return purgeDeletedSubtrees(tx, rootIds, (attached) => settleFiles(tx, plan, rootIds, attached))
}

/**
 * Deletes the trashed subtrees under `rootIds` forever, keeping files that other pages use. Returns
 * the ids of deleted files, whose blobs the caller unlinks after this (the commit).
 * `check` runs first inside the lock and returns the roots that may still go.
 */
export async function purgePages(
  workspaceId: string,
  rootIds: string[],
  check: (tx: Tx) => Promise<string[]>,
): Promise<{ fileIds: string[]; purged: number; refused: number }> {
  for (let attempt = 1; ; attempt++) {
    const plan = await planFiles(workspaceId, rootIds)
    try {
      return await withTreeLock(workspaceId, async (tx) => purgeWithPlan(tx, await check(tx), plan))
    } catch (err) {
      if (!(err instanceof StalePlan)) throw err
      if (attempt >= ATTEMPTS) throw conflict('PURGE_BUSY', 'The workspace is changing too fast to delete this page safely. Try again in a moment.')
    }
  }
}
