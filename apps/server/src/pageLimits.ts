import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { LimitChangeDTO, PageLimitDTO, PageLimitPersonDTO, WorkspaceAccessRole } from '@inkling/shared'
import { db } from './db/index'
import { AppError, badRequest } from './errors'
import { isAiRequest } from './aiScope'
import { isManager } from './pageGrants'

/**
 * Pages only some roles see (docs/adr/3012-*). The condition is in the database (migration 0077: `inkling_sees`,
 * `inkling_limits_hide`) and reached through sight.ts; the triggers there keep `pages.scope` right and make a page take the
 * limits of a place along when it leaves it. Here is what the server does around it: setting a limit, saying beforehand
 * whom it takes the page from, copies, and refusing what would carry pages the person does not see.
 */

type Exec = Pick<typeof db, 'execute'>

const uuids = (ids: Iterable<string>) => `{${[...ids].join(',')}}`

/** 400: a limited page has no public link. */
export function notPublic(): AppError {
  return new AppError(400, 'PAGE_LIMITED', 'Only some people can see this page, so it cannot be published to the web')
}

/** 403: what would carry pages the person does not see. Says neither how many nor which. */
export function partialTreeForPerson(): AppError {
  return new AppError(
    403,
    'PARTIAL_TREE',
    'Part of what is under this page is only for other people, so you cannot move, copy, split or delete it as a whole. An owner or admin of the workspace can',
  )
}

/** Throws PARTIAL_TREE when a limit keeps something under `rootId` (or the page itself) from the person. */
export async function assertNothingLimitedBelow(exec: Exec, rootId: string, userId: string): Promise<void> {
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE down(id) AS (
      SELECT ${rootId}::uuid UNION SELECT p.id FROM pages p JOIN down d ON p.parent_id = d.id
    ) SELECT EXISTS (SELECT 1 FROM inkling_limits_hide(${userId}::uuid) h(id) WHERE h.id IN (SELECT id FROM down)) AS some
  `)) as unknown as { some: boolean }[]
  if (r?.some) throw partialTreeForPerson()
}

/** Is the page limited, or something under it? What is made from it is for its maker alone. */
export async function hasLimited(exec: Exec, rootId: string): Promise<boolean> {
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE down(id, scope) AS (
      SELECT id, scope FROM pages WHERE id = ${rootId} UNION SELECT p.id, p.scope FROM pages p JOIN down d ON p.parent_id = d.id
    ) SELECT EXISTS (SELECT 1 FROM down WHERE scope = 'limited') AS yes
  `)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/** Those of `people` who do not see the page. */
export async function whoCannotSee(pageId: string, people: string[], exec: Exec = db): Promise<Set<string>> {
  if (!people.length) return new Set()
  const rows = (await exec.execute(sql`SELECT u.id FROM unnest(${uuids(people)}::uuid[]) AS u(id) WHERE NOT inkling_sees(${pageId}::uuid, u.id)`)) as unknown as { id: string }[]
  return new Set(rows.map((r) => r.id))
}

