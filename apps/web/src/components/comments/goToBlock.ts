import { t } from '../../i18n'
import { revealBlock } from '../../lib/headingFolds'
import { toast } from '../../lib/toast'

/** Scrolls the page body to a commented block (unfolding its section). False when it is not on the page. */
export function goToBlock(id: string, behavior: ScrollBehavior = 'smooth'): boolean {
  revealBlock(id)
  const el = document.querySelector(`[data-id="${CSS.escape(id)}"]`)
  if (!el) return false
  el.scrollIntoView({ behavior, block: 'center' })
  el.classList.add('nd-block-flash')
  window.setTimeout(() => el.classList.remove('nd-block-flash'), 1200)
  return true
}

/** Says that the commented paragraph was deleted, where a jump to it was asked for (docs/adr/2652-*). */
export function sayBlockGone(): void {
  toast({ message: t('comments.blockGoneHint'), wrap: true })
}
