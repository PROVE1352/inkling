/**
 * What a page guest gets with a collection (docs/adr/2146-*). A guest cannot read the workspace's
 * member list, so the names of the people in the person, created-by and last-edited-by cells of the
 * rows they can see come with the rows: members only (a person cell never names anyone else, C-L11),
 * names only (no email, no other member). The guest's own name is among them: rows they add are theirs.
 */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { compileFormulas, HIDDEN_RELATION_TARGET, isFilterGroup, isPersonLikeType, matchesFilter } from '@inkling/shared'
import type { CollectionField, CollectionViewDTO, FilterCondition, RowTemplateDTO } from '@inkling/shared'
import { aiCacheKey } from '../aiScope'
import { db } from '../db/index'
import { pages, users } from '../db/schema'
import { findVisiblePage, visibleTo } from '../pageDto'
import { FieldConfigError, isWorkspaceMember } from '../collectionRelations'
import { definedConfig } from './servedProps'
import { limitsHideAnything } from '../pageLimits'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function guestPeopleNames(
  workspaceId: string,
  fields: CollectionField[],
  rows: { props: Record<string, unknown> }[],
  guestId: string,
): Promise<Record<string, string>> {
  const ids = new Set<string>()
  const people = fields.filter((f) => isPersonLikeType(f.type))
  for (const r of rows) {
    for (const f of people) {
      const v = r.props[f.id]
      for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && UUID_RE.test(x)) ids.add(x.toLowerCase())
    }
  }
  const out: Record<string, string> = {}
  if (!ids.size) return out
  const list = [...ids]
  for (let i = 0; i < list.length; i += 500) {
    const us = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(inArray(users.id, list.slice(i, i + 500)), or(eq(users.id, guestId), isWorkspaceMember(workspaceId))))
    for (const u of us) out[u.id] = u.name
  }
  return out
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi

/** View settings for someone some pages are hidden from: a filter value that is a hidden page's id becomes the nil uuid (docs/adr/2761-*). */
export async function viewsForAi<T extends { config: unknown }>(views: T[], userId: string, exec: Exec = db): Promise<T[]> {
  const ids = [...new Set((JSON.stringify(views.map((v) => v.config)).match(UUID) ?? []).map((x) => x.toLowerCase()))].filter((x) => x !== HIDDEN_RELATION_TARGET)
  if (!ids.length || !(await seesPart(userId, exec))) return views
  // an id that is no page at all is a field or an option
  const there = await exec.select({ id: pages.id, seen: sql<boolean>`${visibleTo(userId)}` }).from(pages).where(inArray(pages.id, ids))
  const hidden = new Set(there.filter((p) => !p.seen).map((p) => p.id))
  if (!hidden.size) return views
  return views.map((v) => ({ ...v, config: JSON.parse(JSON.stringify(v.config).replace(UUID, (x) => (hidden.has(x.toLowerCase()) ? HIDDEN_RELATION_TARGET : x))) as unknown }))
}

/** The settings such a connection sends back: a condition it was given masked is stored as it was. */
export async function restoreViewFilters<T>(stored: unknown, sent: T, userId: string, exec: Exec = db): Promise<T> {
  if (!JSON.stringify(sent).includes(HIDDEN_RELATION_TARGET) || !(await seesPart(userId, exec))) return sent
  const [shown] = await viewsForAi([{ config: stored }], userId, exec)
  // by content, whatever the order of the keys (the database has its own)
  const key = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v))
  const was = new Map<string, unknown>()
  const both = (a: unknown, b: unknown): void => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return
    if ('fieldId' in a && key(a) !== key(b)) was.set(key(b), a)
    for (const k of Object.keys(a)) both((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
  }
  both(stored, shown.config)
  const back = (x: unknown): unknown => {
    if (!x || typeof x !== 'object') return x
    const same = was.get(key(x))
    if (same) return same
    return Array.isArray(x) ? x.map(back) : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, back(v)]))
  }
  return back(sent) as T
}

/** Inside a transaction pass it: a second connection from the pool while one is held stops the server once ten do it (docs/adr/2768-*). */
type Exec = Pick<typeof db, 'select' | 'execute'>

