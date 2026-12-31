import { isAppKey } from './shortcuts'

// While a dialog is open the page under it gets no keys, no clipboard and no undo, wherever the focus is (docs/adr/2946-*).

/** `el` is drawn over `box` without belonging to it: a popup, a menu or a dialog that was put on <body> later. */
export function above(box: Element, el: Node): boolean {
  if (box.contains(el)) return false
  const layerOf = (n: Node) => {
    let at: Node | null = n
    while (at && at.parentNode !== document.body) at = at.parentNode
    return at
  }
  const [mine, its] = [layerOf(box), layerOf(el)]
  return !!mine && !!its && mine !== its && !!(mine.compareDocumentPosition(its) & Node.DOCUMENT_POSITION_FOLLOWING)
}

/**
 * Drops what is aimed at the page under `box` while `active()`: keys pressed with nothing focused (the focused button
 * was removed), a paste into the table whose cells are still chosen, and the browser's own undo, which is one list for
 * all fields: ⌘Z in an empty field of the dialog takes back the last typing in the page. The focus goes to `box`.
 * `onEscape`: for a dialog without an Escape listener of its own. Returns the removal.
 */
export function guardKeys(box: HTMLElement, active: () => boolean, onEscape?: () => void): () => void {
  const outside = (e: Event) => active() && e.target instanceof Node && !box.contains(e.target) && !above(box, e.target)
  const onKey = (e: KeyboardEvent) => {
    if (!outside(e)) return
    if (e.key === 'Escape') {
      if (!onEscape) return
      e.stopPropagation()
      e.preventDefault()
      if (!e.isComposing) onEscape()
      return
    }
    e.stopPropagation()
    // Tab goes on from the box to its first control; a key of the browser (reload, a new tab) stays the browser's
    if (e.key !== 'Tab' && (!(e.metaKey || e.ctrlKey || e.altKey) || isAppKey(e))) e.preventDefault()
    box.focus({ preventScroll: true })
  }
  const onClipboard = (e: ClipboardEvent) => {
    if (!outside(e)) return
    e.stopPropagation()
    if (e.type !== 'copy') e.preventDefault()
  }
  const onInput = (e: InputEvent) => {
    if (!outside(e)) return
    e.stopPropagation()
    e.preventDefault()
  }
  window.addEventListener('keydown', onKey, true)
  for (const t of ['copy', 'cut', 'paste'] as const) window.addEventListener(t, onClipboard, true)
  window.addEventListener('beforeinput', onInput, true)
  return () => {
    window.removeEventListener('keydown', onKey, true)
    for (const t of ['copy', 'cut', 'paste'] as const) window.removeEventListener(t, onClipboard, true)
    window.removeEventListener('beforeinput', onInput, true)
  }
}
