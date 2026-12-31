import { createHash } from 'node:crypto'
import { and, inArray, isNull, sql } from 'drizzle-orm'
import { AI_RULE_DEFAULT, aiRuleMeet, aiRuleWidens, compareSiblings, sameAiRule } from '@inkling/shared'
import type {
  AiAccessRequestDTO, AiAccessRowDTO, AiHeading, AiLevel, AiMovePreviewDTO, AiSetPreviewDTO, AiRule, PageAiAccessDTO, SetAiAccessResult, WorkspaceRole,
} from '@inkling/shared'
import { bumpAcl } from './aclVersion'
import { foldLimits, loadAiNodes, readAiRules, ruleAt } from './aiRules'
import type { AiLimit, AiNode, AiRuleAt } from './aiRules'
import { hiddenRootsSql, isAiRequest } from './aiScope'
import { headsOf, limitedHeads, listOf, placed, sectionOf, settleList, settleSection, siblingsOf, sortOf } from './aiSections'
import type { ListKey } from './aiSections'
import type { AuthUser } from './auth'
import { db, writeTx } from './db/index'
import { pages } from './db/schema'
import { actorFor, assertAllEditable, assertCan } from './editLock'
import { AppError, badRequest, forbidden, notFound } from './errors'
import { memberRoleTx } from './helpers'
import { visibleTo } from './pageDto'
import { lockTree } from './pageTree'
import type { Tx } from './pageTree'
import { bumpTreeEpoch } from './versions'
import { isManagerRole, recordAudit } from './workspaceAdmin'
import type { StoredScope } from './sight'

/**
 * Reading and changing what AI connections may do on a page or a sidebar section (docs/adr/2760-* ..
 * 2763-*, 2768-*). A limit is a row of its own, by one author; aiRules.ts says what they allow together. This module
 * decides which rows a wish adds and takes away, who may do that, what it would open, and turns a connection's
 * request for more into a question for a person.
 *
 * A change is planned first, from one reading of the rows and without writing (`plan`): the preview of the dialog, a
 * request's "what would open" and the change itself are the same plan.
 */

type Exec = Pick<typeof db, 'execute' | 'select'>
type Target = 'page' | 'section'

export interface AiAccessPage {
  id: string
  workspaceId: string
  parentId: string | null
  scope: StoredScope
  title: string
  dividerBefore: boolean
  dividerLabel: string | null
  createdBy: string | null
}

export interface AiAccessWish {
  target: Target
  /** null = back to what the page inherits */
  level: AiLevel | null
  format: AiRule['format']
  headings: AiHeading[] | null
}

const uuids = (ids: string[]) => `{${ids.join(',')}}`
const ruleOf = (r: AiRule): AiRule => ({ level: r.level, format: r.format, headings: r.headings ?? null })
/** Does limit `a` allow nothing that `b` does not? */
const within = (a: AiRule, b: AiRule) => sameAiRule(aiRuleMeet(a, b), a)

const pageCols = {
  id: pages.id, workspaceId: pages.workspaceId, parentId: pages.parentId, scope: pages.scope, title: pages.title,
  dividerBefore: pages.dividerBefore, dividerLabel: pages.dividerLabel, createdBy: pages.createdBy,
}

async function loadPages(exec: Exec, ids: string[], userId: string): Promise<AiAccessPage[]> {
  if (!ids.length) return []
  return exec.select(pageCols).from(pages).where(and(inArray(pages.id, ids), isNull(pages.deletedAt), visibleTo(userId)))
}

async function loadPage(exec: Exec, id: string, userId: string): Promise<AiAccessPage> {
  const [p] = await loadPages(exec, [id], userId)
  if (!p) throw notFound()
  return p
}

// ---------------------------------------------------------------------------
// rows
// ---------------------------------------------------------------------------

const keyOf = (l: Pick<AiLimit, 'pageId' | 'slot' | 'layer' | 'setBy'>) => `${l.pageId}/${l.slot}/${l.layer}/${l.setBy}`

/** Adds limits; one that is there already by the same author in the same layer becomes what both allow. */
async function addLimits(tx: Exec, workspaceId: string, limits: AiLimit[]): Promise<void> {
  const byKey = new Map<string, AiLimit>()
  for (const l of limits) {
    if (l.level === 'edit' && !l.opens) continue // limits nothing
    const was = byKey.get(keyOf(l))
    byKey.set(keyOf(l), was ? { ...l, ...aiRuleMeet(was, l), opens: was.opens && l.opens } : l)
  }
  if (!byKey.size) return
  await tx.execute(sql`
    INSERT INTO page_role_access AS a (page_id, role, slot, layer, set_by, workspace_id, level, format, headings, opens)
    SELECT x."pageId", 'ai', x.slot, x.layer, x."setBy", ${workspaceId}::uuid, x.level, x.format, nullif(x.headings, 'null'::jsonb), x.opens
      FROM jsonb_to_recordset(${JSON.stringify([...byKey.values()])}::jsonb)
        AS x("pageId" uuid, slot text, layer text, "setBy" uuid, level text, format text, headings jsonb, opens boolean)
    ON CONFLICT (page_id, role, slot, layer, set_by) DO UPDATE
       SET (level, format, headings) = (SELECT m.level, m.format, m.headings FROM inkling_access_meet(a.level, a.format, a.headings, EXCLUDED.level, EXCLUDED.format, EXCLUDED.headings) m),
           opens = a.opens AND EXCLUDED.opens, set_at = now()
  `)
}

/** Hides pages a person has just made from something that is hidden from AI (docs/adr/2761-*). */
export async function hideFromAi(tx: Exec, workspaceId: string, ids: string[], userId: string): Promise<void> {
  await addLimits(tx, workspaceId, ids.map((id) => ({ pageId: id, slot: 'page', layer: 'person', setBy: userId, level: 'none', format: 'free', headings: null, opens: false })))
}

