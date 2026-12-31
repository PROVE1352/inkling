// The one list of the server's settings (docs/adr/3210-*, 3212-*): it covers .env.example, compose.yaml and the table in
// docs/OPERATIONS*.md; what it lets through is what the parsers take; and what cannot be read never opens anything.
// Run: cd apps/server && node ../../scripts/run-tests.mjs --test-name-pattern="server settings"
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse as parseDotenv } from 'dotenv'
import { DISABLED_FEATURE_NAMES, envLine } from '@inkling/shared'
import { parseAgentUploadEnv } from '../agentUploads'
import { readSemanticConfig } from '../context/semanticConfig'
import { env, readScreenEnv, readServiceEnv, readUpdateEnv, updateEnv } from '../env'
import { limits, parseLimitsEnv } from '../limits'
import { brokenValue, effectiveEnv, FILE_ONLY, fileSettings, lockedBy, readSetting, SCREEN_SETTINGS, settingOf, type ScreenSetting, type StoredSetting } from './registry'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
const file = (p: string) => readFileSync(path.join(repo, p), 'utf8')
/** The switch of a service has no variable. */
const VARIABLES = SCREEN_SETTINGS.filter((s) => !s.turns)
const screen = VARIABLES.map((s) => s.name)
const get = (name: string) => settingOf(name)!
const has = (value: string | null, broken = false): StoredSetting => ({ value, rev: 1, broken })

describe('server settings: one list', () => {
  it('has every variable of .env.example once, and no other', () => {
    const listed = [...screen, ...FILE_ONLY]
    assert.equal(new Set(listed).size, listed.length, 'a name stands twice')
    const written = new Set([...file('.env.example').matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]))
    written.delete('NODE_ENV') // a word of a sentence there
    assert.deepEqual([...written].sort(), [...listed].sort())
  })

  it('.env.example sets none of them, and compose.yaml passes each on: copying the file leaves the screen in charge', () => {
    const example = file('.env.example')
    const compose = file('compose.yaml')
    for (const name of screen) {
      assert.doesNotMatch(example, new RegExp(`^${name}=[^\\n]*\\S`, 'm'), `${name} has a value in .env.example`)
      assert.match(compose, new RegExp(`^ +${name}: \\$\\{${name}:-\\}`, 'm'), `compose.yaml does not pass ${name}, or gives it a value`)
    }
  })

  const none = { en: 'none', ko: '없음' }
  const range = (s: ScreenSetting, ko: boolean) => {
    const words = { host: ['server name or IP', '서버 이름이나 IP'], url: s.name === 'OIDC_ISSUER' ? ['https address, http only for localhost', 'https 주소, localhost만 http'] : ['http(s) address', 'http(s) 주소'], mailbox: ['address, or `Name <address>`', '주소나 `이름 <주소>`'], domains: ['domains', '도메인'], secret: ['secret, stored encrypted', '비밀값, 암호화해 저장'] }
    if (s.kind in words) return words[s.kind as keyof typeof words][ko ? 1 : 0]
    if (s.kind === 'features') return ko ? '기능 이름' : 'feature names'
    if (s.options) return s.options.map((o) => `\`${o}\``).join(' · ')
    if (s.min !== undefined) return `${s.min}–${s.max}${s.kind === 'megabytes' ? ' MB' : ''}`
    return ko ? `${s.max}자까지` : `up to ${s.max} characters`
  }
  for (const [doc, ko] of [['docs/OPERATIONS.md', false], ['docs/OPERATIONS.ko.md', true]] as const) {
    it(`the table in ${doc} says the same range, default and stand-in`, () => {
      const text = file(doc)
      for (const s of VARIABLES) {
        const say = (v: string | null) => (v === null ? none[ko ? 'ko' : 'en'] : s.kind === 'features' ? (ko ? '모두 끔' : 'all off') : `\`${v}\``)
        // SIGNUP_REQUIRE_KEY has two defaults: the one of a production server is written
        const def = s.name === 'SIGNUP_REQUIRE_KEY' ? '`1`' : say(s.default)
        const row = `| \`${s.name}\` | ${range(s, ko)} | ${def} | ${say(s.broken ?? (s.default === null ? null : s.default))} |`
        assert.ok(text.includes(row), `${doc} has no row\n${row}`)
      }
    })
  }
})

