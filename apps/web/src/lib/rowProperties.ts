import type { CollectionField, ViewConfig } from '@inkling/shared'
import { orderedFields } from './collection'

/** Properties shown under a row's title before "show more". */
export const ROW_PROPS_SHOWN = 5

/**
 * The properties under a row page's title: the order and the hidden properties of the database's
 * first view that has columns (`RowDetail.view`; forms and charts have none). A property someone hid there is not
 * brought back on every row; the side panel still lists all of them.
 */
export function rowPropertyFields(
  fields: CollectionField[],
  view: Pick<ViewConfig, 'columnOrder' | 'hiddenFields'> | null,
): CollectionField[] {
  return view ? orderedFields(fields, view) : fields
}

/** The ones to draw, and how many the "show more" button stands for. */
export function splitRowProperties(
  fields: CollectionField[],
  expanded: boolean,
): { shown: CollectionField[]; more: number } {
  const more = Math.max(0, fields.length - ROW_PROPS_SHOWN)
  return { shown: expanded ? fields : fields.slice(0, ROW_PROPS_SHOWN), more }
}