async function dropLimits(tx: Exec, limits: AiLimit[]): Promise<void> {
  if (!limits.length) return
  await tx.execute(sql`
    DELETE FROM page_role_access a USING jsonb_to_recordset(${JSON.stringify(limits.map((l) => ({ pageId: l.pageId, slot: l.slot, layer: l.layer, setBy: l.setBy })))}::jsonb)
        AS x("pageId" uuid, slot text, layer text, "setBy" uuid)
     WHERE a.page_id = x."pageId" AND a.role = 'ai' AND a.slot = x.slot AND a.layer = x.layer AND a.set_by = x."setBy"
  `)
}

async function sectionLimits(tx: Exec, headId: string): Promise<AiLimit[]> {
  return (await tx.execute(sql`
    SELECT page_id AS "pageId", slot, layer, set_by AS "setBy", level, format, headings, opens FROM page_role_access
     WHERE page_id = ${headId} AND role = 'ai' AND slot = 'section'
  `)) as unknown as AiLimit[]
}

function rowDto(pageId: string, target: Target, limits: AiLimit[], section = false): AiAccessRowDTO | null {
  if (!limits.length) return null
  const origin = section ? 'section' : limits.every((l) => l.layer === 'kept') ? 'kept' : 'own'
  return { pageId, target, origin, ...foldLimits(limits), ...(limits.some((l) => l.opens) ? { opens: true as const } : {}) }
}

// ---------------------------------------------------------------------------
// dividers (the order itself is aiSections.ts)
// ---------------------------------------------------------------------------

/**
 * A new divider starts with the limits of the section it cuts (docs/adr/2762-*); an existing one keeps its own. An exception
 * is not copied: whoever takes it back would leave the other half open (docs/adr/2768-*). Call before it is written.
 */
export async function newDividerInherits(tx: Tx, page: { id: string; workspaceId: string }): Promise<void> {
  const [p] = (await tx.execute(sql`
    SELECT s.head_id AS head, p.divider_before AS "on" FROM pages p LEFT JOIN page_sections s ON s.page_id = p.id WHERE p.id = ${page.id}
  `)) as unknown as { head: string | null; on: boolean }[]
  if (!p?.head || p.on) return
  await addLimits(tx, page.workspaceId, (await sectionLimits(tx, p.head)).filter((l) => !l.opens).map((l) => ({ ...l, pageId: page.id })))
}

/** The divider's limits go along when the line is moved to another page; one that is there already stays with its own too. Call before it is written. */
export async function dividerLimitsTo(tx: Exec, fromId: string, to: { id: string; workspaceId: string }): Promise<void> {
  await addLimits(tx, to.workspaceId, (await sectionLimits(tx, fromId)).map((l) => ({ ...l, pageId: to.id })))
}

/**
 * After a divider was drawn, moved (`from`) or removed: every page of the list is placed again and keeps what it had,
 * and the pages a person named take the level of where they stand now.
 */
export async function dividerChanged(tx: Tx, page: { id: string }, from: string | null, open: string[], user: AuthUser, role: WorkspaceRole): Promise<void> {
  const l = await listOf(tx, page.id)
  if (!l) return
  await settleList(tx, l)
  // only now: what the pages keep was read from these rows
  await tx.execute(sql`
    DELETE FROM page_role_access a USING pages p
     WHERE a.slot = 'section' AND p.id = a.page_id AND NOT p.divider_before AND p.id = ANY(${uuids(from ? [page.id, from] : [page.id])}::uuid[])
  `)
  if (!open.length) return
  const here = new Set((await siblingsOf(tx, l)).map((p) => p.id))
  await followNewPlace(tx, [...new Set(open)].filter((id) => here.has(id)), user, role)
}

/**
 * Pages just made stand under a divider like the others. One a connection made must not vanish from it: in a list whose
 * last section is hidden from AI it would. It goes to the end of the last part that is open to it instead; when there is
 * none, nothing is made (docs/adr/2762-*). Call once inside the creating transaction, with the pages of one list.
 */
export async function settleCreated(tx: Exec, made: string | string[]): Promise<void> {
  const ids = typeof made === 'string' ? [made] : made
  if (!ids.length) return
  await placed(tx, ids, 'made')
  if (!isAiRequest()) return
  const lost = async () => {
    const rules = await readAiRules(tx, ids)
    return ids.filter((id) => rules.get(id)?.level === 'none')
  }
  const gone = await lost()
  if (!gone.length) return
  const l = (await listOf(tx, gone[0]))!
  if ((await sortOf(tx, l)) === 'manual') {
    const dividers = (await siblingsOf(tx, l, [])).filter((p) => p.dividerBefore)
    const hides = new Set<string>()
    for (const id of await limitedHeads(tx, l)) if (foldLimits(await sectionLimits(tx, id)).level === 'none') hides.add(id)
    // the first divider of the hidden run at the end: the new pages go right before it
    let next = dividers.length
    while (next > 0 && hides.has(dividers[next - 1].id)) next--
    const cut = dividers[next]
    if (cut) {
      const list = (await siblingsOf(tx, l)).filter((p) => !gone.includes(p.id))
      const prev = list[list.findIndex((p) => p.id === cut.id) - 1]
      const first = prev && prev.pinned === cut.pinned ? prev.sortOrder : cut.sortOrder - 1000 * (gone.length + 1)
      const step = (cut.sortOrder - first) / (gone.length + 1)
      await tx.execute(sql`
        UPDATE pages SET sort_order = x.at FROM unnest(${uuids(gone)}::uuid[], ${`{${gone.map((_, i) => first + step * (i + 1)).join(',')}}`}::float8[]) AS x(id, at) WHERE pages.id = x.id
      `)
      await placed(tx, gone, 'made')
    }
  }
  if ((await lost()).length) {
    throw new AppError(403, 'AI_ACCESS_LIMITED', 'Not created: AI connections cannot add pages at this place. Pass a parentId of a page you can see')
  }
}

