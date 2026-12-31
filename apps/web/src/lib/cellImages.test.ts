// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Pictures in table cells (docs/adr/2953-*): which pastes are pictures, and the way into the cell in a real
// editor over a shared document: upload, somebody else typing meanwhile, undo, delete, failure.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as Y from 'yjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'DOMParser', 'MutationObserver', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Event', 'KeyboardEvent', 'Window']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.scrollIntoView = () => {}
window.document.elementFromPoint = () => null
window.Range.prototype.getClientRects = () => []
window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 })
globalThis.addEventListener ??= window.addEventListener.bind(window)
globalThis.removeEventListener ??= window.removeEventListener.bind(window)

const { BlockNoteEditor, BlockNoteSchema, defaultInlineContentSpecs } = await import('@blocknote/core')
const { inlineImageSpec } = await import('../components/blocks/InlineImage')
const { addPicturesToCell, caretInCell, cellImages, onlyImages, pastePicturesInCell, picturesToPaste } = await import('./cellImages')
const { getToasts } = await import('./toast')

const URL1 = '/files/00000000-0000-4000-8000-000000000001'
const file = (name, type = 'image/png') => ({ name, type, size: 10 })
const parse = (html) => new window.DOMParser().parseFromString(html, 'text/html')
const clipboard = (data, files = []) => ({ types: [...Object.keys(data), ...(files.length ? ['Files'] : [])], files, getData: (t) => data[t] ?? '' })

describe('what a paste into a cell is', () => {
  const kind = (data, files) => picturesToPaste(clipboard(data, files), parse)
  it('image files are pictures; any other file keeps its way', () => {
    assert.deepEqual(kind({}, [file('a.png')]), { files: [file('a.png')] })
    assert.equal(kind({}, [file('a.pdf', 'application/pdf')]), null)
    assert.equal(kind({}, [file('a.png'), file('b.txt', 'text/plain')]), null)
    assert.equal(kind({ 'text/plain': 'hi' }), null)
    assert.equal(onlyImages([]), null)
  })
  it('a copied range or text that brings a picture of itself is text', () => {
    assert.equal(kind({ 'text/plain': 'a\tb', 'text/html': '<table><tr><td>a</td></tr></table>' }, [file('image.png')]), null)
    assert.equal(kind({ 'text/html': '<p>words</p>' }, [file('image.png')]), null)
  })
  it('"Copy image" of a browser and files of a file manager are pictures', () => {
    assert.ok(kind({ 'text/html': '<meta charset="utf-8"><img src="https://e.com/a.png">' }, [file('image.png')])?.files)
    assert.ok(kind({ 'text/plain': 'a.png\nb.png' }, [file('a.png'), file('b.png')])?.files)
  })
  it('image blocks copied in Inkling give their address; with text around them they stay blocks', () => {
    const block = (url) => `<div data-content-type="image" data-url="${url}" data-name="a.png"><img src="${url}"></div>`
    assert.deepEqual(kind({ 'blocknote/html': block(URL1) }), { pictures: [{ url: URL1, name: 'a.png' }] })
    assert.equal(kind({ 'blocknote/html': `${block(URL1)}<div data-content-type="paragraph">x</div>` }), null)
    assert.equal(kind({ 'blocknote/html': block('javascript:alert(1)') }), null)
  })
})

