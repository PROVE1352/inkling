import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { placeBeside } from '../lib/anchorPlace'
import { visibleView } from '../lib/caretMenu'

/** How long the pointer rests on a cut-off title before the hint shows. */
const DELAY = 500

// The full text of a title that does not fit its row, for every element with `data-full-title` under
// `rootRef` (one listener for the whole tree). The browser's own `title` tooltip showed for titles that
// were not cut too, and lay over the rows above. Mouse and pen only: touch opens the row instead. The hint
// is aria-hidden because the row's own text, cut only by CSS, already is its name.
export function TitleHints({ rootRef }: { rootRef: RefObject<HTMLElement | null> }) {
  const [hint, setHint] = useState<{ el: HTMLElement; text: string } | null>(null)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    let over: HTMLElement | null = null
    let timer = 0
    const hide = () => {
      window.clearTimeout(timer)
      setHint(null)
    }
    const onOver = (e: PointerEvent) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-full-title]')
      if (el === over) return
      over = el
      hide()
      if (!el || e.pointerType === 'touch' || e.buttons !== 0 || el.scrollWidth <= el.clientWidth) return
      timer = window.setTimeout(() => {
        if (el.isConnected) setHint({ el, text: el.dataset.fullTitle ?? '' })
      }, DELAY)
    }
    const onLeave = () => {
      over = null
      hide()
    }
    const gone = ['scroll', 'pointerdown', 'keydown', 'wheel', 'resize', 'blur', 'contextmenu'] as const
    root.addEventListener('pointerover', onOver)
    root.addEventListener('pointerleave', onLeave)
    for (const n of gone) window.addEventListener(n, hide, { capture: true, passive: true })
    return () => {
      window.clearTimeout(timer)
      root.removeEventListener('pointerover', onOver)
      root.removeEventListener('pointerleave', onLeave)
      for (const n of gone) window.removeEventListener(n, hide, true)
    }
  }, [rootRef])

  useLayoutEffect(() => {
    const box = ref.current
    if (!box || !hint) return
    // beside the whole row, clear of its + and ⋯ buttons
    const row = hint.el.closest('[data-row-id]') ?? hint.el.closest('button') ?? hint.el
    const p = placeBeside({ anchor: row.getBoundingClientRect(), width: box.offsetWidth, height: box.offsetHeight, view: visibleView(), gap: 12 })
    box.style.left = `${p.left}px`
    box.style.top = `${p.top}px`
  }, [hint])

  if (!hint) return null
  return createPortal(
    <div
      ref={ref}
      aria-hidden
      data-testid="title-hint"
      className="nd-pop pointer-events-none fixed left-0 top-0 z-[60] w-max max-w-[min(24rem,calc(100vw-1rem))] break-words rounded-md border border-line bg-app px-2 py-1 text-xs leading-relaxed text-ink shadow-lg"
    >
      {hint.text}
    </div>,
    document.body,
  )
}
