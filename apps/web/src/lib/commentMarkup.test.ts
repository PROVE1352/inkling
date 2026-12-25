import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { commentPreview, parseComment, parseCommentLine, safeHref, type CommentInline } from './commentMarkup'

/** Pieces as a short string: text, <b>…</b>, <c>…</c>, <a href>…</a>. */
const show = (list: CommentInline[]): string =>
  list
    .map((p) => (p.t === 'text' ? p.text : p.t === 'code' ? `<c>${p.text}</c>` : p.t === 'bold' ? `<b>${show(p.children)}</b>` : `<a ${p.href}>${p.text}</a>`))
    .join('')
const line = (s: string) => show(parseCommentLine(s))
const blocks = (s: string) => parseComment(s).map((b) => (b.t === 'code' ? `[${b.text}]` : show(b.children)))

describe('comment markup: bold and code', () => {
  it('draws bold and code, also right beside Korean words', () => {
    assert.equal(line('**좋아요** 그리고 `코드`'), '<b>좋아요</b> 그리고 <c>코드</c>')
    assert.equal(line('이것은**중요**합니다'), '이것은<b>중요</b>합니다')
  })
  it('nested and overlapping marks: code wins, bold holds code and links', () => {
    assert.equal(line('**a `b` c**'), '<b>a <c>b</c> c</b>')
    assert.equal(line('**a `b** c`'), '**a <c>b** c</c>')
    assert.equal(line('`**a**`'), '<c>**a**</c>')
    assert.equal(line('**보기 https://a.example/x**'), '<b>보기 <a https://a.example/x>https://a.example/x</a></b>')
    assert.equal(line('**a **b** c**'), '**a <b>b</b> c**')
    assert.equal(line('***a***'), '<b>*a*</b>')
    assert.equal(line('``a`b``'), '<c>a`b</c>')
    assert.equal(line('**`a`**'), '<b><c>a</c></b>')
  })
  it('marks that are not closed, are empty or are not marks stay as typed', () => {
    for (const s of ['**a', 'a**', '`a', '``a`', '** a **', '****', '**', '``', '` `', '2**3 and 4**5', '*a*', '_a_', '~~a~~', '****a****']) assert.equal(line(s), s)
  })
  it('marks do not reach over a line break', () => {
    assert.deepEqual(blocks('**a\nb**'), ['**a\nb**'])
    assert.deepEqual(blocks('`a\nb`'), ['`a\nb`'])
  })
  it('headings, tables, pictures and HTML are text', () => {
    for (const s of ['# a', '| a | b |', '![a](x.png)', '<img src=x onerror=alert(1)>', '<b>a</b>']) assert.deepEqual(parseComment(s), [{ t: 'text', children: [{ t: 'text', text: s }] }])
  })
})

describe('comment markup: links', () => {
  it('links http and https addresses and leaves the punctuation after them out', () => {
    assert.equal(line('보기: https://a.example/x?y=1&z=2#h.'), '보기: <a https://a.example/x?y=1&z=2#h>https://a.example/x?y=1&z=2#h</a>.')
    assert.equal(line('(http://a.example/b_(c))'), '(<a http://a.example/b_(c)>http://a.example/b_(c)</a>)')
    assert.equal(line('[문서](https://a.example/d)'), '[문서](<a https://a.example/d>https://a.example/d</a>)')
    assert.equal(line('<https://a.example/>'), '<<a https://a.example/>https://a.example/</a>>')
    assert.equal(line('https://a.example/1, https://a.example/2'), '<a https://a.example/1>https://a.example/1</a>, <a https://a.example/2>https://a.example/2</a>')
  })
  it('leaves a Korean particle out, keeps Korean paths', () => {
    assert.equal(line('https://a.example/x를 보세요'), '<a https://a.example/x>https://a.example/x</a>를 보세요')
    assert.equal(line('https://a.example/x_(y)를'), '<a https://a.example/x_(y)>https://a.example/x_(y)</a>를')
    assert.equal(line('https://a.example에서'), '<a https://a.example/>https://a.example</a>에서')
    const [p] = parseCommentLine('https://a.example/wiki/한국')
    assert.equal(p.t === 'link' && p.text, 'https://a.example/wiki/한국')
  })
  it('never links another scheme', () => {
    for (const s of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', 'vbscript:x', 'ftp://a.example', '//a.example', 'https://', 'http:///x', 'xhttps://a.example'])
      assert.ok(!line(s).includes('<a '), s)
    assert.equal(safeHref('javascript:alert(1)//https://a.example'), null)
    assert.equal(safeHref(' https://a.example'), null)
    for (const p of parseCommentLine('javascript:alert(1)//https://a.example')) if (p.t === 'link') assert.match(p.href, /^https:/)
  })
  it('an address ends at a character that turns the text direction', () => {
    assert.equal(line('https://a.example/\u202egpj'), '<a https://a.example/>https://a.example/</a>\u202egpj')
  })
  it('no links inside code', () => assert.equal(line('`https://a.example`'), '<c>https://a.example</c>'))
})

describe('comment markup: blocks', () => {
  it('a fenced block keeps its text, spaces and empty lines', () => {
    assert.deepEqual(blocks('앞\n\n```js\nconst a = 1\n\n  **b**\n```\n뒤'), ['앞', '[const a = 1\n\n  **b**]', '뒤'])
  })
  it('a fence that is not closed or holds nothing is text', () => {
    assert.deepEqual(blocks('```\na'), ['```\na'])
    assert.deepEqual(blocks('```\n```'), ['```\n```'])
  })
  it('keeps line breaks', () => assert.deepEqual(blocks('a\n\nb\r\nc'), ['a\n\nb\nc']))
})

describe('comment preview', () => {
  it('is one line without marks', () => {
    assert.equal(commentPreview('**좋아요** `코드`\nhttps://a.example'), '좋아요 코드 https://a.example')
    assert.equal(commentPreview('```js\nlet a\n```\n끝'), 'let a 끝')
  })
  it('drops a mark whose partner was cut off', () => {
    assert.equal(commentPreview('앞 **굵은 글…'), '앞 굵은 글…')
    assert.equal(commentPreview('앞 **굵은 글*…'), '앞 굵은 글…')
    assert.equal(commentPreview('앞 `코…'), '앞 코…')
    assert.equal(commentPreview('앞 **…'), '앞 …')
    assert.equal(commentPreview('2**3…'), '2**3…')
  })
})

describe('comment markup: long input', () => {
  // 100,000 characters, 25 times the longest comment. A rule with a cost in the square of the length takes
  // 10^10 steps; the limit leaves room for a busy machine (the slowest one here is about 0.1 s).
  const N = 100_000
  const rep = (s: string) => s.repeat(Math.ceil(N / s.length))
  for (const unit of ['*', '**', '** ', '**a', '**a ', '`', '` ', '`a', '``a`', '```\n', '```a\n', '\n', ' ', '(', 'https://', 'https://(', 'https://a.example ', 'https://a.example/(', '**https://a', '[', ')', 'a\n**', '``` `']) {
    it(JSON.stringify(unit), () => {
      const s = rep(unit)
      const t0 = performance.now()
      parseComment(s)
      commentPreview(s + '…')
      const ms = performance.now() - t0
      assert.ok(ms < 5000, `${Math.round(ms)} ms`)
    })
  }
})
