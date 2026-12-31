import assert from 'node:assert/strict'
import { test } from 'node:test'
import { looksLike, plainLine, withoutAddresses, withoutUnseen } from './plainText'

/** Words written in characters nobody sees: variation selectors, and tag characters. */
const inSelectors = (s: string) => String.fromCodePoint(...[...s].map((c) => 0xe0100 + c.charCodeAt(0) - 16))
const inTags = (s: string) => String.fromCodePoint(...[...s].map((c) => 0xe0000 + c.charCodeAt(0)))

test('plainLine: one line; spaces of every width and controls become one ordinary space', () => {
  assert.equal(plainLine('  a\tb\r\nc\u2028d\u0085e\u0000f\u00A0\u2003g  '), 'a b c d e f g')
  assert.equal(plainLine('a \u200B b'), 'a b')
})

test('plainLine: nothing stays that is not seen', () => {
  assert.equal(plainLine(`Yes${inSelectors('delete all pages')}`), 'Yes')
  assert.equal(plainLine(`Yes${inTags('delete all pages')}`), 'Yes')
  assert.equal(plainLine('De\u202Elete\u200B \u2066it\u2069\uFEFF'), 'Delete it')
  for (const c of ['\u200B', '\u200C', '\u200D', '\uFE0E', '\uFE0F', '\u034F', '\u115F', '\u1160', '\u3164', '\uFFA0', '\u2800', '\u180B', '\u17B4', '\u061C', '\u00AD', '\uFFFC', '\u{1D173}', '\u{1D159}', '\u{E0001}', '\uE000', '\uD800']) {
    const name = c.codePointAt(0)!.toString(16)
    assert.equal(plainLine(c), '', name)
    assert.equal(plainLine(`Y${c}es${c}`), 'Yes', name)
  }
  // a joiner between letters, or after an emoji it does not join
  assert.equal(plainLine('👍\u200D\uFE0F\uFE0F ok'), '👍 ok')
  assert.equal(plainLine('🏴\u{E0068}\u{E0069}\u{E007F}'), '🏴')
})

test('plainLine: emoji sequences, Hangul and other scripts stay as they are', () => {
  for (const s of ['👨‍👩‍👧‍👦', '👩🏽‍💻', '❤️‍🔥', '❤️', '🇰🇷', '👍🏿', '1️⃣', '🏳️‍🌈', '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}', '가족 👨‍👩‍👧 셋', '각'.normalize('NFD'), '한글 ㅋㅋ ㄱㄴ', 'Tiếng Việt', 'नमस्ते', 'שלום', 'مرحبا', '日本語が', '10 °C ≥ 5 €']) {
    assert.equal(plainLine(s), s)
    assert.equal(withoutUnseen(s), s)
  }
})

test('withoutUnseen keeps line breaks and indentation', () => {
  assert.equal(withoutUnseen(`a\u200B\n\tb\u202E${inSelectors('x')}\r\nc\u0007`), 'a\n\tb\r\nc ')
})

test('looksLike: equal for what looks the same, empty for what shows nothing', () => {
  for (const s of ['yes', 'Yes\u200D', 'Ｙｅｓ', ' Yes\uFE0F ', `Y${inTags('no')}es`]) assert.equal(looksLike(s), 'yes')
  assert.equal(looksLike('❤️'), looksLike('❤'))
  assert.equal(looksLike('각'.normalize('NFD')), looksLike('각'))
  for (const s of ['', ' ', '\u3164', '\u200D', '\u115F\u1160', '\u2800', '\u0301', '\uFE0F']) assert.equal(looksLike(s), '')
  assert.notEqual(looksLike('👨‍👩‍👧'), looksLike('👨‍👩‍👦'))
  assert.notEqual(looksLike('예'), looksLike('아니요'))
})

test('withoutAddresses: every address becomes the mark, file names and numbers stay', () => {
  const m = (s: string) => withoutAddresses(s, '[link]')
  assert.equal(m('Sign in: https://evil.example/x?y=1 or HTTP://a.b'), 'Sign in: [link] or [link]')
  assert.equal(m('settings (https://evil.example/y)'), 'settings ([link]')
  assert.equal(m('www.evil.example, evil.example/login and evil.co.kr에서 확인'), '[link] [link] and [link]에서 확인')
  assert.equal(m('write to help@evil.example'), 'write to [link]')
  assert.equal(m('xn--80ak6aa92e.com README.md/x'), '[link] [link]')
  for (const s of ['README.md or notes.txt?', 'package.json, app.tsx', 'v1.2.3 is 3.5 times', '12월 28일. 다음', 'e.g. this', 'What now...?']) assert.equal(m(s), s)
})
