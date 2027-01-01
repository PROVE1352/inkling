import { and, eq, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { BOARD_EVIDENCE_FIELD, RULES_SHOWN, rulesIn, seenText } from '@inkling/shared'
import type { AgentRuleDTO, AgentRulesDTO, DecideRuleInput, RuleCandidateDTO, RuleReach, RuleScopeDTO, UpdateRuleInput, WorkspaceRole } from '@inkling/shared'
import { instructionRows } from './agentInstructions'
import { aiVisibleOr, hiddenTreeSql } from './aiScope'
import type { AuthUser } from './auth'
import { scanChunk } from './context/chunker'
import { db, writeTx } from './db/index'
import { agentRules, pages } from './db/schema'
import { AppError, badRequest, forbidden, notFound } from './errors'
import { INSTRUCTION_WARN_BYTES, INSTRUCTION_WARN_LINES, measureInstructions } from './instructionLength'
import { connectionKey } from './leases'
import { outboxCommitted } from './outbox'
import { visibleTo } from './pageDto'
import { TREE_MAX_DEPTH } from './pageTree'
import { ruleOpenSql } from './ruleFrom'
import { openToAllSql } from './sight'
import { suggestionsChanged } from './suggestionNotice'
import { closeAsRules, EXAMPLE_CONNECTION, loadRowForRules } from './suggestions'
import { isManagerRole, recordAudit } from './workspaceAdmin'

/**
 * Rules learned from corrections (docs/adr/3225-*). An agent proposes on a page of instructions, as it always could (docs/adr/2579-*); each sentence is a
 * candidate until an owner or admin approves it, with the place it holds for, or drops it. Approved ones come with get_instructions.
 *
 * What a rule was learned on stays with it: nobody who may not see that goal now sees the rule, its words or that there is one, and
 * neither do their agents. Agents propose and read. Every decision here is a person's, in the web app (routes/agentRules.ts).
 */

type Exec = Pick<typeof db, 'execute'>
const uuids = (ids: Iterable<string>): SQL => sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`
const iso = (d: Date | string) => new Date(d).toISOString()
/** What is added to the page; a change of the text that is there is decided on the page. */
const ADDS = sql`s.mode IN ('append', 'prepend', 'insert_after', 'page_append')`

/** SQL: this page of `id` may be read by the person or connection now. Null (`id` of no page): nothing to see, which is fine. */
const mayRead = (id: SQL, userId: string) => sql`(${id} IS NULL OR EXISTS (SELECT 1 FROM pages WHERE ${pages.id} = ${id} AND ${visibleTo(userId)} AND ${aiVisibleOr(pages.id)}))`
/** SQL, of rule `r`: the goal it was learned on, and the page it holds for. */
const ruleSeen = (userId: string) => sql`(${mayRead(sql`r.goal_id`, userId)} AND ${mayRead(sql`r.scope_page_id`, userId)})`

/** What the goal says now, as a hash: its title, evidence and text, and whether it is in the trash. */
const goalStateSql = (id: SQL) => sql`(
  SELECT md5(concat_ws(E'\\n', g.title, g.props ->> ${BOARD_EVIDENCE_FIELD}::text, (g.deleted_at IS NOT NULL)::text,
                       (SELECT string_agg(c.section_hash, ',' ORDER BY c.ord) FROM page_chunks c WHERE c.page_id = g.id)))
    FROM pages g WHERE g.id = ${id})`

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

interface Goal {
  id: string
  title: string
  reach: RuleReach | null
  parentId: string | null
}

/** SQL, of `pages`: whose AIs are kept from it. */
const reachSql = (workspaceId: string) => sql`CASE WHEN ${pages.id} IN ${hiddenTreeSql(sql`(${workspaceId}::uuid)`)} THEN 'nobody' WHEN NOT ${openToAllSql(sql`pages`)} THEN 'some' END`

/** The goals the reader may see; the others are not in the map. */
async function goalsOf(workspaceId: string, ids: string[], userId: string): Promise<Map<string, Goal>> {
  if (!ids.length) return new Map()
  const rows = (await db.execute(sql`
    SELECT ${pages.id} AS id, ${pages.title} AS title, ${reachSql(workspaceId)} AS reach, ${pages.parentId} AS "parentId"
      FROM pages WHERE ${pages.id} = ANY(${uuids(ids)}) AND ${visibleTo(userId)}`)) as unknown as Goal[]
  return new Map(rows.map((r) => [r.id, r]))
}

/** Each of these pages and those above it, nearest first, without the ones the reader may not see. */
async function above(workspaceId: string, ids: string[], userId: string): Promise<Map<string, RuleScopeDTO[]>> {
  if (!ids.length) return new Map()
  const rows = (await db.execute(sql`
    WITH RECURSIVE up AS (
      SELECT p.id AS leaf, p.id, p.parent_id, 0 AS depth FROM pages p WHERE p.id = ANY(${uuids(ids)})
      UNION ALL
      SELECT u.leaf, p.id, p.parent_id, u.depth + 1 FROM pages p JOIN up u ON p.id = u.parent_id WHERE u.depth < ${TREE_MAX_DEPTH}
    )
    SELECT up.leaf, up.id, ${pages.title} AS title, ${reachSql(workspaceId)} AS reach FROM up JOIN pages ON ${pages.id} = up.id AND ${visibleTo(userId)} ORDER BY up.leaf, up.depth`)) as unknown as { leaf: string; id: string; title: string; reach: RuleReach | null }[]
  const out = new Map<string, RuleScopeDTO[]>()
  for (const r of rows) out.set(r.leaf, [...(out.get(r.leaf) ?? []), { pageId: r.id, title: r.title, ...(r.reach ? { reach: r.reach } : {}) }])
  return out
}
const WHOLE: RuleScopeDTO = { pageId: null, title: '' }

interface Proposed {
  id: string
  pageId: string
  markdown: string
  /** The suggestion came from a connection that had read flagged text. */
  flagged: boolean
  goalId: string | null
  authorId: string
  person: string
  client: string
  at: Date | string
}

/** Open proposals on these pages of instructions whose goal the reader may see. */
async function proposals(workspaceId: string, pageIds: string[], userId: string): Promise<Proposed[]> {
  if (!pageIds.length) return []
  return (await db.execute(sql`
    SELECT s.id, s.page_id AS "pageId", s.markdown, (s.flagged OR s.origin = 'taint') AS flagged, s.run_id AS "goalId", s.author_id AS "authorId", u.name AS person,
           coalesce(s.via, (SELECT t.name FROM api_tokens t WHERE s.connection = 'token:' || t.id::text), '') AS client, s.created_at AS at
      FROM section_suggestions s JOIN users u ON u.id = s.author_id
     WHERE s.workspace_id = ${workspaceId}::uuid AND s.page_id = ANY(${uuids(pageIds)}) AND s.status = 'open' AND s.connection NOT IN ('', ${EXAMPLE_CONNECTION}) AND ${ADDS} AND ${ruleOpenSql(userId)} AND (s.run_id IS NULL OR EXISTS (SELECT 1 FROM pages WHERE ${pages.id} = s.run_id AND ${visibleTo(userId)}))
     ORDER BY s.created_at DESC, s.id LIMIT 200`)) as unknown as Proposed[]
}

interface RuleRow {
  id: string
  state: 'on' | 'off'
  text: string
  said: string | null
  scopePageId: string | null
  goalId: string | null
  person: string | null
  client: string | null
  approvedBy: string | null
  approvedAt: Date | string
  offAt: Date | string | null
  check: boolean
  loads: number
  repeats: number
}

export async function readRules(workspaceId: string, user: AuthUser, role: WorkspaceRole): Promise<AgentRulesDTO> {
  const me = user.id
  const ruled = await instructionRows([workspaceId])
  const [open, rules] = await Promise.all([
    proposals(workspaceId, ruled.map((r) => r.pageId), me),
    db.execute(sql`
      SELECT r.id, r.state, r.text, r.said, r.scope_page_id AS "scopePageId", r.goal_id AS "goalId", a.name AS person, r.via AS client, d.name AS "approvedBy",
             r.decided_at AS "approvedAt", r.off_at AS "offAt", (r.goal_id IS NOT NULL AND r.goal_state IS DISTINCT FROM ${goalStateSql(sql`r.goal_id`)}) AS check,
             r.loads_before + (SELECT count(*)::int FROM agent_rule_loads l WHERE l.rule_id = r.id) AS loads,
             (SELECT count(*)::int FROM agent_rules x WHERE x.same_as = r.id AND ${mayRead(sql`x.goal_id`, me)}) AS repeats
        FROM agent_rules r LEFT JOIN users a ON a.id = r.author_id LEFT JOIN users d ON d.id = r.decided_by
       WHERE r.workspace_id = ${workspaceId}::uuid AND r.state IN ('on', 'off') AND ${ruleSeen(me)}
       ORDER BY (r.state = 'on') DESC, r.decided_at DESC, r.id`) as unknown as Promise<RuleRow[]>,
  ])
  const decided = new Set(
    open.length
      ? ((await db.execute(sql`SELECT suggestion_id || ' ' || item AS k FROM agent_rules WHERE suggestion_id = ANY(${uuids(open.map((s) => s.id))})`)) as unknown as { k: string }[]).map((r) => r.k)
      : [],
  )
  const goals = await goalsOf(workspaceId, [...open, ...rules].flatMap((x) => x.goalId ?? []), me)
  const placeOf = (goalId: string | null, pageId?: string) => startOf(goalId ? goals.get(goalId)?.parentId : undefined, ruled.find((r) => r.pageId === pageId)?.applyTo)
  const chains = await above(workspaceId, [...open.flatMap((s) => placeOf(s.goalId, s.pageId) ?? []), ...rules.flatMap((r) => [placeOf(r.goalId), r.scopePageId].flatMap((x) => x ?? []))], me)
  const from = (goalId: string | null) => {
    const g = goalId ? goals.get(goalId) : undefined
    return { goal: g ? { id: g.id, title: g.title } : null, ...(g?.reach ? { reach: g.reach } : {}) }
  }
  const titles = new Map(ruled.map((r) => [r.pageId, r.title]))
  let more = 0
  const candidates = open.flatMap((s) => {
    const left = rulesIn(s.markdown).flatMap((r, item) => (decided.has(`${s.id} ${item}`) ? [] : [{ ...r, item }]))
    more += Math.max(0, left.length - RULES_SHOWN)
    return left.slice(0, RULES_SHOWN).map(({ text, said, unseen, item }): RuleCandidateDTO => {
      const place = placeOf(s.goalId, s.pageId)
      const suspicious = s.flagged || !!unseen || scanChunk('', 0, `${text}\n${said ?? ''}`).length > 0
      return { suggestionId: s.id, item, text, said, ...from(s.goalId), person: s.person, client: s.client, page: { id: s.pageId, title: titles.get(s.pageId) ?? '' }, at: iso(s.at), scopes: [...((place ? chains.get(place) : undefined) ?? []), WHOLE], ...(suspicious ? { suspicious } : {}) }
    })
  })
  const size = measureInstructions(rules.filter((r) => r.state === 'on').map((r) => r.text))
  return {
    hasPage: ruled.length > 0,
    canDecide: isManagerRole(role),
    candidates,
    more,
    rules: rules.map((r): AgentRuleDTO => {
      const own: RuleScopeDTO[] = (r.scopePageId ? chains.get(r.scopePageId) : undefined) ?? []
      const place = placeOf(r.goalId)
      const wider: RuleScopeDTO[] = (place ? chains.get(place) : undefined) ?? []
      // the places it could be put back to, and the one it has with those above it
      const scopes = [...wider, ...own.filter((x) => !wider.some((w) => w.pageId === x.pageId)), WHOLE]
      return {
        id: r.id, text: r.text, said: r.said, ...from(r.goalId), person: r.person, client: r.client ?? '', on: r.state === 'on',
        scope: own[0] ?? WHOLE, scopes, approvedBy: r.approvedBy, approvedAt: iso(r.approvedAt), offAt: r.offAt ? iso(r.offAt) : null, check: r.check, loads: r.loads, repeats: r.repeats,
      }
    }),
    size: { lines: size.lines, bytes: size.bytes },
    limits: { lines: INSTRUCTION_WARN_LINES, bytes: INSTRUCTION_WARN_BYTES },
  }
}

/** Where a rule holds when nobody chooses: the database its goal stands in, else the page its page of instructions is for. None: the whole workspace. */
function startOf(goalParent: string | null | undefined, applyTo: readonly string[] | undefined): string | null {
  if (goalParent) return goalParent
  const only = applyTo?.length === 1 && applyTo[0].startsWith('page:') ? applyTo[0].slice(5).toLowerCase() : null
  return only
}

// ---------------------------------------------------------------------------
// deciding: people who may designate pages of instructions, in the web app
// ---------------------------------------------------------------------------

function assertDecides(role: WorkspaceRole): void {
  if (!isManagerRole(role)) throw forbidden('Only workspace owners and admins decide on rules for agents')
}

/** The page is one of this workspace that the person may see. */
async function assertScope(exec: Exec, workspaceId: string, pageId: string, userId: string): Promise<void> {
  const [p] = (await exec.execute(sql`SELECT 1 AS ok FROM pages WHERE ${pages.id} = ${pageId}::uuid AND ${pages.workspaceId} = ${workspaceId}::uuid AND ${pages.deletedAt} IS NULL AND ${visibleTo(userId)}`)) as unknown as unknown[]
  if (!p) throw badRequest('scopePageId: no such page in this workspace')
}

/** As much as agents are given (docs/adr/2004-*). Counted over the rules the person sees: the number must not tell of others. */
async function assertRoom(exec: Exec, workspaceId: string, userId: string, more: string): Promise<void> {
  await exec.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`rules:${workspaceId}`}))`)
  const on = (await exec.execute(sql`SELECT r.text FROM agent_rules r WHERE r.workspace_id = ${workspaceId}::uuid AND r.state = 'on' AND ${ruleSeen(userId)}`)) as unknown as { text: string }[]
  if (measureInstructions([...on.map((r) => r.text), more]).long) {
    throw new AppError(409, 'RULES_FULL', `The rules in use would be longer than ${INSTRUCTION_WARN_LINES} lines or ${INSTRUCTION_WARN_BYTES / 1000} KB; turn one off first`)
  }
}

