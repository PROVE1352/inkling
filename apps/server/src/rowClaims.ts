import { and, eq, inArray, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { CLAIM_TTL_MAX_S, CONNECTION_SUGGEST_ONLY, ROW_CLAIM_KEPT_S, ROW_CLAIM_TTL_DEFAULT_S, workerTag } from '@inkling/shared'
import type { RowAgentEditDTO, RowClaimDTO, WorkspaceAccessRole } from '@inkling/shared'
import { demotionFor } from './agentTaint'
import type { AuthUser } from './auth'
import { recentEdit, recentEdits } from './changeRing'
import { heldColumns, noteClaims } from './claimLines'
import type { Held } from './claimLines'
import { db, writeTx } from './db/index'
import { pages, users } from './db/schema'
import { AppError, badRequest } from './errors'
import { assertClaimRoom, connectionKey, MAX_CLAIMS_PER_CONNECTION, UNKNOWN_HOLDER } from './leases'
import { MAX_CLAIMS_PER_PERSON } from './limits'
import { cleanText, quoted } from './mcpTools/trust'
import { peopleInReach } from './memberReach'
import { visibleTo } from './pageDto'
import { currentWorker, runIn } from './rowHistory/call'
import { suggestionsChanged } from './suggestionNotice'
import { connectionLiveSql } from './teamAgents'

/**
 * Claims on database rows (docs/adr/3080-*): "I am at work on this row until …", in `section_leases` next to the claims on
 * sections, under the anchor ROW_ANCHOR. While one lasts, the row's cells, title and place are not other agents' to
 * change; people are never stopped. Each write of the holder makes it last ten minutes again.
 *
 * One that ran out was not given back: whoever held it may be half way. An agent of the same person takes it over at
 * once. Another person's agent does not (nothing is taken from a person who has not been asked): the row stays
 * as it is for a day, unless its person gives it back. A connection that is gone holds nothing.
 *
 * That a row was taken, and how it was let go, stays in its history (claimLines.ts, docs/adr/3222-*).
 */

/** No heading has this anchor: slugs have no brackets. */
export const ROW_ANCHOR = '(row)'

type Exec = Pick<typeof db, 'execute'>

interface ClaimRow {
  pageId: string
  workspaceId: string
  userId: string
  connection: string
  via: string | null
  name: string
  agent: string | null
  run: boolean
  expiresAt: string | Date
  ended: boolean
}

const KEPT = sql`make_interval(secs => ${ROW_CLAIM_KEPT_S})`
const uuids = (ids: readonly string[]): SQL => sql`${`{${ids.join(',')}}`}::uuid[]`

/** Only of rows this person or connection may see; `parent`: and only of rows of that database, for ids that came with a request. `all`: every row of `parent`. */
async function claimsOf(exec: Exec, ids: readonly string[] | 'all', userId: string, parent?: string): Promise<ClaimRow[]> {
  if (!ids.length || (ids === 'all' && !parent)) return []
  return (await exec.execute(sql`
    SELECT l.page_id AS "pageId", l.workspace_id AS "workspaceId", l.user_id AS "userId", l.connection, l.via, u.name, l.agent,
           l.run_id IS NOT NULL AS run, l.expires_at AS "expiresAt", l.expires_at <= now() AS ended
      FROM section_leases l JOIN users u ON u.id = l.user_id JOIN pages ON ${pages.id} = l.page_id AND ${visibleTo(userId)}
     WHERE ${ids === 'all' ? sql`true` : sql`l.page_id = ANY(${uuids(ids)})`} ${parent ? sql`AND ${pages.parentId} = ${parent}::uuid` : sql``} AND l.anchor = ${ROW_ANCHOR} AND l.expires_at > now() - ${KEPT}
       AND ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}
     ORDER BY l.page_id
  `)) as unknown as ClaimRow[]
}

/** The same connection, unless both workers have a name and it is not the same one (docs/adr/3081-*). */
const isMine = (r: Pick<ClaimRow, 'connection' | 'agent'>, conn: string, agent: string | undefined) =>
  conn !== '' && r.connection === conn && (!r.agent || !agent || r.agent === agent)

async function toDtos(rows: ClaimRow[], user: AuthUser, exec: Exec = db): Promise<RowClaimDTO[]> {
  if (!rows.length) return []
  const conn = connectionKey(user)
  const { agent } = currentWorker()
  // a connection limited to a page tree names the people it meets there (docs/adr/2766-*)
  const reach = conn ? await peopleInReach(rows[0].workspaceId, user.id, exec) : null
  const named = (r: ClaimRow) => !reach || reach.has(r.userId)
  return rows.map((r) => ({
    pageId: r.pageId,
    by: !named(r) ? (r.via ?? UNKNOWN_HOLDER) : r.via ? `${r.name} via ${r.via}` : r.name,
    mine: isMine(r, conn, agent),
    samePerson: r.userId === user.id,
    ended: r.ended,
    expiresAt: new Date(r.expiresAt).toISOString(),
    ...(named(r) ? { person: r.name } : {}),
    ...(r.via ? { client: r.via } : {}),
    ...(r.agent && named(r) ? { agent: r.agent, run: r.run } : {}),
  }))
}

/** Claims on these rows, those that ran out within a day too. The caller has checked that the rows are visible. */
export async function rowClaims(ids: readonly string[], user: AuthUser): Promise<RowClaimDTO[]> {
  return toDtos(await claimsOf(db, ids, user.id), user)
}

/** The claims for the rows of a screen, by row. A page guest is told that an agent is at work, not whose or which. */
export async function rowClaimsShown(ids: readonly string[], user: AuthUser, role: WorkspaceAccessRole): Promise<Map<string, RowClaimDTO>> {
  const shown = (c: RowClaimDTO): RowClaimDTO =>
    role === 'guest' ? { pageId: c.pageId, by: '', mine: false, samePerson: false, ended: c.ended, expiresAt: c.expiresAt } : c
  return new Map((await rowClaims(ids, user)).map((c) => [c.pageId, shown(c)]))
}

/** Rows of a screen that an agent changed a moment ago (docs/adr/3182-*), by row. The caller has checked that the rows are visible. Nothing recent: no question to the database. */
export async function rowEditsShown(ids: readonly string[], user: AuthUser, role: WorkspaceAccessRole): Promise<Map<string, RowAgentEditDTO>> {
  if (connectionKey(user)) return new Map()
  const found = ids.flatMap((id) => {
    const e = recentEdit(id)
    return e ? [{ id, e }] : []
  })
  if (!found.length) return new Map()
  const at = (ms: number) => new Date(ms).toISOString()
  if (role === 'guest') return new Map(found.map(({ id, e }) => [id, { at: at(e.at) }]))
  const names = new Map((await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(found.map(({ e }) => e.userId))]))).map((u) => [u.id, u.name]))
  return new Map(found.map(({ id, e }) => [id, { at: at(e.at), client: e.via, ...(e.userId === user.id ? { own: true as const } : { person: names.get(e.userId) ?? '' }) }]))
}

