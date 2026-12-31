import assert from 'node:assert/strict'
import { it } from 'node:test'
import * as Y from 'yjs'
import { capUndoHistory } from './undoCap'

/** What capUndoHistory sees of an editor: the plugin's manager, and being put on the page again. */
function editorWith(um: Y.UndoManager) {
  const mounts = new Set<() => void>()
  const editor = {
    prosemirrorState: { plugins: [{ key: 'y-undo$', getState: () => ({ undoManager: um }) }] },
    onMount: (cb: () => void) => {
      mounts.add(cb)
      return () => void mounts.delete(cb)
    },
  } as unknown as Parameters<typeof capUndoHistory>[0]
  return { editor, mounts, again: () => { um.destroy(); mounts.forEach((f) => f()) } } // what y-prosemirror and BlockNote do
}

it('undo works on after the editor was taken off the page and put back, also for what was written before (docs/adr/3147-*)', () => {
  const doc = new Y.Doc()
  const text = doc.getText('t')
  const mine = {}
  const um = new Y.UndoManager(text, { trackedOrigins: new Set([mine]), captureTimeout: 0 })
  const { editor, mounts, again } = editorWith(um)
  const write = (s: string) => doc.transact(() => text.insert(text.length, s), mine)
  const off = capUndoHistory(editor)
  write('a')
  for (let i = 0; i < 3; i++) again()
  write('b')
  assert.equal(um.undoStack.length, 2, 'one step for each change, however often it came back')
  um.undo()
  assert.equal(text.toString(), 'a')
  um.redo()
  assert.equal(text.toString(), 'ab')
  um.undo()
  um.undo()
  assert.equal(text.toString(), '')
  off()
  assert.equal(mounts.size, 0)
})

it('the cap holds after the editor was put back', () => {
  const doc = new Y.Doc()
  const text = doc.getText('t')
  const um = new Y.UndoManager(text, { trackedOrigins: new Set([null]), captureTimeout: 0 })
  const { editor, again } = editorWith(um)
  capUndoHistory(editor, 5)
  again()
  for (let i = 0; i < 400; i++) text.insert(0, 'x')
  assert.ok(um.undoStack.length < 400, String(um.undoStack.length))
})

it('nothing comes back to a document that is gone', () => {
  const doc = new Y.Doc()
  const um = new Y.UndoManager(doc.getText('t'))
  const { editor, mounts } = editorWith(um)
  capUndoHistory(editor)
  doc.destroy()
  mounts.forEach((f) => f())
  assert.equal(um.trackedOrigins.has(um), false)
})
