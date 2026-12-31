import net from 'node:net'
import type { DisabledFeatureName, FileSettingDTO, ServerSettingDTO, SettingKind, SettingSection, SettingService } from '@inkling/shared'
import { DISABLED_FEATURE_NAMES, isDisabledFeatureName } from '@inkling/shared'
import { agentUploadEnv, AGENT_UPLOAD_DAILY_DEFAULT_MB, AGENT_UPLOAD_DEFAULT_MB, AGENT_UPLOAD_HARD_MAX_MB } from '../agentUploads'
import { endpointLabel } from '../context/semanticConfig'
import { AUTH_GUARD_DEFAULTS, env, updateEnv } from '../env'
import {
  DEFAULT_WORKSPACE_RESTORE_DAYS,
  FILE_MB_CEILING,
  INSTANCE_CONTACT_MAX,
  INSTANCE_LABEL_MAX,
  INSTANCE_NOTICE_MAX,
  limits,
  parseInstanceContact,
  TRASH_DAYS_MIN,
  VERSIONS_PER_PAGE_CEILING,
} from '../limits'
import { isSecureUrl } from '../oidc'

/**
 * Every setting of the server, in one place (docs/adr/3210-*): the ones the admin screen can set, with kind, range,
 * default and what they fall to when the stored value cannot be read, and the ones only the settings file has.
 * registry.test.ts holds `.env.example`, compose.yaml and docs/OPERATIONS.md against these lists.
 */
export interface ScreenSetting {
  name: string
  section: SettingSection
  kind: SettingKind
  min?: number
  max?: number
  options?: readonly string[]
  /** null = none */
  default: string | null
  /** Asks for the password again. */
  confirm?: true
  /**
   * What stands in for a stored value that cannot be read (docs/adr/3212-*): sign-up closes, a limit falls to its
   * lowest, and a time after which something is deleted never gets shorter. null = the default.
   */
  broken: string | null
  /** The value the server uses right now, read from where it is used. */
  now: () => string | null
  /** One of the values a service is reached with (docs/adr/3214-*): tried out together before the service is on. */
  service?: SettingService
  /** Says where the service is: a stored secret does not follow to another place. */
  target?: true
  /** An address that takes https only, except on this machine, as the check of the file does (oidc.ts). */
  https?: true
  /** The switch of a service: no environment variable of its own. */
  turns?: SettingService
}

const num = (n: number | null | undefined) => (n == null ? null : String(n))
const flag = (on: boolean) => (on ? '1' : '0')
const mb = (bytes: number | null) => (bytes === null ? '0' : String(Math.round((bytes / 1048576) * 1000) / 1000))
const FLAG = ['0', '1'] as const
const MANY = 1_000_000
/** 100 TB */
const HUGE_MB = 100_000_000
const YEARS = 3650

/** Of a service: what the file or the screen says, also while the service is off. */
const said = (name: string) => () => {
  const s = settingOf(name)!
  if (!lockedBy(name)) return stored.get(name)?.value ?? s.default
  const text = process.env[name]?.trim() || null
  // the file may have a key in the address, which nobody asked to see here
  return text && s.kind === 'url' && !isServiceUrl(text) ? endpointLabel(text) : text
}
const turned = (id: SettingService) => () => flag(serviceLock(id) ? serviceOn(id) : stored.get(`${id}.on`)?.value === '1')