describe('in the editor', () => {
  const schema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, inlineImage: inlineImageSpec } })
  const editors = []
  afterEach(() => editors.splice(0).forEach((e) => e._tiptapEditor.destroy()))

  /** An editor with a table `a | b`, bound to a shared document. */
  function open(uploadFile) {
    const doc = new Y.Doc()
    const editor = BlockNoteEditor.create({
      schema,
      collaboration: { fragment: doc.getXmlFragment('document'), user: { name: 'A', color: '#000' }, provider: undefined },
      uploadFile,
      extensions: [cellImages()],
    })
    const root = window.document.createElement('div')
    window.document.body.append(root)
    editor.mount(root)
    editors.push(editor)
    editor.replaceBlocks(editor.document, [{ type: 'table', content: { type: 'tableContent', rows: [{ cells: ['a', 'b'] }] } }, { type: 'paragraph', content: 'below' }])
    editor._tiptapEditor.commands.setTextSelection(at(editor, 'a') + 1)
    return { doc, editor }
  }
  const at = (editor, text) => {
    let found = -1
    editor.prosemirrorState.doc.descendants((n, pos) => void (n.isText && n.text.includes(text) && (found = pos)))
    return found
  }
  const cells = (editor) => editor.document[0].content.rows[0].cells.map((c) => c.content.map((i) => (i.type === 'text' ? i.text : `<${i.props.name} ${i.props.url}>`)).join(''))
  const undo = (editor) => editor.undo()

  it('the picture lands where the caret was, although somebody else typed before it meanwhile', async () => {
    let finish
    const { doc, editor } = open(() => new Promise((r) => (finish = r)))
    assert.equal(caretInCell(editor), at(editor, 'a') + 1)
    const done = addPicturesToCell(editor, caretInCell(editor), [file('p.png')])
    await new Promise((r) => setTimeout(r, 0))
    assert.match(window.document.querySelector('.nd-cell-upload').textContent, /p\.png/)
    assert.deepEqual(cells(editor), ['a', 'b'], 'nothing in the document yet')
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    const text = (n) => (n instanceof Y.XmlText ? (n.toString() === 'a' ? n : null) : n.toArray().map(text).find(Boolean))
    text(other.getXmlFragment('document')).insert(0, 'typed ')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), 'remote')
    assert.deepEqual(cells(editor), ['typed a', 'b'])
    finish(URL1)
    await done
    assert.deepEqual(cells(editor), [`typed a<p.png ${URL1}>`, 'b'])
    assert.equal(window.document.querySelector('.nd-cell-upload'), null)
    assert.match(doc.getXmlFragment('document').toString(), /<inlineimage[^>]*p\.png/i)
    const img = editor.domElement.querySelector('td .nd-inline-image img, th .nd-inline-image img')
    assert.equal(img.getAttribute('src'), URL1)
    undo(editor)
    assert.deepEqual(cells(editor), ['typed a', 'b'])
    editor.redo()
    assert.deepEqual(cells(editor), [`typed a<p.png ${URL1}>`, 'b'])
  })

  it('several files keep their order, Backspace behind a picture deletes it, an empty cell works too', async () => {
    let n = 0
    const { editor } = open(async () => `/files/00000000-0000-4000-8000-00000000000${++n}`)
    editor._tiptapEditor.commands.deleteRange({ from: at(editor, 'a'), to: at(editor, 'a') + 1 })
    await addPicturesToCell(editor, caretInCell(editor), [file('1.png'), file('2.png')])
    assert.match(cells(editor)[0], /^<1\.png .*><2\.png .*>$/)
    let end = 0
    editor.prosemirrorState.doc.descendants((node, pos) => void (node.type.name === 'inlineImage' && (end = pos + 1)))
    editor._tiptapEditor.commands.setTextSelection(end)
    const key = new window.KeyboardEvent('keydown', { key: 'Backspace', keyCode: 8, bubbles: true, cancelable: true })
    editor.prosemirrorView.dom.dispatchEvent(key)
    assert.match(cells(editor)[0], /^<1\.png .*>$/)
  })

  it('a failed upload leaves the cell alone and offers to try again', async () => {
    let fail = true
    const { editor } = open(async () => {
      if (fail) throw new Error('413')
      return URL1
    })
    await addPicturesToCell(editor, caretInCell(editor), [file('p.png')])
    assert.deepEqual(cells(editor), ['a', 'b'])
    const said = getToasts().at(-1)
    assert.match(said.message, /p\.png/)
    fail = false
    said.onAction()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(cells(editor), [`a<p.png ${URL1}>`, 'b'])
  })

  it('a cell deleted meanwhile takes no picture, and neither does the rest of the page', async () => {
    let finish
    const { editor } = open(() => new Promise((r) => (finish = r)))
    const done = addPicturesToCell(editor, caretInCell(editor), [file('p.png')])
    await new Promise((r) => setTimeout(r, 0))
    editor.removeBlocks([editor.document[0].id])
    finish(URL1)
    await done
    assert.doesNotMatch(JSON.stringify(editor.document), /inlineImage/)
  })

  it('the paste step takes pictures in a cell only', () => {
    const { editor } = open(async () => URL1)
    let stopped = 0
    const event = { clipboardData: clipboard({ 'blocknote/html': `<div data-content-type="image" data-url="${URL1}" data-name="c.png"></div>` }), preventDefault: () => stopped++ }
    assert.equal(pastePicturesInCell(event, editor), true)
    assert.deepEqual(cells(editor), [`a<c.png ${URL1}>`, 'b'])
    editor._tiptapEditor.commands.setTextSelection(at(editor, 'below') + 1)
    assert.equal(caretInCell(editor), null)
    assert.equal(pastePicturesInCell(event, editor), false)
    assert.equal(stopped, 1)
  })

  it('files dropped on a cell go into that cell; on the text below they are BlockNote’s', async () => {
    const { editor } = open(async () => URL1)
    editor.prosemirrorView.posAtCoords = () => null
    const drop = (target, files) => {
      const e = new window.Event('drop', { bubbles: true, cancelable: true })
      Object.defineProperty(e, 'dataTransfer', { value: { files, types: ['Files'], items: [] } })
      let seen = false
      const root = editor.prosemirrorView.dom.parentElement
      root.addEventListener('drop', () => (seen = true), { once: true })
      target.dispatchEvent(e)
      return { seen, prevented: e.defaultPrevented }
    }
    const second = editor.domElement.querySelectorAll('td, th')[1]
    assert.deepEqual(drop(second, [file('d.png')]), { seen: false, prevented: true })
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(cells(editor), ['a', `b<d.png ${URL1}>`])
    assert.equal(drop(second, [file('d.pdf', 'application/pdf')]).seen, true)
    assert.equal(drop([...editor.domElement.querySelectorAll('p')].find((p) => p.textContent === 'below'), [file('d.png')]).seen, true)
    assert.deepEqual(cells(editor), ['a', `b<d.png ${URL1}>`])
  })
})