/** A value of each kind at both ends of what is allowed. */
const good = (s: ScreenSetting): string[] =>
  s.kind === 'text' ? ['Notes', 'x'.repeat(s.max!)]
  : s.kind === 'longText' ? ['one\ntwo', '글'.repeat(s.max!)]
  : s.kind === 'contact' ? ['ops@example.com', 'https://example.com/help']
  : s.kind === 'host' ? ['mail', '10.0.0.5', '::1', 'smtp.example.com']
  : s.name === 'OIDC_ISSUER' ? ['https://sso.example.com/realms/team', 'http://localhost:8080/realms/team', 'http://127.0.0.1:9000', 'http://[::1]:9000']
  : s.kind === 'url' ? ['http://ollama:11434/v1', 'https://ai.example.com/v1?api-version=2', 'https://sso.example.com/realms/team']
  : s.kind === 'mailbox' ? ['a@example.com', 'Notes, ours <a@example.com>']
  : s.kind === 'domains' ? ['example.com', 'example.com,sub.example.org']
  : s.kind === 'secret' ? ['k', 'p@ss w0rd#$']
  : s.kind === 'features' ? ['webhooks', DISABLED_FEATURE_NAMES.join(',')]
  : s.options ? [...s.options]
  : [String(s.min), String(s.max)]
const bad = (s: ScreenSetting): string[] =>
  s.kind === 'text' ? ['x'.repeat(s.max! + 1), 'a\tb', 'a\nb']
  : s.kind === 'longText' ? ['x'.repeat(s.max! + 1), 'a\u0000b']
  : s.kind === 'contact' ? ['nobody', 'http://example.com', 'javascript:alert(1)']
  : s.kind === 'host' ? ['https://example.com', 'a b', 'a/b', 'a@b', '-']
  : s.kind === 'url' ? [
      'ftp://example.com', 'example.com', 'https://me:secret@example.com', 'https://example.com/#x', 'https://example.com/v1?key=secret',
      // as in the file (oidc.ts assertOidcConfig): who listens on the way would sign in as anybody
      ...(s.name === 'OIDC_ISSUER' ? ['http://sso.example.com', 'http://192.168.0.5:8080', 'http://localhost.example.com', 'http://127.0.0.1.example.com'] : []),
    ]
  : s.kind === 'mailbox' ? ['Notes', 'a@b, c@d', 'Notes <a@b> <c@d>', 'a@example.com\nBcc: x@example.com']
  : s.kind === 'domains' ? ['example', 'a b c', 'https://example.com']
  : s.kind === 'secret' ? ['x'.repeat(s.max! + 1), 'a\nb', ...(s.service === 'mail' ? [] : ['키'])]
  : s.kind === 'features' ? ['webhooks,teleport', 'everything']
  : s.options ? ['yes', '2']
  : ['-1', 'many', '1e3', '0x10', String(s.max! + 1), ...(s.min! > 0 ? ['0'] : []), ...(s.kind === 'count' ? ['12.5'] : [])]

function parse(e: Record<string, string | undefined>) {
  return { limits: parseLimitsEnv(e), uploads: parseAgentUploadEnv(e), env: readScreenEnv(e), update: readUpdateEnv(e), services: readServiceEnv(e), search: readSemanticConfig({ EMBEDDING_URL: 'http://a', EMBEDDING_MODEL: 'm', ...e } as NodeJS.ProcessEnv).config }
}

describe('server settings: values', () => {
  for (const s of VARIABLES) {
    it(`${s.name}: takes its range, refuses the rest, and what it takes the parsers take without a warning`, () => {
      for (const v of good(s)) {
        const kept = readSetting(s, ` ${v} `)
        assert.ok(kept !== null, `${v} was refused`)
        assert.equal(readSetting(s, kept), kept, 'read twice, the same')
        const p = parse({ [s.name]: kept })
        assert.deepEqual([...p.limits.warnings, ...p.uploads.warnings], [])
        if (v !== s.default && v !== s.options?.[0]) {
          assert.notDeepEqual(p, parse({}), `${s.name}=${v} changes nothing`)
        }
      }
      for (const v of bad(s)) assert.equal(readSetting(s, v), null, `${v} was let through`)
      assert.equal(readSetting(s, '   '), null)
      // the stand-in is a value it could have, too
      if (s.broken !== null) assert.equal(readSetting(s, s.broken), s.kind === 'features' ? [...DISABLED_FEATURE_NAMES].sort().join(',') : s.broken)
      if (s.default !== null) assert.equal(readSetting(s, s.default), s.default)
    })
  }
})

