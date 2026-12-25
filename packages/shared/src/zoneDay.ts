// The calendar day of an instant in a time zone (docs/adr/2740-*): created / edited time is a moment,
// a view filter compares it with a day, and the day depends on whose clock is asked.

/** YYYY-MM-DD of an ISO timestamp; the first ten characters of anything that is not one. */
export type DayOf = (iso: string) => string

const pad = (n: number, w = 2): string => String(n).padStart(w, '0')

/** The day in the zone this code runs in: the viewer's in the browser, `TZ` on the server. */
export const localDay: DayOf = (iso) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** The day in an IANA zone; `localDay` when the zone is missing or unknown to this runtime. */
export function dayInZone(timeZone: string | null | undefined): DayOf {
  if (!timeZone) return localDay
  let format: Intl.DateTimeFormat
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' })
  } catch {
    return localDay
  }
  return (iso) => {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
    const part: Record<string, string> = {}
    for (const p of format.formatToParts(d)) part[p.type] = p.value
    return `${part.year.padStart(4, '0')}-${part.month}-${part.day}`
  }
}
