/**
 * A property's type changes and its values go with it (docs/adr/2730-*, 2731-*).
 *
 * `convertCells` runs in the transaction that stores the new property list (PUT …/collection/fields, so the
 * web, the API and update_fields alike); `checkFieldChanges` is the same plan without the writes, for the
 * properties dialog to say what will not fit before it is saved.
 *
 * Every cell is read as the text it shows and written as the new type reads that text (shared cellValues.ts,
 * the rules of the new-database screen). Where the new cell does not say the same, the old value is kept next
 * to it under `was:<field id>` with the text the new cell shows: when the type changes again and the cell still
 * shows that text, the kept value is read instead, so changing back undoes the change. A cell written since
 * then loses it (PATCH …/props, …/rows/batch). `was:` keys never leave the server (toRowDTO).
 *
 * Votes (docs/adr/2900-*) are no value of a row: they stay in their table and are back when the type is.
 * Their count is written where the new type is a number or text. Nothing becomes a vote.
 *
 * Rows the caller cannot see and rows in the trash are converted too, but are in no count, example or option.
 */
import { readAiRules } from './aiRules'
import { aiHiddenIdsSql, currentAi, isAiRequest, partialTree } from './aiScope'
import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { fieldsCheckSchema, fileItems, isReadOnlyFieldType, isTextLikeType, ROW_TEMPLATE_DATE_RE, selectOptionSchema, toCheck, toDate, toNumber, wasPropKey, xTicksIn } from '@inkling/shared'
import type { CollectionField, FieldChangesDTO, FieldType, FieldTypeChangeDTO, SelectOption } from '@inkling/shared'
import { getUser, requireUser } from './auth'
import { autoPropsSql } from './collectionQuery/autoValues'
import { idList, isWorkspaceMember } from './collectionRelations'
import { db } from './db/index'
import { collectionRowTemplates, collections, pages, users } from './db/schema'
import { assertPageEditable } from './editLock'
import { AppError } from './errors'
import { idParam, requireMembershipAcl } from './helpers'
import { requestLocale } from './i18n'
import { visibleTo } from './pageDto'
import { requireCollectionPage } from './routes/collections'
import { isPrivate } from './sight'
import { limitedApartFrom, limitsHideAnything } from './pageLimits'

type Exec = Pick<typeof db, 'select' | 'update' | 'execute'>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Ids the app gives to options: one without its option says nothing to anyone. */
const OPTION_ID_RE = /^[0-9a-f]{8}$/
const COLORS = selectOptionSchema.shape.color.options
const OPTIONS_MAX = 50
const OPTION_NAME_MAX = 60
const TEXT_MAX = 10_000
const EXAMPLES = 3
const EXAMPLE_CHARS = 60
const WRITE_BATCH = 2_000
const TICK = '✓'

const isSelect = (t: FieldType) => t === 'select' || t === 'multiSelect'

/** The value a change could not write in full: `v` of type `t` (option names, not ids), while the cell says `s`. */
interface Was {
  t: FieldType
  v: unknown
  s: string
}

interface Cell {
  id: string
  /** Live and visible to the caller. */
  seen: boolean
  value: unknown
  was: Was | null
  /** votes of the row, where the new type is votes */
  votes: number
}

/** What a cell says, before it is written as another type. */
interface Source {
  t: FieldType
  /** as `Was.v` */
  v: unknown
  text: string
  /** select, multiSelect and relation: one name per option or link */
  parts?: string[]
  /** ids of `parts` (select, multiSelect) */
  ids?: string[]
  /** The text alone does not lead back to the value (a person, links, a comma in a name): always kept. */
  keep?: boolean
  /** Names a page that not everyone who sees the database can see: never written out. */
  personal?: boolean
}

interface Names {
  people: { id: string; name: string; email: string }[]
  /** titles of linked rows the caller can see */
  titles: Map<string, string>
  /** those of them that are only the caller's to see, in a database others see too */
  personal: Set<string>
}

const plain = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : v === true ? TICK : '')

