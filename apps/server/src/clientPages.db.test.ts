// Pages a device made before the server knew of them (docs/adr/3040-*, 3041-*): what POST /pages does with
// a clientKey, and the browser's own outbox (apps/web/src/lib/offline) against the real routes and sockets.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
// run-tests: db-exclusive
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, it } from 'node:test'
import { clientPageId, newClientKey, sha256, workspaceKey } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const webModule = (rel: string): Promise<any> => import(pathToFileURL(path.join(webDir, 'src/lib/offline', rel)).href)

describe('the id a key stands for', () => {
  it('is SHA-256 over account and key, as a version 8 UUID', async () => {
    const { createHash } = await import('node:crypto')
    for (const s of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(200), '한글 이모지 🌀'.repeat(9)]) {
      assert.equal(Buffer.from(sha256(s)).toString('hex'), createHash('sha256').update(s).digest('hex'))
    }
    const key = newClientKey()
    const id = clientPageId('a', key)
    assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(clientPageId('a', key), id)
    assert.notEqual(clientPageId('b', key), id)
    assert.notEqual(clientPageId('a', newClientKey()), id)
  })
})

describe('[db] pages made on a device', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { and, eq, inArray, sql } = await import('drizzle-orm')
  const collab = await import('./collab')
  const { applyStoredState } = await import('./yState')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { createGate } = await webModule('gate.ts')
  const { createPageCopy } = await webModule('pageCopy.ts')
  const { createMemoryStore, hasPending } = await webModule('store.ts')
  const { createOutbox, quickFolderKey } = await webModule('outbox.ts')
  const { countAcksExactly } = await webModule('../ackCount.ts')
  const providerMain = createRequire(path.join(webDir, 'package.json')).resolve('@hocuspocus/provider')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { HocuspocusProvider, HocuspocusProviderWebsocket }: any = await import(pathToFileURL(path.join(path.dirname(providerMain), 'hocuspocus-provider.esm.js')).href)
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const req = (u: U, method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const create = (u: U, body: Record<string, unknown>) => req(u, 'POST', '/pages', { workspaceId: wsId, ...body })
  const code = (r: Awaited<ReturnType<typeof req>>) => `${r.statusCode} ${r.json().error?.code ?? ''}`.trim()

  let O: U, M: U
  let wsId: string
  let port = 0
  let server: ReturnType<typeof createServer>

  before(async () => {
    O = await h.makeUser('Owner')
    M = await h.makeUser('Member')
    wsId = (await h.makeWorkspace(O, [M])).id
    server = createServer((_r, s) => s.end())
    collab.attachCollab(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as AddressInfo).port
  })
  after(async () => {
    await new Promise<void>((r) => server.close(() => r()))
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  describe('POST /pages with a clientKey', () => {
    it('the same key again, and eight times at once, is one page and one webhook delivery', async () => {
      const [hook] = await db
        .insert(schema.workspaceWebhooks)
        .values({ workspaceId: wsId, url: 'https://hooks.slack.com/services/T1/B1/x', kind: 'slack', events: ['page_created'], createdBy: O.id } as never)
        .returning({ id: schema.workspaceWebhooks.id })
      const count = async () => Number((await db.execute(sql`SELECT count(*) n FROM outbox WHERE payload::text LIKE ${`%${hook.id}%`}`))[0].n)
      const clientKey = newClientKey()
      const first = await create(M, { title: 'once', clientKey })
      assert.equal(first.statusCode, 200, first.body)
      assert.equal(first.json().page.id, clientPageId(M.id, clientKey))
      const again = await create(M, { title: 'another title', clientKey })
      assert.deepEqual(again.json().page, first.json().page, 'the page as it is, not as the request says')
      assert.equal(await count(), 1)
      const other = newClientKey()
      const all = await Promise.all(Array.from({ length: 8 }, () => create(M, { title: 'eight', clientKey: other })))
      assert.deepEqual([...new Set(all.map((r) => r.statusCode))], [200])
      assert.equal(new Set(all.map((r) => r.json().page.id)).size, 1)
      assert.equal((await db.select({ id: schema.pages.id }).from(schema.pages).where(and(eq(schema.pages.title, 'eight'), eq(schema.pages.workspaceId, wsId)))).length, 1)
      assert.equal(await count(), 2)
      await db.delete(schema.workspaceWebhooks).where(eq(schema.workspaceWebhooks.id, hook.id))
    })

    it('somebody else with the same key makes a page of their own and learns nothing', async () => {
      const clientKey = newClientKey()
      const mine = (await create(M, { title: 'private', scope: 'private', clientKey })).json().page
      const theirs = await create(O, { title: 'theirs', clientKey })
      assert.equal(theirs.statusCode, 200)
      assert.notEqual(theirs.json().page.id, mine.id)
      assert.equal(theirs.json().page.title, 'theirs')
    })

    it('an id cannot be sent, nor a key of another form', async () => {
      const victim = await h.makeDocPage(wsId, O.id, 'victim', [])
      const r = await create(M, { title: 'x', id: victim.id })
      assert.equal(r.statusCode, 200)
      assert.notEqual(r.json().page.id, victim.id, 'an unknown field is ignored')
      for (const clientKey of [victim.id, '', 'z'.repeat(32), 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), 5, { a: 1 }]) {
        assert.equal(code(await create(M, { title: 'x', clientKey })), '400 VALIDATION', JSON.stringify(clientKey))
      }
    })

    it('in the trash it stays there and the answer says so; deleted for good, the key makes it again', async () => {
      const clientKey = newClientKey()
      const { id } = (await create(M, { title: 't', clientKey })).json().page
      assert.equal((await req(M, 'DELETE', `/pages/${id}`)).statusCode, 204)
      const again = (await create(M, { title: 't', clientKey })).json().page
      assert.equal(again.id, id)
      assert.ok(again.deletedAt)
      assert.equal((await req(M, 'DELETE', `/pages/${id}/purge`)).statusCode, 204)
      const anew = (await create(M, { title: 'anew', clientKey })).json().page
      assert.deepEqual([anew.id, anew.title, anew.deletedAt], [id, 'anew', null])
    })

    it('a key used in another workspace is a conflict; without membership it is refused before anything is said', async () => {
      const other = await h.makeWorkspace(O, [])
      const clientKey = newClientKey()
      assert.equal((await create(O, { title: 'here', clientKey })).statusCode, 200)
      assert.equal(code(await req(O, 'POST', '/pages', { workspaceId: other.id, title: 'there', clientKey })), '409 CLIENT_KEY_USED')
      const gone = newClientKey()
      assert.equal(code(await req(M, 'POST', '/pages', { workspaceId: other.id, title: 'x', clientKey: gone })), '403 FORBIDDEN')
    })

    it('passes the same checks as any new page: lock, trash, somebody else’s private page', async () => {
      const locked = (await create(O, { title: 'locked' })).json().page.id
      assert.equal((await req(O, 'PUT', `/pages/${locked}/lock`, { locked: true })).statusCode, 200)
      const trashed = (await create(O, { title: 'trashed' })).json().page.id
      await req(O, 'DELETE', `/pages/${trashed}`)
      const hidden = (await create(O, { title: 'hidden', scope: 'private' })).json().page.id
      for (const [parentId, want] of [[locked, '403 PAGE_LOCKED'], [trashed, '400 VALIDATION'], [hidden, '400 VALIDATION']]) {
        assert.equal(code(await create(M, { parentId, clientKey: newClientKey() })), want)
        assert.equal(code(await create(M, { parentId })), want, 'the same without a key')
      }
      // made while the place was open: the repeated request still gets its page
      const parentId = (await create(O, { title: 'open' })).json().page.id
      const clientKey = newClientKey()
      const { id } = (await create(M, { parentId, clientKey })).json().page
      await req(O, 'PUT', `/pages/${parentId}/lock`, { locked: true })
      assert.equal((await create(M, { parentId, clientKey })).json().page.id, id)
    })

    it('is not for connections', async () => {
      const token = (await req(M, 'POST', '/tokens', { name: 'test', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).json().secret as string
      assert.ok(token)
      const r = await app.inject({ method: 'POST', url: '/api/pages', headers: { authorization: `Bearer ${token}` }, payload: { workspaceId: wsId, title: 'x', clientKey: newClientKey() } })
      assert.equal(code(r), '403 FORBIDDEN', r.body)
    })
  })

  // ---- the browser's outbox ------------------------------------------------------------------------------

  const plain = (doc: InstanceType<typeof Y.Doc>) => doc.getXmlFragment('document').toString().replace(/<\/paragraph>/g, '\n').replace(/<[^>]*>/g, '').trim()
  async function bodyOf(id: string): Promise<string> {
    const live = collab.hocuspocus.documents.get(id)
    if (live) return plain(live as never)
    const [row] = await db.select({ state: schema.pageDocs.state }).from(schema.pageDocs).where(eq(schema.pageDocs.pageId, id))
    const d = new Y.Doc()
    if (row) applyStoredState(d, row.state)
    return plain(d)
  }

  /** A line that can be cut: `net.loseAnswers` lets the server work and drops what it says. */
  const makeNet = () => ({ on: true, loseAnswers: 0 })

  function device(u: U, store: ReturnType<typeof createMemoryStore>, net: ReturnType<typeof makeNet>) {
    let waiting: { pageId: string; wsId: string; title: string }[] = []
    const call = async (method: 'POST' | 'PATCH' | 'DELETE' | 'GET', url: string, body?: unknown) => {
      if (!net.on) throw new TypeError('offline')
      const r = await req(u, method, url, body)
      if (net.loseAnswers > 0) {
        net.loseAnswers--
        throw new TypeError('no answer')
      }
      if (r.statusCode >= 400) throw Object.assign(new Error(r.json().error.message), { status: r.statusCode, code: r.json().error.code })
      return r.statusCode === 204 ? undefined : r.json()
    }
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: u.cookie } })
      }
    }
    // upload.ts with a socket that carries the test's cookie
    const upload = async ({ pageId, wsId: ws }: { pageId: string; wsId: string }) => {
      if (!net.on) return 'later'
      const doc = new Y.Doc()
      const copy = createPageCopy({ store, userId: u.id, pageId, wsId: ws, doc, session: `up${Math.random()}` })
      if (!(await copy.load()) || !copy.pending()) return 'sent'
      const check = async () => {
        const j = await call('GET', `/pages/${pageId}/sync-check`)
        return { kind: 'ok', gen: j.gen, canEdit: j.canEdit, trashed: j.trashed, sv: new Uint8Array(Buffer.from(j.sv, 'base64')) }
      }
      const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab?schema=2`, WebSocketPolyfill: CookieSocket })
      const p = new HocuspocusProvider({ websocketProvider: socket, name: pageId, document: doc, broadcast: false, token: createGate({ doc, copy, check, sleep: async () => {}, onBlocked: () => {} }) })
      copy.start((o: unknown) => o === p)
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('upload timed out')), 8000)
        p.on('unsyncedChanges', (n: number) => {
          if (n === 0 && copy.pending()) {
            clearTimeout(timer)
            void copy.acked().then(resolve)
          }
        })
      })
      p.destroy()
      socket.destroy()
      copy.dispose()
      return 'sent'
    }
    const recount = async () => {
      waiting = (await store.listDocs(u.id)).filter(hasPending).map((d: { pageId: string; wsId: string; title: string }) => d)
    }
    const box = createOutbox({
      store: async () => store,
      user: () => u.id,
      online: () => net.on,
      isOpen: () => false,
      waiting: () => waiting,
      storageFailed: (e: unknown) => {
        throw e
      },
      recount: () => void recount(),
      server: () => ({
        create: (input: unknown) => call('POST', '/pages', input).then((r) => r.page),
        update: (id: string, input: unknown) => call('PATCH', `/pages/${id}`, input),
        trash: (id: string) => call('DELETE', `/pages/${id}`),
        upload,
      }),
    })
    return {
      box,
      write: (title: string, more: Record<string, unknown> = {}) => box.create({ wsId, kind: 'doc', title, lines: [`text of ${title}`], ...more }),
      go: async (rounds = 1) => {
        for (let i = 0; i < rounds; i++) {
          await recount()
          await box.run()
        }
        box.reset()
        await box.load()
      },
    }
  }
  const newDevice = async (u: U) => {
    const store = createMemoryStore()
    await store.claim(u.id)
    const net = makeNet()
    return { store, net, ...device(u, store, net) }
  }
  const rows = async (titles: string[]) => (await db.select({ id: schema.pages.id, title: schema.pages.title, parentId: schema.pages.parentId, scope: schema.pages.scope }).from(schema.pages).where(and(inArray(schema.pages.title, titles), eq(schema.pages.workspaceId, wsId)))).sort((a, b) => a.title.localeCompare(b.title))

  it('ten pages, one under another, whose answers get lost: ten pages, ten texts', async () => {
    const d = await newDevice(M)
    d.net.on = false
    const made: { id: string; title: string; parentId: string | null }[] = []
    for (let i = 0; i < 10; i++) made.push(await d.write(`ten-${i}`, i % 3 ? { parentId: made[i - 1].id } : {}))
    d.net.on = true
    d.net.loseAnswers = 4
    await d.go(6)
    const got = await rows(made.map((p) => p.title))
    assert.equal(got.length, 10)
    for (const p of made) {
      assert.equal(got.find((r) => r.title === p.title)!.parentId, p.parentId)
      assert.equal(await bodyOf(p.id), `text of ${p.title}`)
    }
    assert.deepEqual([(await d.store.listNew(M.id)).length, (await d.store.listDocs(M.id)).filter(hasPending).length], [0, 0])
  })

  it('the parent was locked meanwhile: the page is private, with its text', async () => {
    const d = await newDevice(M)
    const parentId = (await create(O, { title: 'will lock' })).json().page.id
    d.net.on = false
    const p = await d.write('homeless', { parentId })
    await req(O, 'PUT', `/pages/${parentId}/lock`, { locked: true })
    d.net.on = true
    await d.go(2)
    const [row] = await rows(['homeless'])
    assert.deepEqual([row.parentId, row.scope], [null, 'private'])
    assert.equal(await bodyOf(p.id), 'text of homeless')
    assert.equal((await req(O, 'GET', `/pages/${p.id}/sync-check`)).statusCode, 404, 'the owner of the workspace does not see it')
  })

  it('removed from the workspace: kept as a recovery item, the server has nothing', async () => {
    const X = await h.makeUser('Leaver')
    await db.insert(schema.workspaceMembers).values({ workspaceId: wsId, userId: X.id, role: 'member' })
    const d = await newDevice(X)
    d.net.on = false
    await d.write('left behind')
    await db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.userId, X.id))
    d.net.on = true
    await d.go(2)
    assert.equal((await rows(['left behind'])).length, 0)
    const [item] = await d.store.listRecovery(X.id)
    assert.deepEqual([item.reason, item.title], ['unplaced', 'left behind'])
  })

  it('typed while the line was down and then left: "acknowledged" comes after the whole text, not after its last letters (3045)', async () => {
    const d = await newDevice(M)
    d.net.on = false
    const page = await d.write('left open')
    d.net.on = true
    const doc = new Y.Doc()
    const copy = createPageCopy({ store: d.store, userId: M.id, pageId: page.id, wsId, doc, session: 'editor' })
    await copy.load()
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: M.cookie } })
      }
    }
    // the editor's provider, before there is a line
    const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab?schema=2`, WebSocketPolyfill: CookieSocket, connect: false })
    let gate = () => {}
    const open = new Promise<void>((r) => (gate = r))
    const p = new HocuspocusProvider({ websocketProvider: socket, name: page.id, document: doc, broadcast: false, preserveConnection: true, token: async () => (await open, 'cookie') })
    countAcksExactly(p)
    copy.start((o: unknown) => o === p)
    const words = doc.getXmlFragment('document').get(0) as InstanceType<typeof Y.XmlElement>
    const t = ((words.get(0) as InstanceType<typeof Y.XmlElement>).get(0) as InstanceType<typeof Y.XmlElement>).get(0) as InstanceType<typeof Y.XmlText>
    for (const c of ' and more') t.insert(t.length, c)
    // collabSocket.ts: a page that was left lets go at the first 0
    const acknowledged = new Promise<void>((resolve) => p.on('unsyncedChanges', (n: number) => n === 0 && resolve()))
    void acknowledged.then(() => p.destroy())
    void socket.connect()
    // another document on the same socket answers first and the queue goes out, as in the app
    const inbox = new HocuspocusProvider({ websocketProvider: socket, name: `inbox:${M.id}`, document: new Y.Doc(), broadcast: false, preserveConnection: true, token: 'cookie' })
    await new Promise<void>((r) => inbox.on('synced', () => r()))
    await create(M, { title: 'left open', clientKey: page.key })
    gate()
    await acknowledged
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(await bodyOf(page.id), 'text of left open and more')
    inbox.destroy()
    socket.destroy()
    copy.dispose()
  })

  it('quick notes of two devices meet in one folder nobody else sees', async () => {
    const devices = [await newDevice(M), await newDevice(M)]
    for (const [i, d] of devices.entries()) {
      const parentId = await d.box.quickFolder(wsId, [], 'Quick notes')
      await d.write(`note-${i}`, { parentId, scope: 'private' })
      await d.go(2)
    }
    const folder = clientPageId(M.id, quickFolderKey(wsId))
    assert.equal(quickFolderKey(wsId), workspaceKey('quick-notes', wsId, 0))
    assert.deepEqual((await rows(['note-0', 'note-1'])).map((r) => [r.parentId, r.scope]), [[folder, 'private'], [folder, 'private']])
    assert.equal((await rows(['Quick notes'])).length, 1)
    const seen = (await req(O, 'GET', `/workspaces/${wsId}/pages`)).json().pages as { title: string }[]
    assert.ok(!seen.some((p) => /Quick notes|note-/.test(p.title)))
  })

  it('a note for a private folder that is shared by now is not made there, not even its title', async () => {
    const folder = (await create(M, { title: 'notes', kind: 'folder', scope: 'private', clientKey: newClientKey() })).json().page.id
    assert.equal((await req(M, 'PATCH', `/pages/${folder}`, { scope: 'shared' })).statusCode, 200)
    const clientKey = newClientKey()
    assert.equal(code(await create(M, { title: 'pin-1234', parentId: folder, scope: 'private', clientKey })), '400 VALIDATION')
    assert.equal((await rows(['pin-1234'])).length, 0)
    const page = (await create(M, { title: 'pin-1234', scope: 'private', clientKey })).json().page
    assert.deepEqual([page.scope, page.parentId], ['private', null])
  })

  it('files of a private page move with its blocks: only its own, only to a page one may edit, only out of the private section', async () => {
    const page = async (u: U, scope: string) => (await create(u, { title: `files ${scope}`, scope })).json().page.id as string
    const file = async (pageId: string) => (await db.insert(schema.files).values({ workspaceId: wsId, pageId, name: 'a.png', mime: 'image/png', size: 1, createdBy: M.id }).returning({ id: schema.files.id }))[0].id
    const at = async (id: string) => (await db.select({ p: schema.files.pageId }).from(schema.files).where(eq(schema.files.id, id)))[0].p
    // not among the routes of the shared harness
    const { default: Fastify } = await import('fastify')
    const { AppError } = await import('./errors')
    const { registerFileRoutes } = await import('./routes/files')
    const files = Fastify()
    files.setErrorHandler((err, _req, reply) => (err instanceof AppError ? reply.code(err.status).send({ error: { code: err.code } }) : reply.code(500).send({ error: { code: String(err) } })))
    await files.register(import('@fastify/cookie'))
    await files.register(import('@fastify/multipart'))
    await files.register(registerFileRoutes, { prefix: '/api' })
    const move = (u: U, ids: string[], from: string, to: string) => files.inject({ method: 'POST', url: '/api/files/move', headers: { cookie: u.cookie }, payload: { ids, from, to } })
    const [note, shared, theirs] = [await page(M, 'private'), await page(M, 'shared'), await page(O, 'private')]
    const [mine, other, secret] = [await file(note), await file(shared), await file(theirs)]
    // somebody else's private page, as source or as target, is not there
    for (const [u, from, to] of [[O, note, shared], [M, theirs, shared], [M, note, theirs]] as const) assert.equal(code(await move(u, [mine, secret], from, to)), '404 NOT_FOUND')
    assert.equal(code(await move(M, [other], shared, note)), '400 VALIDATION')
    const guest = await h.makeUser('Stranger')
    assert.equal((await move(guest, [mine], note, shared)).statusCode, 404)
    assert.deepEqual([await at(mine), await at(other), await at(secret)], [note, shared, theirs])
    const r = await move(M, [mine, secret], note, shared)
    assert.deepEqual([r.statusCode, r.json()], [200, { moved: 1 }])
    assert.deepEqual([await at(mine), await at(secret)], [shared, theirs])
    assert.deepEqual((await move(M, [mine], note, shared)).json(), { moved: 0 }, 'again after a lost answer')
    await files.close()
  })
})