export const SCREEN_SETTINGS: readonly ScreenSetting[] = [
  { name: 'INSTANCE_LABEL', section: 'general', kind: 'text', max: INSTANCE_LABEL_MAX, default: null, broken: null, now: () => limits.instanceLabel },
  { name: 'INSTANCE_CONTACT', section: 'general', kind: 'contact', max: INSTANCE_CONTACT_MAX, default: null, broken: null, now: () => limits.instanceContact?.replace(/^mailto:/, '') ?? null },
  // no default language = each browser's own, and English in mail
  { name: 'DEFAULT_LOCALE', section: 'general', kind: 'choice', options: ['en', 'ko'], default: null, broken: null, now: () => (env.defaultLocaleConfigured ? env.defaultLocale : null) },
  { name: 'INSTANCE_NOTICE', section: 'general', kind: 'longText', max: INSTANCE_NOTICE_MAX, default: null, broken: null, now: () => limits.instanceNotice ?? null },

  { name: 'SIGNUP_REQUIRE_KEY', section: 'signup', kind: 'switch', options: FLAG, default: flag(env.isProd), confirm: true, broken: '1', now: () => flag(env.signupRequireKey) },
  { name: 'REQUIRE_EMAIL_VERIFICATION', section: 'signup', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '1', now: () => flag(env.requireEmailVerification) },
  // 1: whoever set it has an account, so sign-up is closed
  { name: 'SIGNUP_MAX_USERS', section: 'signup', kind: 'count', min: 1, max: MANY, default: null, confirm: true, broken: '1', now: () => num(limits.signupMaxUsers) },
  { name: 'SIGNUP_PER_HOUR', section: 'signup', kind: 'count', min: 1, max: MANY, default: null, confirm: true, broken: '1', now: () => num(limits.signupPerHour) },
  { name: 'SIGNUP_PER_IP_PER_DAY', section: 'signup', kind: 'count', min: 1, max: MANY, default: null, confirm: true, broken: '1', now: () => num(limits.signupPerIpPerDay) },

  { name: 'oidc.on', section: 'login', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '0', turns: 'oidc', now: turned('oidc') },
  { name: 'OIDC_ISSUER', section: 'login', kind: 'url', max: 500, default: null, confirm: true, broken: null, service: 'oidc', target: true, https: true, now: said('OIDC_ISSUER') },
  { name: 'OIDC_CLIENT_ID', section: 'login', kind: 'text', max: 300, default: null, confirm: true, broken: null, service: 'oidc', now: said('OIDC_CLIENT_ID') },
  { name: 'OIDC_CLIENT_SECRET', section: 'login', kind: 'secret', max: 2000, default: null, confirm: true, broken: null, service: 'oidc', now: () => null },
  // unreadable: a domain nobody has, so nobody new comes in
  { name: 'OIDC_ALLOWED_DOMAINS', section: 'login', kind: 'domains', max: 2000, default: null, confirm: true, broken: 'unreadable.invalid', now: said('OIDC_ALLOWED_DOMAINS') },
  { name: 'OIDC_NAME', section: 'login', kind: 'text', max: 40, default: 'SSO', broken: null, now: () => env.oidc.name },
  { name: 'OIDC_AUTO_CREATE', section: 'login', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '0', now: () => flag(env.oidc.autoCreate) },
  { name: 'OIDC_LINK_EXISTING', section: 'login', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '0', now: () => flag(env.oidc.linkExisting) },
  { name: 'OIDC_REQUIRE_MFA', section: 'login', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '1', now: () => flag(env.oidc.requireMfa) },

  // Narrower than the file: from here nobody may set numbers that shut themselves out with two typing mistakes.
  { name: 'AUTH_GUARD_MAX_FAILURES', section: 'login', kind: 'count', min: 3, max: 1000, default: num(AUTH_GUARD_DEFAULTS.maxFailures), confirm: true, broken: null, now: () => num(env.authGuard.maxFailures) },
  { name: 'AUTH_GUARD_WINDOW_MINUTES', section: 'login', kind: 'count', min: 1, max: 1440, default: num(AUTH_GUARD_DEFAULTS.windowMinutes), confirm: true, broken: null, now: () => num(env.authGuard.windowMinutes) },
  { name: 'AUTH_GUARD_BAN_MINUTES', section: 'login', kind: 'count', min: 1, max: 1440, default: num(AUTH_GUARD_DEFAULTS.banMinutes), confirm: true, broken: null, now: () => num(env.authGuard.banMinutes) },
  { name: 'AUTH_GUARD_BAN_MAX_HOURS', section: 'login', kind: 'count', min: 1, max: 720, default: num(AUTH_GUARD_DEFAULTS.banMaxHours), confirm: true, broken: null, now: () => num(env.authGuard.banMaxHours) },
  { name: 'AUTH_GUARD_ACCOUNT_FAILURES', section: 'login', kind: 'count', min: 2, max: 1000, default: num(AUTH_GUARD_DEFAULTS.accountFailures), confirm: true, broken: null, now: () => num(env.authGuard.accountFailures) },

  // Unreadable, mail stays on and fails where it is seen: off, REQUIRE_EMAIL_VERIFICATION would let everybody in.
  { name: 'mail.on', section: 'mail', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '1', turns: 'mail', now: turned('mail') },
  { name: 'SMTP_HOST', section: 'mail', kind: 'host', max: 253, default: null, confirm: true, broken: 'unreadable.invalid', service: 'mail', target: true, now: said('SMTP_HOST') },
  // no port = 587, or 465 with SMTP_SECURE
  { name: 'SMTP_PORT', section: 'mail', kind: 'count', min: 1, max: 65535, default: null, confirm: true, broken: null, service: 'mail', target: true, now: said('SMTP_PORT') },
  { name: 'SMTP_SECURE', section: 'mail', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '1', service: 'mail', target: true, now: said('SMTP_SECURE') },
  { name: 'SMTP_USER', section: 'mail', kind: 'text', max: 320, default: null, confirm: true, broken: null, service: 'mail', now: said('SMTP_USER') },
  { name: 'SMTP_PASS', section: 'mail', kind: 'secret', max: 2000, default: null, confirm: true, broken: null, service: 'mail', now: () => null },
  { name: 'MAIL_FROM', section: 'mail', kind: 'mailbox', max: 320, default: null, confirm: true, broken: 'unreadable@unreadable.invalid', service: 'mail', now: said('MAIL_FROM') },

  { name: 'LIMIT_INSTANCE_STORAGE_MB', section: 'limits', kind: 'megabytes', min: 1, max: HUGE_MB, default: null, broken: '1', now: () => num(limits.instanceStorageMb) },
  { name: 'LIMIT_FILE_MB', section: 'limits', kind: 'megabytes', min: 0.1, max: FILE_MB_CEILING, default: null, broken: '0.1', now: () => num(limits.fileMb) },
  { name: 'LIMIT_WORKSPACES_TOTAL', section: 'limits', kind: 'count', min: 1, max: MANY, default: null, broken: '1', now: () => num(limits.workspacesTotal) },
  { name: 'LIMIT_WORKSPACES_PER_USER', section: 'limits', kind: 'count', min: 1, max: MANY, default: null, broken: '1', now: () => num(limits.workspacesPerUser) },
  { name: 'LIMIT_WORKSPACE_STORAGE_MB', section: 'limits', kind: 'megabytes', min: 1, max: HUGE_MB, default: null, broken: '1', now: () => num(limits.workspaceStorageMb) },
  { name: 'LIMIT_PAGES_PER_WORKSPACE', section: 'limits', kind: 'count', min: 1, max: 100 * MANY, default: null, broken: '1', now: () => num(limits.pagesPerWorkspace) },
  { name: 'LIMIT_MEMBERS_PER_WORKSPACE', section: 'limits', kind: 'count', min: 1, max: MANY, default: null, broken: '1', now: () => num(limits.membersPerWorkspace) },
  { name: 'LIMIT_TRASH_DAYS', section: 'limits', kind: 'count', min: TRASH_DAYS_MIN, max: YEARS, default: null, broken: null, now: () => num(limits.trashDays) },
  { name: 'WORKSPACE_RESTORE_DAYS', section: 'limits', kind: 'count', min: 1, max: YEARS, default: num(DEFAULT_WORKSPACE_RESTORE_DAYS), broken: num(YEARS), now: () => num(limits.workspaceRestoreDays) },
  { name: 'LIMIT_VERSIONS_PER_PAGE', section: 'limits', kind: 'count', min: 1, max: VERSIONS_PER_PAGE_CEILING, default: null, broken: null, now: () => num(limits.versionsPerPage) },

  { name: 'DISABLED_FEATURES', section: 'features', kind: 'features', options: DISABLED_FEATURE_NAMES, default: null, broken: DISABLED_FEATURE_NAMES.join(','), now: () => limits.disabledFeatures.join(',') || null },
  { name: 'ONBOARDING', section: 'features', kind: 'switch', options: ['off', 'on'], default: 'on', broken: null, now: () => (onboardingOn() ? 'on' : 'off') },

  { name: 'AGENT_UPLOADS', section: 'links', kind: 'choice', options: ['on', 'off', 'never'], default: 'on', broken: 'never', now: () => agentUploadEnv.mode },
  { name: 'AGENT_UPLOAD_MAX_MB', section: 'links', kind: 'megabytes', min: 0.1, max: AGENT_UPLOAD_HARD_MAX_MB, default: num(AGENT_UPLOAD_DEFAULT_MB), broken: '0.1', now: () => mb(agentUploadEnv.maxBytes) },
  // 0 = no budget
  { name: 'AGENT_UPLOAD_DAILY_MB', section: 'links', kind: 'megabytes', min: 0, max: HUGE_MB, default: num(AGENT_UPLOAD_DAILY_DEFAULT_MB), broken: '1', now: () => mb(agentUploadEnv.dailyBytes) },
  // Both delete registrations nobody used: unreadable, the first deletes nothing and the second keeps a cap.
  { name: 'OAUTH_UNUSED_CLIENT_HOURS', section: 'links', kind: 'count', min: 1, max: 24 * YEARS, default: null, broken: null, now: () => num(limits.oauthUnusedClientHours) },
  { name: 'OAUTH_UNUSED_CLIENT_MAX', section: 'links', kind: 'count', min: 1, max: MANY, default: null, broken: '500', now: () => num(limits.oauthUnusedClientMax) },

  { name: 'search.on', section: 'links', kind: 'switch', options: FLAG, default: '0', confirm: true, broken: '0', turns: 'search', now: turned('search') },
  { name: 'EMBEDDING_URL', section: 'links', kind: 'url', max: 500, default: null, confirm: true, broken: null, service: 'search', target: true, now: said('EMBEDDING_URL') },
  { name: 'EMBEDDING_MODEL', section: 'links', kind: 'text', max: 200, default: null, confirm: true, broken: null, service: 'search', now: said('EMBEDDING_MODEL') },
  { name: 'EMBEDDING_API_KEY', section: 'links', kind: 'secret', max: 2000, default: null, confirm: true, broken: null, service: 'search', now: () => null },
  { name: 'EMBEDDING_DIMENSIONS', section: 'links', kind: 'count', min: 1, max: 16_384, default: null, confirm: true, broken: null, service: 'search', now: said('EMBEDDING_DIMENSIONS') },
  // no switch: on while there is a token
  { name: 'NOTION_TOKEN', section: 'links', kind: 'secret', max: 2000, default: null, confirm: true, broken: null, service: 'notion', now: () => null },

  { name: 'UPDATE_CHECK', section: 'update', kind: 'switch', options: ['off', 'github'], default: 'off', broken: null, now: () => updateEnv.check ?? 'off' },
  { name: 'UPDATE_MODE', section: 'update', kind: 'choice', options: ['prompt', 'force'], default: 'prompt', broken: null, now: () => updateEnv.mode },
]

