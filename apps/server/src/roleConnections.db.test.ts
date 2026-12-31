// An open page after its reader's or writer's role changed (docs/adr/2721-*): an admin made a member no longer
// writes the locked page that is open in their tab, a member made an admin writes it without a reload, and
// the same for every other way a role changes (ownership transfer, a guest who joins, an accepted invitation,
// the page owner of a lock, an owner's account deleted). Other people, other workspaces and pages whose rights
// stay the same keep their connection. The clients are real Hocuspocus providers over a socket.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-role-${process.pid}`
delete process.env.TRUST_PROXY // the default believes this machine: each tab comes from an address of its own (one may open 30 sockets in 10 s)

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { after, afterEach, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
mkdirSync(path.join(process.env.DATA_DIR!, 'uploads'), { recursive: true })

const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadProvider(): Promise<any> {
  const req = createRequire(path.join(webDir, 'package.json'))
  const main = req.resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('[db] open pages of someone whose role changes', { skip: !HAS_DB }, async () => {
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
  let tabs = 0
  afterEach(() => {
    for (const c of open.splice(0)) {
      c.provider.destroy()
      c.socket.destroy()
    }
  })
  after(async () => {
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
    const address = `203.0.113.${1 + (tabs++ % 250)}`
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tab = { doc, denied: [] as string[], synced: false, provider: null as any, socket: null as any }
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie, 'x-forwarded-for': address } })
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
  type U = Awaited<ReturnType<typeof h.makeUser>>
  const req = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const ok = async (u: U, method: string, url: string, payload?: unknown) => {
    const res = await req(u, method, url, payload)
    assert.ok(res.statusCode < 300, `${method} ${url}: ${res.statusCode} ${res.body}`)
    return res.body ? res.json() : {}
  }
  const lock = (u: U, pageId: string) => ok(u, 'PUT', `/pages/${pageId}/lock`, { locked: true })
  const setRole = (o: U, ws: string, u: U, role: string) => ok(o, 'PATCH', `/workspaces/${ws}/members/${u.id}`, { role })
  type Tab = ReturnType<typeof openTab>
  /** Opens a page in a tab whose socket counts its closes. */
  async function tabOn(u: U, pageId: string, scope: 'read-write' | 'readonly'): Promise<Tab & { closes: () => number }> {
    const tab = openTab(u.cookie, pageId)
    let closes = 0
    tab.socket.on('close', () => closes++)
    await until(() => tab.synced && tab.provider.authorizedScope === scope, `${u.name} opened the page ${scope}`)
    return Object.assign(tab, { closes: () => closes })
  }
  const settle = () => new Promise((r) => setTimeout(r, 300))
  /** What is typed in the tab from now on is not applied, and the tab knows. */
  async function refused(tab: Tab, pageId: string, word: string): Promise<void> {
    typeText(tab.doc, ` ${word}`)
    await settle()
    assert.equal(live(pageId).includes(word), false, `"${word}" was applied`)
    await until(() => tab.provider.authorizedScope === 'readonly', 'the tab is told that it is read-only')
    assert.ok(tab.provider.unsyncedChanges > 0, 'the tab knows the edit is not saved')
    assert.deepEqual(tab.denied, [], 'still open for reading')
  }
  async function writes(tab: Tab, pageId: string, word: string): Promise<void> {
    await until(() => tab.provider.authorizedScope === 'read-write', 'the tab may write')
    typeText(tab.doc, ` ${word}`)
    await until(() => live(pageId).includes(word), `"${word}" reached the server`)
  }
  async function stored(id: string): Promise<string> {
    const [row] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id))
    const doc = new Y.Doc()
    applyStoredState(doc, row.state)
    return xml(doc)
  }
  const para = (text: string) => [{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }] as never


  // docs/adr/3148-*: locking used to close every open tab for good, also of those who may still write
  it('a page locked and unlocked while open: who may write goes on, who may not is read-only until it is open again', async () => {
    const [o, a, b] = [await h.makeUser('lock-owner'), await h.makeUser('lock-listed'), await h.makeUser('lock-other')]
    const ws = await h.makeWorkspace(o, [a, b])
    const top = await h.makeDocPage(ws.id, o.id, 'Top', para('top'))
    const page = await h.makeDocPage(ws.id, o.id, 'Below', para('below'))
    await ok(o, 'PATCH', `/pages/${page.id}`, { parentId: top.id })
    const [to, ta, tb] = [await tabOn(o, page.id, 'read-write'), await tabOn(a, page.id, 'read-write'), await tabOn(b, page.id, 'read-write')]

    await ok(o, 'PUT', `/pages/${top.id}/lock`, { locked: true, people: 'editors', editorIds: [o.id, a.id] })
    // the route has answered: nothing more of theirs is applied
    typeText(tb.doc, ' toolate')
    await refused(tb, page.id, 'refused')
    assert.equal(live(page.id).includes('toolate'), false)
    await writes(to, page.id, 'owner1')
    await writes(ta, page.id, 'listed1')
    await until(() => xml(tb.doc).includes('listed1') && xml(tb.doc).includes('owner1'), 'the read-only tab follows the page')
    assert.deepEqual([to, ta, tb].map((t) => [t.closes(), t.denied.length]), [[0, 0], [0, 0], [0, 0]], 'nobody was disconnected')

    // off the list, then unlocked
    await ok(o, 'PUT', `/pages/${top.id}/lock`, { locked: true, editorIds: [o.id] })
    await refused(ta, page.id, 'unlisted')
    await ok(o, 'PUT', `/pages/${top.id}/lock`, { locked: false })
    await until(() => ['toolate', 'refused', 'unlisted'].every((w) => live(page.id).includes(w)), 'what they typed meanwhile')
    await writes(tb, page.id, 'other2')
    await writes(ta, page.id, 'listed2')
    await writes(to, page.id, 'owner2')
    await until(() => xml(to.doc).includes('other2') && xml(tb.doc).includes('owner2'), 'they see each other')
    assert.deepEqual([to, ta, tb].map((t) => t.denied), [[], [], []])
    assert.equal(to.closes(), 0)
  })

  // docs/adr/3150-*: under its id in capitals a page was a second document that a lock and a removal did not reach
  it('a page has one name: its id in capitals opens nothing, and a request with it reaches the open page', async () => {
    const [o, m] = [await h.makeUser('case-owner'), await h.makeUser('case-member')]
    const ws = await h.makeWorkspace(o, [m])
    const page = await h.makeDocPage(ws.id, o.id, 'Case', para('case'))
    const to = await tabOn(o, page.id, 'read-write')
    for (const name of [page.id.toUpperCase(), page.id.replace(/[a-f]/, (c) => c.toUpperCase()), ` ${page.id}`]) {
      assert.notEqual(name, page.id)
      const tab = openTab(m.cookie, name)
      await until(() => tab.denied.length > 0, `"${name}" is refused`)
      assert.equal(collab.hocuspocus.documents.has(name), false)
      assert.equal(tab.synced, false)
    }
    typeText(to.doc, ' typed')
    await until(() => live(page.id).includes('typed'), 'the edit')
    await ok(o, 'POST', `/pages/${page.id.toUpperCase()}/content`, { mode: 'append', markdown: 'appended' })
    await until(() => xml(to.doc).includes('appended'), 'the open tab gets what a request wrote')
    assert.ok(live(page.id).includes('typed') && live(page.id).includes('appended'), 'one document')
  })

  it('a person whose own level on a page changes stays connected, and is cut off when nothing is left', async () => {
    const [o, g] = [await h.makeUser('level-owner'), await h.makeUser('level-guest')]
    const ws = await h.makeWorkspace(o)
    const page = await h.makeDocPage(ws.id, o.id, 'Shared', para('shared'))
    await db.insert(schema.pageGrants).values({ pageId: page.id, userId: g.id, level: 'edit', createdBy: o.id })
    const access = (await import('fastify')).default()
    await access.register(import('@fastify/cookie'))
    await access.register(async (api) => (await import('./routes/pageAccess')).registerPageAccessRoutes(api), { prefix: '/api' })
    const call = async (method: 'PUT' | 'DELETE', url: string, payload?: object) => {
      const res = await access.inject({ method, url: `/api/pages/${page.id}/access${url}`, headers: { cookie: o.cookie }, ...(payload ? { payload } : {}) })
      assert.equal(res.statusCode, 200, res.body)
    }
    const tab = await tabOn(g, page.id, 'read-write')
    await call('PUT', '', { userId: g.id, level: 'view' })
    await refused(tab, page.id, 'viewer')
    assert.equal(tab.closes(), 0)
    await call('PUT', '', { userId: g.id, level: 'edit' })
    await until(() => live(page.id).includes('viewer'), 'what was typed meanwhile')
    await writes(tab, page.id, 'editor')
    await call('DELETE', `/${g.id}`)
    await until(() => tab.denied.length > 0, 'the page is closed to them')
    typeText(tab.doc, ' gone')
    await settle()
    assert.equal(live(page.id).includes('gone'), false)
    await access.close()
  })

  it('a page made instructions for agents: the admin who has it open goes on writing', async () => {
    const [o, b] = [await h.makeUser('inst-owner'), await h.makeUser('inst-other')]
    const ws = await h.makeWorkspace(o, [b])
    const page = await h.makeDocPage(ws.id, o.id, 'Rules', para('rules'))
    const [to, tb] = [await tabOn(o, page.id, 'read-write'), await tabOn(b, page.id, 'read-write')]
    await ok(o, 'PUT', `/pages/${page.id}/agent-instructions`, { mode: 'always' })
    await refused(tb, page.id, 'refused')
    await writes(to, page.id, 'owner')
    assert.deepEqual([to, tb].map((t) => [t.closes(), t.denied.length]), [[0, 0], [0, 0]])
  })

  it('admin made a member: the open locked page takes no more edits; what was typed before stays', async () => {
    const [o, a, b] = [await h.makeUser('role-owner'), await h.makeUser('role-admin'), await h.makeUser('role-other')]
    const ws = await h.makeWorkspace(o, [a, b])
    await setRole(o, ws.id, a, 'admin')
    await setRole(o, ws.id, b, 'admin')
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    const plain = await h.makeDocPage(ws.id, o.id, 'Plain', para('plain'))
    await lock(o, locked.id)
    const elsewhere = await h.makeWorkspace(a)
    const mine = await h.makeDocPage(elsewhere.id, a.id, 'Mine', para('mine'))
    await lock(a, mine.id)

    const tab = await tabOn(a, locked.id, 'read-write')
    const onPlain = await tabOn(a, plain.id, 'read-write')
    const onMine = await tabOn(a, mine.id, 'read-write')
    const others = await tabOn(b, locked.id, 'read-write')
    await writes(tab, locked.id, 'before')

    await setRole(o, ws.id, a, 'member')
    await refused(tab, locked.id, 'afterwards')
    assert.ok(live(locked.id).includes('before'))
    await until(() => xml(others.doc).includes('before'), 'the other tab has the edit')
    await writes(others, locked.id, 'colleague')
    await until(() => xml(tab.doc).includes('colleague'), 'the read-only tab still follows the page')
    await writes(onPlain, plain.id, 'unlocked')
    await writes(onMine, mine.id, 'workspace')
    assert.deepEqual([tab, onPlain, onMine, others].map((t) => t.closes()), [0, 0, 0, 0], 'nobody was disconnected')
    assert.ok(!(await stored(locked.id)).includes('afterwards'))

    // made an admin again: the same tab writes, and what it typed meanwhile arrives
    await setRole(o, ws.id, a, 'admin')
    await until(() => live(locked.id).includes('afterwards'), 'the edit typed meanwhile')
    await writes(tab, locked.id, 'again')
    assert.deepEqual([onPlain, onMine, others].map((t) => t.closes()), [0, 0, 0])
  })

  it('member made an admin: the open locked page takes edits without a reload', async () => {
    const [o, m, b] = [await h.makeUser('up-owner'), await h.makeUser('up-member'), await h.makeUser('up-other')]
    const ws = await h.makeWorkspace(o, [m, b])
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    await lock(o, locked.id)
    const tab = await tabOn(m, locked.id, 'readonly')
    const other = await tabOn(b, locked.id, 'readonly')
    await setRole(o, ws.id, m, 'admin')
    await writes(tab, locked.id, 'promoted')
    await refused(other, locked.id, 'colleague')
    assert.equal(other.closes(), 0)
  })

  it('changes in quick succession end with the last one', async () => {
    const [o, a] = [await h.makeUser('q-owner'), await h.makeUser('q-admin')]
    const ws = await h.makeWorkspace(o, [a])
    await setRole(o, ws.id, a, 'admin')
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    await lock(o, locked.id)
    const tab = await tabOn(a, locked.id, 'read-write')
    await Promise.all([setRole(o, ws.id, a, 'member'), setRole(o, ws.id, a, 'admin'), setRole(o, ws.id, a, 'member')])
    const [row] = await db.select({ role: schema.workspaceMembers.role }).from(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, a.id))
    await (row.role === 'admin' ? writes(tab, locked.id, 'end') : refused(tab, locked.id, 'end'))
  })

  it('ownership transferred: the old owner stops writing locked pages, the new one starts', async () => {
    const [o, m] = [await h.makeUser('tr-owner'), await h.makeUser('tr-member')]
    const ws = await h.makeWorkspace(o, [m])
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    await lock(o, locked.id)
    // the page owner of a lock keeps editing: nobody owns this one
    await db.update(schema.pages).set({ ownerId: null }).where(eq(schema.pages.id, locked.id))
    const olds = await tabOn(o, locked.id, 'read-write')
    const news = await tabOn(m, locked.id, 'readonly')
    await ok(o, 'POST', `/workspaces/${ws.id}/transfer`, { userId: m.id })
    await writes(news, locked.id, 'newowner')
    await refused(olds, locked.id, 'oldowner')
  })

  it('another page owner for a locked page: the old one stops, the new one starts', async () => {
    const [o, x, y] = [await h.makeUser('po-owner'), await h.makeUser('po-x'), await h.makeUser('po-y')]
    const ws = await h.makeWorkspace(o, [x, y])
    const page = await h.makeDocPage(ws.id, o.id, 'Page', para('page'))
    await ok(o, 'PUT', `/pages/${page.id}/owner`, { ownerId: x.id })
    await lock(o, page.id)
    const tx = await tabOn(x, page.id, 'read-write')
    const ty = await tabOn(y, page.id, 'readonly')
    await ok(o, 'PUT', `/pages/${page.id}/owner`, { ownerId: y.id })
    await writes(ty, page.id, 'newowner')
    await refused(tx, page.id, 'oldowner')
  })

  it('a guest who joins with the invite link has a member\'s rights at once', async () => {
    const [o, g] = [await h.makeUser('gj-owner'), await h.makeUser('gj-guest')]
    const ws = await h.makeWorkspace(o)
    const shown = await h.makeDocPage(ws.id, o.id, 'Shown', para('shown'))
    await db.insert(schema.pageGrants).values({ pageId: shown.id, userId: g.id, level: 'view', createdBy: o.id })
    const tab = await tabOn(g, shown.id, 'readonly')
    const { workspaces: list } = await ok(o, 'GET', '/workspaces')
    const code = (list as { id: string; inviteCode: string }[]).find((w) => w.id === ws.id)!.inviteCode
    await ok(g, 'POST', '/workspaces/join', { inviteCode: code })
    await writes(tab, shown.id, 'joined')
  })

  it('a guest who is added as a member writes at once', async () => {
    const [o, g] = [await h.makeUser('ga-owner'), await h.makeUser('ga-guest')]
    const ws = await h.makeWorkspace(o)
    await h.makeWorkspace(o, [g]) // only someone met in another workspace can be added directly
    const page = await h.makeDocPage(ws.id, o.id, 'Page', para('page'))
    await db.insert(schema.pageGrants).values({ pageId: page.id, userId: g.id, level: 'view', createdBy: o.id })
    const tab = await tabOn(g, page.id, 'readonly')
    await ok(o, 'POST', `/workspaces/${ws.id}/members`, { userId: g.id })
    await writes(tab, page.id, 'added')
  })

  it('a guest who accepts an invitation with a higher level writes at once', async () => {
    const [o, g] = [await h.makeUser('gi-owner'), await h.makeUser('gi-guest')]
    const ws = await h.makeWorkspace(o)
    const page = await h.makeDocPage(ws.id, o.id, 'Page', para('page'))
    await db.insert(schema.pageGrants).values({ pageId: page.id, userId: g.id, level: 'view', createdBy: o.id })
    await db.update(schema.users).set({ emailVerifiedAt: new Date() }).where(eq(schema.users.id, g.id))
    const [{ email }] = await db.select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, g.id))
    const { createHash, randomBytes } = await import('node:crypto')
    const token = randomBytes(24).toString('base64url')
    await db.insert(schema.pageInvites).values({ pageId: page.id, email, level: 'edit', tokenHash: createHash('sha256').update(token).digest('hex'), invitedBy: o.id, expiresAt: new Date(Date.now() + 3_600_000) })
    const tab = await tabOn(g, page.id, 'readonly')
    const access = (await import('fastify')).default()
    await access.register(import('@fastify/cookie'))
    await access.register(async (api) => (await import('./routes/pageAccess')).registerPageAccessRoutes(api), { prefix: '/api' })
    const res = await access.inject({ method: 'POST', url: `/api/page-invites/${token}/accept`, headers: { cookie: g.cookie } })
    await access.close()
    assert.equal(res.statusCode, 200, res.body)
    await writes(tab, page.id, 'invited')
  })

  it('the heir of a deleted owner writes locked pages at once', async () => {
    const [o, m] = [await h.makeUser('del-owner'), await h.makeUser('del-heir')]
    const ws = await h.makeWorkspace(o, [m])
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    await lock(o, locked.id)
    const tab = await tabOn(m, locked.id, 'readonly')
    const { deleteAccount } = await import('./account/deletion')
    const res = await deleteAccount(o.id, { by: 'self' })
    assert.equal(res.deleted, true)
    await writes(tab, locked.id, 'heir')
  })

  it('a person\'s upload into a page they may not edit is refused, into one they may is not', async () => {
    const [o, m] = [await h.makeUser('up2-owner'), await h.makeUser('up2-member')]
    const ws = await h.makeWorkspace(o, [m])
    const locked = await h.makeDocPage(ws.id, o.id, 'Locked', para('locked'))
    const plain = await h.makeDocPage(ws.id, o.id, 'Plain', para('plain'))
    await lock(o, locked.id)
    const upload = (u: U, pageId: string) => {
      const b = 'x-boundary'
      return app.inject({
        method: 'POST',
        url: `/api/files?workspaceId=${ws.id}&pageId=${pageId}`,
        headers: { cookie: u.cookie, 'content-type': `multipart/form-data; boundary=${b}` },
        payload: Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="n.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--${b}--\r\n`),
      })
    }
    const no = await upload(m, locked.id)
    assert.equal(no.statusCode, 403, no.body)
    assert.equal(no.json().error.code, 'PAGE_LOCKED')
    assert.equal((await upload(m, plain.id)).statusCode, 200)
    assert.equal((await upload(o, locked.id)).statusCode, 200)
  })
})
