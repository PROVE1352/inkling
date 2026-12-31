import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RowHistoryCallDTO, RowHistoryRowDTO, RowUndoResultDTO } from '@inkling/shared'
import { callCanUndo, callIsOneCell, rowCanUndo, undoMessage } from './rowHistory'

const cell = (blocked?: 'changed') => ({ fieldId: 'a', name: 'A', type: 'text' as const, before: 'x', after: 'y', beforeText: 'x', afterText: 'y', ...(blocked ? { blocked } : {}) })
const row = (over: Partial<RowHistoryRowDTO> = {}): RowHistoryRowDTO => ({ pageId: 'p', title: 'P', trashed: false, event: 'changed', cells: [cell()], ...over })
const call = (over: Partial<RowHistoryCallDTO> = {}): RowHistoryCallDTO => ({ call: 'c', at: '', actor: null, via: null, source: 'web', undoOf: null, undone: false, mine: true, rowCount: 1, rows: [row()], ...over })

describe('row history', () => {
  it('offers undo only where it would do something', () => {
    assert.equal(rowCanUndo(row()), true)
    assert.equal(rowCanUndo(row({ cells: [cell('changed')] })), false)
    assert.equal(rowCanUndo(row({ trashed: true })), false, 'cells of a row in the trash stay')
    assert.equal(rowCanUndo(row({ event: 'added', cells: [] })), true)
    assert.equal(rowCanUndo(row({ event: 'added', cells: [], trashed: true })), false)
    assert.equal(rowCanUndo(row({ event: 'trashed', cells: [], trashed: true })), true)
    assert.equal(callCanUndo(call({ rows: [row({ cells: [cell('changed')] })] })), false)
    assert.equal(callCanUndo(call({ rows: [row({ cells: [cell('changed')] })], rowCount: 9 })), true)
  })

  it('one cell needs one button', () => {
    assert.equal(callIsOneCell(call()), true)
    assert.equal(callIsOneCell(call({ rows: [row({ cells: [cell(), cell()] })] })), false)
    assert.equal(callIsOneCell(call({ rowCount: 2 })), false)
  })

  it('says what went back and what stayed', () => {
    const t = ((k: string, v?: { count?: number }) => (v ? `${k}:${v.count}` : k)) as never
    const r: RowUndoResultDTO = { call: 'c', undoCall: 'u', cells: 2, rowsTrashed: 0, rowsRestored: 1, skippedCount: 1, skipped: [{ pageId: 'p', title: '', field: 'A', reason: 'changed' }] }
    assert.equal(undoMessage(r, t), 'rowHistory.didCells:2 rowHistory.didRestore:1 rowHistory.leftChanged:1')
    assert.equal(undoMessage({ ...r, cells: 0, rowsRestored: 0, skipped: [{ ...r.skipped[0], reason: 'locked' }] }, t), 'rowHistory.didNothing rowHistory.left:1')
  })
})