export const settingOf = (name: string): ScreenSetting | undefined => SCREEN_SETTINGS.find((s) => s.name === name)

type Env = Record<string, string | undefined>

// ---------------------------------------------------------------------------
// Services: what the server reaches out with (docs/adr/3214-*)
// ---------------------------------------------------------------------------

/** On when each of these has a value, wherever it comes from (env.ts mailEnabled, oidc.ts, semanticConfig.ts, routes/notion.ts). */
export const NEEDED: Record<SettingService, readonly string[]> = {
  mail: ['SMTP_HOST', 'MAIL_FROM'],
  oidc: ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'],
  search: ['EMBEDDING_URL', 'EMBEDDING_MODEL'],
  notion: ['NOTION_TOKEN'],
}
export const valuesOf = (id: SettingService): ScreenSetting[] => SCREEN_SETTINGS.filter((s) => s.service === id)

/**
 * The file has all of a service or nothing of it: a password from the screen must not go to a server the file names. A
 * switch or a number alone (`SMTP_SECURE=0` came with the example file up to 0.46) names nothing and decides nothing.
 * LOGIN_ID_MODE=username knows no addresses, so mail and company sign-in stay off (limits.ts).
 */
export function serviceLock(id: SettingService, e: Env = process.env): string | null {
  if ((id === 'mail' || id === 'oidc') && e.LOGIN_ID_MODE?.trim().toLowerCase() === 'username') return 'LOGIN_ID_MODE'
  return valuesOf(id).find((s) => s.kind !== 'switch' && s.kind !== 'count' && e[s.name]?.trim())?.name ?? null
}

