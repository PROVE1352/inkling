// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The pen waits while the page's ink is not loaded (docs/adr/2781-*): the real layer in jsdom.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div><div id="host"><div id="column"></div></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.setPointerCapture = () => {}
window.Element.prototype.hasPointerCapture = () => false

const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { InkLayer } = await import('./InkLayer')
const { setLocaleChoice } = await import('../../i18n')
setLocaleChoice('en')

const $ = (id: string) => window.document.getElementById(id)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => unknown, ms = 9000) => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await sleep(20)
  }
}
const notice = () => window.document.querySelector('[data-testid="ink-notice"]')
const paths = () => window.document.querySelectorAll('#host svg path').length
async function stroke() {
  const svg = window.document.querySelector('#host svg')
  const at = (type: string, x: number) => {
    const e = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: 10 })
    Object.assign(e, { pointerId: 1 })
    Object.defineProperty(e, 'pointerType', { value: 'pen' })
    Object.defineProperty(e, 'pressure', { value: 0.5 })
    svg.dispatchEvent(e)
  }
  at('pointerdown', 10)
  at('pointermove', 20)
  at('pointerup', 30)
  await sleep(40)
}

let up = false
const puts: unknown[] = []
globalThis.fetch = async (_url, init) => {
  if (!up) throw new TypeError('fetch failed')
  if (init?.method === 'PUT') puts.push(JSON.parse(init.body))
  const strokes = init?.method === 'PUT' ? JSON.parse(init.body).strokes : [{ id: 'old', tool: 'pen', color: '#000000', size: 2, points: [1, 1, 0.5, 5, 5, 0.5] }]
  return new Response(JSON.stringify({ ink: { strokes, updatedAt: '2026-01-01T00:00:00.000Z' } }), { status: 200, headers: { 'content-type': 'application/json' } })
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } })
const root = createRoot($('root'))
after(() => {
  root.unmount()
  client.clear()
  window.close()
})

describe('ink that cannot be loaded', () => {
  it('stops the pen after a few seconds, says so until it loads, and keeps what was drawn before', async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(InkLayer, { pageId: 'p', columnRef: { current: $('column') }, containerRef: { current: $('host') }, onClose() {} }),
      ),
    )
    await until(() => window.document.querySelector('#host svg'))
    // a short gap is no obstacle
    await stroke()
    assert.equal(paths(), 1)
    assert.equal(notice(), null)

    await until(notice)
    assert.match(notice().textContent, /not loaded/)
    assert.match(notice().textContent, /strokes you just drew/)
    await stroke()
    assert.equal(paths(), 1, 'the pen must not write what cannot be saved')

    up = true
    notice().querySelector('button').click()
    await until(() => !notice())
    await until(() => paths() === 2) // the page's stroke and the one drawn in the gap
    await until(() => puts.length)
    assert.deepEqual(puts[0].strokes.map((s) => s.id).includes('old'), true)
    assert.equal(puts[0].strokes.length, 2)
    await stroke()
    assert.equal(paths(), 3)
  })

  // on the layer the test above loaded: its first stroke is #000000 at 1,1 to 5,5
  it('black ink is stored and filled as black, and marked for the dark theme; over a picture it stays black', async () => {
    const old = () => window.document.querySelector('#host svg path')
    assert.equal(old().getAttribute('fill'), '#000000')
    assert.equal(old().getAttribute('class'), 'nd-ink-black')
    assert.equal(puts.at(-1).strokes.find((s) => s.id === 'old').color, '#000000')
    // the pen is red here: no mark
    assert.equal([...window.document.querySelectorAll('#host svg path')].filter((p) => p.getAttribute('fill') === '#ef4444' && p.getAttribute('class')).length, 0)
    assert.equal(window.document.querySelectorAll('.nd-ink-on-picture').length, 0)

    const box = (x, y, w, h) => () => ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y })
    $('column').getBoundingClientRect = box(0, 0, 720, 900)
    const img = window.document.createElement('img')
    img.getBoundingClientRect = box(0, 0, 300, 200)
    $('column').append(img)
    window.dispatchEvent(new window.Event('resize'))
    await until(() => window.document.querySelector('.nd-ink-on-picture'))
    const copies = window.document.querySelectorAll('.nd-ink-on-picture')
    assert.equal(copies.length, 1, 'only the black stroke is drawn again')
    assert.equal(copies[0].getAttribute('fill'), '#000000')
    assert.equal(copies[0].getAttribute('d'), old().getAttribute('d'))
    const id = /url\(#(.+)\)/.exec(copies[0].getAttribute('clip-path'))[1]
    assert.ok(window.document.getElementById(id).querySelector('rect'))

    // moved away from the stroke: nothing to draw twice
    img.getBoundingClientRect = box(0, 400, 300, 200)
    window.dispatchEvent(new window.Event('resize'))
    await until(() => !window.document.querySelector('.nd-ink-on-picture'))
  })
})
