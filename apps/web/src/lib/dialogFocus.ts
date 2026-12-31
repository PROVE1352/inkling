import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type SyntheticEvent } from 'react'
import { popoverAnchor } from '../components/Popover'
import { above, guardKeys } from './keyGuard'
import { isTopLayer, pushLayer, type Layer } from './layers'
import { isAppKey } from './shortcuts'
import { editable, moveTab, shown, TABBABLE, tabStops, TYPED } from './tabStops'

// The keyboard belongs to the dialog that is open (docs/adr/2946-*): the focus goes in, Tab stays in, no key reaches the
// page under it, and closing puts the focus back where it was. Used by Modal, ConfirmDialog and the
// dialogs that draw their own box.

/** On a phone or tablet focusing a text field raises the on-screen keyboard, over the dialog nobody has read yet. */
const typesByTouch = () => !window.matchMedia('(pointer: fine)').matches

// What had the focus, or was pressed, latest first. A menu item that opened a dialog is gone when the dialog closes, and
// Safari does not focus a button that is clicked, but the box around it that can take the focus, or nothing.
const recent: { el: HTMLElement; at: number }[] = []
let pressed: { el: HTMLElement; at: number } | null = null
const note = (e: Event) => {
  const from = e.target instanceof Element ? e.target : null
  const el = e.type === 'focusin' ? from : from?.closest(TABBABLE)
  if (!(el instanceof HTMLElement) || el === document.body) return
  const at = recent.findIndex((r) => r.el === el)
  if (at >= 0) recent.splice(at, 1)
  recent.unshift({ el, at: Date.now() })
  if (e.type === 'pointerdown') pressed = recent[0]
  recent.length = Math.min(recent.length, 12)
}
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', note, true)
  document.addEventListener('pointerdown', note, true)
}

type Opener = {
  el: HTMLElement
  /** what it stood in, nearest first, for when it is gone */
  around: HTMLElement[]
  /** a table cell that was being typed in: its field saves and goes away when the focus leaves it */
  typing?: { cell: HTMLElement; caret: [number, number] | null }
}

/** null: a field that has no caret to ask for (a date, a number) */
const caretOf = (f: HTMLInputElement): [number, number] | null => (typeof f.selectionStart === 'number' ? [f.selectionStart, f.selectionEnd ?? f.selectionStart] : null)

function opener(el: HTMLElement): Opener {
  const around: HTMLElement[] = []
  for (let up = el.parentElement; up && up !== document.body && up.id !== 'root'; up = up.parentElement) around.push(up)
  const cell = el.matches('[data-cell-input]') && el.closest<HTMLElement>('[data-cell]')
  return { el, around, ...(cell ? { typing: { cell, caret: caretOf(el as HTMLInputElement) } } : {}) }
}

/** Places to put the focus when the dialog closes, best first. Read before the dialog is drawn. */
function openers(): Opener[] {
  const now = document.activeElement
  const button = pressed && Date.now() - pressed.at < 1000 ? pressed.el : null
  const from = now instanceof HTMLElement && now !== document.body && !(button && now.contains(button)) ? now : button
  if (!from) return []
  const list = [opener(from)]
  // from a menu: the button the menu hangs on
  const anchor = popoverAnchor(from.closest('.nd-pop'))
  if (anchor) list.push(opener(anchor.matches(TABBABLE) ? anchor : (anchor.querySelector<HTMLElement>(TABBABLE) ?? anchor)))
  list.push(...recent.filter((r) => r.el !== from).map((r) => ({ el: r.el, around: [] })))
  return list
}

/** The opener, else what is left where it stood: the next control in its row, list or section. */
function wayBack(list: Opener[], closing: HTMLElement): HTMLElement | null {
  const fits = (el: HTMLElement | undefined): el is HTMLElement =>
    !!el && el.isConnected && !closing.contains(el) && shown(el) && !(el as HTMLButtonElement).disabled
  for (const { el, around } of list) {
    if (fits(el)) return el
    for (const up of around) {
      const next = up.isConnected ? tabStops(up)[0] : undefined
      if (fits(next)) return next
    }
  }
  return null
}

/** The caret of a text comes back with it: the browser would put it at the start, and the editor knows where it was. */
function giveFocus(el: HTMLElement) {
  const view = (el as { editor?: { view?: { focus(): void } } }).editor?.view
  if (view && el.isContentEditable) view.focus()
  else el.focus({ preventScroll: true })
}

/** The field of a cell again, with the caret where it was. False: there is nothing to type in there now. */
function typeOn({ cell, caret }: NonNullable<Opener['typing']>): boolean {
  if (!cell.isConnected || !shown(cell)) return false
  cell.querySelector<HTMLElement>('[data-cell-edit]')?.click()
  const place = () => {
    const now = document.activeElement
    if (now && now !== document.body && !cell.contains(now)) return // a dialog that opened meanwhile
    const field = cell.querySelector<HTMLInputElement>('[data-cell-input]')
    if (!field) return cell.focus({ preventScroll: true })
    if (now !== field) field.focus({ preventScroll: true })
    if (caret) field.setSelectionRange(...caret)
  }
  if (cell.querySelector('[data-cell-input]')) place()
  else requestAnimationFrame(place)
  return true
}

