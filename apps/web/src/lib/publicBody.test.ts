// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Toggles, code and files of a public page (docs/adr/2804-*), on the server's real HTML after the sanitizer.
// Uses the jsdom that @blocknote/server-util already ships (no new dependency).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { readCode } from './codeTokens'
import { codeLanguage, colorCodeIn, foldTogglesIn, linkFilesIn } from './publicBody'
import { sanitizeHtml } from './sanitizeHtml'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const O = 'https://notes.example.org'
const parse = (html: string) => new JSDOM(html).window.document

// as the server writes them (blocksToFullHTML)
const block = (id: string, content: string, children = '') =>
  `<div class="bn-block-outer" data-node-type="blockOuter" data-id="${id}"><div class="bn-block" data-node-type="blockContainer" data-id="${id}">${content}${children ? `<div class="bn-block-group" data-node-type="blockGroup">${children}</div>` : ''}</div></div>`
const para = (id: string, text: string) => block(id, `<div class="bn-block-content" data-content-type="paragraph"><p class="bn-inline-content">${text}</p></div>`)
const toggle = (id: string, title: string, children = '') =>
  block(id, `<div class="bn-block-content" data-content-type="toggleListItem"><div><div class="bn-toggle-wrapper" data-show-children="true"><button class="bn-toggle-button" type="button"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -960 960 960"><path d="M320-200v-560l440 280-440 280Z"></path></svg></button><p class="bn-inline-content">${title}</p></div></div></div>`, children)
const code = (lang: string, text: string) => `<div class="bn-block-content" data-content-type="codeBlock"${lang ? ` data-language="${lang}"` : ''}><pre><code class="bn-inline-content">${text}</code></pre></div>`
const file = (url: string, name = 'a.pdf') =>
  `<div class="bn-block-content" data-content-type="file" data-name="${name}"${url ? ` data-url="${url}"` : ''} data-file-block=""><div class="bn-file-block-content-wrapper"><div class="bn-file-name-with-icon"><div class="bn-file-icon"></div><p class="bn-file-name">${name}</p></div></div></div>`

function body(html: string): HTMLElement {
  const win = new JSDOM('<!doctype html><body><div id="b"></div></body>').window
  const el = win.document.getElementById('b')
  el.innerHTML = sanitizeHtml(html, { origin: O, parse })
  return el
}
const click = (el: Element) => el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true }))

describe('toggles of a public page', () => {
  it('start closed; the arrow and the title open and close them, each on its own', () => {
    const b = body(toggle('t1', 'Questions', para('p1', 'one') + toggle('t2', 'More', para('p2', 'two'))) + toggle('t3', 'Empty'))
    const open = new Set<string>()
    foldTogglesIn(b, open)
    const [q, m, e] = b.querySelectorAll('.bn-toggle-button')
    const group = (btn: Element) => btn.closest('.bn-block').querySelector(':scope > .bn-block-group')
    assert.equal(q.getAttribute('aria-expanded'), 'false')
    assert.equal(q.getAttribute('aria-label'), 'Questions')
    assert.ok(group(q).hasAttribute('hidden') && group(m).hasAttribute('hidden'))
    click(q)
    assert.equal(q.getAttribute('aria-expanded'), 'true')
    assert.ok(!group(q).hasAttribute('hidden') && group(m).hasAttribute('hidden'))
    click(b.querySelectorAll('.bn-toggle-wrapper > p')[1])
    assert.ok(!group(m).hasAttribute('hidden'))
    assert.deepEqual([...open], ['t1', 't2'])
    click(q)
    assert.ok(group(q).hasAttribute('hidden'))
    assert.deepEqual([...open], ['t2'])
    assert.equal(e.disabled, true)
    assert.equal(e.hasAttribute('aria-expanded'), false)
  })

  it('new HTML of the page keeps what is open, and the old listeners are gone', () => {
    const html = toggle('t1', 'Questions', para('p1', 'one'))
    const open = new Set<string>()
    const a = body(html)
    const off = foldTogglesIn(a, open)
    click(a.querySelector('.bn-toggle-button'))
    off()
    click(a.querySelector('.bn-toggle-button'))
    assert.deepEqual([...open], ['t1'])
    const b = body(html)
    foldTogglesIn(b, open)
    assert.equal(b.querySelector('.bn-toggle-button').getAttribute('aria-expanded'), 'true')
  })

  it('a link in a title is followed, not taken for a click on the toggle', () => {
    const b = body(toggle('t1', 'See <a href="https://example.com/">this</a>', para('p1', 'one')))
    foldTogglesIn(b, new Set())
    click(b.querySelector('a'))
    assert.equal(b.querySelector('.bn-toggle-button').getAttribute('aria-expanded'), 'false')
  })

  it("find-in-page opens the toggle that holds the match (where the browser has hidden='until-found')", () => {
    const b = body(toggle('t1', 'Questions', para('p1', 'one')))
    b.onbeforematch = null
    foldTogglesIn(b, new Set())
    const group = b.querySelector('.bn-block-group')
    assert.equal(group.getAttribute('hidden'), 'until-found')
    group.dispatchEvent(new (b.ownerDocument.defaultView.Event)('beforematch', { bubbles: true }))
    assert.equal(group.hasAttribute('hidden'), false)
  })
})

