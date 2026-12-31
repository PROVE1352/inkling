import { useEffect, useLayoutEffect, useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { clippingBoxes, outOfSight, placeAtAnchor, type AnchorSide } from '../lib/anchorPlace'
import { visibleView } from '../lib/caretMenu'
import { moveTab } from '../lib/tabStops'

// A popup next to its anchor, drawn over everything: a portal with position: fixed, so a scrolling
// dialog or table never clips it or grows because of it. Opens below, or above when there is no room;
// follows the anchor while something scrolls and closes once the anchor is scrolled out of sight.
// Mount it to open it. It closes on an outside press, when the focus goes elsewhere and on Escape, and only
// itself: the dialog under it stays. Focus that was inside goes back to where it came from.

const anchors = new WeakMap<Element, HTMLElement>()
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select, textarea, a[href]'

/** The anchor of an open popup element: a portal is not inside its cell or row in the DOM. */
export function popoverAnchor(popup: Element | null | undefined): HTMLElement | null {
  return (popup && anchors.get(popup)) || null
}

export function Popover({
  anchorRef,
  onClose,
  align = 'start',
  leaving = false,
  trapTab = true,
  autoFocus = false,
  className = '',
  children,
  ...rest
}: {
  anchorRef: RefObject<HTMLElement | null>
  onClose: () => void
  /** which edge of the anchor the popup lines up with */
  align?: 'start' | 'end'
  /** playing its exit (usePresence): stays where it is and takes no input */
  leaving?: boolean
  /** Tab cycles inside. false: the owner handles Tab (the table's grid moves to the next cell). */
  trapTab?: boolean
  /** focus the first control when it opens */
  autoFocus?: boolean
  className?: string
  children: ReactNode
} & Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children'>) {
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })

  useLayoutEffect(() => {
    const el = ref.current
    const anchor = anchorRef.current
    if (!el || !anchor || leaving) return
    anchors.set(el, anchor)
    let side: AnchorSide | undefined
    const place = () => {
      const view = visibleView()
      const p = placeAtAnchor({
        anchor: anchor.getBoundingClientRect(),
        width: el.offsetWidth,
        height: el.scrollHeight + el.offsetHeight - el.clientHeight,
        view,
        align,
        current: side,
      })
      side = p.side
      el.style.left = `${p.left}px`
      el.style.top = `${p.top}px`
      el.style.maxHeight = `${p.maxHeight}px`
      el.style.transformOrigin = `${p.side === 'bottom' ? 'top' : 'bottom'} ${align === 'end' ? 'right' : 'left'}`
    }
    place()
    const follow = (e?: Event) => {
      if (e?.target instanceof Node && el.contains(e.target)) return // the popup's own list
      if (!anchor.isConnected || outOfSight(anchor.getBoundingClientRect(), clippingBoxes(anchor))) closeRef.current()
      else place()
    }
    const resized = new ResizeObserver(() => place())
    resized.observe(el)
    resized.observe(anchor) // a cell that grows as tags are ticked
    window.addEventListener('scroll', follow, { capture: true, passive: true })
    window.addEventListener('resize', follow)
    window.visualViewport?.addEventListener('resize', follow)
    window.visualViewport?.addEventListener('scroll', follow)
    return () => {
      resized.disconnect()
      window.removeEventListener('scroll', follow, true)
      window.removeEventListener('resize', follow)
      window.visualViewport?.removeEventListener('resize', follow)
      window.visualViewport?.removeEventListener('scroll', follow)
    }
  }, [anchorRef, align, leaving])

  // Focus: into the popup when asked, and back when it closes with the focus still inside (a table cell
  // takes it as a whole, so the arrow keys go on from there).
  const before = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || leaving) return
    const now = document.activeElement
    // not the page's text around the anchor (Safari does not focus a pressed button): it was not opened from there
    const around = now instanceof HTMLElement && now.isContentEditable && now.contains(anchorRef.current)
    before.current = now instanceof HTMLElement && now !== document.body && !el.contains(now) && !around ? now : null
    if (autoFocus) el.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true })
  }, [autoFocus, leaving, anchorRef])
  // Not in the layout effect's cleanup: that runs while React still guards the focused element, and it
  // would put the focus back on it.
  useEffect(() => {
    const el = ref.current
    const anchor = anchorRef.current
    if (!el || !anchor || leaving) return
    return () => {
      const now = document.activeElement
      if (now && now !== document.body && !el.contains(now) && !anchor.contains(now)) return
      const to = before.current?.isConnected ? before.current : anchor.querySelector<HTMLElement>(FOCUSABLE)
      if (to?.isConnected) (to.closest<HTMLElement>('[data-cell]') ?? to).focus({ preventScroll: true })
    }
  }, [anchorRef, leaving])

  useEffect(() => {
    if (leaving) return
    const onAway = (e: Event) => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !anchorRef.current?.contains(t)) closeRef.current()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return
      // before the dialog's or the page's own Escape: one press closes one layer
      e.preventDefault()
      e.stopPropagation()
      closeRef.current()
    }
    // next tick: the press that opened the popup must not close it
    const id = window.setTimeout(() => {
      document.addEventListener('mousedown', onAway, true)
      document.addEventListener('focusin', onAway)
    }, 0)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.clearTimeout(id)
      document.removeEventListener('mousedown', onAway, true)
      document.removeEventListener('focusin', onAway)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [anchorRef, leaving])

  // React events bubble from a portal to the component that rendered it: a press in the popup would
  // start dragging the row under it (dnd-kit) or count as a press on the cell.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
  return createPortal(
    <div
      {...rest}
      ref={ref}
      aria-hidden={leaving || undefined}
      onPointerDown={stop}
      onMouseDown={stop}
      onTouchStart={stop}
      onKeyDown={(e) => {
        if (!trapTab || e.key !== 'Tab' || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
        moveTab(e.nativeEvent, e.currentTarget)
      }}
      className={`nd-pop nd-menu fixed left-0 top-0 z-[60] max-w-[calc(100vw-1rem)] overflow-y-auto ${leaving ? 'nd-out' : ''} ${className}`}
    >
      {children}
    </div>,
    document.body,
  )
}