/** `named`: option names instead of ids (a kept value). */
function readCell(field: Pick<CollectionField, 'type' | 'options'>, v: unknown, names: Names, named = false): Source {
  const t = field.type
  const of = (text: string, more: Partial<Source> = {}): Source => ({ t, v, text, ...more })
  if (t === 'votes') return { t, v: undefined, text: typeof v === 'number' ? String(v) : '' } // the count; never kept
  if (v === undefined || v === null || isReadOnlyFieldType(t)) return { t, v: undefined, text: '' }
  if (isSelect(t)) {
    const parts: string[] = []
    const ids: string[] = []
    for (const x of Array.isArray(v) ? v : [v]) {
      const s = plain(x)
      const o = named ? undefined : field.options?.find((y) => y.id === s)
      // no such option: the text of a type change before this release, or the id of an option that is gone
      const name = o?.name ?? (!named && OPTION_ID_RE.test(s) ? '' : s)
      if (!name) continue
      parts.push(name)
      ids.push(o?.id ?? '')
    }
    return of(parts.join(', '), { v: parts.length ? parts : Array.isArray(v) && !v.length ? undefined : v, parts, ids, ...(t === 'multiSelect' && parts.some((x) => splitNames(x).length > 1) ? { keep: true } : {}) })
  }
  if (t === 'person') {
    if (v === 'me') return of('', { keep: true }) // a row template's default
    if (typeof v !== 'string' || !UUID_RE.test(v)) return of(plain(v), { t: 'text' })
    return of(names.people.find((p) => p.id === v.toLowerCase())?.name ?? '', { keep: true })
  }
  if (t === 'relation') {
    const links = idList(v).filter((id) => names.titles.has(id))
    const parts = links.map((id) => names.titles.get(id)!)
    return of(parts.join(', '), { parts, keep: true, personal: links.some((id) => names.personal.has(id)) })
  }
  // files keep their addresses only as a kept value: text shows the names (docs/adr/2952-*)
  if (t === 'files') {
    const items = fileItems(v)
    return items.length ? of(items.map((f) => f.name).join(', '), { v: items, keep: true }) : { t, v: undefined, text: '' }
  }
  // ids of options, people or rows under a type that shows text: left by a type change before this release
  if (Array.isArray(v)) return of(v.map(plain).filter((s) => s && !OPTION_ID_RE.test(s) && !UUID_RE.test(s)).join(', '))
  if (t === 'date' && typeof v === 'string' && ROW_TEMPLATE_DATE_RE.test(v) && !toDate(v)) return of('', { keep: true }) // "today+7"
  const fits = isTextLikeType(t) ? typeof v === 'string' : t === 'number' ? typeof v === 'number' : t === 'checkbox' ? typeof v === 'boolean' : !!toDate(plain(v))
  return of(plain(v), fits ? {} : { t: 'text', v: plain(v) })
}

/** What the new cell says, to compare with what the old one said. */
const says = (field: CollectionField, v: unknown, names: Names) => readCell(field, v, names).text

type Resolve = (name: string, id: string | undefined) => string | undefined

/** The value of `src` as `field`'s type; undefined when it does not fit. Never called for a cell that says nothing. */
function writeCell(field: CollectionField, src: Source, ctx: { names: Names; xTicks: boolean; option: Resolve }): unknown {
  const text = src.text.trim()
  if (src.t === field.type && !isSelect(src.t) && (src.t !== 'person' || src.v === 'me')) return src.v // a kept value goes back as it was
  if (src.personal) return undefined
  if (src.t === 'votes' && field.type !== 'number' && !isTextLikeType(field.type)) return undefined
  if (src.t === 'files' && field.type !== 'text') return undefined // "photo.png" is no option, address or person
  if (isTextLikeType(field.type)) return src.text.length <= TEXT_MAX ? src.text : undefined
  switch (field.type) {
    case 'number': {
      if (src.t === 'checkbox') return 1
      const n = toNumber(text)
      // 0.30000000000000004 has too many digits to be read as typed, but it is exactly this number
      return n ?? (text && String(Number(text)) === text && Number.isFinite(Number(text)) ? Number(text) : undefined)
    }
    case 'date':
      return toDate(text) ?? undefined
    case 'checkbox':
      if (src.t === 'number') return text === '1' ? true : text === '0' ? false : undefined
      return toCheck(text, ctx.xTicks) ?? undefined
    case 'select': {
      if (src.parts && src.parts.length > 1) return undefined
      return ctx.option(src.parts?.[0] ?? text, src.ids?.[0])
    }
    case 'multiSelect': {
      const whole = src.parts ? undefined : ctx.option(text, 'whole')
      if (whole) return [whole]
      const ids = (src.parts ?? splitNames(text)).map((name, i) => ctx.option(name, src.ids?.[i]))
      return ids.length && ids.every((x) => x !== undefined) ? [...new Set(ids)] : undefined
    }
    case 'person': {
      const key = (src.t === 'person' ? String(src.v) : text).toLowerCase()
      const by = (f: (p: Names['people'][number]) => string) => ctx.names.people.filter((p) => f(p).toLowerCase() === key)
      const hit = [by((p) => p.id), by((p) => p.email), by((p) => p.name)].find((x) => x.length)
      return hit?.length === 1 ? hit[0].id : undefined // two members of one name: nobody, rather than the wrong one
    }
    default:
      return undefined
  }
}