/** Pages may be hidden from the one asking: from AI connections, or by a limit from the person (docs/adr/3012-*). */
const seesPart = async (userId: string, exec: Exec): Promise<boolean> => aiCacheKey(userId) !== '' || limitsHideAnything(exec, userId)

/**
 * Field definitions for a guest: a relation whose target collection is outside their trees names no
 * collection (the nil uuid, no pair field), so not even its id reaches them. Rollups keep their
 * relation field id; their values are computed over visible rows only.
 */
export async function redactHiddenTargets(fields: CollectionField[], userId: string, exec: Exec = db): Promise<CollectionField[]> {
  const targets = [...new Set(fields.flatMap((f) => (f.type === 'relation' && f.relation ? [f.relation.targetPageId] : [])))]
  if (!targets.length) return fields
  const seen = new Set(
    (await exec.select({ id: pages.id }).from(pages).where(and(inArray(pages.id, targets), isNull(pages.deletedAt), visibleTo(userId)))).map((r) => r.id),
  )
  return fields.map((f) =>
    f.type === 'relation' && f.relation && !seen.has(f.relation.targetPageId)
      ? { ...f, relation: { targetPageId: HIDDEN_RELATION_TARGET, ...(f.relation.subItems ? { subItems: true } : {}), ...(f.relation.comesAfter ? { comesAfter: true } : {}) } }
      : f,
  )
}

/** Field definitions for someone some pages are hidden from: the same masking (docs/adr/2761-*, 3012-*). Everyone else gets them as they are. */
export async function fieldsForAi(fields: CollectionField[], userId: string, exec: Exec = db): Promise<CollectionField[]> {
  return fields.some((f) => f.type === 'relation') && (await seesPart(userId, exec)) ? redactHiddenTargets(fields, userId, exec) : fields
}

const hiddenRelation = (name: string) => new FieldConfigError(`"${name}" links to a database you cannot see. Someone who sees it can change it`)

/**
 * The property list an AI connection sends back, with the relations it was given masked put back as they are stored.
 */
export async function restoreHiddenTargets(stored: CollectionField[], sent: CollectionField[], userId: string, exec: Exec): Promise<CollectionField[]> {
  if (!stored.some((f) => f.type === 'relation') || !(await seesPart(userId, exec))) return sent
  const shown = await redactHiddenTargets(stored, userId, exec)
  const masked = new Map(stored.filter((f, i) => shown[i] !== f).map((f) => [f.id, f]))
  if (!masked.size) return sent
  // its real id, known from before it was hidden, gets the answer of an id that does not exist
  for (const f of sent) if (f.relation && masked.get(f.id)?.relation?.targetPageId === f.relation.targetPageId) throw hiddenRelation(f.name)
  return sent.map((f) => {
    const was = masked.get(f.id)
    return was && f.type === 'relation' && f.relation?.targetPageId === HIDDEN_RELATION_TARGET ? { ...f, relation: was.relation } : f
  })
}

/**
 * A relation to a hidden database is a person's to change: a two-way one has its other half there, and the links of a
 * one-way one name rows the connection does not see, so another type or target would lose them. (A one-way
 * relation may be taken away as a whole, like any property.) Asked of the list that is about to be stored, so a relation that a person added
 * after the connection read the list is not mistaken for one it took away.
 */
export async function assertHiddenPairsStay(stored: CollectionField[], next: CollectionField[], userId: string, exec: Exec): Promise<void> {
  if (!stored.some((f) => f.type === 'relation') || !(await seesPart(userId, exec))) return
  const shown = await redactHiddenTargets(stored, userId, exec)
  const now = new Map(next.map((f) => [f.id, f]))
  stored.forEach((f, i) => {
    if (shown[i] === f || !f.relation) return
    if (!f.relation.twoWay && !now.has(f.id)) return
    const r = now.get(f.id)?.type === 'relation' ? now.get(f.id)!.relation : undefined
    if (!!r?.twoWay === !!f.relation.twoWay && r && r.targetPageId === f.relation.targetPageId && r.pairFieldId === f.relation.pairFieldId) return
    throw hiddenRelation(f.name)
  })
}

