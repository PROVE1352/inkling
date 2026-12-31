// [db] Collab sockets with the real server (docs/adr/3117-*): the name on a cursor is the one the server knows, a socket that
// speaks too fast is read later and loses nothing, and one that names thousands of documents is cut.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
const webDir = path.resolve(process.cwd(), '../web')
/* eslint-disable @typescript-eslint/no-explicit-any */
async function loadProvider(): Promise<any> {
  const main = createRequire(path.join(webDir, 'package.json')).resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('[db] collab sockets: names and rate (ADR 3117)', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const A = await import('./collabAwareness')
  const R = await import('./collabSocketRate')
  const collab = await import('./collab')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await loadProvider()
  type U = Awaited<ReturnType<typeof h.makeUser>>

  let server: ReturnType<typeof createServer>
  let port = 0
  const open: { destroy: () => void }[] = []
  before(async () => {
    server = createServer((_r, s) => s.end())
    collab.attachCollab(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as AddressInfo).port
  })
  after(async () => {
    for (const c of open) c.destroy()
    await new Promise<void>((r) => server.close(() => r()))
    await collab.destroyCollab()
    await closeDb()
  })
  const until = async (cond: () => boolean, what: string, ms = 20_000) => {
    for (const end = Date.now() + ms; !cond(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
  }
  const tab = async (u: U, name: string) => {
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: u.cookie } })
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab?schema=2`, WebSocketPolyfill: CookieSocket, delay: 50, minDelay: 50, maxDelay: 200 })
    let closes = 0
    socket.on('close', () => closes++)
    const doc = new Y.Doc()
    const provider = new HocuspocusProvider({ websocketProvider: socket, name, document: doc, token: 'cookie', broadcast: false, preserveConnection: true })
    open.push(provider, socket)
    await until(() => provider.isSynced, 'sync')
    return { doc, provider, socket, closes: () => closes, seen: (id: number) => provider.awareness.getStates().get(id) as any }
  }

  it('a cursor carries the name and the account of whoever sends it, whatever it says', async () => {
    const ann = await h.makeUser('Ann')
    const mal = await h.makeUser('말로리 the Second 🙂')
    const ws = await h.makeWorkspace(ann, [mal])
    const page = await h.makeDocPage(ws.id, ann.id, 'P', [] as never)
    const a = await tab(ann, page.id)
    const m = await tab(mal, page.id)
    const user = (u: U, name = u.name) => ({ name, color: '#30bced', id: u.id })
    a.provider.setAwarenessField('user', user(ann))
    const id = m.doc.clientID
    // shorter than the real name, longer, none at all, and the account of somebody else
    for (const [k, said] of [user(ann), { ...user(ann), name: 'Ann '.repeat(30) }, { color: '#30bced' }, user(mal, ''), user(mal)].entries()) {
      m.provider.setAwarenessField('user', said)
      m.provider.setAwarenessField('cursor', { k })
      await until(() => a.seen(id)?.cursor?.k === k, `state ${k}`)
      const got = a.seen(id).user
      assert.equal(got.name, mal.name, `state ${k}`)
      assert.equal(got.color, '#30bced')
      if ('id' in said) assert.equal(got.id, mal.id)
    }
    // and under Ann's own client id
    const theirs = m.provider.awareness
    const clock = theirs.meta.get(a.doc.clientID).clock
    theirs.states.set(a.doc.clientID, { user: user(ann), cursor: 'moved' })
    theirs.meta.set(a.doc.clientID, { clock: clock + 1, lastUpdated: Date.now() })
    theirs.emit('update', [{ added: [], updated: [a.doc.clientID], removed: [] }, 'local'])
    const live = collab.hocuspocus.documents.get(page.id)! as any
    await until(() => live.awareness.getStates().get(a.doc.clientID)?.cursor === 'moved', 'the forged state')
    assert.equal(live.awareness.getStates().get(a.doc.clientID).user.name, mal.name)
    assert.equal(a.closes() + m.closes(), 0)
    assert.equal(A.awarenessStats.refused, 0)
  })

  it('twelve thousand messages at once are read at the rate, no edit among them is lost, and the others type on', async () => {
    const ann = await h.makeUser('ann')
    const bob = await h.makeUser('bob')
    const ws = await h.makeWorkspace(ann, [bob])
    const page = await h.makeDocPage(ws.id, ann.id, 'P', [] as never)
    const a = await tab(ann, page.id)
    const b = await tab(bob, page.id)
    const before = R.socketRateStats.pauses
    for (let i = 0; i < 500; i++) b.doc.getText('t').insert(0, 'b')
    await until(() => b.provider.unsyncedChanges === 0, 'ordinary edits')
    assert.equal(R.socketRateStats.pauses, before, 'not slowed')
    const t0 = Date.now()
    // counted, not timed: at no moment more than the burst and the rate since. 100 for the other person's messages
    const readBefore = R.socketRateStats.read
    let over = -Infinity
    const watch = setInterval(() => {
      const read = R.socketRateStats.read - readBefore // before the clock is read
      over = Math.max(over, read - R.FRAMES_BURST - ((Date.now() - t0) * R.FRAMES_PER_SEC) / 1000 - 100)
    }, 5)
    const name = Buffer.from(page.id)
    const nothing = Buffer.concat([Buffer.from([name.length]), name, Buffer.from([1, 1, 0])]) // awareness of nobody
    for (let i = 0; i < 12_000; i++) {
      a.socket.webSocket.send(nothing)
      if (i % 100 === 0) a.doc.getText('t').insert(0, 'a')
    }
    let worst = 0
    for (let i = 0; i < 20; i++) {
      const t = Date.now()
      b.doc.getText('t').insert(0, 'c')
      await until(() => b.provider.unsyncedChanges === 0, 'the other person')
      worst = Math.max(worst, Date.now() - t)
    }
    await until(() => a.provider.unsyncedChanges === 0, 'all acknowledged', 40_000)
    const ms = Date.now() - t0
    clearInterval(watch)
    console.log(`[3117] 12,000 messages in ${ms} ms, ${R.socketRateStats.pauses - before} pauses; the other person waited ${worst} ms at most`)
    assert.ok(R.socketRateStats.pauses > before && ms >= 6500, `${R.socketRateStats.pauses - before} pauses, ${ms} ms`)
    assert.ok(over <= 0, `${over} messages more than the rate allows`)
    await until(() => b.doc.getText('t').length === 640, 'everything at the other person')
    assert.equal(collab.hocuspocus.documents.get(page.id)!.getText('t').length, 640)
    assert.equal(a.closes() + b.closes(), 0)
  })

  it('a socket that names thousands of documents is cut', async () => {
    const u = await h.makeUser('names')
    const ws = new WebSocket(`ws://127.0.0.1:${port}/collab`, { headers: { cookie: u.cookie } })
    let closed = false
    ws.on('close', () => (closed = true))
    ws.on('error', () => {})
    await until(() => ws.readyState === WebSocket.OPEN, 'open')
    for (let i = 0; i < R.MAX_NAMES_PER_SOCKET + 1 && !closed; i++) {
      const name = Buffer.from(randomUUID())
      ws.send(Buffer.concat([Buffer.from([name.length]), name, Buffer.from([0, 0, 1, 0])]))
    }
    await until(() => closed, 'the close')
  })
})