/** Does a limit on the page or above it not stand above `other` too? Then somebody may see `other` and not the page. */
export function limitedApartFrom(page: SQL | AnyPgColumn, other: SQL | string): SQL<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM inkling_limits_from(${page}) l WHERE l.id NOT IN (SELECT o.id FROM inkling_limits_from(${other}::uuid) o))`
}

/** Does a limit keep some page of this workspace from the person? Says only that. */
export async function limitsHideHere(exec: Exec, workspaceId: string, userId: string): Promise<boolean> {
  const [r] = (await exec.execute(sql`
    SELECT EXISTS (SELECT 1 FROM page_limits l WHERE l.workspace_id = ${workspaceId}
                      AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = l.workspace_id AND m.user_id = ${userId} AND m.role IN ('owner', 'admin'))
                      AND NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, ${userId}::uuid)) AS yes
  `)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/** The same for any workspace of the person: whether answers put together for everybody have to be looked through for them. */
export async function limitsHideAnything(exec: Exec, userId: string): Promise<boolean> {
  const [r] = (await exec.execute(sql`SELECT EXISTS (SELECT 1 FROM inkling_limits_hide(${userId}::uuid)) AS yes`)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/** 400 WOULD_HIDE when the person would no longer see the page they are moving, copying or limiting. Inside the transaction. */
export async function assertKeepsSight(tx: Exec, pageId: string, userId: string, role: WorkspaceAccessRole): Promise<void> {
  if (role !== 'guest' && isManager(role)) return
  const [r] = (await tx.execute(sql`SELECT inkling_sees(${pageId}::uuid, ${userId}::uuid) AS yes`)) as unknown as { yes: boolean }[]
  if (!r?.yes) {
    throw new AppError(400, 'WOULD_HIDE', 'Not done: you would no longer see this page yourself. Choose a role you have, or ask an owner or admin')
  }
}

/**
 * 403 when an AI connection would change who sees a page by moving it: the limits above its old and its new place have to be the same
 * (docs/adr/3014-*). Who sees what is for people to decide; a connection may only ask one.
 */
export async function assertAiKeepsAudience(tx: Exec, from: string | null, to: string | null): Promise<void> {
  if (!isAiRequest() || from === to) return
  const [r] = (await tx.execute(sql`
    SELECT (SELECT count(*) FROM inkling_limits_from(${from}::uuid) a FULL JOIN inkling_limits_from(${to}::uuid) b ON a.id = b.id WHERE a.id IS NULL OR b.id IS NULL)::int AS n
  `)) as unknown as { n: number }[]
  if (r?.n) {
    throw new AppError(403, 'AUDIENCE_CHANGES', 'Not moved: other people would see this page there than do now. Ask the person you work for to move it in the web app')
  }
}

/** Some page of the workspace is limited: until then nobody sees less than the others, apart from private pages. */
export async function workspaceHasLimits(exec: Exec, workspaceId: string): Promise<boolean> {
  const [r] = (await exec.execute(sql`SELECT EXISTS (SELECT 1 FROM page_limits WHERE workspace_id = ${workspaceId}) AS yes`)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/**
 * The same for a limited page a connection would take to Private, or back: moving it to another place is not needed to change who sees it.
 * `below`: the pages under it, which go along. By their limits and not by `scope`, which says nothing of a limit while they are private.
 * Asked last, when it is known that all of them are the person's own: the answer tells that one of them is limited.
 */
export async function assertAiKeepsScope(tx: Exec, pageId: string, below = false): Promise<void> {
  if (!isAiRequest()) return
  const [r] = (await tx.execute(
    below
      ? sql`WITH RECURSIVE down(id) AS (SELECT ${pageId}::uuid UNION SELECT p.id FROM pages p JOIN down d ON p.parent_id = d.id)
            SELECT EXISTS (SELECT 1 FROM page_limits l JOIN down d ON d.id = l.page_id) AS yes`
      : sql`SELECT EXISTS (SELECT 1 FROM inkling_limits_from(${pageId}::uuid)) AS yes`,
  )) as unknown as { yes: boolean }[]
  if (r?.yes) {
    throw new AppError(403, 'AUDIENCE_CHANGES', 'Not done: only some people see this page or one under it, and who does would change. Ask the person you work for to move it in the web app')
  }
}

/** 400: everybody's connections follow the instruction pages, so everybody sees them (docs/adr/0975-*). On the page, under it or above it. */
export async function assertNoInstructions(exec: Exec, pageId: string): Promise<void> {
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE down(id) AS (SELECT ${pageId}::uuid UNION SELECT p.id FROM pages p JOIN down d ON p.parent_id = d.id),
    up(id, parent_id) AS (SELECT id, parent_id FROM pages WHERE id = ${pageId} UNION SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id)
    SELECT EXISTS (SELECT 1 FROM agent_instructions a WHERE a.page_id IN (SELECT id FROM down) OR a.page_id IN (SELECT id FROM up)) AS yes
  `)) as unknown as { yes: boolean }[]
  if (r?.yes) throw new AppError(400, 'LIMIT_INSTRUCTIONS', 'Instructions for agents are read by everyone in the workspace, so they cannot be limited to some roles')
}

/** Brings a subtree in line with its limits: `pages.scope`, public links, the change log. Inside the tree lock, after `bumpAcl`. */
export async function settleLimits(tx: Exec, rootId: string): Promise<void> {
  await tx.execute(sql`SELECT inkling_limits_settle(${rootId}::uuid)`)
}

/**
 * A copy is seen by at most the people who see the original (docs/adr/3014-*): the limits of the copied pages come along, and
 * the root keeps what limited its original from above, unless that limits the copy too. `ids`: original → copy, already
 * inserted. True when there was something to copy.
 */
