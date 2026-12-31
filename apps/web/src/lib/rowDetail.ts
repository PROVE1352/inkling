import type { CollectionField, CollectionViewDTO, RowDTO, RowRefDTO, ViewConfig } from '@inkling/shared'
import { patchRowProps, revertRowProps, type FieldUndo } from './optimistic'

/** One database row with what its properties need to be shown and edited (GET /pages/:id/row?raw=1). */
export type RowDetail = {
  fields: CollectionField[]
  row: { id: string; props: Record<string, unknown> } & Pick<RowDTO, 'claim' | 'openQuestions'>
  refs?: Record<string, RowRefDTO>
  /** order and hidden properties of the first view with columns; null = no such view */
  view: Pick<ViewConfig, 'columnOrder' | 'hiddenFields'> | null
  /** guests only: names of the people in the row's cells */
  people?: Record<string, string>
}

type Bundle = {
  collection: { fields: CollectionField[]; views: Pick<CollectionViewDTO, 'type' | 'config'>[] }
  rows: ({ id: string; props: Record<string, unknown> } & Pick<RowDTO, 'claim' | 'openQuestions'>)[]
  refs?: Record<string, RowRefDTO>
  people?: Record<string, string>
}

/** The same thing out of a whole collection already in the cache: a row opened from its table. */
export function rowDetailFrom(bundle: Bundle | undefined, rowId: string): RowDetail | undefined {
  const row = bundle?.rows.find((r) => r.id === rowId)
  if (!bundle || !row) return undefined
  return {
    fields: bundle.collection.fields,
    row: { id: row.id, props: row.props, ...(row.claim ? { claim: row.claim } : {}), ...(row.openQuestions ? { openQuestions: row.openQuestions } : {}) },
    refs: bundle.refs,
    view: bundle.collection.views.find((v) => v.type !== 'form' && v.type !== 'chart')?.config ?? null,
    people: bundle.people,
  }
}

/** Optimistic edit of the row, undone like the rows of the collection cache (docs/adr/0853-*). */
export function patchRowDetail(d: RowDetail, props: Record<string, unknown>): { detail: RowDetail; undo: FieldUndo | null } {
  const r = patchRowProps([d.row], d.row.id, props)
  return { detail: { ...d, row: r.rows[0] }, undo: r.undo }
}

export function revertRowDetail(d: RowDetail, undo: FieldUndo): RowDetail {
  return { ...d, row: revertRowProps([d.row], undo)[0] }
}
