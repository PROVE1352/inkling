// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Editing a database inside a page (docs/adr/2830-*, 2831-*): the real block in jsdom, the server played by fetch.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle', 'Event', 'Window']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.scrollIntoView = () => {}
globalThis.addEventListener ??= window.addEventListener.bind(window)
globalThis.removeEventListener ??= window.removeEventListener.bind(window)

const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter } = await import('react-router')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { setLocaleChoice } = await import('../../i18n')
const { DbViewEmbed } = await import('./DbViewEmbed')
const { LiveDatabasesContext } = await import('../collection/embedContext')
setLocaleChoice('en')

const id = (s: string) => `00000000-0000-4000-8000-0000000000${s}`
const [WS, COL, ROW, ME] = [id('aa'), id('c1'), id('d1'), id('e1')]
const page = { id: ROW, workspaceId: WS, parentId: COL, title: 'Plan', icon: null, kind: 'doc', scope: 'shared', sortOrder: 0, updatedAt: '2026-12-25T00:00:00.000Z', createdAt: '2026-12-25T00:00:00.000Z' }
const target = { ...page, id: COL, parentId: null, title: 'Tasks', kind: 'collection' }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => unknown) => {
  for (const end = Date.now() + 9000; !cond(); await sleep(10)) if (Date.now() > end) throw new Error('timed out')
}
let sent: { method: string; path: string; body: any }[] = []
let done = () => {}
let serverProps: any
let refetch: () => Promise<void>
after(() => window.close())
afterEach(() => done())

/** The block on the screen of one person. `lock`: what GET …/lock says of the database. */
async function show({ role = 'member', live = true, count = 1, lock = { canEdit: true, canComment: true } } = {}) {
  sent = []
  const props = { n: 'one', v: 0 }
  /** someone else's edit the server knows of and the screen does not */
  serverProps = props
  globalThis.fetch = async (url, init) => {
    const p = String(url).replace('http://localhost', '')
    const method = init?.method ?? 'GET'
    sent.push({ method, path: p, body: init?.body ? JSON.parse(init.body) : undefined })
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } })
    if (p.endsWith('/rows/batch')) {
      const [r] = sent.at(-1).body.rows
      const before = { ...props }
      for (const [k, v] of Object.entries(r.props)) if (props[k] === r.was.props[k]) props[k] = v
      return json({ updated: 1, rows: [{ id: r.id, title: page.title, props: before }] })
    }
    if (method === 'PATCH') Object.assign(props, sent.at(-1).body.props)
    if (p.endsWith('/row?raw=1')) return json({ row: { id: ROW, title: page.title, props: { ...props }, version: JSON.stringify(props) } })
    if (p.endsWith('/lock')) return json(lock)
    if (/\/collection(\?since=\w+)?$/.test(p)) return json({ collection: { pageId: COL, fields, views }, rows: Array.from({ length: count }, (_, i) => ({ ...page, id: i ? `${ROW.slice(0, -4)}${1000 + i}` : ROW, props: { ...props } })) })
    if (p.endsWith('/props')) return json({ row: { ...page, props } })
    return json({ members: [], pages: [target, page], workspaces: [], connections: [] })
  }
  const fields = [{ id: 'n', name: 'Note', type: 'text' }, { id: 'v', name: 'Vote', type: 'votes', votes: {} }]
  const views = [{ id: 'v1', name: 'Table', type: 'table', config: {}, sortOrder: 0 }]
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  client.setQueryData(['workspaces'], [{ id: WS, name: 'W', role }])
  client.setQueryData(['me'], { id: ME, name: 'Me' })
  client.setQueryData(['pages', WS], [target, page])
  refetch = () => client.refetchQueries({ queryKey: ['collection', COL] })
  const root = createRoot(window.document.getElementById('root'))
  done = () => {
    root.unmount()
    client.clear()
    done = () => {}
  }
  const block = createElement(DbViewEmbed, { wsId: WS, target, viewId: 'v1', editable: true, onSetView() {} })
  root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(LiveDatabasesContext.Provider, { value: live }, block))))
  await until(() => cell(1))
}
const $ = (sel: string) => window.document.querySelector(sel)
const cell = (c: number) => $(`[data-cell="0:${c}"]`)
const come = () => $('[data-dbview-block]').dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }))
const key = (el: Element, k: string, more = {}) => {
  const e = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })
  el.dispatchEvent(e)
  return e
}
const type = (input: any, value: string) => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const writes = () => sent.filter((s) => s.method !== 'GET')

