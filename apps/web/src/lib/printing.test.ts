// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// PDF export loads what was never on screen (docs/adr/2783-*): the real chart panel in jsdom, below the fold.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' })
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
// nothing ever comes on screen
globalThis.IntersectionObserver = window.IntersectionObserver = class {
  observe() {}
  disconnect() {}
}

const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { ChartPanel } = await import('../components/charts/ChartPanel')
const { printContentReady, setPrinting } = await import('./printing')
const { setLocaleChoice } = await import('../i18n')
setLocaleChoice('en')

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const asked: string[] = []
let answer: () => void = () => {}
globalThis.fetch = async (url) => {
  if (!String(url).endsWith('/charts/aggregate')) return new Response(JSON.stringify({ pages: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  asked.push(String(url))
  await new Promise<void>((r) => (answer = r))
  const data = { rowCount: 0, groups: [], measure: { fn: 'count' }, group: { name: 'Status' }, source: { type: 'collection', title: 'Tasks' } }
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
}
const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
const host = window.document.getElementById('root')
const root = createRoot(host)
after(() => {
  root.unmount()
  client.clear()
  window.close()
})

describe('printing', () => {
  it('a chart below the fold loads when the page is exported, and the export waits for it', async () => {
    const config = { source: { type: 'collection', collectionId: '11111111-2222-4333-8444-555555555555' }, kind: 'bar', groupBy: { field: 'status' }, measure: { fn: 'count' } }
    root.render(createElement(QueryClientProvider, { client }, createElement(ChartPanel, { wsId: 'w', config })))
    await sleep(100)
    assert.equal(asked.length, 0, 'not on screen: nothing is loaded')
    assert.ok(host.querySelector('[data-print-pending]'))

    let ready = false
    setPrinting(true)
    const wait = printContentReady(host, 5000).then(() => (ready = true))
    await sleep(200)
    assert.equal(asked.length, 1)
    assert.equal(ready, false, 'the dialog must not open over an empty box')
    answer()
    await wait
    assert.equal(host.querySelector('[data-print-pending]'), null)
    assert.match(host.textContent, /Tasks/)
    setPrinting(false)
  })

  it('the wait has an end', async () => {
    host.insertAdjacentHTML('beforeend', '<i data-print-pending></i>')
    const from = Date.now()
    await printContentReady(host, 200)
    assert.ok(Date.now() - from < 2000)
  })
})
