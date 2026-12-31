import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { onAccessBump } from './aclVersion'
import { db } from './db/index'
import { pages, workspaceMembers } from './db/schema'
import { CAP_EDIT, capsFor } from './editLock'
import { closeUserPageConnections, freezePageConnections, livePagesOf, livePairsIn, peopleOnline, tellPerson, reconnectUserInWorkspace, reconnectUserReadOnly } from './liveConnections'
import { seenOpen } from './liveChanges'
import { visibleTo } from './pageDto'
import { peopleScopeFor, runAsGuest } from './pageGrants'
import { notPrivateSql } from './sight'

/**
 * A person's role or page rights in a workspace changed (docs/adr/2721-*): their open pages there get the
 * rights a new connection would get. Call after the change commits; it never throws.
 *
 *  - may no longer edit: read-only at once and in place, nothing is disconnected (as for a trashed page,
 *    docs/adr/2617-*); an edit still on its way is answered "not applied" and stays in the tab;
 *  - may edit now: the socket reconnects by itself and is authorised anew, with what the tab still holds;
 *  - may no longer see the page: closed as after any loss of access (docs/adr/0754-*);
 *  - unchanged: left alone, like everyone else's connections and the person's other workspaces.
 *
 * One at a time: each run reads the rights after the one before it was applied, so the last change wins. A run that has
 * not begun answers later calls too: a hundred moves in a row do not line up a hundred runs for everyone who has a page open.
 */
export function refreshUserAccess(userId: string, workspaceId: string): Promise<void> {
  const key = `${userId} ${workspaceId}`
  const waitingRun = inLine.get(key)
  if (waitingRun) return waitingRun
  const run = tail.then(() => {
    inLine.delete(key)
    return refresh(userId, workspaceId)
  })
  inLine.set(key, run)
  tail = run
  return run
}

/**
 * The lock of these pages changed (docs/adr/3148-*): everyone who has one open gets the rights a new connection would get, by the
 * same rules. `bumpAcl` asks for that too; this is for the route to answer once it is done. Call after the change commits; never throws.
 */
export async function refreshPageAccess(workspaceId: string, pageIds: string[]): Promise<void> {
  const changed = new Set(pageIds)
  const people = new Set(livePairsIn(workspaceId).filter((o) => changed.has(o.page)).map((o) => o.person))
  await Promise.all([...people].map((id) => refreshUserAccess(id, workspaceId)))
}

let tail: Promise<void> = Promise.resolve()
/** Person and workspace → their run that has not begun. */
const inLine = new Map<string, Promise<void>>()

/**
 * What people see in a workspace changed: a role, a limit, or a move (docs/adr/3015-*). In this order:
 *
 *  1. every open page is judged for everyone who has it open, in one statement, and the connections of those who no
 *     longer see it are closed;
 *  2. people whose list of pages changed are told through their inbox (`{t:'access'}`), so the sidebar reads it again;
 *  3. what each may still do on the pages that stay open is read anew, one person at a time (`refreshUserAccess`).
 *
 * `bumpAcl` asks for it by itself once its transaction has committed, so a change made anywhere is followed. The routes that
 * change limits and roles wait for 1 and 2 (`changed`). It never throws.
 */
export async function refreshWorkspaceAccess(workspaceId: string, opts: { changed?: boolean } = {}): Promise<void> {
  try {
    const open = livePairsIn(workspaceId)
    if (open.length) {
      const lost = (await db.execute(sql`
        SELECT o.page, o.person FROM jsonb_to_recordset(${JSON.stringify(open)}::jsonb) AS o(page uuid, person uuid)
         WHERE NOT inkling_sees(o.page, o.person)
      `)) as unknown as { page: string; person: string }[]
      const by = new Map<string, string[]>()
      for (const l of lost) by.set(l.person, [...(by.get(l.person) ?? []), l.page])
      for (const [person, ids] of by) closeUserPageConnections(person, ids)
    }
    await tellWhoseListChanged(workspaceId, opts.changed === true)
    for (const person of new Set(open.map((o) => o.person))) void refreshUserAccess(person, workspaceId)
  } catch (err) {
    console.error('[inkling] refreshWorkspaceAccess failed', err)
    for (const { person } of livePairsIn(workspaceId)) reconnectUserInWorkspace(person, workspaceId)
  }
}

/** What limits kept from the people of a workspace when they were last judged. */
interface Judged {
  /** Person → digest of the pages hidden from them. */
  by: Map<string, string>
  /** Digest → those pages; people with the same roles share one. */
  hidden: Map<string, Set<string>>
  /** The pages of the shared section at that time. */
  there: Set<string>
}
const judged = new Map<string, Judged>()

const idSet = (list: string | null) => new Set(list ? list.split(',') : [])

