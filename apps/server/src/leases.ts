import { sql } from 'drizzle-orm'
import { CLAIM_TTL_DEFAULT_S, CLAIM_TTL_MAX_S, ROW_CLAIM_KEPT_S, workerTag } from '@inkling/shared'
import type { SectionClaimDTO } from '@inkling/shared'
import type { AuthUser } from './auth'
import { heldColumns, noteClaims } from './claimLines'
import type { Held } from './claimLines'
import { findSection } from './context/chunker'
import { resolveMovedSection, resolveSectionWriteRef } from './context/sectionMoves'
import { readOutline } from './context/sectionSource'
import type { OutlineSection } from './context/sectionSource'
import { db, writeTx } from './db/index'
import { AppError, badRequest } from './errors'
import { MAX_CLAIMS_PER_PERSON } from './limits'
import { cleanText, quoted } from './mcpTools/trust'
import { peopleInReach } from './memberReach'
import { currentWorker, runIn } from './rowHistory/call'
import { suggestionsChanged } from './suggestionNotice'

/**
 * Section claims (docs/adr/1535-*, 1536-*): an agent connection says "I am working on this section
 * until …" so that other agents' patches of it are refused for a few minutes. People are never
 * blocked: the web app only shows the claim next to the heading.
 *
 * Stored in `section_leases` (one row per page + anchor) so that every server process sees the same
 * claims; an expired row counts as free everywhere (`expires_at > now()` from the database clock)
 * and housekeeping deletes it. A claim belongs to a connection ('grant:<id>' for OAuth/MCP,
 * 'token:<id>' for a personal API token); browser sessions do not claim.
 */

/** Live claims one connection may hold at once (a claim is a section, not a page). */
export const MAX_CLAIMS_PER_CONNECTION = 20

/** 'grant:<id>' / 'token:<id>' of a bearer request, '' for a browser session. */
export function connectionKey(user: Pick<AuthUser, 'grantId' | 'tokenId'>): string {
  return user.grantId ? `grant:${user.grantId}` : user.tokenId ? `token:${user.tokenId}` : ''
}

interface LeaseRow {
  pageId: string
  workspaceId: string
  anchor: string
  blockId: string | null
  userId: string
  connection: string
  via: string | null
  name: string
  agent: string | null
  run: boolean
  expiresAt: string
}

/** `mine`: the caller's connection. A sibling under another name is somebody else; without a name on either side it is not (docs/adr/3081-*). */
const toDto = (r: LeaseRow, mine: string, worker = currentWorker().agent): SectionClaimDTO => ({
  pageId: r.pageId,
  anchor: r.anchor,
  blockId: r.blockId,
  by: r.via || r.name,
  userId: r.userId,
  mine: mine !== '' && r.connection === mine && (!r.agent || !worker || r.agent === worker),
  expiresAt: new Date(r.expiresAt).toISOString(),
  ...(r.agent ? { agent: r.agent, run: r.run } : {}),
})

/** Live claims on a page, by anchor (the caller has checked that the page is visible). */
export async function pageClaims(pageId: string, user: Pick<AuthUser, 'id' | 'grantId' | 'tokenId'>): Promise<SectionClaimDTO[]> {
  const rows = (await db.execute(sql`
    SELECT l.page_id AS "pageId", l.workspace_id AS "workspaceId", l.anchor, l.block_id AS "blockId", l.user_id AS "userId", l.connection, l.via,
           u.name, l.agent, l.run_id IS NOT NULL AS run, l.expires_at AS "expiresAt"
      FROM section_leases l JOIN users u ON u.id = l.user_id
     WHERE l.page_id = ${pageId} AND l.expires_at > now() AND l.anchor <> '(row)'
     ORDER BY l.anchor
  `)) as unknown as LeaseRow[]
  if (!rows.length) return []
  const mine = connectionKey(user)
  // a connection limited to a page tree gets no names of people it does not meet there, nor those of their workers (docs/adr/2766-*)
  const reach = mine ? await peopleInReach(rows[0].workspaceId, user.id) : null
  return rows.map((r) => (reach && !reach.has(r.userId) ? { ...toDto({ ...r, agent: null }, mine), by: r.via || UNKNOWN_HOLDER } : toDto(r, mine)))
}

/** The live claim on `section` (matched by heading block id, else anchor), or null. */
export function claimOf(claims: SectionClaimDTO[], section: Pick<OutlineSection, 'anchor' | 'blockId'>): SectionClaimDTO | null {
  return claims.find((c) => (c.blockId && section.blockId ? c.blockId === section.blockId : c.anchor === section.anchor)) ?? null
}

/** Who holds a claim whose person the reader does not meet: the server's words, not a name. */
export const UNKNOWN_HOLDER = 'another connection'

