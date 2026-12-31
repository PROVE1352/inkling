import type { RowHistoryCallDTO, RowHistoryRowDTO, RowUndoResultDTO } from '@inkling/shared'
import type { t as translate } from '../i18n'

/** Pure parts of the change history of rows (components/collection/RowHistoryModal.tsx). */

type T = typeof translate

/** Whether undoing this row's part of a call would do anything now, as far as the shown cells tell. */
export function rowCanUndo(r: RowHistoryRowDTO): boolean {
  if (r.event === 'added' || r.event === 'restored') return !r.trashed
  if (r.event === 'trashed') return r.trashed
  return !r.trashed && r.cells.some((c) => !c.blocked)
}

/** A call with more rows than are shown is offered: the rest may have something left. */
export function callCanUndo(c: RowHistoryCallDTO): boolean {
  return c.rows.some(rowCanUndo) || (c.rowCount > c.rows.length && !c.undone)
}

/** One button is enough where the call is a single cell. */
export function callIsOneCell(c: RowHistoryCallDTO): boolean {
  return c.rowCount === 1 && c.rows.length === 1 && c.rows[0].event === 'changed' && c.rows[0].cells.length === 1
}

/** What an undo did and what it left, for the toast. */
export function undoMessage(r: RowUndoResultDTO, t: T): string {
  const did = [
    r.cells ? t('rowHistory.didCells', { count: r.cells }) : '',
    r.rowsTrashed ? t('rowHistory.didTrash', { count: r.rowsTrashed }) : '',
    r.rowsRestored ? t('rowHistory.didRestore', { count: r.rowsRestored }) : '',
  ].filter(Boolean)
  const left = r.skippedCount ? t(r.skipped.every((s) => s.reason === 'changed') ? 'rowHistory.leftChanged' : 'rowHistory.left', { count: r.skippedCount }) : ''
  if (!did.length) return [t('rowHistory.didNothing'), left].filter(Boolean).join(' ')
  return [did.join(' '), left].filter(Boolean).join(' ')
}