/** Changes when a row of this database that this person sees is claimed, given back, kept longer or let go (part of the rows' ETag). */
export async function rowClaimsMark(collectionId: string, userId: string): Promise<string> {
  const [r] = (await db.execute(sql`
    SELECT coalesce(string_agg(l.page_id::text || l.connection || coalesce(l.agent, '') || extract(epoch FROM l.expires_at)::text, ',' ORDER BY l.page_id), '') AS v
      FROM section_leases l JOIN pages ON ${pages.id} = l.page_id AND ${visibleTo(userId)}
     WHERE l.anchor = ${ROW_ANCHOR} AND ${pages.parentId} = ${collectionId} AND l.expires_at > now() - ${KEPT}
       AND ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}
  `)) as unknown as { v: string }[]
  return r?.v ?? ''
}

/**
 * For the ETag of a database: changes when an agent writes one of its rows, and once more when that is a minute ago (docs/adr/3182-*).
 * Only for rows this reader sees: an ETag that moves a minute after nothing was written says that there is a row, and that an agent wrote it.
 */
export async function recentEditsMark(collectionId: string, userId: string): Promise<string> {
  const edits = recentEdits(collectionId)
  if (!edits.size) return ''
  const seen = await db.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, [...edits.keys()]), eq(pages.parentId, collectionId), visibleTo(userId)))
  const ids = new Set(seen.map((r) => r.id))
  return [...edits].flatMap(([id, at]) => (ids.has(id) ? [`${id}${at}`] : [])).join()
}

const minute = (iso: string) => `${iso.slice(0, 16)}Z`