describe('a database inside a page', () => {
  it('a cell is saved on the route the database page uses, and ⌘Z in the table takes it back', async () => {
    await show()
    assert.equal(sent.filter((s) => s.path.endsWith('/lock')).length, 0, 'no question about rights before anyone comes near')
    cell(1).querySelector('[data-cell-edit]').click()
    await until(() => cell(1).querySelector('input'))
    type(cell(1).querySelector('input'), 'two')
    await sleep(0)
    key(cell(1).querySelector('input'), 'Tab')
    await until(() => writes().length === 1)
    assert.deepEqual(writes()[0], { method: 'PATCH', path: `/api/pages/${ROW}/props`, body: { props: { n: 'two' } } })
    await until(() => cell(1).textContent === 'two')
    const e = key(cell(1), 'z', { metaKey: true })
    assert.ok(e.defaultPrevented, 'the browser must not undo the text of the page')
    await until(() => writes().length === 2)
    assert.equal(writes()[1].path, `/api/pages/${COL}/collection/rows/batch`)
    assert.deepEqual(writes()[1].body, { rows: [{ id: ROW, props: { n: 'one' }, was: { props: { n: 'two' } } }] })
    await until(() => cell(1).textContent === 'one')
  })

  it('⌘Z leaves what someone else wrote since, although the screen does not show it yet', async () => {
    await show()
    const edit = async (text: string) => {
      const n = writes().length
      cell(1).querySelector('[data-cell-edit]').click()
      await until(() => cell(1).querySelector('input'))
      type(cell(1).querySelector('input'), text)
      await sleep(0)
      key(cell(1).querySelector('input'), 'Tab')
      await until(() => writes().length > n && cell(1).textContent === text)
      await sleep(30)
    }
    await edit('two')
    serverProps.n = 'theirs'
    key(cell(1), 'z', { metaKey: true })
    await until(() => writes().length === 2)
    assert.deepEqual(writes()[1].body.rows[0].was, { props: { n: 'two' } }, 'the server compares')
    assert.equal(serverProps.n, 'theirs')
    await until(() => cell(1).textContent === 'theirs')
    // nothing is left to take back
    const n = writes().length
    key(cell(1), 'z', { metaKey: true })
    await sleep(60)
    assert.equal(writes().length, n)
  })

  it('a field that was only opened writes nothing, whatever the cell became meanwhile', async () => {
    await show()
    cell(1).querySelector('[data-cell-edit]').click()
    await until(() => cell(1).querySelector('input'))
    serverProps.n = 'theirs'
    await refetch()
    key(cell(1).querySelector('input'), 'Tab')
    await until(() => cell(1).textContent === 'theirs')
    await sleep(30)
    assert.equal(writes().length, 0)
  })

  it('what was typed is saved when the field goes away under it, or when the tab is closed', async () => {
    await show()
    const open = async (text: string) => {
      cell(1).querySelector('[data-cell-edit]').click()
      await until(() => cell(1).querySelector('input'))
      type(cell(1).querySelector('input'), text)
      await sleep(0)
    }
    await open('closing')
    const e = new window.Event('beforeunload', { cancelable: true })
    window.dispatchEvent(e)
    assert.ok(e.defaultPrevented, 'the browser asks')
    await until(() => writes().length === 1)
    key(cell(1).querySelector('input'), 'Escape')
    await until(() => !cell(1).querySelector('input'))
    await open('gone')
    done()
    await until(() => writes().length === 2)
    assert.deepEqual(writes()[1].body, { props: { n: 'gone' } })
    const quiet = new window.Event('beforeunload', { cancelable: true })
    window.dispatchEvent(quiet)
    assert.equal(quiet.defaultPrevented, false)
  })

  it('turns to showing only when the server says so after the pointer came, voting included', async () => {
    await show({ lock: { canEdit: false, canComment: false } })
    assert.ok($('[data-new-row]'))
    assert.ok(cell(2).querySelector('button'))
    come()
    await until(() => !$('[data-new-row]'))
    assert.equal(cell(1).querySelector('[data-cell-edit]'), null)
    assert.equal(cell(2).querySelector('button'), null)
    assert.match(cell(1).textContent, /one/)
  })

  it('keeps the vote where commenting is allowed and editing is not', async () => {
    await show({ lock: { canEdit: false, canComment: true } })
    come()
    await until(() => !$('[data-new-row]'))
    assert.ok(cell(2).querySelector('button'))
  })

  it('only shows until a guest is known to have edit', async () => {
    await show({ role: 'guest', lock: { canEdit: true, canComment: true } })
    await until(() => $('[data-new-row]'))
    assert.equal(sent.filter((s) => s.path.endsWith('/lock')).length, 1)
    assert.equal(cell(2).querySelector('button'), null, 'guests do not vote')
  })

  it('draws every row up to 40, and only the rows in sight above that', async () => {
    const drawn = () => window.document.querySelectorAll('[role=gridcell][aria-colindex="1"]').length
    await show({ count: 40 })
    assert.equal(drawn(), 40)
    done()
    await show({ count: 100 })
    assert.ok(drawn() > 0 && drawn() < 100, `${drawn()} rows drawn`)
  })

  it('never edits where databases are not live (a template, pen mode), and offers no view settings where they are', async () => {
    await show({ live: false })
    come()
    await sleep(50)
    assert.equal($('[data-new-row]'), null)
    assert.equal(cell(1).querySelector('[data-cell-edit]'), null)
    done()
    await show()
    assert.equal($('[role=columnheader] > button'), null, 'no sort, no "add property"')
  })
})
