// run-tests: db-exclusive
// Its server works off the queues of the whole database, those of the tests beside it too: alone.
// What was typed is not lost with a server that is killed (docs/adr/3110-*, 3111-*): the real server as a process of its
// own, killed without a goodbye, and the browser's own modules (runtime, page copy, gate, socket, uploader) with "Keep
// offline copies" at its default for a browser tab, off.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
// run-tests: db-exclusive
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
const webDir = path.resolve(process.cwd(), '../web')
/* eslint-disable @typescript-eslint/no-explicit-any */
const webModule = (rel: string): Promise<any> => import(pathToFileURL(path.join(webDir, 'src/lib', rel)).href)
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

describe('[db] a killed server', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { applyStoredState } = await import('./yState')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')

  type U = Awaited<ReturnType<typeof h.makeUser>>
  let O: U, M: U
  let wsId = ''
  let port = 0
  let child: ChildProcess | null = null
  const data = mkdtempSync(path.join(tmpdir(), 'inkling-crash-'))
  /** who is signed in in the browser */
  let me: U

  async function until(ok: () => unknown, what: string, ms = 15_000) {
    for (const end = Date.now() + ms; !(await ok()); await sleep(25)) if (Date.now() > end) assert.fail(`never: ${what}`)
  }
  async function start() {
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
    const c = spawn(process.execPath, ['--import', tsx, 'src/index.ts'], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PORT: String(port), DATA_DIR: data, COOKIE_SECURE: '0', PUBLIC_URL: `http://127.0.0.1:${port}`, APP_URL: `http://127.0.0.1:${port}`, UPDATE_CHECK: '0' },
    })
    child = c
    let said = ''
    for (const s of [c.stdout!, c.stderr!]) s.on('data', (d) => (said = (said + d).slice(-3000)))
    await until(async () => {
      if (c.exitCode !== null) assert.fail(`the server ended: ${said}`)
      return (await realFetch(`http://127.0.0.1:${port}/api/auth/me`).catch(() => null))?.status === 401
    }, `a server (${said})`, 60_000)
  }
  async function kill() {
    const c = child!
    child = null
    const gone = new Promise((r) => c.once('exit', r))
    c.kill('SIGKILL')
    await gone
  }

  /**
   * The words of a case that is about words only the server's memory had: `typed` puts them there, and the server is killed. On a slow computer the
   * store can be faster than the kill; then nothing was lost and there is no case, so it begins again with other pages.
   */
  async function killedInTime<T extends { id: string; tab: Tab }>(u: U, typed: () => Promise<T[]>, stored: (id: string) => Promise<boolean>): Promise<T[]> {
    for (let i = 0; i < 6; i++) {
      await browser(u)
      const made = await typed()
      await kill()
      const late = (await Promise.all(made.map((m) => stored(m.id)))).some(Boolean)
      for (const m of made) await m.tab.crash()
      await start()
      if (!late) return made
    }
    return assert.fail('the store was faster than the kill each time')
  }

  const realFetch = globalThis.fetch
  const g = globalThis as any
  let rt: any, uploadPage: any, reviveModule: any, socketModule: any, gateModule: any, storedModule: any, storeModule: any
  /** the browser's database, which outlives its tabs */
  let store: any
  let appends = 0

  before(async () => {
    const s = createServer()
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    port = (s.address() as AddressInfo).port
    await new Promise((r) => s.close(r))
    O = await h.makeUser('Owner')
    M = await h.makeUser('Member')
    wsId = (await h.makeWorkspace(O, [M])).id
    me = O
    g.location = { protocol: 'http:', host: `127.0.0.1:${port}` }
    g.window ??= Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval })
    g.document ??= Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: () => null, documentElement: {} })
    g.WebSocket = class extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: me.cookie } })
        this.on('error', () => {})
      }
    }
    g.fetch = (url: string, init: any = {}) => realFetch(url.startsWith('/') ? `http://127.0.0.1:${port}${url}` : url, { ...init, headers: { ...init.headers, cookie: me.cookie } })
    rt = await webModule('offline/runtime.ts')
    socketModule = await webModule('collabSocket.ts')
    gateModule = await webModule('offline/gate.ts')
    storedModule = await webModule('offline/stored.ts')
    storeModule = await webModule('offline/store.ts')
    reviveModule = await webModule('offline/reviveCanvas.ts')
    uploadPage = (await webModule('offline/upload.ts')).uploadPage
    delete g.document // only for loading them: the pages of this test are made with a DOM of their own
    rt.connectOutbox({ create: async () => assert.fail('no page is made'), update: async () => {}, trash: async () => {}, upload: (p: unknown) => (uploads++, uploadPage(p).finally(() => uploads--)) })
    await start()
  })
  after(async () => {
    if (child) await kill()
    await closeDb()
    rmSync(data, { recursive: true, force: true })
    setTimeout(() => process.exit(), 500).unref()
  })

  /** a browser that has nothing yet; `later()`: how much later its clock says it is */
  let clock = 0
  let copiesOn = false
  let uploads = 0
  async function browser(u: U, on = false) {
    await until(() => uploads === 0, 'the end of the uploads of the browser before', 30_000)
    me = u
    copiesOn = on
    clock = 0
    store = storeModule.createMemoryStore({ now: () => Date.now() + clock })
    const append = store.append
    appends = 0
    store.append = (...a: unknown[]) => (appends++, append(...a))
    // IndexedDB takes a moment, and others go on typing meanwhile
    for (const k of ['append', 'clearPending', 'patch']) {
      const f = store[k]
      store[k] = async (...a: unknown[]) => {
        await sleep(10)
        const r = await f(...a)
        await sleep(20)
        return r
      }
    }
    await restartApp()
  }
  /** the app starts again in that browser */
  async function restartApp() {
    rt._setStoreFactoryForTests(async () => store, copiesOn, true, !copiesOn)
    await rt.adoptUser({ id: me.id })
  }
  const device = async () => ({
    pages: (await store.listDocs(me.id)).map((d: any) => d.pageId),
    recovery: (await store.listRecovery(me.id)).map((r: any) => r.reason),
  })

  /** A page as components/CollabEditor.tsx opens it. */
  async function open(pageId: string, socket = me.id) {
    const doc = new Y.Doc()
    const copy = await rt.openPageCopy({ pageId, wsId, doc, session: `s${Math.random()}`, title: 'Page' })
    assert.ok(copy, 'the tab has somewhere to keep its edits')
    const found = await copy.load()
    const tab = { doc, copy, found, blocked: null as any, p: null as any, leave: () => {}, crash: async () => {} }
    let destroyed = false
    const token = gateModule.createGate({
      doc,
      copy,
      check: (state: boolean) => gateModule.fetchSyncCheck(pageId, fetch, copy.schema(), state),
      rebase: (state: Uint8Array) => reviveModule.rebase({ doc, copy, state, keep: rt.keepWords({ pageId, wsId, title: 'Page', user: me.id }) }),
      skip: copy.idle,
      waits: () => !destroyed,
      onBlocked: async (d: any) => {
        tab.blocked = d
        if (d.kind === 'recover') await rt.keepRecovery({ pageId, wsId, title: 'Page', reason: d.reason, state: await rt.deviceStateWith(pageId, doc) })
        copy.dispose()
        await rt.forgetCopy(pageId)
      },
    })
    const follow = storedModule.followStored({ provider: () => handle?.provider, copy, alive: () => !tab.blocked && !destroyed, refreshMs: 500 })
    // eslint-disable-next-line prefer-const
    let handle: any
    handle = socketModule.openCollab({
      name: pageId,
      document: doc,
      userKey: socket,
      token,
      copy,
      onStateless: ({ payload }: any) => follow.notice(JSON.parse(payload)),
      beforeDestroy: () => follow.leave(),
      onDestroy: () => {
        destroyed = true
        follow.stop?.()
        copy.dispose()
      },
    })
    tab.p = handle.provider
    copy.start((origin: unknown) => origin === tab.p)
    tab.p.on('unsyncedChanges', (n: number) => n === 0 && follow.acknowledged())
    tab.leave = () => handle.release()
    /** the tab is closed: nothing of it runs any more */
    tab.crash = async () => {
      await copy.flush()
      destroyed = true
      follow.stop?.()
      tab.p.destroy()
      copy.dispose()
      await copy.flush()
    }
    return tab
  }
  type Tab = Awaited<ReturnType<typeof open>>
  // after a kill the socket may be in a pause between two attempts
  const synced = (t: Tab) => until(() => t.p.isSynced && t.p.unsyncedChanges === 0, 'a synced page', 45_000)
  const text = (doc: InstanceType<typeof Y.Doc>) => doc.getXmlFragment('document').toString().replace(/<[^>]*>/g, '|').replace(/\|+/g, '|')
  const write = (t: Tab, words: string) => {
    const walk = (n: any): any => (n instanceof Y.XmlText ? n : n.toArray().map(walk).find(Boolean))
    const at = walk(t.doc.getXmlFragment('document'))
    at.insert(at.length, words)
  }
  async function inDatabase(pageId: string) {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer }[]
    const d = new Y.Doc()
    applyStoredState(d, row.state)
    return text(d)
  }
  // a canvas, written as components/canvas/CanvasView.tsx does
  const newCanvas = async () => (await api(O, 'POST', '/pages', { workspaceId: wsId, kind: 'canvas', title: 'Board' })).page.id as string
  const card = (id: string, x: number, words: string) => ({ id, type: 'text', x, y: 0, width: 200, height: 110, text: words })
  const cards = (doc: InstanceType<typeof Y.Doc>) => [...doc.getMap('cnodes').values()].map((c: any) => `${c.id}@${c.x}:${c.text}`).sort().join(' ')
  async function cardsInDatabase(pageId: string) {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer }[]
    const d = new Y.Doc()
    if (row) applyStoredState(d, row.state)
    return cards(d)
  }
  const put = (t: Tab, c: ReturnType<typeof card>) => t.doc.transact(() => t.doc.getMap('cnodes').set(c.id, c), 'local')
  const lines = (doc: InstanceType<typeof Y.Doc>) => [...doc.getMap('cedges').values()].map((l: any) => `${l.fromNode}>${l.toNode}`).sort().join(' ')
  async function boardInDatabase(pageId: string) {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer }[]
    const d = new Y.Doc()
    if (row) applyStoredState(d, row.state)
    return `${cards(d)}|${lines(d)}`
  }
  const nodes = (doc: InstanceType<typeof Y.Doc>) => doc.getMap('cnodes') as InstanceType<typeof Y.Map<any>>
  /** somebody else works on the canvas from another computer; the result: it is in the database */
  async function visit(u: U, pageId: string, Provider: any, work: (doc: InstanceType<typeof Y.Doc>) => void) {
    const [was, doc] = [me, new Y.Doc()]
    me = u
    const p = new Provider({ url: `ws://127.0.0.1:${port}/collab`, name: pageId, document: doc, token: 'cookie' })
    await until(() => p.isSynced, 'the visitor on the page')
    me = was
    doc.transact(() => work(doc))
    await until(() => p.unsyncedChanges === 0, 'the work of the visitor')
    const want = `${cards(doc)}|${lines(doc)}`
    return async () => {
      await until(async () => (await boardInDatabase(pageId)) === want, 'the work of the visitor in the database')
      p.destroy()
    }
  }
  const newPage = async (words: string) => (await h.makeDocPage(wsId, O.id, 'Page', [{ type: 'paragraph', content: [{ type: 'text', text: words, styles: {} }] }] as never)).id
  const api = async (u: U, method: string, url: string, body?: unknown) => {
    const r = await realFetch(`http://127.0.0.1:${port}/api${url}`, {
      method,
      headers: { cookie: u.cookie, origin: `http://127.0.0.1:${port}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const t = await r.text()
    assert.ok(r.ok, `${method} ${url} ${r.status} ${t}`)
    return t ? JSON.parse(t) : null
  }

  it('typed, acknowledged, killed before the store, reloaded: the text is back by itself', async () => {
    const id = await newPage('first')
    await browser(O)
    const a = await open(id)
    await synced(a)
    write(a, ' and last words')
    await synced(a)
    await sleep(600)
    assert.deepEqual((await device()).pages, [id])
    await kill()
    assert.equal(await inDatabase(id), '|first|', 'the server had it only in memory')
    await a.crash()
    await start()

    await restartApp()
    const b = await open(id)
    assert.equal(text(b.doc), '|first and last words|', 'shown before the server answers')
    await synced(b)
    assert.equal(b.blocked, null)
    await until(async () => (await inDatabase(id)) === '|first and last words|', 'the text in the database')
    await until(async () => (await device()).pages.length === 0, 'an empty device')
    assert.deepEqual((await device()).recovery, [])
    b.leave()
  })

  it('the same, and nobody opens the page: it goes up when the app starts', async () => {
    const id = await newPage('one')
    await browser(O)
    const a = await open(id)
    await synced(a)
    write(a, ' two')
    await synced(a)
    await sleep(600)
    await kill()
    await a.crash()
    await start()
    clock = 60_000 // no longer "a moment ago, maybe another tab"
    for (const d of await store.listDocs(O.id)) store.dump().docs.get(`${O.id}\u0000${d.pageId}`).record.savedAt -= 60_000
    await restartApp()
    assert.equal(rt.offlineStatus().pendingPages, 0, 'nothing is said about it: a server had it')
    await until(async () => (await inDatabase(id)) === '|one two|', 'the text in the database')
    await until(async () => (await device()).pages.length === 0, 'an empty device')
  })

  it('a server that lives: a few writes for a hundred letters, and nothing left on the device', async () => {
    const id = await newPage('x')
    await browser(O)
    const a = await open(id)
    await synced(a)
    assert.equal(appends, 0, 'reading keeps nothing')
    for (let i = 0; i < 100; i++) {
      write(a, 'y')
      await sleep(10)
    }
    assert.ok(appends <= 6, `${appends} writes`)
    await until(async () => (await device()).pages.length === 0, 'an empty device')
    assert.equal(await inDatabase(id), `|x${'y'.repeat(100)}|`)
    await until(() => !a.copy.pending(), 'nothing pending')
    write(a, 'z') // and again from the start: the whole document goes in once more
    await sleep(600)
    const again = new Y.Doc()
    for (const u of (await store.getDoc(O.id, id)).updates) Y.applyUpdate(again, u)
    assert.equal(text(again), `|x${'y'.repeat(100)}z|`)
    a.leave()
    await until(async () => (await device()).pages.length === 0, 'an empty device after leaving', 1500)
    assert.equal(await inDatabase(id), `|x${'y'.repeat(100)}z|`, 'stored when the page is left')
  })

  it('what somebody else had typed comes back with the tab that saw it, without a question', async () => {
    const id = await newPage('start')
    await browser(M)
    const m = await open(id)
    await synced(m)
    await browser(O)
    const o = await open(id)
    await synced(o)
    write(m, ' theirs')
    await until(() => text(o.doc) === '|start theirs|', 'their words here')
    write(o, ' mine')
    await synced(o)
    await sleep(500)
    await kill()
    m.p.destroy()
    m.copy.dispose()
    assert.equal(await inDatabase(id), '|start|')
    await start()
    await until(async () => (await inDatabase(id)) === '|start theirs mine|', 'both in the database', 40_000)
    assert.equal(o.blocked, null)
    assert.deepEqual((await device()).recovery, [])
    o.leave()
  })

  it('somebody else goes on typing after my edit was stored: my next one is on the device, and is back after a kill', async () => {
    const id = await newPage('start')
    await browser(M)
    const m = await open(id)
    await synced(m)
    await browser(O)
    const o = await open(id)
    await synced(o)
    let typing = true
    const theirs = (async () => {
      while (typing) {
        write(m, '.')
        await sleep(25)
      }
    })()
    for (let i = 0; i < 3; i++) {
      write(o, ` mine${i}`)
      await until(() => !o.copy.pending(), 'the word that it is stored')
      await sleep(500)
    }
    write(o, ' LAST')
    await until(() => o.copy.durable() && o.p.unsyncedChanges === 0, 'the edit on the device')
    typing = false
    await kill()
    await theirs
    m.p.destroy()
    m.copy.dispose()
    assert.equal((await inDatabase(id)).includes('LAST'), false)
    await o.crash()
    await start()
    await restartApp()
    const b = await open(id)
    assert.ok(text(b.doc).includes('LAST'), 'readable from the device alone')
    await until(async () => (await inDatabase(id)).includes('LAST'), 'the text in the database')
    b.leave()
  })

  it('an edit that rests on words the server never got is not called stored', async () => {
    const id = await newPage('start')
    await browser(O)
    const a = await open(id)
    await synced(a)
    // another tab of this browser had them first and is not through to the server
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(a.doc))
    write({ doc: other } as Tab, ' theirs')
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(a.doc)), a.p)
    write(a, ' mine')
    await synced(a)
    await sleep(3500)
    assert.equal(a.copy.pending(), true)
    await kill()
    await a.crash()
    await start()
    await restartApp()
    const b = await open(id)
    await until(async () => (await inDatabase(id)) === '|start theirs mine|', 'both in the database')
    b.leave()
  })

  it('a database put back from a backup while an installed app had the page open to read: nothing of after it goes back up', async () => {
    const id = await newPage('monday')
    const [backup] = (await db.execute(sql`SELECT state, state_vector FROM page_docs WHERE page_id = ${id}`)) as unknown as { state: Buffer; state_vector: Buffer }[]
    await browser(O, true)
    const reader = await open(id)
    await synced(reader)
    await browser(M, true)
    const m = await open(id)
    await synced(m)
    write(m, ' tuesday')
    await until(async () => (await inDatabase(id)) === '|monday tuesday|', 'the store')
    m.leave()
    await until(() => !m.copy.pending(), 'their edit stored')
    await until(() => Y.decodeStateVector(reader.copy.stored()).size === Y.decodeStateVector(Y.encodeStateVector(reader.doc)).size, 'the reader hears of it')
    me = O
    await kill()
    await db.execute(sql`UPDATE page_docs SET state = ${backup.state}, state_vector = ${backup.state_vector} WHERE page_id = ${id}`)
    await start()
    await until(() => reader.blocked, 'the decision', 40_000)
    assert.deepEqual(reader.blocked, { kind: 'recover', reason: 'replaced' })
    assert.equal(await inDatabase(id), '|monday|')
    reader.leave()
  })

  it('closed a moment after the last letter, and the server lives: an older version restored later is not undone and nothing is asked', async () => {
    const id = await newPage('good')
    await api(O, 'POST', `/pages/${id}/snapshots`, {})
    const [snap] = (await api(O, 'GET', `/pages/${id}/snapshots`)).snapshots
    await browser(O)
    const a = await open(id)
    await synced(a)
    write(a, ' bad')
    await synced(a)
    await a.crash()
    assert.deepEqual((await device()).pages, [id])
    await until(async () => (await inDatabase(id)) === '|good bad|', 'the store')
    await api(O, 'POST', `/pages/${id}/snapshots/${snap.id}/restore`)
    await restartApp()
    const b = await open(id)
    await until(() => b.blocked || b.p.isSynced, 'an answer')
    assert.notEqual(b.blocked?.kind, 'recover')
    await sleep(300)
    b.leave()
    const c = await open(id)
    await synced(c)
    assert.equal(text(c.doc), '|good|')
    assert.deepEqual(await device(), { pages: [], recovery: [] })
    c.leave()
  })

  it('killed, and an older version restored before the tab is back: the page stays restored, the words are kept aside', async () => {
    const [{ id }] = await killedInTime(O, async () => {
      const page = await newPage('good')
      const a = await open(page)
      await synced(a)
      write(a, ' lost')
      await synced(a)
      await sleep(500)
      return [{ id: page, tab: a }]
    }, async (page) => (await inDatabase(page)).includes('lost'))
    await api(M, 'POST', `/pages/${id}/snapshots`, {})
    const [snap] = (await api(M, 'GET', `/pages/${id}/snapshots`)).snapshots
    await api(M, 'POST', `/pages/${id}/snapshots/${snap.id}/restore`)
    await restartApp()
    const b = await open(id)
    await until(() => b.blocked, 'the decision', 45_000)
    assert.deepEqual(b.blocked, { kind: 'recover', reason: 'restored' })
    assert.deepEqual(await device(), { pages: [], recovery: ['restored'] })
    assert.equal((await inDatabase(id)).includes('lost'), false)
    b.leave()
  })

  it('canvas: a card made, moved or written on a moment before the kill is there again', async () => {
    const id = await newCanvas()
    await browser(O)
    for (const [what, c] of [['made', card('a', 0, '')], ['moved', card('a', 300, '')], ['written on', card('a', 300, 'words')]] as const) {
      const was = await cardsInDatabase(id)
      const a = await open(id)
      await synced(a)
      put(a, c)
      await synced(a)
      await sleep(600)
      await kill()
      assert.equal(await cardsInDatabase(id), was, `${what}: the server had it only in memory`)
      await a.crash()
      await start()
      await restartApp()
      const b = await open(id)
      assert.equal(cards(b.doc), `a@${c.x}:${c.text}`, `${what}: shown before the server answers`)
      await synced(b)
      assert.equal(b.blocked, null)
      await until(async () => (await cardsInDatabase(id)) === `a@${c.x}:${c.text}`, `${what}: in the database`)
      await until(async () => (await device()).pages.length === 0, 'an empty device')
      b.leave()
      await sleep(300)
    }
  })

  it('canvas: nobody opens it again, two tabs, and what was deleted stays deleted', async () => {
    const id = await newCanvas()
    await browser(O)
    const a = await open(id)
    const b = await open(id, 'another tab')
    await synced(a)
    await synced(b)
    put(a, card('gone', 0, 'x'))
    await until(async () => (await cardsInDatabase(id)) === 'gone@0:x', 'the store')
    await until(() => cards(b.doc) === 'gone@0:x', 'the card in the other tab')
    put(a, card('a', 1, 'one'))
    put(b, card('b', 2, 'two'))
    b.doc.transact(() => b.doc.getMap('cnodes').delete('gone'), 'local')
    await synced(a)
    await synced(b)
    await sleep(600)
    await kill()
    await a.crash()
    await b.crash()
    assert.equal(await cardsInDatabase(id), 'gone@0:x')
    await start()
    for (const d of await store.listDocs(O.id)) store.dump().docs.get(`${O.id}\u0000${d.pageId}`).record.savedAt -= 60_000
    clock = 60_000
    await restartApp()
    await until(async () => (await cardsInDatabase(id)) === 'a@1:one b@2:two', 'both in the database')
    await until(async () => (await device()).pages.length === 0, 'an empty device')
    assert.deepEqual((await device()).recovery, [])
  })

  it('canvas: locked or put in the trash meanwhile, it is kept aside; no longer visible, it goes', async () => {
    const made = await killedInTime(M, async () => {
      const tabs: { id: string; tab: Tab }[] = []
      for (let i = 0; i < 3; i++) {
        const id = await newCanvas()
        const tab = await open(id)
        await synced(tab)
        tabs.push({ id, tab })
      }
      // all at once: the first one would else be stored while the last one is opened
      tabs.forEach(({ tab }, i) => put(tab, card('a', i, 'mine')))
      await Promise.all(tabs.map(({ tab }) => synced(tab)))
      await sleep(500)
      return tabs
    }, async (id) => (await cardsInDatabase(id)) !== '')
    const all = made.map((m) => m.id)
    const [locked, trashed, hidden] = all
    await api(O, 'PUT', `/pages/${locked}/lock`, { locked: true })
    await db.execute(sql`UPDATE pages SET deleted_at = now() WHERE id = ${trashed}`)
    await db.execute(sql`UPDATE pages SET scope = 'private', created_by = ${O.id} WHERE id = ${hidden}`)
    const reasons: Record<string, unknown> = { [locked]: { kind: 'recover', reason: 'readonly' }, [trashed]: { kind: 'recover', reason: 'trashed' }, [hidden]: { kind: 'forget' } }
    for (const id of all) {
      const t = await open(id)
      await until(() => t.blocked, 'the decision', 45_000)
      assert.deepEqual(t.blocked, reasons[id])
      t.leave()
      assert.equal(await cardsInDatabase(id), '')
    }
    assert.deepEqual((await device()).pages, [])
    assert.deepEqual((await device()).recovery.sort(), ['readonly', 'trashed'])
  })

  /** O works on canvases without a server, M on the same ones after that; O comes back in one of three ways. */
  async function apart(how: 'opened again' | 'nobody opens it' | 'the tab was open all along', n: number, first: ReturnType<typeof card>[], mine: (t: Tab) => void, theirs: (doc: InstanceType<typeof Y.Doc>) => void) {
    await browser(O)
    const boards: { id: string; t: Tab }[] = []
    for (let i = 0; i < n; i++) {
      const id = await newCanvas()
      const t = await open(id)
      await synced(t)
      for (const c of first) put(t, c)
      boards.push({ id, t })
    }
    const Provider = boards[0].t.p.constructor
    await until(async () => (await device()).pages.length === 0, 'the first cards in the database')
    await sleep(300)
    await kill()
    for (const b of boards) mine(b.t)
    await sleep(700)
    const stays = how === 'the tab was open all along'
    if (!stays) for (const b of boards) await b.t.crash()
    let go = () => {}
    const held = new Promise<void>((r) => (go = r))
    const plain = g.fetch
    g.fetch = async (url: string, init: unknown) => {
      if (String(url).includes('/sync-check')) await held
      return plain(url, init)
    }
    try {
      await start()
      const visits: (() => Promise<void>)[] = []
      for (const b of boards) visits.push(await visit(M, b.id, Provider, theirs))
      for (const stored of visits) await stored()
    } finally {
      go()
      g.fetch = plain
    }
    if (how === 'nobody opens it') for (const d of await store.listDocs(O.id)) store.dump().docs.get(`${O.id}\u0000${d.pageId}`).record.savedAt -= 60_000
    if (!stays) await restartApp()
    if (how === 'opened again') for (const b of boards) b.t = await open(b.id)
    if (how !== 'nobody opens it') for (const b of boards) await synced(b.t)
    await until(async () => (await device()).pages.length === 0, 'an empty device', 60_000)
    const out: string[] = []
    for (const b of boards) out.push(await boardInDatabase(b.id))
    if (how !== 'nobody opens it') for (const b of boards) {
      assert.equal(b.t.blocked, null)
      assert.equal(`${cards(b.t.doc)}|${lines(b.t.doc)}`, await boardInDatabase(b.id), 'the same on the screen')
      b.t.leave()
    }
    return out
  }

  for (const how of ['opened again', 'nobody opens it', 'the tab was open all along'] as const) {
    it(`canvas: moved here, rewritten and deleted there meanwhile: nobody's work is undone (${how})`, async () => {
      const out = await apart(
        how,
        8,
        [card('a', 0, 'old'), card('b', 10, 'b'), card('c', 20, 'c')],
        (t) => {
          put(t, card('a', 300, 'old'))
          put(t, card('b', 400, 'b'))
          t.doc.transact(() => t.doc.getMap('cedges').set('l', { id: 'l', fromNode: 'a', toNode: 'c' }), 'local')
        },
        (d) => {
          nodes(d).set('a', card('a', 0, 'new'))
          nodes(d).delete('b')
          nodes(d).delete('c')
        },
      )
      assert.deepEqual(out, Array(8).fill('a@300:new|'))
      assert.deepEqual((await device()).recovery, [])
    })
  }

  it('canvas: different cards on both sides, made, moved, written on and deleted: all of it, without a question', async () => {
    const out = await apart(
      'opened again',
      3,
      [card('a', 0, 'a'), card('b', 0, 'b'), card('c', 0, 'c'), card('d', 0, 'd')],
      (t) => {
        put(t, card('a', 1, 'mine'))
        put(t, card('n', 5, 'new'))
        t.doc.transact(() => nodes(t.doc).delete('d'), 'local')
      },
      (d) => {
        nodes(d).set('b', card('b', 2, 'theirs'))
        nodes(d).set('m', card('m', 6, 'also new'))
        nodes(d).delete('c')
      },
    )
    assert.deepEqual(out, Array(3).fill('a@1:mine b@2:theirs m@6:also new n@5:new|'))
    assert.deepEqual((await device()).recovery, [])
  })

  it('canvas: the same words changed on both sides: theirs stay, mine are asked about, each once', async () => {
    const { reviveItem } = await webModule('offline/recovery.ts')
    const out = await apart('nobody opens it', 2, [card('a', 0, 'old')], (t) => put(t, card('a', 7, 'mine')), (d) => nodes(d).set('a', card('a', 0, 'theirs')))
    assert.deepEqual(out, Array(2).fill('a@7:theirs|'))
    const items = await store.listRecovery(O.id)
    assert.deepEqual(items.map((i: any) => i.reason), ['both', 'both'])
    const [one, two] = items
    assert.deepEqual(await reviveItem(one, []), { kind: 'ask', clashes: [{ id: 'a', mine: 'mine', current: 'theirs' }] })
    assert.deepEqual(await reviveItem(one, [], new Map([['a', 'mine']])), { kind: 'merged' })
    assert.equal(await boardInDatabase(one.pageId), 'a@7:mine|')
    assert.deepEqual(await reviveItem(two, [], new Map([['a', 'both']])), { kind: 'merged' })
    assert.equal(await boardInDatabase(two.pageId), 'a-k@31:mine a@7:theirs|')
    assert.deepEqual((await device()).recovery, [])
  })

  it('canvas: signed out, or somebody else signs in: nothing of it is left or shown', async () => {
    const id = await newCanvas()
    await browser(O)
    const a = await open(id)
    await synced(a)
    put(a, card('a', 0, 'mine'))
    await sleep(600)
    assert.deepEqual((await device()).pages, [id])
    await kill()
    await a.crash()
    await start()
    me = M
    await restartApp()
    const m = await open(id)
    assert.equal(cards(m.doc), '')
    await synced(m)
    assert.equal(cards(m.doc), '')
    assert.deepEqual((await store.listDocs(O.id)).length + (await store.listDocs(M.id)).length, 0)
    m.leave()
  })

  it('somebody else signs in while a page of mine is on its way up: nothing of it lands in theirs', async () => {
    const id = await newPage('start')
    await browser(M)
    const a = await open(id)
    await synced(a)
    write(a, ' private words')
    await synced(a)
    await sleep(500)
    await kill()
    await a.crash()
    await start()
    await api(O, 'PUT', `/pages/${id}/lock`, { locked: true })
    let asked = false
    let go = () => {}
    const answer = new Promise<void>((r) => (go = r))
    const plain = g.fetch
    g.fetch = async (url: string, init: unknown) => {
      const r = await plain(url, init)
      if (String(url).includes(`${id}/sync-check`)) {
        asked = true
        await answer
      }
      return r
    }
    const up = uploadPage({ pageId: id, wsId, title: 'Page' })
    await until(() => asked, 'the question')
    g.fetch = plain
    await browser(O)
    go()
    await up
    await sleep(300)
    assert.deepEqual(await device(), { pages: [], recovery: [] })
  })

  it('no right to see the page any more: the copy goes, unread; a page in the trash that was stored is not asked about', async () => {
    const id = await newPage('secret')
    const other = await newPage('old')
    await browser(M)
    for (const p of [id, other]) {
      const t = await open(p)
      await synced(t)
      write(t, ' words')
      await synced(t)
      await t.crash()
    }
    assert.equal((await device()).pages.length, 2)
    await until(async () => (await inDatabase(other)) === '|old words|' && (await inDatabase(id)) === '|secret words|', 'the stores')
    await db.execute(sql`UPDATE pages SET scope = 'private', created_by = ${O.id} WHERE id = ${id}`)
    await db.execute(sql`UPDATE pages SET deleted_at = now() WHERE id = ${other}`)
    await rt.sweepWorkspace(wsId, new Set(), rt.pageStillThere)
    assert.deepEqual(await device(), { pages: [], recovery: [] })
  })
})