/** Decides on one sentence of a proposal. When it was the last one, the suggestion is decided as well, and its agent hears of it as ever. */
export async function decideRule(workspaceId: string, user: AuthUser, role: WorkspaceRole, d: DecideRuleInput): Promise<void> {
  assertDecides(role)
  const ruled = await instructionRows([workspaceId])
  const s = (await proposals(workspaceId, ruled.map((r) => r.pageId), user.id)).find((x) => x.id === d.suggestionId)
  const items = s ? rulesIn(s.markdown) : []
  if (!s || !items[d.item]) throw notFound()
  const row = (await loadRowForRules(s.id))!
  const approve = d.decision === 'approve'
  let scope: string | null = null
  if (approve) {
    if (d.scopePageId !== undefined) scope = d.scopePageId
    else {
      const goal = s.goalId ? (await goalsOf(workspaceId, [s.goalId], user.id)).get(s.goalId) : undefined
      const place = startOf(goal?.parentId, ruled.find((r) => r.pageId === s.pageId)?.applyTo)
      scope = (place && (await above(workspaceId, [place], user.id)).get(place)?.[0]?.pageId) || null
    }
  }
  const text = approve ? seenText(d.text ?? items[d.item].text) : ''
  if (approve && !text) throw badRequest('text is empty')
  const closed = await writeTx(async (tx) => {
    const [held] = (await tx.execute(sql`SELECT status FROM section_suggestions WHERE id = ${s.id}::uuid FOR UPDATE`)) as unknown as { status: string }[]
    if (held?.status !== 'open') throw new AppError(409, 'SUGGESTION_DECIDED', 'Someone decided on this suggestion just now')
    if (scope) await assertScope(tx, workspaceId, scope, user.id)
    if (approve) await assertRoom(tx, workspaceId, user.id, text)
    if (d.decision === 'same') {
      const [r] = (await tx.execute(sql`SELECT 1 AS ok FROM agent_rules r WHERE r.id = ${d.ruleId!}::uuid AND r.workspace_id = ${workspaceId}::uuid AND r.state IN ('on', 'off') AND ${ruleSeen(user.id)}`)) as unknown as unknown[]
      if (!r) throw badRequest('ruleId: no such rule')
    }
    const [made] = (await tx.execute(sql`
      INSERT INTO agent_rules (workspace_id, state, text, said, scope_page_id, goal_id, goal_state, suggestion_id, item, same_as, author_id, via, decided_by)
      VALUES (${workspaceId}::uuid, ${approve ? 'on' : d.decision === 'same' ? 'same' : 'dropped'}, ${text}, ${approve ? items[d.item].said : null}, ${scope}::uuid, ${d.decision === 'drop' ? null : s.goalId}::uuid,
              ${approve && s.goalId ? goalStateSql(sql`${s.goalId}::uuid`) : null}, ${s.id}::uuid, ${d.item}, ${d.decision === 'same' ? d.ruleId! : null}::uuid, ${approve ? s.authorId : null}::uuid, ${approve ? s.client : null}, ${user.id}::uuid)
      ON CONFLICT (suggestion_id, item) DO NOTHING RETURNING id`)) as unknown as { id: string }[]
    if (!made) throw new AppError(409, 'SUGGESTION_DECIDED', 'Someone decided on this suggestion just now')
    if (approve) await recordAudit(tx, { workspaceId, actor: user, action: 'rule.approved', target: { type: 'rule', id: made.id }, after: { scope } })
    const [done] = (await tx.execute(sql`SELECT count(*)::int AS n, count(*) FILTER (WHERE state IN ('on', 'off'))::int AS kept FROM agent_rules WHERE suggestion_id = ${s.id}::uuid`)) as unknown as { n: number; kept: number }[]
    if (done.n < items.length) return false
    await closeAsRules(tx, row, user, done.kept > 0 ? 'accepted' : 'rejected')
    return true
  })
  if (closed) {
    suggestionsChanged(s.pageId)
    outboxCommitted(['notify'])
  }
}

