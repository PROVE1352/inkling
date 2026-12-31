// Keys, presses and the clipboard inside a database view block belong to the table (docs/adr/2831-*).
// Its box carries `data-own-keys`, as the PDF preview's does: the app's editor commands already leave such
// a box alone (lib/shortcuts/editorKeys.ts). What keeps them from the text around the box is databasePlace.ts. Two more
// pieces are needed:
//
// - `ownBlockEvents`: Tiptap's node view hands mousedown, copy, cut and paste that did not start in a
//   form field to ProseMirror, which then selects the block, takes the focus from the cell, and copies or
//   pastes blocks. Drags stay the editor's, so a block or a file can still be dropped around the table.
// - `databaseEntry`: Enter on the selected block moves into its table (Esc comes back out).
import { createExtension, type BlockNoteEditor } from '@blocknote/core'
import { entryOf, forgetClosedDatabase, watchDatabasePlace, worksInDatabaseOf } from './databasePlace'

type NodeViewLike = { stopEvent?: (e: Event) => boolean }

function elementOf(target: EventTarget | null): Element | null {
  const n = target as Node | null
  return n ? (n.nodeType === 1 ? (n as Element) : n.parentElement) : null
}

/** The event started in a box that takes its own keys, or on a button beside it (its icon included). */
export function inOwnBox(target: EventTarget | null): boolean {
  return !!elementOf(target)?.closest('[data-own-keys], [data-dbview-block] button')
}

export function ownBlockEvents<V extends NodeViewLike>(view: V): V {
  const base = view.stopEvent
  // the clipboard acts on the selection: text selected across a table is copied from the text, although the browser
  // may name a cell as the target
  const mine = (e: Event) => (/^(copy|cut|paste)$/.test(e.type) ? worksInDatabaseOf(e.target) : !/^(drag|drop)/.test(e.type))
  view.stopEvent = (e: Event) => (inOwnBox(e.target) && mine(e)) || !!base?.call(view, e)
  return view
}

export function databaseEntry() {
  return createExtension(({ editor }: { editor: BlockNoteEditor<any, any, any> }) => ({
    key: 'inklingDatabaseEntry',
    mount: ({ dom, signal }: { dom: HTMLElement; signal: AbortSignal }) => {
      watchDatabasePlace(dom.ownerDocument.defaultView ?? undefined)
      forgetClosedDatabase()
      // ⌘A and ⌘C in one go: ProseMirror reads the new selection a moment later, and the browser then copies the page as
      // it is drawn, which of a long table is only the rows in sight
      const readSelection = () => {
        const observer = (editor.prosemirrorView as { domObserver?: { forceFlush(): void; flush(): void } } | undefined)?.domObserver
        observer?.forceFlush()
        observer?.flush()
      }
      for (const type of ['copy', 'cut']) dom.addEventListener(type, readSelection, { capture: true, signal })
      dom.addEventListener(
        'keydown',
        (e) => {
          if (e.key !== 'Enter' || e.target !== dom || e.isComposing || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return
          const { selection } = editor.prosemirrorState
          const node = (selection as { node?: { type: { name: string } } }).node
          if (node?.type.name !== 'pageEmbed') return
          const el = editor.prosemirrorView?.nodeDOM(selection.from)
          const to = entryOf(el instanceof Element ? el.querySelector('[data-own-keys]') : null)
          if (!to) return
          e.preventDefault()
          e.stopImmediatePropagation()
          to.focus() // the selection goes with it (databasePlace.ts)
        },
        { capture: true, signal },
      )
    },
  }))()
}