/** Links in mail and the way back from the provider are never built from a request (origin.ts). */
export const serviceNeeds = (id: SettingService, e: Env = process.env): 'PUBLIC_URL' | null =>
  (id === 'mail' || id === 'oidc') && !e.PUBLIC_URL?.trim() && !e.APP_URL?.trim() ? 'PUBLIC_URL' : null

export const serviceOn = (id: SettingService, e: Env = effectiveEnv()): boolean => NEEDED[id].every((name) => !!e[name]?.trim())

/** Turned on on the screen: its values may go into use. */
export const switchedOn = (id: SettingService, from: ReadonlyMap<string, StoredSetting> = stored): boolean => id === 'notion' || from.get(`${id}.on`)?.value === '1'

/** The variable that decides `name` instead of the screen, or null. An empty one decides nothing, as before. */
export function lockedBy(name: string, e: Env = process.env): string | null {
  const s = settingOf(name)
  const service = s?.service ?? s?.turns
  if (service) return serviceLock(service, e)
  if (e[name]?.trim()) return name
  if (name === 'SIGNUP_REQUIRE_KEY' && e.DELEGATED_AUTH_URL?.trim()) return 'DELEGATED_AUTH_URL'
  return null
}

/**
 * A value as it is stored, or null when it is not one this setting can have. What comes out is always a text that
 * parseLimitsEnv, parseAgentUploadEnv and env.ts take as written.
 */
