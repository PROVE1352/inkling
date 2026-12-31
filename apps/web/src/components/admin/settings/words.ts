import type { DisabledFeatureName, ServerSettingDTO, SettingChangeDTO, SettingService } from '@inkling/shared'
import { fmtNumber, getLocale, t, tMaybe, type TKey } from '../../../i18n'

// A setting and its values in words (docs/adr/3210-*). The names are the environment variables; every one has a label.

export const settingLabel = (name: string): string => tMaybe(`serverSettings.${name}`) ?? name
/** Outside its form a "Password" says whose: "Mail password". */
export const longLabel = (name: string, service: SettingService | undefined): string =>
  !service || name.endsWith('.on') ? settingLabel(name) : `${t(`serverSettings.whose.${service}`)} ${settingLabel(name)}`
export const featureLabel = (name: DisabledFeatureName | string): string => tMaybe(`serverSettings.feature.${name}`) ?? name

const UNIT: Record<string, TKey> = {
  SIGNUP_MAX_USERS: 'serverSettings.unit.people',
  SIGNUP_PER_HOUR: 'serverSettings.unit.people',
  SIGNUP_PER_IP_PER_DAY: 'serverSettings.unit.people',
  LIMIT_MEMBERS_PER_WORKSPACE: 'serverSettings.unit.people',
  AUTH_GUARD_MAX_FAILURES: 'serverSettings.unit.times',
  AUTH_GUARD_ACCOUNT_FAILURES: 'serverSettings.unit.times',
  AUTH_GUARD_WINDOW_MINUTES: 'serverSettings.unit.minutes',
  AUTH_GUARD_BAN_MINUTES: 'serverSettings.unit.minutes',
  AUTH_GUARD_BAN_MAX_HOURS: 'serverSettings.unit.hours',
  OAUTH_UNUSED_CLIENT_HOURS: 'serverSettings.unit.hours',
  LIMIT_TRASH_DAYS: 'serverSettings.unit.days',
  WORKSPACE_RESTORE_DAYS: 'serverSettings.unit.days',
}
export const unitOf = (name: string): string => t(UNIT[name] ?? 'serverSettings.unit.items')

/** 1536 is "1.5 GB", 1500 is "1,500 MB": GB where that needs one decimal at most. */
export const isGb = (mb: number) => mb >= 1024 && Number.isInteger((mb / 1024) * 10)
export const megabytes = (mb: number): string => (isGb(mb) ? `${fmtNumber(mb / 1024)} GB` : `${fmtNumber(mb)} MB`)
/** Bytes as the limits beside them are said. */
export function bytes(n: number): string {
  const mb = n / 1048576
  const round = (v: number) => fmtNumber(v, { maximumFractionDigits: v < 10 ? 1 : 0 })
  return mb >= 1024 ? `${round(mb / 1024)} GB` : mb >= 1 || n === 0 ? `${round(mb)} MB` : `${round(n / 1024)} KB`
}

const CHOICE: Record<string, TKey> = {
  'DEFAULT_LOCALE=en': 'serverSettings.locale.en',
  'DEFAULT_LOCALE=ko': 'serverSettings.locale.ko',
  'SIGNUP_REQUIRE_KEY=1': 'serverSettings.signup.key',
  'SIGNUP_REQUIRE_KEY=0': 'serverSettings.signup.open',
  'AGENT_UPLOADS=on': 'serverSettings.uploads.on',
  'AGENT_UPLOADS=off': 'serverSettings.uploads.off',
  'AGENT_UPLOADS=never': 'serverSettings.uploads.never',
  'UPDATE_MODE=prompt': 'serverSettings.update.prompt',
  'UPDATE_MODE=force': 'serverSettings.update.force',
}
export const choiceLabel = (name: string, value: string): string => (CHOICE[`${name}=${value}`] ? t(CHOICE[`${name}=${value}`]) : value)

