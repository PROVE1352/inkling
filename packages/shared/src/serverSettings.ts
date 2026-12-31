/**
 * Server settings on the admin screen (docs/adr/3210-*). A setting is named by its environment variable: one name in the
 * file, in the database and in the API. Values travel as the text the variable would have; null = not set. The switch of a
 * service has no variable and is named `<service>.on` (docs/adr/3214-*).
 */

export const SETTING_SECTIONS = ['general', 'signup', 'login', 'mail', 'limits', 'features', 'links', 'update'] as const
export type SettingSection = (typeof SETTING_SECTIONS)[number]

/**
 * - `text`, `longText`, `contact`: words, at most `max` characters;
 * - `choice`: one of `options`; `switch`: `options` are [off, on];
 * - `count`: a whole number from `min` to `max`; `megabytes`: may have decimals;
 * - `features`: a comma list of features that are off (DISABLED_FEATURE_NAMES);
 * - `host`, `url`, `mailbox` ("Name <a@b.c>"), `domains` (a comma list);
 * - `secret`: goes in and never comes out: `value` is always null, `stored` says whether there is one.
 */
export type SettingKind = 'text' | 'longText' | 'contact' | 'choice' | 'switch' | 'count' | 'megabytes' | 'features' | 'host' | 'url' | 'mailbox' | 'domains' | 'secret'

/** What the server reaches out with. Each is tried out before it can be turned on (docs/adr/3214-*). */
export const SETTING_SERVICES = ['mail', 'oidc', 'search', 'notion'] as const
export type SettingService = (typeof SETTING_SERVICES)[number]

export interface ServerSettingDTO {
  name: string
  section: SettingSection
  kind: SettingKind
  /** What the server uses right now, wherever it comes from; null = none (no limit, no text). */
  value: string | null
  /** What it uses when nobody set it. */
  default: string | null
  /** Set on this screen: "back to the default" does something. */
  stored: boolean
  /** The variable of the settings file that decides instead of this screen (its own, or one that forces it). */
  lockedBy: string | null
  /** The stored value cannot be read: `value` is the safe one in its place (docs/adr/3212-*). */
  broken: boolean
  /** The last change of it (0 = never): sent back with a change, so nobody overwrites what they have not seen. */
  rev: number
  min?: number
  max?: number
  options?: string[]
  /** A change asks for the password (and the two-step code) again. */
  confirm: boolean
  /** Part of what a test of this service tries out. */
  service?: SettingService
  /** Where the service is: another one needs the secret typed again, so a stored one is never sent somewhere new. */
  target?: boolean
  /** An address that has to be https, except on the same machine. */
  https?: boolean
  /** `secret` only: the settings file or the screen has one. */
  set?: boolean
}

export interface ServiceDTO {
  id: SettingService
  on: boolean
  /** The variable of the settings file that decides this service instead of the screen. */
  lockedBy: string | null
  /** What the settings file has to have first. */
  needs: 'PUBLIC_URL' | null
  /** The last test on this server since it started; null = none. */
  test: ServiceTestDTO | null
  /** What is saved is in use or was tried out: it may be turned on. */
  tested: boolean
}

export interface ServiceTestDTO {
  id: string
  /** `waiting`: for the button in the mail, or for the sign-in in the other tab. */
  state: 'waiting' | 'passed' | 'failed'
  at: string
  /** passed: the address, the workspace, or "1024" (length of a vector); failed: an error code */
  detail: string | null
  /** what is saved now is what this one tried out */
  current: boolean
}

export interface ServiceTestResult {
  test: ServiceTestDTO
  /** oidc: where to sign in */
  url?: string
}

/** The first steps of a new server (docs/adr/3216-*). */
export interface ServerSetupDTO {
  /** It opens by itself: a server nobody else is on, and nobody has closed it yet. */
  open: boolean
}

/** What only the settings file can hold: whether it is set, never the value. `unknown`: the app cannot see it. */
export interface FileSettingDTO {
  name: string
  group: 'address' | 'secret' | 'storage'
  state: 'set' | 'default' | 'missing' | 'unknown'
}

export interface ServerSettingsDTO {
  settings: ServerSettingDTO[]
  file: FileSettingDTO[]
  services: ServiceDTO[]
  mailEnabled: boolean
  /** APP_SECRET_KEY is there: without it no secret can be saved. */
  canSeal: boolean
}

export interface SettingChangeInput {
  name: string
  /** null = back to the default */
  value: string | null
  /** `rev` as it was shown */
  rev: number
}

/** What is deleted for good because a time or a number became smaller (docs/adr/3213-*): within the hour, versions when their page is saved next. */
export interface SettingEffectDTO {
  trashPages: number
  workspaces: number
  versions: number
}

export interface SaveSettingsInput {
  changes: SettingChangeInput[]
  /** The numbers the person was shown and agreed to; the server counts again. */
  agreed?: SettingEffectDTO
  password?: string
  code?: string
}

export interface SettingChangeDTO {
  id: number
  name: string
  before: string | null
  after: string | null
  at: string
  by: { id: string; name: string } | null
  /** It put back what was there before another change. */
  undo: boolean
  secret: boolean
}

export interface SettingChangesDTO {
  changes: SettingChangeDTO[]
  /** `before` of the next page; null = that was all */
  next: number | null
}

/** What is used now, beside the limits. null = could not be counted. Counted at most every five minutes. */
export interface ServerUsageDTO {
  users: number | null
  storageBytes: number | null
  biggestFileBytes: number | null
  workspaces: number | null
  topStorage: { name: string; bytes: number } | null
  topPages: { name: string; count: number } | null
  topMembers: { name: string; count: number } | null
  trash: { pages: number; bytes: number } | null
  deletedWorkspaces: number | null
  /** people whose only way in is the company sign-in */
  companyOnly: number | null
}

/**
 * `NAME=value` as both dotenv and Docker Compose read it back, or null when no quoting can say it in both (docs/adr/3215-*):
 * plain when nothing in it means anything; else in single quotes, where neither replaces anything; text with a line
 * break or a single quote in double quotes, where both read \n and only Compose reads `$` and `\`.
 */
export function envLine(name: string, value: string): string | null {
  if (/^[A-Za-z0-9_@%+:,./-]*$/.test(value)) return `${name}=${value}`
  if (!/['\n\r]|\\$/.test(value)) return `${name}='${value}'`
  if (!/["\\$`\r]/.test(value)) return `${name}="${value.replace(/\n/g, '\\n')}"`
  return null
}

