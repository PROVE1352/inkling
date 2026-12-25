// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The app's own chrome: line icons, not emoji (docs/adr/2920-*), and no text under 12 px (docs/adr/2921-*).
// Emoji that people pick (page icons, statuses) and the text of pages are theirs and not looked at.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { it } from 'node:test'
import { en } from '../i18n/en'
import { ko } from '../i18n/ko'

const src = fileURLToPath(new URL('..', import.meta.url))
const files = readdirSync(src, { recursive: true })
  .map(String)
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.|^i18n/.test(f))
const code = (f: string) =>
  readFileSync(join(src, f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '')

const EMOJI = /[\u{1F000}-\u{1FAFF}\u2605\u2606\u2610-\u2612\u26A0\u2705\u270E\u270F\uFE0F]/u
const PICKED = [
  'components/EmojiPicker.tsx', // the picker itself
  'components/MemberStatus.tsx', // a status is an emoji the person picks
  'components/SaveAsTemplateModal.tsx', // the hint in the field for the template's emoji
  'lib/previewLines.ts', // checkboxes of the page's own text
  'onboarding/intro/scenes.ts', // the drawn film
]

it('icons of the app are line icons, not emoji', () => {
  const bad = files.filter((f) => !PICKED.includes(f)).filter((f) => EMOJI.test(code(f)))
  assert.deepEqual(bad, [])
})

it('no text under 12 px', () => {
  const bad = files.filter((f) => /text-\[(?:[1-9]|1[01])(?:\.\d+)?px\]/.test(code(f)))
  assert.deepEqual(bad, [])
})

it('copy: no em dash between two sentences, no padlock standing for "private", no "을(를)"', () => {
  for (const [lang, dict] of Object.entries({ en, ko })) {
    const bad = Object.entries(dict as Record<string, string>).filter(([, v]) => /—|🔒|\((?:를|가|는|은|이|과|와)\)/u.test(v))
    assert.deepEqual(bad.map(([k]) => `${lang} ${k}`), [])
  }
})
