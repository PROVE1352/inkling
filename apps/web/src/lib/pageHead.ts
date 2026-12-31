// The space over a page's title, and the asks for a cover or an icon that come from the page menu.

/**
 * Handwriting is stored by its distance from the top of the column (components/ink/InkLayer.tsx), and it is drawn
 * only while the pen is on. So the pen has the column as it was when the first strokes were written, and reading has
 * less empty room over the title. PEN_* never change: every stroke stored so far would move against its text.
 */
export const PEN_COLUMN = 'py-6 sm:py-10'
/** A page shorter than the screen can scroll by the room that the pen adds on top, so its text stays in place too. */
export const PEN_SCROLL = 'min-h-[calc(100%+4rem)]'
/** over the title of a page with neither cover nor icon, on top of PEN_ROW */
export const PEN_LEAD = 'mt-7'
/** in the place of a missing cover, and of a missing icon */
export const PEN_ROW = 'mb-1 h-6'

/** Without a pointer to hover with the "Add cover / icon" line never shows, so it takes no room (.nd-head-add). */
export const READ_COLUMN = 'pb-6 pt-5 sm:pb-10 sm:pt-6'

export type HeadAsk = 'cover' | 'removeCover' | 'icon'
const EVENT = 'inkling:page-head'

/** The page menu asks the open page's head for its file or emoji picker: on a touch screen the only way to them. */
export function askPageHead(what: HeadAsk): void {
  window.dispatchEvent(new CustomEvent<HeadAsk>(EVENT, { detail: what }))
}
export function onPageHeadAsk(fn: (what: HeadAsk) => void): () => void {
  const on = (e: Event) => fn((e as CustomEvent<HeadAsk>).detail)
  window.addEventListener(EVENT, on)
  return () => window.removeEventListener(EVENT, on)
}