/**
 * What a page takes along to another place (docs/adr/2768-*): an exception stays behind, and what it was made to comes with
 * its level, unless it opened everything (twin of `leaving` in inkling_access_above).
 */
function leaving(nodes: Map<string, AiNode>): Map<string, AiNode> {
  const stay = (l: AiLimit) => (l.opens && l.level !== 'edit' ? { ...l, opens: false } : l)
  return new Map([...nodes].map(([id, n]) => [id, { ...n, own: n.own.map(stay), section: n.section.map(stay) }]))
}

/**
 * Copies of pages (`ids`: original → copy, `rootId` the copied root) get the limits of their originals, and the root
 * what limited the original from above too: a copy is never open to more, and an exception stays where it was made. What the copy's own place says already is not repeated.
 */
export async function copyAiAccess(tx: Exec, ids: Map<string, string>, rootId: string): Promise<void> {
  const root = ids.get(rootId)
  if (!root) return
  const nodes = await loadAiNodes(tx, [...ids.keys(), root])
  if (![...nodes.values()].some((n) => n.own.length || n.section.length)) return
  const [w] = (await tx.execute(sql`SELECT workspace_id AS ws FROM pages WHERE id = ${rootId}`)) as unknown as { ws: string }[]
  const add: AiLimit[] = []
  const from = leaving(nodes)
  for (const [id, to] of ids) {
    const n = from.get(id)
    if (!n || id === rootId) continue
    const alone = n.own.some((l) => l.opens)
    // dividers are not copied: what the section gave stays on the page
    for (const l of [...n.own, ...(alone ? [] : n.section)]) {
      add.push({ ...l, pageId: to, opens: false, ...(l.slot === 'section' ? { slot: 'page' as const, layer: 'kept' as const } : {}) })
    }
  }
  const there = ruleAt(nodes, root).limits
  for (const l of ruleAt(from, rootId).limits) {
    if (l.pageId === rootId && l.slot === 'page') add.push({ ...l, pageId: root, opens: false })
    else if (!there.some((t) => t.setBy === l.setBy && within(t, l))) add.push({ ...l, pageId: root, slot: 'page', layer: 'kept', opens: false })
  }
  await addLimits(tx, w.ws, add)
  if (isAiRequest() && (await readAiRules(tx, [root])).get(root)?.level === 'none') {
    throw new AppError(403, 'AI_ACCESS_LIMITED', 'Not copied: AI connections would not see the copy at this place')
  }
}

// ---------------------------------------------------------------------------
// planning a change
// ---------------------------------------------------------------------------

/**
 * May this person take away a limit that `setBy` set? Its author, and owners and admins of the workspace (docs/adr/2768-*).
 * Being the page's owner or having it as a private page gives no right to it: a member can bring about both. An exception
 * to a limit, also to one's own, is made by owners and admins only.
 */
const mayTake = (role: WorkspaceRole | null, userId: string, setBy: string): boolean => isManagerRole(role) || setBy === userId

interface Plan {
  page: AiAccessPage
  wish: AiAccessWish
  before: AiRule
  after: AiRule
  remove: AiLimit[]
  add: AiLimit | null
  /** a connection wants more than it has: a person decides */
  asks: boolean
  /** the change makes an exception to what is above */
  exception: boolean
  /** what keeps this person from it */
  refused: 'rights' | 'exception' | 'above' | null
  /** pages it is about whose rule changes */
  changed: string[]
  /** those that allow something they did not, and were hidden before (`opened`) or not (`more`) */
  opened: string[]
  more: string[]
  widens: boolean
}

/** What a section allows, for a page in it with nothing of its own. */
function sectionRule(nodes: Map<string, AiNode>, page: AiAccessPage, section: AiLimit[]): AiRuleAt {
  const probe = new Map(nodes)
  probe.set('section', { id: 'section', parentId: page.parentId, headId: page.id, own: [], section })
  return ruleAt(probe, 'section')
}

/**
 * Which rows `wish` adds and takes away. For a person: the level becomes exactly the one chosen, by dropping the
 * limits that forbid it (each needs the right to) and, where a page above allows less, by an exception. For a connection
 * (`ai`): a limit is added when it takes something away, and never dropped; anything else is a request.
 */
