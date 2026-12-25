// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// One way back in the header of a settings screen: the browser tab's "← Back", or the installed app's arrow.
import assert from 'node:assert/strict'
import { afterEach, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { BackButton, NavButtons } from './NavButtons'

const had = globalThis.window
const as = (installed: boolean) => {
  globalThis.window = { history: { state: { idx: 1 } }, matchMedia: (q) => ({ matches: installed && q === '(display-mode: standalone)' }) }
}
afterEach(() => {
  globalThis.window = had
})
const html = (...nodes) => renderToStaticMarkup(createElement(MemoryRouter, null, ...nodes))
const header = (label?: string) => html(createElement(NavButtons, { key: 'n' }), createElement(BackButton, { key: 'b', onClick() {}, label }))

it('a browser tab shows "Back" only, the installed app its arrow only', () => {
  as(false)
  assert.equal(header().includes('data-back-button'), true)
  assert.equal(header().includes('data-nav-buttons'), false)
  as(true)
  assert.equal(header().includes('data-back-button'), false)
  assert.equal(header().includes('data-nav-buttons'), true)
})

it('a way back with a place of its own stays in the installed app', () => {
  as(true)
  assert.match(html(createElement(BackButton, { onClick() {}, label: 'All settings' })), /All settings/)
})
