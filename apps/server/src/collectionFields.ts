import { createHash } from 'node:crypto'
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
