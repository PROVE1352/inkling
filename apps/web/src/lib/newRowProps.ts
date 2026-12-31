import { isFilterGroup, matchesFilter, viewFilterOf, type CollectionField, type ViewConfig } from '@inkling/shared'

/**
 * Values a new row needs so that the view it is added from still shows it: "tasks of this project"
 * makes a task of this project. Only what one value can satisfy is filled in: conditions that must all
 * hold, positive, "is" or "contains". Everything else (or, not, before / after, not empty) is left to
 * the person, and the table then says that the filters hide the new row.
 */
export function newRowPropsFor(config: Pick<ViewConfig, 'filter' | 'filters'>, fields: CollectionField[], opts: { people: boolean }): Record<string, unknown> {
  const tree = viewFilterOf(config)
  const out: Record<string, unknown> = {}
  if (!tree || (tree.mode === 'or' && tree.items.length > 1)) return out
  for (const item of tree.items) {
    if (isFilterGroup(item) || item.not || (item.op !== 'eq' && item.op !== 'contains') || item.value === undefined || item.value === '') continue
    const field = fields.find((f) => f.id === item.fieldId)
    if (!field) continue
    const has = out[field.id]
    const value = valueFor(field, item.op, item.value, has)
    // two conditions no single value meets: the first one stays
    if (value === undefined || (has !== undefined && !Array.isArray(value)) || !matchesFilter(field, value, item.op, item.value)) continue
    if (field.type === 'person' && !opts.people) continue
    out[field.id] = value
  }
  return out
}

function valueFor(field: CollectionField, op: 'eq' | 'contains', target: string | number | boolean, has: unknown): unknown {
  switch (field.type) {
    case 'select':
      return op === 'eq' && field.options?.some((o) => o.id === target) ? target : undefined
    case 'multiSelect':
      return field.options?.some((o) => o.id === target) ? [...(Array.isArray(has) ? has : []), target] : undefined
    case 'relation': {
      const single = field.relation?.subItems === true
      return Array.isArray(has) ? (single || op === 'eq' ? undefined : [...has, target]) : [target]
    }
    case 'checkbox':
      return op === 'eq' ? String(target) === 'true' : undefined
    case 'number': {
      const n = Number(target)
      return op === 'eq' && Number.isFinite(n) ? n : undefined
    }
    case 'date':
      return op === 'eq' && /^\d{4}-\d{2}-\d{2}$/.test(String(target)) ? target : undefined
    case 'person':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return op === 'eq' || field.type === 'text' ? String(target) : undefined
    default:
      // computed and automatic values are never written
      return undefined
  }
}
