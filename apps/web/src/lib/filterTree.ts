import type { FieldType, FilterCondition, FilterOp, ViewFilter } from '@inkling/shared'
import { isFilterGroup } from '@inkling/shared'

/** The pure half of the condition editor (components/collection/FilterTree.tsx, docs/adr/2142-*, 2812-*). */

/** The operators offered per property type. */
export function opsForType(type: FieldType): FilterOp[] {
  switch (type) {
    case 'number':
    case 'date':
    // timestamps compare by their day here (YYYY-MM-DD), the one the cells show; an ID by its number ("TASK-12" or 12)
    case 'createdTime':
    case 'editedTime':
    case 'uniqueId':
    case 'votes':
      return ['eq', 'ne', 'gt', 'lt', 'empty', 'notEmpty']
    case 'select':
    case 'person':
    case 'createdBy':
    case 'editedBy':
      return ['eq', 'ne', 'empty', 'notEmpty']
    case 'multiSelect':
      return ['contains', 'empty', 'notEmpty']
    case 'checkbox':
      return ['eq']
    case 'relation':
    case 'files':
      return ['empty', 'notEmpty']
    case 'rollup':
    case 'formula':
      return ['eq', 'ne', 'gt', 'lt', 'contains', 'empty', 'notEmpty']
    default:
      return ['contains', 'eq', 'ne', 'empty', 'notEmpty']
  }
}

export function needsValue(op: FilterOp): boolean {
  return op !== 'empty' && op !== 'notEmpty'
}

/**
 * "any" only shows, and only means something, with two or more items: a level left with one goes back to
 * "all", so a view is not saved as an OR tree that 0.16 clients would ignore.
 */
export function tidyFilterTree(next: ViewFilter): ViewFilter {
  return {
    mode: next.items.length > 1 ? next.mode : 'and',
    items: next.items.map((i) => (isFilterGroup(i) && i.items.length <= 1 && i.mode !== 'and' ? { ...i, mode: 'and' } : i)),
  }
}

/** Every condition of a tree, those inside groups too. */
export function filterConditions(tree: ViewFilter | null): FilterCondition[] {
  return (tree?.items ?? []).flatMap((i) => (isFilterGroup(i) ? i.items : [i]))
}

/** A condition that still waits for its value would never match (or match everything under NOT). */
export function isIncomplete(c: FilterCondition): boolean {
  return needsValue(c.op) && (c.value === undefined || c.value === '' || Number.isNaN(c.value))
}

/**
 * A tree as it reads on screen: a checkbox condition nobody touched shows "unchecked", so that is what is
 * stored; no items = no condition.
 */
export function withShownValues(tree: ViewFilter | null, typeOf: (fieldId: string) => FieldType | undefined): ViewFilter | null {
  if (!tree || filterConditions(tree).length === 0) return null
  const fix = (c: FilterCondition): FilterCondition => (c.value === undefined && needsValue(c.op) && typeOf(c.fieldId) === 'checkbox' ? { ...c, value: false } : c)
  return { ...tree, items: tree.items.map((i) => (isFilterGroup(i) ? { ...i, items: i.items.map(fix) } : fix(i))) }
}
