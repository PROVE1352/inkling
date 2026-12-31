import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type * as Y from 'yjs'
import { keyLetter } from '../../lib/databasePlace'
import { createCanvasUndo } from './canvasUndo'

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || el.matches('input, textarea, select'))

/** ⌘Z / ⇧⌘Z (Ctrl+Y) while the canvas, or nothing, has the focus. Returns `step` and `join` (createCanvasUndo). */
export function useCanvasUndo(
  doc: Y.Doc,
  cnodes: Y.Map<unknown>,
  cedges: Y.Map<unknown>,
  area: RefObject<HTMLElement | null>,
  enabled: boolean,
): { step: () => void; join: () => void } {
  const ref = useRef<ReturnType<typeof createCanvasUndo> | null>(null)

  useEffect(() => {
    const undo = createCanvasUndo(cnodes, cedges)
    ref.current = undo
    return () => {
      ref.current = null
      undo.um.destroy()
    }
  }, [doc, cnodes, cedges])

  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented || isTyping(e.target)) return
      const key = keyLetter(e)
      const redo = (key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)
      if (!redo && key !== 'z') return
      if (e.target !== document.body && !area.current?.contains(e.target as Node)) return
      e.preventDefault()
      const um = ref.current?.um
      if (redo) um?.redo()
      else um?.undo()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [area, enabled])

  const step = useCallback(() => ref.current?.step(), [])
  const join = useCallback(() => ref.current?.join(), [])
  return { step, join }
}