describe('server settings: the file wins', () => {
  it('a value in the environment counts, an empty or blank one does not', () => {
    const from = new Map([['SIGNUP_MAX_USERS', has('50')], ['INSTANCE_LABEL', has('Ours')], ['LIMIT_FILE_MB', has(null)]])
    const e = effectiveEnv({ SIGNUP_MAX_USERS: '10', INSTANCE_LABEL: '  ', LIMIT_FILE_MB: '' }, from)
    assert.equal(parseLimitsEnv(e).signupMaxUsers, 10)
    assert.equal(parseLimitsEnv(e).instanceLabel, 'Ours')
    assert.equal(parseLimitsEnv(e).fileMb, null)
    assert.equal(lockedBy('SIGNUP_MAX_USERS', { SIGNUP_MAX_USERS: '10' }), 'SIGNUP_MAX_USERS')
    assert.equal(lockedBy('INSTANCE_LABEL', { INSTANCE_LABEL: '  ' }), null)
    assert.equal(lockedBy('SIGNUP_REQUIRE_KEY', { DELEGATED_AUTH_URL: 'https://auth.example.com' }), 'DELEGATED_AUTH_URL')
  })

  it('with nothing stored the environment is read exactly as it is', () => {
    const e = { SIGNUP_REQUIRE_KEY: '0', INSTANCE_LABEL: ' x ', AUTH_GUARD_BAN_MINUTES: '0.5', AGENT_UPLOADS: 'perhaps', SMTP_PORT: '', PATH: '/bin' }
    assert.deepEqual(effectiveEnv(e, new Map()), e)
    assert.deepEqual(parse(effectiveEnv(process.env, new Map())), {
      limits,
      uploads: parseAgentUploadEnv(process.env),
      env: Object.fromEntries(Object.keys(readScreenEnv({})).map((k) => [k, env[k as keyof typeof env]])),
      update: { mode: updateEnv.mode, check: updateEnv.check },
      services: { smtp: env.smtp, mailFrom: env.mailFrom, oidc: env.oidc, notionToken: env.notionToken },
      search: parse(process.env).search,
    })
  })
})

describe('server settings: services', () => {
  const mail = (more: [string, string][] = []) => new Map([['mail.on', has('1')], ['SMTP_HOST', has('screen')], ['MAIL_FROM', has('a@b')], ['SMTP_PASS', has('p')], ...more.map(([k, v]) => [k, has(v)] as [string, StoredSetting])])
  const url = { PUBLIC_URL: 'https://notes.example.com' }

  it('the screen has a service or the file has it, never a value of each', () => {
    const smtp = (e: Record<string, string>, from = mail()) => readServiceEnv(effectiveEnv({ ...url, ...e }, from)).smtp
    assert.deepEqual(smtp({}), { host: 'screen', secure: false, port: 587, user: null, pass: 'p' })
    // what the example file of 0.46 had filled in decides nothing
    assert.deepEqual(smtp({ SMTP_SECURE: '0', SMTP_PORT: '25' }, mail([['SMTP_SECURE', '1']])), { host: 'screen', secure: true, port: 465, user: null, pass: 'p' })
    assert.deepEqual(smtp({ SMTP_HOST: 'file' }), { host: 'file', secure: false, port: 587, user: null, pass: null })
    assert.deepEqual(smtp({ SMTP_PASS: 'file' }).host, null)
    assert.equal(lockedBy('SMTP_PORT', { SMTP_USER: 'x' }), 'SMTP_USER')
    assert.equal(lockedBy('mail.on', { SMTP_SECURE: '0' }), null)
  })

  it('off, or without the address of the site: none of it', () => {
    assert.equal(readServiceEnv(effectiveEnv(url, mail([['mail.on', '0']]))).smtp.host, null)
    assert.equal(readServiceEnv(effectiveEnv({}, mail())).smtp.host, null)
    assert.equal(readServiceEnv(effectiveEnv({ ...url, LOGIN_ID_MODE: 'username' }, mail())).smtp.host, null)
  })
})