/** `"Claude Desktop" · "w1" until 2026-11-09T10:15Z` (minute precision, absolute: ADR 0937); names are quoted (docs/adr/3142-*). */
const holder = (c: SectionClaimDTO) =>
  `${c.mine ? 'this connection' : c.by === UNKNOWN_HOLDER ? c.by : quoted(c.by)}${cleanText(workerTag(c.agent, c.run))} until ${c.expiresAt.slice(0, 16)}Z`

export const claimLine = (c: SectionClaimDTO): string => `claimed by ${holder(c)}`

/** Resolves `ref` (anchor, heading text, heading path or block id) on the page's outline. */
export async function sectionForClaim(pageId: string, ref: string): Promise<OutlineSection> {
  const outline = await readOutline(pageId)
  // A short anchor or heading text another section answered to since it was printed is refused
  // with the sections it could mean (docs/adr/1960-*); a claim takes no version to pick one.
  const s = findSection(outline, await resolveSectionWriteRef(pageId, ref, outline))
  if (s) return s
  // An anchor from before a heading rename claims the section under its new anchor, as
  // read_page(section=…) and patch_section read and write it (docs/adr/1501-*, 1655-*).
  const moved = await resolveMovedSection(pageId, ref.replace(/^§/, ''), outline.map((x) => x.anchor))
  if (moved.status === 'moved') {
    const to = outline.find((x) => x.anchor === moved.anchor)
    if (to) return to
  }
  if (moved.status === 'ambiguous') {
    throw new AppError(409, 'SECTION_AMBIGUOUS', `Section "${ref}" was renamed and now matches several sections: ${moved.anchors.join(', ')}. Use one of these anchors.`)
  }
  const list = outline.slice(0, 30).map((x) => x.anchor).join(', ')
  throw new AppError(404, 'SECTION_NOT_FOUND', `Section "${ref}" not found. Available anchors: ${list || '(none: the page has no headings)'}`)
}

/**
 * Per connection, and per person over all their connections (docs/adr/2578-*): one account with many tokens must not be
 * able to hold every section of a workspace. Extending a claim is not a new one. Rows count as sections do. In the transaction
 * that makes the claim: one person's claims are made one after the other, so many at once do not all find room.
 */
export async function assertClaimRoom(tx: Pick<typeof db, 'execute'>, user: AuthUser, pageId: string, anchor: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${'claims:' + user.id}))`)
  const [count] = (await tx.execute(sql`
    SELECT count(*) FILTER (WHERE connection = ${connectionKey(user)})::int AS n, count(*)::int AS person FROM section_leases
     WHERE user_id = ${user.id} AND expires_at > now() AND NOT (page_id = ${pageId} AND anchor = ${anchor})
  `)) as unknown as { n: number; person: number }[]
  if ((count?.n ?? 0) >= MAX_CLAIMS_PER_CONNECTION) {
    throw new AppError(429, 'TOO_MANY_CLAIMS', `This connection already holds ${MAX_CLAIMS_PER_CONNECTION} claims; release_section the ones you are done with`)
  }
  if ((count?.person ?? 0) >= MAX_CLAIMS_PER_PERSON) {
    throw new AppError(429, 'TOO_MANY_CLAIMS', `This account's connections already hold ${MAX_CLAIMS_PER_PERSON} claims together; release_section the ones you are done with`)
  }
}

/**
 * Claims (or extends) `section` for the request's connection. Fails with 409 SECTION_CLAIMED when
 * another connection holds a live claim; an expired claim is taken over.
 */
export async function claimSection(
  user: AuthUser,
  page: { id: string; workspaceId: string },
  section: OutlineSection,
  ttlSeconds = CLAIM_TTL_DEFAULT_S,
): Promise<SectionClaimDTO> {
  const conn = connectionKey(user)
  if (!conn) throw badRequest('Section claims belong to an agent connection (MCP or API token); people are never blocked')
  const { agent = null, run } = currentWorker()
  const ttl = Math.min(Math.max(Math.round(ttlSeconds), 30), CLAIM_TTL_MAX_S)
  const rows = await writeTx(async (tx) => {
    await assertClaimRoom(tx, user, page.id, section.anchor)
    return (await tx.execute(sql`
    INSERT INTO section_leases (page_id, anchor, block_id, workspace_id, user_id, connection, via, agent, run_id, expires_at)
    VALUES (${page.id}, ${section.anchor}, ${section.blockId}, ${page.workspaceId}, ${user.id}, ${conn}, ${user.via ?? null}, ${agent}, ${runIn(run, page.workspaceId)}::uuid,
            now() + make_interval(secs => ${ttl}))
    ON CONFLICT (page_id, anchor) DO UPDATE
       SET block_id = EXCLUDED.block_id, user_id = EXCLUDED.user_id, connection = EXCLUDED.connection, via = EXCLUDED.via,
           agent = CASE WHEN section_leases.connection = EXCLUDED.connection THEN coalesce(EXCLUDED.agent, section_leases.agent) ELSE EXCLUDED.agent END,
           run_id = CASE WHEN section_leases.connection = EXCLUDED.connection AND EXCLUDED.agent IS NULL THEN section_leases.run_id ELSE EXCLUDED.run_id END,
           expires_at = EXCLUDED.expires_at, created_at = CASE WHEN section_leases.connection = EXCLUDED.connection
                                                              THEN section_leases.created_at ELSE now() END
     WHERE (section_leases.connection = EXCLUDED.connection
            AND (section_leases.agent IS NULL OR EXCLUDED.agent IS NULL OR section_leases.agent = EXCLUDED.agent))
        OR section_leases.expires_at <= now()
    RETURNING page_id AS "pageId", workspace_id AS "workspaceId", anchor, block_id AS "blockId", user_id AS "userId", connection, via, agent, run_id IS NOT NULL AS run, expires_at AS "expiresAt"
  `)) as unknown as Omit<LeaseRow, 'name'>[]
  })
  if (!rows[0]) {
    const held = claimOf(await pageClaims(page.id, user), section)
    throw claimedError(section.anchor, held)
  }
  suggestionsChanged(page.id)
  return toDto({ ...rows[0], name: user.name }, conn)
}

