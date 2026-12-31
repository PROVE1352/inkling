import { AsyncLocalStorage } from 'node:async_hooks'
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { db } from './db/index'
import { errorText } from './errors'
import { liveConnectionsOf, openPages, peopleOnline } from './liveConnections'
import type { LiveConnection } from './liveConnections'
import { pageColumns } from './pageDto'
import { notPrivateSql, openToAll, seesPageSql } from './sight'
import { twoFactorBlockedSql } from './twoFactorPolicy'

/**
 * Open screens are told that something changed and ask for it then, instead of asking every 15 to 60 seconds
 * (docs/adr/3125-*, 3126-*, 3127-*).
 *
 * Nobody who writes calls anything here. Once a second, while somebody has the app open, the database is asked
 * whether any transaction has committed since the last look (one snapshot, no table). If so, the rows written since are
 * found by their `xmin` among those that open screens show: a write by a route, an agent, an automation or a script is
 * found the same way, and one of a transaction that is still open is found when it commits.
 *
 *   page document   comments, suggestions, sections   for everyone who has the page open
 *   inbox           pages, notifications, threads, later   for the person
 *
 * A message names what to ask for again, never what changed. The list of pages goes to people who can see a page that
 * changed, or could before the change: that a page they may not see was written stays unknown to them.
 *
 * A connection hears `{t:'live', k:[…]}` once it is watched, and `{t:'live', k:[]}` when the looks fail: a client asks
 * rarely only in between. On only with the single-instance guard (index.ts); otherwise clients ask as they always did.
 */

export type PageKind = 'comments' | 'suggestions' | 'sections'
export type PersonKind = 'pages' | 'notifications' | 'threads' | 'later'
type Kind = PageKind | PersonKind

const PAGE_KINDS: PageKind[] = ['comments', 'suggestions', 'sections']
/** What a page guest may read of a page (the routes of the others answer members only). */
const GUEST_KINDS: PageKind[] = ['comments']
const PERSON_KINDS: PersonKind[] = ['pages', 'notifications', 'threads', 'later']

const LOOK_MS = 1_000
/** After a message of our own went out (kickLive): the change is there already. */
const KICK_MS = 40
/** The rest after a look: ten times what it took, within these. A very large workspace or a busy database is looked at less often. */
const REST_MS = { min: 200, max: 10_000 }
/** Looks that fail for this long: the clients go back to asking. */
const FAILING_MS = 10_000

/**
 * How often one screen is told about one kind, in ms. The first changes go out as they come, `min` apart; after `burst` of them one
 * goes out each `every`, about as often as the screen asked by itself, until it has been calm for a while. `quiet`: the pause for a
 * change nobody waits for, the time of the last edit of a page in the list and the text around an open suggestion.
 */
export const PACE: Record<Kind, Rule> = {
  comments: { min: 1_000, burst: 10, every: 5_000, quiet: 5_000 },
  suggestions: { min: 1_000, burst: 8, every: 10_000, quiet: 15_000 },
  // live typing writes a line every 8 to 30 s
  sections: { min: 3_000, burst: 1, every: 30_000, quiet: 30_000 },
  pages: { min: 2_000, burst: 6, every: 20_000, quiet: 20_000 },
  notifications: { min: 1_000, burst: 8, every: 10_000, quiet: 10_000 },
  threads: { min: 1_000, burst: 6, every: 20_000, quiet: 20_000 },
  later: { min: 1_000, burst: 8, every: 10_000, quiet: 10_000 },
}

export interface Rule {
  min: number
  burst: number
  every: number
  quiet: number
}
export interface Paced {
  last: number
  /** What is left of the burst at the time `at`. */
  left: number
  at: number
  due: number | null
  /** The one that is due is not only a quiet one. */
  counts: boolean
}

function refill(s: Paced, rule: Rule, now: number): void {
  s.left = Math.min(rule.burst, s.left + (now - s.at) / rule.every)
  s.at = now
}

