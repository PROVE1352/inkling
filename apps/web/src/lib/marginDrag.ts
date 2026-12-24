import { useEffect, type RefObject } from 'react'

// Selecting text by dragging from the blank around it: under the last line, or in the side margins.
// The browser anchors such a drag outside the editor. ProseMirror ignores a selection that is not wholly
// its own, so nothing was marked and Backspace deleted nothing, most often when dragging upwards from
// below the text. Here the drag is turned into an editor selection between the nearest text positions.

export interface TextBox {
  left: number
  right: number
  top: number
  bottom: number
}

/** The point inside the text box that stands for a pointer outside it: the end of the text below it, the start above. */
export function pointInText(x: number, y: number, box: TextBox): { left: number; top: number } {
  if (y >= box.bottom) return { left: box.right - 1, top: box.bottom - 1 }
  if (y <= box.top) return { left: box.left + 1, top: box.top + 1 }
  return { left: Math.max(box.left + 1, Math.min(x, box.right - 1)), top: y }
}

type Doc = { content: { size: number }; resolve(pos: number): { parent: { inlineContent: boolean } } }

/** The text position nearest to `pos`: a point past a line's end can answer with the gap between blocks. */
export function textPosNear(doc: Doc, pos: number, reach = 12): number | null {
  for (let d = 0; d <= reach; d++) {
    for (const p of d ? [pos - d, pos + d] : [pos]) {
      if (p >= 0 && p <= doc.content.size && doc.resolve(p).parent.inlineContent) return p
    }
  }
  return null
}

type View = {
  dom: HTMLElement
  state: { doc: Doc }
  posAtCoords(p: { left: number; top: number }): { pos: number } | null
}
type EditorLike = {
  prosemirrorView?: unknown
  _tiptapEditor: unknown
}

/** Controls, pictures and other parts of the page body that have their own press. */
const OWN_PRESS = 'button, a, input, textarea, select, label, summary, img, video, iframe, svg, [role], [contenteditable], [draggable="true"], .nd-doc-head'
/** Moves shorter than this are a click. */
const THRESHOLD = 4
const EDGE = 28

export function useMarginDrag(bodyRef: RefObject<HTMLElement | null>, editor: EditorLike | null, enabled: boolean): void {
  useEffect(() => {
    const body = bodyRef.current
    if (!body || !editor || !enabled) return
    let stop: (() => void) | null = null

    const onDown = (e: MouseEvent) => {
      const view = editor.prosemirrorView as View | undefined
      const target = e.target as Element
      if (e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || !view?.dom.isConnected) return
      if (view.dom.contains(target)) return
      const own = target.closest(OWN_PRESS)
      if (own && own !== body && body.contains(own)) return
      if (e.clientX >= body.getBoundingClientRect().left + body.clientWidth) return // the scrollbar
      const textBox = () => (view.dom.querySelector('.bn-block-group') ?? view.dom).getBoundingClientRect()
      if (e.clientY < textBox().top) return
      const posAt = (x: number, y: number) => {
        const hit = view.posAtCoords(pointInText(x, y, textBox()))
        return hit && textPosNear(view.state.doc, hit.pos)
      }
      const anchor = posAt(e.clientX, e.clientY)
      if (anchor === null) return

      let last = { x: e.clientX, y: e.clientY }
      let dragging = false
      let raf = 0
      const select = () => {
        const head = posAt(last.x, last.y)
        if (head === null) return
        const tiptap = editor._tiptapEditor as { commands: { setTextSelection(range: { from: number; to: number }): boolean } }
        tiptap.commands.setTextSelection({ from: anchor, to: head })
      }
      const scroll = () => {
        const r = body.getBoundingClientRect()
        const d = last.y < r.top + EDGE ? last.y - r.top - EDGE : last.y > r.bottom - EDGE ? last.y - r.bottom + EDGE : 0
        if (d) {
          body.scrollTop += d / 3
          select()
        }
        raf = requestAnimationFrame(scroll)
      }
      const onMove = (m: MouseEvent) => {
        last = { x: m.clientX, y: m.clientY }
        if (!dragging) {
          if (Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < THRESHOLD) return
          dragging = true
          view.dom.focus({ preventScroll: true })
          raf = requestAnimationFrame(scroll)
        }
        select()
      }
      // the browser's own selection, which would start outside the editor
      const noNative = (s: Event) => s.preventDefault()
      stop = () => {
        cancelAnimationFrame(raf)
        document.removeEventListener('selectstart', noNative, true)
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        stop = null
      }
      const onUp = () => stop?.()
      document.addEventListener('selectstart', noNative, true)
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)
    }

    body.addEventListener('mousedown', onDown)
    return () => {
      body.removeEventListener('mousedown', onDown)
      stop?.()
    }
  }, [bodyRef, editor, enabled])
}