/** "a, b; c"; the comma of 1,200 stays. */
const splitNames = (s: string) => s.split(/\s*(?:;|,(?!\d{3}(?!\d)))\s*/).filter(Boolean)

/** The options `cells` need besides `have`: all of them, or the most used ones up to the limit; in row order. */
function optionsFor(field: CollectionField, srcs: { src: Source; seen: boolean }[]): SelectOption[] {
  const out = [...(field.options ?? [])]
  const known = new Set(out.map((o) => o.name))
  const uses = new Map<string, number>()
  for (const { src, seen } of srcs) {
    if (!seen || !src.text.trim() || src.personal || src.t === 'votes' || src.t === 'files') continue
    if (field.type === 'select' && src.parts && src.parts.length > 1) continue
    if (field.type === 'multiSelect' && !src.parts && known.has(src.text.trim())) continue
    const names = src.parts ?? (field.type === 'multiSelect' ? splitNames(src.text.trim()) : [src.text.trim()])
    // a cell that cannot be written whole makes no option; an option taken off the list is not put back
    if (names.some((n, i) => n.trim().length > OPTION_NAME_MAX || src.ids?.[i])) continue
    for (const n of new Set(names.map((x) => x.trim()))) if (n && !known.has(n)) uses.set(n, (uses.get(n) ?? 0) + 1)
  }
  const room = OPTIONS_MAX - out.length
  const most = uses.size > room ? new Set([...uses].sort((a, b) => b[1] - a[1]).slice(0, Math.max(0, room)).map(([n]) => n)) : null
  for (const n of uses.keys()) {
    if (most && !most.has(n)) continue
    out.push({ id: randomBytes(4).toString('hex'), name: n, color: COLORS[out.length % COLORS.length] })
  }
  return out
}

interface Planned {
  field: CollectionField
  change: FieldTypeChangeDTO
  /** row id → the cell's new value (undefined = none) and what is kept next to it */
  cells: Map<string, { value: unknown; was: Was | null }>
}

function planField(old: CollectionField, next: CollectionField, cells: Cell[], names: Names, korean: boolean): Planned {
  const srcs = cells.map((c) => {
    const now = readCell(old, c.value, names)
    const src = c.was && c.was.s === now.text ? readCell({ type: c.was.t }, c.was.v, names, true) : now
    return { id: c.id, seen: c.seen, votes: c.votes, src }
  })
  const field = isSelect(next.type) ? { ...next, options: optionsFor(next, srcs) } : next
  const byId = new Set((field.options ?? []).map((o) => o.id))
  const byName = new Map((field.options ?? []).map((o) => [o.name, o.id]))
  const option: Resolve = (name, id) => {
    if (id === 'whole') return byName.get(name)
    if (id) return byId.has(id) ? id : undefined
    return byName.get(name.trim())
  }
  const xTicks = xTicksIn(srcs.filter((s) => s.seen).map((s) => s.src.text), korean)
  const out = new Map<string, { value: unknown; was: Was | null }>()
  const examples = new Set<string>()
  let values = 0
  let misfits = 0
  for (const { id, seen, votes, src } of srcs) {
    const says0 = src.text.trim()
    const value = says0 || (src.t === field.type && src.keep) ? writeCell(field, src, { names, xTicks, option }) : undefined
    // a votes cell shows its votes, whatever the cell held (docs/adr/2900-*)
    const text = field.type === 'votes' ? String(votes) : value === undefined ? '' : says(field, value, names)
    const same = field.type === 'votes' && text === src.text
    if (says0 && seen) {
      values++
      if (value === undefined && !same) {
        misfits++
        if (examples.size < EXAMPLES) examples.add(says0.length > EXAMPLE_CHARS ? `${says0.slice(0, EXAMPLE_CHARS)}…` : says0)
      }
    }
    const home = src.t === field.type && value !== undefined && (!isSelect(src.t) || text === src.text)
    const kept = !home && !same && src.v !== undefined && src.v !== false && (value === undefined || src.keep || text !== src.text)
    out.set(id, { value, was: kept ? { t: src.t, v: src.v, s: text } : null })
  }
  const had = new Set((next.options ?? []).map((o) => o.id))
  return {
    field,
    cells: out,
    change: {
      fieldId: next.id,
      name: next.name,
      from: old.type,
      to: next.type,
      values,
      misfits,
      examples: [...examples],
      newOptions: isSelect(field.type) ? (field.options ?? []).filter((o) => !had.has(o.id)).map((o) => o.name) : [],
      ...(isReadOnlyFieldType(old.type) && !values ? { computed: true as const } : {}),
    },
  }
}

