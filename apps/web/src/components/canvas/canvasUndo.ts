import * as Y from 'yjs'
import { trimUndoStack, UNDO_LIMIT } from '../../lib/undoCap'
import { GONE_ORIGIN } from './keepParts'

// Origin of Yjs transactions created by local canvas edits. When an observe callback sees this origin,
// the change is our own echo and is ignored — only remote changes are reflected back on screen.
export const LOCAL_ORIGIN = Symbol('inkling-canvas-local')

/** Undo and redo of this person's own canvas edits; other people's stay (docs/adr/2710-*). */
export function createCanvasUndo(cnodes: Y.Map<unknown>, cedges: Y.Map<unknown>) {
  const um = new Y.UndoManager([cnodes, cedges], { trackedOrigins: new Set([LOCAL_ORIGIN, GONE_ORIGIN]) })
  um.on('stack-item-added', () => {
    if (um.undoStack.length > UNDO_LIMIT) trimUndoStack(um)
  })
  let open = false
  return {
    um,
    /** What is written next goes on with the last step, however long ago that was: words typed without a rest. */
    join() {
      if (um.lastChange > 0) um.lastChange = Date.now()
    },
    /** What is written from here to the end of this tick is one undo step, apart from what came before. */
    step() {
      if (open) return
      open = true
      um.stopCapturing()
      queueMicrotask(() => (open = false))
    },
  }
}
