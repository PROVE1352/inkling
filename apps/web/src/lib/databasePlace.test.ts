// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// While someone works in a database inside a page nothing reaches the text around it (docs/adr/2833-*). What a browser
// does by itself is in scripts/database-keys/run.mjs; here are the decisions.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
globalThis.requestAnimationFrame ??= window.requestAnimationFrame.bind(window)
const { bindDatabaseUndo, bindTextUndo, databaseOf, leaveDatabase, watchDatabasePlace, workedIn } = await import('./databasePlace')
const { document } = window
watchDatabasePlace(window)
after(() => window.close())

const $ = (sel) => document.querySelector(sel)
const fire = (el, type, init = {}, Ctor = window.KeyboardEvent) => {
  const e = new Ctor(type, { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(e)
  return e
}
const key = (el, k, init) => fire(el, 'keydown', { key: k, ...init })
const press = (el) => fire(el, 'mousedown', {}, window.MouseEvent)
const input = (el, value, inputType = 'insertText') => {
  fire(el, 'beforeinput', { inputType }, window.InputEvent)
  el.value = value
  fire(el, 'input', { inputType }, window.InputEvent)
}
const tick = () => new Promise((r) => setTimeout(r, 5))
let reached = []

beforeEach(async () => {
  leaveDatabase()
  document.body.innerHTML = `
    <button id="menu">Menu</button>
    <div class="nd-doc-head"><textarea id="title"></textarea></div>
    <div id="text" contenteditable="true" tabindex="0"><p id="p">Words</p>
      <div data-dbview-block contenteditable="false"><p id="name">Tasks</p>
        <div data-own-keys><div data-cell="0:0" tabindex="0" id="a">One</div><div data-cell="0:1" tabindex="-1" id="b">Two <input id="field" value="old"></div></div></div>
    </div>`
  reached = []
  for (const t of ['keydown', 'beforeinput', 'paste', 'cut']) $('#text').addEventListener(t, (e) => !databaseOf(e.target) && reached.push(e.type))
})

describe('where the person works', () => {
  it('a press in a table drops the selected text of the page and takes the focus out of it', async () => {
    $('#text').focus()
    document.getSelection().selectAllChildren($('#p'))
    press($('#b'))
    assert.equal(document.getSelection().rangeCount, 0)
    await tick()
    assert.equal(document.activeElement, $('#b'))
  })
  it('a press in the table that leaves the focus in the text puts it where the press was', async () => {
    $('#text').focus()
    press($('#b'))
    $('#text').blur()
    $('#text').focus() // what a browser does by itself after a press on something that takes no focus
    assert.equal(document.activeElement, $('#b'))
    await tick()
  })
  it('a press in the text is a move, and what the table still does afterwards does not take the person back', async () => {
    for (const late of [() => $('#b').focus(), () => workedIn($('#a')), () => (workedIn($('#a')), $('#field').focus())]) {
      press($('#b'))
      await tick()
      $('#field').focus()
      press($('#p'))
      $('#text').focus()
      late()
      assert.equal(document.activeElement, $('#text'))
      await tick()
      reached = []
      assert.ok(!key($('#text'), 'Backspace').defaultPrevented)
      assert.ok(!fire($('#p'), 'beforeinput', { inputType: 'insertText' }, window.InputEvent).defaultPrevented)
      assert.deepEqual(reached, ['keydown', 'beforeinput'])
    }
    await new Promise((r) => setTimeout(r, 300)) // the later look of a write
    assert.equal(document.activeElement, $('#text'))
  })
  it('the focus on the list of the table left, before the browser gives it to the text, does not count', () => {
    press($('#b'))
    press($('#p'))
    $('#b').focus()
    $('#text').focus()
    assert.equal(document.activeElement, $('#text'))
    assert.ok(!key($('#text'), 'q').defaultPrevented)
  })
  it('the focus in the text without a press (a screen reader, find) is being in the text', async () => {
    press($('#b'))
    await tick()
    $('#text').focus()
    assert.equal(document.activeElement, $('#text'))
    assert.ok(!key($('#text'), 'q').defaultPrevented)
    // and a key moves back at once: Tab into the table just left
    press($('#p'))
    key($('#text'), 'Tab')
    $('#b').focus()
    assert.equal(document.activeElement, $('#b'))
  })
  it('text is not changed while the focus is elsewhere', () => {
    press($('#b'))
    $('#b').focus()
    for (const e of [fire($('#p'), 'beforeinput', { inputType: 'insertText' }, window.InputEvent), fire($('#p'), 'beforeinput', { inputType: 'historyUndo' }, window.InputEvent), fire($('#p'), 'paste', {}, window.Event), fire($('#p'), 'cut', {}, window.Event)]) assert.ok(e.defaultPrevented, e.type)
    assert.deepEqual(reached, [])
  })
  it("with the focus on nothing (a row deleted, a card moved), undo is the table's and the focus comes back", async () => {
    const steps = []
    bindDatabaseUndo($('[data-own-keys]'), (d) => steps.push(d))
    $('#b').focus()
    document.activeElement.blur()
    assert.ok(key(document.body, 'z', { metaKey: true }).defaultPrevented)
    assert.equal(document.activeElement, $('#b'))
    document.activeElement.blur()
    key(document.body, 'z', { ctrlKey: true, shiftKey: true })
    assert.deepEqual(steps, ['undo', 'redo'])
    document.activeElement.blur()
    workedIn($('#a'))
    await tick()
    assert.equal(document.activeElement, $('#b'))
  })
  it("with the focus on nothing and no table worked in, undo is the page text's (docs/adr/2957-*)", () => {
    const steps = []
    bindTextUndo($('#text'), (d) => steps.push(d))
    press($('#p'))
    $('#text').focus()
    document.activeElement.blur() // a block deleted from its menu
    assert.ok(key(document.body, 'z', { ctrlKey: true }).defaultPrevented)
    key(document.body, 'ㅋ', { ctrlKey: true, code: 'KeyZ' })
    key(document.body, 'y', { ctrlKey: true })
    assert.deepEqual(steps, ['undo', 'undo', 'redo'])
    key(document.body, 'x', { ctrlKey: true })
    // a dialog over the page, a text that cannot be written
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>')
    key(document.body, 'z', { ctrlKey: true })
    $('[role=dialog]').remove()
    $('#text').setAttribute('contenteditable', 'false')
    key(document.body, 'z', { ctrlKey: true })
    assert.equal(steps.length, 3)
  })
  it("the browser's own undo in the page text is the editor's", () => {
    const steps = []
    bindTextUndo($('#text'), (d) => steps.push(d))
    press($('#p'))
    $('#menu').focus()
    assert.ok(fire($('#p'), 'beforeinput', { inputType: 'historyUndo' }, window.InputEvent).defaultPrevented)
    assert.ok(fire($('#p'), 'beforeinput', { inputType: 'historyRedo' }, window.InputEvent).defaultPrevented)
    assert.ok(!fire($('#p'), 'beforeinput', { inputType: 'insertText' }, window.InputEvent).defaultPrevented)
    assert.deepEqual(steps, ['undo', 'redo'])
  })
  it('a card moved with a finger is work in the table, without a press', async () => {
    fire($('#a'), 'pointerdown', {}, class extends window.MouseEvent { pointerType = 'touch' })
    workedIn($('#a'))
    await tick()
    assert.equal(document.activeElement, $('#a'))
  })
  it('a canvas, the pen or a dialog comes first', () => {
    const steps = []
    bindDatabaseUndo($('[data-own-keys]'), (d) => steps.push(d))
    $('#b').focus()
    document.activeElement.blur()
    const mine = (e) => e.preventDefault()
    window.addEventListener('keydown', mine)
    key(document.body, 'z', { metaKey: true })
    window.removeEventListener('keydown', mine)
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"><button id="ok">OK</button></div>')
    press($('#ok'))
    key(document.body, 'z', { metaKey: true })
    assert.deepEqual(steps, [])
    assert.equal(document.activeElement, document.body)
    // closed: still in the table
    $('[role=dialog]').remove()
    key(document.body, 'z', { metaKey: true })
    assert.deepEqual(steps, ['undo'])
  })
  it('the table gone: the browser takes back no text, and every other key is free', () => {
    const steps = []
    bindDatabaseUndo($('[data-own-keys]'), (d) => steps.push(d))
    $('#b').focus()
    $('[data-dbview-block]').remove()
    assert.ok(key(document.body, 'z', { metaKey: true }).defaultPrevented)
    assert.deepEqual(steps, [])
    assert.ok(!key(document.body, 'Backspace').defaultPrevented)
    $('#text').focus()
    assert.equal(document.activeElement, $('#text'))
    assert.ok(!key($('#text'), 'z', { metaKey: true }).defaultPrevented)
  })
  it('a copy of the page in another layer is not the table', () => {
    document.body.insertAdjacentHTML('beforeend', '<div data-testid="recall"><div data-dbview-block><div data-own-keys><div data-cell="0:0" id="copy">x</div></div></div></div>')
    assert.equal(databaseOf($('#copy')), null)
  })
})

describe('undo of a field', () => {
  it('goes through what was typed in it and stops at the start', () => {
    const f = $('#field')
    f.focus()
    input(f, 'olda')
    input(f, 'oldab')
    input(f, 'olda', 'deleteContentBackward')
    const undo = () => key(f, 'z', { metaKey: true })
    assert.ok(undo().defaultPrevented)
    assert.equal(f.value, 'oldab')
    undo()
    assert.equal(f.value, 'old')
    undo()
    undo()
    assert.equal(f.value, 'old')
    key(f, 'z', { metaKey: true, shiftKey: true })
    assert.equal(f.value, 'oldab')
    input(f, 'oldabc')
    key(f, 'y', { ctrlKey: true })
    assert.equal(f.value, 'oldabc')
  })
  it('the browser\'s own undo (its menu) is the field\'s too, also in the page title', () => {
    const f = $('#title')
    f.focus()
    input(f, 'N')
    const e = fire(f, 'beforeinput', { inputType: 'historyUndo' }, window.InputEvent)
    assert.ok(e.defaultPrevented)
    assert.equal(f.value, '')
    assert.ok(key(f, 'z', { metaKey: true }).defaultPrevented, 'nothing left: not the text\'s')
  })
})
