import { shiftIntoView } from './caretMenu'

// Where a popup anchored to a button or a cell goes. Popups are drawn in a portal with position: fixed
// (components/Popover.tsx): drawn inside a scrolling dialog or table they made that box scroll instead,
// and the last row's confirm or list was only reachable by scrolling down to it.

export interface Box {
  top: number
  bottom: number
  left: number
  right: number
}
export type AnchorSide = 'bottom' | 'top'

/** Gap between the anchor and the popup, and the distance kept from the window edge. */
export const ANCHOR_GAP = 4
export const ANCHOR_PADDING = 8

/**
 * Below the anchor when the popup fits there or there is at least as much room as above; otherwise above.
 * `current` keeps an open popup on its side while it still fits, so a list that shrinks while it is
 * filtered does not jump. A popup taller than its side is capped (`maxHeight`) and scrolls inside.
 */
export function placeAtAnchor(i: {
  anchor: Box
  width: number
  /** full content height */
  height: number
  view: Box
  align?: 'start' | 'end'
  current?: AnchorSide
  gap?: number
  padding?: number
}): { left: number; top: number; side: AnchorSide; maxHeight: number } {
  const gap = i.gap ?? ANCHOR_GAP
  const pad = i.padding ?? ANCHOR_PADDING
  const below = Math.max(0, i.view.bottom - pad - (i.anchor.bottom + gap))
  const above = Math.max(0, i.anchor.top - gap - (i.view.top + pad))
  const fits = { bottom: i.height <= below, top: i.height <= above }
  const side: AnchorSide =
    i.current && fits[i.current] ? i.current : fits.bottom || below >= above ? 'bottom' : 'top'
  const maxHeight = Math.floor(side === 'bottom' ? below : above)
  const height = Math.min(i.height, maxHeight)
  const left = i.align === 'end' ? i.anchor.right - i.width : i.anchor.left
  // an anchor partly past the edge (a cell half scrolled out) still gets a popup inside the window
  const top = side === 'bottom' ? i.anchor.bottom + gap : i.anchor.top - gap - height
  return {
    left: left + shiftIntoView(left, i.width, i.view.left, i.view.right, pad),
    top: Math.max(i.view.top + pad, Math.min(top, i.view.bottom - pad - height)),
    side,
    maxHeight,
  }
}

/** The box is entirely outside one of the boxes that clip it. */
export function outOfSight(box: Box, clips: Box[]): boolean {
  return clips.some((c) => box.bottom <= c.top || box.top >= c.bottom || box.right <= c.left || box.left >= c.right)
}

/** The scrolling (or clipping) ancestors of an element, up to a fixed layer. */
export function clippingBoxes(el: Element): Box[] {
  const out: Box[] = []
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const s = getComputedStyle(p)
    if (s.overflowX !== 'visible' || s.overflowY !== 'visible') out.push(p.getBoundingClientRect())
    if (s.position === 'fixed') break
  }
  return out
}

/**
 * A hint for a cut-off title: to the right of its row, or under it when the window ends there. Unlike the
 * browser's own title tooltip it never lies over the rows around it as long as there is room beside.
 */
export function placeBeside(i: { anchor: Box; width: number; height: number; view: Box; gap?: number; padding?: number }): {
  left: number
  top: number
} {
  const gap = i.gap ?? ANCHOR_GAP
  const pad = i.padding ?? ANCHOR_PADDING
  const right = i.anchor.right + gap
  if (right + i.width <= i.view.right - pad) {
    const top = (i.anchor.top + i.anchor.bottom - i.height) / 2
    return { left: right, top: Math.max(i.view.top + pad, Math.min(top, i.view.bottom - pad - i.height)) }
  }
  const p = placeAtAnchor({ ...i })
  return { left: p.left, top: p.top }
}
