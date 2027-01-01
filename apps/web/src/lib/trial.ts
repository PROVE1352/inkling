// Trial accounts (TRIAL_ACCOUNTS, docs/adr/2555-*): the pure parts of the "Try without an account"
// button and the trial badge, kept apart so they can be tested without a browser.

/** The server refuses a trial (and a sign-up with bot checks) sent within this long of the screen appearing. */
export const TRIAL_MIN_FORM_MS = 2_000
/** A little over the minimum, so a clock that ticks coarsely still lands past it. */
const MARGIN_MS = 50

/**
 * How long the button waits before sending, given when the screen appeared (`shownAt`) and the click
 * (`now`): 0 once the screen has been up long enough, otherwise the rest. A person who clicks at once
 * sees the spinner a moment longer instead of a 400 SIGNUP_CHECK_FAILED.
 */
export function trialDelayMs(shownAt: number, now: number): number {
  const left = TRIAL_MIN_FORM_MS + MARGIN_MS - (now - shownAt)
  return left > 0 ? left : 0
}

/** `formMs` as sent: the time the screen has been up when the request leaves. */
export function trialFormMs(shownAt: number, sentAt: number): number {
  return Math.max(0, Math.round(sentAt - shownAt))
}

/**
 * Whole hours until the account is deleted, rounded up ("deleted in 24 h" right after it is made, "1 h"
 * in its last hour), 0 once the time has passed, null for a date that does not parse.
 */
export function hoursLeft(expiresAt: string, now: number): number | null {
  const at = Date.parse(expiresAt)
  if (Number.isNaN(at)) return null
  const ms = at - now
  return ms <= 0 ? 0 : Math.ceil(ms / 3_600_000)
}

/** That time in words: hours below two days, whole days from there on, never more than there is left. */
export function trialTime(hours: number): { key: 'trial.hours' | 'trial.days'; count: number } {
  return hours < 48 ? { key: 'trial.hours', count: hours } : { key: 'trial.days', count: Math.floor(hours / 24) }
}

/** The translation key of a trial error the button or a refused action shows, or null for any other code. */
export function trialErrorKey(code: string): string | null {
  switch (code) {
    case 'TRIAL_RESTRICTED':
    case 'TRIAL_FULL':
    case 'TRIAL_NEEDS_CONSENT':
    case 'TRIAL_OFF':
    case 'ALREADY_SIGNED_IN':
      return `errors.${code}`
    default:
      return null
  }
}

/** Which kind of account this browser used last: kept per device, read when somebody comes to /login signed out. */
export type LastAccount = 'trial' | 'own'
const LAST_ACCOUNT = 'inkling:lastAccount'

export function rememberAccount(kind: LastAccount): void {
  try {
    localStorage.setItem(LAST_ACCOUNT, kind)
  } catch {
    // ignore storage failures
  }
}

export function lastAccount(): LastAccount | null {
  try {
    const v = localStorage.getItem(LAST_ACCOUNT)
    return v === 'trial' || v === 'own' ? v : null
  } catch {
    return null
  }
}

/** Router state of a link to /login: `form` asks for the fields, or for the button; nothing leaves it to `opensForm`. */
export interface LoginState {
  form?: boolean
}

/** Query parameters of /login that speak to somebody who signs in: where to go on, a filled-in address, or what just happened. */
const SIGN_IN_PARAMS = ['next', 'email', 'reset', 'deleted', 'oidc_error']

/**
 * Whether /login opens with the fields (docs/adr/3260-*) on a server whose trial button can be pressed. Somebody new gets the one button. Whoever was
 * sent here from inside (an invitation, a page, a session that ended) or had an account of their own in this browser gets the fields at once; a trial
 * account that is gone has nothing to sign in with. `state.form` is what was pressed, or true for a page that needed a session.
 */
export function opensForm(a: { params: URLSearchParams; hash: string; state: LoginState | null; last: LastAccount | null }): boolean {
  if (a.state?.form === false) return false
  if (a.hash.startsWith('#totp=') || SIGN_IN_PARAMS.some((k) => a.params.get(k))) return true
  return a.last === 'own' || a.state?.form === true
}