/** Notes a change in `p` (undefined: the first one) at `now`; `due` is when to tell. */
export function pace(p: Paced | undefined, rule: Rule, quiet: boolean, now: number): Paced {
  const s = p ?? { last: -Infinity, left: rule.burst, at: now, due: null, counts: false }
  refill(s, rule, now)
  const at = quiet ? Math.max(now, s.last + rule.quiet) : Math.max(now + Math.max(0, Math.round((1 - s.left) * rule.every)), s.last + rule.min)
  s.due = s.due === null ? at : Math.min(s.due, at)
  if (!quiet) s.counts = true
  return s
}

/** The message goes out at `now`. */
export function paceSent(s: Paced, rule: Rule, now: number): void {
  refill(s, rule, now)
  if (s.counts) s.left--
  s.last = now
  s.due = null
  s.counts = false
}

// ---------------------------------------------------------------------------
// state of the watch
// ---------------------------------------------------------------------------

interface PageSeen {
  look: string
  scope: string
  parent: string | null
  owner: string | null
  gone: boolean
  /** A look has seen it open to every member. */
  open: boolean
}
/** What stands on a page itself: its level for AI, and its limits (`own`: their ids). */
interface Mark {
  ws: string
  d: string
  own: string[]
}
interface Member {
  person: string
  ws: string
  role: string
  sort: string
}

let on = false
let timer: NodeJS.Timeout | null = null
let timerAt = 0
let looking = false
let restUntil = 0
/** Commits up to this snapshot have been told. Null: nobody is connected, nothing is watched. */
let was: string | null = null
let failingSince: number | null = null
let toldOff = false
const newcomers = new Set<{ name: string; conn: LiveConnection }>()
/** `part|key` → how many rows, and a digest of those written since the last look. */
let seen = new Map<string, { n: number; d: string | null }>()
let members = new Map<string, Member>()
/** Workspace → its pages as last looked at: what tells an edit of the text from a change of the list, and who saw a page before. */
const lists = new Map<string, Map<string, PageSeen>>()
let marks = new Map<string, Mark>()
let pageRowsTold = new Set<string>()
/** Changes of the lists found but not told yet: kept when a statement in between fails. */
let changed: Changed[] = []
const paced = new Map<string, { kind: Kind; to: string; ws?: string; state: Paced }>()

/** Looks that read tables, looks that found nothing committed, messages (diagnostics, tests). */
export const liveStats = { looks: 0, quietLooks: 0, told: 0, lookMs: 0, quietMs: 0 }

const apart = AsyncLocalStorage.snapshot()

export function startLiveChanges(): void {
  on = true
  plan(0)
}

export function stopLiveChanges(): void {
  on = false
  if (timer) clearTimeout(timer)
  timer = null
  newcomers.clear()
  forget()
}

/** A connection was authorised (collab.ts): it is told `live` after the first look that covers it. */
export function liveConnected(name: string, conn: LiveConnection): void {
  if (!on) return
  newcomers.add({ name, conn })
  plan(KICK_MS)
}

/** Something was just written and told in another way: look now, so that both become one question of the client. */
export function kickLive(): void {
  if (on && was !== null) plan(KICK_MS)
}

function plan(ms: number): void {
  if (!on || looking) {
    if (looking) again = Math.min(again, ms)
    return
  }
  const at = Math.max(Date.now() + ms, restUntil)
  if (timer && timerAt <= at) return
  if (timer) clearTimeout(timer)
  timerAt = at
  // not in whatever request or transaction asked for it
  apart(() => {
    timer = setTimeout(() => void run(), Math.max(0, at - Date.now()))
    timer.unref()
  })
}
let again = Infinity

function forget(): void {
  was = null
  seen = new Map()
  members = new Map()
  lists.clear()
  marks = new Map()
  pageRowsTold = new Set()
  changed = []
  paced.clear()
}

