// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// While a dialog is open, keys, the clipboard and undo aimed at the page under it go nowhere (docs/adr/2946-*).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { above, guardKeys } from './keyGuard'

class FakeNode {
  static DOCUMENT_POSITION_FOLLOWING = 4
  parentNode = null
  kids = []
  focused = 0
  constructor(...kids) {
    for (const k of kids) this.add(k)
  }
  add(k) {
    k.parentNode = this
    this.kids.push(k)
    return k
  }
  contains(n) {
    for (let at = n; at; at = at.parentNode) if (at === this) return true
    return false
  }
  compareDocumentPosition(n) {
    const all = this.parentNode.kids
    return all.indexOf(n) > all.indexOf(this) ? 4 : 2
  }
  closest() {
    return null
  }
  focus() {
    this.focused++
  }
}

const had = { window: globalThis.window, document: globalThis.document, Node: globalThis.Node }
let body, page, field, box, input, backdrop, release

beforeEach(() => {
  field = new FakeNode()
  page = new FakeNode(field)
  input = new FakeNode()
  box = new FakeNode(input)
  backdrop = new FakeNode(box)
  body = new FakeNode(page, backdrop)
  globalThis.Node = FakeNode
  globalThis.document = { body }
  globalThis.window = new EventTarget()
})
afterEach(() => {
  release?.()
  release = undefined
  Object.assign(globalThis, had)
})

const send = (type, target, init = {}) => {
  const e = new Event(type, { cancelable: true, bubbles: true })
  Object.defineProperty(e, 'target', { value: target })
  Object.assign(e, { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, keyCode: 0, code: '', stopped: false }, init)
  e.stopPropagation = () => (e.stopped = true)
  window.dispatchEvent(e)
  return e
}

describe('guardKeys', () => {
  it('a key for the page goes nowhere and the dialog gets the focus', () => {
    release = guardKeys(box, () => true)
    for (const target of [body, field]) {
      const before = box.focused
      for (const key of ['Delete', 'Backspace', 'x', 'Enter', ' ']) {
        const e = send('keydown', target, { key })
        assert.deepEqual([e.stopped, e.defaultPrevented], [true, true], key)
      }
      assert.equal(box.focused, before + 5)
    }
    const undo = send('keydown', body, { key: 'z', metaKey: true })
    assert.equal(undo.stopped, true)
  })

  it('Tab still moves, from the dialog', () => {
    release = guardKeys(box, () => true)
    const e = send('keydown', body, { key: 'Tab' })
    assert.deepEqual([e.stopped, e.defaultPrevented, box.focused], [true, false, 1])
  })

  it('paste, cut and the undo of another field do not reach the page', () => {
    release = guardKeys(box, () => true)
    for (const type of ['paste', 'cut', 'beforeinput']) {
      const e = send(type, type === 'beforeinput' ? field : body)
      assert.deepEqual([e.stopped, e.defaultPrevented], [true, true], type)
    }
  })

  it('what is in the dialog, or drawn over it, keeps its keys', () => {
    const popup = body.add(new FakeNode())
    release = guardKeys(box, () => true)
    for (const target of [input, box, popup])
      for (const type of ['keydown', 'paste', 'beforeinput']) {
        const e = send(type, target, { key: 'x' })
        assert.deepEqual([e.stopped, e.defaultPrevented], [false, false], type)
      }
  })

  it('Escape closes, unless the dialog listens itself; under another dialog nothing happens', () => {
    let closed = 0
    let top = true
    release = guardKeys(box, () => top, () => closed++)
    send('keydown', body, { key: 'Escape' })
    assert.equal(closed, 1)
    top = false
    assert.equal(send('keydown', body, { key: 'Escape' }).stopped, false)
    assert.equal(closed, 1)
    release()
    release = guardKeys(box, () => true)
    assert.equal(send('keydown', body, { key: 'Escape' }).stopped, false)
  })
})

it('above: later on the body only', () => {
  const popup = body.add(new FakeNode(new FakeNode()))
  assert.equal(above(box, popup.kids[0]), true)
  assert.equal(above(box, field), false)
  assert.equal(above(box, input), false)
  assert.equal(above(box, body), false)
})

it('every dialog keeps the keys from the page under it', () => {
  // these cover the whole screen and take every key themselves; the table only looks for one
  const own = /(Presentation|ImageViewer|PdfPreview|IntroOverlay|TableView|SearchWindow)\.tsx$/
  const src = fileURLToPath(new URL('..', import.meta.url))
  const files = readdirSync(src, { recursive: true }).filter((f) => f.endsWith('.tsx') && !own.test(f))
  const dialogs = files.filter((f) => /aria-modal="true"/.test(readFileSync(join(src, f), 'utf8')))
  assert.ok(dialogs.length >= 7, String(dialogs))
  for (const f of dialogs)
    assert.match(readFileSync(join(src, f), 'utf8'), /useDialogFocus\(|guardKeys\(|useDismiss\([^)]*, false\)/, f)
})