export async function copyLimits(tx: Exec, workspaceId: string, ids: Map<string, string>, rootId: string): Promise<boolean> {
  const root = ids.get(rootId)
  if (!root) return false
  const pairs = JSON.stringify([...ids].map(([a, b]) => ({ a, b })))
  const [any] = (await tx.execute(sql`
    SELECT EXISTS (SELECT 1 FROM page_limits WHERE page_id = ANY(${uuids(ids.keys())}::uuid[])) OR EXISTS (SELECT 1 FROM inkling_limits_from(${rootId}::uuid)) AS yes
  `)) as unknown as { yes: boolean }[]
  if (!any?.yes) return false
  await tx.execute(sql`
    WITH old AS (
      SELECT l.id, gen_random_uuid() AS new_id, m.b AS page_id, l.workspace_id, l.origin, l.set_by
        FROM jsonb_to_recordset(${pairs}::jsonb) AS m(a uuid, b uuid) JOIN page_limits l ON l.page_id = m.a
    ), ins AS (
      INSERT INTO page_limits (id, page_id, workspace_id, origin, set_by) SELECT new_id, page_id, workspace_id, origin, set_by FROM old
    ) INSERT INTO page_limit_roles (limit_id, role_id) SELECT o.new_id, lr.role_id FROM old o JOIN page_limit_roles lr ON lr.limit_id = o.id
  `)
  await tx.execute(sql`
    SELECT inkling_limits_keep(${root}::uuid, ${workspaceId}::uuid, (SELECT parent_id FROM pages WHERE id = ${rootId}), (SELECT parent_id FROM pages WHERE id = ${root}))
  `)
  await settleLimits(tx, root)
  return true
}

interface LimitRow {
  id: string
  pageId: string
  title: string
  origin: 'own' | 'kept'
  roleIds: string[]
  depth: number
}

/** The limits on the page and above it, nearest first. Whoever sees the page sees every page above it that has one. */
async function limitsOnPath(exec: Exec, pageId: string): Promise<LimitRow[]> {
  return (await exec.execute(sql`
    WITH RECURSIVE up(id, parent_id, title, depth) AS (
      SELECT id, parent_id, title, 0 FROM pages WHERE id = ${pageId}
      UNION ALL SELECT p.id, p.parent_id, p.title, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.depth < 64
    )
    SELECT l.id, l.page_id AS "pageId", up.title, l.origin, up.depth,
           ARRAY(SELECT lr.role_id::text FROM page_limit_roles lr JOIN workspace_roles r ON r.id = lr.role_id WHERE lr.limit_id = l.id ORDER BY r.sort_order, r.name) AS "roleIds"
      FROM up JOIN page_limits l ON l.page_id = up.id ORDER BY up.depth, l.origin DESC, l.set_at
  `)) as unknown as LimitRow[]
}

/**
 * Everyone who sees the page now, or would with other limits of its own: `next` undefined = as it is, null = no limit of
 * its own, otherwise its roles. `drop`: a kept limit that goes. Guests count when they see the page or something under it.
 */
async function audience(
  exec: Exec,
  pageId: string,
  workspaceId: string,
  change: { next?: string[] | null; drop?: string },
): Promise<(PageLimitPersonDTO & { now: boolean; then: boolean })[]> {
  const roles = change.next ?? []
  return (await exec.execute(sql`
    WITH RECURSIVE lim AS MATERIALIZED (SELECT * FROM inkling_limits_from(${pageId}::uuid)),
    sub(id) AS (SELECT ${pageId}::uuid UNION SELECT p.id FROM pages p JOIN sub s ON p.parent_id = s.id WHERE p.deleted_at IS NULL AND p.scope <> 'private'),
    up(id, parent_id) AS (SELECT id, parent_id FROM pages WHERE id = ${pageId} UNION SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id),
    people AS (
      SELECT m.user_id AS id, m.role IN ('owner', 'admin') AS boss, false AS guest FROM workspace_members m WHERE m.workspace_id = ${workspaceId}
      UNION ALL
      SELECT DISTINCT g.user_id, false, true FROM page_grants g
       WHERE (g.page_id IN (SELECT id FROM up) OR (g.page_id IN (SELECT id FROM sub) -- a page further down: what limits it there, besides what is judged below
              AND NOT EXISTS (SELECT 1 FROM inkling_limits_from(g.page_id) l WHERE l.id NOT IN (SELECT o.id FROM lim o) AND NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, g.user_id))))
         AND NOT EXISTS (SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${workspaceId} AND m.user_id = g.user_id)
    ), judged AS (
      SELECT p.id, p.guest, p.boss,
             p.boss OR NOT EXISTS (SELECT 1 FROM lim l WHERE NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, p.id)) AS now,
             p.boss OR (NOT EXISTS (SELECT 1 FROM lim l WHERE NOT (l.page_id = ${pageId} AND (coalesce(l.id = ${change.drop ?? null}::uuid, false) OR (l.origin = 'own' AND ${change.next !== undefined})))
                                       AND NOT inkling_limit_lets(l.id, l.page_id, l.origin, l.set_at, p.id))
                        AND (${change.next === undefined || change.next === null}
                             OR EXISTS (SELECT 1 FROM workspace_role_members rm WHERE rm.user_id = p.id AND rm.role_id = ANY(${uuids(roles)}::uuid[]))
                             OR EXISTS (SELECT 1 FROM page_grants g WHERE g.user_id = p.id AND g.page_id = ${pageId}))) AS "then"
        FROM people p
    )
    SELECT u.id, u.name, j.guest, j.boss AS manager, j.now, j."then" FROM judged j JOIN users u ON u.id = j.id
     WHERE j.now OR j."then" ORDER BY j.boss DESC, j.guest, u.name, u.id
  `)) as unknown as (PageLimitPersonDTO & { now: boolean; then: boolean })[]
}