async function run(): Promise<void> {
  timer = null
  if (!on) return
  looking = true
  again = Infinity
  const began = performance.now()
  const arrived = [...newcomers]
  newcomers.clear()
  const docs = openPages()
  const people = peopleOnline()
  const idle = !docs.length && !people.length
  try {
    if (idle) {
      forget()
      return
    }
    const t0 = performance.now()
    const now = await snapshot()
    liveStats.quietMs += performance.now() - t0
    // everyone is new to a watch that begins
    if (was === null || now !== was || arrived.length) {
      await look(was ?? now, docs, people)
      liveStats.looks++
      liveStats.lookMs += performance.now() - t0
    } else liveStats.quietLooks++
    was = now
    tellDue(new Set(docs), new Set(people))
    if (toldOff) tellAll(true)
    else for (const c of arrived) tellLive(c.name, c.conn, true)
    failingSince = null
    toldOff = false
  } catch (err) {
    for (const c of arrived) newcomers.add(c)
    failingSince ??= Date.now()
    if (!toldOff && Date.now() - failingSince >= FAILING_MS) {
      toldOff = true
      console.error(`[inkling] live changes: looking for changes keeps failing, open screens ask by themselves: ${errorText(err)}`)
      tellAll(false)
    }
  } finally {
    looking = false
    restUntil = Date.now() + Math.min(REST_MS.max, Math.max(REST_MS.min, 10 * (performance.now() - began)))
    // nobody there: the next connection starts it
    if (!idle || newcomers.size) plan(Math.min(again, LOOK_MS))
  }
}

// ---------------------------------------------------------------------------
// what changed
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>
const ask = async <T extends Row>(q: SQL): Promise<T[]> => (await db.execute(q)) as unknown as T[]
const uuids = (ids: Iterable<string>) => sql`${`{${[...ids].join(',')}}`}::uuid[]`

async function snapshot(): Promise<string> {
  const [r] = await ask<{ s: string }>(sql`SELECT pg_current_snapshot()::text AS s`)
  return r.s
}

/**
 * SQL: the row version `alias` may have been committed after the snapshot `since`. Everything from the oldest transaction that was
 * still open then: a savepoint has a number of its own that a snapshot does not list. What this finds twice is told once (`seen`, `pageRowsTold`).
 */
const fresh = (alias: SQL, since: string) =>
  sql`age(${alias}.xmin) BETWEEN 0 AND (SELECT age(pg_snapshot_xmin(${since}::pg_snapshot)::xid))`

async function look(since: string, docs: string[], people: string[]): Promise<void> {
  await lookAtRows(since, docs, people)
  await lookAtLists(since, people)
}

/** Which kind a part of the statement below is about; `quiet` as in PACE; `window`: rows leave it by getting old, which is no change. */
const PARTS: Record<string, { kind: Kind; quiet?: true; window?: true }> = {
  comments: { kind: 'comments' },
  asked: { kind: 'comments' },
  suggestions: { kind: 'suggestions' },
  claims: { kind: 'suggestions' },
  text: { kind: 'suggestions', quiet: true },
  sections: { kind: 'sections', window: true },
  bell: { kind: 'notifications' },
  later: { kind: 'later' },
  threads: { kind: 'threads' },
  follows: { kind: 'threads' },
  waiting: { kind: 'threads' },
}

/**
 * The workspaces of the people online, as the reading routes let them in: not deleted, and not closed to them until they turn
 * two-step verification on. `place` is every membership, for the notices that outlive a workspace; `guest_in` the live page rows of
 * those who are no member (pageGrants.ts loadGuestScope).
 */
const placesSql = (P: SQL) => sql`
  place AS MATERIALIZED (
    SELECT m.user_id AS person, m.workspace_id AS ws, w.deleted_at IS NULL AS live, ${twoFactorBlockedSql(sql`m.workspace_id`, sql`m.user_id`)} AS blocked
      FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ANY(${P})
  ), member_in AS MATERIALIZED (SELECT person, ws FROM place WHERE live AND NOT blocked
  ), guest_in AS MATERIALIZED (
    SELECT DISTINCT g.user_id AS person, gp.workspace_id AS ws
      FROM page_grants g JOIN pages gp ON gp.id = g.page_id AND gp.deleted_at IS NULL JOIN workspaces w ON w.id = gp.workspace_id AND w.deleted_at IS NULL
     WHERE g.user_id = ANY(${P}) AND NOT EXISTS (SELECT 1 FROM place l WHERE l.person = g.user_id AND l.ws = gp.workspace_id)
       AND NOT ${twoFactorBlockedSql(sql`gp.workspace_id`, sql`g.user_id`)}
  )`

