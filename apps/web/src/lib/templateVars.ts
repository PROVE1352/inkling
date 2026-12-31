/**
 * What a template's variable shows in the preview: the value it would have now, or a word for what goes there. The server puts the real ones in
 * (server templates/variables.ts). '' = nothing is written there (the caret); null = not one of ours, shown as it stands.
 */
export type VarWords = { author: string; date: string; title: string; workspace: string }

const two = (n: number) => String(n).padStart(2, '0')

/** ISO week and the year it belongs to. */
function isoWeek(d: Date): { year: number; week: number } {
  const day = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7))
  const year = day.getUTCFullYear()
  return { year, week: Math.ceil(((day.getTime() - Date.UTC(year, 0, 1)) / 86_400_000 + 1) / 7) }
}

export function formatDay(d: Date, format: string, locale: string): string {
  const { year, week } = isoWeek(d)
  const say = (o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(locale, o)
  const parts: Record<string, string> = {
    YYYY: String(d.getFullYear()), GGGG: String(year), MM: two(d.getMonth() + 1), M: String(d.getMonth() + 1), DD: two(d.getDate()), D: String(d.getDate()), WW: two(week), W: String(week),
    MMMM: say({ month: 'long' }), MMM: say({ month: 'short' }), dddd: say({ weekday: 'long' }), ddd: say({ weekday: 'short' }),
  }
  return format.replace(/\[([^\]]*)\]|YYYY|GGGG|MMMM|MMM|MM|M|DD|D|WW|W|dddd|ddd/g, (m, literal: string | undefined) => literal ?? parts[m])
}

export function previewVar(token: string, now: Date, locale: string, words: VarWords): string | null {
  const inner = /^\{\{([^}]*)\}\}$/.exec(token)?.[1].trim()
  if (!inner) return null
  const at = inner.indexOf(':')
  const name = (at < 0 ? inner : inner.slice(0, at)).trim().toLowerCase()
  const rest = at < 0 ? '' : inner.slice(at + 1).trim()
  if (name === 'cursor') return ''
  if (name === 'input') return rest.split('|')[0].trim() || null
  if (name === 'author' || name === 'title' || name === 'workspace') return words[name]
  if (name === 'weekday') return now.toLocaleDateString(locale, { weekday: 'long' })
  if (name === 'time') return `${two(now.getHours())}:${two(now.getMinutes())}`
  if (name === 'date') return /^(?:YYYY|GGGG|M{1,4}|DD?|WW?|d{3,4}|[\s.,/()년월일주차-])*$/.test(rest.replace(/\[[^\]]*\]/g, '')) ? formatDay(now, rest || 'YYYY-MM-DD', locale) : words.date
  return name.startsWith('date') ? words.date : null
}