export function readSetting(s: ScreenSetting, raw: string): string | null {
  const text = raw.trim()
  if (!text) return null
  switch (s.kind) {
    case 'text':
      return [...text].length > s.max! || /\p{Cc}/u.test(text) ? null : text
    case 'longText': {
      const t = text.replace(/\r\n?/g, '\n')
      return [...t].length > s.max! || /[^\P{Cc}\n]/u.test(t) ? null : t
    }
    case 'contact':
      try {
        return parseInstanceContact(text)?.replace(/^mailto:/, '') ?? null
      } catch {
        return null
      }
    case 'choice':
    case 'switch':
      return s.options!.includes(text) ? text : null
    case 'count':
    case 'megabytes': {
      if (!(s.kind === 'count' ? /^\d{1,12}$/ : /^\d{1,12}(\.\d{1,3})?$/).test(text)) return null
      const n = Number(text)
      return n < s.min! || n > s.max! ? null : String(n)
    }
    case 'host':
      return net.isIP(text) || (/^[a-z0-9_]([a-z0-9._-]*[a-z0-9_])?$/i.test(text) && text.length <= s.max!) ? text : null
    case 'url':
      return isServiceUrl(text) && (!s.https || isSecureUrl(new URL(text))) && text.length <= s.max! ? text : null
    case 'mailbox':
      return text.length <= s.max! && /^(?:[^\p{Cc}<>@]*<[^\s@<>]+@[^\s@<>]+>|[^\s@<>]+@[^\s@<>]+)$/u.test(text) ? text : null
    case 'domains': {
      const names = text.toLowerCase().split(/[\s,]+/).map((d) => d.replace(/^@/, '')).filter(Boolean)
      return names.length && text.length <= s.max! && names.every((d) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z0-9-]{2,}$/.test(d)) ? [...new Set(names)].join(',') : null
    }
    case 'secret':
      // a key travels in a header, and what fetch says about one it cannot send repeats it
      return text.length > s.max! || (s.service === 'mail' ? /\p{Cc}/u : /[^\x20-\x7e]/).test(text) ? null : text
    case 'features': {
      const names = featureNames(text)
      return names.length && names.every(isDisabledFeatureName) ? [...new Set(names)].sort().join(',') : null
    }
  }
}