/** SQL: the person in the column `who` is a member where the page `p` is, sees it, and it is not in the trash. */
const memberOpensSql = (who: SQL) => sql`(p.deleted_at IS NULL AND (${who}, p.workspace_id) IN (SELECT person, ws FROM member_in) AND ${seesPageSql(sql`p`, who)})`
/** The same for a guest: one of their page rows is on it or above it (pageGrants.ts guestSubtreeSql). */
const guestOpensSql = (who: SQL) => sql`(p.deleted_at IS NULL AND (${who}, p.workspace_id) IN (SELECT person, ws FROM guest_in) AND ${seesPageSql(sql`p`, who)} AND EXISTS (
  WITH RECURSIVE up(id, parent_id, depth) AS (
    SELECT p.id, p.parent_id, 0 WHERE ${notPrivateSql(sql`p`)}
    UNION ALL SELECT a.id, a.parent_id, up.depth + 1 FROM pages a JOIN up ON a.id = up.parent_id WHERE up.depth < 64 AND ${notPrivateSql(sql`a`)}
  ) SELECT 1 FROM up JOIN page_grants g ON g.page_id = up.id AND g.user_id = ${who} JOIN pages gp ON gp.id = up.id AND gp.deleted_at IS NULL))`
/** What later.ts `targetVisibleSql` says for one person: the person in `who` can open the page `p` now. */
const opensSql = (who: SQL) => sql`(${memberOpensSql(who)} OR ${guestOpensSql(who)})`

