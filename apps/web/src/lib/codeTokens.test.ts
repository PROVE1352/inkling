// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Cutting code by its colors (docs/adr/2806-*), with the real highlighter where it matters.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { codeBlockOptions } from '@blocknote/code-block'
import { carry, MAX_LINE, readCode, toLines } from './codeTokens'

const colors = (...runs) => ({ runs: Uint32Array.from(runs), styles: ['A', 'B', 'C'] })
const cut = (code, c) => toLines(code, c).map((l) => l.map((t) => [t.content, t.htmlStyle]))

describe('colors of code', () => {
  it('are those Shiki gives, in both themes, over several lines and line endings', async () => {
    const h = await codeBlockOptions.createHighlighter()
    await h.loadLanguage('typescript')
    const code = '/* a\nb */ const x = `t ${1}\\n`\n\nfunction f(a: number) {\n\treturn "s" // 한글\n}\n'
    const opt = { lang: 'typescript', themes: { light: 'github-light', dark: 'github-dark' }, defaultColor: false }
    const css = (t) => Object.entries(t.htmlStyle).map(([k, v]) => `${k}:${v}`).join(';')
    const perChar = (lines, style) => lines.map((l) => l.flatMap((t) => [...t.content].map((ch) => ch + style(t))))
    const mine = toLines(code, readCode(h, code, 'typescript'))
    assert.deepEqual(perChar(mine, (t) => t.htmlStyle), perChar(h.codeToTokens(code, opt).tokens, css))
    const crlf = code.replaceAll('\n', '\r\n')
    assert.equal(toLines(crlf, readCode(h, crlf, 'typescript')).map((l) => l.map((t) => t.content).join('')).join('\n'), crlf)
  })

  it('a long line has none; its neighbours do', async () => {
    const h = await codeBlockOptions.createHighlighter()
    await h.loadLanguage('typescript')
    const lines = toLines(...((c) => [c, readCode(h, c, 'typescript')])(`let a = 1\n${'x '.repeat(MAX_LINE)}\nlet b = 2`))
    assert.deepEqual(lines.map((l) => l.some((t) => t.htmlStyle)), [true, false, true])
  })

  it('text without a color comes as it is', () => {
    assert.deepEqual(cut('ab cd\nef', colors(0, 2, 0, 3, 7, 1)), [[['ab', 'A'], [' ', ''], ['cd', 'B']], [['e', 'B'], ['f', '']]])
    assert.deepEqual(cut('\n\n', colors()), [[], [], []])
  })

  it('an edit keeps the colors around it; what is typed takes the color it is typed into or after', () => {
    const old = 'let a = 1\nlet b'
    const c = colors(0, 3, 0, 8, 9, 1, 10, 13, 0)
    assert.deepEqual(cut('let a = 12\nlet b', carry(old, c, 'let a = 12\nlet b')), [[['let', 'A'], [' a = ', ''], ['12', 'B']], [['let', 'A'], [' b', '']]])
    assert.deepEqual(cut('leet a = 1\nlet b', carry(old, c, 'leet a = 1\nlet b'))[0][0], ['leet', 'A'])
    assert.deepEqual(cut('let a = 1\nnew\nlet b', carry(old, c, 'let a = 1\nnew\nlet b'))[1], [['new', '']])
    assert.deepEqual(cut('a = 1\nlet b', carry(old, c, 'a = 1\nlet b')), [[['a = ', ''], ['1', 'B']], [['let', 'A'], [' b', '']]])
    assert.deepEqual(cut(old, carry(old, c, old)), cut(old, c))
  })
})
