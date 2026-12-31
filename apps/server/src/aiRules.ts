import { sql } from 'drizzle-orm'
import { AI_RULE_DEFAULT, aiRuleMeet, sameAiRule } from '@inkling/shared'
import type { AiHeading, AiRule } from '@inkling/shared'
import { cacheable } from './aclVersion'
import type { AclState } from './aclVersion'
import { aiHiddenIdsSql, hiddenRootsSql, currentAi, isAiRequest, partialTree } from './aiScope'
import type { db } from './db/index'
import { AppError, notFound } from './errors'
import { BoundedLru } from './lru'
import { assertNothingLimitedBelow, limitsHideHere } from './pageLimits'

/**
 * What AI connections may do on a page (docs/adr/2760-*), as bits of editLock.ts: the bits of the
 * person and of the edit lock are cut down by the page's AI rule, never added to.
 */

type Exec = Pick<typeof db, 'execute'>

const EDIT = 1
const COMMENT = 2
const SUGGEST = 4
/** Add under the page and at its end (level 'append', and part of EDIT). */
export const CAP_APPEND = 32

/** One stored limit (a row of page_role_access). */
export interface AiLimit extends AiRule {
  pageId: string
  slot: 'page' | 'section'
  layer: 'person' | 'ai' | 'kept'
  setBy: string
  /** a person's exception: what is above allows less, and does not count here and below */
  opens: boolean
}

/** A page with what is stored on it and on the divider it stands under. */
export interface AiNode {
  id: string
  parentId: string | null
  /** the divider with a limit it stands under */
  headId: string | null
  own: AiLimit[]
  section: AiLimit[]
}

export interface AiRuleAt extends AiRule {
  /** the page the limit is stored on that decided last; null = nothing limits it */
  source: string | null
  /** every limit that counts here, nearest first */
  limits: AiLimit[]
}

const uuids = (ids: string[]) => `{${ids.join(',')}}`
const MAX_DEPTH = 64

const byAuthor = (a: AiLimit, b: AiLimit) => (`${a.layer}/${a.setBy}` < `${b.layer}/${b.setBy}` ? -1 : 1)

/**
 * The pages, every page above them and the limits stored on each: one statement, so one state of the workspace. The limits come
 * as rows of their own: those of a section once, not once for each of its pages.
 */
export async function loadAiNodes(exec: Exec, ids: string[]): Promise<Map<string, AiNode>> {
  const out = new Map<string, AiNode>()
  if (!ids.length) return out
  const rows = (await exec.execute(sql`
    WITH RECURSIVE up(id, parent_id) AS (
        SELECT p.id, p.parent_id FROM pages p WHERE p.id = ANY(${uuids([...new Set(ids)])}::uuid[])
      UNION
        SELECT p.id, p.parent_id FROM up JOIN pages p ON p.id = up.parent_id
    ), n AS MATERIALIZED (
        SELECT up.id, up.parent_id, s.head_id FROM up LEFT JOIN page_sections s ON s.page_id = up.id
    )
    SELECT n.id, n.parent_id AS "parentId", n.head_id AS "headId", NULL::json AS lim FROM n
    UNION ALL
    SELECT a.page_id, NULL, NULL, json_build_object('pageId', a.page_id, 'slot', a.slot, 'layer', a.layer, 'setBy', a.set_by, 'level', a.level,
             'format', a.format, 'headings', a.headings, 'opens', a.opens)
      FROM (SELECT id FROM n UNION SELECT head_id FROM n WHERE head_id IS NOT NULL) x JOIN page_role_access a ON a.page_id = x.id AND a.role = 'ai'
  `)) as unknown as { id: string; parentId: string | null; headId: string | null; lim: AiLimit | null }[]
  const limits = new Map<string, AiLimit[]>()
  for (const { lim } of rows) {
    if (!lim) continue
    const key = `${lim.slot}/${lim.pageId}`
    const list = limits.get(key)
    if (list) list.push(lim)
    else limits.set(key, [lim])
  }
  for (const list of limits.values()) list.sort(byAuthor)
  for (const r of rows) {
    if (r.lim) continue
    out.set(r.id, { id: r.id, parentId: r.parentId, headId: r.headId, own: limits.get(`page/${r.id}`) ?? [], section: (r.headId && limits.get(`section/${r.headId}`)) || [] })
  }
  return out
}

/** All limits together, nearest first. */
export function foldLimits(limits: AiLimit[]): AiRule {
  let rule: AiRule = AI_RULE_DEFAULT
  for (const l of limits) rule = aiRuleMeet(rule, l)
  return { level: rule.level, format: rule.format, headings: rule.headings ?? null }
}