async function lookAtRows(since: string, docs: string[], people: string[]): Promise<void> {
  const D = uuids(docs)
  const P = uuids(people)
  // per screen: the rows it shows (fewer = some were deleted) and a digest of those written since
  const part = (name: string, key: SQL, alias: SQL, id: SQL, rest: SQL, counted: SQL = sql`true`) => sql`
    SELECT ${name}::text AS part, ${key}::uuid AS key, count(*) FILTER (WHERE ${counted})::int AS n,
           md5(string_agg(${id}::text || ${alias}.xmin::text, ',' ORDER BY ${id}) FILTER (WHERE ${fresh(alias, since)})) AS d
      FROM ${rest} GROUP BY 2`
  const parts = [
    ...(docs.length
      ? [
          part('comments', sql`c.page_id`, sql`c`, sql`c.id`, sql`comments c WHERE c.page_id = ANY(${D})`),
          part('asked', sql`c.page_id`, sql`q`, sql`q.id`, sql`comment_questions q JOIN comments c ON c.id = q.thread_id WHERE c.page_id = ANY(${D})`),
          part('suggestions', sql`s.page_id`, sql`s`, sql`s.id`, sql`section_suggestions s WHERE s.page_id = ANY(${D})`),
          part('claims', sql`l.page_id`, sql`l`, sql`l.anchor`, sql`section_leases l WHERE l.page_id = ANY(${D})`),
          part('text', sql`d.page_id`, sql`d`, sql`d.page_id`, sql`page_docs d WHERE d.page_id = ANY(${D}) AND EXISTS (SELECT 1 FROM section_suggestions s WHERE s.page_id = d.page_id AND s.status = 'open')`),
          part('sections', sql`h.page_id`, sql`h`, sql`h.seq`, sql`page_changes h WHERE h.page_id = ANY(${D}) AND h.changed_at > now() - interval '1 hour'`),
        ]
      : []),
    ...(people.length
      ? [
          // Each with the conditions of the route that reads it: a row the person's list does not show tells them nothing, neither
          // written nor deleted. The bell: routes/notifications.ts visibleNotifCond.
          part('bell', sql`n.user_id`, sql`n`, sql`n.id`, sql`notifications n LEFT JOIN pages p ON p.id = n.page_id
            WHERE n.user_id = ANY(${P}) AND (n.connection IS NULL OR n.person_too) AND (n.page_id IS NULL OR ${memberOpensSql(sql`n.user_id`)})
              AND (n.workspace_id IS NULL OR EXISTS (SELECT 1 FROM place l WHERE l.person = n.user_id AND l.ws = n.workspace_id
                   AND (n.type = 'workspace_deleted' OR (NOT l.blocked AND (l.live OR n.type = 'workspace_owner')))))`),
          // later.ts readLater: shown also when the page cannot be opened (without its name), but not when a limit keeps it from the
          // person. Such a row counts when the person changes it, not when it goes with the page.
          part('later', sql`i.user_id`, sql`i`, sql`i.id`, sql`later_items i JOIN pages p ON p.id = i.page_id WHERE i.user_id = ANY(${P})
            AND NOT (${notPrivateSql(sql`p`)} AND NOT ${seesPageSql(sql`p`, sql`i.user_id`)})`, opensSql(sql`i.user_id`)),
          // routes/threads.ts readThreads, and questions.ts openQuestions (members only)
          part('follows', sql`f.user_id`, sql`f`, sql`f.thread_id`, sql`thread_follows f JOIN pages p ON p.id = f.page_id WHERE f.user_id = ANY(${P}) AND ${opensSql(sql`f.user_id`)}`),
          part('threads', sql`f.user_id`, sql`c`, sql`c.id`, sql`thread_follows f JOIN comments c ON c.thread_id = f.thread_id JOIN pages p ON p.id = c.page_id
            WHERE f.user_id = ANY(${P}) AND f.following AND ${opensSql(sql`f.user_id`)}`),
          part('waiting', sql`w.person`, sql`q`, sql`q.id`, sql`unnest(${P}) AS w(person) JOIN comment_questions q ON q.user_id = w.person OR q.others @> ARRAY[w.person]
            JOIN comments c ON c.id = q.thread_id JOIN pages p ON p.id = c.page_id WHERE ${memberOpensSql(sql`w.person`)}`),
        ]
      : []),
  ]
  const next = new Map<string, { n: number; d: string | null }>()
  for (const r of await ask<{ part: string; key: string; n: number; d: string | null }>(sql`WITH ${placesSql(P)} ${sql.join(parts, sql` UNION ALL `)}`)) {
    next.set(`${r.part}|${r.key}`, { n: r.n, d: r.d })
  }
  for (const k of seen.keys()) if (!next.has(k)) next.set(k, { n: 0, d: null })
  const open = new Set([...docs, ...people])
  const counted = new Map<string, { n: number; d: string | null }>()
  for (const [k, r] of next) {
    const [name, key] = k.split('|')
    if (!open.has(key)) continue
    const had = seen.get(k)
    counted.set(k, r)
    const { kind, quiet, window } = PARTS[name]
    if ((r.d !== null && r.d !== had?.d) || (had && r.n < had.n && !window)) note(kind, key, !!quiet)
  }
  seen = counted
}

/** What the list says of a page besides the time of its last edit (every column of pageColumns, also ones added later). */
const LOOKS = sql`md5(ROW(${sql.join(
  Object.entries(pageColumns)
    .filter(([k]) => k !== 'updatedAt')
    .map(([, c]) => sql`${c}`),
  sql`, `,
)})::text)`
const listColumns = sql`pages.id, pages.workspace_id AS ws, pages.scope, pages.parent_id AS parent, pages.created_by AS owner, pages.deleted_at IS NOT NULL AS gone, ${LOOKS} AS look`
type ListRow = { id: string; ws: string; scope: string; parent: string | null; owner: string | null; gone: boolean; look: string; x?: string }

