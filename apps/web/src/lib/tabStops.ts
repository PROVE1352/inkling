// Where Tab goes in a box it does not leave: a dialog (lib/dialogFocus.ts) and a popup (components/Popover.tsx).

export const TABBABLE =
  'button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), a[href], summary, iframe, [contenteditable="true"], [tabindex]'
export const TYPED = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="password"], input[type="number"], input[type="tel"], textarea'

/** Tab moves inside these, from the year to the month. */
const PARTS = 'input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"]'

export const shown = (el: HTMLElement) => el.getClientRects().length > 0 && !el.closest('[inert]')
export const editable = (el: HTMLElement) => el.isContentEditable || el.matches(TYPED)

/** Where Tab stops inside `box`, in order: of radio buttons with one name, the chosen one (or the first). */
export function tabStops(box: HTMLElement): HTMLElement[] {
  const all = [...box.querySelectorAll<HTMLElement>(TABBABLE)].filter((el) => el.tabIndex >= 0 && shown(el))
  const radios = all.filter((el): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'radio' && el.name !== '')
  return all.filter((el) => {
    if (!radios.includes(el as HTMLInputElement)) return true
    const group = radios.filter((r) => r.name === (el as HTMLInputElement).name && r.form === (el as HTMLInputElement).form)
    return el === (group.find((r) => r.checked) ?? group[0])
  })
}

/** The stop after `from`, round the end; `from` itself need not be one (a list item focused by its own arrow keys). */
export function nextStop(stops: HTMLElement[], box: HTMLElement, from: Element | null, back: boolean): HTMLElement | null {
  const order = back ? [...stops].reverse() : stops
  const after = (el: HTMLElement) =>
    !!from && from !== el && !!(from.compareDocumentPosition(el) & (back ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING))
  if (!from || from === box || !box.contains(from)) return order[0] ?? null
  return order.find((el) => after(el) && !(back && el.contains(from))) ?? order[0] ?? null
}

/**
 * One Tab inside `box`. Every step is made here, not at the ends only: Safari's own Tab passes over buttons, so it would
 * leave `box` from its last text field. `open`: `box` is still what the keyboard belongs to.
 */
export function moveTab(e: KeyboardEvent, box: HTMLElement, open: () => boolean = () => true) {
  const from = document.activeElement
  const stops = tabStops(box)
  const step = () => {
    const next = nextStop(stops, box, from, e.shiftKey)
    next?.focus()
    if (next instanceof HTMLInputElement && editable(next)) next.select()
  }
  if (from?.matches(PARTS) && from !== (e.shiftKey ? stops[0] : stops[stops.length - 1])) {
    window.setTimeout(() => {
      if (open() && !box.contains(document.activeElement)) step()
    }, 0)
    return
  }
  e.preventDefault()
  step()
}
