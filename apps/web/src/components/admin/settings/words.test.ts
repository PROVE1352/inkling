// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/components/admin/settings/words.test.ts
// Every setting the server has (settings/registry.ts) has a name on the screen, in both languages; and the record of
// changes says values in words (docs/adr/3210-*, 3213-*).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { DISABLED_FEATURE_NAMES, SETTING_SECTIONS } from '@inkling/shared'
import { setLocaleChoice } from '../../../i18n'
import { en } from '../../../i18n/en'
import { ko } from '../../../i18n/ko'
import { bytes, changeText, longLabel, megabytes, ro, valueText } from './words'

const registry = readFileSync(new URL('../../../../../server/src/settings/registry.ts', import.meta.url), 'utf8')
const onScreen = [...registry.matchAll(/\{ name: '([\w.]+)', section: '(\w+)'/g)]
const inFile = [...registry.matchAll(/\{ name: '(\w+)', group: '(\w+)'/g)]
const sections = ['sections', 'services'].map((f) => readFileSync(new URL(`./${f}.tsx`, import.meta.url), 'utf8')).join()

describe('names of the server settings', () => {
  it('every setting has a label and a place on the screen; every one of the file a label and a line', () => {
    assert.ok(onScreen.length > 30 && inFile.length > 5)
    for (const [, name, section] of onScreen) {
      assert.ok(en[`serverSettings.${name}`] && ko[`serverSettings.${name}`], name)
      assert.ok(SETTING_SECTIONS.includes(section), section)
      assert.ok(sections.includes(name.endsWith('.on') ? `id="${name.slice(0, -3)}"` : `'${name}')`), `${name} is on no part of the screen`)
    }
    for (const [, name, group] of inFile) {
      for (const key of [`serverSettings.${name}`, `serverSettings.file.${name}`, `serverSettings.fileGroup.${group}`]) assert.ok(en[key] && ko[key], key)
    }
    for (const f of DISABLED_FEATURE_NAMES) for (const key of [`serverSettings.feature.${f}`, `serverSettings.feature.${f}.hint`]) assert.ok(en[key] && ko[key], key)
  })
  it('no two settings of one part have the same label', () => {
    for (const lang of [en, ko]) {
      const seen = new Set()
      for (const [, name, section] of onScreen) {
        const k = `${section}/${lang[`serverSettings.${name}`]}`
        assert.ok(!seen.has(k), k)
        seen.add(k)
      }
    }
  })
})

describe('a change of a service', () => {
  it('says which service, and of a secret only that it changed', () => {
    setLocaleChoice('ko')
    assert.equal(longLabel('SMTP_HOST', 'mail'), '메일 서버 주소')
    assert.equal(longLabel('INSTANCE_LABEL', undefined), '서버 이름')
    assert.equal(longLabel('mail.on', 'mail'), '메일 보내기')
    const secret = new Map([['SMTP_PASS', { kind: 'secret', default: null, set: true }]])
    assert.equal(changeText({ name: 'SMTP_PASS', before: null, after: null }, secret), '수정됨')
    assert.equal(valueText('SMTP_PASS', null, secret.get('SMTP_PASS')), '있음')
    assert.equal(valueText('SMTP_PORT', '2525', { kind: 'count', default: null }), '2525')
  })
})

describe('a change in words', () => {
  const kinds = new Map([
    ['SIGNUP_MAX_USERS', { kind: 'count', default: null }],
    ['LIMIT_FILE_MB', { kind: 'megabytes', default: null }],
    ['LIMIT_INSTANCE_STORAGE_MB', { kind: 'megabytes', default: null }],
    ['WORKSPACE_RESTORE_DAYS', { kind: 'count', default: '30' }],
    ['SIGNUP_REQUIRE_KEY', { kind: 'switch', options: ['0', '1'], default: '1' }],
    ['ONBOARDING', { kind: 'switch', options: ['off', 'on'], default: 'on' }],
    ['INSTANCE_NOTICE', { kind: 'longText', default: null }],
    ['INSTANCE_LABEL', { kind: 'text', default: null }],
    ['DISABLED_FEATURES', { kind: 'features', default: null }],
  ])
  const say = (name, before, after) => changeText({ name, before, after }, kinds)
  it('Korean', () => {
    setLocaleChoice('ko')
    assert.equal(say('SIGNUP_MAX_USERS', '30', '50'), '30명에서 50명으로')
    assert.equal(say('SIGNUP_MAX_USERS', null, '1200'), '제한 없음에서 1,200명으로')
    assert.equal(say('WORKSPACE_RESTORE_DAYS', null, '14'), '30일에서 14일로')
    assert.equal(say('LIMIT_INSTANCE_STORAGE_MB', '20480', null), '20 GB에서 제한 없음으로')
    assert.equal(say('SIGNUP_REQUIRE_KEY', null, '0'), '가입 키가 있어야 가입에서 누구나 가입으로')
    assert.equal(say('ONBOARDING', null, 'off'), '끔')
    assert.equal(say('INSTANCE_NOTICE', 'a', 'b'), '수정됨')
    assert.equal(say('INSTANCE_NOTICE', 'a', null), '비움')
    assert.equal(say('INSTANCE_LABEL', '노트', '우리 노트'), '노트에서 우리 노트로')
    assert.equal(say('DISABLED_FEATURES', 'slack,webhooks', 'public-links,webhooks'), '공개 링크 끔 · Slack 켬')
  })
  it('English, and a setting this version does not know', () => {
    setLocaleChoice('en')
    assert.equal(say('SIGNUP_MAX_USERS', '30', null), 'from 30 people to No limit')
    assert.equal(say('OF_LATER', 'x', 'y'), 'from x to y')
    setLocaleChoice(null)
  })
  it('으로 and 로 by the last sound', () => {
    for (const [word, end] of [['노트', '로'], ['서울', '로'], ['운영팀', '으로'], ['판 3', '으로'], ['판 7', '로'], ['판 10', '으로'], ['Notes', '로']]) assert.equal(ro(word), end, word)
  })
  it('sizes', () => {
    setLocaleChoice('en')
    assert.deepEqual([megabytes(1024), megabytes(1536), megabytes(1500), megabytes(0.5)], ['1 GB', '1.5 GB', '1,500 MB', '0.5 MB'])
    assert.deepEqual([bytes(0), bytes(2048), bytes(18 * 1048576), bytes(8.61 * 1024 ** 3)], ['0 MB', '2 KB', '18 MB', '8.6 GB'])
    assert.equal(valueText('DISABLED_FEATURES', null, { kind: 'features', default: null }), 'All on')
    setLocaleChoice(null)
  })
})
