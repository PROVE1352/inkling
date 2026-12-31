// The blocks comments are written on, looked up in the open document in one pass (docs/adr/2652-*).

/** Minimal structural view of a ProseMirror node (same idea as lib/docOutline.ts). */
type Node = {
  type: { name: string }
  attrs: Record<string, unknown>
  isText: boolean
  text?: string
  inlineContent: boolean
  childCount: number
  child: (i: number) => Node
}

function inlineText(content: Node): string {
  let out = ''
  for (let i = 0; i < content.childCount; i++) {
    const n = content.child(i)
    if (n.isText) out += n.text ?? ''
    else if (n.type.name === 'mention') out += `@${String(n.attrs.label ?? '')}`
    else if (n.type.name === 'inlineImage') out += ` ${String(n.attrs.name ?? '')} `
    else if (n.type.name === 'hardBreak') out += ' '
  }
  return out
}

/** Block id → its own text, for the asked ids that are in the document. An id that is missing was deleted. */
export function lookupBlocks(doc: Node, ids: ReadonlySet<string>): Map<string, string> {
  const found = new Map<string, string>()
  const visit = (node: Node) => {
    const id = node.attrs.id
    if (typeof id === 'string' && ids.has(id)) {
      const content = node.childCount > 0 ? node.child(0) : null
      found.set(id, content?.inlineContent ? inlineText(content) : '')
    }
    for (let i = 0; i < node.childCount && found.size < ids.size; i++) {
      const child = node.child(i)
      if (!child.inlineContent && !child.isText) visit(child)
    }
  }
  if (ids.size > 0) visit(doc)
  return found
}