interface Place {
  collectionId: string
  workspaceId: string
  userId: string
  korean: boolean
  /** Nobody but the caller sees the database. */
  own: boolean
}

export const placeOf = (page: { id: string; workspaceId: string; scope: string }, userId: string, korean: boolean): Place => ({
  collectionId: page.id,
  workspaceId: page.workspaceId,
  userId,
  korean,
  own: isPrivate(page),
})

type Raw = { id: string; seen: boolean; cells: unknown[]; was: unknown[]; votes: unknown[] | null }

const asWas = (w: unknown): Was | null =>
  w && typeof w === 'object' && typeof (w as Was).t === 'string' && typeof (w as Was).s === 'string' ? (w as Was) : null

/**
 * Another type rewrites the cells of every row. A connection does that only when each of those rows is open to it to
 * edit, and when no link among the values goes to a page it does not see: that link would be lost from the text
 * (docs/adr/2761-*, 2762-*).
 */
async function assertAiMayConvert(exec: Exec, collectionId: string, rows: string[], pairs: { old: CollectionField }[], ids: string): Promise<void> {
  const s = currentAi()
  if (!s) return
  const [had] = (await exec.execute(sql`
    SELECT EXISTS (SELECT 1 FROM collection_row_templates t WHERE t.collection_id = ${collectionId} AND t.ai_hidden AND jsonb_exists_any(t.props, ARRAY(SELECT jsonb_array_elements_text(${ids}::jsonb)))) AS yes
  `)) as unknown as { yes: boolean }[]
  if (had?.yes) throw partialTree()
  const rules = await readAiRules(exec, rows)
  for (const r of rules.values()) if (r.level !== 'edit') throw partialTree()
  const links = pairs.filter((x) => x.old.type === 'relation').map((x) => x.old.id)
  if (!links.length || s.hidden === false) return
  const [lost] = (await exec.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM pages r, jsonb_array_elements_text(${JSON.stringify(links)}::jsonb) AS k(id),
             jsonb_array_elements_text(CASE jsonb_typeof(r.props -> k.id) WHEN 'array' THEN r.props -> k.id ELSE '[]'::jsonb END) AS l(id)
       WHERE r.id = ANY(${`{${rows.join(',')}}`}::uuid[]) AND l.id IN (SELECT h.id::text FROM ${aiHiddenIdsSql(s.userId)} h)) AS yes
  `)) as unknown as { yes: boolean }[]
  if (lost?.yes) throw partialTree()
}

/**
 * 403 when a limit keeps one of the rows from the person, or a page that a relation among their values goes to
 * (docs/adr/3012-*): they would rewrite what they cannot see, and could not tell why it went wrong.
 */
async function assertSeesCells(exec: Exec, userId: string, rows: string[], relations: string[] = []): Promise<void> {
  if (!rows.length || !(await limitsHideAnything(exec, userId))) return
  const ids = `{${rows.join(',')}}`
  const [r] = (await exec.execute(sql`
    WITH hid AS MATERIALIZED (SELECT h.id FROM inkling_limits_hide(${userId}::uuid) h(id))
    SELECT EXISTS (SELECT 1 FROM hid WHERE id = ANY(${ids}::uuid[]))
        OR EXISTS (SELECT 1 FROM pages r, jsonb_array_elements_text(${JSON.stringify(relations)}::jsonb) AS k(id),
                          jsonb_array_elements_text(CASE jsonb_typeof(r.props -> k.id) WHEN 'array' THEN r.props -> k.id ELSE '[]'::jsonb END) AS l(id)
                    WHERE r.id = ANY(${ids}::uuid[]) AND l.id IN (SELECT id::text FROM hid)) AS yes
  `)) as unknown as { yes: boolean }[]
  if (r?.yes) {
    throw new AppError(403, 'PARTIAL_ROWS', 'Part of this database is only for other people, so you cannot change this property for all of its rows. An owner or admin of the workspace can')
  }
}

/** Options that `after` takes away from a select property that stays one. */
function droppedOptions(before: CollectionField[], after: CollectionField[]): { field: CollectionField; gone: SelectOption[] }[] {
  return after.flatMap((f) => {
    const old = before.find((x) => x.id === f.id)
    if (!old || old.type !== f.type || !isSelect(f.type)) return [] // a new type: in the misfits
    const kept = new Set((f.options ?? []).map((o) => o.id))
    const gone = (old.options ?? []).filter((o) => !kept.has(o.id))
    return gone.length ? [{ field: old, gone }] : []
  })
}

/**
 * Cells that hold an option or a property that goes away show nothing afterwards: for a connection the same rule as for
 * another type.
 */
async function assertMayDrop(exec: Exec, collectionId: string, userId: string, before: CollectionField[], after: CollectionField[]): Promise<void> {
  const ai = !!currentAi()
  if (!ai && !(await limitsHideAnything(exec, userId))) return
  const gone = droppedOptions(before, after).flatMap((d) => d.gone.map((o) => ({ f: d.field.id, v: o.id })))
  const left = new Set(after.map((f) => f.id))
  const fields = before.filter((f) => !left.has(f.id)).map((f) => f.id)
  if (!gone.length && !fields.length) return
  // `@>` matches a select cell ("id") and a multiSelect cell (["id", …]) alike
  const holds = (props: SQL) => sql`(
    EXISTS (SELECT 1 FROM jsonb_to_recordset(${JSON.stringify(gone)}::jsonb) AS o(f text, v jsonb) WHERE ${props} -> o.f @> o.v)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements_text(${JSON.stringify(fields)}::jsonb) AS g(f) WHERE ${props} -> g.f NOT IN ('null'::jsonb, '""'::jsonb, '[]'::jsonb))
  )`
  const [had] = (await exec.execute(sql`
    SELECT EXISTS (SELECT 1 FROM collection_row_templates t WHERE t.collection_id = ${collectionId} AND t.ai_hidden AND ${holds(sql`t.props`)}) AS yes
  `)) as unknown as { yes: boolean }[]
  if (ai && had?.yes) throw partialTree()
  const rows = (await exec.execute(sql`SELECT p.id FROM pages p WHERE p.parent_id = ${collectionId} AND ${holds(sql`p.props`)}`)) as unknown as { id: string }[]
  await assertSeesCells(exec, userId, rows.map((r) => r.id))
  if (ai) for (const r of (await readAiRules(exec, rows.map((x) => x.id))).values()) if (r.level !== 'edit') throw partialTree()
}

async function planChanges(exec: Exec, at: Place, before: CollectionField[], after: CollectionField[], lock: boolean): Promise<{ plans: Planned[]; rows: string[]; templates: string[] }> {
  const old = new Map(before.map((f) => [f.id, f]))
  const pairs = after.flatMap((f) => {
    const o = old.get(f.id)
    return o && o.type !== f.type ? [{ old: o, next: f }] : []
  })
  if (!pairs.length) return { plans: [], rows: [], templates: [] }
  const ids = JSON.stringify(pairs.map((p) => p.next.id))
  const was = JSON.stringify(pairs.map((p) => wasPropKey(p.next.id)))
  const list = (keys: string) => sql`ARRAY(SELECT jsonb_array_elements_text(${keys}::jsonb))`
  const col = (props: ReturnType<typeof sql>, keys: string) =>
    sql`(SELECT jsonb_agg(${props} -> k.key ORDER BY k.n) FROM jsonb_array_elements_text(${keys}::jsonb) WITH ORDINALITY AS k(key, n))`
  // counts are not in props; every row has one
  const votes = pairs.filter((x) => x.old.type === 'votes').map((x) => x.old)
  const p = votes.length ? sql`(${pages.props} || ${autoPropsSql(votes)})` : sql`${pages.props}`
  const becoming = pairs.filter((x) => x.next.type === 'votes').map((x) => x.next)
  // rows that have the value or a kept one; taken in id order, the lock an UPDATE takes anyway
  const rows = (await exec.execute(sql`
    SELECT ${pages.id} AS id, (${pages.deletedAt} IS NULL AND ${visibleTo(at.userId)}) AS seen, ${pages.sortOrder} AS n, ${col(p, ids)} AS cells, ${col(p, was)} AS was,
           ${becoming.length ? col(autoPropsSql(becoming), ids) : sql`NULL::jsonb`} AS votes
      FROM ${pages}
     WHERE ${pages.parentId} = ${at.collectionId} AND (${votes.length > 0} OR jsonb_exists_any(${pages.props}, ${list(ids)} || ${list(was)}))
     ORDER BY ${pages.id} ${lock ? sql`FOR NO KEY UPDATE` : sql``}
  `)) as unknown as (Raw & { n: number })[]
  rows.sort((a, b) => a.n - b.n)
  const tp = sql`${collectionRowTemplates.props}`
  // the defaults of row templates: converted like a hidden row
  const templates = (await exec.execute(sql`
    SELECT ${collectionRowTemplates.id} AS id, false AS seen, ${col(tp, ids)} AS cells, ${col(tp, was)} AS was, NULL::jsonb AS votes
      FROM ${collectionRowTemplates}
     WHERE ${collectionRowTemplates.collectionId} = ${at.collectionId} AND jsonb_exists_any(${collectionRowTemplates.props}, ${list(ids)} || ${list(was)})
     ORDER BY ${collectionRowTemplates.id} ${lock ? sql`FOR UPDATE` : sql``}
  `)) as unknown as Raw[]
  if (isAiRequest()) await assertAiMayConvert(exec, at.collectionId, rows.map((r) => r.id), pairs, ids)
  await assertSeesCells(exec, at.userId, rows.map((r) => r.id), pairs.filter((x) => x.old.type === 'relation').map((x) => x.old.id))
  const all = [...rows, ...templates]
  const cellsOf = (i: number): Cell[] => all.map((r) => ({ id: r.id, seen: r.seen, value: r.cells[i] ?? undefined, was: asWas(r.was[i]), votes: Number(r.votes?.[i] ?? 0) }))

  const types = new Set<FieldType>(pairs.flatMap((x) => [x.old.type, x.next.type]))
  const linked = new Set<string>()
  for (const r of all) {
    r.was.forEach((w) => {
      const k = asWas(w)
      if (k) types.add(k.t)
      if (k?.t === 'relation') for (const id of idList(k.v)) linked.add(id)
    })
    pairs.forEach((x, i) => {
      if (x.old.type === 'relation') for (const id of idList(r.cells[i])) linked.add(id)
    })
  }
  const names: Names = { people: [], titles: new Map(), personal: new Set() }
  if (types.has('person')) {
    names.people = await exec.select({ id: users.id, name: users.name, email: users.email }).from(users).where(isWorkspaceMember(at.workspaceId))
  }
  const links = [...linked]
  for (let i = 0; i < links.length; i += 5_000) {
    const found = await exec
      .select({ id: pages.id, title: pages.title, scope: pages.scope, apart: limitedApartFrom(sql`${pages.id}`, at.collectionId) })
      .from(pages)
      .where(and(inArray(pages.id, links.slice(i, i + 5_000)), eq(pages.workspaceId, at.workspaceId), isNull(pages.deletedAt), visibleTo(at.userId)))
    for (const f of found) {
      names.titles.set(f.id, f.title.trim() || (at.korean ? '제목 없음' : 'Untitled'))
      // a title only some of the readers may know does not become text
      if ((isPrivate(f) || f.apart) && !at.own) names.personal.add(f.id)
    }
  }
  return {
    plans: pairs.map((x, i) => planField(x.old, x.next, cellsOf(i), names, at.korean)),
    rows: rows.map((r) => r.id),
    templates: templates.map((r) => r.id),
  }
}

/**
 * Write the cells of every property whose type changes, in the caller's transaction. Returns the property list
 * to store (options made from values included). One statement per 2,000 rows; no change-feed entry, webhook or
 * edit time per row, as for any other change of the property list: the collection's version changes once.
 */
export async function convertCells(tx: Exec, at: Place, before: CollectionField[], after: CollectionField[]): Promise<{ fields: CollectionField[]; changes: FieldTypeChangeDTO[] }> {
  await assertMayDrop(tx, at.collectionId, at.userId, before, after)
  const { plans, rows, templates } = await planChanges(tx, at, before, after, true)
  if (!plans.length) return { fields: after, changes: [] }
  const gone = JSON.stringify(plans.flatMap((p) => [p.field.id, wasPropKey(p.field.id)]))
  const setOf = (id: string) => {
    const set: Record<string, unknown> = {}
    for (const p of plans) {
      const c = p.cells.get(id)
      if (c?.value !== undefined) set[p.field.id] = c.value
      if (c?.was) set[wasPropKey(p.field.id)] = c.was
    }
    return { id, set }
  }
  for (const [table, ids] of [[pages, rows], [collectionRowTemplates, templates]] as const) {
    for (let i = 0; i < ids.length; i += WRITE_BATCH) {
      await tx.execute(sql`
        UPDATE ${table} SET props = (${table.props} - ARRAY(SELECT jsonb_array_elements_text(${gone}::jsonb))) || x.set
          FROM jsonb_to_recordset(${JSON.stringify(ids.slice(i, i + WRITE_BATCH).map(setOf))}::jsonb) AS x(id uuid, set jsonb)
         WHERE ${table.id} = x.id
      `)
    }
  }
  const made = new Map(plans.map((p) => [p.field.id, p.field]))
  return { fields: after.map((f) => made.get(f.id) ?? f), changes: plans.map((p) => p.change) }
}

/** Live rows the caller sees that hold one of these options in the property. */
export async function rowsHoldingOptions(collectionId: string, userId: string, fieldId: string, options: { id: string }[]): Promise<number> {
  // `@>` matches a select cell ("id") and a multiSelect cell (["id", …]) alike
  const holds = sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${JSON.stringify(options.map((o) => o.id))}::jsonb) AS o(id) WHERE ${pages.props} -> ${fieldId}::text @> o.id)`
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(pages)
    .where(and(eq(pages.parentId, collectionId), isNull(pages.deletedAt), visibleTo(userId), holds))
  return r?.n ?? 0
}

