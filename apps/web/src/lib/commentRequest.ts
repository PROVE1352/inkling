// "Comment on this block" from the editor (the block handle menu, the text toolbar). The write box is in the
// right panel, which mounts only when PageView opens it, so the request waits here until the panel takes it —
// the same way as lib/propsFocus.ts. CommentBadges, always there on a page, opens the panel as a badge does.

const EVENT = 'inkling:comment-block'
let pending: string | null = null

export function requestBlockComment(blockId: string): void {
  pending = blockId
  window.dispatchEvent(new Event(EVENT))
}

/** The block waiting for a write box, if any; `take` clears it. */
export function pendingBlockComment(take = false): string | null {
  const id = pending
  if (take) pending = null
  return id
}

export function onBlockCommentRequest(fn: () => void): () => void {
  window.addEventListener(EVENT, fn)
  return () => window.removeEventListener(EVENT, fn)
}
