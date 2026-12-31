// ⌘A in a table of the page text takes the text of that cell; pressed again, the table; and again, the whole page
// (docs/adr/2954-*). Part of the editor chunk (imports BlockNote). Like tableQuickInput.ts it listens on the
// editor's element in the capture phase and leaves the key alone unless the caret is in a table.
import { createExtension } from '@blocknote/core'
import type { InklingEditor } from '../components/CollabEditor'
import { targetKind } from './shortcuts/keys'

type PMNode = { type: { name: string }; nodeSize: number; childCount: number; child(i: number): PMNode }
type Pos = { pos: number; depth: number; node(d: number): PMNode; start(d: number): number; end(d: number): number }
type Selection = { $from: Pos; $to: Pos; ranges?: readonly unknown[]; constructor: unknown }
type SelectionClass = { fromJSON(doc: unknown, json: unknown): Selection }

/** The base class of a selection: its fromJSON knows every kind, the cell selection of prosemirror-tables too (not a dependency of the app). */
function baseClass(sel: Selection): SelectionClass {
  let c = sel.constructor as object
  for (let up = Object.getPrototypeOf(c); up && up !== Function.prototype; up = Object.getPrototypeOf(c)) c = up
  return c as unknown as SelectionClass
}

/** Depth of the table a position is in, 0 for none. */
function tableDepth($p: Pos): number {
  let d = $p.depth
  while (d > 0 && $p.node(d).type.name !== 'table') d--
  return d
}

/** All text of the cell the selection is inside of; null when it is not inside one cell, or has all of its text already. */
export function wholeCell(doc: unknown, sel: Selection): Selection | null {
  const { $from, $to } = sel
  const table = tableDepth($from)
  const d = table + 2 // table > row > cell
  if (!table || 'isColSelection' in (sel as object) || $from.depth <= d || $to.depth <= d || $from.start(d) !== $to.start(d)) return null
  // from the first paragraph of the cell to the end of its last one
  const anchor = $from.start(d) + 1
  const head = $from.end(d) - 1
  if ($from.pos <= anchor && $to.pos >= head) return null
  return baseClass(sel).fromJSON(doc, { type: 'text', anchor, head })
}

/** Every cell of the table the selection starts in; null when it is in no table, or has them all already. */
export function wholeTable(doc: unknown, sel: Selection): Selection | null {
  const d = tableDepth(sel.$from)
  if (!d) return null
  const table = sel.$from.node(d)
  let cells = 0
  let at = sel.$from.start(d)
  let last = -1
  const first = at + 1
  for (let r = 0; r < table.childCount; r++) {
    const row = table.child(r)
    let cell = at + 1
    for (let c = 0; c < row.childCount; c++) {
      last = cell
      cell += row.child(c).nodeSize
      cells++
    }
    at += row.nodeSize
  }
  if (last < 0) return null
  const corner = baseClass(sel).fromJSON(doc, { type: 'cell', anchor: first, head: last })
  // full rows from the first to the last: a merged cell at the corner would leave a column out
  const cls = corner.constructor as { rowSelection?: (a: unknown, b: unknown) => Selection }
  const { $anchorCell, $headCell } = corner as unknown as { $anchorCell: unknown; $headCell: unknown }
  const all = cls.rowSelection?.($anchorCell, $headCell) ?? corner
  const has = 'isColSelection' in (sel as object) && sel.ranges?.length === cells
  return has ? null : all
}

export function tableSelectAll() {
  return createExtension(({ editor }: { editor: InklingEditor }) => ({
    key: 'inklingTableSelectAll',
    mount: ({ dom, signal }: { dom: HTMLElement; signal: AbortSignal }) => {
      dom.addEventListener(
        'keydown',
        (e) => {
          if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'a') return
          // a field, or a database that stands in the page, has its own
          if (e.defaultPrevented || e.isComposing || targetKind(e.target) === 'field' || (e.target as Element).closest?.('[data-own-keys]')) return
          const view = editor.prosemirrorView
          if (!editor.isEditable || !view?.hasFocus()) return
          const sel = view.state.selection as unknown as Selection
          const all = wholeCell(view.state.doc, sel) ?? wholeTable(view.state.doc, sel)
          if (!all) return
          e.preventDefault()
          e.stopImmediatePropagation()
          view.dispatch(view.state.tr.setSelection(all as never))
        },
        { capture: true, signal },
      )
    },
  }))()
}
