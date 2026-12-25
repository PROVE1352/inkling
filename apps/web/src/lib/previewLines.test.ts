import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { latexToText } from './latexText'
import { mdToLines, PREVIEW_MAX_CHARS, PREVIEW_MAX_LINES, previewPlace } from './previewLines'

describe('link preview lines', () => {
  it('goes past the first screen and says when the page goes on', () => {
    const md = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n\n')
    assert.deepEqual([mdToLines(md(40), 'image').lines.length, mdToLines(md(40), 'image').more], [40, false])
    const long = mdToLines(md(PREVIEW_MAX_LINES + 1), 'image')
    assert.deepEqual([long.lines.length, long.more], [PREVIEW_MAX_LINES, true])
    assert.equal(mdToLines(md(PREVIEW_MAX_LINES), 'image').more, false)
    const wide = mdToLines('x'.repeat(PREVIEW_MAX_CHARS * 2), 'image')
    assert.deepEqual([wide.lines[0].text.length, wide.more], [PREVIEW_MAX_CHARS + 1, true])
  })
  it('plain text with headings, nesting, checkboxes and code', () => {
    const { lines } = mdToLines('---\na: 1\n---\n## **Top**\n- one\n    - [x] two `c`\n> said\n![p](/files/1)\n```js\n  if (a) **b**\n```\n[T](/w/1/p/2)', 'image')
    assert.deepEqual(lines, [
      { text: 'Top', heading: true },
      { text: '• one' },
      { text: '☑ two c', indent: 2 },
      { text: '│ said' },
      { text: '[image]' },
      { text: '  if (a) **b**', code: true },
      { text: 'T' },
    ])
  })
  it('tables: a narrow one keeps its cells, a wide one becomes lines, the divider is never shown', () => {
    const { lines } = mdToLines('| 막    | [[흐름\\|역할]] |\n| ----- | :---: |\n| **1** | a \\| b |\n|  |  |\n| 2 |\n\nend', 'image')
    assert.deepEqual(lines, [{ text: '', table: { head: ['막', '역할'], rows: [['1', 'a | b'], ['2', '']] } }, { text: 'end' }])
    assert.deepEqual(mdToLines('|  |  |\n|--|--|\n| a | b |', 'image').lines, [{ text: '', table: { head: null, rows: [['a', 'b']] } }])
    assert.deepEqual(mdToLines('| a | b | c | d | e |\n|-|-|-|-|-|\n| 1 | 2 |  | 4 | 5 |', 'image').lines, [{ text: 'a · b · c · d · e' }, { text: '1 · 2 · 4 · 5' }])
    const long = mdToLines('| a |b|\n|-|-|\n' + '| 1 | 2 |\n'.repeat(PREVIEW_MAX_LINES * 2), 'image')
    assert.deepEqual([long.lines[0].table!.rows.length, long.more], [PREVIEW_MAX_LINES, true])
    assert.deepEqual(mdToLines('a | b\n\n---\n\nc', 'image').lines, [{ text: 'a | b' }, { text: 'c' }])
  })
  it('links, marks and escapes read as text; code and prices stay as written', () => {
    const one = (md: string) => mdToLines(md, 'image').lines.map((l) => l.text).join('\n')
    assert.equal(one('[[제목]]의 [[한 줄|이름]] [[글#절]] ![[그림.png]]'), '제목의 이름 글#절 [image]')
    assert.equal(one('*한두 개씩* __굵게__ _기울임_ snake_case_name 2 * 3 * 4 `**a** [[b]]` 1\\. \\*별\\*'), '한두 개씩 굵게 기울임 snake_case_name 2 * 3 * 4 **a** [[b]] 1. *별*')
    assert.equal(one('[위키 (초안)](/w/1/p/2) [식 [1]](https://a.b/c_(d)) <u>밑줄</u> a < b'), '위키 (초안) 식 [1] 밑줄 a < b')
    assert.equal(one('$5 and $10'), '$5 and $10')
    assert.equal(one('```\n| --- | [[x]]\n```'), '| --- | [[x]]')
  })
  it('callouts, quotes, math and rules', () => {
    const { lines } = mdToLines('> [!warning] 충돌 메모\\\n> **6번**은 뺀다\n> - [ ] 확인\n\n> 인용\n\n***\n\n$$\n\\sum_{i=1}^{n} w_i x_i\n$$\n\n값은 $x_1^2 \\leq \\frac{a+b}{2}$ 이다', 'image')
    assert.deepEqual(lines, [
      { text: '충돌 메모\n6번은 뺀다\n☐ 확인', callout: true },
      { text: '│ 인용' },
      { text: '∑ᵢ₌₁ⁿ wᵢ xᵢ' },
      { text: '값은 x₁² ≤ (a+b)/2 이다' },
    ])
    assert.equal(latexToText('P(A \\mid B) = \\frac{P(B)}{\\sqrt{2}} \\{x\\} e^{-x/2} \\foo'), 'P(A | B) = (P(B))/(√2) {x} e^(-x/2) foo')
  })
  it('odd input ends quickly', () => {
    const t = Date.now()
    for (const c of ['[', '[[', '*', '$', '|', '\\frac{', '`', '**a', '![', '<u ', '<!--']) mdToLines(c.repeat(20_000 / c.length), 'image')
    assert.ok(Date.now() - t < 1500, `${Date.now() - t} ms`)
  })
  it('stays inside the window', () => {
    assert.deepEqual(previewPlace({ top: 100, bottom: 120 }, 900, 420), { below: true, maxHeight: 420 })
    assert.deepEqual(previewPlace({ top: 600, bottom: 620 }, 900, 420), { below: true, maxHeight: 266 })
    assert.deepEqual(previewPlace({ top: 800, bottom: 820 }, 900, 420), { below: false, maxHeight: 420 })
    assert.deepEqual(previewPlace({ top: 150, bottom: 170 }, 330, 420), { below: true, maxHeight: 146 })
  })
})
