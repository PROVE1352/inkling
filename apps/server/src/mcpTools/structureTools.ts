/**
 * Collection structure tools (docs/adr/1523-*): create_collection and update_fields.
 *
 * Both write through the routes the web app uses: POST /api/pages (kind collection: default
 * fields + a table view) and PUT /api/pages/:id/collection/fields, whose validation is the only
 * one that decides (relation targets and the hidden-target rule of docs/adr/1353-*, rollups,
 * two-way pairing, the edit lock and the write gate). The tools only map agent-friendly field
 * specs (names, no ids) onto the shared `CollectionField` shape and check what they can before
 * the first write, so a bad spec writes nothing. Views are not created here (the default table
 * view comes with every collection; create_view adds and changes them, chartTools.ts).
 */
import { placedText } from './defaultPlace'
import type { DefaultParentDTO } from './defaultPlace'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { cleanVotesConfig, fieldTypeSchema, rollupFnSchema, selectOptionSchema, UNIQUE_ID_PREFIX_RE, updateFieldsSchema, votesConfigSchema } from '@inkling/shared'
import type { CollectionField, FieldTypeChangeDTO, PageMetaDTO, SelectOption, VotesConfig } from '@inkling/shared'
import { votesText } from '../collectionQuery/values'
import { rowsHoldingOptions } from '../fieldConvert'
import { AfterWrite, call, text, ToolError, wrapWrite, idArg } from './core'
import type { McpServer, ToolCtx } from './core'
import { inferWorkspace, WORKSPACE_REQUIRED_IF_MANY } from './idArgs'
import { resolvePageRef, shortId } from './shortIds'
import { contextAfterWrite, runAsConnection, withApplies } from './agentContext'
import { overlapText } from './overlap'
import { cleanText, wrapUntrusted } from './trust'

const COLORS = selectOptionSchema.shape.color.options
type Color = (typeof COLORS)[number]

const optionSpec = z.union([
  z.string().trim().min(1).max(60),
  z.object({ name: z.string().trim().min(1).max(60), color: selectOptionSchema.shape.color.optional() }),
])

// Votes settings (docs/adr/2903-*): an object checked in the handler (voteSettings), its keys named once in the
// tool list, on create_collection
const votesArg = () => z.unknown().optional()

export const fieldSpecSchema = z.object({
  name: z.string().trim().min(1).max(60).describe('Property name (unique in the collection)'),
  type: fieldTypeSchema,
  options: z.array(optionSpec).max(50).optional().describe('select/multiSelect: option names (or { name, color })'),
  target: idArg('page').optional().describe('relation: id of the collection whose rows can be linked'),
  twoWay: z.boolean().optional().describe('relation: also add a mirrored relation on the target collection'),
  relation: z.string().trim().min(1).max(60).optional().describe('rollup: name of a relation property of this collection'),
  property: z.string().trim().min(1).max(60).optional().describe('rollup: property of the linked rows to aggregate ("title" for the row title)'),
  fn: rollupFnSchema.optional().describe('rollup: how to aggregate'),
  expression: z
    .string()
    .max(2000)
    .optional()
    .describe('formula: e.g. if(prop("Done"), 0, prop("Price") * prop("Qty")); functions: if, and, or, not, concat, length, round, min, max, abs, now, dateAdd, dateBetween, prop'),
  prefix: z.string().trim().max(12).optional().describe('uniqueId: prefix, e.g. TASK → TASK-12'),
  votes: votesArg().meta({ type: 'object', description: '{ single, max, anonymous, closed }' }),
  subItems: z.boolean().optional().describe('relation: the Parent item of sub-items (update_fields only)'),
  comesAfter: z.boolean().optional().describe('relation: rows to do first'),
})
export type FieldSpec = z.infer<typeof fieldSpecSchema>

const newId = () => randomBytes(4).toString('hex')

interface CollectionDef {
  pageId: string
  fields: CollectionField[]
}

async function loadDef(ctx: ToolCtx, collectionId: string): Promise<CollectionDef & { version?: string }> {
  const res = await call(ctx, 'GET', `/api/pages/${collectionId}/collection`, { query: { rows: '0' } })
  const { collection, fieldsVersion } = res.json() as { collection: CollectionDef; fieldsVersion?: string }
  return { ...collection, version: fieldsVersion }
}

