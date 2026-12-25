/**
 * What "today" is when the caller does not say (docs/adr/2740-*): the day in the server's time zone
 * (`TZ`, UTC when unset), the one reminders, due lists and daily notes already use. A request that
 * names its own day or offset (the web's query and chart blocks) keeps it.
 *
 * Everything reads the process zone through Date's local fields, so a zone with daylight saving gets
 * the offset of the day in question, not the one of now.
 */

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** Server-local calendar day of an instant, YYYY-MM-DD. */
export function localISODate(d: Date): string {
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Today on the server's clock. */
export function serverToday(now: Date = new Date()): string {
  return localISODate(now)
}

/**
 * The day and UTC offset (minutes) a query runs with: each as the caller gave it. An offset alone
 * also decides the day; what is still missing is the server's.
 */
export function queryDay(given: { today?: string; tzOffsetMinutes?: number } = {}, now: Date = new Date()): { today: string; tz: number } {
  const tz = given.tzOffsetMinutes ?? -now.getTimezoneOffset()
  const today =
    given.today ?? (given.tzOffsetMinutes === undefined ? serverToday(now) : new Date(now.getTime() + tz * 60_000).toISOString().slice(0, 10))
  return { today, tz: tz || 0 }
}

/**
 * First instant of the server-local day `plusDays` after `day` (YYYY-MM-DD), written like the
 * automatic timestamps (`isoSql`, collectionQuery/autoValues.ts) so the two compare as text. A day
 * whose midnight does not exist starts when its clock does. Clamped to the four-digit years.
 */
export function dayStartIso(day: string, plusDays = 0): string {
  const [y, m, d] = day.split('-').map(Number)
  const at = new Date(2000, 0, 1)
  at.setFullYear(y, m - 1, d + plusDays)
  const iso = at.toISOString()
  if (iso.startsWith('+')) return '9999-12-31T23:59:59.999Z'
  return iso.startsWith('-') ? '0000-01-01T00:00:00.000Z' : iso
}
