// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// A page guest opens a database shared with them (docs/adr/2146-*). The server, CollectionView and the cells were
// ready in 0.17, but PageView kept its "not for guests" branch until 0.29, so nobody ever reached them: this draws
// the page itself, as a guest and as a member.
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { prerender } from 'react-dom/static.edge'
import { MemoryRouter, Outlet, Route, Routes } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { HIDDEN_RELATION_TARGET } from '@inkling/shared'
import { setLocaleChoice } from '../i18n'

// the page's modules import stylesheets
registerHooks({ load: (url, ctx, next) => (/\.css(\?|$)/.test(url) ? { format: 'module', source: 'export default {}', shortCircuit: true } : next(url, ctx)) })
// modules on the way touch the DOM when loaded: a minimal stand-in
const noopEl = { classList: { toggle() {}, add() {}, remove() {} }, style: {}, setAttribute() {}, dataset: {}, appendChild() {} }
globalThis.document ??= { documentElement: noopEl, body: noopEl, head: noopEl, createElement: () => ({ ...noopEl }), addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [] }
globalThis.window ??= globalThis
globalThis.location ??= { origin: 'http://localhost', pathname: '/', search: '', hash: '' }
globalThis.history ??= { state: { idx: 0 }, length: 1 }
globalThis.addEventListener ??= () => {}
globalThis.removeEventListener ??= () => {}
globalThis.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
const { PageView } = await import('./PageView')

setLocaleChoice('en')

const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`
const [WS, DB, ROW, ME, FRIEND] = [id('aa'), id('c1'), id('d1'), id('e1'), id('f1')]
const meta = (pageId: string, title: string, kind: string, parentId: string | null) => ({
  id: pageId, workspaceId: WS, parentId, title, icon: null, coverUrl: null, kind, scope: 'shared', sortOrder: 0, fullWidth: false,
  updatedAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-12-01T00:00:00.000Z',
})
const fields = [
  { id: 'st', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do', color: 'gray' }] },
  { id: 'who', name: 'Owner', type: 'person' },
  { id: 'v', name: 'Votes', type: 'votes' },
  { id: 'day', name: 'Day', type: 'date' },
  { id: 'rel', name: 'Client', type: 'relation', relation: { targetPageId: HIDDEN_RELATION_TARGET } },
  { id: 'place', name: 'Place', type: 'relation', relation: { targetPageId: id('c2') } },
]
const configs = { board: { groupByFieldId: 'st' }, calendar: { dateFieldId: 'day' }, timeline: { startFieldId: 'day' }, chart: { chart: { kind: 'bar', groupBy: { field: 'st' } } }, form: { form: { fields: [{ fieldId: 'title', required: true }, { fieldId: 'who', required: true }] } } }

const LAYOUT = new Proxy({}, { get: () => () => {} })

async function draw(role: 'guest' | 'member', type: string, level: 'view' | 'edit' = 'edit') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const page = meta(DB, 'Event plan', 'collection', null)
  qc.setQueryData(['me'], { id: ME, name: 'Gina', email: 'g@example.com' })
  qc.setQueryData(['workspaces'], [{ id: WS, name: 'W', role }])
  qc.setQueryData(['pages', WS], [page, meta(ROW, 'Order banners', 'doc', DB)])
  qc.setQueryData(['pageLock', DB], { pageId: DB, locked: false, canEdit: level === 'edit', canComment: true, level })
  qc.setQueryData(['collection', DB], {
    collection: { pageId: DB, fields, views: [{ id: 'v1', name: 'Tasks', type, config: configs[type] ?? {}, sortOrder: 0 }] },
    rows: [{ ...meta(ROW, 'Order banners', 'doc', DB), props: { st: 'todo', who: FRIEND, v: 3, day: '2026-12-25', rel: [] } }],
    people: { [FRIEND]: 'Mia Friend' },
  })
  const errors: unknown[] = []
  // waits for the views, which are loaded when shown
  const { prelude } = await prerender(
    createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, { initialEntries: [`/w/${WS}/p/${DB}`] }, createElement(Routes, null, createElement(Route, { element: createElement(Outlet, { context: LAYOUT }) }, createElement(Route, { path: '/w/:wsId/p/:pageId', element: createElement(PageView) }))))),
    { onError: (e) => void errors.push(e) },
  )
    const html = await new Response(prelude).text()
  qc.clear() // its timers would keep the test running
  assert.deepEqual(errors, [])
  return html
}

/** Only in the page of someone who may set the database up, and of a member who may vote. */
const FOR_MEMBERS = [/aria-label="New view"/, /aria-label="View menu"/, />Properties</, /Sort &amp; filter/, /aria-label="Edit properties"/, /title="Click to sort"/, /My votes/, /aria-label="Vote for/]

describe('a guest on the page of a shared database', () => {
  for (const type of ['table', 'list', 'board', 'gallery', 'calendar', 'timeline']) {
    it(`${type}: the rows, a new row, and nothing of what is for members`, async () => {
      const [guest, member] = [await draw('guest', type), await draw('member', type)]
      // the calendar shows this month, whenever that is
      if (type !== 'calendar') assert.match(guest, /Order banners/)
      assert.match(guest, />New row</)
      for (const mark of FOR_MEMBERS) assert.doesNotMatch(guest, mark)
      // the marks are the real ones: a member's page has them
      for (const mark of FOR_MEMBERS.slice(0, 4)) assert.match(member, mark)
      assert.doesNotMatch(await draw('guest', type, 'view'), />New row</)
    })
  }

  it('table: a cell is edited, but not a person, nor a link into a database the guest cannot open', async () => {
    const [guest, member] = [await draw('guest', 'table'), await draw('member', 'table')]
    for (const mark of FOR_MEMBERS) assert.match(member, mark)
    const names = ['Title', ...fields.map((f) => f.name)]
    const editable = (html: string) => html.split('role="gridcell"').slice(1).flatMap((cell, i) => (/data-cell-(edit|input)|<input/.test(cell) ? [names[i]] : []))
    assert.deepEqual(editable(member), names.filter((n) => n !== 'Client'))
    assert.deepEqual(editable(guest), ['Title', 'Status', 'Day', 'Place'])
    assert.match(guest, /Mia Friend/, 'the name comes with the rows')
    assert.deepEqual(editable(await draw('guest', 'table', 'view')), ['Title'], 'to open the row')
  })

  it('chart: says that it is for members instead of asking for it', async () => {
    assert.match(await draw('guest', 'chart'), /Guests don’t see charts/)
    assert.doesNotMatch(await draw('member', 'chart'), /Guests don’t see charts/)
  })

  it('form: asks for no person, and has no button for someone who may only read', async () => {
    const guest = await draw('guest', 'form')
    assert.match(guest, /type="submit"/)
    assert.match(guest, /for="fq-title"/)
    assert.doesNotMatch(guest, /for="fq-who"|Edit form/)
    assert.match(await draw('member', 'form'), /for="fq-who"/)
    const reader = await draw('guest', 'form', 'view')
    assert.doesNotMatch(reader, /type="submit"/)
    assert.match(reader, /You can only view this database/)
  })
})