/** Target definitions of relation specs (visible collections only; same answer for hidden and missing). */
async function loadTargets(ctx: ToolCtx, specs: FieldSpec[], self: string | null): Promise<Map<string, CollectionField[]>> {
  const out = new Map<string, CollectionField[]>()
  for (const s of specs) {
    if (s.type !== 'relation' || !s.target || s.target === self || out.has(s.target)) continue
    try {
      out.set(s.target, (await loadDef(ctx, s.target)).fields)
    } catch {
      throw new ToolError(`Relation "${cleanText(s.name)}": target collection ${s.target} not found (not a collection you can see). Nothing was written.`)
    }
  }
  return out
}

function toOptions(list: FieldSpec['options'], keep: SelectOption[] = []): SelectOption[] {
  const out: SelectOption[] = []
  const seen = new Set<string>()
  for (const [i, o] of (list ?? []).entries()) {
    const name = typeof o === 'string' ? o : o.name
    const k = name.toLowerCase()
    if (seen.has(k)) throw new ToolError(`Option "${cleanText(name)}" is listed twice. Nothing was written.`)
    seen.add(k)
    const old = keep.find((x) => x.name.toLowerCase() === k)
    const color: Color = (typeof o === 'string' ? undefined : o.color) ?? old?.color ?? COLORS[i % COLORS.length]
    out.push({ id: old?.id ?? newId(), name, color })
  }
  return out
}

/** Vote settings (docs/adr/2903-*): the ones given over the ones there; null or false takes one off. */
function voteSettings(name: string, now: VotesConfig | undefined, given: unknown): VotesConfig {
  const asked = given ?? {}
  const p = votesConfigSchema
    .strict()
    .safeParse(typeof asked === 'object' && !Array.isArray(asked) ? Object.fromEntries(Object.entries({ ...now, ...asked }).filter(([, v]) => v !== null)) : asked)
  if (!p.success) {
    throw new ToolError(`"${cleanText(name)}": ${issueText(p.error, 'votes')}. Settings: single (one vote each), max (votes each, 1-1000), anonymous (names hidden for good), closed. Nothing was written.`)
  }
  return cleanVotesConfig(p.data)
}

/**
 * Field specs → CollectionField list. `existing` are the fields kept (for names and rollups over
 * an existing relation); `self` is the collection id (null before it exists: a relation to itself
 * is not possible in create_collection).
 */
