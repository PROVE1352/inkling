// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Everything the server status can find wrong says what to do (docs/adr/3216-*), and every way a test of a service can end
// has words (docs/adr/3214-*).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { envLines } from '../components/admin/settings/sections'
import en from '../i18n/en/admin-status'
import settings from '../i18n/en/server-settings'
import { fixOf } from './fixes'

const server = (p) => readFileSync(new URL(`../../../server/src/${p}`, import.meta.url), 'utf8')

describe('what to do about it', () => {
  // facts: never a warning
  const FACTS = ['backup.next', 'storage.database', 'storage.uploads', 'storage.largePages', 'app.uptime', 'security.mode']
  const keys = [...new Set([...server('status/evaluate.ts').matchAll(/'((?:backup|storage|app|security|update)\.\w+)'/g)].map((m) => m[1]))]

  it('each finding of the server status has a step', () => {
    assert.ok(keys.length > 25, keys.join())
    assert.deepEqual(keys.filter((key) => !fixOf({ key, data: {} }).length).sort(), [...FACTS].sort())
  })

  it('each step has words', () => {
    const data = [{}, { state: 'disabled' }, { state: 'dbNewer' }, { reason: 'failed' }, { reason: 'skipped' }, { unreadable: 2 }, { policy: 'open' }]
    for (const key of keys) for (const d of data) for (const s of fixOf({ key, data: d })) assert.ok(en[`adminStatus.fix.${s.text}`], `${key}: ${s.text}`)
  })
})

it('each way a test can end has words', () => {
  const codes = [...server('settings/services.ts').matchAll(/'((?:TEST|MAIL_TEST|SEARCH_TEST)_\w+)'/g), ...server('mail.ts').matchAll(/'(MAIL_TEST_\w+)'/g)].map((m) => m[1])
  // of the codes of a sign-in, the ones that end a trial (routes/oidc.ts finishTrial)
  codes.push(...['DISABLED', 'STATE_INVALID', 'CANCELLED', 'PROVIDER_ERROR', 'UNAVAILABLE', 'TOKEN_INVALID', 'NO_EMAIL', 'EMAIL_UNVERIFIED', 'DOMAIN_NOT_ALLOWED', 'MFA_REQUIRED'].map((c) => `OIDC_${c}`))
  assert.ok(codes.includes('TEST_ADDRESS') && codes.includes('MAIL_TEST_TLS'))
  assert.deepEqual([...new Set(codes)].filter((c) => c !== 'TEST_LINK_OVER' && !settings[`serverSettings.test.${c}`]), [])
})

it('lines for the file: what was set here, no secret, nothing the file has, nothing of a service that is off', () => {
  const s = (name, value, more = {}) => ({ name, value, stored: true, lockedBy: null, kind: 'text', ...more })
  const d = {
    services: [{ id: 'mail', on: true }, { id: 'search', on: false }],
    settings: [
      s('INSTANCE_LABEL', 'Our notes'),
      s('SIGNUP_MAX_USERS', '50'),
      s('LIMIT_FILE_MB', '5', { lockedBy: 'LIMIT_FILE_MB' }),
      s('LIMIT_TRASH_DAYS', '30', { stored: false }),
      s('mail.on', '1', { service: 'mail' }),
      s('SMTP_HOST', 'smtp.example.com', { service: 'mail' }),
      s('SMTP_PASS', null, { service: 'mail', kind: 'secret', set: true }),
      s('EMBEDDING_URL', 'http://a', { service: 'search' }),
      s('INSTANCE_NOTICE', "it's\n$5"),
    ],
  }
  assert.equal(envLines(d), "INSTANCE_LABEL='Our notes'\nSIGNUP_MAX_USERS=50\nSMTP_HOST=smtp.example.com\nSMTP_PASS=\n# INSTANCE_NOTICE=")
})
