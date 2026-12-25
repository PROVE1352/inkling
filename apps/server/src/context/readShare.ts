/**
 * Who gets its text in a read of several pages under one budget (docs/adr/2640-*).
 *
 * In the order given, a first long page used to take the whole budget: it came cut at the budget's
 * end and the pages after it were only listed. Here every page that fits an equal share of what is
 * left is whole (the unused part goes back to the others); of the longer ones, those that still fit
 * after setting an outline aside for the rest are whole too, in the order given; the rest come as
 * their outline. A long page without sections to choose from is cut at its share.
 */
export interface SharePage {
  id: string
  /** Estimated tokens of the whole page as printed. */
  tokens: number
  /** Tokens of its outline as printed, or null when it has none worth printing. */
  outline: number | null
}

export type SharePlan = { how: 'whole' } | { how: 'outline' } | { how: 'cut'; max: number }

/** The most a read asks for, below what a client takes in one answer: Claude Code cuts a tool result at 25,000 tokens of its own count, and estimates differ. */
export const READ_PAGES_MAX_BUDGET = 20_000

/** Below this a cut page says too little; it is listed as not shown instead. */
export const MIN_SHARE = 120

export function planShares(pages: SharePage[], budget: number): Map<string, SharePlan> {
  const plan = new Map<string, SharePlan>()
  let left = budget
  let rest = [...pages]
  for (;;) {
    const share = left / Math.max(1, rest.length)
    const fits = rest.filter((p) => p.tokens <= share)
    if (!fits.length) break
    for (const p of fits) {
      plan.set(p.id, { how: 'whole' })
      left -= p.tokens
    }
    rest = rest.filter((p) => !plan.has(p.id))
  }
  // the outlines of the longer pages still to come are set aside for them
  let reserved = rest.reduce((n, p) => n + (p.outline ?? 0), 0)
  let uncut = rest.filter((p) => p.outline === null).length
  for (const p of rest) {
    reserved -= p.outline ?? 0
    if (p.outline === null) uncut--
    if (p.tokens <= left - reserved - uncut * MIN_SHARE) {
      plan.set(p.id, { how: 'whole' })
      left -= p.tokens
    } else if (p.outline !== null) {
      if (p.outline > left) continue // not shown
      plan.set(p.id, { how: 'outline' })
      left -= p.outline
    } else {
      const share = Math.floor((left - reserved) / (uncut + 1))
      const max = share >= MIN_SHARE ? share : left
      if (max < MIN_SHARE) continue // not shown
      plan.set(p.id, { how: 'cut', max })
      left -= max
    }
  }
  return plan
}