async function plan(exec: Exec, pageId: string, user: { id: string }, role: WorkspaceRole | null, wish: AiAccessWish, ai: boolean): Promise<Plan> {
  const page = await loadPage(exec, pageId, user.id)
  const onSection = wish.target === 'section'
  if (onSection && !page.dividerBefore) throw badRequest('This page has no divider above it, so it starts no section')
  const members = onSection ? sectionOf(await siblingsOf(exec, page), pageId).map((m) => m.id) : [pageId]
  const nodes = await loadAiNodes(exec, members.length ? members : [pageId])
  const node = nodes.get(pageId)!
  const rows = onSection ? await sectionLimits(exec, pageId) : node.own
  const ruleWith = (list: AiLimit[]): AiRuleAt => {
    if (onSection) return sectionRule(nodes, page, list)
    const probe = new Map(nodes)
    probe.set(pageId, { ...node, own: list })
    return ruleAt(probe, pageId)
  }
  const before = ruleWith(rows)
  const want: AiRule | null = wish.level ? { level: wish.level, format: wish.format, headings: wish.headings } : null
  const mine = (l: AiLimit) => l.setBy === user.id && l.layer === (ai ? 'ai' : 'person')
  const takes = (l: AiLimit) => mayTake(role, user.id, l.setBy)
  let remove: AiLimit[] = []
  let add: AiLimit | null = null
  let refused: Plan['refused'] = null
  let exception = false

  if (ai) {
    const next = want ?? ruleOf(ruleWith([]))
    if (want && !sameAiRule(want, before) && within(want, before)) {
      remove = rows.filter(mine)
      add = { ...want, pageId, slot: wish.target, layer: 'ai', setBy: user.id, opens: false }
    } else if (!sameAiRule(next, before)) {
      // more than now: what a person would do by allowing it
      return { ...(await plan(exec, pageId, user, role, wish, false)), asks: aiRuleWidens(before, next) }
    }
  } else if (!want) {
    remove = rows.filter(takes)
    if (rows.length && !remove.length) refused = 'rights'
  } else if (!(sameAiRule(before, want) && rows.some((l) => mine(l) && sameAiRule(l, want)))) {
    // a level somebody else set is stored for this person too: the other one cannot lift it alone then
    const forbids = rows.filter((l) => !within(want, l))
    if (forbids.some((l) => !takes(l))) refused = 'rights'
    remove = rows.filter((l) => forbids.includes(l) || mine(l))
    const rest = rows.filter((l) => !remove.includes(l))
    const row: AiLimit = { ...want, pageId, slot: wish.target, layer: 'person', setBy: user.id, opens: false }
    if (want.level !== 'edit') add = row
    const got = ruleWith(add ? [...rest, add] : rest)
    if (!refused && !sameAiRule(got, want)) {
      // a page above (or the section) allows less
      if (sameAiRule(ruleWith([...rest, { ...row, opens: true }]), want)) {
        exception = true
        add = { ...row, opens: true }
        // someone who made one as an admin may still make it narrower
        if (!isManagerRole(role) && !(rows.some((l) => mine(l) && l.opens) && within(want, before))) refused = 'exception'
      } else refused = 'above'
    }
  }

  const list = [...rows.filter((l) => !remove.includes(l)), ...(add ? [add] : [])]
  const after = ruleWith(list)
  const next = new Map(nodes)
  if (onSection) for (const id of members) next.set(id, { ...nodes.get(id)!, headId: pageId, section: list })
  else next.set(pageId, { ...node, own: list })
  const [memoWas, memoNow] = [new Map<string, AiLimit[]>(), new Map<string, AiLimit[]>()]
  const out: Plan = { page, wish, before: ruleOf(before), after: ruleOf(after), remove, add, asks: false, exception, refused, changed: [], opened: [], more: [], widens: aiRuleWidens(before, after) }
  for (const id of members) {
    const [was, now] = [ruleAt(nodes, id, memoWas), ruleAt(next, id, memoNow)]
    if (sameAiRule(was, now)) continue
    out.changed.push(id)
    if (!aiRuleWidens(was, now)) continue
    out.widens = true
    if (was.level === 'none') out.opened.push(id)
    else out.more.push(id)
  }
  return out
}

const refusal = (p: Plan): AppError =>
  p.refused === 'above'
    ? new AppError(409, 'AI_ACCESS_ABOVE', 'A page above this one is hidden from AI, and everything under it stays hidden. Change that page first')
    : forbidden(
        p.refused === 'exception'
          ? 'Only a workspace owner or admin can open a page to AI further than its place allows'
          : 'Only the person who set this, or a workspace owner or admin can open it to AI again',
      )

/** Titles for a question; one that repeats says which page it is under. */
async function titlesOf(exec: Exec, ids: string[], userId: string): Promise<{ total: number; titles: string[]; ids: string[] }> {
  if (!ids.length) return { total: 0, titles: [], ids: [] }
  const rows = (await exec.execute(sql`
    SELECT pages.id, pages.title, pages.parent_id AS "parentId" FROM pages WHERE pages.id = ANY(${uuids(ids)}::uuid[]) AND pages.deleted_at IS NULL AND ${visibleTo(userId)}
     ORDER BY pages.title, pages.id
  `)) as unknown as { id: string; title: string; parentId: string | null }[]
  const shown = rows.slice(0, 20)
  const seen = new Map<string, number>()
  for (const r of rows) seen.set(r.title, (seen.get(r.title) ?? 0) + 1)
  const above = new Map((await loadPages(exec, shown.flatMap((r) => (r.parentId && seen.get(r.title)! > 1 ? [r.parentId] : [])), userId)).map((p) => [p.id, p.title]))
  const titles = shown.map((r) => (seen.get(r.title)! > 1 && r.parentId && above.get(r.parentId) ? `${r.title} (${above.get(r.parentId)})` : r.title))
  return { total: rows.length, titles, ids: rows.map((r) => r.id) }
}

/** `roots` with everything under them that nothing of its own hides. */
async function shownUnder(exec: Exec, workspaceId: string, roots: string[]): Promise<string[]> {
  if (!roots.length) return []
  const rows = (await exec.execute(sql`
    WITH RECURSIVE t(id) AS (
        SELECT unnest(${uuids(roots)}::uuid[])
      UNION
        SELECT c.id FROM t JOIN pages c ON c.parent_id = t.id
         WHERE c.deleted_at IS NULL AND c.id NOT IN (${hiddenRootsSql(sql`(${workspaceId}::uuid)`)})
    ) SELECT id FROM t
  `)) as unknown as { id: string }[]
  return rows.map((r) => r.id)
}

