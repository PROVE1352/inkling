// Columns of the list view on a wide screen: every row puts a property at the same place.
// The widths come from the values themselves, estimated from their text, so nothing is measured in the DOM,
// and they do not change while a long list scrolls.
import type { CollectionField } from '@inkling/shared'
import { fileItems, isPictureItem } from '@inkling/shared'
import { formatValue } from './collection'

export interface ListColumn {
  field: CollectionField
  /** px at 100 % zoom; the view turns it into rem */
  width: number
}

/** Space between two columns (gap-x-3). */
export const LIST_GAP = 12
/** A longer value ends in "…", further tags drop off. */
const MAX = 176
const MIN = 16
/** Less room than this is no column. */
const MIN_CUT = 64
/** The values take at most this share of the row; the title has the rest. */
const SHARE = 0.6
/** Rows read for the widths: a very long list need not be read to its end. */
const SAMPLE = 2000

const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)

/** Width of a 12 px text: Hangul, kana and Han characters are about one em, the rest about 0.6. */
export function textWidth(s: string): number {
  let w = 0
  for (const c of s) w += c >= '\u1100' ? 11.5 : 7.2
  return Math.ceil(w - 0.01)
}

function valueWidth(f: CollectionField, value: unknown, memberName: (id: string) => string): number {
  if (f.type === 'checkbox' || typeof value === 'boolean') return MIN
  // the titles behind a relation are not known here
  if (f.type === 'relation') return MAX
  // three small pictures or names, then how many more (cells/FilesCell.tsx)
  if (f.type === 'files') {
    const items = fileItems(value)
    return items.slice(0, 3).reduce((w, x) => w + (isPictureItem(x) ? 20 : textWidth(x.name) + 16) + 4, items.length > 3 ? 18 : -4)
  }
  const text = formatValue(f, value, memberName)
  if (f.type === 'select') return text ? textWidth(text) + 14 : 0
  if (f.type === 'multiSelect') return text ? text.split(', ').reduce((w, name) => w + textWidth(name) + 18, -4) : 0
  if (f.type === 'person' || f.type === 'createdBy' || f.type === 'editedBy') return textWidth(text) + 28
  return textWidth(text)
}

/**
 * The properties that fit, in the view's order, each with one width for all rows. A property no row has a
 * value for takes no room. When there is not enough room, the last one is cut short and
 * the rest are left out.
 */
export function listColumns(
  fields: CollectionField[],
  rows: { props: Record<string, unknown> }[],
  listWidth: number,
  memberName: (id: string) => string,
): ListColumn[] {
  const read = rows.length > SAMPLE ? rows.slice(0, SAMPLE) : rows
  const out: ListColumn[] = []
  let room = listWidth * SHARE - LIST_GAP // the gap after the title
  for (const field of fields) {
    let width = 0
    for (const r of read) {
      const v = r.props[field.id]
      if (!isEmpty(v)) width = Math.max(width, valueWidth(field, v, memberName))
      if (width >= MAX) break
    }
    if (width === 0) continue
    width = Math.min(MAX, Math.max(MIN, width))
    // the last one may be cut short: one long note must not hide the notes of all rows
    if (width > room) {
      if (room >= MIN_CUT) out.push({ field, width: Math.floor(room) })
      break
    }
    room -= width + LIST_GAP
    out.push({ field, width })
  }
  return out
}

/** Numbers stand under each other by their last digit. */
export const endsAtRight = (f: CollectionField) => f.type === 'number' || (f.type === 'rollup' && !['earliest', 'latest', 'showUnique'].includes(f.rollup?.fn ?? ''))