/** One after the other: each is compared with the one before it. */
let inTurn: Promise<void> = Promise.resolve()
function tellWhoseListChanged(workspaceId: string, changed: boolean): Promise<void> {
  const run = inTurn.then(() => judge(workspaceId, changed))
  inTurn = run.catch(() => {})
  return run
}

async function judge(workspaceId: string, changed: boolean): Promise<void> {
  const people = peopleOnline()
  if (!people.length) return
  const last = judged.get(workspaceId)
  // one statement: the pages there and the hidden ones are of one moment. A set that is known by its digest is not sent again.
  const rows = (await db.execute(sql`
    WITH h AS MATERIALIZED (
      SELECT w.id, coalesce(string_agg(l.id::text, ',' ORDER BY l.id), '') AS ids
        FROM unnest(${uuids(people)}) AS w(id) LEFT JOIN LATERAL (
          SELECT p.id FROM inkling_limits_hide(w.id) k(id) JOIN pages p ON p.id = k.id AND p.workspace_id = ${workspaceId}) l ON true
       WHERE EXISTS (SELECT 1 FROM page_limits x WHERE x.workspace_id = ${workspaceId}) OR ${changed || !!last}
       GROUP BY w.id
    ), d AS (SELECT id, ids, md5(ids) AS digest, row_number() OVER (PARTITION BY md5(ids)) AS nth FROM h)
    SELECT id, digest, CASE WHEN nth = 1 AND NOT digest = ANY(${`{${[...(last?.hidden.keys() ?? [])].join(',')}}`}::text[]) THEN ids END AS ids, NULL AS there FROM d
    UNION ALL SELECT NULL, NULL, NULL, string_agg(p.id::text, ',') FROM pages p WHERE p.workspace_id = ${workspaceId} AND ${notPrivateSql(sql`p`)} AND EXISTS (SELECT 1 FROM h)
  `)) as unknown as { id: string | null; digest: string; ids: string | null; there: string | null }[]
  const persons = rows.filter((r): r is typeof r & { id: string } => r.id !== null)
  if (!persons.length) return
  const now: Judged = { by: new Map(last?.by), hidden: new Map(last?.hidden), there: idSet(rows.find((r) => r.id === null)?.there ?? null) }
  for (const r of persons) {
    if (r.ids !== null) now.hidden.set(r.digest, idSet(r.ids))
    now.by.set(r.id, r.digest)
  }
  const here = new Set(
    ((await db.execute(sql`
      SELECT user_id AS id FROM workspace_members WHERE workspace_id = ${workspaceId}
      UNION SELECT g.user_id FROM page_grants g JOIN pages p ON p.id = g.page_id WHERE p.workspace_id = ${workspaceId}
    `)) as unknown as { id: string }[]).map((r) => r.id),
  )
  const answers = new Map<string, boolean | string[]>()
  for (const r of persons) {
    const was = last?.by.get(r.id)
    // Not known before: tell them when the routes say something changed.
    let tell = was === undefined && changed
    if (last && was !== undefined && was !== r.digest) {
      const pair = `${was} ${r.digest}`
      if (!answers.has(pair)) answers.set(pair, await sightChanged(workspaceId, last.hidden.get(was)!, now.hidden.get(r.digest)!, last.there))
      const answer = answers.get(pair)!
      tell = typeof answer === 'boolean' ? answer : await sawWhenNew(answer, r.id)
    }
    if (tell && here.has(r.id)) tellPerson(r.id, { t: 'access', workspaceId })
  }
  // sets nobody has any more
  const used = new Set(now.by.values())
  for (const d of now.hidden.keys()) if (!used.has(d)) now.hidden.delete(d)
  judged.set(workspaceId, now)
}

/**
 * Did people from whom `was` was hidden, and now `is`, lose or gain sight of a page? More than the two sets being different: a page
 * made in a limited folder since is hidden from them too, and one deleted for good no longer is, and neither is for them to know.
 * Pages: that depends on whether the person saw one of these when it was new (`sawWhenNew`).
 */
async function sightChanged(workspaceId: string, was: Set<string>, is: Set<string>, there: Set<string>): Promise<boolean | string[]> {
  const more = [...is].filter((id) => !was.has(id))
  if (more.some((id) => there.has(id))) return true
  const less = [...was].filter((id) => !is.has(id))
  // Made since. Seen as a shared page before it was limited? The watch of the lists looks each second; where it does not look, nobody
  // can say, and one message too many is better than a page that stays on a list. One it saw limited from the start is its own to tell:
  // it knows where the page was, and who saw it there (liveChanges.ts tellLists).
  const looks = more.map((id) => [id, seenOpen(workspaceId, id)] as const)
  if (looks.some(([, open]) => open === undefined || open)) return true
  if (less.length) {
    const [r] = (await db.execute(sql`SELECT EXISTS (SELECT 1 FROM pages p WHERE p.id = ANY(${uuids(less)})) AS yes`)) as unknown as { yes: boolean }[]
    if (r.yes) return true
  }
  // so new that no look has seen it, or none before it was limited
  const newest = looks.filter(([, open]) => open === null).map(([id]) => id)
  return newest.length ? newest : false
}

