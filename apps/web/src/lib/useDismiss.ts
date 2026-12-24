import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { popoverAnchor } from '../components/Popover'
import { getConfirm } from './confirm'
import { isTopLayer, pushLayer, type Layer } from './layers'

// Closing for menus and dialogs that sit inside their own box (components/Popover.tsx does the same for the
// ones drawn over everything): an outside press, the focus going elsewhere (⌘K over an open menu) and Escape.
// One Escape closes one layer: the last one opened, and never the page or the dialog under it.

export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  onClose: () => void,
  /** false: a dialog. Escape only; its own backdrop handles the press outside. */
  away = true,
) {
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })

  useEffect(() => {
    if (!open) return
    const layer: Layer = { close: () => closeRef.current() }
    const remove = pushLayer(layer)
    const inside = (n: Node | null) => {
      if (!n || ref.current?.contains(n)) return true
      // a popup opened from in here is a portal: it belongs to its anchor's box
      const anchor = n instanceof Element ? popoverAnchor(n.closest('.nd-pop')) : null
      return !!anchor && !!ref.current?.contains(anchor)
    }
    const onAway = (e: Event) => {
      if (!inside(e.target as Node)) layer.close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || !isTopLayer(layer)) return
      // a confirm over it, or a popup opened from it, closes first
      if (getConfirm()) return
      for (const p of document.querySelectorAll('body > .nd-pop:not([aria-hidden])')) {
        const anchor = popoverAnchor(p)
        if (anchor && ref.current?.contains(anchor)) return
      }
      e.preventDefault()
      e.stopPropagation()
      const box = ref.current
      const now = document.activeElement
      layer.close()
      // the keyboard goes on from the button that opened it
      if (away && (!now || now === document.body || box?.contains(now)))
        box?.querySelector<HTMLElement>('[aria-expanded]')?.focus({ preventScroll: true })
    }
    // next tick: the press that opened it must not close it
    const id = window.setTimeout(() => {
      if (!away) return
      document.addEventListener('mousedown', onAway)
      document.addEventListener('focusin', onAway)
    }, 0)
    window.addEventListener('keydown', onKey, true)
    return () => {
      remove()
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onAway)
      document.removeEventListener('focusin', onAway)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [ref, open, away])
}
