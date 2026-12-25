// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// New tables start with a header row (docs/adr/2784-*), so the page shows what Markdown says.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { BlockNoteEditor } from '@blocknote/core'
import { insertSizedTable } from './tableQuickInput'

it('a new table: its first row is the header, in place of an empty line or below a written one', () => {
  const editor = BlockNoteEditor.create()
  assert.equal(insertSizedTable(editor, 3, 2), true)
  let [table] = editor.document
  assert.equal(table.type, 'table')
  assert.equal(table.content.headerRows, 1)
  assert.equal(table.content.headerCols, undefined)
  assert.deepEqual(table.content.rows.map((r) => r.cells.length), [3, 3])

  editor.replaceBlocks(editor.document, [{ type: 'paragraph', content: 'text' }])
  editor.setTextCursorPosition(editor.document[0].id, 'end')
  insertSizedTable(editor, 2, 4)
  assert.equal(editor.document[0].type, 'paragraph')
  table = editor.document[1]
  assert.equal(table.content.headerRows, 1)
  assert.equal(table.content.rows.length, 4)
})