/** What a plan opens, in words for a person and as a stamp of exactly that. */
async function describe(exec: Exec, p: Plan, userId: string): Promise<AiSetPreviewDTO> {
  const { ids, ...opens } = await titlesOf(exec, await shownUnder(exec, p.page.workspaceId, p.opened), userId)
  // pages it saw already: with everything under them that has no limit of its own
  const under = p.more.length
    ? ((await exec.execute(sql`
        WITH RECURSIVE t(id) AS (
            SELECT unnest(${uuids(p.more)}::uuid[])
          UNION
            SELECT c.id FROM t JOIN pages c ON c.parent_id = t.id
             WHERE c.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM page_role_access o WHERE o.page_id = c.id AND o.role = 'ai' AND o.slot = 'page')
               AND NOT EXISTS (SELECT 1 FROM page_sections s WHERE s.page_id = c.id)
        ) SELECT id FROM t
      `)) as unknown as { id: string }[]).map((r) => r.id)
    : []
  const more = await titlesOf(exec, under, userId)
  const stamp = createHash('sha256')
    .update(JSON.stringify([p.wish.target, p.before, p.after, p.exception, [...ids].sort(), [...more.ids].sort()]))
    .digest('base64url')
    .slice(0, 24)
  return { widens: p.widens, allowed: !p.refused, opens, more: more.total, moreTitles: more.titles, exception: p.exception, stamp }
}

/** What the change would open to AI, for the dialog to say before it is made. Nothing is written and nothing is locked. */
export async function previewSet(page: { id: string; workspaceId: string }, user: { id: string }, role: WorkspaceRole | null, wish: AiAccessWish): Promise<AiSetPreviewDTO> {
  await assertCan(db, page.id, { userId: user.id, role, agent: false }, { person: true })
  const p = await plan(db, page.id, user, role, wish, false)
  if (p.refused === 'above') throw refusal(p)
  return describe(db, p, user.id)
}

// ---------------------------------------------------------------------------
// reading
// ---------------------------------------------------------------------------

async function canEditAsPerson(exec: Exec, pageId: string, userId: string, role: WorkspaceRole | null): Promise<boolean> {
  try {
    await assertCan(exec, pageId, { userId, role, agent: false }, { person: true })
    return true
  } catch (err) {
    if (err instanceof AppError) return false
    throw err
  }
}

export async function pageAiAccess(exec: Exec, pageId: string, user: { id: string }, role: WorkspaceRole | null): Promise<PageAiAccessDTO> {
  const p = await loadPage(exec, pageId, user.id)
  const nodes = await loadAiNodes(exec, [pageId])
  const rule = ruleAt(nodes, pageId)
  const section = p.dividerBefore ? await sectionLimits(exec, pageId) : []
  let from: PageAiAccessDTO['from'] = null
  if (rule.source) {
    const [seen] = rule.source === pageId ? [p] : await loadPages(exec, [rule.source], user.id)
    const bySection = nodes.get(pageId)?.headId === rule.source && rule.limits.find((l) => l.pageId === rule.source)?.slot === 'section'
    // a head the person does not see (a limit of its own) is not named, by its id neither
    const id = seen ? { id: rule.source } : {}
    from = bySection ? { ...id, title: seen?.dividerLabel ?? '', section: true } : { ...id, title: seen?.title ?? '' }
  }
  const edits = await canEditAsPerson(exec, pageId, user.id, role)
  const own = nodes.get(pageId)?.own ?? []
  /** What the caller can open it to: an admin anything but what is under a hidden page, a member up to the limits that are not theirs to lift. */
  const widest = (rows: AiLimit[], at: (list: AiLimit[]) => AiRuleAt): PageAiAccessDTO['can']['page'] => {
    const left = at(rows.filter((l) => !mayTake(role, user.id, l.setBy)))
    const opened = rows.some((l) => l.opens && l.setBy === user.id) // as an admin once: up to what they opened
    const max = left.level === 'none' ? left : isManagerRole(role) ? AI_RULE_DEFAULT : opened ? at(rows) : left
    return {
      max: edits ? ruleOf(max) : ruleOf(at(rows)),
      byOthers: left.limits.some((l) => l.setBy !== user.id),
      lift: edits && rows.some((l) => mayTake(role, user.id, l.setBy)),
      // set by others only, and one of them could lift it alone
      take: edits && isManagerRole(role) && rows.some((l) => l.level !== 'edit') && !rows.some((l) => l.setBy === user.id),
    }
  }
  return {
    pageId,
    effective: ruleOf(rule),
    from,
    own: rowDto(pageId, 'page', own),
    section: rowDto(pageId, 'section', section),
    sectionEffective: p.dividerBefore ? ruleOf(sectionRule(nodes, p, section)) : null,
    can: {
      narrow: edits,
      page: widest(own, (list) => ruleAt(new Map(nodes).set(pageId, { ...nodes.get(pageId)!, own: list }), pageId)),
      section: p.dividerBefore ? widest(section, (list) => sectionRule(nodes, p, list)) : null,
    },
  }
}

