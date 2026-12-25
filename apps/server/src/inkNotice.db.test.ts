// The ink notice (docs/adr/2813-*) against the real server and real collab clients: every save of a page's
// ink tells the tabs that have the page open, within a second, with the version's time and nothing else.
// A page guest, who may not read ink, and a non-member are told nothing; a refused save tells nobody.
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

// The browser's provider, loaded by path (it resolves `yjs` to the same store path as the server).
const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadProvider(): Promise<any> {
  const req = createRequire(path.join(webDir, 'package.json'))
  const main = req.resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('[db] ink notice on the page collab document', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const collab = await import('./collab')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await loadProvider()
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  let port = 0
  let server: ReturnType<typeof createServer>
  const tabs: { close: () => void }[] = []
  let alice: U, bob: U, gwen: U, carol: U
  let pageId = ''
  before(async () => {
    ;[alice, bob, gwen, carol] = [await h.makeUser('Alice'), await h.makeUser('Bob'), await h.makeUser('Gwen'), await h.makeUser('Carol')]
    const ws = await h.makeWorkspace(alice, [bob])
    pageId = (await h.makeDocPage(ws.id, alice.id, 'Lecture', [{ type: 'paragraph', content: [{ type: 'text', text: 'body', styles: {} }] }] as never)).id
    await db.insert(schema.pageGrants).values({ pageId, userId: gwen.id, level: 'edit' })
    server = createServer((_r, s) => s.end())
    collab.attachCollab(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as AddressInfo).port
  })
  after(async () => {
    for (const t of tabs) t.close()
    await new Promise<void>((r) => server.close(() => r()))
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  async function until(cond: () => boolean, what: string, ms = 5000) {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  /** A browser tab with the page open: every stateless payload it receives, raw. */
  async function openTab(u: U, pageId: string, expectSync = true) {
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: u.cookie } })
      }
    }
    const tab = {
      payloads: [] as string[],
      synced: false,
      authFailed: false,
      notices: () => tab.payloads.filter((p) => JSON.parse(p)?.t === 'ink').length,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      socket: null as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      provider: null as any,
      close() {
        tab.provider?.destroy()
        tab.socket?.destroy()
      },
    }
    tab.socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, WebSocketPolyfill: CookieSocket, delay: 50, minDelay: 50, maxDelay: 200 })
    tab.provider = new HocuspocusProvider({
      websocketProvider: tab.socket,
      name: pageId,
      document: new Y.Doc(),
      token: 'cookie',
      broadcast: false,
      onStateless: ({ payload }: { payload: string }) => void tab.payloads.push(payload),
      onSynced: () => {
        tab.synced = true
      },
      onAuthenticationFailed: () => {
        tab.authFailed = true
      },
    })
    tabs.push(tab)
    if (expectSync) await until(() => tab.synced, 'the tab to sync')
    return tab
  }

  const save = (u: U, strokes: object[], expectedUpdatedAt: string | null) =>
    app.inject({ method: 'PUT', url: `/api/pages/${pageId}/ink`, headers: { cookie: u.cookie }, payload: { strokes, expectedUpdatedAt } })
  const stroke = (id: string) => ({ id, tool: 'pen', color: '#ef4444', size: 3, points: [1, 2, 0.5, 9, 9, 0.5] })

  it('a save reaches the open tabs of members within a second; guests and outsiders hear nothing', async () => {
    const [mac, tablet, guest] = [await openTab(bob, pageId), await openTab(alice, pageId), await openTab(gwen, pageId)]
    const outsider = await openTab(carol, pageId, false)
    await until(() => outsider.authFailed, 'the outsider to be refused')
    // the guest cannot read ink either way
    const read = await app.inject({ url: `/api/pages/${pageId}/ink`, headers: { cookie: gwen.cookie } })
    assert.ok([403, 404].includes(read.statusCode), read.body)

    const started = Date.now()
    const first = await save(alice, [stroke('s1')], null)
    assert.equal(first.statusCode, 200, first.body)
    const v1 = first.json().ink.updatedAt as string
    await until(() => mac.notices() === 1 && tablet.notices() === 1, 'the first stroke to be announced', 1000)
    assert.ok(Date.now() - started < 1000)
    assert.deepEqual(mac.payloads.filter((p) => JSON.parse(p).t === 'ink'), [JSON.stringify({ t: 'ink', v: v1 })])

    // a save on top of an old version is refused and announces nothing; clearing is announced
    assert.equal((await save(bob, [stroke('s2')], null)).statusCode, 412)
    const cleared = await save(bob, [], v1)
    assert.equal(cleared.statusCode, 200, cleared.body)
    await until(() => mac.notices() === 2, 'the cleared ink to be announced', 1000)
    await new Promise((r) => setTimeout(r, 300))
    assert.deepEqual([mac.notices(), tablet.notices(), guest.notices(), outsider.notices()], [2, 2, 0, 0])
    assert.ok(!guest.payloads.some((p) => p.includes('ink')))
  })
})
