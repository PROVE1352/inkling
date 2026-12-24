/** The parts of BlockNote's editor read here (kept structural so the logic is testable in Node). */
export type TargetEditor = {
  getSelection(): { blocks: { id: string }[] } | undefined
  getTextCursorPosition(): { block: { id: string } }
}

/** The blocks a handle menu acts on: the selected ones when its block is among them, else that block alone. */
export function blockTargets(ed: Pick<TargetEditor, 'getSelection'>, blockId: string): string[] {
  const selected = ed.getSelection()?.blocks.map((b) => b.id) ?? []
  return selected.includes(blockId) ? selected : [blockId]
}

/** The block a comment on the selected text goes to: comments belong to a block, so the first one selected. */
export function commentTarget(ed: TargetEditor): string {
  return ed.getSelection()?.blocks[0]?.id ?? ed.getTextCursorPosition().block.id
}

/** Commands of "Turn into", in the slash menu's order, with the slash item whose name and icon they share. */
export const TURN_INTO = [
  { command: 'editor.paragraph', item: 'paragraph', type: 'paragraph' },
  { command: 'editor.heading1', item: 'heading', type: 'heading', level: 1 },
  { command: 'editor.heading2', item: 'heading_2', type: 'heading', level: 2 },
  { command: 'editor.heading3', item: 'heading_3', type: 'heading', level: 3 },
  { command: 'editor.bulletList', item: 'bullet_list', type: 'bulletListItem' },
  { command: 'editor.numberedList', item: 'numbered_list', type: 'numberedListItem' },
  { command: 'editor.checkList', item: 'check_list', type: 'checkListItem' },
  { command: 'editor.toggleList', item: 'toggle_list', type: 'toggleListItem' },
] as const

/** Is the block already of this kind? (a toggle heading is not a plain heading) */
export function isKind(block: { type: string; props?: Record<string, unknown> }, kind: (typeof TURN_INTO)[number]): boolean {
  if (block.type !== kind.type) return false
  return !('level' in kind) || (block.props?.level === kind.level && !block.props?.isToggleable)
}
