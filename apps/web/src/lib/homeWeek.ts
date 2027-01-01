import type { DueItemDTO, DueResponseDTO } from '@inkling/shared'
import { parseYmd } from '../i18n'
import { toISODate } from './time'

export interface HomeDay {
  /** 'YYYY-MM-DD' */
  date: string
  items: DueItemDTO[]
}

/** Today (the server's, as on the due screen) and the six days after it, each with what is due and not done. */
export function weekOf(due: DueResponseDTO): HomeDay[] {
  const first = parseYmd(due.today)
  if (!first) return []
  return Array.from({ length: 7 }, (_, i) => {
    const date = toISODate(new Date(first.getFullYear(), first.getMonth(), first.getDate() + i))
    return { date, items: due.items.filter((x) => !x.done && x.date === date) }
  })
}

/**
 * The list of pages on the screen is another one: may it tell of a change the home answer does not know? `first`: the one this screen found when it
 * opened; `loads`: how often the list was loaded. The very first list is asked for together with the home answer, and is no news.
 */
export function listIsNews(a: { first: boolean; loads: number; listed: number; answered: number; asking: boolean }): boolean {
  if (a.loads <= 1) return false
  return a.first ? !a.asking && a.answered > 0 && a.listed > a.answered : true
}

/** What a day shows, and how many more there are: a line that says "1 more" takes the room of the one. */
export function shownOf<T>(items: T[], max: number): { shown: T[]; more: number } {
  return items.length <= max ? { shown: items, more: 0 } : { shown: items.slice(0, max - 1), more: items.length - max + 1 }
}