/** Releases the connection's claim on `anchor` (no-op when it holds none). Returns whether one was released. `ended`: as for a row. */
export async function releaseSection(user: AuthUser, pageId: string, anchor: string, ended?: (tx: Pick<typeof db, 'execute'>) => Promise<unknown>): Promise<boolean> {
  const conn = connectionKey(user)
  if (!conn) return false
  const { agent = null } = currentWorker()
  const done = await db.transaction(async (tx) => {
    const rows = (await tx.execute(sql`
    DELETE FROM section_leases WHERE page_id = ${pageId} AND anchor = ${anchor} AND connection = ${conn}
       AND (agent IS NULL OR ${agent}::text IS NULL OR agent = ${agent}::text) RETURNING 1 AS x
  `)) as unknown as unknown[]
    if (rows.length) await ended?.(tx)
    return rows.length > 0
  })
  if (done) suggestionsChanged(pageId)
  return done
}

export function claimedError(anchor: string, held: SectionClaimDTO | null): AppError {
  const who = held ? holder(held) : UNKNOWN_HOLDER
  return new AppError(
    409,
    'SECTION_CLAIMED',
    `Section "${anchor}" is claimed by ${who}; nothing was written. Work on another section, wait for the claim to end, ` +
      'or pass suggest=true to leave your change as a suggestion for a person to accept.',
    undefined,
    held ? { claim: held } : undefined,
  )
}

/**
 * Write check for agent connections (docs/adr/1536-*): throws SECTION_CLAIMED when another
 * connection holds a live claim on `ref`'s section (or, with `wholePage`, on any section of the page).
 * Browser sessions are never checked. One indexed lookup when the page has no live claim.
 */
export async function assertNotClaimed(user: AuthUser, pageId: string, ref: string | null): Promise<void> {
  const conn = connectionKey(user)
  if (!conn) return
  const claims = (await pageClaims(pageId, user)).filter((c) => !c.mine)
  if (!claims.length) return
  if (ref === null) {
    const c = claims[0]
    throw new AppError(
      409,
      'SECTION_CLAIMED',
      `Section "${c.anchor}" of this page is claimed by ${holder(c)}, so the whole body cannot be ` +
        'replaced now; nothing was written. Use patch_section on other sections, wait, or pass the change as a suggestion.',
      undefined,
      { claim: c },
    )
  }
  const outline = await readOutline(pageId)
  const s = findSection(outline, ref)
  if (!s) return // the patch itself reports the missing section (or follows a rename, then checks again)
  const held = claimOf(claims, s)
  if (held) throw claimedError(s.anchor, held)
}

/**
 * Housekeeping: deletes claims that ended more than a minute ago. A claim stops showing when it
 * ends (pageClaims reads `expires_at > now()`), which is no write: open pages learn it from their
 * poll, or from this sweep's notice a minute later. A claim on a row is shown for a day after it ended (rowClaims.ts).
 */
export async function sweepExpiredLeases(): Promise<number> {
  const rows = await db.transaction(async (tx) => {
    const gone = (await tx.execute(sql`
    DELETE FROM section_leases l
     WHERE l.expires_at < now() - CASE WHEN l.anchor = '(row)' THEN make_interval(secs => ${ROW_CLAIM_KEPT_S}) ELSE interval '1 minute' END RETURNING ${heldColumns(sql`l`)}, l.anchor = '(row)' AS "isRow"
  `)) as unknown as (Held & { isRow: boolean })[]
    await noteClaims(tx, gone.filter((r) => r.isRow).map((held) => ({ how: 'lapsed', held })))
    return gone
  })
  suggestionsChanged(...rows.map((r) => r.pageId))
  return rows.length
}
