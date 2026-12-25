// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Pages left with unsent edits are named while online (docs/adr/2780-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router'
import * as Y from 'yjs'
import { setLocaleChoice } from '../../i18n'
import { nothingToShow } from './decide'
import { OfflineBanner } from './OfflineBanner'
import { _setStoreFactoryForTests, adoptUser, offlineStatus, openPageCopy, refreshCounts, wipeOffline } from './runtime'
import { createMemoryStore } from './store'

setLocaleChoice('en')

const HOUR = 3_600_000
const banner = () =>
  renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/w/w1'] },
      createElement(Routes, null, createElement(Route, { path: '/w/:wsId', element: createElement(OfflineBanner) })),
    ),
  )
const links = () => [...banner().matchAll(/data-testid="offline-waiting-link"[^>]*href="([^"]+)"/g)].map((m) => m[1])

function edit() {
  const doc = new Y.Doc()
  doc.getMap('m').set('k', 1)
  return Y.encodeStateAsUpdate(doc)
}

/** a store another run of the app left behind: `ages` = how long ago each page was last edited */
async function start(pages: { id: string; title: string; age: number; sent?: boolean }[]) {
  await wipeOffline()
  let at = Date.now()
  const store = createMemoryStore({ now: () => at })
  await store.claim('u')
  for (const p of pages) {
    at = Date.now() - p.age
    await store.append('u', p.id, edit(), {
      wsId: 'w1',
      title: p.title,
      ...(p.sent ? {} : { local: { session: 's', count: 1, client: 1, schema: 1 } }),
    })
  }
  at = Date.now()
  _setStoreFactoryForTests(async () => store)
  await adoptUser({ id: 'u' })
  await refreshCounts()
  return store
}

describe('edits that wait on this device', () => {
  it('shows a line with links while online, latest first, and nothing for uploaded pages', async () => {
    await start([
      { id: 'a', title: 'Older', age: 3 * HOUR },
      { id: 'b', title: 'Newer', age: HOUR },
      { id: 'c', title: 'Sent', age: HOUR, sent: true },
    ])
    assert.equal(offlineStatus().offline, false)
    const html = banner()
    assert.match(html, /2 pages have edits only on this device/)
    assert.deepEqual(links(), ['/w/w1/p/b', '/w/w1/p/a'])
    assert.doesNotMatch(html, /Sent/)
  })

  it('a page that is open is not listed, and comes back when it closes without uploading', async () => {
    await start([{ id: 'a', title: 'A', age: HOUR }])
    assert.deepEqual(links(), ['/w/w1/p/a'])
    const copy = await openPageCopy({ pageId: 'a', wsId: 'w1', doc: new Y.Doc(), session: 't' })
    assert.equal(banner(), '')
    await copy.load()
    copy.dispose()
    await copy.flush()
    await refreshCounts()
    assert.deepEqual(links(), ['/w/w1/p/a'])
  })

  it('once uploaded the line goes away', async () => {
    await start([{ id: 'a', title: 'A', age: HOUR }])
    const copy = await openPageCopy({ pageId: 'a', wsId: 'w1', doc: new Y.Doc(), session: 't' })
    await copy.load()
    await copy.acked()
    copy.dispose()
    await copy.flush()
    await refreshCounts()
    assert.equal(banner(), '')
  })

  it('an edit written a moment ago (another tab is sending it) is not reported yet', async () => {
    await start([{ id: 'a', title: 'A', age: 0 }])
    assert.equal(offlineStatus().pendingPages, 1)
    assert.equal(banner(), '')
    await wipeOffline()
  })
})

describe('a page when the line drops', () => {
  it('keeps its editor once it was loaded, also on the first visit', () => {
    assert.equal(nothingToShow({ hadCopy: false, loaded: true, unreachable: true }), false)
    assert.equal(nothingToShow({ hadCopy: true, loaded: false, unreachable: true }), false)
    assert.equal(nothingToShow({ hadCopy: false, loaded: false, unreachable: true }), true)
    assert.equal(nothingToShow({ hadCopy: false, loaded: false, unreachable: false }), false)
  })
})
