// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// A page of the sidebar dropped on the body of a document (AppDnd): where its link goes, in a real editor.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="preview"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DOMParser', 'MutationObserver', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Event', 'KeyboardEvent', 'Window']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.scrollIntoView = () => {}
window.Range.prototype.getClientRects = () => []
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
globalThis.addEventListener ??= window.addEventListener.bind(window)
globalThis.removeEventListener ??= window.removeEventListener.bind(window)

const { BlockNoteEditor } = await import('@blocknote/core')
const { dropPageLink } = await import('./dropPageLink')

const page = { href: '/w/a/p/b', title: 'Plan' }
const editors = []
afterEach(() => editors.splice(0).forEach((e) => e._tiptapEditor.destroy()))

/** An editor with these blocks; the drop finds the preview of the drag first, as in a browser, then what is under it. */
function open(blocks) {
  const editor = BlockNoteEditor.create()
  const root = window.document.createElement('div')
  window.document.body.append(root)
  editor.mount(root)
  editors.push(editor)
  editor.replaceBlocks(editor.document, blocks)
  editor.prosemirrorView.posAtCoords = () => null
  return {
    editor,
    dropOn: (find) => {
      const under = [window.document.getElementById('preview'), find(editor.domElement)].filter(Boolean)
      window.document.elementsFromPoint = () => under
      window.document.elementFromPoint = () => under[0]
      dropPageLink(editor, page, { x: 5, y: 5 })
    },
  }
}
const inline = (c) => c.map((i) => (i.type === 'link' ? `[${i.content[0].text}](${i.href})` : i.text)).join('')
const lines = (editor) =>
  editor.document.map((b) => (b.type === 'table' ? b.content.rows.map((r) => r.cells.map((c) => inline(c.content)).join(' | ')).join(' / ') : Array.isArray(b.content) ? `${b.type}: ${inline(b.content)}` : b.type))
const block = (editor, i) => () => editor.domElement.querySelector(`[data-id="${editor.document[i].id}"]`)
const LINK = '[Plan](/w/a/p/b) '
const last = { type: 'paragraph', content: 'end' }

describe('a page dropped on the body', () => {
  it('its link goes to the block under the pointer, not to the end of the page', () => {
    const { editor, dropOn } = open([{ type: 'paragraph', content: 'one' }, { type: 'heading', content: 'two' }, last])
    dropOn(block(editor, 0))
    dropOn(block(editor, 1))
    assert.deepEqual(lines(editor), [`paragraph: one${LINK}`, `heading: two${LINK}`, 'paragraph: end'])
  })

  it('below the text it goes to the last block', () => {
    const { editor, dropOn } = open([{ type: 'paragraph', content: 'one' }, last])
    dropOn(() => null)
    assert.deepEqual(lines(editor), ['paragraph: one', `paragraph: end${LINK}`])
  })

  it('a picture, a line or code is kept: the link gets a line of its own below', () => {
    const { editor, dropOn } = open([{ type: 'image', props: { url: '/files/x' } }, { type: 'divider' }, { type: 'codeBlock', content: 'x = 1' }, last])
    for (const i of [2, 1, 0]) dropOn(block(editor, i))
    assert.deepEqual(lines(editor), ['image', `paragraph: ${LINK}`, 'divider', `paragraph: ${LINK}`, 'codeBlock: x = 1', `paragraph: ${LINK}`, 'paragraph: end'])
    const only = open([{ type: 'image', props: { url: '/files/x' } }])
    const more = only.editor.document.slice(1)
    if (more.length) only.editor.removeBlocks(more)
    only.dropOn(() => null)
    assert.equal(lines(only.editor)[0], 'image', 'also when it is the last block')
  })

  it('in a table it goes to the cell under the pointer', () => {
    const { editor, dropOn } = open([{ type: 'table', content: { type: 'tableContent', rows: [{ cells: ['a', 'b'] }, { cells: ['c', 'd'] }] } }, last])
    dropOn((dom) => [...dom.querySelectorAll('td, th')].find((c) => c.textContent === 'b'))
    assert.deepEqual(lines(editor), [`a | b${LINK} / c | d`, 'paragraph: end'])
  })

  it('a block drawn inside another one (a page shown in the page) is not a place of this page', () => {
    const { editor, dropOn } = open([{ type: 'image', props: { url: '/files/x' } }, last])
    dropOn((dom) => {
      const inner = window.document.createElement('div')
      inner.innerHTML = '<div class="bn-editor"><div data-id="other">text</div></div>'
      dom.querySelector(`[data-id="${editor.document[0].id}"]`).append(inner)
      return inner.querySelector('[data-id]')
    })
    assert.deepEqual(lines(editor), ['image', `paragraph: ${LINK}`, 'paragraph: end'])
  })
})
