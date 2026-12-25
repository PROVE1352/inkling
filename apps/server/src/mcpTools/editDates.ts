/**
 * When the text an agent is given was last changed (docs/adr/2871-*), printed next to who edited it.
 *
 * The page's date is its newest change-log row (the row "edited by" names), or pages.updated_at once
 * the log no longer holds one (it is kept CHANGE_FEED_RETENTION_DAYS). A section's own date matters
 * more: a page edited today may still hold a section from last spring. The log has one row per changed
 * section; a section without a row is as old as the page's page_added row while that is kept, and
 * older than everything kept after that ("earlier").
 *
 * Days are UTC, as everywhere in tool output. No database here: the query is sectionDates.ts.
 */
/** `12-20` in the current year, `2025-12-20` before: the same for a whole year, so output stays cacheable. */
export function editDay(at: Date | string, now = new Date()): string {
  const day = new Date(at).toISOString().slice(0, 10)
  return day.slice(0, 4) === now.toISOString().slice(0, 4) ? day.slice(5) : day
}

/** Last change of a section: a time, 'earlier' (before every kept log row), or absent when the page has no log at all. */
export type SectionDates = Map<string, Date | 'earlier'>
export const keyOf = (pageId: string, anchor: string) => `${pageId} ${anchor}`

/** The newest of several sections shown together. */
export function newestOf(dates: SectionDates | undefined, pageId: string, anchors: string[]): Date | 'earlier' | null {
  let best: Date | 'earlier' | null = null
  for (const a of anchors) {
    const d = dates?.get(keyOf(pageId, a))
    // one unknown date leaves the whole unknown
    if (d === undefined) return null
    if (best === null || best === 'earlier' || (d !== 'earlier' && d > best)) best = d
  }
  return best
}

/**
 * The line of a section read: `edited: 09-03`, `edited: before 12-20` (older than the page's last edit),
 * several sections grouped by day: `edited: 12-20 §a, §b; 09-03 §c`. A line of its own, because clients
 * read the version at the end of the `§anchor v=…` lines. Null when no day is known.
 */
export function sectionEditedLine(pageDay: string | null, dates: SectionDates | undefined, pageId: string, anchors: string[], now = new Date()): string | null {
  const byDay = new Map<string, string[]>()
  for (const a of anchors) {
    const d = dates?.get(keyOf(pageId, a))
    const day = d instanceof Date ? editDay(d, now) : pageDay && `${d ? 'before ' : ''}${pageDay}`
    if (day) byDay.set(day, [...(byDay.get(day) ?? []), a])
  }
  if (!byDay.size) return null
  const one = byDay.size === 1
  return `edited: ${[...byDay].map(([day, list]) => (one ? day : `${day} ${list.map((a) => `§${a}`).join(', ')}`)).join('; ')}`
}

/** `, section 09-03` when a section is older than its page's last edit, else ''. */
export function sectionDateNote(pageDay: string | null, section: Date | 'earlier' | null, now = new Date()): string {
  if (section === null) return ''
  const day = section === 'earlier' ? section : editDay(section, now)
  return day === pageDay ? '' : `, section ${day}`
}
