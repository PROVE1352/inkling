// Open tabs of a page that goes to the trash (docs/adr/2617-*): what they typed before is stored when the
// request answers, nothing they type afterwards is applied (subpages included), and after a restore the
// same tab writes again and what it typed meanwhile arrives.
// The clients are real Hocuspocus providers over a socket, as in restrictedMode/purgeConnections.db.test.ts.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadProvider(): Promise<any> {
  const req = createRequire(path.join(webDir, 'package.json'))
  const main = req.resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('[db] open tabs of a trashed page', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq } = await import('drizzle-orm')
  const collab = await import('./collab')
  const { applyStoredState } = await import('./yState')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await loadProvider()
  const app = await h.buildTestApp()

  let port = 0
  let server: ReturnType<typeof createServer>
  const open: { provider: { destroy: () => void }; socket: { destroy: () => void } }[] = []

  before(async () => {
    server = createServer((_r, s) => s.end())
    collab.attachCollab(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as AddressInfo).port
  })
  after(async () => {
    for (const c of open) {
      c.provider.destroy()
      c.socket.destroy()
    }
    await new Promise<void>((r) => server.close(() => r()))
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  const until = async (cond: () => boolean, what: string, ms = 5000) => {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  function openTab(cookie: string, pageId: string) {
    const doc = new Y.Doc()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tab = { doc, denied: [] as string[], synced: false, provider: null as any, socket: null as any }
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } })
      }
    }
    tab.socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, WebSocketPolyfill: CookieSocket, delay: 50, minDelay: 50, maxDelay: 200 })
    tab.provider = new HocuspocusProvider({
      websocketProvider: tab.socket,
      name: pageId,
      document: doc,
      token: 'cookie',
      broadcast: false,
      onSynced: () => (tab.synced = true),
      onAuthenticationFailed: ({ reason }: { reason: string }) => tab.denied.push(reason),
    })
    open.push(tab)
    return tab
  }

  type Doc = InstanceType<typeof Y.Doc>
  const xml = (doc: Doc | undefined) => doc?.getXmlFragment('document').toString() ?? ''
  const live = (id: string) => xml(collab.hocuspocus.documents.get(id))
  /** Appends to the page's first text. */
  function typeText(doc: Doc, text: string): void {
    const find = (n: unknown): InstanceType<typeof Y.XmlText> | null => {
      if (n instanceof Y.XmlText) return n
      if (n instanceof Y.XmlElement || n instanceof Y.XmlFragment) {
        for (const c of n.toArray()) {
          const hit = find(c)
          if (hit) return hit
        }
      }
      return null
    }
    const t = find(doc.getXmlFragment('document'))
    assert.ok(t, 'the page has a text')
    t.insert(t.length, text)
  }
  async function stored(id: string): Promise<string> {
    const [row] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id))
    const doc = new Y.Doc()
    applyStoredState(doc, row.state)
    return xml(doc)
  }
  const para = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }] as never

  it('stores what was typed, refuses what follows, and writes again after a restore', async () => {
    const o = await h.makeUser('trash-owner')
    const m = await h.makeUser('trash-member')
    const ws = await h.makeWorkspace(o, [m])
    const parent = await h.makeDocPage(ws.id, o.id, 'Parent', para('parent'))
    const child = await h.makeDocPage(ws.id, o.id, 'Child', para('child'))
    await db.update(schema.pages).set({ parentId: parent.id }).where(eq(schema.pages.id, child.id))
    const other = await h.makeDocPage(ws.id, o.id, 'Other', para('other'))
    const req = (method: 'POST' | 'DELETE', url: string) => app.inject({ method, url: `/api${url}`, headers: { cookie: o.cookie } })

    const onParent = openTab(m.cookie, parent.id)
    const onChild = openTab(m.cookie, child.id)
    const onOther = openTab(m.cookie, other.id)
    await until(() => onParent.synced && onChild.synced && onOther.synced, 'the tabs synced')

    typeText(onChild.doc, ' before')
    await until(() => live(child.id).includes('before'), 'the edit reached the server')
    assert.equal((await stored(child.id)).includes('before'), false, 'still inside the store debounce')

    const gone = await req('DELETE', `/pages/${parent.id}`)
    assert.equal(gone.statusCode, 204, gone.body)
    assert.ok((await stored(child.id)).includes('before'), 'stored when the request answers')
    await until(() => onParent.provider.authorizedScope === 'readonly' && onChild.provider.authorizedScope === 'readonly', 'both tabs told they are read-only')

    typeText(onChild.doc, ' during')
    typeText(onOther.doc, ' elsewhere')
    await until(() => live(other.id).includes('elsewhere'), 'another page still takes edits')
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(live(child.id).includes('during'), false, 'a trashed page takes no edits')
    assert.ok(onChild.provider.unsyncedChanges > 0, 'the tab knows the edit is not saved')

    const late = openTab(m.cookie, child.id)
    await until(() => late.denied.length > 0, 'a new tab is refused')

    const back = await req('POST', `/pages/${parent.id}/restore`)
    assert.equal(back.statusCode, 200, back.body)
    await until(() => live(child.id).includes('during'), 'the same tab writes again, with what it typed meanwhile')
    assert.equal(onChild.provider.authorizedScope, 'read-write')
    assert.deepEqual(onChild.denied, [])
    typeText(onParent.doc, ' after')
    await until(() => live(parent.id).includes('after'), 'the parent takes edits again')
  })
})
