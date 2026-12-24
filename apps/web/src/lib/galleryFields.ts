import type { CollectionField, ViewConfig } from '@inkling/shared'
import { orderedFields } from './collection'

/** Properties a gallery card shows until someone chooses them. */
export const GALLERY_DEFAULT_FIELDS = 2

/**
 * The properties on a gallery card: the chosen ones (an empty choice means none), or the view's first
 * two shown properties while nobody has chosen.
 */
export function galleryCardFields(fields: CollectionField[], config: ViewConfig): CollectionField[] {
  if (!config.cardFieldIds) return orderedFields(fields, config).slice(0, GALLERY_DEFAULT_FIELDS)
  const byId = new Map(fields.map((f) => [f.id, f]))
  return config.cardFieldIds.map((id) => byId.get(id)).filter((f): f is CollectionField => !!f)
}