/**
 * SQL boolean over `page_invites i`: whoever sent it decides who has access to the page now — an owner, an admin or a member with full
 * access. Only their invitations stay when the page is limited: one lets its person through the limit (docs/adr/3012-*).
 */
const byManager = (page: { id: string; workspaceId: string }) => sql`EXISTS (
  SELECT 1 FROM workspace_members m WHERE m.workspace_id = ${page.workspaceId} AND m.user_id = i.invited_by AND (m.role IN ('owner', 'admin') OR (
    WITH RECURSIVE up(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM pages WHERE id = ${page.id}
      UNION ALL SELECT p.id, p.parent_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.depth < 64)
    SELECT g.level FROM up JOIN page_grants g ON g.page_id = up.id AND g.user_id = m.user_id ORDER BY up.depth LIMIT 1) = 'full'))`

/** Addresses whose invitation goes when the page is limited. */
async function withdrawn(exec: Exec, page: { id: string; workspaceId: string }): Promise<string[]> {
  const rows = (await exec.execute(sql`
    SELECT i.email FROM page_invites i WHERE i.page_id = ${page.id} AND i.expires_at > now() AND NOT ${byManager(page)} ORDER BY i.email
  `)) as unknown as { email: string }[]
  return rows.map((r) => r.email)
}

/**
 * Addresses with an invitation to this very page that is not taken yet and would open it (`loadInvite` in routes/pageAccess.ts): they see
 * the page as soon as they accept, so they are named with those who see it.
 */
async function waiting(exec: Exec, pageId: string, change: { next?: string[] | null; drop?: string }): Promise<string[]> {
  const rows = (await exec.execute(sql`
    SELECT i.email FROM page_invites i WHERE i.page_id = ${pageId} AND i.expires_at > now()
       AND NOT EXISTS (SELECT 1 FROM inkling_limits_from(${pageId}::uuid) l
                        WHERE NOT (l.page_id = ${pageId} AND (l.origin = 'own' OR i.created_at > l.set_at)) AND l.id IS DISTINCT FROM ${change.drop ?? null}::uuid)
     ORDER BY i.email
  `)) as unknown as { email: string }[]
  return rows.map((r) => r.email)
}

/** What the share dialog shows. For members only: roles and who has them are no secret among them. */
export async function readLimit(exec: Exec, page: { id: string; workspaceId: string }, canManage: boolean): Promise<PageLimitDTO> {
  const path = await limitsOnPath(exec, page.id)
  const people = (await audience(exec, page.id, page.workspaceId, {})).filter((p) => p.now).map(({ now: _n, then: _t, ...p }) => p)
  const own = path.find((l) => l.depth === 0 && l.origin === 'own')
  return {
    pageId: page.id,
    canManage,
    own: own ? { roleIds: own.roleIds } : null,
    kept: path.filter((l) => l.depth === 0 && l.origin === 'kept').map((l) => ({ id: l.id, roleIds: l.roleIds })),
    above: path.filter((l) => l.depth > 0).map((l) => ({ pageId: l.pageId, title: l.title, roleIds: l.roleIds })),
    people,
    ...(canManage ? { invited: await waiting(exec, page.id, {}) } : {}),
  }
}

