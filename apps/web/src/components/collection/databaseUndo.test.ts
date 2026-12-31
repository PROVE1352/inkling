// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// ⌘Z and ⌘A on the database's own page (docs/adr/2954-*): the real view in jsdom, a small server played by fetch.
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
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

// the row template editor brings the page editor's styles along
registerHooks({ load: (url, context, next) => (url.split('?')[0].endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) })

const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { MemoryRouter } = await import('react-router')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { setLocaleChoice } = await import('../../i18n')
const { CollectionView } = await import('./CollectionView')
setLocaleChoice('en')

const id = (s: string) => `00000000-0000-4000-8000-0000000000${s}`
const [WS, COL, ME] = [id('aa'), id('c1'), id('e1')]
const rowId = (n: number) => id(`d${n}`)
const meta = { workspaceId: WS, parentId: COL, icon: null, kind: 'doc', scope: 'shared', updatedAt: '2026-12-27T00:00:00.000Z', createdAt: '2026-12-27T00:00:00.000Z' }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => unknown, what = '') => {
  for (const end = Date.now() + 9000; !cond(); await sleep(10)) if (Date.now() > end) throw new Error('timed out ' + what)
}

let sent: { method: string; path: string; body: any }[] = []
let rows: any[] = []
let trash: any[] = []
let done = () => {}
after(() => window.close())
afterEach(() => done())

async function show({ role = 'member', readOnly = false } = {}) {
  sent = []
  trash = []
  rows = [1, 2, 3].map((n) => ({ ...meta, id: rowId(n), title: `Row ${n}`, sortOrder: n, props: { n: `note ${n}` } }))
  const fields = [{ id: 'n', name: 'Note', type: 'text' }]
  const views = [{ id: 'v1', name: 'Table', type: 'table', config: {}, sortOrder: 0 }]
  globalThis.fetch = async (url, init) => {
    const p = String(url).replace('http://localhost', '')
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(init.body) : undefined
    sent.push({ method, path: p, body })
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
    const at = (list: any[]) => list.findIndex((r) => p.includes(r.id))
    if (p.endsWith('/rows/batch')) {
      const found = []
      for (const r of body.rows) {
        const row = rows.find((x) => x.id === r.id)
        if (!row) continue
        found.push({ id: row.id, title: row.title, props: { ...row.props } })
        if (r.title !== undefined && (!r.was || r.was.title === row.title)) row.title = r.title
        for (const [k, v] of Object.entries(r.props ?? {})) if (!r.was || (r.was.props?.[k] ?? null) === (row.props[k] ?? null)) row.props = { ...row.props, [k]: v }
      }
      return json({ updated: found.length, rows: found })
    }
    if (method === 'POST' && p.endsWith('/collection/rows')) {
      const row = { ...meta, id: rowId(9), title: '', sortOrder: 9, props: {} }
      rows = [...rows, row]
      return json({ row })
    }
    if (method === 'POST' && p.endsWith('/restore')) {
      if (at(trash) < 0) return json({ error: { code: 'NOT_FOUND', message: 'gone' } }, 404)
      rows = [...rows, ...trash.splice(at(trash), 1)].sort((a, b) => a.sortOrder - b.sortOrder)
      return json({ page: {} })
    }
    if (method === 'DELETE') {
      trash.push(...rows.splice(at(rows), 1))
      rows = [...rows]
      return new Response(null, { status: 204 })
    }
    if (method === 'PATCH') {
      const row = rows[at(rows)]
      if (body.title !== undefined) row.title = body.title
      row.props = { ...row.props, ...body.props }
      return json({ row, page: row })
    }
    if (p.endsWith('/row?raw=1')) return at(rows) < 0 ? json({ error: { code: 'NOT_FOUND', message: 'gone' } }, 404) : json({ row: { ...rows[at(rows)], version: 'v' } })
    if (p.endsWith('/lock')) return json({ canEdit: true, canComment: true })
    if (p.endsWith('/row-templates')) return json({ templates: [] })
    if (/\/collection(\?since=\w+)?$/.test(p)) return json({ collection: { pageId: COL, fields, views }, rows: rows.map((r) => ({ ...r })) })
    return json({ members: [], pages: [], workspaces: [], connections: [], templates: [] })
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  client.setQueryData(['workspaces'], [{ id: WS, name: 'W', role }])
  client.setQueryData(['me'], { id: ME, name: 'Me' })
  client.setQueryData(['pages', WS], [{ ...meta, id: COL, parentId: null, title: 'Tasks', kind: 'collection', sortOrder: 0 }])
  const root = createRoot(window.document.getElementById('root'))
  done = () => {
    root.unmount()
    client.clear()
    done = () => {}
  }
  root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(CollectionView, { wsId: WS, pageId: COL, readOnly }))))
  await until(() => cell(0, 1), 'the table')
}
const cell = (r: number, c: number) => window.document.querySelector(`[data-cell="${r}:${c}"]`)
const drawn = () => window.document.querySelectorAll('[role=gridcell][aria-colindex="1"]').length
const chosen = () => window.document.querySelectorAll('[role=gridcell][aria-selected=true]').length
const key = (el: Element, k: string, more = { ctrlKey: true }) => {
  const e = new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })
  el.dispatchEvent(e)
  return e
}
const type = (input: any, value: string) => {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}
const writes = () => sent.filter((s) => s.method !== 'GET')
const edit = async (r: number, c: number, text: string) => {
  cell(r, c).querySelector('[data-cell-edit]').click()
  await until(() => cell(r, c).querySelector('input'), 'the field')
  type(cell(r, c).querySelector('input'), text)
  await sleep(0)
  key(cell(r, c).querySelector('input'), 'Tab', {})
  await until(() => cell(r, c).querySelector('[data-cell-edit]')?.textContent.trim() === text, text)
  await sleep(20)
}