/** What limits each page of a workspace at its own place, on pages the caller sees (the sidebar's marks, list_pages). */
export async function workspaceAiAccess(workspaceId: string, userId: string): Promise<AiAccessRowDTO[]> {
  const rows = (await db.execute(sql`
    SELECT a.page_id AS "pageId", a.slot, a.layer, a.set_by AS "setBy", a.level, a.format, a.headings, a.opens FROM page_role_access a
     WHERE a.workspace_id = ${workspaceId} AND a.role = 'ai' ORDER BY a.page_id, a.slot
  `)) as unknown as AiLimit[]
  if (!rows.length) return []
  const own = new Map<string, AiLimit[]>()
  const sections = new Map<string, AiLimit[]>()
  for (const r of rows) {
    const to = r.slot === 'page' ? own : sections
    const list = to.get(r.pageId)
    if (list) list.push(r)
    else to.set(r.pageId, [r])
  }
  const list = (await db.execute(sql`
    SELECT pages.id, s.head_id AS "headId", pages.divider_before AS "dividerBefore" FROM pages LEFT JOIN page_sections s ON s.page_id = pages.id
     WHERE pages.workspace_id = ${workspaceId} AND pages.deleted_at IS NULL AND ${visibleTo(userId)}
       AND (s.head_id IS NOT NULL OR pages.id = ANY(${uuids([...new Set([...own.keys(), ...sections.keys()])])}::uuid[]))
     ORDER BY pages.id
  `)) as unknown as { id: string; headId: string | null; dividerBefore: boolean }[]
  const out: AiAccessRowDTO[] = []
  for (const p of list) {
    const mine = own.get(p.id) ?? []
    const under = mine.some((l) => l.opens) ? [] : ((p.headId && sections.get(p.headId)) || [])
    const dto = rowDto(p.id, 'page', [...mine, ...under], !mine.length)
    if (dto) out.push(dto)
    const section = p.dividerBefore ? rowDto(p.id, 'section', sections.get(p.id) ?? []) : null
    if (section) out.push(section)
  }
  return out
}

// ---------------------------------------------------------------------------
// changing
// ---------------------------------------------------------------------------

const said = (target: Target, r: { level: AiLevel | null; format: string }) => ({ target, level: r.level ?? 'inherit', ...(r.format !== 'free' ? { format: r.format } : {}) })

/** Writes a plan. The caller holds the tree lock and the write gate since before it was made. */
async function write(tx: Tx, p: Plan, user: AuthUser): Promise<void> {
  await dropLimits(tx, p.remove)
  if (p.add) await addLimits(tx, p.page.workspaceId, [p.add])
  if (p.wish.target === 'section') {
    if ((await sectionLimits(tx, p.page.id)).length) await settleSection(tx, p.page)
    // a person opened the section: nothing is kept
    else await tx.execute(sql`DELETE FROM page_sections WHERE head_id = ${p.page.id}`)
  }
  await tx.execute(sql`UPDATE ai_access_requests SET status = 'superseded', decided_at = now() WHERE page_id = ${p.page.id} AND slot = ${p.wish.target} AND status = 'open'`)
  if (!p.changed.length && !p.remove.length && !p.add) return
  await recordAudit(tx, {
    workspaceId: p.page.workspaceId,
    actor: user,
    action: 'page.ai_access',
    target: { type: 'page', id: p.page.id, label: p.page.title || 'Untitled' },
    before: said(p.wish.target, p.before),
    after: { ...said(p.wish.target, p.wish), ...(p.exception ? { exception: true } : {}), ...(p.wish.target === 'section' ? { pages: p.changed.length } : {}) },
  })
}

const changedMeanwhile = () => new AppError(409, 'AI_ACCESS_CHANGED', 'The AI access here changed meanwhile, and this would open something else to it now. Look at it again')

/** How long a refused request keeps the next one for the same place away. */
const REFUSED_FOR = '24 hours'

/**
 * PUT /pages/:id/ai-access. The caller checked membership (which refuses a suggest-only connection,
 * docs/adr/2040-*). A person's change applies, with the right to take away what forbids it. A connection's change
 * applies when it only takes away; else nothing changes and a request waits for a person.
 */
export async function setAiAccess(
  page: { id: string; workspaceId: string },
  user: AuthUser,
  wish: AiAccessWish,
  opts: { narrowOnly?: boolean; seen?: string } = {},
): Promise<SetAiAccessResult> {
  const ai = isAiRequest()
  const done = await writeTx(async (tx) => {
    await lockTree(tx, page.workspaceId)
    await bumpAcl(tx, page.workspaceId)
    const role = await memberRoleTx(tx, page.workspaceId, user.id)
    if (!role) throw forbidden()
    const person = { userId: user.id, role, agent: false }
    // the person's own right first: a connection never gets past what its person may do
    await assertCan(tx, page.id, person, { person: true })
    // then the lock's rule for agents. The page's AI level does not count: a connection that may only read here
    // may still give up reading (docs/adr/2763-*).
    const refused = ai ? await assertCan(tx, page.id, actorFor(user.id, role), { person: true }).then(() => null, (e: unknown) => e) : null
    const p = await plan(tx, page.id, user, role, wish, ai)
    if (p.asks) {
      const [no] = (await tx.execute(sql`
        SELECT 1 AS one FROM ai_access_requests WHERE page_id = ${page.id} AND slot = ${wish.target} AND status = 'rejected' AND requested_by = ${user.id}
           AND decided_at > now() - ${REFUSED_FOR}::interval LIMIT 1
      `)) as unknown as unknown[]
      if (no) throw new AppError(403, 'AI_REQUEST_REFUSED', 'A person has just refused more AI access here. Do not ask again today; they can change it in the web app')
      await tx.execute(sql`UPDATE ai_access_requests SET status = 'superseded', decided_at = now() WHERE page_id = ${page.id} AND slot = ${wish.target} AND status = 'open'`)
      const [r] = (await tx.execute(sql`
        INSERT INTO ai_access_requests (workspace_id, page_id, slot, level, format, headings, requested_by, via)
        VALUES (${page.workspaceId}, ${page.id}, ${wish.target}, ${wish.level}, ${wish.format}, ${wish.headings ? sql`${JSON.stringify(wish.headings)}::jsonb` : sql`NULL`}, ${user.id}, ${user.via ? user.via.slice(0, 100) : null})
        RETURNING id
      `)) as unknown as { id: string }[]
      await recordAudit(tx, {
        workspaceId: page.workspaceId, actor: user, action: 'page.ai_access_requested',
        target: { type: 'page', id: page.id, label: p.page.title || 'Untitled' }, after: said(wish.target, wish),
      })
      return { role, request: r.id, changed: [] as string[] }
    }
    if (refused) throw refused
    if (p.widens) {
      if (opts.narrowOnly) throw changedMeanwhile()
      if (p.refused) throw refusal(p)
      if (opts.seen !== undefined && (await describe(tx, p, user.id)).stamp !== opts.seen) throw changedMeanwhile()
    }
    if (p.refused) throw refusal(p)
    await assertAllEditable(tx, p.changed.filter((id) => id !== page.id), person, { person: true })
    await write(tx, p, user)
    return { role, request: null, changed: p.changed }
  })
  if (done.request) {
    const [dto] = await openRequests(page.workspaceId, user, done.role, done.request)
    return { status: 'requested', request: dto }
  }
  bumpTreeEpoch(page.workspaceId) // the sidebar's marks; not an edit of the page (docs/adr/2782-*)
  // hidden by this very change: the connection gets the bare result, not an error
  const access: PageAiAccessDTO = await pageAiAccess(db, page.id, user, done.role).catch((err: unknown) => {
    if (!(err instanceof AppError) || err.status !== 404) throw err
    const none: AiRule = { level: 'none', format: 'free', headings: null }
    return { pageId: page.id, effective: none, from: null, own: null, section: null, sectionEffective: null, can: { narrow: false, page: { max: none, byOthers: false, lift: false, take: false }, section: null } }
  })
  return { status: 'applied' as const, access, changed: done.changed }
}

