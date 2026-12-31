import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { ROW_CLAIM_KEPT_S } from '@inkling/shared'
import { ROW_ANCHOR } from './rowClaims'
import { connectionLiveSql } from './teamAgents'

/**
 * Open databases among what is watched for changes (liveChanges.ts, docs/adr/3183-*): who has which database open, what else its
 * answer is made of, and what a changed row changes for the people who see it. State and statements only; whom to tell is decided
 * in liveChanges.ts, next to the other lists.
 */

/**
 * Who asked for a database lately. A screen that is told asks by itself every three minutes (apps/web liveNotices.ts SAFETY_MS): two of
 * those and a little. A hidden tab stops asking; when it is looked at it asks anyway.
 */
export const OPEN_MS = 7 * 60_000

interface Asker {
  until: number
  /** What reading it for them takes, in ms. */
  ms: number
  /** Part of the ETag of their answer (rowsMark). */
  mark: number
}
const askers = new Map<string, Map<string, Asker>>()
let marks = 0
let watching: (() => void) | null = null

/** The watch runs (`onNew`: somebody opened a database nobody had open), or it stopped. */
export function watchRows(onNew: (() => void) | null): void {
  watching = onNew
  if (!onNew) askers.clear()
}

/**
 * `person`, a member, asks for this database or a row of it, and may (every check of the route is done). Call before the rows are
 * read: a change from here on is told. Then again with the time it took.
 */
export function rowsRead(db: string, person: string, ms?: number, now = Date.now()): void {
  if (!watching) return
  let of = askers.get(db)
  if (!of) {
    askers.set(db, (of = new Map()))
    watching()
  }
  const a = of.get(person)
  // The least of late: several at once wait for each other, and that is not what one takes.
  const took = ms === undefined ? (a?.ms ?? 0) : a?.ms ? Math.min(ms, a.ms * 1.5) : ms
  // Not 0 for somebody who was forgotten meanwhile: that may be the mark their screen has, from before a change they were told of.
  of.set(person, { until: now + OPEN_MS, ms: took, mark: a?.mark ?? ++marks })
}

/** For the ETag of a database: moves when its reader is told of a change that `workspaceVersion` may not show. */
export const rowsMark = (db: string, person: string): number => askers.get(db)?.get(person)?.mark ?? 0

export function markRows(db: string, person: string): void {
  const a = askers.get(db)?.get(person)
  if (a) a.mark = ++marks
}

/** Database → people of `online` who have it open. */
export function openDatabases(online: ReadonlySet<string>, now = Date.now()): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const [db, of] of askers) {
    for (const [person, a] of of) if (a.until <= now) of.delete(person)
    if (!of.size) {
      askers.delete(db)
      continue
    }
    const here = [...of.keys()].filter((p) => online.has(p))
    if (here.length) out.set(db, here)
  }
  return out
}

/** When a row was edited last, in seconds. */
export const editedAt = (r: Cells): number => Number(r.touch.slice(0, r.touch.indexOf(' ')))

/** What one change of this database costs the server: everybody who has it open reads it once. */
export function readCost(db: string, now = Date.now()): number {
  let ms = 0
  for (const a of askers.get(db)?.values() ?? []) if (a.until > now) ms += a.ms
  return ms
}

// ---------------------------------------------------------------------------
// one row
// ---------------------------------------------------------------------------

/** What the watch keeps of a row besides what the list of pages shows. */
export interface Cells {
  /** Digest of its cells without the links. */
  cells: string
  /** Its links as stored, `{field: [ids]}`: also those a reader does not see. '' = none. */
  links: string
  /** When it was edited last, and by whom. */
  touch: string
}

const isLinks = sql`(jsonb_typeof(e.value) = 'array' AND (jsonb_array_length(e.value) = 0 OR (e.value ->> 0) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-'))`
/** Columns of `Cells` for the table `pages`. An empty list counts as none: a last link taken away must not look like another cell. */
export const cellColumns: SQL = sql`
  coalesce((SELECT concat(md5(string_agg(e.key || e.value::text, ',' ORDER BY e.key) FILTER (WHERE NOT ${isLinks})), ' ',
                          jsonb_object_agg(e.key, e.value) FILTER (WHERE ${isLinks} AND e.value <> '[]'::jsonb))
              FROM jsonb_each(CASE WHEN jsonb_typeof(pages.props) = 'object' THEN pages.props ELSE '{}'::jsonb END) e), ' ') AS props,
  concat(extract(epoch FROM pages.updated_at), ' ', pages.edited_by, ' ', pages.edited_via) AS touch`

export function cellsOf(r: { props: string; touch: string }): Cells {
  const at = r.props.indexOf(' ')
  return { cells: r.props.slice(0, at), links: r.props.slice(at + 1), touch: r.touch }
}

const linkSet = (links: string): Set<string> => {
  if (!links) return new Set()
  return new Set(Object.entries(JSON.parse(links) as Record<string, unknown[]>).flatMap(([field, ids]) => ids.map((id) => `${field} ${String(id)}`)))
}

/** The pages a row is linked with now and was not, or the other way round. */
export function changedLinks(had: string, is: string): string[] {
  if (had === is) return []
  const [a, b] = [linkSet(had), linkSet(is)]
  return [...new Set([...[...a].filter((x) => !b.has(x)), ...[...b].filter((x) => !a.has(x))].map((x) => x.slice(x.lastIndexOf(' ') + 1)))]
}

