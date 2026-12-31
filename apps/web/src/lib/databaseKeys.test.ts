// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Which events of a database view block reach ProseMirror (docs/adr/2831-*).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ownBlockEvents } from './databaseKeys'
import { entryOf, leaveDatabase, watchDatabasePlace } from './databasePlace'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')

describe('events of a database inside a page', () => {
  const { document } = new JSDOM(
    `<div data-dbview-block><p id="title">Tasks</p><button id="tool"><svg id="icon"></svg></button>` +
      `<div data-own-keys><div data-cell="0:0" tabindex="-1" id="a">One</div><div data-cell="0:1" tabindex="0" id="b"><button id="tick"></button></div></div></div>` +
      `<div data-own-keys id="cards"><button id="card">A</button></div><div data-own-keys id="none"></div>`,
  ).window
  const $ = (sel) => document.querySelector(sel)
  // Tiptap's own answer: mousedown, clipboard and drag events are the editor's
  const view = ownBlockEvents({ stopEvent: (e) => !/^(mousedown|copy|cut|paste|drag|drop)/.test(e.type) })
  const stops = (type, target) => view.stopEvent({ type, target })

  it('keys, presses and the clipboard of the table stay with the table', () => {
    watchDatabasePlace(document.defaultView)
    $('#a').dispatchEvent(new document.defaultView.MouseEvent('mousedown', { bubbles: true }))
    for (const type of ['keydown', 'mousedown', 'copy', 'cut', 'paste']) {
      assert.equal(stops(type, $('#a')), true, type)
      assert.equal(stops(type, $('#a').firstChild), true, type + ' on text')
    }
  })
  it('text of the page selected across the table is copied by the editor', () => {
    leaveDatabase()
    for (const type of ['copy', 'cut', 'paste']) assert.equal(stops(type, $('#a')), false, type)
  })
  it('a drag over the table is still the editor\'s, and so is the title line', () => {
    assert.equal(stops('dragover', $('#a')), false)
    assert.equal(stops('drop', $('#a')), false)
    assert.equal(stops('mousedown', $('#title')), false)
    assert.equal(stops('mousedown', $('#icon')), true)
  })
  it('the keyboard enters at the grid\'s Tab stop, or at the first card', () => {
    assert.equal(entryOf($('[data-own-keys]'))?.id, 'b')
    assert.equal(entryOf($('#cards'))?.id, 'card')
    assert.equal(entryOf($('#none')), null)
    assert.equal(entryOf(null), null)
  })
})
