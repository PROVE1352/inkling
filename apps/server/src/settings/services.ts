import { createHash, randomBytes, randomUUID } from 'node:crypto'
import dns from 'node:dns/promises'
import net from 'node:net'
import type { ServiceDTO, ServiceTestDTO, ServiceTestResult, SettingService } from '@inkling/shared'
import { isTrialEmail, SETTING_SERVICES } from '@inkling/shared'
import { isDelegatedEmail } from '../accounts'
import { EmbeddingError, embedTexts } from '../context/embeddings'
import { readSemanticConfig } from '../context/semanticConfig'
import { readServiceEnv, type OidcEnv } from '../env'
import { AppError } from '../errors'
import type { Locale } from '../i18n'
import { testMail, tryMail } from '../mail'
import { NotionClient } from '../notion/client'
import { assertOidcConfig, authorizationUrl, b64url, discover, OidcError, pkcePair } from '../oidc'
import { configuredMailOrigin } from '../origin'
import { embeddedIPv4 } from '../safeFetch'
import { effectiveEnv, NEEDED, serviceLock, serviceNeeds, serviceOn, stored, switchedOn, valuesOf, type StoredSetting } from './registry'
import type { CheckedChange } from './store'

/**
 * What the server reaches out with (docs/adr/3214-*): mail, company sign-in, semantic search, Notion. A service is turned
 * on only with values that were tried out, exactly these and the secret with them. Tests live in memory: after a restart
 * what is on stays on, and turning something else on asks for a new test. No answer, log line or error here holds a
 * secret or the words of the other server, which may repeat one.
 */

type Values = ReadonlyMap<string, StoredSetting>
const hash = (text: string) => createHash('sha256').update(text).digest('hex')

/** One hash for all the values of a service, its secrets with them. Never leaves this module. */
const printOf = (id: SettingService, from: Values): string => hash(JSON.stringify(valuesOf(id).map((s) => from.get(s.name)?.value ?? s.default)))

const isOn = (id: SettingService, from: Values): boolean => serviceOn(id, effectiveEnv(process.env, from))

export const withChanges = (changes: CheckedChange[]): Map<string, StoredSetting> => {
  const next = new Map(stored)
  for (const c of changes) next.set(c.setting.name, { value: c.value, rev: 0, broken: false })
  return next
}

/**
 * A stored secret goes only where it was meant to go: with another address, port or encryption it is typed again. Also one
 * that cannot be opened now: with the key of before it can be again, and would be sent to the new place then.
 */
function assertSecretsStay(id: SettingService, changes: CheckedChange[], next: Values): void {
  const moved = valuesOf(id).some((s) => s.target && (next.get(s.name)?.value ?? s.default) !== (stored.get(s.name)?.value ?? s.default))
  const kept = valuesOf(id).filter((s) => s.kind === 'secret' && (stored.get(s.name)?.value || stored.get(s.name)?.broken) && !changes.some((c) => c.setting.name === s.name))
  if (moved && kept.length) {
    throw new AppError(409, 'SETTING_SECRET_AGAIN', 'Enter the password or key again: the stored one is not sent to another server', undefined, { names: kept.map((s) => s.name) })
  }
}

