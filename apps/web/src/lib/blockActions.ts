// What the block handle menu and the text toolbar act on, and how they run the editor's own commands
// (lib/shortcuts/editorKeys.ts: the same ones as the command palette and the keys) on it.
import type { InklingEditor } from '../components/CollabEditor'
import { runEditorCommand } from './shortcuts/editorKeys'
import { blockTargets, type TargetEditor } from './blockTargets'

/** Turns the handle's block (or every selected block, when it is one of them) into another kind. */
export function turnBlocksInto(ed: InklingEditor, blockId: string, command: string): void {
  const ids = blockTargets(ed as unknown as TargetEditor, blockId)
  ed.focus()
  for (const id of ids) {
    if (!ed.getBlock(id)) continue
    ed.setTextCursorPosition(id, 'end')
    runEditorCommand(ed, command)
  }
}

/** The handle's block (or the selected blocks, when it is one of them) again right below. */
export function duplicateBlocks(ed: InklingEditor, blockId: string): void {
  const ids = blockTargets(ed as unknown as TargetEditor, blockId)
  ed.focus()
  // a selection that holds the block stays: the command copies all of it
  if (ids.length === 1) ed.setTextCursorPosition(blockId, 'end')
  runEditorCommand(ed, 'editor.duplicateBlock')
}