/** The titles above a page, outermost first, as far as this person sees them. */
async function placeOf(exec: Exec, nodes: Map<string, AiNode>, pageId: string, userId: string): Promise<string[]> {
  const chain: string[] = []
  for (let cur = nodes.get(pageId)?.parentId; cur && chain.length < 64; cur = nodes.get(cur)?.parentId) chain.unshift(cur)
  const titles = new Map((await loadPages(exec, chain, userId)).map((p) => [p.id, p.title]))
  return chain.filter((id) => titles.has(id)).map((id) => titles.get(id)!)
}

/** Open requests of a workspace on pages the caller sees (or the one with `id`), each with what allowing it would open now. */
export async function openRequests(workspaceId: string, user: { id: string }, role: WorkspaceRole, id?: string): Promise<AiAccessRequestDTO[]> {
  const rows = (await db.execute(sql`
    SELECT r.id, r.page_id AS "pageId", pages.title, r.slot, r.level, r.format, r.headings, r.via, r.created_at AS "createdAt",
           r.requested_by AS "byId", u.name AS "byName"
      FROM ai_access_requests r JOIN pages ON pages.id = r.page_id LEFT JOIN users u ON u.id = r.requested_by
     WHERE r.workspace_id = ${workspaceId} AND r.status = 'open' AND pages.deleted_at IS NULL AND ${visibleTo(user.id)}
       ${id ? sql`AND r.id = ${id}` : sql``}
     ORDER BY r.created_at, r.id LIMIT 200
  `)) as unknown as (Omit<AiRule, 'level'> & { id: string; pageId: string; title: string; slot: Target; via: string | null; createdAt: string | Date; byId: string | null; byName: string | null; level: AiLevel | null })[]
  const nodes = await loadAiNodes(db, rows.map((r) => r.pageId))
  const out: AiAccessRequestDTO[] = []
  for (const r of rows) {
    let canDecide = false
    let would: AiSetPreviewDTO | null = null
    if (!isAiRequest() && (await canEditAsPerson(db, r.pageId, user.id, role))) {
      const p = await plan(db, r.pageId, user, role, { target: r.slot, level: r.level, format: r.format, headings: r.headings ?? null }, false).catch((err: unknown) => {
        if (err instanceof AppError) return null // the divider is gone meanwhile
        throw err
      })
      canDecide = !!p && (!p.refused || p.refused === 'above')
      if (p && canDecide) would = await describe(db, p, user.id)
    }
    out.push({
      id: r.id, pageId: r.pageId, title: r.title, target: r.slot, level: r.level, format: r.format, headings: r.headings ?? null,
      now: ruleOf(ruleAt(nodes, r.pageId)), requestedBy: r.byId ? { id: r.byId, name: r.byName ?? '' } : null, via: r.via, createdAt: new Date(r.createdAt).toISOString(),
      canDecide, place: await placeOf(db, nodes, r.pageId, user.id), would,
    })
  }
  return out
}