/** What a change would do, said before it is made: who no longer sees the page, who does from now on, which links go off. */
export async function limitChange(
  exec: Exec,
  page: { id: string; workspaceId: string },
  change: { next?: string[] | null; drop?: string },
  userId: string,
): Promise<Omit<LimitChangeDTO, 'charts'>> {
  const all = await audience(exec, page.id, page.workspaceId, change)
  const bare = ({ id, name, guest, manager }: PageLimitPersonDTO): PageLimitPersonDTO => ({ id, name, guest, manager })
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE sub(id) AS (SELECT ${page.id}::uuid UNION SELECT p.id FROM pages p JOIN sub s ON p.parent_id = s.id WHERE p.scope <> 'private'),
    up(id, parent_id, kind, share_token) AS (
      SELECT p.id, p.parent_id, p.kind, NULL::text FROM pages p WHERE p.id = ${page.id}
      UNION ALL SELECT p.id, p.parent_id, p.kind, p.share_token FROM pages p JOIN up ON p.id = up.parent_id)
    SELECT (SELECT count(*) FROM pages p WHERE p.id IN (SELECT id FROM sub) AND p.share_token IS NOT NULL)::int
           + (SELECT count(*) FROM collection_form_links f JOIN collection_views v ON v.id = f.view_id WHERE v.page_id IN (SELECT id FROM sub))::int AS links,
           EXISTS (SELECT 1 FROM up WHERE kind = 'folder' AND share_token IS NOT NULL) AS "inPublicFolder",
           NOT EXISTS (SELECT 1 FROM page_limits WHERE workspace_id = ${page.workspaceId}) AS first
  `)) as unknown as { links: number; inPublicFolder: boolean; first: boolean }[]
  const then = all.filter((p) => p.then)
  const gone = change.next ? await withdrawn(exec, page) : []
  return {
    lose: all.filter((p) => p.now && !p.then).map(bare),
    gain: then.filter((p) => !p.now).map(bare),
    people: then.map(bare),
    invited: (await waiting(exec, page.id, change)).filter((email) => !gone.includes(email)),
    withdrawn: gone,
    links: r.links,
    inPublicFolder: r.inPublicFolder,
    first: r.first,
    losesYou: !then.some((p) => p.id === userId),
  }
}

/** Every id is a role of the workspace, or 400. */
export async function assertRolesOf(exec: Exec, workspaceId: string, roleIds: string[]): Promise<void> {
  if (!roleIds.length) return
  const [r] = (await exec.execute(sql`
    SELECT count(*)::int AS n FROM workspace_roles WHERE workspace_id = ${workspaceId} AND id = ANY(${uuids(roleIds)}::uuid[])
  `)) as unknown as { n: number }[]
  if (r.n !== new Set(roleIds).size) throw badRequest('A role is not one of this workspace')
}

/**
 * Sets the page's own limit (null: none). Inside the tree lock and the lock on the members, after `bumpAcl`; settles what is under the page.
 * With a limit the invitations go that were sent by somebody who does not decide about the page now; returns how many.
 */
export async function setOwnLimit(tx: Exec, page: { id: string; workspaceId: string }, roleIds: string[] | null, actorId: string): Promise<number> {
  const gone = roleIds
    ? ((await tx.execute(sql`DELETE FROM page_invites i WHERE i.page_id = ${page.id} AND NOT ${byManager(page)} RETURNING i.expires_at > now() AS live`)) as unknown as { live: boolean }[])
    : []
  await tx.execute(sql`DELETE FROM page_limits WHERE page_id = ${page.id} AND origin = 'own'`)
  if (roleIds) {
    await tx.execute(sql`
      WITH l AS (INSERT INTO page_limits (page_id, workspace_id, origin, set_by) VALUES (${page.id}, ${page.workspaceId}, 'own', ${actorId}) RETURNING id)
      INSERT INTO page_limit_roles (limit_id, role_id) SELECT l.id, r FROM l, unnest(${uuids(new Set(roleIds))}::uuid[]) r
    `)
  }
  await settleLimits(tx, page.id)
  return gone.filter((r) => r.live).length
}

/** The pages with a limit of their own that the person sees, with the names of its roles: the marks of the sidebar. */
export async function limitMarks(exec: Exec, workspaceId: string): Promise<Map<string, string[]>> {
  const rows = (await exec.execute(sql`
    SELECT l.page_id AS id, array_remove(array_agg(DISTINCT r.name), NULL) AS names
      FROM page_limits l LEFT JOIN page_limit_roles lr ON lr.limit_id = l.id LEFT JOIN workspace_roles r ON r.id = lr.role_id
     WHERE l.workspace_id = ${workspaceId} GROUP BY l.page_id
  `)) as unknown as { id: string; names: string[] }[]
  return new Map(rows.map((r) => [r.id, r.names]))
}