/** The limits that count on a page, nearest first (docs/adr/2768-*). `memo`: shared by the pages of one reading. */
export function limitsAt(nodes: Map<string, AiNode>, id: string | null, memo = new Map<string, AiLimit[]>(), depth = 0): AiLimit[] {
  const n = id ? nodes.get(id) : undefined
  if (!n || depth > MAX_DEPTH) return []
  const hit = memo.get(n.id)
  if (hit) return hit
  const alone = n.own.some((l) => l.opens) // opened on its own: its section does not count either
  const here = alone ? n.own : [...n.own, ...n.section]
  const above = limitsAt(nodes, n.parentId, memo, depth + 1)
  // under a page AI does not see nothing opens
  const counts = here.some((l) => l.opens) ? above.filter((l) => l.level === 'none') : above
  const out = [...here.filter((l) => l.level !== 'edit'), ...counts]
  memo.set(n.id, out)
  return out
}

/** The rule on a page of `nodes`. */
export function ruleAt(nodes: Map<string, AiNode>, id: string | null, memo?: Map<string, AiLimit[]>): AiRuleAt {
  const limits = limitsAt(nodes, id, memo)
  let rule: AiRule = AI_RULE_DEFAULT
  let source: string | null = null
  for (const l of limits) {
    const next = aiRuleMeet(rule, l)
    if (!source || !sameAiRule(rule, next)) source = l.pageId
    rule = next
  }
  return { level: rule.level, format: rule.format, headings: rule.headings ?? null, source, limits }
}

/** The rule of each page. Read fresh: moves write limits by trigger. */
export async function readAiRules(exec: Exec, ids: string[]): Promise<Map<string, AiRuleAt>> {
  const nodes = await loadAiNodes(exec, ids)
  const memo = new Map<string, AiLimit[]>()
  return new Map([...new Set(ids)].filter((id) => nodes.has(id)).map((id) => [id, ruleAt(nodes, id, memo)]))
}

// "Has any AI level" per workspace, valid for the access version it was read under (docs/adr/1071-*).
const hasRules = new BoundedLru<{ v: number; has: boolean }>(20_000, 60 * 60_000)

/** Test hook. */
export function _resetAiRuleCache(): void {
  hasRules.clear()
}

/** Does any page or divider of the workspace carry a level? (cached per access version) */
export async function workspaceHasRules(exec: Exec, acl: AclState): Promise<boolean> {
  const hit = hasRules.get(acl.workspaceId)
  if (hit && hit.v === acl.version) return hit.has
  const [r] = (await exec.execute(sql`
    SELECT EXISTS (SELECT 1 FROM page_role_access WHERE workspace_id = ${acl.workspaceId} AND role = 'ai') AS has
  `)) as unknown as { has: boolean }[]
  const has = !!r?.has
  if (cacheable(exec)) hasRules.set(acl.workspaceId, { v: acl.version, has })
  return has
}

/** The rules that apply to the current request: null for people (nothing to look up). */
export async function aiRulesFor(exec: Exec, ids: string[], acl?: Map<string, AclState>): Promise<Map<string, AiRuleAt> | null> {
  if (!isAiRequest() || !ids.length) return null
  const ask: string[] = []
  for (const id of ids) {
    const a = acl?.get(id)
    if (!a || (await workspaceHasRules(exec, a))) ask.push(id)
  }
  const read = await readAiRules(exec, ask)
  return new Map(ids.map((id) => [id, read.get(id) ?? { ...AI_RULE_DEFAULT, source: null, limits: [] }]))
}

/** `caps` (the person's and the lock's) cut down to what the rule leaves. */
export function aiCaps(caps: number, rule: AiRule): number {
  switch (rule.level) {
    case 'edit':
      return caps | (caps & EDIT ? CAP_APPEND : 0)
    case 'suggest':
      return (caps & COMMENT) | (caps & (EDIT | SUGGEST) ? SUGGEST : 0)
    case 'append':
      return (caps & COMMENT) | (caps & EDIT ? CAP_APPEND : 0)
    default:
      return 0
  }
}

const SAID: Record<'read' | 'append' | 'suggest', string> = {
  read: 'AI connections may only read here. A person can make this change in the web app; do not write it somewhere else instead',
  append:
    'AI connections may only add here: create_page with this page as parentId, or update_page with mode "append". ' +
    'What is already there is changed, moved or deleted by a person',
  suggest: 'AI connections may only suggest here: patch_section, patch_sections and update_page leave a suggestion a person accepts. This kind of change cannot be suggested',
}