/** http or https, without a password or key in it: an address is shown again. `api-version` is part of some addresses. */
function isServiceUrl(text: string): boolean {
  try {
    const u = new URL(text)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password && !u.hash && [...u.searchParams.keys()].every((k) => k === 'api-version') && !/\s/.test(text)
  } catch {
    return false
  }
}

const featureNames = (text: string) => text.toLowerCase().split(/[\s,]+/).filter(Boolean)

/** What a stored value that readSetting refused counts as; null = the default. */
export function brokenValue(s: ScreenSetting, raw: string | null): string | null {
  if (s.kind !== 'features' || raw === null) return s.broken
  // the names it does know stay off; with none left, everything does
  const known = featureNames(raw).filter((n): n is DisabledFeatureName => isDisabledFeatureName(n))
  return known.length ? [...new Set(known)].sort().join(',') : s.broken
}

// ---------------------------------------------------------------------------
// The values the screen has, in memory: read once at boot, changed by a save (store.ts). A request reads no database.
// ---------------------------------------------------------------------------

export interface StoredSetting {
  /** null = back at the default. Of a secret the secret itself: only `effectiveEnv` and a test (services.ts) read it. */
  value: string | null
  rev: number
  broken: boolean
}

export const stored = new Map<string, StoredSetting>()

/**
 * What the server runs with: its environment, and for a variable that is empty or absent there, the stored value. The
 * values of a service only while it is turned on and has what it needs.
 */
export function effectiveEnv(base: Env = process.env, from: ReadonlyMap<string, StoredSetting> = stored): Env {
  const e = { ...base }
  for (const s of SCREEN_SETTINGS) {
    const value = from.get(s.name)?.value ?? null
    if (s.turns) continue
    if (!s.service) {
      if (value !== null && !base[s.name]?.trim()) e[s.name] = value
    } else if (!serviceLock(s.service, base) && !serviceNeeds(s.service, base) && switchedOn(s.service, from)) {
      if (value === null) delete e[s.name]
      else e[s.name] = value
    }
  }
  return e
}

/** ONBOARDING is read at each use, from the environment first (tests and `.env` change it there). */
export function onboardingOn(): boolean {
  const v = (process.env.ONBOARDING?.trim() || stored.get('ONBOARDING')?.value || '').toLowerCase()
  return !['off', '0', 'false', 'no'].includes(v)
}

export function settingDto(s: ScreenSetting): ServerSettingDTO {
  const row = stored.get(s.name)
  const locked = lockedBy(s.name)
  return {
    name: s.name,
    section: s.section,
    kind: s.kind,
    value: s.now(),
    default: s.default,
    stored: !!row && (row.value !== null || row.broken),
    lockedBy: locked,
    broken: !!row?.broken && !locked,
    rev: row?.rev ?? 0,
    ...(s.min !== undefined ? { min: s.min } : {}),
    ...(s.max !== undefined ? { max: s.max } : {}),
    ...(s.options ? { options: [...s.options] } : {}),
    confirm: !!s.confirm,
    ...((s.service ?? s.turns) ? { service: s.service ?? s.turns } : {}),
    ...(s.target ? { target: true } : {}),
    ...(s.https ? { https: true } : {}),
    ...(s.kind === 'secret' ? { set: locked ? !!process.env[s.name]?.trim() : !!row?.value } : {}),
  }
}

/** Names of the settings whose stored value cannot be read and counts (the file does not decide them). */
export const brokenSettings = (): string[] => SCREEN_SETTINGS.filter((s) => stored.get(s.name)?.broken && !lockedBy(s.name)).map((s) => s.name)

