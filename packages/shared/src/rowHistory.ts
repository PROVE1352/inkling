import { z } from 'zod'
import type { FieldType, RowRefDTO } from './index'

/** What was done to the rows of a database, and undoing it (docs/adr/2820-* .. 2823-*). */

/** `row_changes.cells`: per field id `[old, new, field type then]`, plus 1 when the values were too large to keep. */
export type RowCells = Record<string, [old: unknown, now: unknown, type: string, large?: 1]>

/** Id of the title in RowCells and in `fields` of an undo. */
export const ROW_TITLE_CELL = 'title'

export type RowHistoryEvent = 'changed' | 'added' | 'trashed' | 'restored'
export type RowHistorySource = 'web' | 'mcp' | 'api' | 'automation'

/** Why a cell or row was left as it is. */
export type RowUndoSkipReason =
  /** someone wrote it after this call: it is not overwritten */
  | 'changed'
  /** it already is as it was before the call */
  | 'already'
  | 'property_deleted'
  | 'type_changed'
  /** the option, member or linked row the old value names is gone */
  | 'value_gone'
  | 'too_large'
  /** an agent would start a task again while something before it is not done (docs/adr/3173-*) */
  | 'waits'
  /** the edit lock or the access level does not allow this row */
  | 'locked'
  /** a row made by the call has pages under it now */
  | 'has_subpages'

export interface RowHistoryCellDTO {
  fieldId: string
  /** The property's name now ("" for the title). */
  name: string
  type: FieldType | 'title'
  /** Values as GET /pages/:id/collection serves them: relation cells hold only links the reader sees. */
  before: unknown
  after: unknown
  beforeText: string
  afterText: string
  /** Sides whose option, member or row is gone, or whose value was too large to keep. */
  gone?: ('before' | 'after')[]
  /** Absent = undoing works now. */
  blocked?: RowUndoSkipReason
}

export interface RowHistoryRowDTO {
  pageId: string
  title: string
  /** The row is in the trash now. */
  trashed: boolean
  event: RowHistoryEvent
  cells: RowHistoryCellDTO[]
  /** Changed cells of properties that were deleted since: counted, never shown. */
  deletedProperties?: number
}

/** Everything one call did in the database: one MCP tool call, one request, one automation run. */
export interface RowHistoryCallDTO {
  call: string
  at: string
  actor: { id: string; name: string } | null
  via: string | null
  /** The run or worker inside the connection, as it named itself (at most 80 characters). Unchecked text: a label, not an identity. */
  agent?: string
  /** The label names a task this connection made (workerTag). */
  run?: boolean
  source: RowHistorySource
  /** The call this one undid. */
  undoOf: string | null
  /** It was undone (as a whole or in part) and that undo stands. */
  undone: boolean
  /** Made by the asking connection (agents undo only their own). */
  mine: boolean
  /** Rows of the call the reader sees; `rows` holds the first of them. */
  rowCount: number
  rows: RowHistoryRowDTO[]
}

export interface RowHistoryDTO {
  collectionId: string
  calls: RowHistoryCallDTO[]
  refs: Record<string, RowRefDTO>
  /** `before` of the next page, null at the end. */
  next: string | null
  /** The newest changes are still being stored: the list is not complete yet. Absent = it is. */
  behind?: true
}

export const rowHistoryQuerySchema = z.object({
  before: z.string().regex(/^\d{1,18}$/).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
  /** Only this call, with up to 200 of its rows. */
  call: z.uuid().toLowerCase().optional(),
})

export const undoRowsSchema = z.object({
  /** A call id from the history, or "last": the caller's newest call here that is not undone yet. */
  call: z.union([z.literal('last'), z.uuid().toLowerCase()]),
  /** Only this row of the call (when the route names the database). */
  rowId: z.uuid().toLowerCase().optional(),
  /** Only these cells (field ids, "title"). */
  fields: z.array(z.string().min(1).max(40)).min(1).max(200).optional(),
})

export interface RowUndoSkipDTO {
  pageId: string
  title: string
  /** Property name; absent when the whole row was left ("" = title). */
  field?: string
  reason: RowUndoSkipReason
}

export interface RowUndoResultDTO {
  /** The call that was undone. */
  call: string
  /** The undo's own call id (undo it to bring the change back); null when nothing was written. */
  undoCall: string | null
  cells: number
  rowsTrashed: number
  rowsRestored: number
  skippedCount: number
  /** The first 50. */
  skipped: RowUndoSkipDTO[]
}
