// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// "Cover and recall" (docs/adr/3050-*..3053-*), on the jsdom that @blocknote/server-util ships.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { bindCommand, holdCommands, isAvailable, runCommand } from './shortcuts/handlers'
import { answerText, cellKeys, closedToggles, copiedText, copyColumn, copyLive, coverAnswers, distanceTo, findAnswers, guardUnder, hasAnswers, isWaiting, liveBlocks, padFor, recallKey, replaceLive, units } from './recall'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')

// the markup of the live editor (0.51.4)
let ids = 0
const block = (type: string, inner: string, children = '', attrs = '') => {
  const id = `b${++ids}`
  return `<div class="bn-block-outer" data-id="${id}"><div class="bn-block" data-id="${id}"><div class="bn-block-content" data-content-type="${type}"${attrs}>${inner}</div>${children ? `<div class="bn-block-group">${children}</div>` : ''}</div></div>`
}
const p = (html: string, children = '') => block('paragraph', `<p class="bn-inline-content">${html}</p>`, children)
const li = (html: string, children = '') => block('bulletListItem', `<p class="bn-inline-content">${html}</p>`, children)
const h = (html: string) => block('heading', `<h2 class="bn-inline-content">${html}</h2>`, '', ' data-level="2"')
const table = (...rows: string[][]) =>
  block('table', `<div class="tableWrapper"><table><tbody>${rows.map((r, i) => `<tr>${r.map((c) => (i ? `<td><p>${c}</p></td>` : `<th><p>${c}</p></th>`)).join('')}</tr>`).join('')}</tbody></table></div>`)
const math = (tex: string) =>
  `<span class="react-renderer node-inlineMath" contenteditable="false"><span class="bn-inline-content-section" data-inline-content-type="inlineMath" data-latex="${tex}"><span class="nd-math-inline" title="edit"><span class="katex"><span class="katex-mathml">${tex}</span><span class="katex-html">${tex}</span></span></span></span></span>`
const mention = (name: string) =>
  `<span class="react-renderer node-mention" contenteditable="false"><span class="bn-inline-content-section" data-inline-content-type="mention"><span class="nd-mention" title="${name}">@${name}</span></span></span>`
const mark = (s: string) => `<span data-style-type="backgroundColor" data-value="yellow" data-editable="">${s}</span>`
const editor = (...blocks: string[]) =>
  new JSDOM(`<div id="col" class="group/page nd-fade"><div class="nd-doc-head"><textarea>제목</textarea></div><div class="bn-container"><div class="ProseMirror bn-editor" contenteditable="true"><div class="bn-block-group">${blocks.join('')}</div></div></div></div>`).window.document.querySelector('.bn-editor')
const found = (...blocks: string[]) => findAnswers(editor(...blocks)).map(answerText)
const plain = (n = 3) => p('굵은 글씨가 없는 보통 문단이다. 글의 대부분은 이렇게 적혀 있다. '.repeat(n))

