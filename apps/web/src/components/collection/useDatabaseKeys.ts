import { useEffect, useRef, type RefObject } from 'react'
import { isUndoKey } from '../../lib/pdfFile'
import { targetKind } from '../../lib/shortcuts/keys'

/**
 * ⌘Z on the database's own page (docs/adr/2954-*). There is no page text here for it to reach, so it is the
 * table's wherever the focus is in the view, or on nothing (a menu that closed, a row that is gone). A field
 * keeps its own undo while something was typed in it; one that was only opened (a new row opens its name by
 * itself) has none, and the key goes to the table. Inside a page lib/databasePlace.ts decides instead.
 */
export function useDatabaseKeys(boxRef: RefObject<HTMLElement | null>, stepUndo: ((dir: 'undo' | 'redo') => void) | null): void {
  const step = useRef(stepUndo)
  step.current = stepUndo
  useEffect(() => {
    let typedIn: EventTarget | null = null
    const onInput = (e: Event) => {
      typedIn = e.target
    }
    const onFocus = (e: FocusEvent) => {
      if (e.target !== typedIn) typedIn = null
    }
    const onKey = (e: KeyboardEvent) => {
      if (!step.current || e.defaultPrevented || e.isComposing || !isUndoKey(e)) return
      const el = e.target instanceof Element ? e.target : null
      const nowhere = !el || el === document.body || el === document.documentElement
      if (!nowhere && !boxRef.current?.contains(el)) return
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((d) => !d.contains(boxRef.current))) return
      const redo = e.shiftKey || e.key.toLowerCase() === 'y'
      if (targetKind(el) !== 'none') {
        if (redo || typedIn === el || !el?.matches('[data-cell-input]')) return
        el.closest<HTMLElement>('[data-cell]')?.focus({ preventScroll: true })
      }
      e.preventDefault()
      step.current(redo ? 'redo' : 'undo')
    }
    window.addEventListener('input', onInput, true)
    window.addEventListener('focusin', onFocus, true)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('input', onInput, true)
      window.removeEventListener('focusin', onFocus, true)
      window.removeEventListener('keydown', onKey)
    }
  }, [boxRef])
}
