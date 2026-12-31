import type { InklingEditor } from '../components/CollabEditor'
import { placeInCell } from './cellImages'

/** The block of this editor's own document that `el` is in; one drawn inside a block (a page shown in the page) is not. */
function blockOf(editor: InklingEditor, el: Element | null) {
  for (let at = el?.closest('[data-id]'); at; at = at.parentElement?.closest('[data-id]')) {
    const block = at.closest('.bn-editor') === editor.domElement && editor.getBlock(at.getAttribute('data-id')!)
    if (block) return block
  }
  return undefined
}

/** Whether the text of a block can hold a link: not a picture, a line, a table (its cells do) or code. */
function takesLink(editor: InklingEditor, type: string): boolean {
  const node = editor.pmSchema.nodes[type]
  return !!node?.inlineContent && !node.spec.code
}

/**
 * A sidebar page dropped on the body (AppDnd): its link goes to the end of the block under the pointer, in a table to
 * the cell. Below a block that holds no link it gets a line of its own; written into such a block it would replace it.
 */
export function dropPageLink(editor: InklingEditor, link: { href: string; title: string }, at: { x: number; y: number }): void {
  const content = [{ type: 'link' as const, href: link.href, content: link.title }, ' ']
  // all elements there: the preview that follows the pointer is the topmost
  const under = document.elementsFromPoint(at.x, at.y).find((el) => editor.domElement?.contains(el) && blockOf(editor, el)) ?? null
  const cell = placeInCell(editor, under, at.x, at.y)
  const block = blockOf(editor, under) ?? editor.document.at(-1)
  if (cell !== null) {
    editor._tiptapEditor.commands.setTextSelection(cell)
    editor.insertInlineContent(content)
  } else if (block && !takesLink(editor, block.type)) {
    const [line] = editor.insertBlocks([{ type: 'paragraph', content }], block, 'after')
    editor.setTextCursorPosition(line, 'end')
  } else {
    if (block) editor.setTextCursorPosition(block, 'end')
    editor.insertInlineContent(content)
  }
  editor.focus()
}