describe('what is covered (3052)', () => {
  it('bold and highlighted words in paragraphs, lists, callouts, quotes and body cells', () => {
    assert.deepEqual(
      found(
        p('공유 자료에 접근하는 부분이 <strong>임계 구역</strong>이다.'),
        li('첫째 <strong>가</strong>', li('안쪽 <strong>나</strong>')),
        block('callout', `<div class="nd-callout"><span class="nd-callout-icon">!</span><div class="bn-inline-content">조건 <strong>b ≠ 0</strong></div></div>`),
        block('quote', `<blockquote class="bn-inline-content">인용 ${mark('형광펜')} 글</blockquote>`),
        table(['<strong>항목</strong>', '값'], ['<strong>연결</strong>', '있음']),
        plain(),
      ),
      ['임계 구역', '가', '나', 'b ≠ 0', '형광펜', '연결'],
    )
  })

  it('not in headings, code blocks, table headers and pages shown inside this one', () => {
    const embed = `<div class="bn-editor"><div class="bn-block-group">${p('다른 글의 <strong>낱말</strong>')}</div></div>`
    const el = editor(h('제목 <strong>굵게</strong>'), block('codeBlock', '<pre><code><strong>if</strong></code></pre>'), table(['<strong>머리</strong>']), block('pageEmbed', embed), plain())
    assert.equal(hasAnswers(el), false)
    assert.equal(hasAnswers(editor(plain())), false)
    assert.equal(hasAnswers(editor(p('<strong>답</strong> 하나'))), true)
  })

  it('pieces of one word are one cell; two words are two', () => {
    assert.deepEqual(found(p('<strong>이</strong>분<strong>탐색</strong>은 빠르다.'), plain()), ['이분탐색'])
    assert.deepEqual(found(p('<strong>반</strong><strong><em>정</em></strong><strong>규화</strong> 이야기'), plain()), ['반정규화'])
    assert.deepEqual(found(p('<strong>삽입</strong> <strong>삭제</strong>, <strong>갱신</strong>/<strong>조회</strong>'), plain()), ['삽입', '삭제', '갱신', '조회'])
    assert.deepEqual(found(p(`<strong>가</strong>${mention('김')}<strong>나</strong><br><strong>다</strong>`), plain()), ['가', '나', '다'])
  })

  it('a formula or inline code between or touching bold words goes with them; one beside them stays', () => {
    const el = editor(p(`여기서 ${math('e')}는 <strong>학습률</strong>이고 <strong>기울기 </strong>${math('g')}<strong>의 크기</strong>가 준다`), p('<code>malloc</code><strong> 함수</strong>와 <strong>부르는 </strong><code>free</code><strong> 짝</strong>'), plain())
    const cells = coverAnswers(el)
    assert.deepEqual(cells.map((c) => c.textContent), ['학습률', '기울기 gg의 크기', 'malloc 함수', '부르는 free 짝'])
    assert.ok(!el.querySelector('[data-latex="e"]').closest('.nd-recall-cell'))
  })

  it('spaces and closing punctuation stay outside; numbering, punctuation alone and blanks are no answers', () => {
    assert.deepEqual(found(p('<strong> 주의: </strong>먼저 본다'), p('<strong>1.</strong> 첫째'), p('가<strong>·</strong>나 <strong> </strong> <strong>≤</strong>'), plain()), ['주의', '≤'])
  })

  it('a bold line over what it names is a heading; a bold line that stands for itself is not', () => {
    assert.deepEqual(found(p('<strong>정규형 정리</strong>'), li('제1정규형'), plain()), [])
    assert.deepEqual(found(p('<strong>정수 k는 1 이상이다.</strong>'), plain()), ['정수 k는 1 이상이다'])
    assert.deepEqual(found(plain(), p('<strong>마지막 줄</strong>')), ['마지막 줄'])
    assert.deepEqual(found(li('<strong>최적 부분 구조</strong>'), plain()), ['최적 부분 구조'])
  })

  it('a cell over two lines keeps its first word as the cue', () => {
    const long = '이 성질은 문제의 최적해가 부분 문제의 최적해로 이루어진다는 뜻이며 이것이 없으면 동적 계획법을 쓸 수 없다는 것을 기억한다'
    assert.ok(units(long) > 80)
    assert.deepEqual(found(p(`<strong>${long}</strong>`), plain(6)), [long.slice('이 성질은 '.length)])
  })

  it('marked twice: a highlighted word in a long bold sentence is the answer', () => {
    assert.deepEqual(found(p(`<strong>굵게 적은 긴 문장 가운데 </strong>${`<strong>${mark('후보 키')}</strong>`}<strong> 하나만 형광펜으로 칠해 두었다</strong>`), plain()), ['후보 키'])
  })

  it('where most of the page is bold, whole bold sentences stay and the short ones are covered', () => {
    const s = '<strong>동적 계획법은 작은 문제의 답을 저장해 두었다가 다시 쓰는 방법이다.</strong>'
    assert.deepEqual(found(p(s), p(s), p('예를 들면 <strong>병합 정렬</strong>이 있다.')), ['병합 정렬'])
    assert.equal(hasAnswers(editor(p(s), p(s))), false)
    // a glossary is half bold and stays whole
    assert.equal(found(li('<strong>뮤텍스</strong>: 하나만'), li('<strong>세마포어</strong>: 정수')).length, 2)
    // a highlight is meant, however much is bold
    assert.equal(found(p(s), p(s), p(mark('이 문장은 스무 글자가 넘지만 형광펜으로 칠해 두었다'))).length, 1)
  })
})