export function mapSpecs(
  specs: FieldSpec[],
  existing: CollectionField[],
  targets: Map<string, CollectionField[]>,
  self: string | null,
): CollectionField[] {
  const names = new Set(existing.map((f) => f.name.toLowerCase()))
  const out: CollectionField[] = []
  for (const s of specs) {
    if (s.name.toLowerCase() === 'title') throw new ToolError('"Title" is the row title, not a property. Nothing was written.')
    if (names.has(s.name.toLowerCase())) throw new ToolError(`A property named "${cleanText(s.name)}" already exists. Nothing was written.`)
    names.add(s.name.toLowerCase())
    const f: CollectionField = { id: newId(), name: s.name, type: s.type }
    if (s.type === 'select' || s.type === 'multiSelect') f.options = toOptions(s.options)
    else if (s.options?.length) throw new ToolError(`"${cleanText(s.name)}": options are only for select and multiSelect. Nothing was written.`)
    if (s.type === 'relation' && s.subItems) {
      // sub-items (docs/adr/2144-*): a one-way relation of the collection to itself
      if (!self) throw new ToolError(`"${cleanText(s.name)}": sub-items need the collection to exist; add it with update_fields. Nothing was written.`)
      f.relation = { targetPageId: self, subItems: true }
    } else if (s.type === 'relation' && s.comesAfter) {
      // the order of rows (docs/adr/3172-*)
      if (!self) throw new ToolError(`"${cleanText(s.name)}": the order needs the collection to exist; add it with update_fields. Nothing was written.`)
      f.relation = { targetPageId: self, comesAfter: true }
    } else if (s.type === 'relation') {
      if (!s.target) throw new ToolError(`Relation "${cleanText(s.name)}" needs target (a collection id). Nothing was written.`)
      f.relation = { targetPageId: s.target, ...(s.twoWay ? { twoWay: true } : {}) }
    } else if (s.subItems || s.comesAfter) throw new ToolError(`"${cleanText(s.name)}": ${s.subItems ? 'subItems' : 'comesAfter'} is only for type relation. Nothing was written.`)
    if (s.type === 'uniqueId') {
      if (s.prefix && !UNIQUE_ID_PREFIX_RE.test(s.prefix)) throw new ToolError(`"${cleanText(s.name)}": prefix takes letters and digits only (max 12). Nothing was written.`)
      f.uniqueId = s.prefix ? { prefix: s.prefix } : {}
    } else if (s.prefix !== undefined) throw new ToolError(`"${cleanText(s.name)}": prefix is only for type uniqueId. Nothing was written.`)
    if (s.type === 'votes') f.votes = voteSettings(s.name, {}, s.votes)
    else if (s.votes) throw new ToolError(`"${cleanText(s.name)}": votes is only for type votes. Nothing was written.`)
    if (s.type === 'formula') {
      if (!s.expression?.trim()) throw new ToolError(`Formula "${cleanText(s.name)}" needs expression, e.g. prop("Price") * 2. Nothing was written.`)
      f.formula = { expression: s.expression }
    } else if (s.expression !== undefined) throw new ToolError(`"${cleanText(s.name)}": expression is only for type formula. Nothing was written.`)
    out.push(f)
  }
  // rollups after relations, so they may use a relation added in the same call
  const all = [...existing, ...out]
  for (const s of specs) {
    if (s.type !== 'rollup') continue
    const f = out.find((x) => x.name === s.name)!
    if (!s.relation || !s.fn) throw new ToolError(`Rollup "${cleanText(s.name)}" needs relation (a relation property name) and fn. Nothing was written.`)
    const rel = all.find((x) => x.type === 'relation' && x.name.toLowerCase() === s.relation!.toLowerCase())
    if (!rel?.relation) throw new ToolError(`Rollup "${cleanText(s.name)}": no relation property "${cleanText(s.relation)}" in this collection. Nothing was written.`)
    const prop = (s.property ?? 'title').trim()
    let targetFieldId = 'title'
    if (prop.toLowerCase() !== 'title') {
      const defs = rel.relation.targetPageId === self ? all : targets.get(rel.relation.targetPageId)
      const tf = defs?.find((x) => x.name.toLowerCase() === prop.toLowerCase())
      if (!tf) throw new ToolError(`Rollup "${cleanText(s.name)}": the target collection has no property "${cleanText(prop)}". Nothing was written.`)
      targetFieldId = tf.id
    }
    f.rollup = { relationFieldId: rel.id, targetFieldId, fn: s.fn }
  }
  return out
}

/** Compact field list (names are member-written: the caller wraps it). */
export function fieldLines(fields: CollectionField[]): string[] {
  return fields.map((f) => {
    if (f.type === 'select' || f.type === 'multiSelect') return `- ${f.name} (${f.type}: ${(f.options ?? []).map((o) => o.name).join(', ') || 'no options'}) #${f.id}`
    if (f.type === 'relation' && f.relation?.subItems) return `- ${f.name} (parent item, sub-items) #${f.id}`
    if (f.type === 'relation' && f.relation?.comesAfter) return `- ${f.name} (rows to be done first) #${f.id}`
    if (f.type === 'relation') return `- ${f.name} (relation → ${f.relation?.targetPageId ?? '?'}${f.relation?.twoWay ? ', two-way' : ''}) #${f.id}`
    if (f.type === 'votes') return `- ${f.name} (votes: ${votesText(f.votes)}) #${f.id}`
    if (f.type === 'uniqueId') return `- ${f.name} (ID ${f.uniqueId?.prefix ? `${f.uniqueId.prefix}-N` : 'N'}, automatic) #${f.id}`
    if (f.type === 'rollup') {
      const rel = fields.find((x) => x.id === f.rollup?.relationFieldId)
      return `- ${f.name} (rollup ${f.rollup?.fn ?? '?'} of ${rel?.name ?? '?'}.${f.rollup?.targetFieldId ?? '?'}, read-only) #${f.id}`
    }
    if (f.type === 'formula') return `- ${f.name} (formula: ${f.formula?.expression ?? ''}, read-only) #${f.id}`
    return `- ${f.name} (${f.type}) #${f.id}`
  })
}

function validate(fields: CollectionField[]): CollectionField[] {
  const r = updateFieldsSchema.safeParse({ fields })
  if (!r.success) {
    const i = r.error.issues[0]
    throw new ToolError(`Invalid fields: ${i ? `${i.path.join('.')}: ${i.message}` : 'validation failed'}. Nothing was written.`)
  }
  return r.data.fields as CollectionField[]
}