/**
 * Pages no look has seen, hidden from the person now: did they see one for a moment? When a limit is younger than the page, and nothing
 * else kept it from them: a limit put on it (or on a page above it) in a place they see, or one it took along from a place where they
 * passed (a move, docs/adr/3014-*).
 */
async function sawWhenNew(ids: string[], person: string): Promise<boolean> {
  const [r] = (await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM pages p CROSS JOIN LATERAL inkling_limits_from(p.id) l JOIN pages q ON q.id = l.page_id
       WHERE p.id = ANY(${uuids(ids)}) AND l.set_at > p.created_at AND (l.origin = 'kept' OR q.parent_id IS NULL OR inkling_sees(q.parent_id, ${person}))
         AND NOT EXISTS (SELECT 1 FROM page_limits k WHERE k.page_id = q.id AND k.origin = 'kept' AND NOT inkling_limit_lets(k.id, k.page_id, k.origin, k.set_at, ${person}))) AS yes
  `)) as unknown as { yes: boolean }[]
  return r.yes
}

const uuids = (ids: string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`

/** Runs outside whatever request or transaction asked for it. */
const apart = AsyncLocalStorage.snapshot()
const waiting = new Map<string, { version: number; tries: number }>()

/**
 * The access version of a workspace is about to become `version` (aclVersion.ts bumpAcl): once it has, open connections
 * follow. A transaction that rolls back costs a few looks at the version.
 */
function accessWillChange(workspaceId: string, version: number): void {
  const had = waiting.get(workspaceId)
  waiting.set(workspaceId, { version: Math.max(version, had?.version ?? 0), tries: 0 })
  if (!had) apart(() => later(workspaceId))
}

onAccessBump(accessWillChange)

function later(workspaceId: string): void {
  const w = waiting.get(workspaceId)
  if (!w) return
  setTimeout(() => void look(workspaceId), Math.min(20 * 2 ** w.tries, 5_000)).unref()
}

async function look(workspaceId: string): Promise<void> {
  const w = waiting.get(workspaceId)
  if (!w) return
  if (!livePairsIn(workspaceId).length && !peopleOnline().length) return void waiting.delete(workspaceId)
  try {
    const [r] = (await db.execute(sql`SELECT version::float8 AS v FROM workspace_acl_versions WHERE workspace_id = ${workspaceId}`)) as unknown as { v: number }[]
    if ((r?.v ?? 0) >= w.version) {
      if (waiting.get(workspaceId) === w) waiting.delete(workspaceId)
      await refreshWorkspaceAccess(workspaceId)
      if (!waiting.has(workspaceId)) return
    }
  } catch {
    // the database is away for a moment: look again
  }
  const still = waiting.get(workspaceId)
  if (!still) return
  if (++still.tries > 12) waiting.delete(workspaceId)
  else later(workspaceId)
}

async function refresh(userId: string, workspaceId: string): Promise<void> {
  try {
    const open = livePagesOf(userId)
    if (!open.length) return
    const here = (
      await db.select({ id: pages.id }).from(pages).where(and(eq(pages.workspaceId, workspaceId), inArray(pages.id, open)))
    ).map((r) => r.id)
    if (!here.length) return
    const scope = await peopleScopeFor(userId, true, false)
    // the same questions as collab.ts onAuthenticate, for all of them at once
    await runAsGuest(scope, async () => {
      const [member] = await db
        .select({ role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
        .limit(1)
      const visible =
        member || scope.workspaces.has(workspaceId)
          ? (await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, here), isNull(pages.deletedAt), visibleTo(userId)))).map((r) => r.id)
          : []
      const caps = await capsFor(db, visible, { userId, role: member?.role ?? 'guest', agent: false })
      const editable = visible.filter((id) => (caps.get(id) ?? 0) & CAP_EDIT)
      closeUserPageConnections(userId, here.filter((id) => !visible.includes(id)))
      freezePageConnections(visible.filter((id) => !editable.includes(id)), userId)
      reconnectUserReadOnly(userId, editable)
    })
  } catch (err) {
    // The change already committed: ask again through a reconnect rather than leave the old rights.
    console.error('[inkling] refreshUserAccess failed', err)
    reconnectUserInWorkspace(userId, workspaceId)
  }
}
