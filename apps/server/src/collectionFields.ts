import { createHash } from 'node:crypto'
import { cleanVotesConfig } from '@inkling/shared'
import type { CollectionField } from '@inkling/shared'

/**
 * Version of a collection's property list (docs/adr/2613-*): what `GET /pages/:id/collection` returns
 * as `fieldsVersion` and `PUT /pages/:id/collection/fields` compares with its optional `baseVersion`.
 * The list is one jsonb value, whose key order Postgres fixes, so the same stored list always gives
 * the same text.
 */
export function fieldsVersion(fields: CollectionField[]): string {
  return createHash('sha1').update(JSON.stringify(fields)).digest('hex').slice(0, 12)
}

/**
 * What an update of the property list takes away from the rows (docs/adr/2610-*), as a phrase, or null
 * when it only adds, renames, recolors or reorders: a property removed, its type changed, an option
 * removed, a relation pointed elsewhere or no longer two-way, or a vote with other settings.
 */
export function takenAway(before: CollectionField[], after: CollectionField[]): string | null {
  const now = new Map(after.map((f) => [f.id, f]))
  for (const f of before) {
    const n = now.get(f.id)
    if (!n) return 'removing a property'
    if (n.type !== f.type) return "changing a property's type"
    const options = new Set((n.options ?? []).map((o) => o.id))
    if ((f.options ?? []).some((o) => !options.has(o.id))) return 'removing an option'
    if (f.relation && (n.relation?.targetPageId !== f.relation.targetPageId || (f.relation.twoWay && !n.relation?.twoWay))) return 'changing a relation'
    // how often people may vote, whether names show, open or closed (docs/adr/2901-*)
    if (f.type === 'votes' && JSON.stringify(cleanVotesConfig(f.votes)) !== JSON.stringify(cleanVotesConfig(n.votes))) return 'changing the settings of a vote'
  }
  return null
}
