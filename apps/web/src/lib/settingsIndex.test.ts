// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/settingsIndex.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'
import { findSettings, PERSONAL_ROWS, WORKSPACE_ROWS } from './settingsIndex'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
// where the rows of the two screens are written
const FILES = [
  'pages/Settings.tsx', 'pages/WorkspaceSettings.tsx', 'components/NotificationSettings.tsx', 'components/PushSettings.tsx', 'components/WebClipperSettings.tsx',
  'components/IcalSettings.tsx', 'components/SidebarSettings.tsx', 'components/WorkspaceOrganizer.tsx', 'components/WorkspaceDanger.tsx', 'components/WorkspaceAgents.tsx',
  'components/WorkspaceFiles.tsx', 'components/GuestsPanel.tsx', 'components/SlackPanel.tsx', 'components/quota/WorkspaceUsage.tsx', 'onboarding/OnboardingSettings.tsx',
]
// facts and values to copy, said only at times: nothing to set
const NOT_SET = ['settings.emailNotVerified', ...['commandUrl', 'eventsUrl', 'unfurlDomain', 'scopes', 'team', 'channel', 'storage', 'lastSuccess', 'lastError'].map((k) => `slack.${k}`)]
const indexed = [...Object.values(PERSONAL_ROWS), ...Object.values(WORKSPACE_ROWS)].flat()

describe('the search of the settings', () => {
  it('names each row once, in both languages', () => {
    assert.equal(new Set(indexed).size, indexed.length)
    for (const key of indexed) assert.ok(en[key] && ko[key], key)
  })

  it('knows every row that has a fixed name', () => {
    const missing = []
    for (const file of FILES) for (const [, key] of read(file).matchAll(/<Row\b[^>]*?\btitle=\{t\('([\w.]+)'\)\}/g)) if (![...indexed, ...NOT_SET].includes(key)) missing.push(`${file}: ${key}`)
    assert.deepEqual(missing, [])
  })

  const parts = [
    { id: 'look', label: 'Look', rows: ['Theme', 'Zoom'] },
    { id: 'bell', label: 'Notifications', rows: ['Notifications', 'Hide content'] },
  ]
  it('finds parts first, then rows, and nothing for no words', () => {
    assert.deepEqual(findSettings(parts, '  '), [])
    assert.deepEqual(findSettings(parts, 'o').map((f) => f.row ?? f.part), ['look', 'bell', 'Zoom', 'Hide content'])
    assert.deepEqual(findSettings(parts, 'zzz'), [])
  })
  it('takes the words in any order, with the name of the part, and does not say a part twice', () => {
    assert.deepEqual(findSettings(parts, 'content hide'), [{ part: 'bell', label: 'Hide content', row: 'Hide content' }])
    assert.deepEqual(findSettings(parts, 'notif hide').map((f) => f.row), ['Hide content'])
    assert.deepEqual(findSettings(parts, 'notifications'), [{ part: 'bell', label: 'Notifications' }])
  })
})
