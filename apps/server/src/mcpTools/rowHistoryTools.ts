import type { RowHistoryCallDTO, RowHistoryCellDTO, RowHistoryDTO, RowHistoryRowDTO, RowUndoResultDTO, RowUndoSkipReason } from '@inkling/shared'
import { workerTag } from '@inkling/shared'
import { call } from './core'
import type { ToolCtx } from './core'
import { cleanText } from './trust'

/**
 * The row history for agents (docs/adr/2820-* .. 2823-*), behind list_versions and restore_version: a row or
 * a database there means its cells, not a body. No tool of its own, so the tool list stays as short.
 */

const minute = (iso: string) => `${iso.slice(0, 16)}Z`
const title = (t: string) => cleanText(t.trim() || 'Untitled')

const SKIP_TEXT: Record<RowUndoSkipReason, string> = {
  changed: 'changed since, kept',
  already: 'already back',
  property_deleted: 'the property is deleted',
  type_changed: 'the property has another type now',
  value_gone: 'its old option, person or row is gone',
  too_large: 'too large, the old value was not kept',
  waits: 'something before it is not done, so it is not started again',
  locked: 'you may not edit this row, or another agent has claimed it',
  has_subpages: 'the row has pages under it',
}

function side(c: RowHistoryCellDTO, which: 'before' | 'after'): string {
  const text = cleanText(which === 'before' ? c.beforeText : c.afterText)
  if (text) return text.length > 60 ? `${text.slice(0, 59)}…` : text
  return c.gone?.includes(which) ? '(gone)' : '(empty)'
}

function rowLine(r: RowHistoryRowDTO): string {
  const cells = r.cells.map((c) => `${c.type === 'title' ? 'Title' : cleanText(c.name)}: ${side(c, 'before')} → ${side(c, 'after')}`)
  if (r.deletedProperties) cells.push(`${r.deletedProperties} deleted propert${r.deletedProperties === 1 ? 'y' : 'ies'}`)
  const what = r.event === 'changed' ? '' : `${r.event} `
  return `  ${what}${r.pageId.slice(0, 8)} ${title(r.title)}${cells.length ? ` | ${cells.join('; ')}` : ''}`
}

function callLines(c: RowHistoryCallDTO): string[] {
  const by = `${c.mine ? 'this connection' : `${c.actor ? cleanText(c.actor.name) : 'unknown'}${c.via ? ` via ${cleanText(c.via)}` : ''}`}${cleanText(workerTag(c.agent, c.run))}`
  const flags = [c.undoOf ? `undo of ${c.undoOf.slice(0, 8)}` : '', c.undone ? 'undone' : ''].filter(Boolean)
  const more = c.rowCount - c.rows.length
  return [
    `${c.call} | ${minute(c.at)} | by ${by} | ${c.rowCount} row${c.rowCount === 1 ? '' : 's'}${flags.length ? ` | ${flags.join(', ')}` : ''}`,
    ...c.rows.map(rowLine),
    ...(more > 0 ? [`  … ${more} more`] : []),
  ]
}

const LATE = 'The newest changes are still being stored and may be missing here; call this again in a few seconds.'

/** The history of a row or database: `lines` (member-written, null when nothing is kept) and a note of ours. `all`: 50 calls instead of 10. */
export async function rowHistoryLines(ctx: ToolCtx, pageId: string, all: boolean): Promise<{ lines: string[] | null; late: string[] }> {
  const h = (await call(ctx, 'GET', `/api/pages/${pageId}/row-history`, { query: { limit: all ? '50' : '10' } })).json() as RowHistoryDTO
  const late = h.behind ? [LATE] : []
  if (!h.calls.length) return { lines: null, late }
  return { lines: [...h.calls.flatMap(callLines), ...(h.next ? [`… older changes not listed${all ? '' : ' (all=true lists up to 50)'}`] : [])], late }
}

export const ROW_HISTORY_NEXT =
  'Next: restore_version(pageId, version=<call id>) undoes one call, "last" = this connection\'s newest. Only its own calls; cells changed since are kept.'

/** restore_version on a row or database. */
export async function undoRowsText(ctx: ToolCtx, pageId: string, version: string): Promise<string> {
  const r = (await call(ctx, 'POST', `/api/pages/${pageId}/row-history/undo`, { json: { call: version } })).json() as RowUndoResultDTO
  const did = [
    r.cells ? `${r.cells} cell${r.cells === 1 ? '' : 's'} back` : '',
    r.rowsTrashed ? `${r.rowsTrashed} row${r.rowsTrashed === 1 ? '' : 's'} to the trash` : '',
    r.rowsRestored ? `${r.rowsRestored} row${r.rowsRestored === 1 ? '' : 's'} out of the trash` : '',
  ].filter(Boolean)
  const lines = [did.length ? `Undone (call ${r.call}): ${did.join(', ')}.` : `Nothing was undone (call ${r.call}).`]
  if (r.skippedCount) {
    const shown = r.skipped.slice(0, 20).map((s) => `- ${s.pageId.slice(0, 8)} "${title(s.title)}"${s.field === undefined ? '' : ` ${s.field === '' ? 'Title' : cleanText(s.field)}`}: ${SKIP_TEXT[s.reason]}`)
    lines.push(`Left as they are (${r.skippedCount}):`, ...shown, ...(r.skippedCount > shown.length ? [`- … ${r.skippedCount - shown.length} more`] : []))
  }
  if (r.undoCall) lines.push(`restore_version(pageId, version=${r.undoCall}) brings the change back.`)
  return lines.join('\n')
}