/** `claimed by "Ann" via "Claude Code" · TASK-12 · "2" until 2026-12-25T10:15Z`, or "claim of … ended …"; names are quoted (docs/adr/3142-*). */
export function rowClaimLine(c: RowClaimDTO): string {
  const by = c.person !== undefined ? `${quoted(c.person)}${c.client ? ` via ${quoted(c.client)}` : ''}` : c.client ? quoted(c.client) : UNKNOWN_HOLDER
  const who = `${c.mine ? 'this connection' : by}${cleanText(workerTag(c.agent, c.run))}`
  return c.ended ? `claim of ${who} ended ${minute(c.expiresAt)}` : `claimed by ${who} until ${minute(c.expiresAt)}`
}

function refusal(c: RowClaimDTO): AppError {
  const row = `Row ${c.pageId.slice(0, 8)}`
  const freeAt = new Date(new Date(c.expiresAt).getTime() + ROW_CLAIM_KEPT_S * 1_000).toISOString()
  const text = c.ended
    ? `${row}: the ${rowClaimLine(c)} and was not given back; nothing was written. Work of another person's agent is not taken over: take another row, ` +
      `or ask that person in a comment on the row. They or an agent of theirs can release_section it; otherwise it is free at ${minute(freeAt)}`
    : `${row} is ${rowClaimLine(c)}; nothing was written. Take another row, or wait for the claim to end`
  return new AppError(409, 'ROW_CLAIMED', text, undefined, { claim: c })
}

const blocks = (r: ClaimRow, userId: string, conn: string, agent: string | undefined) =>
  !isMine(r, conn, agent) && (!r.ended || r.userId !== userId)

/** Rows among these that an agent may not change now. None for people. */
export async function claimedByOthers(exec: Exec, user: AuthUser, ids: readonly string[]): Promise<Set<string>> {
  const conn = connectionKey(user)
  if (!conn) return new Set()
  const { agent } = currentWorker()
  return new Set((await claimsOf(exec, ids, user.id)).filter((r) => blocks(r, user.id, conn, agent)).map((r) => r.pageId))
}

/** Rows of this database that an agent may not change now. None for people. */
export async function takenByOthers(exec: Exec, user: AuthUser, collectionId: string): Promise<string[]> {
  const conn = connectionKey(user)
  if (!conn) return []
  const { agent } = currentWorker()
  return (await claimsOf(exec, 'all', user.id, collectionId)).filter((r) => blocks(r, user.id, conn, agent)).map((r) => r.pageId)
}

/**
 * Before an agent's write to these rows (in its transaction, the rows locked): throws ROW_CLAIMED when another holds one of
 * them, and makes the caller's own claims last again. `parent`: ids that are not rows of this database are passed over (they are not
 * written either, and nothing is told of them). One lookup by key when nothing is claimed; nothing for people.
 */
export async function writingRows(exec: Exec, user: AuthUser, ids: readonly string[], parent?: string): Promise<void> {
  const conn = connectionKey(user)
  if (!conn) return
  const rows = await claimsOf(exec, ids, user.id, parent)
  if (!rows.length) return
  const { agent } = currentWorker()
  const blocked = rows.find((r) => blocks(r, user.id, conn, agent))
  if (blocked) throw refusal((await toDtos([blocked], user, exec))[0])
  // the holder itself, by its name: a coordinator that touches the row of a stopped worker does not keep that claim alive
  const own = rows.filter((r) => r.connection === conn && (r.agent ?? undefined) === agent)
  // One that ran out begins again only for a write to that row alone, and only while there is room as for a new one:
  // else a single call a day would keep any number of rows from others.
  const again = own.length === 1 && own[0].ended
  const live = again ? own : own.filter((r) => !r.ended)
  if (!live.length) return
  const room = sql`(SELECT count(*) FILTER (WHERE x.connection = ${conn}) < ${MAX_CLAIMS_PER_CONNECTION} AND count(*) < ${MAX_CLAIMS_PER_PERSON}
                      FROM section_leases x WHERE x.user_id = ${user.id} AND x.expires_at > now())`
  const longer = (await exec.execute(sql`
    UPDATE section_leases l SET expires_at = greatest(l.expires_at, now() + make_interval(secs => ${ROW_CLAIM_TTL_DEFAULT_S}))
      FROM (SELECT page_id, anchor, expires_at AS was FROM section_leases WHERE page_id = ANY(${uuids(live.map((r) => r.pageId))}) AND anchor = ${ROW_ANCHOR} AND connection = ${conn} FOR UPDATE) o
     WHERE l.page_id = o.page_id AND l.anchor = o.anchor ${again ? sql`AND ${room}` : sql``}
    RETURNING ${heldColumns(sql`l`)}, o.was, o.was <= now() AS ended`)) as unknown as (Held & { was: Date | string; ended: boolean })[]
  // its time was up, and now it holds the row anew
  await noteClaims(exec, longer.filter((l) => l.ended).flatMap((l) => [{ how: 'lapsed' as const, held: { ...l, expiresAt: l.was } }, { how: 'taken' as const, held: l }]))
}