/** A condition that picks the same of the `values` a guest sees and says no more than they do. */
function standIn(f: CollectionField, c: FilterCondition, values: unknown[]): FilterCondition {
  const nothing = { ...c, value: HIDDEN_RELATION_TARGET }
  if (c.op !== 'gt' && c.op !== 'lt') {
    return values.some((v) => matchesFilter(f, v, c.op === 'ne' ? 'eq' : c.op, c.value)) ? c : nothing
  }
  const misses = values.filter((v) => !matchesFilter(f, v, c.op, c.value))
  if (misses.length === values.length) return nothing
  if (!misses.length) return { fieldId: c.fieldId, op: 'notEmpty', ...(c.not ? { not: true } : {}) }
  // the last value on the other side of the line
  const edge = misses.reduce((a, b) => ((c.op === 'gt' ? (b as number) > (a as number) : (b as number) < (a as number)) ? b : a))
  return { ...c, value: typeof edge === 'number' ? edge : String(edge) }
}

/**
 * Views for a guest (`fields` are the guest's own, above; `rows` theirs, none for the definition alone). A filter says
 * whom or what it looks for, also when no row has it: people and linked rows are named only where one of the guest's
 * rows holds them, and a rollup over a database they cannot open, or a formula that reads one, is compared with something
 * they see. The view shows them the same rows.
 */
export function redactViews(views: CollectionViewDTO[], fields: CollectionField[], rows: { props: Record<string, unknown> }[]): CollectionViewDTO[] {
  const byId = new Map(fields.map((f) => [f.id, f]))
  const hidden = (f: CollectionField | undefined) => f?.relation?.targetPageId === HIDDEN_RELATION_TARGET
  const held = new Map<string, Set<unknown>>()
  const holds = (id: string, value: unknown) => {
    if (!held.has(id)) held.set(id, new Set(rows.flatMap((r) => r.props[id] ?? [])))
    return held.get(id)!.has(value)
  }
  const shut = (f: CollectionField | undefined) => f?.type === 'rollup' && (!byId.has(f.rollup?.relationFieldId ?? '') || hidden(byId.get(f.rollup!.relationFieldId)))
  let through: Set<string> | null = null
  /** Rollups over a hidden database, and the formulas that read one, also through another formula. */
  const veiled = (f: CollectionField) => {
    if (f.type !== 'formula') return shut(f)
    if (!through) {
      through = new Set()
      // dependencies come first; a formula with an error may not have named all it reads
      for (const c of compileFormulas(fields).list) if (c.error || c.deps.some((d) => shut(byId.get(d)) || through!.has(d))) through.add(c.fieldId)
    }
    return through.has(f.id)
  }
  const seen = new Map<string, unknown[]>()
  const valuesOf = (id: string) => {
    if (!seen.has(id)) seen.set(id, [...new Set(rows.map((r) => r.props[id]).filter((v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)))])
    return seen.get(id)!
  }
  const plain = (c: FilterCondition): FilterCondition => {
    const f = byId.get(c.fieldId)!
    if (c.value === undefined || c.value === '') return c
    if (veiled(f)) return standIn(f, c, valuesOf(f.id))
    return (isPersonLikeType(f.type) || f.type === 'relation') && !holds(f.id, c.value) ? { ...c, value: HIDDEN_RELATION_TARGET } : c
  }
  return views.map((v) => {
    const config = definedConfig(v.config, fields)
    return {
      ...v,
      config: {
        ...config,
        ...(config.filters ? { filters: config.filters.map(plain) as typeof config.filters } : {}),
        ...(config.filter ? { filter: { ...config.filter, items: config.filter.items.map((i) => (isFilterGroup(i) ? { ...i, items: i.items.map(plain) } : plain(i))) } } : {}),
      },
    }
  })
}

/** For a guest the pages shared with them have no parent: its id is not theirs to know (in place). True when it was hidden. */
export async function hideParent(page: { parentId: string | null }, guestId: string): Promise<boolean> {
  if (!page.parentId || (await findVisiblePage(page.parentId, guestId))) return false
  page.parentId = null
  return true
}

/** A row template as a guest picks it: its values (people in them) come with the row it makes, not before. */
export const templateForGuest = (t: RowTemplateDTO): RowTemplateDTO => ({ ...t, props: {} })