/** `id` of a rule the person may see, in a workspace of theirs; the route has asked for the membership. */
export async function workspaceOfRule(id: string): Promise<string | null> {
  const [r] = await db.select({ ws: agentRules.workspaceId }).from(agentRules).where(eq(agentRules.id, id)).limit(1)
  return r?.ws ?? null
}

export async function updateRule(id: string, workspaceId: string, user: AuthUser, role: WorkspaceRole, d: UpdateRuleInput): Promise<void> {
  await writeTx(async (tx) => {
    const [r] = (await tx.execute(sql`
      SELECT r.state, r.text, r.scope_page_id AS scope FROM agent_rules r WHERE r.id = ${id}::uuid AND r.workspace_id = ${workspaceId}::uuid AND r.state IN ('on', 'off') AND ${ruleSeen(user.id)} FOR UPDATE`)) as unknown as { state: string; text: string; scope: string | null }[]
    if (!r) throw notFound()
    assertDecides(role)
    if (d.scopePageId) await assertScope(tx, workspaceId, d.scopePageId, user.id)
    if (d.on && r.state === 'off') await assertRoom(tx, workspaceId, user.id, r.text)
    await tx.update(agentRules).set({
      ...(d.on === undefined ? {} : { state: d.on ? 'on' : 'off', offAt: d.on ? null : r.state === 'off' ? sql`off_at` : new Date() }),
      ...(d.scopePageId === undefined ? {} : { scopePageId: d.scopePageId }),
      ...(d.checked ? { goalState: goalStateSql(sql`agent_rules.goal_id`) } : {}),
    }).where(and(eq(agentRules.id, id), eq(agentRules.workspaceId, workspaceId)))
    await recordAudit(tx, { workspaceId, actor: user, action: 'rule.changed', target: { type: 'rule', id }, before: { on: r.state === 'on', scope: r.scope }, after: { on: d.on ?? r.state === 'on', scope: d.scopePageId === undefined ? r.scope : d.scopePageId, ...(d.checked ? { checked: true } : {}) } })
  })
}