/**
 * Claims a row for the calling worker, or makes its claim last longer. `was`: the claim that ran out and is taken over
 * with this. The caller has checked that the connection may change the row.
 */
export async function claimRow(user: AuthUser, row: { id: string; workspaceId: string }, ttlSeconds = ROW_CLAIM_TTL_DEFAULT_S): Promise<{ claim: RowClaimDTO; was: RowClaimDTO | null }> {
  const conn = connectionKey(user)
  if (!conn) throw badRequest('Row claims belong to an agent connection (MCP or API token); people are never blocked')
  const { agent, run } = currentWorker()
  const ttl = Math.min(Math.max(Math.round(ttlSeconds), 30), CLAIM_TTL_MAX_S)
  const [before] = await toDtos(await claimsOf(db, [row.id], user.id), user)
  const done = await writeTx(async (tx) => {
    await assertClaimRoom(tx, user, row.id, ROW_ANCHOR)
    const [old] = (await tx.execute(sql`
      SELECT ${heldColumns(sql`l`)}, l.expires_at <= now() AS ended FROM section_leases l WHERE l.page_id = ${row.id} AND l.anchor = ${ROW_ANCHOR} FOR UPDATE`)) as unknown as (Held & { ended: boolean })[]
    const made = (await tx.execute(sql`
    INSERT INTO section_leases AS l (page_id, anchor, block_id, workspace_id, user_id, connection, via, agent, run_id, expires_at)
    VALUES (${row.id}, ${ROW_ANCHOR}, NULL, ${row.workspaceId}, ${user.id}, ${conn}, ${user.via ?? null}, ${agent ?? null}, ${runIn(run, row.workspaceId)}::uuid,
            now() + make_interval(secs => ${ttl}))
    ON CONFLICT (page_id, anchor) DO UPDATE
       SET user_id = EXCLUDED.user_id, connection = EXCLUDED.connection, via = EXCLUDED.via, workspace_id = EXCLUDED.workspace_id,
           agent = CASE WHEN l.connection = EXCLUDED.connection AND l.expires_at > now() THEN coalesce(EXCLUDED.agent, l.agent) ELSE EXCLUDED.agent END,
           run_id = CASE WHEN l.connection = EXCLUDED.connection AND l.expires_at > now() AND EXCLUDED.agent IS NULL THEN l.run_id ELSE EXCLUDED.run_id END,
           expires_at = EXCLUDED.expires_at,
           created_at = CASE WHEN l.connection = EXCLUDED.connection AND l.expires_at > now() THEN l.created_at ELSE now() END
     WHERE (l.connection = EXCLUDED.connection AND (l.agent IS NULL OR EXCLUDED.agent IS NULL OR l.agent = EXCLUDED.agent))
        OR (l.expires_at <= now() AND (l.user_id = EXCLUDED.user_id OR l.expires_at <= now() - ${KEPT}))
        OR NOT ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}
    RETURNING ${heldColumns(sql`l`)}
  `)) as unknown as Held[]
    // made to last longer: nothing new
    const longer = old && !old.ended && old.connection === conn
    if (made.length && !longer) await noteClaims(tx, [...(old ? [{ how: old.ended ? ('lapsed' as const) : ('gone' as const), held: old }] : []), { how: 'taken', held: made[0] }])
    if (made.length) await forgetOldest(tx, user.id)
    return made
  })
  const [now] = await toDtos(await claimsOf(db, [row.id], user.id), user)
  if (!done.length) {
    if (now) throw refusal(now)
    throw new AppError(409, 'ROW_CLAIMED', `Row ${row.id.slice(0, 8)} was claimed by another connection a moment ago; nothing was written. Take another row`)
  }
  // Flagged content that another worker of this connection read meanwhile (docs/adr/2041-*): seen here, or dropRowClaims there sees this claim.
  if (await demotionFor(conn, row.workspaceId)) {
    await db.transaction((tx) => dropRowClaims(tx, conn))
    throw new AppError(403, CONNECTION_SUGGEST_ONLY, `Row ${row.id.slice(0, 8)} was not claimed: this connection may only suggest edits for now`)
  }
  suggestionsChanged(row.id)
  return { claim: now, was: before?.ended ? before : null }
}