// ---------------------------------------------------------------------------
// Settings only the file has
// ---------------------------------------------------------------------------

/** Shown under "settings file" as set or not, never with the value. `seen: false`: other containers read it, not this one. */
const FILE_SHOWN: { name: string; group: FileSettingDTO['group']; needed?: true; seen?: false }[] = [
  { name: 'PUBLIC_URL', group: 'address', needed: true },
  { name: 'INKLING_PORT', group: 'address', seen: false },
  { name: 'TRUST_PROXY', group: 'address' },
  { name: 'ALLOWLIST_IPS', group: 'address' },
  { name: 'APP_SECRET_KEY', group: 'secret', needed: true },
  { name: 'POSTGRES_PASSWORD', group: 'secret', seen: false },
  { name: 'BACKUP_PASSPHRASE', group: 'secret', seen: false },
  { name: 'INKLING_DATA_NAME', group: 'storage', seen: false },
]

export const fileSettings = (e: Env = process.env): FileSettingDTO[] =>
  FILE_SHOWN.map(({ name, group, needed, seen }) => ({
    name,
    group,
    state: seen === false ? 'unknown' : e[name]?.trim() ? 'set' : needed ? 'missing' : 'default',
  }))

/** Stay in the file: read before there is a database, by another container, or part of how the server is set up. */
export const FILE_ONLY = [
  ...FILE_SHOWN.map((f) => f.name),
  'DATABASE_URL', 'PORT', 'DATA_DIR', 'INKLING_DB_PORT', 'COOKIE_SECURE', 'DELEGATED_AUTH_URL', 'DELEGATED_AUTH_NAME', 'DELEGATED_EMAIL_DOMAIN', 'DOMAIN',
  'TUNNEL_NAME', 'TS_AUTHKEY', 'TUNNEL_TOKEN', 'INKLING_VERSION', 'ONBOARDING_EXISTING_USERS', 'TZ', 'SINGLE_INSTANCE', 'SINGLE_INSTANCE_WAIT', 'UPDATE_CHECK_REPO',
  'LOGIN_ID_MODE', 'ACCOUNT_LIFETIME_DAYS', 'ACCOUNT_LIFETIME_DRY_RUN', 'LEGAL_DIR',
  'TRIAL_ACCOUNTS', 'TRIAL_LIFETIME_HOURS', 'TRIAL_MAX_ACCOUNTS', 'TRIAL_PER_IP_PER_DAY',
  'WEB_PUSH', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'WEB_PUSH_ALLOWED_HOSTS', 'EXPERIMENTAL_FEATURES', 'PLUGINS_DIR',
  'OAUTH_CIMD', 'OAUTH_CIMD_ALLOWED_HOSTS', 'EMBED_EXTRA_FRAME_SRC', 'WEBHOOK_TEST_ALLOW_LOOPBACK',
  'BACKUP_ENABLED', 'BACKUP_SCHEDULE', 'BACKUP_KEEP_DAILY', 'BACKUP_KEEP_WEEKLY', 'BACKUP_KEEP_MONTHLY', 'BACKUP_RESTORE_TEST_DAYS', 'BACKUP_MIN_FREE_MB',
  'BACKUP_RCLONE_REMOTE', 'BACKUP_RCLONE_CONFIG',
  // of the services: another address for links in mail, what a provider wants differently, and tuning
  'APP_URL', 'OIDC_ACR_VALUES', 'OIDC_TRUST_EMAIL', 'OIDC_SCOPES', 'OIDC_ID_TOKEN_ALG',
  'EMBEDDING_BATCH_SIZE', 'EMBEDDING_REQUESTS_PER_MINUTE', 'EMBEDDING_TIMEOUT_MS', 'EMBEDDING_QUERY_TIMEOUT_MS', 'EMBEDDING_MAX_CHARS', 'EMBEDDING_CACHE_MB',
  'EMBEDDING_QUERY_PREFIX', 'EMBEDDING_PASSAGE_PREFIX',
] as const
