import { useEffect, useState } from 'react'
import { t } from '../i18n'

// Where an agent wrote a moment ago (docs/adr/3182-*): said beside the section or the row for a minute after the server had the
// change, then not any more. Only what was written; that an agent reads something is not shown.

export const NOW_MS = 60_000

/** By the reader's clock, like the claims: one that is a minute off says nothing. */
export function isNow(at: string, now = Date.now()): boolean {
  const ms = now - Date.parse(at)
  return ms < NOW_MS && ms > -NOW_MS
}

/** "Bob's Claude Code, just now" */
export function nowText(e: { client?: string | null; person?: string | null; own?: boolean }): string {
  if (!e.client || (!e.own && !e.person)) return t('agentNow.some')
  return e.own ? t('agentNow.own', { client: e.client }) : t('agentNow.of', { name: e.person ?? '', client: e.client })
}

/** Renders again when the minute of the next one is over; without one there is no timer. */
export function useNowEnds(times: readonly string[]): void {
  const [, over] = useState(0)
  const now = times.filter((at) => isNow(at)).map((at) => Date.parse(at))
  const end = now.length ? Math.min(...now) + NOW_MS : null
  useEffect(() => {
    if (end === null) return
    const h = window.setTimeout(() => over((v) => v + 1), Math.max(0, end - Date.now()) + 50)
    return () => window.clearTimeout(h)
  }, [end])
}