/**
 * Back to where the keyboard was before `closing` opened, unless it is already somewhere on purpose. Not from a layout
 * effect: React would put the focus back into the dialog that is fading out.
 */
function giveBack(from: Opener[], closing: HTMLElement) {
  const now = document.activeElement
  if (now && now !== document.body && !closing.contains(now)) return
  const first = from[0]
  if (first?.typing && !first.el.isConnected && !typesByTouch() && typeOn(first.typing)) return
  const to = wayBack(from, closing)
  if (to && !(typesByTouch() && editable(to))) giveFocus(to)
  else if (now instanceof HTMLElement && now !== document.body) now.blur()
}

/**
 * For a window that has its own keys (the search, the commands): only the way back of `useDialogFocus`. Call the result
 * when the window has closed and its guard is gone. Whoever went to another page from it stays there.
 */
export function useWayBack(open: boolean): (closing: HTMLElement) => void {
  const wasOpen = useRef(false)
  const from = useRef<{ list: Opener[]; page: string }>({ list: [], page: '' })
  // during render, as in useDialogFocus
  if (open && !wasOpen.current) from.current = { list: openers(), page: window.location.pathname }
  wasOpen.current = open
  return useCallback((closing) => {
    if (window.location.pathname === from.current.page) giveBack(from.current.list, closing)
  }, [])
}

/**
 * `box`: the dialog, with tabIndex -1. `onClose`: Escape. `first`: what gets the focus on opening; without it the first
 * text field in sight, else the box itself (so its name is read and the page does not have the keys).
 * Spread the returned handlers on the dialog's outermost element.
 */
export function useDialogFocus({
  box,
  open,
  onClose,
  first,
}: {
  box: RefObject<HTMLElement | null>
  open: boolean
  onClose: () => void
  first?: RefObject<HTMLElement | null>
}) {
  const closeRef = useRef(onClose)
  useLayoutEffect(() => {
    closeRef.current = onClose
  })
  // During render, because a field with autoFocus takes the focus before any effect runs.
  const wasOpen = useRef(false)
  const from = useRef<Opener[]>([])
  if (open && !wasOpen.current) from.current = openers()
  wasOpen.current = open
  const layer = useRef<Layer>({ close: () => closeRef.current() })

  useLayoutEffect(() => {
    const el = box.current
    if (!open || !el) return
    const now = document.activeElement
    const inside = now instanceof HTMLElement && el.contains(now) ? now : null
    if (typesByTouch()) {
      if (inside && !editable(inside)) return
      ;(first?.current ?? el).focus({ preventScroll: true })
      return
    }
    if (inside && inside !== el) return
    const seen = el.getBoundingClientRect()
    const field = [...el.querySelectorAll<HTMLInputElement>(TYPED)].find(
      (f) => !f.disabled && !f.readOnly && f.tabIndex >= 0 && shown(f) && f.getBoundingClientRect().bottom <= seen.bottom,
    )
    ;(first?.current ?? field ?? el).focus({ preventScroll: true })
  }, [open, box, first])

  useEffect(() => {
    const el = box.current
    if (!open || !el) return
    const mine = layer.current
    const remove = pushLayer(mine)
    const release = guardKeys(el, () => isTopLayer(mine), () => closeRef.current())
    // Something under the dialog took the focus (an editor that finished loading): back, unless the dialog is closing.
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node
      if (el.contains(t) || above(el, t)) return
      window.setTimeout(() => {
        const now = document.activeElement
        if (el.isConnected && isTopLayer(mine) && now && now !== document.body && !el.contains(now) && !above(el, now)) el.focus({ preventScroll: true })
      }, 0)
    }
    document.addEventListener('focusin', onFocus)
    return () => {
      remove()
      release()
      document.removeEventListener('focusin', onFocus)
      giveBack(from.current, el)
    }
  }, [open, box])

  // Through React, not on window: a dialog is a portal, so its keys bubble to the component that drew it (a tree or a
  // table with keys of its own) and to every listener on the document.
  const stop = (e: SyntheticEvent) => e.stopPropagation()
  return {
    onKeyDown: (e: ReactKeyboardEvent) => {
      // a row picked up with Space is moved by dnd-kit, which listens on the document until it is put down
      if ((e.target as Element).closest('[aria-roledescription][aria-pressed="true"]')) return
      e.stopPropagation()
      const el = box.current
      const composing = e.nativeEvent.isComposing || e.keyCode === 229
      if (!el || e.defaultPrevented || composing || !el.contains(e.target as Node)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        if (isTopLayer(layer.current)) closeRef.current()
        return
      }
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        moveTab(e.nativeEvent, el, () => isTopLayer(layer.current))
        return
      }
      // WebKit goes back in the history
      if (e.key === 'Backspace' && !editable(e.target as HTMLElement)) e.preventDefault()
      // ⌘P would print where the app's own command is held back; ⌘Z outside a field undoes the last typing anywhere
      const undo = (e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase()) && !editable(e.target as HTMLElement)
      if (undo || isAppKey(e.nativeEvent)) e.preventDefault()
    },
    onKeyUp: stop,
    onCopy: stop,
    onCut: stop,
    onPaste: stop,
  }
}
