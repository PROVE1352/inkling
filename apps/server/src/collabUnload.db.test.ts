// A page has one document in memory, however people come and go while it is stored and unloaded
// (collabUnload.ts). Two documents of one page write over each other's text.
// run-tests: db-exclusive (locks tables)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db collabUnload
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { Document } from '@hocuspocus/server'
import postgres from 'postgres'

it('Hocuspocus is the version collabUnload.ts was written for', () => {
  const main = createRequire(import.meta.url).resolve('@hocuspocus/server')
  const { version } = JSON.parse(readFileSync(path.join(path.dirname(main), '../package.json'), 'utf8')) as { version: string }
  assert.equal(version, '2.15.3', 'read unloadDocument, createDocument and their callers in the new version, then change collabUnload.ts and this line')
})

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] one document in memory per page', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { docFromStoredState } = await import('./yState')
  const Y = await import('yjs')
  const collab = await import('./collab')
  const { hocuspocus } = collab
  const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  after(async () => {
    await collab.destroyCollab()
    await admin.end()
    await closeDb()
  })

  let owner: { id: string }
  let ws: string
  let page: string
  before(async () => {
    owner = await h.makeUser('Olivia')
    ws = (await h.makeWorkspace(owner)).id
  })
  beforeEach(async () => {
    page = (await h.makeDocPage(ws, owner.id, 'Doc', [{ type: 'paragraph', content: [{ type: 'text', text: 'v1', styles: {} }] }] as never)).id
  })

  const live = () => hocuspocus.documents.get(page)
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const until = async (what: string, ok: () => unknown) => {
    for (const end = Date.now() + 8_000; !(await ok()); await sleep(5)) assert.ok(Date.now() < end, what)
  }
  /** Opens the page as a browser does. */
  const come = async (): Promise<Document> => {
    const d = await hocuspocus.createDocument(page, {}, 'socket', { isAuthenticated: true, readOnly: false, requiresAuthentication: true })
    d.addDirectConnection()
    return d
  }
  /** Types `key` into the text, so that its index has something to write, and notes it in a map. */
  const write = (d: Document, key: string) =>
    void d.transact(
      () => {
        let el: unknown = d.getXmlFragment('document')
        while (!(el instanceof Y.XmlText)) el = (el as { get: (i: number) => unknown }).get(0)
        el.insert(0, `${key} `)
        d.getMap('test').set(key, true)
      },
      { context: {}, socketId: 'socket' },
    )
  /** What Hocuspocus does when a socket closes (handleConnection, onClose). */
  const leave = (d: Document) => {
    d.removeDirectConnection()
    if (d.getConnectionsCount() > 0) return
    const store = `onStoreDocument-${d.name}`
    if (hocuspocus.debouncer.isDebounced(store)) hocuspocus.debouncer.executeNow(store)
    else void hocuspocus.unloadDocument(d)
  }
  const stored = async () => {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${page}`)) as unknown as { state: Buffer }[]
    return [...docFromStoredState(row.state).getMap('test').keys()].sort()
  }
  /** Holds writes to `table` until the returned function is called. */
  const hold = async (table: string) => {
    let go!: () => void
    const held = new Promise<void>((r) => (go = r))
    let done!: Promise<unknown>
    await new Promise<void>((on) => {
      done = admin.begin(async (tx) => {
        await tx.unsafe(`LOCK TABLE ${table} IN EXCLUSIVE MODE`)
        on()
        await held
      })
    })
    return () => (go(), done)
  }

  it('the late end of an old document leaves the new one alone', async () => {
    leave(await come()) // indexed once, so that opening it does not wait for the index
    await until('unloaded', () => !live())
    const release = await hold('page_texts')
    const old = await come()
    write(old, 'one')
    leave(old)
    await until('the first edit is stored, its index waits', async () => (await stored()).includes('one'))
    // someone only looks, and leaves: nothing is due, so the document goes at once
    leave(await come())
    await until('the document is unloaded', () => live() !== old)
    const olivia = await come()
    await release()
    await sleep(300)
    assert.equal(live(), olivia, 'her document is still the one in memory')
    const minho = await come()
    assert.equal(minho, olivia)
    write(olivia, 'olivia')
    write(minho, 'minho')
    leave(olivia)
    leave(minho)
    await until('the page is unloaded', () => !live())
    assert.deepEqual(await stored(), ['minho', 'olivia', 'one'])
  })

  it('who opens the page while it is unloaded gets the document that stays', async () => {
    for (const how of ['unload', 'disconnect']) {
      for (let k = 0; k < 40; k++) {
        const first = await hocuspocus.openDirectConnection(page, {})
        if (how === 'unload') leave(first.document!)
        else void first.disconnect()
        for (let i = 0; i < k; i++) await Promise.resolve()
        const d = await come()
        await sleep(2)
        assert.equal(live(), d, `${how}, ${k} steps later`)
        leave(d)
        await until('unloaded again', () => !live())
      }
    }
  })

  // A write of the server stores the document it holds. When that one has left memory, whoever opens the page gets
  // another one from before the write, and their next store takes it back.
  it('what the server writes over a connection of its own, taken while the page is unloaded, stays', async () => {
    const written: string[] = []
    for (const how of ['unload', 'disconnect']) {
      for (let k = 0; k < 40; k++) {
        const first = await hocuspocus.openDirectConnection(page, {})
        if (how === 'unload') leave(first.document!)
        else void first.disconnect()
        for (let i = 0; i < k; i++) await Promise.resolve()
        const own = await hocuspocus.openDirectConnection(page, {})
        await sleep(2)
        const person = await come()
        await own.transact((d) => void d.getMap('test').set(`server ${how} ${k}`, true))
        write(person, `person ${how} ${k}`)
        await own.disconnect()
        leave(person)
        written.push(`server ${how} ${k}`, `person ${how} ${k}`)
        await until('unloaded again', () => !live())
      }
    }
    assert.deepEqual(await stored(), written.sort())
  })

  it('what is typed while the page is stored for its unload is there when it is opened again', async () => {
    const d = await come()
    d.getMap('test').set('first', true) // as a late change: no store is due, so the unload stores it
    const release = await hold('page_docs')
    leave(d)
    await sleep(200)
    assert.equal(await come(), d)
    write(d, 'second')
    leave(d)
    await sleep(50)
    await release()
    while (live() === d) await new Promise((r) => setImmediate(r))
    const again = await come()
    assert.deepEqual([...again.getMap('test').keys()].sort(), ['first', 'second'])
    leave(again)
    await until('nothing is left in memory', () => !live())
  })

  it('who opens the page as soon as its load has failed gets the text, not the empty document of that load', async () => {
    const persistence = hocuspocus.configuration.extensions.find((e) => e.onLoadDocument && e.beforeUnloadDocument)!
    const load = persistence.onLoadDocument!
    let fails = 1
    persistence.onLoadDocument = async (data) => {
      if (fails-- <= 0) return load.call(persistence, data)
      await sleep(5)
      throw new Error('injected: load failed')
    }
    try {
      let d: Document | null = null
      while (!d) d = await come().catch(() => null)
      assert.match(d.getXmlFragment('document').toString(), /v1/)
      assert.equal(await come(), d)
      write(d, 'one')
      leave(d)
      leave(d)
      await until('unloaded', () => !live())
      assert.deepEqual(await stored(), ['one'])
    } finally {
      persistence.onLoadDocument = load
    }
  })

  it('a document that was never loaded is not stored; a new page without a body is', async () => {
    const empty = new Document(page)
    const store = (socketId: string) =>
      hocuspocus.hooks('onStoreDocument', { documentName: page, document: empty, socketId, instance: hocuspocus, clientsCount: 0, context: {}, requestHeaders: {}, requestParameters: new URLSearchParams() })
    empty.getMap('test').set('nothing', true)
    await store('socket')
    await assert.rejects(store('server'), /not loaded/, 'who writes through the server hears of it')
    assert.deepEqual(await stored(), [])
    empty.destroy() // ends its timer

    await db.execute(sql`DELETE FROM page_docs WHERE page_id = ${page}`)
    const c = await hocuspocus.openDirectConnection(page, {})
    await c.transact((d) => void d.getMap('test').set('first', true))
    await c.disconnect()
    assert.deepEqual(await stored(), ['first'])
  })
})
