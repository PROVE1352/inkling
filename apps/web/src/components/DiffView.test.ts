// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// A part of a suggestion as it is drawn (docs/adr/2955-*): no signs of Markdown, all that changes, and nothing of it is HTML.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { changeBlocks, plainLine } from '../lib/diff'
import { ChangeView } from './DiffView'

globalThis.location ??= { origin: 'https://notes.example.com' }
const html = (before, after) => renderToStaticMarkup(createElement(ChangeView, { before, after }))
const text = (s) => s.replace(/<[^>]*>/g, '')

describe('ChangeView', () => {
  it('draws headings, bold, lists, boxes, tables and links without their signs', () => {
    const out = html('', '## Who\n\n**Ann** and *Bob*\n\n- one\n- [x] two\n\n| A | B |\n| --- | --- |\n| 1 | **2** |\n\n[report](https://example.com/2026)')
    assert.doesNotMatch(text(out), /\*|#|\||\]\(|---|\[x\]/)
    assert.match(out, /<table/)
    assert.match(text(out), /https:\/\/example\.com\/2026/, 'where a new link goes is said')
  })
  it('a change of nothing but the look, the address, the level or the kind of a list is seen', () => {
    for (const [a, b] of [['see this', 'see **this**'], ['[a](https://x.y/1)', '[a](https://x.y/2)'], ['## T', '### T'], ['- a', '1. a'], ['- [ ] a', '- [x] a'], ['```\na\n```', '```js\na\n```']]) {
      const out = html(a, b)
      assert.match(out, /data-diff="[-+]"|<(ins|del)/, `${a} > ${b}`)
    }
    // other signs for the same thing: as written, both
    assert.equal(changeBlocks('* a', '- a'), null)
    assert.match(text(html('* a', '- a')), /\* a.*- a/s)
  })
  it('a part of several blocks: each block meets the one it was', () => {
    const a = '## Who\n\nby **sales** of the year\n\n| A | B |\n| --- | --- |\n| one | 6 |\n| two | 5 |'
    const b = '## Who and how many\n\nby **sales** of the month\n\n| A | B |\n| --- | --- |\n| one | 7 |\n| two | 5 |\n| three | 4 |'
    const blocks = changeBlocks(a, b)
    assert.deepEqual(blocks.map((x) => [x.b, x.t]), [['line', '~'], ['line', '~'], ['table', '~']])
    assert.deepEqual(blocks[2].rows.map((r) => r.t), ['~', 'skip', '+'])
  })
  it('a text by a stranger stays text', () => {
    const bad = '<img src=x onerror=alert(1)>\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![p](https://evil.example/p.png)\n\n| <b onclick=x>a</b> |\n| --- |\n| <svg onload=x> |\n\n## <iframe src=x>'
    for (const out of [html('', bad), html(bad, ''), html(bad, `${bad} y`)]) {
      assert.doesNotMatch(out, /<(img|script|svg|iframe|b|a)[\s>]/i)
      assert.doesNotMatch(out, /<[^>]*\s(href|src|on\w+)=/i)
      assert.match(out, /&lt;script&gt;/)
    }
    assert.match(html('', bad), /javascript:alert/, 'the address is there to be read')
  })
  it('the name of the place before it has no signs either', () => {
    assert.deepEqual(['## **Who** does it', '| A | **B** |', '- [x] done [here](https://x.y)', '<b>x</b>'].map(plainLine), ['Who does it', 'A · B', 'done here', '<b>x</b>'])
  })
})
