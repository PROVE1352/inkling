import { fmtDate, parseYmd, t } from '../i18n'
import { relativeDay } from './activity'

/** The name over the things of one local day ('YYYY-MM-DD'): "Today", "Yesterday", else the whole date. */
export function dayName(day: string): string {
  const rel = relativeDay(day)
  if (rel) return t(rel === 'today' ? 'common.today' : 'common.yesterday')
  const d = parseYmd(day)
  return d ? fmtDate(d, { dateStyle: 'full' }) : day
}