async function lookAtLists(since: string, people: string[]): Promise<void> {
  const now = new Map<string, Member>()
  if (people.length) {
    for (const m of await ask<Member & Row>(sql`
      SELECT m.user_id AS person, m.workspace_id AS ws, m.role, concat(w.root_child_sort, ' ', m.private_child_sort) AS sort
        FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ANY(${uuids(people)}) AND w.deleted_at IS NULL AND NOT ${twoFactorBlockedSql(sql`m.workspace_id`, sql`m.user_id`)}
    `)) now.set(`${m.person} ${m.ws}`, m)
  }
  const wss = new Set([...now.values()].map((m) => m.ws))
  const before = new Set([...members.values()].map((m) => m.person))
  // the person's place in the workspace, or the order they list it in
  for (const [k, m] of now) {
    const had = members.get(k)
    if (had && had.role + had.sort !== m.role + m.sort) note('pages', m.person, false, m.ws)
    // in a workspace since the last look; somebody who just came asks by themselves
    if (!had && before.has(m.person)) note('pages', m.person, false, m.ws)
  }
  for (const [k, m] of members) if (!now.has(k) && people.includes(m.person)) note('pages', m.person, false, m.ws)
  members = now
  for (const ws of lists.keys()) if (!wss.has(ws)) lists.delete(ws)
  if (!wss.size) {
    marks = new Map()
    pageRowsTold = new Set()
    changed = []
    return
  }

  const known = [...wss].filter((ws) => lists.has(ws))
  if (known.length) {
    const rows = await ask<ListRow & { n: number | null }>(sql`
      SELECT ${listColumns}, pages.xmin::text AS x, NULL::int AS n FROM pages WHERE pages.workspace_id = ANY(${uuids(known)}) AND ${fresh(sql`pages`, since)}
      UNION ALL
      SELECT NULL, workspace_id, NULL, NULL, NULL, false, NULL, NULL, count(*)::int FROM pages WHERE workspace_id = ANY(${uuids(known)}) AND deleted_at IS NULL GROUP BY 2
    `)
    const told = new Set<string>()
    const counts = new Map(known.map((ws) => [ws, 0]))
    for (const r of rows) {
      if (r.n !== null) {
        counts.set(r.ws, r.n)
        continue
      }
      const had = lists.get(r.ws)!.get(r.id)
      const version = `${r.id} ${r.x}`
      told.add(version)
      const is = seenNow(r, had)
      if (had?.look !== r.look) changed.push({ id: r.id, ws: r.ws, had, is, own: ownBefore(r.id), quiet: false })
      else if (!pageRowsTold.has(version)) changed.push({ id: r.id, ws: r.ws, had, is, own: ownBefore(r.id), quiet: true })
      lists.get(r.ws)!.set(r.id, is)
    }
    pageRowsTold = told
    // deleted for good without the trash (a page split, an import taken back): there is no row to find
    for (const [ws, n] of counts) {
      const list = lists.get(ws)!
      if ([...list.values()].reduce((s, p) => s + (p.gone ? 0 : 1), 0) === n) continue
      const there = await readList(ws)
      for (const [id, had] of list) if (!there.has(id)) changed.push({ id, ws, had, is: null, own: ownBefore(id), quiet: false })
      lists.set(ws, there)
    }
  }
  const nowMarks = new Map<string, Mark>()
  for (const r of await ask<{ id: string } & Mark & Row>(sql`
    SELECT id, ws, md5(string_agg(d, ',' ORDER BY d)) AS d, coalesce(array_agg(DISTINCT lim::text) FILTER (WHERE lim IS NOT NULL), '{}') AS own FROM (
      SELECT a.page_id AS id, a.workspace_id AS ws, a::text AS d, NULL::uuid AS lim FROM page_role_access a WHERE a.workspace_id = ANY(${uuids(wss)}) AND a.role = 'ai'
      UNION ALL
      SELECT l.page_id, l.workspace_id, concat(l.id, lr.role_id, r.name), l.id FROM page_limits l LEFT JOIN page_limit_roles lr ON lr.limit_id = l.id LEFT JOIN workspace_roles r ON r.id = lr.role_id
       WHERE l.workspace_id = ANY(${uuids(wss)})) m GROUP BY 1, 2
  `)) nowMarks.set(r.id, { ws: r.ws, d: r.d, own: r.own })
  // a page whose row changed too is known here as it is now: what it was is in the change noted first
  const noted = new Map(changed.map((c) => [c.id, c] as const).reverse())
  for (const id of new Set([...nowMarks.keys(), ...marks.keys()])) {
    const m = nowMarks.get(id) ?? marks.get(id)!
    const page = lists.get(m.ws)?.get(id)
    if (page && nowMarks.get(id)?.d !== marks.get(id)?.d) changed.push({ ...(noted.get(id) ?? { id, ws: m.ws, had: page, is: page, own: ownBefore(id) }), quiet: false })
  }
  marks = nowMarks

  for (const ws of wss) if (!lists.has(ws)) lists.set(ws, await readList(ws))
  if (changed.length) await tellLists(changed)
  changed = []
}