/** What storing `after` would do to the cells. Writes nothing. */
export async function checkFieldChanges(at: Place, before: CollectionField[], after: CollectionField[]): Promise<FieldChangesDTO> {
  await assertMayDrop(db, at.collectionId, at.userId, before, after)
  const { plans } = await planChanges(db, at, before, after, false)
  const removedOptions: FieldChangesDTO['removedOptions'] = []
  for (const { field, gone } of droppedOptions(before, after)) {
    const n = await rowsHoldingOptions(at.collectionId, at.userId, field.id, gone)
    if (n) removedOptions.push({ fieldId: field.id, name: field.name, options: gone.map((o) => o.name), rows: n })
  }
  return { changes: plans.map((p) => p.change), removedOptions }
}

/** POST /pages/:id/collection/fields/check: who may change the properties may ask what that does. */
export function registerFieldCheckRoute(app: FastifyInstance): void {
  app.post('/pages/:id/collection/fields/check', { preHandler: requireUser }, async (req): Promise<FieldChangesDTO> => {
    const user = getUser(req)
    const id = idParam(req.params)
    const page = await requireCollectionPage(id, user.id)
    await assertPageEditable(id, user.id, await requireMembershipAcl(page.workspaceId, user.id))
    const { fields } = fieldsCheckSchema.parse(req.body)
    const [col] = await db.select({ fields: collections.fields }).from(collections).where(eq(collections.pageId, id)).limit(1)
    const before = (col?.fields ?? []) as CollectionField[]
    const after = fields.flatMap((f) => {
      const old = before.find((x) => x.id === f.id)
      return old ? [{ ...f, name: old.name } as CollectionField] : []
    })
    const korean = (await requestLocale(req, user.id)) === 'ko'
    return checkFieldChanges(placeOf(page, user.id, korean), before, after)
  })
}