// ---------------------------------------------------------------------------
// for agents
// ---------------------------------------------------------------------------

export interface GivenRules {
  /** By the page they hold for, the whole workspace first; the nearest page before one above it when asked for a page. */
  groups: { scope: RuleScopeDTO; rules: { id: string; text: string }[] }[]
  /** More are in use than an agent is given at once. */
  cut: boolean
}

/** The rules in use the reader may be given now. `forPageId`: those that hold there. Called in the scopes of the connection. */
export async function rulesFor(workspaceId: string, userId: string, forPageId: string | null): Promise<GivenRules> {
  const rows = (await db.execute(sql`
    SELECT r.id, r.text, r.scope_page_id AS scope, (SELECT p.title FROM pages p WHERE p.id = r.scope_page_id) AS title
      FROM agent_rules r WHERE r.workspace_id = ${workspaceId}::uuid AND r.state = 'on' AND ${ruleSeen(userId)} ORDER BY r.decided_at, r.id`)) as unknown as { id: string; text: string; scope: string | null; title: string | null }[]
  if (!rows.length) return { groups: [], cut: false }
  const path = forPageId
    ? ((await db.execute(sql`
        WITH RECURSIVE up AS (
          SELECT p.id, p.parent_id, 0 AS depth FROM pages p WHERE p.id = ${forPageId}::uuid
          UNION ALL SELECT p.id, p.parent_id, u.depth + 1 FROM pages p JOIN up u ON p.id = u.parent_id WHERE u.depth < ${TREE_MAX_DEPTH})
        SELECT id FROM up ORDER BY depth`)) as unknown as { id: string }[]).map((r) => r.id)
    : null
  const groups = new Map<string | null, GivenRules['groups'][number]>()
  const given: string[] = []
  let cut = false
  for (const r of rows) {
    if (path && r.scope && !path.includes(r.scope)) continue
    if (measureInstructions([...given, r.text]).long) {
      cut = true
      break
    }
    given.push(r.text)
    const g = groups.get(r.scope) ?? { scope: { pageId: r.scope, title: r.title ?? '' }, rules: [] }
    groups.set(r.scope, g)
    g.rules.push({ id: r.id, text: r.text })
  }
  const rank = (id: string | null) => (id === null ? -1 : path ? path.indexOf(id) : 0)
  return { groups: [...groups.values()].sort((a, b) => rank(a.scope.pageId) - rank(b.scope.pageId)), cut }
}