type Spoken = Pick<ServerSettingDTO, 'kind' | 'options' | 'default' | 'set' | 'service'>
export type Kinds = ReadonlyMap<string, Spoken & { lockedBy?: string | null }>

/** A value in words; null is what the setting is without one. */
export function valueText(name: string, value: string | null, s: Spoken | undefined): string {
  const v = value ?? s?.default ?? null
  if (!s) return v ?? '-'
  if (s.kind === 'secret') return t(s.set ? 'serverSettings.secretSet' : 'serverSettings.none')
  if (v === null) {
    if (name === 'DEFAULT_LOCALE') return t('serverSettings.locale.browser')
    if (s.kind === 'features') return t('serverSettings.allOn')
    if (name === 'SMTP_PORT' || name === 'EMBEDDING_DIMENSIONS' || name === 'OIDC_ALLOWED_DOMAINS') return t(name === 'OIDC_ALLOWED_DOMAINS' ? 'serverSettings.anyDomain' : 'serverSettings.byItself')
    if (name === 'OAUTH_UNUSED_CLIENT_HOURS') return t('serverSettings.never')
    return t(s.kind === 'count' || s.kind === 'megabytes' ? 'serverSettings.noLimit' : 'serverSettings.none')
  }
  if (CHOICE[`${name}=${v}`]) return choiceLabel(name, v)
  if (s.kind === 'switch') return t(v === s.options?.[1] ? 'common.on' : 'common.off')
  if (name === 'SMTP_PORT' || name === 'EMBEDDING_DIMENSIONS') return v
  if (s.kind === 'count') return t('serverSettings.amount', { n: fmtNumber(Number(v)), unit: unitOf(name) })
  if (s.kind === 'megabytes') return name === 'AGENT_UPLOAD_DAILY_MB' && Number(v) === 0 ? t('serverSettings.noLimit') : megabytes(Number(v))
  if (s.kind === 'features') return t('serverSettings.offList', { names: v.split(',').map(featureLabel).join(', ') })
  return v
}

// 으로 after a final consonant, except ㄹ; digits as they are read aloud (영, 일, 이, 삼 …)
const DIGIT_RO = ['으로', '로', '로', '으로', '로', '로', '으로', '로', '로', '로']
export function ro(word: string): string {
  const c = word.trim().at(-1) ?? ''
  if (/\d/.test(c)) return DIGIT_RO[Number(c)]
  const code = c.charCodeAt(0) - 0xac00
  if (code < 0 || code > 11171) return '로'
  return code % 28 === 0 || code % 28 === 8 ? '로' : '으로'
}

/** What a change did, after the name of the setting: "30명에서 50명으로", "켬", "고침". */
export function changeText(c: Pick<SettingChangeDTO, 'name' | 'before' | 'after'> & { secret?: boolean }, kinds: Kinds): string {
  const s = kinds.get(c.name)
  if (c.secret || s?.kind === 'secret') return t('serverSettings.changed')
  if (s?.kind === 'longText' || (!c.before && !c.after)) return t(c.after || !c.before ? 'serverSettings.changed' : 'serverSettings.emptied')
  if (s?.kind === 'switch' && c.name !== 'SIGNUP_REQUIRE_KEY') return valueText(c.name, c.after, s)
  if (s?.kind === 'features') {
    const was = new Set(c.before?.split(',').filter(Boolean))
    const is = new Set(c.after?.split(',').filter(Boolean))
    const say = (names: string[], key: TKey) => (names.length ? [t(key, { names: names.map(featureLabel).join(', ') })] : [])
    return [...say([...is].filter((n) => !was.has(n)), 'serverSettings.turnedOff'), ...say([...was].filter((n) => !is.has(n)), 'serverSettings.turnedOn')].join(' · ')
  }
  const after = valueText(c.name, c.after, s)
  return t('serverSettings.fromTo', { before: valueText(c.name, c.before, s), after: getLocale() === 'ko' ? after + ro(after) : after })
}