const seenNow = (r: ListRow, had: PageSeen | undefined): PageSeen => ({ look: r.look, scope: r.scope, parent: r.parent, owner: r.owner, gone: r.gone, open: !!had?.open || openToAll(r) })
/** The limits on the page itself at the last look; only until `marks` is replaced. */
const ownBefore = (id: string) => marks.get(id)?.own ?? []

/**
 * Did a look ever see page `id` open to every member? null: no look has seen the page yet; undefined: nobody looks at that workspace
 * (liveAccess.ts: was it seen before it was hidden?).
 */
export function seenOpen(ws: string, id: string): boolean | null | undefined {
  const list = lists.get(ws)
  return list && (list.get(id)?.open ?? null)
}

async function readList(ws: string): Promise<Map<string, PageSeen>> {
  const rows = await ask<ListRow>(sql`SELECT ${listColumns} FROM pages WHERE pages.workspace_id = ${ws}`)
  return new Map(rows.map((r) => [r.id, seenNow(r, lists.get(ws)?.get(r.id))]))
}

interface Changed {
  id: string
  ws: string
  had: PageSeen | undefined
  is: PageSeen | null
  /** The limits that stood on it when it was as in `had`. */
  own: string[]
  quiet: boolean
}

/**
 * Whom a changed page is told to: who sees it now, and who saw it before. Shared pages are for every member and private ones for
 * their author; for a page that is or was limited the database says who passes. Those whom a move or a new limit shuts out saw it where
 * it was: they pass what stood on the page then and what limits its place of then.
 */
async function tellLists(changed: Changed[]): Promise<void> {
  const inWs = new Map<string, Member[]>()
  for (const m of members.values()) inWs.set(m.ws, [...(inWs.get(m.ws) ?? []), m])
  const limited: { page: string; person: string; quiet: boolean; ws: string; was: { parent: string | null; own: string[] } | null }[] = []
  for (const c of changed) {
    const states = [c.had, c.is].filter((s): s is PageSeen => !!s && !s.gone) // in the trash it is on no list
    for (const m of inWs.get(c.ws) ?? []) {
      if (states.some((s) => s.scope === 'shared' || (s.scope === 'private' && s.owner === m.person))) note('pages', m.person, c.quiet, c.ws)
      else if (states.some((s) => s.scope === 'limited')) {
        if (m.role === 'owner' || m.role === 'admin') note('pages', m.person, c.quiet, c.ws)
        else limited.push({ page: c.id, person: m.person, quiet: c.quiet, ws: c.ws, was: !c.quiet && c.is && c.had && !c.had.gone && c.had.scope === 'limited' ? { parent: c.had.parent, own: c.own } : null })
      }
    }
  }
  if (!limited.length) return
  const past = (place: SQL) => sql`NOT EXISTS (SELECT 1 FROM inkling_limits_from(${place}) l WHERE NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, o.person))`
  // The limits themselves, not the page's section: a page its author took to Private keeps them, and those they let pass saw it.
  // As it was: a limit that is gone since cannot be asked. Then nobody passes here, and the route that lifted it tells (liveAccess.ts).
  const pass = new Set(
    (
      await ask<{ page: string; person: string }>(sql`
        SELECT o.page, o.person FROM jsonb_to_recordset(${JSON.stringify(limited.map((l) => ({ page: l.page, person: l.person, before: !!l.was, ...l.was })))}::jsonb)
               AS o(page uuid, person uuid, before boolean, parent uuid, own uuid[])
         WHERE EXISTS (SELECT 1 FROM pages p WHERE p.id = o.page) AND (${past(sql`o.page`)}
            OR (o.before AND (o.parent IS NOT NULL OR cardinality(o.own) > 0)
                AND (o.parent IS NULL OR EXISTS (SELECT 1 FROM pages f WHERE f.id = o.parent AND ${notPrivateSql(sql`f`)})) AND ${past(sql`o.parent`)}
                AND cardinality(o.own) = (SELECT count(*) FROM page_limits l WHERE l.id = ANY(o.own) AND inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, o.person))))
      `)
    ).map((r) => `${r.page} ${r.person}`),
  )
  for (const l of limited) if (pass.has(`${l.page} ${l.person}`)) note('pages', l.person, l.quiet, l.ws)
}