describe('the copy and its cells (3050, 3051)', () => {
  it('leaves the editor alone and takes ids, links, tooltips and editing out of the copy', () => {
    const el = editor(p(`<strong>답</strong> <a href="https://example.com" data-inline-content-type="link">링크 <strong>안쪽</strong></a> ${mention('김')} ${math('x')}`), li('<input type="checkbox">할 일'), plain())
    const before = el.ownerDocument.body.innerHTML
    const copy = copyColumn(el.ownerDocument.querySelector('#col'))
    const cells = coverAnswers(copy.querySelector('.bn-editor'))
    assert.equal(el.ownerDocument.body.innerHTML, before)
    assert.deepEqual(cells.map((c) => c.textContent), ['답', '안쪽'])
    assert.equal(copy.querySelectorAll('[title], [href], [data-id], [contenteditable]').length, 0)
    assert.equal(copy.textContent.replace(/\s/g, ''), el.ownerDocument.querySelector('#col').textContent.replace(/\s/g, ''))
    assert.ok(cells[0].closest('[data-recall-block]'))
    assert.ok(!copy.classList.contains('nd-fade') && !copy.classList.contains('group/page'))
    assert.equal(copy.querySelector('textarea').getAttribute('tabindex'), '-1')
  })

  it('a covered cell is a blank in what is copied; a shown one is its text', () => {
    const el = editor(p('값은 <strong>원자값</strong>이다.'), table(['가', '나'], ['<strong>연결형</strong>', 'UDP']), plain(1))
    const [a, b] = coverAnswers(el)
    a.setAttribute('data-covered', '')
    b.setAttribute('data-covered', '')
    const text = () => copiedText(el).split('\n').slice(0, 3)
    assert.deepEqual(text(), ['값은 ____이다.', '가\t나', '____\tUDP'])
    a.removeAttribute('data-covered')
    assert.equal(text()[0], '값은 원자값이다.')
  })

  it('cells keep a name across copies, so an update leaves the shown ones shown', () => {
    const el = editor(p('<strong>가</strong> 그리고 <strong>가</strong>'), plain())
    const cells = (root) => coverAnswers(copyColumn(root.ownerDocument.querySelector('#col')).querySelector('.bn-editor'))
    const first = cellKeys(cells(el))
    assert.equal(new Set(first).size, 2)
    el.querySelector('.bn-block-group').insertAdjacentHTML('afterbegin', p('새 <strong>낱말</strong>'))
    assert.deepEqual(cellKeys(cells(el)).slice(1), first)
  })

  it('finds the closed toggles around a cell, outermost first', () => {
    const toggle = (name, open, children) => block('toggleListItem', `<div><div class="bn-toggle-wrapper" data-show-children="${open}" data-name="${name}"><button class="bn-toggle-button"></button><p class="bn-inline-content">${name}</p></div></div>`, children)
    const el = editor(toggle('밖', false, toggle('사이', true, toggle('안', false, p('<strong>숨은 답</strong>')))), plain())
    const [cell] = coverAnswers(el)
    assert.deepEqual(closedToggles(cell).map((w) => w.dataset.name), ['밖', '안'])
  })

  it('widths go up in steps of 3 em, long ones as they are', () => {
    assert.deepEqual([0.6, 1, 2, 3, 3.1, 4, 6, 8.5, 9, 14].map((w) => Math.round((w + padFor(w)) * 10) / 10), [3, 3, 3, 3, 3.1, 6, 6, 9, 9, 14])
  })

  it('keys, and a finger beside a cell', () => {
    assert.deepEqual(['ArrowRight', 'ArrowLeft', ' ', 'Enter', 'Escape', 'ArrowDown', 'a'].map(recallKey), ['next', 'previous', 'toggle', 'toggle', 'end', null, null])
    const r = [{ left: 10, right: 50, top: 100, bottom: 120 }]
    assert.equal(distanceTo(r, 30, 110), 0)
    assert.equal(distanceTo(r, 30, 129), 9)
    assert.equal(distanceTo(r, 53, 124), 5)
  })
})

