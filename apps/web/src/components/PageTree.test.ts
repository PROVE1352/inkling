// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// What draws a row of the page tree again: the real tree in jsdom (docs/PERFORMANCE.md, 0.46). A row is one of
// thousands, so anything that reaches all of them stops the screen for seconds in a large workspace.
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Event', 'Window']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
registerHooks({ load: (url, context, next) => (url.split('?')[0].endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) })
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.scrollIntoView = () => {}
globalThis.addEventListener ??= window.addEventListener.bind(window)
globalThis.removeEventListener ??= window.removeEventListener.bind(window)

const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter, Route, Routes } = await import('react-router')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { setLocaleChoice } = await import('../i18n')
const { usePages, qk } = await import('../api')
const { outbox } = await import('../lib/offline/runtime')
const { AppDnd } = await import('./dnd/AppDnd')
const { PageTree } = await import('./PageTree')
setLocaleChoice('en')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const WS = id(999)
const pages = Array.from({ length: 30 }, (_, i) => ({ id: id(i), workspaceId: WS, parentId: null, title: `Page ${i}`, icon: null, kind: 'doc', scope: 'shared', sortOrder: i, updatedAt: '2026-12-25T00:00:00.000Z', createdAt: '2026-12-25T00:00:00.000Z' }))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const row = (n: number) => window.document.querySelector(`[data-row-id="${id(n)}"]`)

// every row asks this once each time it is drawn
let drawn: string[] = []
const unmade = outbox.unmade.bind(outbox)
outbox.unmade = (x: string) => {
  drawn.push(x)
  return unmade(x)
}

// rows are 30 px high, one under the other; nothing else has a size
window.Element.prototype.getBoundingClientRect = function () {
  const n = [...window.document.querySelectorAll('[data-row-id]:not([hidden])')].indexOf(this)
  const top = n * 30 - scroller().scrollTop
  const box = n < 0 ? { top: 0, bottom: 0, width: 0, height: 0 } : { top, bottom: top + 30, width: 200, height: 30 }
  return { ...box, left: 0, right: box.width, x: 0, y: box.top }
}
/** the element of the sidebar that scrolls */
const scroller = () => window.document.getElementById('scroller')
const sent: { method: string; path: string; body: any }[] = []
globalThis.fetch = (url, init) => {
  if (init?.method && init.method !== 'GET' && String(url).startsWith('/api/pages/')) sent.push({ method: init.method, path: String(url), body: JSON.parse(init.body ?? 'null') })
  return new Promise(() => {}) // nothing answers: what the test puts in the cache is all there is
}

const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
// lists that turn old a moment after the tree is on the screen (10 s for favorites, 30 s for the others)
const old = (s: number) => ({ updatedAt: Date.now() - s * 1000 + 1500 })
client.setQueryData(qk.workspaces, [{ id: WS, name: 'W', role: 'member' }], old(30))
client.setQueryData(['sharedList', WS], { canManage: true, items: [] }, old(30))
client.setQueryData(qk.bookmarks(WS), [], old(10))
client.setQueryData(qk.pages(WS), pages)
const Tree = () => createElement(PageTree, { wsId: WS, pages: usePages(WS).data ?? [], onNewPage() {} })
const root = createRoot(window.document.getElementById('root'))
root.render(
  createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: [`/w/${WS}`] },
      createElement(Routes, null, createElement(Route, { path: '/w/:wsId', element: createElement(AppDnd, { wsId: WS }, createElement('div', { id: 'scroller', style: { overflowY: 'auto' } }, createElement(Tree))) })))),
)
after(() => {
  root.unmount()
  client.clear()
  window.close()
})
const during = async (f: () => void, ms = 150) => {
  drawn = []
  f()
  await sleep(ms)
  return [...new Set(drawn)]
}

