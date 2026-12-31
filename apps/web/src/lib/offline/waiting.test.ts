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
import {
  _setStoreFactoryForTests,
  adoptUser,
  connectOutbox,
  getStore,
  listRecovery,
  offlineStatus,
  openPageCopy,
  outbox,
  refreshCounts,
  setOfflineEnabled,
  wipeOffline,
} from './runtime'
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

describe('a page its author never got to send, on a device somebody else uses since (docs/adr/3042-*)', () => {
  const nothing = { pendingPages: 0, waiting: [], recovery: 0, refused: null, docs: 0, bytes: 0 }
  const shown = () => {
    const s = offlineStatus()
    return Object.fromEntries(Object.keys(nothing).map((k) => [k, s[k]]))
  }

  it('is not even counted for them, survives all they can do, and goes up when its author is back', async () => {
    await start([])
    connectOutbox(null)
    await outbox.create({ wsId: 'w1', kind: 'doc', title: 'Secret', lines: ['text'] })
    const store = await getStore()
    await store.addRecovery({ userId: 'u', pageId: 'x', wsId: 'w1', title: 'Kept', reason: 'unplaced', state: edit(), createdAt: Date.now() })
    await refreshCounts()
    assert.equal(offlineStatus().pendingPages, 1)
    await wipeOffline('expired')
    assert.deepEqual(shown(), nothing, 'on the sign-in screen')

    await adoptUser({ id: 'other' })
    await refreshCounts()
    assert.deepEqual(shown(), nothing)
    assert.equal(banner(), '')
    assert.deepEqual(await listRecovery(), [])
    assert.deepEqual(outbox.mergeInto('w1', []), [])
    assert.equal(outbox.list().length, 0)

    // "Delete now", the setting off, signing out
    await wipeOffline()
    await adoptUser({ id: 'other' })
    await setOfflineEnabled(false)
    await adoptUser({ id: 'other' })
    assert.deepEqual(shown(), nothing)
    await wipeOffline()

    const sent: string[] = []
    connectOutbox({
      create: async (input) => {
        sent.push(input.title)
        const { clientPageId } = await import('@inkling/shared')
        return { id: clientPageId('u', input.clientKey), workspaceId: input.workspaceId, title: input.title, kind: 'doc', parentId: null, deletedAt: null }
      },
      update: async () => {},
      trash: async () => {},
      upload: async ({ pageId, wsId }) => {
        const doc = new Y.Doc()
        const copy = await openPageCopy({ pageId, wsId, doc, session: 'up', background: true })
        await copy.load()
        sent.push(doc.getXmlFragment('document').toString().replace(/<[^>]*>/g, ''))
        await copy.acked()
        copy.dispose()
        return 'sent'
      },
    })
    await adoptUser({ id: 'u' })
    for (let i = 0; i < 100 && (sent.length < 2 || outbox.list().length); i++) await new Promise((r) => setTimeout(r, 10))
    await refreshCounts()
    assert.deepEqual(sent, ['Secret', 'text'])
    assert.equal((await listRecovery())[0].title, 'Kept', 'and what could not be placed can be brought back')
    assert.equal(await getStore(), null, 'the setting they find is still off: nothing new is kept')
    assert.equal(await openPageCopy({ pageId: 'other-page', wsId: 'w1', doc: new Y.Doc(), session: 't' }), null)
    const { deleteRecovery } = await import('./runtime')
    await deleteRecovery((await listRecovery())[0].id)
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual(await store.listDocs('u'), [], 'and the copy made for sending is gone too')
    connectOutbox(null)
    await wipeOffline()
  })
})

describe('a device without a database', () => {
  it('gets one with the setting on, and none with it off', async () => {
    let made = 0
    const factory = async () => {
      made++
      return createMemoryStore()
    }
    _setStoreFactoryForTests(factory, false, false)
    await adoptUser({ id: 'u' })
    await wipeOffline()
    assert.equal(made, 0)
    _setStoreFactoryForTests(factory, true, false)
    await adoptUser({ id: 'u' })
    assert.equal(made, 1)
    assert.equal(await (await getStore()).owner(), 'u')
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
