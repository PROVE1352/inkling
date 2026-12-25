// Two people changed the same property at the same time (409 FIELDS_CONFLICT, docs/adr/2720-*).
import type { CollectionField } from '@inkling/shared'

export interface FieldConflict {
  id: string
  name: string
  /** What is stored now; null when the property was removed. */
  current: CollectionField | null
}

/** The properties a save was refused for, or null when it failed for another reason. */
export function fieldConflicts(err: unknown): FieldConflict[] | null {
  const e = err as { code?: string; details?: { conflicts?: FieldConflict[] } } | null | undefined
  return e?.code === 'FIELDS_CONFLICT' && e.details?.conflicts?.length ? e.details.conflicts : null
}

/**
 * The base to save again with when the person keeps their own version: for the conflicting properties
 * what is stored now, so that only their change is left to apply. The others keep the base they had, so
 * someone else's changes to them still stay.
 */
export function rebase(base: CollectionField[], conflicts: FieldConflict[]): CollectionField[] {
  const now = new Map(conflicts.map((c) => [c.id, c.current]))
  const out = base.flatMap((f) => (now.has(f.id) ? (now.get(f.id) ?? []) : f))
  const had = new Set(base.map((f) => f.id))
  return [...out, ...conflicts.flatMap((c) => (c.current && !had.has(c.id) ? c.current : []))]
}
