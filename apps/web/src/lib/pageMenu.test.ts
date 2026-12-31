// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/pageMenu.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { canRunOnPage, flyoutPlace, pageMenuEntries } from './pageMenu'

const page = (over = {}) => ({ kind: 'doc', scope: 'workspace', dividerBefore: false, ...over })
const top = (e) => e.flat().map((x) => (typeof x === 'string' ? x : `${x.sub}>`))
const sub = (e, name) => e.flat().find((x) => x.sub === name)?.groups.flat() ?? []
const all = (e) => e.flat().flatMap((x) => (typeof x === 'string' ? [x] : x.groups.flat()))

describe('the menu of a page', () => {
  it('shows the everyday items, and the rest in two submenus', () => {
    const e = pageMenuEntries({ page: page(), place: 'row' })
    assert.deepEqual(top(e), ['subpage', 'rename', 'duplicate', 'copyLink', 'move', 'share', 'aiAccess', 'export>', 'more>', 'delete'])
    assert.deepEqual(sub(e, 'export'), ['exportMd', 'exportZip', 'notion'])
    assert.deepEqual(sub(e, 'more'), ['favorite', 'pin', 'dividerAdd', 'sortByTitle', 'subfolder', 'subdatabase', 'template'])
  })

  it('has the same items in the same order over the page, plus what is about the open page and without the divider of the tree', () => {
    for (const kind of ['doc', 'collection', 'folder', 'canvas'])
      for (const scope of ['workspace', 'private']) {
        const row = pageMenuEntries({ page: page({ kind, scope }), place: 'row' })
        const head = pageMenuEntries({ page: page({ kind, scope }), place: 'head', canPrint: true })
        assert.deepEqual(top(head), top(row))
        assert.deepEqual(all(head).filter((x) => !['exportPdf', 'fullWidth', 'lock'].includes(x)), all(row).filter((x) => !x.startsWith('divider')))
        for (const e of [row, head]) assert.ok(sub(e, 'more').length <= 8)
      }
  })

  it('never lists an item twice and never an empty group', () => {
    for (const kind of ['doc', 'collection', 'folder', 'canvas'])
      for (const guest of [true, false])
        for (const readOnly of [true, false]) {
          const e = pageMenuEntries({ page: page({ kind, dividerBefore: true }), place: 'head', guest, readOnly, canPrint: true })
          const ids = all(e)
          assert.equal(new Set(ids).size, ids.length)
          for (const g of [...e, ...e.flat().flatMap((x) => (typeof x === 'string' ? [] : x.groups))]) assert.ok(g.length > 0)
        }
  })

  it('a line has its own three items, in the tree only', () => {
    const e = pageMenuEntries({ page: page({ dividerBefore: true }), place: 'row' })
    assert.deepEqual(sub(e, 'more').filter((x) => x.startsWith('divider')), ['dividerRename', 'dividerAi', 'dividerRemove'])
    assert.ok(!all(pageMenuEntries({ page: page({ dividerBefore: true }), place: 'head' })).includes('dividerAi'))
  })

  it('a quick note can be put into another page, by who may edit it', () => {
    const menu = (over) => all(pageMenuEntries({ page: page(), place: 'row', ...over }))
    assert.deepEqual(menu({ note: true }).filter((x) => !menu({}).includes(x)), ['addTo'])
    assert.ok(!menu({ note: true, readOnly: true }).includes('addTo'))
  })

  it('a guest gets only what the server allows a guest', () => {
    const e = pageMenuEntries({ page: page(), place: 'row', guest: true })
    assert.deepEqual(all(e), ['subpage', 'rename', 'copyLink', 'subfolder', 'fullWidth'])
    assert.deepEqual(all(pageMenuEntries({ page: page(), place: 'head', guest: true, readOnly: true })), ['copyLink'])
  })

  it('a private page is not shared or locked', () => {
    const mine = all(pageMenuEntries({ page: page({ scope: 'private' }), place: 'head' }))
    for (const id of ['share', 'lock']) assert.ok(!mine.includes(id), id)
  })

  it('what is only a command keeps the conditions it had in the menu', () => {
    const run = (id, over = {}, p = {}) => canRunOnPage(id, { page: page(p), guest: false, readOnly: false, canManage: true, ...over })
    assert.ok(run('canvas') && run('agentDefault') && run('lock') && run('fullWidth'))
    for (const id of ['canvas', 'agentDefault', 'lock', 'fullWidth']) assert.ok(!run(id, { guest: true }), id)
    assert.ok(!run('agentDefault', { canManage: false }))
    assert.ok(!run('agentDefault', {}, { kind: 'collection' }) && run('agentDefault', {}, { kind: 'folder' }))
    for (const id of ['agentDefault', 'lock']) assert.ok(!run(id, {}, { scope: 'private' }), id)
    assert.ok(!run('canvas', {}, { kind: 'collection' }) && !run('fullWidth', { readOnly: true }))
  })

  it('a page this person cannot edit offers no change over the page', () => {
    const ids = all(pageMenuEntries({ page: page(), place: 'head', readOnly: true }))
    for (const id of ['subpage', 'rename', 'move', 'delete', 'fullWidth', 'sortByTitle']) assert.ok(!ids.includes(id), id)
    for (const id of ['copyLink', 'duplicate', 'exportMd', 'lock', 'aiAccess']) assert.ok(ids.includes(id), id)
  })
})

describe('where a submenu opens', () => {
  const base = { menu: { left: 100, right: 340 }, itemTop: 200, width: 240, height: 300, view: { width: 1440, height: 900 } }
  it('right of the menu, level with its item', () => {
    assert.deepEqual(flyoutPlace(base), { left: 344, top: 200, maxHeight: 884 })
  })
  it('left when the window ends there', () => {
    assert.equal(flyoutPlace({ ...base, menu: { left: 1180, right: 1420 } }).left, 936)
  })
  it('moves up to stay inside, and never above the window', () => {
    assert.equal(flyoutPlace({ ...base, itemTop: 800 }).top, 592)
    assert.deepEqual(flyoutPlace({ ...base, height: 2000 }), { left: 344, top: 8, maxHeight: 884 })
  })
  it('in place of the list when there is room on neither side', () => {
    assert.equal(flyoutPlace({ ...base, menu: { left: 75, right: 315 }, view: { width: 390, height: 844 } }), null)
  })
})
