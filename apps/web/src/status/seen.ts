// What the admin status strip at the foot of the app shows (docs/adr/2941-*): only what cannot wait, until it is
// closed. A new failure shows at once, the same one again after a day. Everything else stands on the admin screen alone.

export type Problem = { key: string; level: string; data?: Record<string, unknown> }

/**
 * Something that worked has failed, or data is about to be lost: every error, a scheduled backup that did not
 * happen, a disk running full. A setting that was never made, an ordinary new version and a hint are not.
 */
export function isUrgent(p: Problem): boolean {
  if (p.level === 'error') return true
  if (p.level !== 'warn') return false
  if (p.key === 'backup.lastRun') return p.data?.reason === 'missed' || p.data?.reason === 'never'
  return p.key === 'storage.dataDisk' || p.key === 'storage.backupDisk' || p.key === 'storage.instanceFuse'
}

/**
 * The same news: the item, how bad it is, why, and which failure of a backup it was (each run that fails is one). Not
 * the numbers or the time of a check, which change by themselves.
 */
export function problemId(p: Problem): string {
  const why = p.data?.reason ?? p.data?.state ?? p.data?.latest
  const failed = p.level === 'error' && p.key.startsWith('backup.') ? (p.data?.failedAt ?? p.data?.at) : undefined
  return [p.key, p.level, why, failed].filter((x) => typeof x === 'string' && x).join(':')
}

/** Closing the strip is for a day: what still fails tomorrow is said again. */
export const CLOSED_MS = 24 * 60 * 60 * 1000

/** What was closed, and when. */
export type Closed = Record<string, number>

const MAX_ENTRIES = 100
const storageKey = (userId: string) => `inkling-admin-status-closed:${userId}`

/**
 * Closed on this browser. Per admin in localStorage: cleared storage only means the strip shows once more, and so does
 * the list without times of 0.30.
 */
export function readClosed(userId: string): Closed {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}') as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === 'number'))
  } catch {
    return {}
  }
}

export function writeClosed(userId: string, closed: Closed): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(Object.fromEntries(Object.entries(closed).slice(-MAX_ENTRIES))))
  } catch {
    // storage unavailable: the strip may show again next time
  }
}

/** Closed less than a day ago and still there. One that was solved is forgotten, so that it is news when it comes back. */
export const stillClosed = (closed: Closed, issues: Problem[], now: number): Closed => {
  const there = new Set(issues.map(problemId))
  // a time in the future is a clock that was wrong: not a reason to stay quiet
  return Object.fromEntries(Object.entries(closed).filter(([id, at]) => there.has(id) && at <= now && now - at < CLOSED_MS))
}

export const openProblems = <T extends Problem>(issues: T[], closed: Closed, now: number): T[] => {
  const quiet = stillClosed(closed, issues, now)
  return issues.filter((p) => isUrgent(p) && !(problemId(p) in quiet))
}
