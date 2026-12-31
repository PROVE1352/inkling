// Open pages and sidebars when roles, limits and places change (docs/adr/3015-*): who no longer sees a page loses its connection,
// who still does keeps it, and everyone whose list of pages changed is told. Prints how long it takes. The clients are real
// Hocuspocus providers over a socket.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitSockets.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
// each tab comes from an address of its own: the limit of sockets for one address is not what is tested
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limit-sockets-${process.pid}`

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
mkdirSync(path.join(process.env.DATA_DIR!, 'uploads'), { recursive: true })

const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadProvider(): Promise<any> {
  const req = createRequire(path.join(webDir, 'package.json'))
  const main = req.resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('[db] open pages and sidebars when roles, limits and places change', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const collab = await import('./collab')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await loadProvider()
  const kit = await import('./sweepKit')
  const apps = await kit.sweepApps()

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
    await apps.close()
    await closeDb()
  })

  const until = async (cond: () => boolean, what: string, ms = 5000) => {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  let tabs = 0
  function openTab(cookie: string, pageId: string) {
    const n = ++tabs
    const doc = new Y.Doc()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tab = { doc, denied: [] as string[], synced: false, told: [] as string[], provider: null as any, socket: null as any }
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie, 'x-forwarded-for': `203.0.${(n % 250) + 1}.${(n * 7) % 250}` } })
      }
    }
    tab.socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, WebSocketPolyfill: CookieSocket, delay: 50, minDelay: 50, maxDelay: 200 })
    tab.provider = new HocuspocusProvider({
      websocketProvider: tab.socket,
      name: pageId,
      document: doc,
      token: 'cookie',
      broadcast: false,
      onStateless: ({ payload }: { payload: string }) => tab.told.push(payload),
      onSynced: () => (tab.synced = true),
      onAuthenticationFailed: ({ reason }: { reason: string }) => tab.denied.push(reason),
    })
    open.push(tab)
    return tab
  }


  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Json = Record<string, any>
  const ok = async (u: U, method: string, url: string, payload?: unknown): Promise<Json> => {
    const a = /\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app
    const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return r.body ? (r.json() as Json) : {}
  }
  const conns = (pageId: string, u: U) =>
    (collab.hocuspocus.documents.get(pageId)?.getConnections() ?? []).filter((c) => (c.context as { userId?: string } | undefined)?.userId === u.id).length

  /** owner, kim (has the role), lee (has not), a folder with a page, everybody's tab open on the page and on their inbox */
  async function scene() {
    const [owner, kim, lee, guest] = await Promise.all(['Owner', 'Kim', 'Lee', 'Guest'].map((n) => h.makeUser(n)))
    const ws = (await h.makeWorkspace(owner, [kim, lee])).id
    const role = (await ok(owner, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(owner, 'PUT', `/workspaces/${ws}/members/${kim.id}/roles`, { roleIds: [role] })
    const page = async (title: string, parentId?: string): Promise<string> => (await ok(owner, 'POST', '/pages', { workspaceId: ws, title, ...(parentId ? { parentId } : {}) })).page.id
    const folder = await page('Folder')
    const id = await page('Page', folder)
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${id}, ${guest.id}, 'view')`)
    const tabs = { owner: openTab(owner.cookie, id), kim: openTab(kim.cookie, id), lee: openTab(lee.cookie, id), guest: openTab(guest.cookie, id) }
    const inbox = { kim: openTab(kim.cookie, `inbox:${kim.id}`), lee: openTab(lee.cookie, `inbox:${lee.id}`) }
    await until(() => Object.values(tabs).every((t) => t.synced) && Object.values(inbox).every((t) => t.synced), 'all tabs')
    const access = (t: { told: string[] }) => t.told.filter((x) => x.includes('"t":"access"')).length
    return { owner, kim, lee, guest, ws, role, page, folder, id, tabs, inbox, access }
  }
  /** Milliseconds until `cond` holds, from before the change is asked for. */
  const took = async (change: () => Promise<unknown>, cond: () => boolean, what: string) => {
    const t0 = performance.now()
    const done = change()
    await until(cond, what)
    const ms = performance.now() - t0
    await done
    return Math.round(ms)
  }
  const times: Record<string, number[]> = {}
  const note = (what: string, ms: number) => (times[what] ??= []).push(ms)
  after(() => console.log(`cut after (ms, with the request): ${JSON.stringify(times)}`))

  it('no role anywhere: a page moved out of the folder a guest was invited to is closed for the guest, for nobody else', async () => {
    const s = await scene()
    await db.execute(sql`UPDATE page_grants SET page_id = ${s.folder} WHERE page_id = ${s.id}`)
    await ok(s.owner, 'PATCH', `/pages/${s.id}`, { parentId: null })
    await until(() => s.tabs.guest.denied.length > 0, 'the guest to be cut')
    assert.equal(conns(s.id, s.guest), 0)
    assert.deepEqual([conns(s.id, s.lee), conns(s.id, s.kim)], [1, 1])
  })

  it('rights of one person asked for many times in a row are read once more, not each time', async () => {
    const { refreshUserAccess } = await import('./liveAccess')
    const [a, b] = [await h.makeUser('A'), await h.makeUser('B')]
    const runs = Array.from({ length: 50 }, (_, i) => refreshUserAccess(i % 2 ? a.id : b.id, a.id))
    assert.equal(new Set(runs).size, 2)
    await Promise.all(runs)
    assert.ok(!runs.includes(refreshUserAccess(a.id, a.id)), 'a finished run answers nobody')
  })

  it('limiting a folder closes the pages in it for everyone who no longer sees them, and only for them', async () => {
    const s = await scene()
    note('limit set', await took(() => ok(s.owner, 'PUT', `/pages/${s.folder}/limit`, { roleIds: [s.role] }), () => s.tabs.lee.denied.length > 0 && s.tabs.guest.denied.length > 0, 'lee and the guest to be cut'))
    assert.deepEqual([conns(s.id, s.lee), conns(s.id, s.guest)], [0, 0])
    assert.deepEqual([s.tabs.kim.denied, s.tabs.owner.denied], [[], []])
    assert.deepEqual([conns(s.id, s.kim), conns(s.id, s.owner)], [1, 1])
    await until(() => s.access(s.inbox.lee) > 0, 'the sidebar of lee to be told')
    // nor back in through the socket
    const again = openTab(s.lee.cookie, s.id)
    await until(() => again.denied.length > 0, 'the new tab to be refused')
    assert.equal(again.synced, false)
  })

  it('taking a role, deleting it, taking an invitation back', async () => {
    const s = await scene()
    await ok(s.owner, 'PUT', `/pages/${s.folder}/limit`, { roleIds: [s.role] })
    note('role taken', await took(() => ok(s.owner, 'PUT', `/workspaces/${s.ws}/members/${s.kim.id}/roles`, { roleIds: [] }), () => s.tabs.kim.denied.length > 0, 'kim to be cut'))
    await until(() => s.access(s.inbox.kim) > 0, 'the sidebar of kim')

    const b = await scene()
    await ok(b.owner, 'PUT', `/pages/${b.folder}/limit`, { roleIds: [b.role] })
    note('role deleted', await took(() => ok(b.owner, 'DELETE', `/roles/${b.role}`), () => b.tabs.kim.denied.length > 0, 'kim to be cut'))

    const c = await scene()
    const none = (await ok(c.owner, 'POST', `/workspaces/${c.ws}/roles`, { name: 'None' })).role.id
    await ok(c.owner, 'PUT', `/pages/${c.id}/access`, { userId: c.lee.id, level: 'edit' })
    await until(() => conns(c.id, c.lee) === 0 || !c.tabs.lee.denied.length, 'settled')
    await ok(c.owner, 'PUT', `/pages/${c.id}/limit`, { roleIds: [none] })
    const lee = openTab(c.lee.cookie, c.id)
    await until(() => lee.synced, 'lee, invited, to be in')
    note('invitation taken back', await took(() => ok(c.owner, 'DELETE', `/pages/${c.id}/access/${c.lee.id}`), () => lee.denied.length > 0, 'lee to be cut'))
  })

  it('moving a page under a limit, by a route that does nothing about sockets itself (docs/adr/2721-*)', async () => {
    const s = await scene()
    const vault = await s.page('Vault')
    await ok(s.owner, 'PUT', `/pages/${vault}/limit`, { roleIds: [s.role] })
    const before = s.access(s.inbox.lee)
    note('moved', await took(() => ok(s.owner, 'PATCH', `/pages/${s.folder}`, { parentId: vault }), () => s.tabs.lee.denied.length > 0, 'lee to be cut'))
    assert.deepEqual(s.tabs.kim.denied, [])
    await until(() => s.access(s.inbox.lee) > before, 'the sidebar of lee')
    // and by a statement no route knows of, as long as it bumps the access version
    const b = await scene()
    const cellar = await b.page('Cellar')
    await ok(b.owner, 'PUT', `/pages/${cellar}/limit`, { roleIds: [b.role] })
    const { bumpAcl } = await import('./aclVersion')
    note('any transaction', await took(() => db.transaction(async (tx) => {
      await bumpAcl(tx, b.ws)
      await tx.execute(sql`UPDATE pages SET parent_id = ${cellar} WHERE id = ${b.folder}`)
    }), () => b.tabs.lee.denied.length > 0, 'lee to be cut'))
  })

  it('moving a page under a lock takes the right to edit from who has it open (docs/adr/2721-*)', async () => {
    const s = await scene()
    const locked = await s.page('Locked')
    await ok(s.owner, 'PUT', `/pages/${locked}/lock`, { locked: true })
    const edits = () => (collab.hocuspocus.documents.get(s.id)?.getConnections() ?? []).find((c) => (c.context as { userId?: string }).userId === s.lee.id)?.readOnly === false
    assert.equal(edits(), true)
    await ok(s.owner, 'PATCH', `/pages/${s.folder}`, { parentId: locked })
    await until(() => conns(s.id, s.lee) === 1 && !edits(), 'lee to read only')
    assert.deepEqual(s.tabs.lee.denied, [])
  })

  it('a connection that opens while the role is taken does not keep the old right', async () => {
    const s = await scene()
    await ok(s.owner, 'PUT', `/pages/${s.folder}/limit`, { roleIds: [s.role] })
    for (let i = 0; i < 12; i++) {
      await ok(s.owner, 'PUT', `/workspaces/${s.ws}/members/${s.kim.id}/roles`, { roleIds: [s.role] })
      const tab = openTab(s.kim.cookie, s.id)
      await new Promise((r) => setTimeout(r, i * 4))
      await ok(s.owner, 'PUT', `/workspaces/${s.ws}/members/${s.kim.id}/roles`, { roleIds: [] })
      await until(() => tab.denied.length > 0, `attempt ${i}: kim to be refused or cut`)
      assert.equal(conns(s.id, s.kim), 0, `attempt ${i}`)
      tab.provider.destroy()
      tab.socket.destroy()
    }
  })

  it('getting a page back: told at once, and a new tab opens it', async () => {
    const s = await scene()
    await ok(s.owner, 'PUT', `/pages/${s.folder}/limit`, { roleIds: [s.role] })
    await until(() => s.access(s.inbox.lee) > 0, 'told of the loss')
    const n = s.access(s.inbox.lee)
    await ok(s.owner, 'PUT', `/workspaces/${s.ws}/members/${s.lee.id}/roles`, { roleIds: [s.role] })
    await until(() => s.access(s.inbox.lee) > n, 'told of the gain')
    const tab = openTab(s.lee.cookie, s.id)
    await until(() => tab.synced, 'lee to be in')
  })

  it('no message on any socket carries a title, a text or the id of a hidden page', async () => {
    const s = await scene()
    await ok(s.owner, 'PUT', `/pages/${s.folder}/limit`, { roleIds: [s.role] })
    await until(() => s.tabs.lee.denied.length > 0, 'lee to be cut')
    const other = await s.page('Open page')
    const tab = openTab(s.lee.cookie, other)
    await until(() => tab.synced, 'the open page')
    const all = [s.inbox.lee, tab, s.tabs.lee]
    const from = all.map((t) => t.told.length)
    await ok(s.owner, 'POST', `/pages/${s.id}/comments`, { blockId: 'b', body: 'zzsaid', mentionUserIds: [s.lee.id, s.kim.id] })
    await ok(s.owner, 'PATCH', `/pages/${s.id}`, { title: 'zztitle' })
    await ok(s.owner, 'DELETE', `/pages/${s.id}`)
    await ok(s.owner, 'POST', `/pages/${s.id}/restore`)
    await (await import('./notify/engine')).flushNotifications()
    await until(() => s.inbox.kim.told.some((x) => x.includes('notifications')), 'kim, who may see it, to hear of it')
    await new Promise((r) => setTimeout(r, 300))
    const heard = all.flatMap((t, i) => t.told.slice(from[i]))
    assert.deepEqual(heard.filter((x) => /zz/.test(x) || x.includes(s.id) || x.includes(s.folder) || x.includes('notifications')), [])
  })
})