/** Field by name (case-insensitive) or id (`#id` as printed, or bare; a name wins over a bare id). */
function findField(fields: CollectionField[], ref: string): CollectionField {
  const r = ref.trim()
  if (r.startsWith('#')) {
    const f = fields.find((x) => x.id === r.slice(1))
    if (f) return f
  }
  const hits = fields.filter((x) => x.name.toLowerCase() === r.toLowerCase())
  if (hits.length === 1) return hits[0]
  const bare = hits.length ? undefined : fields.find((x) => x.id === r)
  if (bare) return bare
  if (hits.length > 1) throw new ToolError(`${hits.length} properties are named "${cleanText(r)}"; use #id (${hits.map((h) => `#${h.id}`).join(', ')}). Nothing was written.`)
  throw new ToolError(`No property "${cleanText(r)}". Properties: ${fields.map((f) => cleanText(f.name)).join(', ') || '(none)'}. Nothing was written.`)
}

const SIMPLE = new Set(['text', 'number', 'select', 'multiSelect', 'date', 'checkbox', 'person', 'url', 'email', 'phone', 'votes'])

const changeSpec = z.object({
  field: z.string().trim().min(1).max(60).describe('Property name or #id'),
  name: z.string().trim().min(1).max(60).optional().describe('New name'),
  type: fieldTypeSchema.optional().describe('New type (not relation, rollup or formula)'),
  // option lists in the create_collection form, checked in the handler (docs/adr/1945-*: one copy in the tool list)
  options: z.array(z.unknown()).max(50).optional().describe('select/multiSelect: the full option list, names or { name, color } (existing names keep their ids and colors)'),
  addOptions: z.array(z.unknown()).max(50).optional().describe('select/multiSelect: options to add, as in options'),
  renameOptions: z.record(z.string(), z.string()).optional().describe('{ "old name": "new name" }; rows keep them'), // length: validate()
  removeOptions: z.array(z.string().trim().min(1).max(60)).max(50).optional().describe('select/multiSelect: option names to remove'),
  twoWay: z.boolean().optional().describe('relation: turn two-way on or off'),
  votes: votesArg().meta({ type: 'object' }),
})

type ChangeOp = Omit<z.infer<typeof changeSpec>, 'options' | 'addOptions'> & {
  options?: z.infer<typeof optionSpec>[]
  addOptions?: z.infer<typeof optionSpec>[]
}

/** First zod issue as "path: message" (handler-side checks of loosely listed arguments). */
function issueText(e: z.ZodError, prefix: string): string {
  const i = e.issues[0]
  return i ? `${prefix}${i.path.length ? `.${i.path.join('.')}` : ''}: ${i.message}` : `${prefix}: invalid`
}

/** update_fields add: each item checked as a create_collection spec; relation targets may be short ids (docs/adr/1940-*). */
async function parseSpecs(ctx: ToolCtx, raw: Record<string, unknown>[]): Promise<FieldSpec[]> {
  const out: FieldSpec[] = []
  for (const [i, r] of raw.entries()) {
    const p = fieldSpecSchema.safeParse(r)
    if (!p.success) throw new ToolError(`${issueText(p.error, `add[${i}]`)}. Nothing was written.`)
    out.push(p.data.target ? { ...p.data, target: await resolvePageRef(ctx, p.data.target) } : p.data)
  }
  return out
}

/** Option lists of update_fields change, checked like create_collection's. */
function parseOptions(raw: unknown[], where: string): z.infer<typeof optionSpec>[] {
  const p = z.array(optionSpec).safeParse(raw)
  if (!p.success) throw new ToolError(`${issueText(p.error, where)}. Nothing was written.`)
  return p.data
}

/**
 * renameOptions (0.28.1): new names under the same ids, so the rows keep their values. All at once, so
 * two options can swap names; a name that ends up on two options is refused.
 */
function renamedOptions(f: CollectionField, names: Record<string, string>): SelectOption[] {
  const have = f.options ?? []
  const to = new Map<string, string>()
  for (const [from, name] of Object.entries(names)) {
    const o = have.find((x) => x.name.toLowerCase() === from.trim().toLowerCase())
    if (!o) throw new ToolError(`"${cleanText(f.name)}" has no option "${cleanText(from)}". Options: ${have.map((x) => `"${cleanText(x.name)}"`).join(', ') || '(none)'}. Nothing was written.`)
    to.set(o.id, name.trim())
  }
  const out = have.map((o) => ({ ...o, name: to.get(o.id) ?? o.name }))
  const seen = new Set<string>()
  for (const o of out) {
    const k = o.name.toLowerCase()
    if (seen.has(k)) throw new ToolError(`"${cleanText(f.name)}" would have two options named "${cleanText(o.name)}". Nothing was written.`)
    seen.add(k)
  }
  return out
}

/** Options a change takes from cells, for the handler to count the rows it touches (docs/adr/2613-*). A new type: the route's `changes`. */
export interface Loss {
  field: CollectionField
  options: SelectOption[]
  /** The caller named what goes (removeOptions); false = left out of a full `options` list. */
  asked: boolean
}

export function applyChanges(
  current: CollectionField[],
  ops: {
    add?: FieldSpec[]
    change?: ChangeOp[]
    remove?: string[]
    order?: string[]
  },
  targets: Map<string, CollectionField[]>,
  self: string,
): { fields: CollectionField[]; summary: string[]; losses: Loss[] } {
  let fields = current.map((f) => ({ ...f, ...(f.options ? { options: [...f.options] } : {}), ...(f.relation ? { relation: { ...f.relation } } : {}) }))
  const summary: string[] = []
  const losses: Loss[] = []
  for (const ref of ops.remove ?? []) {
    const f = findField(fields, ref)
    const users = fields.filter((x) => x.type === 'rollup' && x.rollup?.relationFieldId === f.id && !(ops.remove ?? []).some((r) => findField(current, r).id === x.id))
    if (users.length) throw new ToolError(`"${cleanText(f.name)}" is used by rollup ${users.map((u) => `"${cleanText(u.name)}"`).join(', ')}; remove those too. Nothing was written.`)
    fields = fields.filter((x) => x.id !== f.id)
    summary.push(`removed "${f.name}"`)
  }
  for (const c of ops.change ?? []) {
    const f = findField(fields, c.field)
    if (c.name && c.name !== f.name) {
      if (c.name.toLowerCase() === 'title' || fields.some((x) => x.id !== f.id && x.name.toLowerCase() === c.name!.toLowerCase())) {
        throw new ToolError(`Cannot rename "${cleanText(f.name)}" to "${cleanText(c.name)}": that name is taken. Nothing was written.`)
      }
      summary.push(`renamed "${f.name}" → "${c.name}"`)
      f.name = c.name
    }
    if (c.type && c.type !== f.type) {
      if (!SIMPLE.has(c.type) || !SIMPLE.has(f.type)) {
        throw new ToolError(`"${cleanText(f.name)}": relation, rollup and files types cannot be switched; remove the property and add a new one. Nothing was written.`)
      }
      summary.push(`"${f.name}" type ${f.type} → ${c.type}`)
      f.type = c.type
      if (c.type !== 'select' && c.type !== 'multiSelect') delete f.options
      else f.options ??= []
      if (c.type === 'votes') f.votes = {}
      else delete f.votes
    }
    if (c.votes) {
      if (f.type !== 'votes') throw new ToolError(`"${cleanText(f.name)}" is not a votes property. Nothing was written.`)
      f.votes = voteSettings(f.name, f.votes, c.votes)
      summary.push(`"${f.name}": ${votesText(f.votes)}`)
    }
    const isSelect = f.type === 'select' || f.type === 'multiSelect'
    if ((c.options || c.addOptions || c.removeOptions || c.renameOptions) && !isSelect) {
      throw new ToolError(`"${cleanText(f.name)}" is not a select or multiSelect property: it has no options. Nothing was written.`)
    }
    if (c.renameOptions && Object.keys(c.renameOptions).length) {
      f.options = renamedOptions(f, c.renameOptions)
      summary.push(`"${f.name}" options renamed: ${Object.entries(c.renameOptions).map(([a, b]) => `"${a}" → "${b}"`).join(', ')}`)
    }
    if (c.options) {
      const old = f.options ?? []
      f.options = toOptions(c.options, old)
      const kept = new Set(f.options.map((o) => o.id))
      const gone = old.filter((o) => !kept.has(o.id))
      if (gone.length) losses.push({ field: { ...f }, options: gone, asked: false })
      summary.push(`"${f.name}" options set (${f.options.length})${gone.length ? `, without ${gone.map((o) => `"${o.name}"`).join(', ')} (no row had it)` : ''}`)
    }
    if (c.addOptions?.length) {
      const have = f.options ?? []
      const added = toOptions(c.addOptions).map((o, i) => ({ ...o, color: o.color ?? COLORS[(have.length + i) % COLORS.length] }))
      for (const o of added) {
        if (have.some((x) => x.name.toLowerCase() === o.name.toLowerCase())) throw new ToolError(`"${cleanText(f.name)}" already has option "${cleanText(o.name)}". Nothing was written.`)
      }
      f.options = [...have, ...added]
      summary.push(`"${f.name}" options added: ${added.map((o) => o.name).join(', ')}`)
    }
    if (c.removeOptions?.length) {
      const drop = new Set(c.removeOptions.map((n) => n.toLowerCase()))
      const missing = c.removeOptions.filter((n) => !(f.options ?? []).some((o) => o.name.toLowerCase() === n.toLowerCase()))
      if (missing.length) throw new ToolError(`"${cleanText(f.name)}" has no option ${missing.map((m) => `"${cleanText(m)}"`).join(', ')}. Nothing was written.`)
      losses.push({ field: { ...f }, options: (f.options ?? []).filter((o) => drop.has(o.name.toLowerCase())), asked: true })
      f.options = (f.options ?? []).filter((o) => !drop.has(o.name.toLowerCase()))
      summary.push(`"${f.name}" options removed: ${c.removeOptions.join(', ')} (rows keep the stored value but show it empty)`)
    }
    if (c.twoWay !== undefined) {
      if (f.type !== 'relation' || !f.relation) throw new ToolError(`"${cleanText(f.name)}" is not a relation. Nothing was written.`)
      if (!!f.relation.twoWay !== c.twoWay) {
        f.relation = c.twoWay ? { targetPageId: f.relation.targetPageId, twoWay: true } : { targetPageId: f.relation.targetPageId, twoWay: false }
        summary.push(`"${f.name}" two-way ${c.twoWay ? 'on' : 'off'}`)
      }
    }
  }
  if (ops.add?.length) {
    const added = mapSpecs(ops.add, fields, targets, self)
    fields = [...fields, ...added]
    summary.push(`added ${added.map((f) => `"${f.name}"`).join(', ')}`)
  }
  if (ops.order?.length) {
    const first = ops.order.map((r) => findField(fields, r))
    const ids = new Set(first.map((f) => f.id))
    fields = [...first, ...fields.filter((f) => !ids.has(f.id))]
    summary.push('reordered')
  }
  return { fields, summary, losses }
}

const rowCount = (n: number) => `${n} row${n === 1 ? '' : 's'}`

/**
 * Cells a change would leave blank (docs/adr/2613-*). An `options` list that leaves out an option rows
 * still hold is refused — most often the caller meant to rename it; a removal it asked for by name goes
 * through, and the answer says how many rows it blanked.
 */
async function checkLosses(ctx: ToolCtx, collectionId: string, losses: Loss[]): Promise<string[]> {
  const notes: string[] = []
  for (const l of losses) {
    const n = await runAsConnection(ctx, () => rowsHoldingOptions(collectionId, ctx.user.id, l.field.id, l.options))
    if (!n) continue
    const name = cleanText(l.field.name)
    const gone = l.options.map((o) => `"${cleanText(o.name)}"`).join(', ')
    if (!l.asked) {
      throw new ToolError(
        `"${name}": the options list leaves out ${gone}, which ${rowCount(n)} still ${n === 1 ? 'holds' : 'hold'}; those cells would turn blank. ` +
          'To rename an option use renameOptions { "old": "new" }; to drop it on purpose use removeOptions. Nothing was written.',
      )
    }
    notes.push(`Note: ${rowCount(n)} held ${gone} in "${name}"; those cells show nothing for it now.`)
  }
  return notes
}

/** What a type change did to the cells (docs/adr/2730-*); goes inside the untrusted part, the examples are cells. */
function typeChangeLines(c: FieldTypeChangeDTO): string[] {
  const out: string[] = []
  if (c.newOptions.length) out.push(`"${c.name}": ${c.newOptions.length} option${c.newOptions.length === 1 ? '' : 's'} made from its values`)
  if (c.misfits) {
    out.push(
      `"${c.name}": ${c.misfits} of ${c.values} value${c.values === 1 ? '' : 's'} do${c.misfits === 1 ? 'es' : ''} not fit ${c.to} and ${c.misfits === 1 ? 'is' : 'are'} blank now, ` +
        `e.g. ${c.examples.map((e) => `"${e}"`).join(', ')} (type ${c.from} again brings them back)`,
    )
  }
  if (c.computed) out.push(`"${c.name}": its values were calculated, not stored; the cells are empty`)
  return out
}

/** How often update_fields starts over when someone else changes the properties at the same moment. */
const FIELDS_TRIES = 4

export function registerStructureTools(server: McpServer, ctx: ToolCtx): void {
  server.registerTool(
    'create_collection',
    {
      title: 'Create collection',
      description:
        'Create a collection (database) page with the given properties, in one call: ' +
        '{"name": "Status", "type": "select", "options": ["Todo", "Doing", "Done"]}, {"name": "Due", "type": "date"}, ' +
        '{"name": "Owner", "type": "person"}, {"name": "Project", "type": "relation", "target": "<collection id>", "twoWay": true}, ' +
        '{"name": "Tasks done", "type": "rollup", "relation": "Project", "property": "Done", "fn": "percentChecked"}. ' +
        'Rows always have a Title. Empty fields = the default Status/Assignee/Due properties. The collection gets a table view. ' +
        'With parentId it goes under that page (inheriting its section).',
      inputSchema: {
        workspaceId: idArg('workspace').optional().describe("Default: the parent's workspace, or your only one" + WORKSPACE_REQUIRED_IF_MANY),
        title: z.string().trim().min(1).max(300),
        fields: z.array(fieldSpecSchema).max(100).describe('Properties, in order (no Title: every row has one)'),
        parentId: idArg('page').optional(),
        private: z.boolean().optional().describe('Top level of the private (🔒) section (no parentId)'),
      },
    },
    wrapWrite(ctx, async ({ workspaceId: wsRef, title, fields, parentId, private: isPrivate }) => {
      if (isPrivate && parentId) throw new ToolError('private can only be used without parentId (child pages follow their parent section)')
      const workspaceId = await inferWorkspace(ctx, wsRef, parentId) // docs/adr/1943-*
      // Map and check everything before the first write.
      const targets = await loadTargets(ctx, fields, null)
      const mapped = fields.length ? validate(mapSpecs(fields, [], targets, null)) : null
      const created = (
        await call(ctx, 'POST', '/api/pages', {
          json: { workspaceId, kind: 'collection', title, ...(parentId ? { parentId } : {}), ...(isPrivate ? { scope: 'private' } : {}) },
        })
      ).json() as { page: PageMetaDTO; defaultParent?: DefaultParentDTO }
      const id = created.page.id
      const done = new AfterWrite()
      let stored: CollectionField[] | null
      if (mapped) {
        try {
          const res = await call(ctx, 'PUT', `/api/pages/${id}/collection/fields`, { json: { fields: mapped } })
          stored = (res.json() as { collection: CollectionDef }).collection.fields
        } catch (err) {
          // The page exists with default fields only: move it to the trash so nothing half-made stays in the tree.
          let trashed = true
          try {
            await call(ctx, 'DELETE', `/api/pages/${id}`)
          } catch {
            trashed = false
          }
          const msg = err instanceof ToolError ? err.message : 'internal error'
          throw new ToolError(
            `The properties were refused (${msg}). ` +
              (trashed
                ? `The new collection ${id} was moved to the trash; fix the fields and call create_collection again.`
                : `The new collection ${id} exists with default properties only; fix it with update_fields or trash it.`),
          )
        }
      } else {
        stored = await done.read('the default properties (query_rows describe=true)', async () => (await loadDef(ctx, id)).fields, null)
      }
      const alike = await overlapText(ctx, done, { id, workspaceId: created.page.workspaceId, title })
      const ac = await contextAfterWrite(ctx, [id], done)
      const missing = done.note()
      return text(
        withApplies(
          ac,
          [
            `Created collection ${id} (workspace ${created.page.workspaceId}${created.page.parentId ? `, under ${created.page.parentId}` : ''}) with ${stored ? `${stored.length} propert${stored.length === 1 ? 'y' : 'ies'}` : 'the default properties'} and a table view.`,
            ...(created.defaultParent ? [placedText(created.defaultParent)!] : []),
            // the properties sent are not said back (docs/adr/2644-*); the default ones are news
            ...(mapped || !stored ? [] : [wrapUntrusted(['- Title (title)', ...fieldLines(stored)].join('\n'), { source: 'rows', id: shortId(id) })]),
            'Add rows with create_rows; query_rows describe=true shows the schema.',
            ...alike,
            ...(missing ? [missing] : []),
          ].join('\n'),
        ),
      )
    }),
  )

  server.registerTool(
    'update_fields',
    {
      title: 'Update collection properties',
      description:
        "Change a collection's properties: add (same specs as create_collection), change (rename, switch between simple " +
        'types, set/add/rename/remove select options, two-way on/off), remove (property names or #id; the values stay stored in the ' +
        'rows but are no longer shown), order (names to put first). Applied together in one write; on any error nothing is ' +
        'written. A new name in options is a new option; renameOptions renames.',
      inputSchema: {
        collectionId: idArg('page'),
        // the create_collection spec, checked in the handler (docs/adr/1945-*: one copy in the tool list)
        add: z.array(z.record(z.string(), z.unknown())).max(100).optional().describe('New properties, each a create_collection fields spec'),
        change: z.array(changeSpec).max(100).optional().describe('Changes to existing properties'),
        remove: z.array(z.string().trim().min(1).max(60)).max(100).optional().describe('Property names (or #id) to remove'),
        order: z.array(z.string().trim().min(1).max(60)).max(200).optional().describe('Property names to put first, in this order'),
      },
    },
    wrapWrite(ctx, async ({ collectionId, add: addRaw, change: changeRaw, remove, order }) => {
      if (!addRaw?.length && !changeRaw?.length && !remove?.length && !order?.length) {
        throw new ToolError('Nothing to do: pass add, change, remove or order')
      }
      const add = addRaw ? await parseSpecs(ctx, addRaw) : undefined
      const change = changeRaw?.map((c, i): ChangeOp => {
        const { options, addOptions, ...rest } = c
        return {
          ...rest,
          ...(options ? { options: parseOptions(options, `change[${i}].options`) } : {}),
          ...(addOptions ? { addOptions: parseOptions(addOptions, `change[${i}].addOptions`) } : {}),
        }
      })
      const targets = await loadTargets(ctx, add ?? [], collectionId)
      // The route replaces the whole list, so the change is applied to the list as it is now and written
      // only if it is still that one (docs/adr/2613-*); a person's edit in between is read and kept.
      let stored: CollectionField[] = []
      let before = new Map<string, string>()
      let summary: string[] = []
      let notes: string[] = []
      for (let attempt = 1; ; attempt++) {
        const def = await loadDef(ctx, collectionId)
        before = new Map(def.fields.map((f) => [f.id, JSON.stringify(f)]))
        const next = applyChanges(def.fields, { add, change, remove, order }, targets, collectionId)
        notes = await checkLosses(ctx, collectionId, next.losses)
        summary = next.summary
        const res = await call(ctx, 'PUT', `/api/pages/${collectionId}/collection/fields`, {
          json: { fields: validate(next.fields), baseVersion: def.version },
          passStatuses: attempt < FIELDS_TRIES ? [409] : [],
        })
        if (res.statusCode === 409) continue
        const answer = res.json() as { collection: CollectionDef; changes?: FieldTypeChangeDTO[] }
        stored = answer.collection.fields
        summary.push(...(answer.changes ?? []).flatMap(typeChangeLines))
        break
      }
      const done = new AfterWrite()
      const ac = await contextAfterWrite(ctx, [collectionId], done)
      const missing = done.note()
      return text(
        withApplies(
          ac,
          [
            `Updated the properties of collection ${collectionId}.`,
            // only the properties that are different now (docs/adr/2644-*)
            wrapUntrusted([`Changes: ${summary.join('; ')}`, ...fieldLines(stored.filter((f) => before.get(f.id) !== JSON.stringify(f)))].join('\n'), { source: 'rows', id: shortId(collectionId) }),
            `${stored.length} properties in all (query_rows describe=true).`,
            ...notes,
            ...(missing ? [missing] : []),
          ].join('\n'),
        ),
      )
    }),
  )
}