/** Days of `agent_rule_loads` that are kept one by one. */
const LOAD_DAYS = 30
/** Housekeeping: older days become a part of the number, which stays as it is (docs/adr/3226-*). */
export async function foldRuleLoads(): Promise<number> {
  const rows = (await db.execute(sql`
    WITH old AS (DELETE FROM agent_rule_loads WHERE day < (now() AT TIME ZONE 'UTC')::date - ${LOAD_DAYS}::int RETURNING rule_id),
         n AS (SELECT rule_id, count(*)::int AS n FROM old GROUP BY rule_id)
    UPDATE agent_rules r SET loads_before = r.loads_before + n.n FROM n WHERE r.id = n.rule_id RETURNING n.n`)) as unknown as { n: number }[]
  return rows.reduce((t, r) => t + r.n, 0)
}

/** They were given to this connection today. Nothing waits for it, and nothing fails with it. */
export async function noteRulesGiven(user: AuthUser, given: GivenRules): Promise<void> {
  const conn = connectionKey(user)
  const ids = given.groups.flatMap((g) => g.rules.map((r) => r.id))
  if (!conn || !ids.length) return
  try {
    await db.execute(sql`INSERT INTO agent_rule_loads (rule_id, day, connection) SELECT id, (now() AT TIME ZONE 'UTC')::date, ${conn} FROM agent_rules WHERE id = ANY(${uuids(ids)}) ON CONFLICT DO NOTHING`)
  } catch (err) {
    console.error('[inkling] rules given to an agent are not counted', err)
  }
}