describe('server settings: a stored value that cannot be read', () => {
  const after = (name: string, raw: string | null) => parse(effectiveEnv({}, new Map([[name, has(brokenValue(get(name), raw), true)]])))

  it('never opens sign-up', () => {
    assert.equal(after('SIGNUP_REQUIRE_KEY', 'maybe').env.signupRequireKey, true)
    assert.equal(after('REQUIRE_EMAIL_VERIFICATION', '').env.requireEmailVerification, true)
    assert.equal(after('SIGNUP_MAX_USERS', 'fifty').limits.signupMaxUsers, 1)
    assert.equal(after('SIGNUP_PER_HOUR', '-5').limits.signupPerHour, 1)
    assert.equal(after('SIGNUP_PER_IP_PER_DAY', '1e9').limits.signupPerIpPerDay, 1)
  })

  it('never lifts a limit: each falls to its lowest', () => {
    for (const s of SCREEN_SETTINGS.filter((s) => s.section === 'limits' && !['LIMIT_TRASH_DAYS', 'LIMIT_VERSIONS_PER_PAGE', 'WORKSPACE_RESTORE_DAYS'].includes(s.name))) {
      assert.equal(brokenValue(s, 'x'), String(s.min), s.name)
      assert.notDeepEqual(after(s.name, 'x').limits, parseLimitsEnv({}), s.name)
    }
    assert.equal(after('AGENT_UPLOADS', 'x').uploads.mode, 'never')
    assert.ok(after('AGENT_UPLOAD_MAX_MB', 'x').uploads.maxBytes < 1024 * 1024)
    assert.equal(after('AGENT_UPLOAD_DAILY_MB', 'x').uploads.dailyBytes, 1024 * 1024)
    assert.equal(after('OAUTH_UNUSED_CLIENT_MAX', 'x').limits.oauthUnusedClientMax, 500)
    assert.deepEqual(after('AUTH_GUARD_MAX_FAILURES', '0').env.authGuard, readScreenEnv({}).authGuard)
  })

  it('never deletes sooner', () => {
    assert.equal(after('LIMIT_TRASH_DAYS', 'x').limits.trashDays, undefined)
    assert.equal(after('LIMIT_VERSIONS_PER_PAGE', 'x').limits.versionsPerPage, null)
    assert.equal(after('WORKSPACE_RESTORE_DAYS', 'x').limits.workspaceRestoreDays, 3650)
    assert.equal(after('OAUTH_UNUSED_CLIENT_HOURS', 'x').limits.oauthUnusedClientHours, undefined)
  })

  it('never turns a feature on: the names it knows stay off, and with none of them everything is', () => {
    assert.deepEqual(after('DISABLED_FEATURES', 'webhooks,teleport,slack').limits.disabledFeatures, ['slack', 'webhooks'])
    assert.equal(after('DISABLED_FEATURES', '{"a":1}').limits.disabledFeatures.length, DISABLED_FEATURE_NAMES.length)
    assert.equal(after('DISABLED_FEATURES', null).limits.disabledFeatures.length, DISABLED_FEATURE_NAMES.length)
  })
})

describe('server settings: the settings file', () => {
  it('says set or not, never a value', () => {
    const secret = 'k'.repeat(40)
    const list = fileSettings({ APP_SECRET_KEY: secret, PUBLIC_URL: ' ' })
    assert.ok(!JSON.stringify(list).includes(secret))
    const state = (name: string) => list.find((f) => f.name === name)?.state
    assert.equal(state('APP_SECRET_KEY'), 'set')
    assert.equal(state('PUBLIC_URL'), 'missing')
    assert.equal(state('TRUST_PROXY'), 'default')
    assert.equal(state('POSTGRES_PASSWORD'), 'unknown')
  })
})

describe('server settings: lines for the file (docs/adr/3215-*)', () => {
  it('dotenv reads back what was set, or the line is not made', () => {
    const values = ['5', 'Notes', 'a b', 'Notes <a@example.com>', '#1', 'x # y', "it's", 'one\ntwo', 'say "hi"', '$HOME', '${HOME}', 'a\\b', ' lead', '`x`', '한글', "it's\n$5"]
    for (const v of values) {
      const line = envLine('NAME', v)
      if (line !== null) assert.equal(parseDotenv(line).NAME, v, line)
    }
    assert.deepEqual(values.filter((v) => envLine('NAME', v) === null), ["it's\n$5"])
    // Compose replaces $ and reads backslashes in double quotes, so neither ever stands there
    for (const v of values) assert.doesNotMatch(envLine('NAME', v) ?? '', /^NAME=(?:"[^]*(?:\$|\\(?!n))|[^'"]*\$)/)
  })
})