/** 403 AI_ACCESS_LIMITED: what the rule refuses and what to do instead. A hidden page is simply not found. */
export function aiLimited(rule: AiRule): AppError {
  if (rule.level === 'none') return notFound()
  return new AppError(403, 'AI_ACCESS_LIMITED', rule.level === 'edit' ? SAID.read : SAID[rule.level], undefined, { aiLevel: rule.level })
}

/**
 * Throws when the subtree has pages the caller does not see: AI_PARTIAL_TREE for pages hidden from AI connections,
 * PARTIAL_TREE for pages a limit keeps from the person (docs/adr/3012-*).
 */
export async function assertNothingHiddenBelow(exec: Exec, rootId: string, userId: string): Promise<void> {
  await assertNothingLimitedBelow(exec, rootId, userId)
  if (!isAiRequest()) return
  const s = currentAi()
  if (!s || s.hidden === false) return
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE down(id, depth) AS (
      SELECT ${rootId}::uuid, 0
      UNION ALL SELECT p.id, d.depth + 1 FROM pages p JOIN down d ON p.parent_id = d.id WHERE d.depth < 64
    ) SELECT EXISTS (SELECT 1 FROM down WHERE id IN ${aiHiddenIdsSql(s.userId)}) AS some
  `)) as unknown as { some: boolean }[]
  if (r?.some) throw partialTree()
}

/**
 * The AI part of an edit check (editLock.ts assertCan): `bit` on the page, or, with `append`, adding to
 * it; with `subtree`, on every page below it that has a rule of its own, and nothing hidden among them.
 */
export async function assertAiMay(
  exec: Exec,
  pageId: string,
  opts: { bit: number; append?: boolean; subtree?: boolean; acl?: AclState },
): Promise<void> {
  if (!isAiRequest()) return
  if (opts.acl && !(await workspaceHasRules(exec, opts.acl))) return
  const ids = [pageId]
  if (opts.subtree) {
    const below = (await exec.execute(sql`
      WITH RECURSIVE down(id, depth) AS (
        SELECT ${pageId}::uuid, 0
        UNION ALL SELECT p.id, d.depth + 1 FROM pages p JOIN down d ON p.parent_id = d.id WHERE d.depth < 64
      ) SELECT down.id FROM down WHERE down.id <> ${pageId}
           AND (EXISTS (SELECT 1 FROM page_role_access a WHERE a.page_id = down.id AND a.role = 'ai' AND a.slot = 'page')
             OR EXISTS (SELECT 1 FROM page_sections s WHERE s.page_id = down.id))
    `)) as unknown as { id: string }[]
    ids.push(...below.map((b) => b.id))
  }
  const rules = await readAiRules(exec, ids)
  const want = opts.append ? opts.bit | CAP_APPEND : opts.bit
  for (const id of ids) {
    const rule = rules.get(id) ?? { ...AI_RULE_DEFAULT, source: null }
    if (aiCaps(EDIT | COMMENT, rule) & want) continue
    throw id === pageId ? aiLimited(rule) : partialTree()
  }
}

/** Is the page, or any page under it, hidden from AI? (for a person's copy of it, such as a template) */
export async function hidesFromAi(exec: Exec, rootId: string): Promise<boolean> {
  if ((await readAiRules(exec, [rootId])).get(rootId)?.level === 'none') return true
  const [r] = (await exec.execute(sql`
    WITH RECURSIVE down(id, depth) AS (
      SELECT ${rootId}::uuid, 0
      UNION ALL SELECT p.id, d.depth + 1 FROM pages p JOIN down d ON p.parent_id = d.id WHERE d.depth < 64
    ) SELECT EXISTS (SELECT 1 FROM down WHERE id IN (${hiddenRootsSql(sql`(SELECT p.workspace_id FROM pages p WHERE p.id = ${rootId})`)})) AS yes
  `)) as unknown as { yes: boolean }[]
  return !!r?.yes
}

/**
 * Does this workspace have pages the person, or the connection asking, does not see (or did not, before they were deleted
 * for good)? Says only that: vault sync and the export need it so that a local copy is not taken for deleted.
 */
export async function hidesPagesHere(exec: Exec, workspaceId: string, userId: string): Promise<boolean> {
  if (await limitsHideHere(exec, workspaceId, userId)) return true
  const s = currentAi()
  if (!s || s.hidden === false) return false
  const [r] = (await exec.execute(sql`
    SELECT (EXISTS (SELECT 1 FROM page_role_access a WHERE a.workspace_id = ${workspaceId} AND a.role = 'ai' AND a.level = 'none')
         OR EXISTS (SELECT 1 FROM page_role_hidden_gone g WHERE g.workspace_id = ${workspaceId} AND g.role = 'ai')) AS yes
  `)) as unknown as { yes: boolean }[]
  return !!r?.yes
}