/** One person's claims that ran out keep at most this many rows from other people's agents: the oldest go. */
async function forgetOldest(tx: Exec, userId: string): Promise<void> {
  const gone = (await tx.execute(sql`
    DELETE FROM section_leases l USING (
      SELECT page_id FROM section_leases WHERE user_id = ${userId} AND anchor = ${ROW_ANCHOR} AND expires_at <= now()
       ORDER BY expires_at DESC, page_id OFFSET ${MAX_CLAIMS_PER_PERSON}) old
     WHERE l.page_id = old.page_id AND l.anchor = ${ROW_ANCHOR} AND l.user_id = ${userId} AND l.expires_at <= now()
    RETURNING ${heldColumns(sql`l`)}`)) as unknown as Held[]
  await noteClaims(tx, gone.map((held) => ({ how: 'lapsed', held })))
}

/**
 * Gives a row back. An agent: its own claim, or one of the same person that ran out. A person in the browser: any claim of
 * their agents, also one that lasts; an owner or admin of the workspace (`manager`): anybody's. Returns whether there was one.
 * `ended`: in the same transaction, when there was one: the word on how it went, which stands for the line that the holder let go.
 */
export async function releaseRow(user: AuthUser, rowId: string, manager = false, ended?: (tx: Exec) => Promise<unknown>): Promise<boolean> {
  const conn = connectionKey(user)
  const { agent = null } = currentWorker()
  const done = await db.transaction(async (tx) => {
    const rows = (await tx.execute(sql`
    DELETE FROM section_leases l
     WHERE page_id = ${rowId} AND anchor = ${ROW_ANCHOR} ${manager && !conn ? sql`` : sql`AND user_id = ${user.id}`}
       ${conn ? sql`AND (expires_at <= now() OR (connection = ${conn} AND (agent IS NULL OR ${agent}::text IS NULL OR agent = ${agent}::text)))` : sql``}
    RETURNING ${heldColumns(sql`l`)}, l.expires_at <= now() AS over`)) as unknown as (Held & { over: boolean })[]
    for (const held of rows) {
      if (held.over) await noteClaims(tx, [{ how: 'lapsed', held }])
      else if (!conn) await noteClaims(tx, [{ how: 'revoked', held }])
      else if (!ended) await noteClaims(tx, [{ how: 'released', held }])
    }
    if (rows.length) await ended?.(tx)
    return rows.length > 0
  })
  if (done) suggestionsChanged(rowId)
  return done
}

/** A connection that may only suggest cannot finish a row: what it holds is free at once (docs/adr/2040-*). */
export async function dropRowClaims(exec: Exec, connection: string): Promise<void> {
  const rows = (await exec.execute(sql`
    DELETE FROM section_leases l USING workspaces w
     WHERE l.connection = ${connection} AND l.anchor = ${ROW_ANCHOR} AND w.id = l.workspace_id AND w.agent_taint_demote
    RETURNING ${heldColumns(sql`l`)}, l.expires_at <= now() AS over`)) as unknown as (Held & { over: boolean })[]
  await noteClaims(exec, rows.map((held) => ({ how: held.over ? 'lapsed' : 'demoted', held })))
}

/**
 * Connections that are gone hold nothing (`connectionLiveSql`): their claims on rows end here, so that it is known when. `keys`: these, at once (the
 * revoke routes, as `handBackConnections`); null: every one that is not live in its workspace any more (housekeeping). One whose time was up
 * before stays for its day, and ends as that.
 */
export async function endClaimsOfGone(keys: string[] | null): Promise<void> {
  if (keys && !keys.length) return
  const which = keys ? sql`l.connection = ANY(${`{${keys.map((k) => k.replace(/[^a-z0-9:-]/gi, '')).join(',')}}`}::text[])` : sql`NOT ${connectionLiveSql(sql`l.connection`, sql`l.workspace_id`)}`
  const rows = await db.transaction(async (tx) => {
    const ended = (await tx.execute(sql`DELETE FROM section_leases l WHERE l.anchor = ${ROW_ANCHOR} AND l.expires_at > now() AND ${which} RETURNING ${heldColumns(sql`l`)}`)) as unknown as Held[]
    await noteClaims(tx, ended.map((held) => ({ how: 'gone', held })))
    return ended
  })
  if (rows.length) suggestionsChanged(...rows.map((r) => r.pageId))
}