/** A person answers a request. Accepting applies it now, with that person's own rights, and opens what they were shown (`seen`) or nothing. */
export async function decideRequest(id: string, user: AuthUser, accept: boolean, seen?: string): Promise<void> {
  if (isAiRequest()) throw forbidden('Only a person can answer this, in the web app')
  const [found] = (await db.execute(sql`SELECT workspace_id AS ws, page_id AS "pageId" FROM ai_access_requests WHERE id = ${id}`)) as unknown as { ws: string; pageId: string }[]
  if (!found) throw notFound()
  await writeTx(async (tx) => {
    await lockTree(tx, found.ws)
    await bumpAcl(tx, found.ws)
    const page = await loadPage(tx, found.pageId, user.id)
    const role = await memberRoleTx(tx, found.ws, user.id)
    if (!role) throw forbidden()
    const person = { userId: user.id, role, agent: false }
    await assertCan(tx, page.id, person, { person: true })
    const [r] = (await tx.execute(sql`
      SELECT slot, level, format, headings FROM ai_access_requests WHERE id = ${id} AND status = 'open' FOR UPDATE
    `)) as unknown as { slot: Target; level: AiLevel | null; format: AiRule['format']; headings: AiHeading[] | null }[]
    if (!r) throw new AppError(409, 'AI_REQUEST_DECIDED', 'This request was already answered or replaced')
    const wish: AiAccessWish = { target: r.slot, level: r.level, format: r.format, headings: r.headings ?? null }
    // the divider it was about may be gone: then it can only be refused
    const p = await plan(tx, page.id, user, role, wish, false).catch((err: unknown) => {
      if (!accept && err instanceof AppError && err.status === 400) return null
      throw err
    })
    if (p?.refused && p.refused !== 'above') throw refusal(p)
    await tx.execute(sql`UPDATE ai_access_requests SET status = ${accept ? 'accepted' : 'rejected'}, decided_by = ${user.id}, decided_at = now() WHERE id = ${id}`)
    if (accept && p) {
      if (p.refused) throw refusal(p)
      if ((await describe(tx, p, user.id)).stamp !== seen) throw changedMeanwhile()
      await assertAllEditable(tx, p.changed.filter((x) => x !== page.id), person, { person: true })
      await write(tx, p, user)
    }
    await recordAudit(tx, {
      workspaceId: found.ws, actor: user, action: 'page.ai_access_decided',
      target: { type: 'page', id: page.id, label: page.title || 'Untitled' }, after: { accepted: accept, ...said(wish.target, wish) },
    })
  })
  bumpTreeEpoch(found.ws)
}

// ---------------------------------------------------------------------------
// moves a person confirms
// ---------------------------------------------------------------------------

/**
 * Drops what the pages kept from places they left, so that they take the level of where they stand. Throws unless
 * `user` may edit each page and take each limit away. Call after the move, in its transaction.
 */
export async function followNewPlace(tx: Tx, ids: string[], user: AuthUser, role: WorkspaceRole | null): Promise<void> {
  const nodes = await loadAiNodes(tx, ids)
  const kept = ids.filter((id) => nodes.get(id)?.own.some((l) => l.layer === 'kept'))
  if (!kept.length) return
  const drop: AiLimit[] = []
  for (const page of await loadPages(tx, kept, user.id)) {
    const n = nodes.get(page.id)!
    const mine = n.own.filter((l) => l.layer === 'kept')
    const was = ruleAt(nodes, page.id)
    const now = ruleAt(new Map(nodes).set(page.id, { ...n, own: n.own.filter((l) => l.layer !== 'kept') }), page.id)
    if (!aiRuleWidens(was, now)) continue
    if (mine.some((l) => !mayTake(role, user.id, l.setBy))) {
      throw forbidden('Only the person who set this, or a workspace owner or admin can open it to AI again')
    }
    drop.push(...mine)
    await recordAudit(tx, {
      workspaceId: page.workspaceId,
      actor: user,
      action: 'page.ai_access',
      target: { type: 'page', id: page.id, label: page.title || 'Untitled' },
      before: said('page', was),
      after: said('page', now),
    })
  }
  await assertAllEditable(tx, [...new Set(drop.map((l) => l.pageId))], { userId: user.id, role, agent: false }, { person: true })
  await dropLimits(tx, drop)
}

/** What moving the page would open to AI if it took the level of its new place. Nothing is written and nothing is locked. */
export async function previewMove(page: { id: string; workspaceId: string }, user: { id: string }, role: WorkspaceRole | null, to: { parentId: string | null; sortOrder?: number }): Promise<AiMovePreviewDTO> {
  const p = await loadPage(db, page.id, user.id)
  const nodes = await loadAiNodes(db, [page.id, ...(to.parentId ? [to.parentId] : [])])
  const node = nodes.get(page.id)!
  const stays = p.parentId === to.parentId
  const l: ListKey = { workspaceId: page.workspaceId, parentId: to.parentId, scope: p.scope, createdBy: p.createdBy }
  const heads = await limitedHeads(db, l)
  let head: string | null = null
  if (heads.size) {
    const list = stays ? await siblingsOf(db, l, [p.id]) : [...(await siblingsOf(db, l, [])), ...(await siblingsOf(db, p, [p.id])).filter((x) => x.id === p.id)]
    const me = list.find((x) => x.id === p.id)!
    if (to.sortOrder !== undefined) me.sortOrder = to.sortOrder
    const mode = await sortOf(db, l)
    list.sort((a, b) => compareSiblings(a, b, mode))
    head = headsOf(list).get(p.id) ?? null
  }
  const own = node.own.filter((x) => x.layer !== 'kept' && !(x.opens && !stays && x.level === 'edit')).map((x) => (stays ? x : { ...x, opens: false }))
  // its own divider comes along with its limits, without an exception to the place it leaves (docs/adr/2768-*)
  if (p.dividerBefore) head = p.id
  let section = head && (p.dividerBefore || heads.has(head)) ? await sectionLimits(db, head) : []
  if (p.dividerBefore && !stays) section = section.filter((x) => !(x.opens && x.level === 'edit')).map((x) => ({ ...x, opens: false }))
  const next = new Map(nodes).set(p.id, { ...node, parentId: to.parentId, headId: head, own, section })
  const [now, there] = [ruleAt(nodes, p.id), ruleAt(next, p.id)]
  const { ids: _ids, ...opens } = await titlesOf(db, now.level === 'none' && there.level !== 'none' ? await shownUnder(db, page.workspaceId, [p.id]) : [], user.id)
  // what the page would leave behind: each needs the right, or there is nothing to ask this person
  const allowed = (stays ? now : ruleAt(leaving(nodes), p.id)).limits.every((x) => within(there, x) || mayTake(role, user.id, x.setBy)) && (await canEditAsPerson(db, p.id, user.id, role))
  return { widens: aiRuleWidens(now, there), allowed, now: ruleOf(now), there: ruleOf(there), opens }
}