describe('the page under it (3054)', () => {
  it('keys, pastes and input never reach the editor, the pen or a table while it is covered', () => {
    const { window } = new JSDOM(
      `<input id="side"><div id="pane"><header><textarea id="title"></textarea></header><div class="bn-editor" contenteditable="true" tabindex="0"><p>글</p></div><div id="over"><span class="nd-recall-cell" tabindex="0">답</span></div></div>`,
    )
    const doc = window.document
    const $ = (s) => doc.querySelector(s)
    const got = []
    for (const t of ['keydown', 'beforeinput', 'paste', 'cut', 'drop']) {
      $('.bn-editor').addEventListener(t, (e) => got.push(`editor ${e.type}`)) // ProseMirror
      window.addEventListener(t, (e) => got.push(`window ${e.key ?? e.type}`)) // the pen's undo, a table's paste
    }
    const key = (el, k, more = {}) => el.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }))
    const other = (el, t) => el.dispatchEvent(new window.Event(t, { bubbles: true, cancelable: true }))
    $('.bn-editor').focus()
    const release = guardUnder($('#pane'), () => $('#over'))
    assert.notEqual(doc.activeElement, $('.bn-editor'))
    for (const el of [$('.bn-editor'), $('.bn-editor p'), $('#title'), doc.body, $('.nd-recall-cell')]) {
      for (const k of ['Backspace', 'Delete']) assert.equal(key(el, k), false, `${el.id || el.className || el.tagName} ${k}`)
      for (const k of ['z', 'y', 'x', 'v', 'Z']) for (const mod of [{ metaKey: true }, { ctrlKey: true }]) assert.equal(key(el, k, mod), false)
      for (const t of ['paste', 'cut', 'drop']) assert.equal(other(el, t), false)
    }
    for (const el of [$('.bn-editor'), $('#title')]) {
      assert.equal(key(el, 'a'), false)
      assert.equal(other(el, 'beforeinput'), false)
    }
    assert.deepEqual(got, [])
    // its own keys, and the app around the page
    key($('.nd-recall-cell'), 'ArrowRight')
    key($('.nd-recall-cell'), 'c', { metaKey: true })
    key($('#side'), 'Backspace')
    other($('#side'), 'paste')
    assert.deepEqual(got.splice(0), ['window ArrowRight', 'window c', 'window Backspace', 'window paste'])
    release()
    key($('.bn-editor'), 'Backspace')
    assert.deepEqual(got, ['editor keydown', 'window Backspace'])
  })

  it('commands of the page and the text are held back meanwhile, whoever asks', () => {
    let ran = 0
    const off = bindCommand('ink.undo', { run: () => void ran++ })
    const release = holdCommands((id) => id.startsWith('ink.'))
    assert.equal(isAvailable('ink.undo'), false)
    assert.equal(runCommand('ink.undo'), false)
    release()
    assert.equal(runCommand('ink.undo'), true)
    assert.equal(ran, 1)
    off()
  })

  it('a live block that waits says its name instead of standing empty; a drawn one is copied as it is', () => {
    const chart = (inner, title = '') => block('chart', `<div data-chart-block><figure>${title && `<figcaption>${title}</figcaption>`}<button>차트 편집</button><div>${inner}</div></figure></div>`)
    const view = (body) => block('pageEmbed', `<div data-dbview-block><span>작업 목록</span><button data-print-hide>열기</button><div class="nd-dbview-body">${body}</div></div>`)
    const wait = '<div aria-busy="true" style="height:300px"></div>'
    const el = editor(chart(wait, '상태별'), chart(wait), view('<span class="animate-spin"></span>'), view('<table><tr><td>행</td></tr></table>'), p('글'))
    const live = [...liveBlocks(el, 'data-id').values()]
    assert.equal(live.length, 4)
    assert.deepEqual(live.map(isWaiting), [true, true, true, false])
    const copies = live.map((c) => copyLive(c, '차트'))
    assert.deepEqual(copies.map((c) => c.textContent), ['상태별', '차트', '작업 목록', '작업 목록행'])
    assert.ok(copies.every((c) => !isWaiting(c) && !c.querySelector('button')))
    // it arrives: the copy takes it, and the box that scrolls stays the same element
    const box = copies[3].querySelector('.nd-dbview-body')
    live[3].querySelector('td').textContent = '새 행'
    replaceLive(copies[3], copyLive(live[3], ''))
    assert.equal(copies[3].textContent, '작업 목록새 행')
    assert.equal(copies[3].querySelector('.nd-dbview-body'), box)
  })

  it('a copied drawing uses its own clips and gradients: those of the hidden one draw nothing', () => {
    const el = editor(block('chart', '<svg role="img" aria-labelledby="t"><title id="t">표</title><clipPath id="c:1"><rect/></clipPath><g clip-path="url(#c:1)"><path fill="url(#none)"/></g><use href="#c:1"/></svg>'))
    const svg = copyLive([...liveBlocks(el, 'data-id').values()][0], '').querySelector('svg')
    assert.equal(svg.querySelector('clipPath').id, 'rc-c:1')
    assert.equal(svg.querySelector('g').getAttribute('clip-path'), 'url(#rc-c:1)')
    assert.equal(svg.querySelector('use').getAttribute('href'), '#rc-c:1')
    assert.equal(svg.querySelector('path').getAttribute('fill'), 'url(#none)')
    assert.equal(el.querySelector('clipPath').id, 'c:1')
  })
})