describe('attached files of a public page', () => {
  const link = (url: string, name?: string) => {
    const b = body(file(url, name))
    linkFilesIn(b, O)
    linkFilesIn(b, O) // twice does no harm
    assert.equal(b.querySelectorAll('.bn-file-name').length, 1)
    return b.querySelector('a')
  }
  it("a file of the page downloads through the link's own address", () => {
    const a = link('/api/public/tok/f/065a38c1-9a28-4195-ad6f-b1cdb065a61a', '회의록.pdf')
    assert.equal(a.getAttribute('href'), '/api/public/tok/f/065a38c1-9a28-4195-ad6f-b1cdb065a61a')
    assert.equal(a.getAttribute('download'), '회의록.pdf')
    assert.equal(a.textContent, '회의록.pdf')
    assert.equal(a.target, '')
  })
  it('a file elsewhere opens in a new tab without a trace of this page', () => {
    const a = link('https://example.com/a.zip')
    assert.equal(a.target, '_blank')
    assert.equal(a.rel, 'noopener noreferrer nofollow')
    assert.equal(a.hasAttribute('download'), false)
  })
  it('no link for an address that is unsafe, missing, or needs an account', () => {
    for (const url of ['', 'javascript:alert(1)', 'data:text/html,x', '//evil.example/x', '/files/065a38c1-9a28-4195-ad6f-b1cdb065a61a', '/w/a/p/b', 'mailto:a@b.c']) {
      assert.equal(link(url), null, url)
    }
  })
})

describe('code of a public page', () => {
  it('names languages as the editor does', () => {
    assert.deepEqual(codeLanguage('typescript'), { id: 'typescript', name: 'TypeScript' })
    assert.deepEqual(codeLanguage('ts'), { id: 'typescript', name: 'TypeScript' })
    assert.deepEqual(codeLanguage('brainfuck'), { id: null, name: 'brainfuck' })
    assert.equal(codeLanguage('text'), null)
    assert.equal(codeLanguage('constructor')?.id, null)
  })

  it('shows the name and colors the same text; plain text and diagrams stay as they are', async () => {
    const b = body(code('ts', 'const a = 1\nlet b') + code('', 'plain') + code('mermaid', 'graph TD') + code('nope', 'x &lt;b&gt;'))
    const asked: string[] = []
    const loaded: string[] = []
    const h = {
      getLoadedLanguages: () => loaded,
      loadLanguage: async (l: string) => void loaded.push(l),
      codeToTokens: (text: string, o: { lang: string }) => {
        asked.push(o.lang)
        let offset = 0
        return { tokens: text.split('\n').map((l) => [{ content: l, offset: (offset += l.length + 1) - l.length - 1, htmlStyle: { '--shiki-light': '#111111', '--shiki-dark': '#eeeeee', position: 'fixed' } }]) }
      },
    }
    colorCodeIn(b, { color: async (text, lang) => readCode(h, text, lang) })
    await new Promise((r) => setTimeout(r, 30))
    assert.deepEqual([...b.querySelectorAll('.nd-public-code-lang')].map((e) => e.textContent), ['TypeScript', 'nope'])
    assert.deepEqual(asked, ['typescript'])
    const first = b.querySelector('code')
    assert.equal(first.textContent, 'const a = 1\nlet b')
    const span = first.querySelector('span.shiki')
    assert.equal(span.style.getPropertyValue('--shiki-dark'), '#eeeeee')
    assert.equal(span.style.position, '', 'colors only')
    assert.equal(b.querySelectorAll('code')[3].innerHTML, 'x &lt;b&gt;')
  })

  it('a block without colors stays as it is, and the next one still gets its own', async () => {
    const b = body(code('ts', 'a') + code('css', 'b') + code('python', 'c'))
    const asked: string[] = []
    const answer = { css: 'slow', python: null, typescript: { runs: Uint32Array.of(0, 1, 0), styles: ['--shiki-light:#111111'] } }
    colorCodeIn(b, { color: async (_text, lang) => (asked.push(lang), answer[lang]) })
    for (let i = 0; i < 100 && asked.length < 3; i++) await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(asked, ['typescript', 'css', 'python'])
    assert.deepEqual([...b.querySelectorAll('code')].map((c) => !!c.querySelector('.shiki')), [true, false, false])
    assert.deepEqual([...b.querySelectorAll('code')].map((c) => c.textContent), ['a', 'b', 'c'])
  })

  it('a page without such code never asks for the highlighter, and without colors the code stays', async () => {
    let asked = 0
    const load = { color: async () => (asked++, null) }
    colorCodeIn(body(para('p', 'x') + code('', 'plain') + code('nope', 'y')), load)
    assert.equal(asked, 0)
    const b = body(code('python', 'print(1)'))
    colorCodeIn(b, load)
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(asked, 1)
    assert.equal(b.querySelector('code').textContent, 'print(1)')
  })
})