// ---------------------------------------------------------------------------
// what else an answer is made of
// ---------------------------------------------------------------------------

/** A change that is no write of the row itself. `page`: who sees it may know (the database, or the row a mark is on). */
export interface Beside {
  db: string
  page: string
  quiet: boolean
}

type Def = {
  d: string
  views: string
  /** Databases its relations point to. */
  targets: string[]
}
let defs = new Map<string, Def>()
/** `kind row` → claims and open questions on it. */
let besides = new Map<string, { db: string; d: string; until: string }>()

export function forgetRows(): void {
  defs = new Map()
  besides = new Map()
}

/** The databases that show something of `db` in a relation or a rollup (one step: a rollup reads no other rollup). */
export function shownIn(db: string, open: Iterable<string>): string[] {
  return [...open].filter((o) => o !== db && defs.get(o)?.targets.includes(db))
}

type Ask = <T extends Record<string, unknown>>(q: SQL) => Promise<T[]>

/**
 * Looks at the properties and views of these databases, and at the claims and questions on their rows. `fresh`: as in liveChanges.ts, for
 * what changed between somebody's question and the first look at their database.
 */
export async function lookBeside(ask: Ask, open: string[], fresh: (alias: SQL) => SQL): Promise<Beside[]> {
  if (!open.length) {
    forgetRows()
    return []
  }
  const O = sql`${`{${open.join(',')}}`}::uuid[]`
  const nowDefs = new Map<string, Def & { f: boolean }>()
  for (const r of await ask<{ id: string; f: boolean } & Def>(sql`
    WITH t AS MATERIALIZED (
      SELECT c.page_id, ARRAY(SELECT DISTINCT e -> 'relation' ->> 'targetPageId' FROM jsonb_array_elements(c.fields) e WHERE e ->> 'type' = 'relation' AND e -> 'relation' ->> 'targetPageId' IS NOT NULL) AS targets
        FROM collections c WHERE c.page_id = ANY(${O})
    )
    SELECT c.page_id AS id, md5(c.fields::text) AS d, coalesce(t.targets, '{}') AS targets, coalesce(v.d, '') AS views, ${fresh(sql`c`)} OR coalesce(v.f, false) AS f
      FROM collections c LEFT JOIN t ON t.page_id = c.page_id
      LEFT JOIN LATERAL (SELECT md5(string_agg(concat_ws('|', w.id, w.name, w.type, w.sort_order, w.config), ',' ORDER BY w.id)) AS d, bool_or(${fresh(sql`w`)}) AS f
                           FROM collection_views w WHERE w.page_id = c.page_id AND t.page_id IS NOT NULL) v ON true
     WHERE c.page_id = ANY(${O}) OR c.page_id::text IN (SELECT unnest(targets) FROM t)
  `)) nowDefs.set(r.id, r)
  const nowBesides = new Map<string, { db: string; d: string; until: string; f: boolean }>()
  for (const r of await ask<{ kind: string; page: string; db: string; d: string; until: string; f: boolean }>(sql`
    SELECT 'claim' AS kind, l.page_id AS page, p.parent_id AS db, md5(string_agg(concat_ws('|', l.connection, l.agent, l.run_id IS NOT NULL), ',' ORDER BY l.connection)) AS d,
           max(l.expires_at)::text AS until, bool_or(${fresh(sql`l`)}) AS f
      FROM section_leases l JOIN pages p ON p.id = l.page_id
     WHERE l.anchor = ${ROW_ANCHOR} AND p.parent_id = ANY(${O}) AND l.expires_at > now() - make_interval(secs => ${ROW_CLAIM_KEPT_S}) AND ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}
     GROUP BY 2, 3
    UNION ALL
    SELECT 'question', c.page_id, p.parent_id, md5(string_agg(q.id::text, ',' ORDER BY q.id)), '', bool_or(${fresh(sql`q`)})
      FROM comment_questions q JOIN comments c ON c.id = q.thread_id JOIN pages p ON p.id = c.page_id
     WHERE q.answer_id IS NULL AND c.resolved = '0' AND p.parent_id = ANY(${O})
     GROUP BY 2, 3
  `)) nowBesides.set(`${r.kind} ${r.page}`, r)

  const out: Beside[] = []
  for (const [id, d] of nowDefs) {
    const had = defs.get(id)
    if (had ? had.d !== d.d || had.views !== d.views : d.f) out.push({ db: id, page: id, quiet: false })
  }
  for (const [k, r] of nowBesides) {
    const had = besides.get(k)
    const page = k.slice(k.indexOf(' ') + 1)
    if (had ? had.d !== r.d : r.f) out.push({ db: r.db, page, quiet: false })
    // each write of the holder makes a claim last longer
    else if (had && had.until !== r.until) out.push({ db: r.db, page, quiet: true })
  }
  const still = new Set(open)
  for (const [k, r] of besides) if (!nowBesides.has(k) && still.has(r.db)) out.push({ db: r.db, page: k.slice(k.indexOf(' ') + 1), quiet: false })
  defs = nowDefs
  besides = nowBesides
  return out
}