// ---------------------------------------------------------------------------
// telling
// ---------------------------------------------------------------------------

function note(kind: Kind, to: string, quiet: boolean, ws?: string): void {
  const key = `${kind} ${to} ${ws ?? ''}`
  const p = paced.get(key)
  const state = pace(p?.state, PACE[kind], quiet, Date.now())
  if (!p) paced.set(key, { kind, to, ws, state })
}

function tellDue(docs: Set<string>, people: Set<string>): void {
  const now = Date.now()
  const personal = new Map<string, { k: Set<PersonKind>; ws: Set<string> }>()
  for (const [key, p] of paced) {
    if (!docs.has(p.to) && !people.has(p.to)) {
      paced.delete(key)
      continue
    }
    if (p.state.due === null) {
      if (now - p.state.last > PACE[p.kind].every * PACE[p.kind].burst) paced.delete(key)
      continue
    }
    if (p.state.due > now) continue
    paceSent(p.state, PACE[p.kind], now)
    if (docs.has(p.to)) {
      // spelled out: every message to a socket is on the list of docs/adr/3017-*. Older web apps know the first two.
      if (p.kind === 'comments') tellScreens(p.to, { t: 'comments' })
      else if (p.kind === 'suggestions') tellScreens(p.to, { t: 'suggestions' }, true)
      else tellScreens(p.to, { t: 'sections' }, true)
    } else {
      const m = personal.get(p.to) ?? { k: new Set(), ws: new Set() }
      personal.set(p.to, m)
      m.k.add(p.kind as PersonKind)
      if (p.ws) m.ws.add(p.ws)
    }
  }
  for (const [person, m] of personal) tellScreens(`inbox:${person}`, { t: 'changed', k: [...m.k], ...(m.ws.size ? { ws: [...m.ws] } : {}) })
}

function tellScreens(name: string, msg: object, membersOnly = false): void {
  liveStats.told++
  for (const c of liveConnectionsOf(name)) if (!membersOnly || !isGuest(c)) tellOne(c, msg)
}

const isGuest = (c: LiveConnection) => !!(c.context as { guest?: boolean } | undefined)?.guest

function tellOne(conn: LiveConnection, msg: object): void {
  try {
    conn.sendStateless(JSON.stringify(msg))
  } catch {
    // the socket went away meanwhile
  }
}

function tellLive(name: string, conn: LiveConnection, live: boolean): void {
  const kinds = name.startsWith('inbox:') ? PERSON_KINDS : isGuest(conn) ? GUEST_KINDS : PAGE_KINDS
  tellOne(conn, { t: 'live', k: live ? kinds : [] })
}

function tellAll(live: boolean): void {
  for (const name of [...openPages(), ...peopleOnline().map((p) => `inbox:${p}`)]) {
    for (const conn of liveConnectionsOf(name)) tellLive(name, conn, live)
  }
}