describe('rows of the page tree', () => {
  it('no row is drawn again when a list only grows old', async () => {
    await sleep(700)
    assert.ok(row(29), 'the tree is on the screen')
    assert.equal(client.getQueryState(qk.bookmarks(WS)).dataUpdatedAt > Date.now() - 10_000, true, 'favorites are still fresh')
    assert.deepEqual(await during(() => {}, 1500), [])
    assert.equal(client.getQueryState(qk.bookmarks(WS)).dataUpdatedAt < Date.now() - 10_000, true, 'and now they are not')
  })

  it('one page changes: only its row is drawn', async () => {
    assert.deepEqual(await during(() => client.setQueryData(qk.pages(WS), (l) => l.map((p) => (p.id === id(3) ? { ...p, title: 'New name' } : p)))), [id(3)])
    assert.match(row(3).textContent, /New name/)
    const share = { canManage: true, items: [{ id: id(5), title: 'Page 5' }] }
    assert.deepEqual(await during(() => client.setQueryData(['sharedList', WS], share)), [id(5)])
    assert.ok(row(5).querySelector('[aria-label="Shared to web"]'))
    assert.equal(row(6).querySelector('[aria-label="Shared to web"]'), null)
  })

  it('a favorite draws no row, and the menu of its row knows it', async () => {
    assert.deepEqual(await during(() => client.setQueryData(qk.bookmarks(WS), [{ pageId: id(7), title: 'Page 7', sortOrder: 0 }])), [])
    const menuOf = async (n: number) => {
      await during(() => row(n).dispatchEvent(new window.MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
      await during(() => window.document.querySelector('.nd-menu [data-sub="more"]').click())
      const text = window.document.querySelector('[data-item="favorite"]').textContent
      await during(() => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), 300)
      return text
    }
    assert.match(await menuOf(7), /Remove from favorites/)
    assert.match(await menuOf(8), /Add to favorites/)
  })

  it('a drag draws the row that is dragged, the one it is over and the one it left', async () => {
    const mouse = (type: string, y: number, on = window.document) =>
      on.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 }))
    const line = (n: number) => row(n).querySelector('.h-0\\.5.bg-accent')?.className.match(/top-0|bottom-0/)?.[0]
    // dnd-kit tells of a new row one step after the pointer came to it
    const move = (y: number) =>
      during(async () => {
        mouse('mousemove', y - 1)
        await sleep(50)
        mouse('mousemove', y)
      })
    // pressing a row selects it on click only, so nothing is drawn yet
    assert.deepEqual(await during(() => mouse('mousedown', 2 * 30 + 15, row(2))), [])
    assert.deepEqual(await move(2 * 30 + 25), [id(2)])
    assert.match(row(2).className, /opacity-40/)
    assert.ok(window.document.querySelector('[role="tree"]').hasAttribute('data-dragging'))
    assert.deepEqual(await move(10 * 30 + 3), [id(10)])
    assert.equal(line(10), 'top-0', 'it would go above')
    assert.deepEqual(await move(10 * 30 + 5), [], 'the same place')
    assert.deepEqual(await move(10 * 30 + 27), [id(10)])
    assert.equal(line(10), 'bottom-0', 'it would go below')
    assert.deepEqual((await move(20 * 30 + 15)).sort(), [id(10), id(20)])
    assert.equal(line(10), undefined)
    assert.match(row(20).className, /ring-accent/, 'it would go into the page')
    await during(() => mouse('mouseup', 20 * 30 + 15))
    assert.deepEqual(sent.map((s) => [s.method, s.path, s.body.parentId]), [['PATCH', `/api/pages/${id(2)}`, id(20)]])
    assert.equal(window.document.querySelector('[role="tree"]').hasAttribute('data-dragging'), false)
    assert.doesNotMatch(row(20).className, /ring-inset ring-accent(?!\/)/)
  })

  const lines = () => [...window.document.querySelectorAll('.h-0\\.5.bg-accent')].map((e) => [e.closest('[data-row-id]').dataset.rowId, e.className.match(/top-0|bottom-0/)[0]])

  it('after the list scrolled under a drag the place is still the one under the pointer', async () => {
    const mouse = (type: string, y: number, on = window.document) =>
      on.dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y, button: 0 }))
    const move = (y: number) =>
      during(async () => {
        mouse('mousemove', y - 1)
        await sleep(50)
        mouse('mousemove', y)
      })
    const nth = (n: number) => window.document.querySelectorAll('[data-row-id]')[n].dataset.rowId
    mouse('mousedown', 3 * 30 + 15, window.document.querySelectorAll('[data-row-id]')[3])
    await move(3 * 30 + 25)
    await move(8 * 30 + 3)
    assert.deepEqual(lines(), [[nth(8), 'top-0']])
    scroller().scrollTop = 90
    scroller().dispatchEvent(new window.Event('scroll'))
    await sleep(100)
    await move(8 * 30 + 4)
    // three rows went by: the pointer is over the upper edge of the third one after
    assert.deepEqual(lines(), [[nth(11), 'top-0']])
    await during(() => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true })))
    await during(() => mouse('mouseup', 8 * 30 + 4))
    scroller().scrollTop = 0
    assert.deepEqual(lines(), [])
  })

  it('a finger drops on the row it is on, also into it, in the drawer of a phone', async () => {
    sent.length = 0
    const [from, to] = [4, 9].map((n) => window.document.querySelectorAll('[data-row-id]')[n])
    // behind the drawer the sidebar of wide screens is there too, not shown, with the same rows
    const behind = Object.assign(window.document.createElement('div'), { hidden: true })
    behind.dataset.rowId = to.dataset.rowId
    window.document.body.prepend(behind)
    const touch = (type: string, y: number) => {
      const e = new window.TouchEvent(type, { bubbles: true, cancelable: true })
      const at = [{ clientX: 50, clientY: y, identifier: 1, target: from }]
      for (const k of ['touches', 'changedTouches', 'targetTouches']) Object.defineProperty(e, k, { value: k === 'touches' && type === 'touchend' ? [] : at })
      from.dispatchEvent(e)
    }
    touch('touchstart', 4 * 30 + 15)
    await sleep(350)
    touch('touchmove', 9 * 30 + 14)
    await sleep(100)
    touch('touchmove', 9 * 30 + 15)
    await sleep(100)
    assert.match(to.className, /ring-accent/, 'the middle of a row is into it')
    await during(() => touch('touchend', 9 * 30 + 15))
    assert.deepEqual(sent.map((s) => [s.path, s.body.parentId]), [[`/api/pages/${from.dataset.rowId}`, to.dataset.rowId]])
  })
})
