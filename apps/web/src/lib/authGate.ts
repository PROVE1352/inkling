// What a screen that needs a signed-in person does with the /auth/me query (docs/adr/2615-*).
// Only a 401 says "no session". A 429 (the request limit of a shared address), a 5xx or no answer at
// all say nothing about the session: the screen waits and asks again instead of going to /login.

/** The fields of the `useMe()` result the decision needs. */
export type AuthQuery = {
  data?: unknown
  error: unknown
  failureReason: unknown
  fetchStatus: 'fetching' | 'paused' | 'idle'
}

/**
 * - `ok`: signed in, as far as this tab knows (a failed refetch keeps what it had).
 * - `login`: the server answered that there is no session.
 * - `loading`: the first answer is on its way.
 * - `unreachable`: no usable answer yet; the query asks again by itself.
 */
export type AuthGate = 'ok' | 'login' | 'loading' | 'unreachable'

function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null | undefined)?.status
  return typeof s === 'number' ? s : null
}

export function authGate(me: AuthQuery): AuthGate {
  // `error`, not `failureReason`: signing in writes `data` by hand, which clears only the former.
  if (statusOf(me.error) === 401) return 'login'
  if (me.data) return 'ok'
  if (me.error || me.failureReason || me.fetchStatus === 'paused') return 'unreachable'
  return 'loading'
}

/** Worth asking again: no HTTP answer, a server error, or the request limit. Other 4xx will not change. */
export function shouldRetryAuth(err: unknown): boolean {
  const s = statusOf(err)
  return s === null || s === 429 || s >= 500
}

const MAX_BACKOFF_MS = 30_000
const MAX_RETRY_AFTER_MS = 5 * 60_000

/**
 * Wait before asking again: at least the server's Retry-After, plus up to a second so the tabs behind
 * one address do not all come back at once; without one 1 s, 2 s, 4 s … up to 30 s.
 */
export function authRetryDelay(failureCount: number, err: unknown): number {
  const after = (err as { retryAfterMs?: unknown } | null | undefined)?.retryAfterMs
  if (typeof after === 'number') return Math.min(after, MAX_RETRY_AFTER_MS) + Math.random() * 1000
  return Math.min(1000 * 2 ** failureCount, MAX_BACKOFF_MS)
}

/** Retry-After as milliseconds: seconds or an HTTP date; null when absent or unreadable. */
export function parseRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  if (/^\s*\d+\s*$/.test(value)) return Number(value) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, at - now)
}
