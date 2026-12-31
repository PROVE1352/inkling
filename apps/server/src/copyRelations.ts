/**
 * Relations between databases that are copied together lead into the copy (docs/adr/3116-*); one to a database outside of
 * what is copied stays as it is, but one-way. `ids`: original page → its copy, for every copied page.
 */
import { isFilterGroup } from '@inkling/shared'
import type { CollectionField, ViewConfig } from '@inkling/shared'

const targetOf = (f: CollectionField): string | undefined => (f.type === 'relation' ? f.relation?.targetPageId : undefined)

/**
 * The properties of a copied database. The other half of a two-way pair has the same id in the copy as in the original. When
 * the other half is outside, it belongs to the original: a pair kept here would write the copy's rows into it, and
 * deleting the property in the copy would take the original's pair apart.
 */
export function copiedFields(fields: CollectionField[], ids: ReadonlyMap<string, string>): CollectionField[] {
  return fields.map((f) => {
    const target = targetOf(f)
    if (!target) return f
    const copy = ids.get(target)
    if (copy) return { ...f, relation: { ...f.relation, targetPageId: copy } }
    return f.relation!.twoWay || f.relation!.pairFieldId ? { ...f, relation: { targetPageId: target } } : f
  })
}

/** The cells of a copied row; `fields`: its database's, as in the original. A link to a row that was not copied goes. */
export function copiedCells(props: Record<string, unknown>, fields: CollectionField[], ids: ReadonlyMap<string, string>): Record<string, unknown> {
  let out = props
  for (const f of fields) {
    const target = targetOf(f)
    const links = props[f.id]
    if (!target || !ids.has(target) || !Array.isArray(links)) continue
    if (out === props) out = { ...props }
    out[f.id] = links.flatMap((id) => (typeof id === 'string' && ids.has(id) ? [ids.get(id)!] : []))
  }
  return out
}

/** A view's settings, whose filters on a relation name rows: where a row was copied, its copy. */
export function copiedView(config: ViewConfig, fields: CollectionField[], ids: ReadonlyMap<string, string>): ViewConfig {
  const links = new Set(fields.flatMap((f) => (ids.has(targetOf(f) ?? '') ? [f.id] : [])))
  if (!links.size) return config
  const out = structuredClone(config)
  for (const c of [...(out.filters ?? []), ...(out.filter?.items ?? []).flatMap((i) => (isFilterGroup(i) ? i.items : [i]))]) {
    if (links.has(c.fieldId) && typeof c.value === 'string') c.value = ids.get(c.value) ?? c.value
  }
  return out
}
