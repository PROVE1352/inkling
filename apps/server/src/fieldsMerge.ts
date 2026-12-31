import { cleanVotesConfig } from '@inkling/shared'
import type { CollectionField, SelectOption } from '@inkling/shared'

/**
 * Three-way merge of a collection's property list (docs/adr/2720-*). `PUT …/collection/fields` replaces the
 * whole list, so an editor that was opened before someone else saved would undo their change. With the list
 * the editor started from (`base`), what it sends (`mine`) is read as a change and applied to what is stored
 * now (`theirs`): the result is what the same two edits give one after the other.
 *
 * Only a part that both sides changed differently is a conflict: the name, the options one by one, the rest
 * of a property's settings as a whole. A property one side removed and the other changed is one too. The
 * order is never a conflict: mine when I moved something, theirs otherwise.
 */

export interface FieldConflict {
  id: string
  name: string
  /** What is stored now; null when the property was removed. */
  current: CollectionField | null
}

export type FieldsMerge = { fields: CollectionField[] } | { conflicts: FieldConflict[] }

const hasOptions = (f: CollectionField) => f.type === 'select' || f.type === 'multiSelect'

/** The settings that count for the property's type, in one spelling: an absent flag is the same as `false`. */
function settings(f: CollectionField): string {
  const r = f.type === 'relation' ? f.relation : undefined
  return JSON.stringify([
    f.type,
    r ? [r.targetPageId, !!r.twoWay, r.pairFieldId ?? null, !!r.subItems, !!r.comesAfter] : null,
    f.type === 'rollup' && f.rollup ? [f.rollup.relationFieldId, f.rollup.targetFieldId, f.rollup.fn] : null,
    f.type === 'formula' ? (f.formula?.expression ?? '') : null,
    f.type === 'uniqueId' ? (f.uniqueId?.prefix ?? '') : null,
    f.type === 'votes' ? cleanVotesConfig(f.votes) : null,
  ])
}

const optionsOf = (f: CollectionField): SelectOption[] => (hasOptions(f) ? (f.options ?? []) : [])
const optionText = (o: SelectOption) => JSON.stringify([o.id, o.name, o.color])
const optionsText = (f: CollectionField) => optionsOf(f).map(optionText).join()
const same = (a: CollectionField, b: CollectionField): boolean =>
  a.name === b.name && settings(a) === settings(b) && optionsText(a) === optionsText(b)

/** The one of three values that was changed; undefined when both sides changed it differently. */
function pick<T>(b: T, m: T, t: T): T | undefined {
  if (m === t || m === b) return t
  return t === b ? m : undefined
}

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]))

/**
 * The ids of the merged list in order: `lead` (mine when I moved something, else theirs) with the other
 * side's new entries at the place they had there, before the entry that followed them, or at the end.
 */
function mergedOrder(base: string[], mine: string[], theirs: string[], kept: Set<string>): string[] {
  const inBase = new Set(base)
  const inMine = new Set(mine)
  const was = base.filter((id) => inMine.has(id))
  const now = mine.filter((id) => inBase.has(id))
  const [lead, other] = was.some((id, i) => now[i] !== id) ? [mine, theirs] : [theirs, mine]
  const out = lead.filter((id) => kept.has(id))
  for (let i = other.length - 1; i >= 0; i--) {
    const id = other[i]
    if (!kept.has(id) || out.includes(id)) continue
    const next = other.slice(i + 1).find((x) => out.includes(x))
    out.splice(next === undefined ? out.length : out.indexOf(next), 0, id)
  }
  return out
}

/** Options one by one: added, renamed, recolored and removed ones of both sides; null = a conflict. */
function mergeOptions(base: SelectOption[], mine: SelectOption[], theirs: SelectOption[]): SelectOption[] | null {
  const [b, m, t] = [byId(base), byId(mine), byId(theirs)]
  const out = new Map<string, SelectOption>()
  for (const id of new Set([...m.keys(), ...t.keys()])) {
    const [ob, om, ot] = [b.get(id), m.get(id), t.get(id)]
    if (om && ot) {
      const name = pick(ob?.name, om.name, ot.name)
      const color = pick(ob?.color, om.color, ot.color)
      if (name === undefined || color === undefined) return null
      out.set(id, { id, name, color })
    } else if (!ob) {
      out.set(id, (om ?? ot)!) // added by one side
    } else if (optionText((om ?? ot)!) !== optionText(ob)) {
      return null // removed by one side, changed by the other
    }
  }
  const ids = (list: SelectOption[]) => list.map((o) => o.id)
  return mergedOrder(ids(base), ids(mine), ids(theirs), new Set(out.keys())).map((id) => out.get(id)!)
}

/** One property both sides changed; null = a conflict. */
function mergeField(b: CollectionField, m: CollectionField, t: CollectionField): CollectionField | null {
  const name = pick(b.name, m.name, t.name)
  const config = pick(settings(b), settings(m), settings(t))
  if (name === undefined || config === undefined) return null
  const from = config === settings(t) ? t : m
  if (!hasOptions(from)) {
    // turned into a type without options by one side while the other worked on the options
    const other = from === t ? m : t
    return settings(other) === settings(b) && optionsText(other) !== optionsText(b) ? null : { ...from, name }
  }
  const options = mergeOptions(optionsOf(b), optionsOf(m), optionsOf(t))
  return options && { ...from, name, options }
}

export function mergeFields(base: CollectionField[], mine: CollectionField[], theirs: CollectionField[]): FieldsMerge {
  const [b, m, t] = [byId(base), byId(mine), byId(theirs)]
  const out = new Map<string, CollectionField>()
  const conflicts: FieldConflict[] = []
  const eq = (x: CollectionField | undefined, y: CollectionField | undefined) => (x && y ? same(x, y) : x === y)
  for (const id of new Set([...t.keys(), ...m.keys()])) {
    const [fb, fm, ft] = [b.get(id), m.get(id), t.get(id)]
    let f: CollectionField | null | undefined
    if (eq(fm, ft) || eq(fm, fb)) f = ft
    else if (eq(ft, fb)) f = fm
    else f = fb && fm && ft ? mergeField(fb, fm, ft) : null
    if (f === null) conflicts.push({ id, name: (ft ?? fm)!.name, current: ft ?? null })
    else if (f) out.set(id, f)
  }
  if (conflicts.length) return { conflicts }
  const ids = (list: CollectionField[]) => list.map((f) => f.id)
  return { fields: mergedOrder(ids(base), ids(mine), ids(theirs), new Set(out.keys())).map((id) => out.get(id)!) }
}