/** Before a save, for the services these changes touch. `by`: how the administrator who saves signs in. */
export function assertServices(changes: CheckedChange[], by: { origin: string }): void {
  const names = new Set(changes.map((c) => c.setting.name))
  const next = withChanges(changes)
  for (const id of SETTING_SERVICES) {
    if (!changes.some((c) => c.setting.service === id || c.setting.turns === id)) continue
    assertSecretsStay(id, changes, next)
    const on = switchedOn(id, next) && (id !== 'notion' || !!next.get('NOTION_TOKEN')?.value)
    if (!on) continue
    const missing = NEEDED[id].filter((name) => !next.get(name)?.value)
    if (missing.length) throw new AppError(400, 'SETTING_INCOMPLETE', `Still empty: ${missing.join(', ')}`, undefined, { names: missing })
    if (serviceNeeds(id)) throw new AppError(409, 'SETTING_NEEDS_URL', 'Set PUBLIC_URL in the settings file first')
    const print = printOf(id, next)
    const inUse = isOn(id, stored) && print === printOf(id, stored)
    if (!inUse && !passed.get(id)?.has(print)) throw new AppError(409, 'SETTING_NOT_TESTED', 'Try these values out first', undefined, { service: id })
  }
  // With mail off nobody can verify an address, and REQUIRE_EMAIL_VERIFICATION would stop to count (accounts.ts).
  const must = effectiveEnv(process.env, next).REQUIRE_EMAIL_VERIFICATION?.trim() === '1'
  if (must && !isOn('mail', next) && (isOn('mail', stored) || names.has('REQUIRE_EMAIL_VERIFICATION'))) {
    throw new AppError(409, 'SETTING_MAIL_NEEDED', 'People verify their email before they sign in: that needs mail')
  }
  if (by.origin === 'oidc') {
    const narrower = changes.some((c) => (c.setting.name === 'OIDC_ALLOWED_DOMAINS' && c.value) || (c.setting.name === 'OIDC_REQUIRE_MFA' && c.value === '1'))
    const other = changes.some((c) => c.setting.service === 'oidc' || (c.setting.turns === 'oidc' && c.value !== '1'))
    if (narrower || other) throw new AppError(409, 'SETTING_YOUR_SIGN_IN', 'You sign in with this yourself. An administrator with a password has to change it')
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

type Test = Omit<ServiceTestDTO, 'current'> & { print: string; tokenHash?: string; until: number }
/** The last test of each, shown on the screen. */
const tests = new Map<SettingService, Test>()
/** What was tried out and worked since the server started. */
const passed = new Map<SettingService, Set<string>>()

/** How long the button in the mail and the sign-in at the provider may take. */
const MAIL_MS = 60 * 60_000
const OIDC_MS = 10 * 60_000

function dto(id: SettingService, t: Test): ServiceTestDTO {
  const late = t.state === 'waiting' && t.until < Date.now()
  return { id: t.id, state: late ? 'failed' : t.state, at: t.at, detail: late ? 'TEST_EXPIRED' : t.detail, current: t.print === printOf(id, stored) }
}

export const serviceDtos = (): ServiceDTO[] =>
  SETTING_SERVICES.map((id) => {
    const t = tests.get(id)
    const on = serviceOn(id)
    return {
      id,
      on,
      lockedBy: serviceLock(id),
      needs: serviceNeeds(id),
      test: t ? dto(id, t) : null,
      tested: on || !!passed.get(id)?.has(printOf(id, stored)),
    }
  })

function settle(id: SettingService, t: Test, state: 'passed' | 'failed', detail: string | null): void {
  Object.assign(t, { state, detail, at: new Date().toISOString(), tokenHash: undefined })
  if (state === 'passed') passed.set(id, (passed.get(id) ?? new Set()).add(t.print))
}

/** Cloud metadata services: they hand out credentials to whoever asks from this machine. Nothing else listens there. */
const never = new net.BlockList()
never.addSubnet('169.254.0.0', 16, 'ipv4')
never.addAddress('100.100.100.200', 'ipv4')
never.addAddress('168.63.129.16', 'ipv4')
never.addSubnet('fe80::', 10, 'ipv6')
never.addAddress('fd00:ec2::254', 'ipv6')
never.addAddress('fd20:ce::254', 'ipv6')

/**
 * Own addresses are fine here, unlike in safeFetch.ts: a mail relay or a model on the same machine is what many have, and
 * who sets this owns the server. Link-local ones are not.
 */
async function mayReach(host: string): Promise<'TEST_ADDRESS' | 'TEST_NO_HOST' | null> {
  const name = host.replace(/^\[|\]$/g, '')
  const found = net.isIP(name) ? [{ address: name }] : await dns.lookup(name, { all: true }).catch(() => [])
  if (!found.length) return 'TEST_NO_HOST'
  const bad = found.some(({ address }) => {
    const ip = address.split('%')[0]
    // an IPv6 address may stand for an IPv4 one: mapped, compatible, NAT64, 6to4
    const v4 = net.isIPv6(ip) ? embeddedIPv4(ip) : ip
    return (!!v4 && never.check(v4, 'ipv4')) || (net.isIPv6(ip) && never.check(ip, 'ipv6'))
  })
  return bad ? 'TEST_ADDRESS' : null
}

/** Every test reaches out to a server somebody typed: ten in ten minutes, five of them mail. */
const WINDOW_MS = 10 * 60_000
const started: { at: number; mail: boolean }[] = []
function assertPace(mail: boolean, now = Date.now()): void {
  while (started.length && now - started[0].at > WINDOW_MS) started.shift()
  const same = mail ? started.filter((s) => s.mail) : started
  if (same.length >= (mail ? 5 : 10)) throw new AppError(429, 'TOO_MANY_TESTS', 'Too many tests. Try again in a few minutes', Math.ceil((same[0].at + WINDOW_MS - now) / 1000))
  started.push({ at: now, mail })
}

export interface Tester {
  id: string
  email: string
  locale: Locale | null
}

/** Tries out the saved values with `changes` over them. Nothing is saved. */
export async function testService(id: SettingService, changes: CheckedChange[], who: Tester, browser: (token: string) => void): Promise<ServiceTestResult> {
  const next = withChanges(changes)
  assertSecretsStay(id, changes, next)
  const locked = serviceLock(id)
  if (locked === 'LOGIN_ID_MODE') throw new AppError(409, 'SETTING_LOCKED', 'LOGIN_ID_MODE=username in the settings file leaves this off')
  if (serviceNeeds(id)) throw new AppError(409, 'SETTING_NEEDS_URL', 'Set PUBLIC_URL in the settings file first')
  if (id !== 'notion') next.set(`${id}.on`, { value: '1', rev: 0, broken: false })
  const e = effectiveEnv(process.env, next)
  const missing = NEEDED[id].filter((name) => !e[name]?.trim())
  if (missing.length) throw new AppError(400, 'SETTING_INCOMPLETE', `Still empty: ${missing.join(', ')}`, undefined, { names: missing })

  assertPace(id === 'mail')
  const t: Test = { id: randomUUID(), state: 'waiting', at: new Date().toISOString(), detail: null, print: printOf(id, next), until: Date.now() + OIDC_MS }
  tests.set(id, t)
  const done = (state: 'passed' | 'failed', detail: string | null): ServiceTestResult => {
    settle(id, t, state, detail)
    return { test: dto(id, t) }
  }
  const service = readServiceEnv(e)
  switch (id) {
    case 'mail': {
      if (isDelegatedEmail(who.email) || isTrialEmail(who.email)) return done('failed', 'MAIL_TEST_NO_ADDRESS')
      const no = await mayReach(service.smtp.host!)
      if (no) return done('failed', no)
      const token = b64url(randomBytes(32))
      Object.assign(t, { tokenHash: hash(token), until: Date.now() + MAIL_MS, detail: who.email })
      const fault = await tryMail(service.smtp, service.mailFrom!, who.email, testMail({ token, origin: configuredMailOrigin(), locale: who.locale }))
      if (fault) return done('failed', fault)
      // the button may be pressed before the mail server has answered here
      return { test: dto(id, t) }
    }
    case 'search': {
      const cfg = readSemanticConfig(e as NodeJS.ProcessEnv).config!
      const no = await mayReach(new URL(cfg.endpoint).hostname)
      if (no) return done('failed', no)
      try {
        const [v] = await embedTexts(cfg, ['How do we take a day off?'], 20_000)
        return done('passed', String(v.length))
      } catch (err) {
        const status = err instanceof EmbeddingError ? err.status : null
        if (status === 401 || status === 403) return done('failed', 'TEST_KEY')
        if (status !== null) return done('failed', 'SEARCH_TEST_REFUSED')
        return done('failed', err instanceof EmbeddingError && err.message.includes('malformed') ? 'SEARCH_TEST_ANSWER' : 'TEST_NO_ANSWER')
      }
    }
    case 'notion':
      try {
        const me = await new NotionClient(service.notionToken!).whoAmI()
        return me.refused ? done('failed', 'TEST_KEY') : done('passed', me.name)
      } catch {
        return done('failed', 'TEST_NO_ANSWER')
      }
    case 'oidc':
      try {
        const no = await mayReach(new URL(service.oidc.issuer!).hostname)
        if (no) return done('failed', no)
        assertOidcConfig(service.oidc)
        const meta = await discover(service.oidc)
        const [state, nonce, token] = [0, 1, 2].map(() => b64url(randomBytes(32)))
        const { verifier, challenge } = pkcePair()
        for (const [k, w] of waiting) if (w.test.until < Date.now() || w.userId === who.id) waiting.delete(k)
        waiting.set(hash(state), { cfg: service.oidc, nonce, verifier, browserHash: hash(token), userId: who.id, test: t })
        browser(token)
        return { test: dto(id, t), url: authorizationUrl(meta, { state, nonce, challenge, prompt: 'login' }, service.oidc) }
      } catch (err) {
        return done('failed', err instanceof OidcError ? err.code : 'OIDC_UNAVAILABLE')
      }
  }
}

/** The button in the test mail. It opens on any device, signed in or not. */
export function confirmTestMail(token: string): boolean {
  const t = tests.get('mail')
  if (!t || t.state !== 'waiting' || t.until < Date.now() || t.tokenHash !== hash(token)) return false
  settle('mail', t, 'passed', t.detail)
  return true
}

// A trial sign-in with settings that are not in use: the callback (routes/oidc.ts) finds it by its state.
export interface TrialSignIn {
  cfg: OidcEnv
  nonce: string
  verifier: string
  browserHash: string
  userId: string
  test: Test
}
const waiting = new Map<string, TrialSignIn>()

/** Once: the same state is no use a second time. */
export function takeTrialSignIn(state: string): TrialSignIn | null {
  const key = hash(state)
  const w = waiting.get(key)
  waiting.delete(key)
  return w ?? null
}

export const settleTrialSignIn = (w: TrialSignIn, error: string | null, email: string | null): void => settle('oidc', w.test, error ? 'failed' : 'passed', error ?? email)

/** Test hook. */
export function _resetServiceTests(): void {
  tests.clear()
  passed.clear()
  waiting.clear()
  started.length = 0
}