describe('undo on the page of a database', () => {
  it('takes a cell and a title back with Ctrl+Z, and does them again with Ctrl+Y', async () => {
    await show()
    await edit(0, 1, 'mine')
    await edit(0, 0, 'Named')
    assert.ok(key(cell(0, 1), 'z').defaultPrevented)
    await until(() => rows[0].title === 'Row 1', 'the title')
    key(window.document.body, 'z') // the focus is on nothing
    await until(() => rows[0].props.n === 'note 1', 'the cell')
    await until(() => cell(0, 1).textContent.trim() === 'note 1', 'the screen')
    key(cell(0, 1), 'y')
    await until(() => rows[0].props.n === 'mine', 'redo')
  })

  it("leaves a cell someone else changed since", async () => {
    await show()
    await edit(0, 1, 'mine')
    rows[0].props = { n: 'theirs' }
    key(cell(0, 1), 'z')
    await until(() => cell(0, 1).textContent.trim() === 'theirs', 'theirs')
    assert.equal(rows[0].props.n, 'theirs')
  })

  it('a new row goes to the trash, from its open and untouched name field too, and comes back', async () => {
    await show()
    window.document.querySelector('[data-new-row]').click()
    await until(() => cell(3, 0)?.querySelector('input'), 'the name field')
    key(cell(3, 0).querySelector('input'), 'z')
    await until(() => trash.length === 1 && drawn() === 3, 'the trash')
    assert.equal(trash[0].id, rowId(9))
    key(window.document.body, 'z', { ctrlKey: true, shiftKey: true })
    await until(() => rows.length === 4 && drawn() === 4, 'back')
  })

  it('a new row that someone filled in stays', async () => {
    await show()
    window.document.querySelector('[data-new-row]').click()
    await until(() => cell(3, 0)?.querySelector('input'), 'the name field')
    rows.at(-1).title = 'theirs'
    key(cell(3, 0).querySelector('input'), 'z')
    await until(() => sent.some((s) => s.path.endsWith('/row?raw=1')), 'the question')
    await sleep(60)
    assert.equal(rows.length, 4)
    assert.equal(writes().filter((w) => w.method === 'DELETE').length, 0)
  })

  it('a field with something typed in it keeps the key', async () => {
    await show()
    await edit(0, 1, 'mine')
    cell(1, 1).querySelector('[data-cell-edit]').click()
    await until(() => cell(1, 1).querySelector('input'), 'the field')
    type(cell(1, 1).querySelector('input'), 'typing')
    await sleep(0)
    assert.equal(key(cell(1, 1).querySelector('input'), 'z').defaultPrevented, false)
    await sleep(40)
    assert.equal(rows[0].props.n, 'mine')
  })

  it('does nothing where the page is only shown, nor from outside the view', async () => {
    await show({ readOnly: true })
    assert.equal(key(cell(0, 1), 'z').defaultPrevented, false)
    done()
    await show()
    await edit(0, 1, 'mine')
    const aside = window.document.body.appendChild(window.document.createElement('button'))
    assert.equal(key(aside, 'z').defaultPrevented, false)
    aside.remove()
    assert.equal(rows[0].props.n, 'mine')
  })
})

describe('Ctrl+A in a database', () => {
  it('chooses every cell and nothing around the table; emptied, it is one request and one step', async () => {
    await show()
    cell(1, 1).focus()
    assert.ok(key(cell(1, 1), 'a').defaultPrevented, 'the browser would take the page')
    await until(() => chosen() === 6, 'six cells')
    key(cell(1, 1), 'Delete', {})
    await until(() => rows.every((r) => !r.title && !r.props.n), 'empty')
    assert.equal(writes().length, 1)
    await sleep(30)
    key(cell(1, 1), 'z')
    await until(() => rows.every((r, i) => r.title === `Row ${i + 1}` && r.props.n === `note ${i + 1}`), 'all back')
    assert.equal(writes().length, 2)
  })

  it('in an open field it is the text first, then the table', async () => {
    await show()
    cell(0, 1).querySelector('[data-cell-edit]').click()
    await until(() => cell(0, 1).querySelector('input'), 'the field')
    const input = cell(0, 1).querySelector('input')
    input.setSelectionRange(2, 2)
    assert.equal(key(input, 'a').defaultPrevented, false)
    input.setSelectionRange(0, input.value.length)
    assert.ok(key(input, 'a').defaultPrevented)
    await until(() => chosen() === 6, 'six cells')
    assert.equal(writes().length, 0)
  })

  it('a guest, who may write one row at a time only, empties them one by one and gets no step for a row', async () => {
    await show({ role: 'guest' })
    await until(() => cell(0, 1).querySelector('[data-cell-edit]'), 'editing')
    key(cell(0, 1), 'a')
    await until(() => chosen() === 6, 'six cells')
    key(cell(0, 1), 'Delete', {})
    await until(() => rows.every((r) => !r.title && !r.props.n), 'empty')
    assert.equal(writes().filter((w) => w.path.endsWith('/rows/batch')).length, 0)
  })
})
