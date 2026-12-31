// apps/web/src/lib/ackCount.ts and reconnect.ts against a real Hocuspocus server, over sockets that break in every way
// a line can (docs/adr/3045-*). No database. What must hold, whatever happens:
//   1. when the provider says everything is acknowledged, the server has everything;
//   2. when the server has everything and the line is well, the provider says so.
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Hocuspocus } from '@hocuspocus/server'
import { WebSocket, WebSocketServer } from 'ws'
import * as Y from 'yjs'
import { endSilentLines, keepOneDocument } from './collabUnload'

// The provider and the web app's own modules live in apps/web; like offlineSync.db.test.ts, not type-checked here.
/* eslint-disable @typescript-eslint/no-explicit-any */
const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web')
const webModule = (rel: string): Promise<any> => import(pathToFileURL(path.join(webDir, 'src/lib', rel)).href)
async function providerModule(): Promise<any> {
  const main = createRequire(path.join(webDir, 'package.json')).resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function until(ok: () => boolean, what: string | (() => string), ms = 8000) {
  for (const end = Date.now() + ms; !ok(); await sleep(5)) if (Date.now() > end) assert.fail(`never: ${typeof what === 'string' ? what : what()}`)
}

/** The line between one browser and the server. */
class Line {
  up = true
  /** nothing passes and nobody is told, as when a laptop sleeps or changes its network */
  stalled = false
  /** the server's messages arrive this much later */
  delay = 0
  sockets = new Set<WebSocket>()
  opened = 0
  held: (() => void)[] = []
  pass(fn: () => void, late = 0) {
    if (this.stalled) this.held.push(fn)
    else if (late) setTimeout(() => this.pass(fn), late)
    else fn()
  }
  /** what stood still moves on (what was written to a socket that is gone by now goes nowhere) */
  resume() {
    this.stalled = false
    for (const fn of this.held.splice(0)) fn()
  }
  drop() {
    for (const s of this.sockets) s.terminate()
  }
  down() {
    this.up = false
    this.drop()
  }
}

describe('acknowledged means on the server (ADR 3045)', () => {
  // What the app's database is: a document that leaves memory has been stored, and comes back from there. So what the server has
  // is not only what is in its memory: an answer may be on its way while the document leaves.
  const database = () => {
    const stored = new Map<string, Uint8Array>()
    return {
      stored,
      async onStoreDocument({ documentName, document }: any) {
        stored.set(documentName, Y.encodeStateAsUpdate(document))
      },
      async onLoadDocument({ documentName, document }: any) {
        if (stored.has(documentName)) Y.applyUpdate(document, stored.get(documentName)!)
      },
    }
  }
  const databases = new Map<Hocuspocus, Map<string, Uint8Array>>()
  // Signing in is required, as in the app (it has to be said here: set later it counts for nothing). Without it a page let go of alone is
  // opened again, empty, by the next edit sent to it, which is acknowledged though what it was typed into is missing.
  const start = (options: object) => {
    const db = database()
    const h = new Hocuspocus({ quiet: true, debounce: 50, extensions: [db], onAuthenticate: async () => {}, ...options } as any)
    databases.set(h, db.stored)
    keepOneDocument(h) // as collab.ts: without it a page opened again while it leaves memory is lost
    endSilentLines(h)
    return h
  }
  const server = start({ unloadImmediately: false })
  let http: Server
  let port = 0
  let lib: any
  let countAcksExactly: (p: any, onTooLarge?: () => void) => void
  let isAcknowledged: (p: any) => boolean
  let createReconnect: any
  let withSocket: any
  const open = new Set<{ close: () => void }>()

  // as the app's server: at most 2 MB in one message
  const strict = start({})
  let strictHttp: Server
  let strictPort = 0
  // nobody signed in for a while is sent away (4401), after 0.4 s here instead of 30. The same time is given to an answer to a
  // ping, so what is not about that time has no place here: a busy machine takes longer
  const hasty = start({ timeout: 400 })
  let hastyHttp: Server
  let hastyPort = 0
  const listen = async (h: Hocuspocus, maxPayload: number) => {
    const at = createServer()
    new WebSocketServer({ server: at, maxPayload }).on('connection', (ws, req) => {
      ws.on('error', () => {})
      h.handleConnection(ws, req)
    })
    await new Promise<void>((r) => at.listen(0, '127.0.0.1', r))
    return at
  }

  before(async () => {
    lib = await providerModule()
    ;({ countAcksExactly, isAcknowledged } = await webModule('ackCount.ts'))
    ;({ createReconnect, withSocket } = await webModule('reconnect.ts'))
    http = await listen(server, 100 * 1024 * 1024)
    port = (http.address() as AddressInfo).port
    strictHttp = await listen(strict, 2 * 1024 * 1024)
    strictPort = (strictHttp.address() as AddressInfo).port
    hastyHttp = await listen(hasty, 2 * 1024 * 1024)
    hastyPort = (hastyHttp.address() as AddressInfo).port
  })
  after(async () => {
    for (const b of open) b.close()
    for (const h of [http, strictHttp, hastyHttp]) {
      h.closeAllConnections()
      await new Promise((r) => h.close(r))
    }
  })

  let names = 0
  /** A browser with one document open. `doc`: what its device copy held. */
  function browser(opts: { name?: string; doc?: Y.Doc; line?: Line; token?: () => Promise<string>; fixed?: boolean; strict?: boolean; hasty?: boolean; socket?: any; onZero?: () => void } = {}) {
    const line = opts.line ?? new Line()
    const name = opts.name ?? `doc${++names}`
    const doc = opts.doc ?? new Y.Doc()
    const [on, at] = opts.hasty ? [hasty, hastyPort] : opts.strict ? [strict, strictPort] : [server, port]
    class LineSocket extends WebSocket {
      constructor(_url: string, protocols?: string | string[]) {
        super(line.up ? `ws://127.0.0.1:${at}` : 'ws://127.0.0.1:1', protocols)
        line.opened++
        line.sockets.add(this)
        this.on('close', () => line.sockets.delete(this))
        this.on('error', () => {})
      }
      send(data: any) {
        line.pass(() => {
          if (this.readyState === WebSocket.OPEN) super.send(data)
        })
      }
      addEventListener(type: any, fn: any) {
        // removed again by Hocuspocus's own list of handlers when it gives a socket up
        super.addEventListener(type, type === 'message' ? this.#late(fn) : fn)
      }
      removeEventListener(type: any, fn: any) {
        super.removeEventListener(type, this.#wrapped.get(fn) ?? fn)
        this.#gone.add(fn)
      }
      #wrapped = new Map<any, any>()
      #gone = new Set<any>()
      #late(fn: any) {
        const w = (e: any) => line.pass(() => !this.#gone.has(fn) && fn(e), line.delay)
        this.#wrapped.set(fn, w)
        return w
      }
    }
    const socket = opts.socket ?? new lib.HocuspocusProviderWebsocket({ url: 'ws://x', WebSocketPolyfill: LineSocket, delay: 20, minDelay: 20, maxDelay: 60 })
    const provider = new lib.HocuspocusProvider({ websocketProvider: socket, name, document: doc, broadcast: false, preserveConnection: true, token: opts.token ?? 'cookie' })
    if (opts.fixed !== false) countAcksExactly(provider)
    const text = doc.getText('t')
    /** what the server has: in memory, or stored when it left */
    const kept = (): Y.Doc => {
      const d = on.documents.get(name)
      if (d && !d.isLoading) return d
      const update = databases.get(on)!.get(name)
      const copy = new Y.Doc()
      if (update) Y.applyUpdate(copy, update)
      return copy
    }
    const missing = () => {
      const has = Y.decodeStateVector(Y.encodeStateVector(kept()))
      return [...Y.decodeStateVector(Y.encodeStateVector(doc))].filter(([client, clock]) => (has.get(client) ?? 0) < clock).map(([client, clock]) => `${client}: ${has.get(client) ?? 0} of ${clock}`)
    }
    const onServer = () => missing().length === 0
    const textThere = () => kept().getText('t').toString()
    /** for the message of a failure: some texts here are megabytes */
    const short = () => (text.length > 200 ? `${text.toString().slice(0, 200)}… (${text.length})` : text.toString())
    const there = () => {
      const d = on.documents.get(name)
      return `${d ? `in memory${d.isLoading ? ', loading' : ''}, ${d.getConnectionsCount()} connected` : 'not in memory'}, ${databases.get(on)!.has(name) ? 'stored' : 'never stored'}`
    }
    const broken: string[] = []
    // what passed last, for the message of a failure
    const seen: string[] = []
    const kind = (data: ArrayBuffer | Uint8Array) => {
      const b = new Uint8Array(data)
      const type = b[1 + b[0]]
      return type === 0 || type === 4 ? `sync${b[2 + b[0]]}` : (['', 'awareness', 'auth', '', '', 'stateless', '', 'close', 'ack'][type] ?? String(type))
    }
    const note = (what: string) => seen.push(`${what} #${socket.identifier} (${provider.unsyncedChanges})`) > 30 && seen.shift()
    provider.on('open', () => note('open'))
    provider.on('message', ({ event }: any) => note(`< ${kind(event.data)}`))
    provider.on('outgoingMessage', ({ message }: any) => note(`> ${message.description ?? message.type}`))
    for (const e of ['close', 'disconnect']) provider.on(e, () => note(e))
    provider.on('unsyncedChanges', ({ number }: any = {}) => {
      void number
      if (provider.unsyncedChanges < 0) broken.push('below zero')
      if (provider.unsyncedChanges !== 0) return
      const lacks = missing()
      if (lacks.length) broken.push(`acknowledged without the server having "${short()}" (client: clock ${lacks.join(', ')}; ${there()})\n${seen.join('\n')}`)
      opts.onZero?.()
    })
    const b = {
      line,
      name,
      doc,
      socket,
      provider,
      onServer,
      textThere,
      /** the server's end of this document's connection */
      serverEnd: (): any => on.documents.get(name)!.getConnections()[0],
      inMemory: () => on.documents.has(name),
      type: (s: string) => {
        for (const c of s) text.insert(text.length, c)
      },
      said: () => provider.unsyncedChanges === 0,
      /** what checkConnection does once nothing has come for 30 s: the library gives the socket up without a 'close' */
      giveUp: () => {
        socket.lastMessageReceived = 1
        socket.closeTries = 2
        socket.checkConnection()
      },
      settled: async () => {
        await until(() => provider.unsyncedChanges === 0 && provider.isSynced, () => `"${short()}" acknowledged (count ${provider.unsyncedChanges}, server has it: ${onServer()}, ${there()})\n${seen.join('\n')}`)
        assert.deepEqual(broken, [])
        assert.ok(textThere() === text.toString(), `the server's text is another one than "${short()}" (${there()})`)
      },
      close: () => {
        open.delete(b)
        provider.destroy()
        socket.destroy()
      },
    }
    open.add(b)
    return b
  }

  // How the end of a connection is told. Hocuspocus gives one up with 'disconnect' and no 'close' (silent), a socket that breaks
  // before its first message has 'close' and no 'disconnect', a usual one has both.
  const ends: Record<string, (b: ReturnType<typeof browser>) => Promise<void> | void> = {
    "silent: 'disconnect' only": (b) => {
      b.line.stalled = true
      b.type('lost on the way ')
      b.giveUp()
      b.line.resume()
    },
    "clean: 'close', then 'disconnect'": (b) => b.line.drop(),
    "before its first message: 'close' only": async (b) => {
      b.line.drop()
      for (let i = 0; i < 4; i++) {
        const n = b.line.opened
        await until(() => b.line.opened > n, 'another try')
        b.line.drop()
      }
    },
    "'disconnect' first, 'close' of the old socket later": async (b) => {
      b.line.stalled = true
      b.giveUp()
      b.type('x')
      b.line.resume()
      await until(() => b.provider.isSynced, 'back')
      b.provider.emit('close', { event: { code: 1006 } })
    },
    "'disconnect' repeated on the new connection": async (b) => {
      b.line.drop()
      await until(() => b.provider.isSynced, 'back')
      b.provider.emit('disconnect', { event: { code: 4408 } })
    },
    'the server closes it': () => server.closeConnections(),
    'half closed for a while: what is typed then must not wait in a queue': async (b) => {
      b.line.stalled = true
      b.socket.webSocket.close()
      b.type('into a closing socket ')
      await sleep(5)
      b.giveUp()
      b.line.resume()
    },
  }
  for (const [how, end] of Object.entries(ends))
    it(`the connection ends, ${how}: what is typed before, meanwhile and after is on the server, and it says so`, async () => {
      const b = browser()
      b.type('before ')
      await b.settled()
      b.type('just before ')
      await end(b)
      b.type('meanwhile ')
      await sleep(5)
      b.type('and on ')
      await b.settled()
      b.type('after')
      await b.settled()
      b.close()
    })

  it('an answer still on its way when the document leaves the memory of the server: it has been stored', async () => {
    const other = browser({ strict: true })
    const b = browser({ strict: true, socket: other.socket, line: other.line })
    await other.settled()
    await b.settled()
    b.type('x')
    b.line.stalled = true // after it was sent; what comes back waits
    await until(() => b.onServer() && b.line.held.length >= 2, 'the update and its answer on their way')
    assert.equal(b.said(), false)
    b.serverEnd().close() // this page only: the other one keeps the socket
    await until(() => !b.inMemory(), 'out of memory')
    b.line.resume()
    await b.settled()
    assert.equal(b.inMemory(), false)
    assert.equal(b.line.opened, 1)
    b.close()
    other.close()
  })

  it('one page of a shared socket did not get its answer to a ping: the socket ends, and what is typed then arrives', async () => {
    const other = browser({ strict: true })
    const b = browser({ strict: true, socket: other.socket, line: other.line })
    b.type('before ')
    await other.settled()
    await b.settled()
    // its ping is due and unanswered; the one of the other page, sent at another moment, is not
    const end = b.serverEnd()
    end.pongReceived = false
    end.check()
    b.type('after')
    other.type('there too')
    await b.settled()
    await other.settled()
    assert.equal(b.line.opened, 2)
    b.close()
    other.close()
  })

  it('dropped again right after it is back, many times', async () => {
    const b = browser()
    b.type('a')
    await b.settled()
    for (let i = 0; i < 15; i++) {
      b.line.drop()
      b.type(`${i} `)
      await sleep(i * 3)
      b.type('.')
    }
    await b.settled()
    b.close()
  })

  it('two visits without a connection: the text of the first is not forgotten when only the second is answered', async () => {
    const first = new Y.Doc()
    first.getText('t').insert(0, 'first visit, ')
    // the app was closed; the device copy opens again, still without a line
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(first), 'device copy')
    const line = new Line()
    line.up = false
    let gate = () => {}
    const checked = new Promise<void>((r) => (gate = r))
    let left = false
    // as collabSocket.ts: a page that was left lets go of its connection at the first 0
    const b = browser({ doc, line, token: async () => (await checked, 'cookie'), onZero: () => !left && ((left = true), b.provider.destroy()) })
    b.type('second visit')
    line.up = true
    await until(() => line.sockets.size > 0 && [...line.sockets].every((s) => s.readyState === WebSocket.OPEN), 'open')
    await sleep(20)
    gate() // the sync gate answers after the socket is open
    await until(() => left, 'let go')
    assert.equal(b.textThere(), 'first visit, second visit')
    b.close()
  })

  it('answers that come late, with typing in between', async () => {
    const line = new Line()
    line.delay = 40
    const b = browser({ line })
    b.type('one ')
    await sleep(60)
    b.type('two ')
    assert.equal(b.said(), false, 'not said before the answer')
    await b.settled()
    b.type('three ')
    await sleep(10)
    line.drop()
    b.type('four')
    await b.settled()
    b.close()
  })

  it('asked again on the same connection (the watchdog), idle, while typing and before the first answer', async () => {
    const line = new Line()
    const b = browser({ line })
    const again = () => void b.provider.onOpen(b.socket.receivedOnOpenPayload)
    await b.settled()
    again()
    await b.settled()
    line.delay = 20
    b.type('typed ')
    again()
    b.type('on ')
    again()
    again()
    b.type('and on')
    await sleep(30)
    await b.settled()
    line.drop()
    await until(() => b.line.sockets.size > 0, 'back')
    again()
    again()
    b.type('!')
    await b.settled()
    b.close()
  })

  it('a sync that begins on one connection and ends on the next (a slow gate)', async () => {
    const b = browser({ token: async () => (await sleep(30 + Math.random() * 40), 'cookie') })
    b.type('a')
    for (let i = 0; i < 8; i++) {
      await sleep(25)
      b.type(String(i))
      if (i % 2) b.giveUp()
      else b.line.drop()
    }
    await b.settled()
    b.close()
  })

  it('any order of all of it', async () => {
    let seed = 20261225
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
    await Promise.all(
      Array.from({ length: 24 }, async (_, k) => {
        const b = browser({ token: k % 3 ? undefined : async () => (await sleep(rnd(25)), 'cookie') })
        for (let i = 0; i < 40; i++) {
          const what = rnd(12)
          if (what < 5) b.type(`${i} `)
          else if (what === 5) b.line.drop()
          else if (what === 6) b.line.stalled = true
          else if (what === 7) b.line.resume()
          else if (what === 8) b.giveUp()
          else if (what === 9) b.line.delay = rnd(3) * 8
          else if (what === 10) (b.line.up = !b.line.up) || b.line.drop()
          else if (b.socket.receivedOnOpenPayload) void b.provider.onOpen(b.socket.receivedOnOpenPayload)
          await sleep(rnd(14))
        }
        b.line.up = true
        b.line.delay = 0
        b.line.resume()
        // a socket whose messages went nowhere is given up in time
        b.giveUp()
        b.type('end')
        await b.settled()
        b.close()
      }),
    )
  })

  it('a page left before its first sync is not acknowledged, though nothing was counted yet', async () => {
    const first = new Y.Doc()
    first.getText('t').insert(0, 'an earlier visit')
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(first), 'device copy')
    let answer = () => {}
    const b = browser({ doc, token: () => new Promise((r) => (answer = () => r('cookie'))) })
    await until(() => b.line.sockets.size > 0 && b.socket.receivedOnOpenPayload, 'open')
    assert.equal(b.provider.unsyncedChanges, 0)
    assert.equal(b.onServer(), false)
    assert.equal(isAcknowledged(b.provider), false)
    b.type(', and this one')
    answer()
    await b.settled()
    assert.equal(isAcknowledged(b.provider), true)
    b.provider.destroy()
    assert.equal(isAcknowledged(b.provider), true, 'still known right after it is destroyed (CollabEditor asks then)')
    b.close()
  })

  it('a page opened twice, each with a socket of its own, whose sync check takes longer than the server keeps a stranger', async () => {
    let answers = false
    const check = async () => {
      while (!answers) await sleep(10)
      return 'cookie'
    }
    const tabs: ReturnType<typeof browser>[] = []
    for (const n of [0, 1]) {
      const doc = new Y.Doc()
      doc.getText('t').insert(0, `offline ${n} `)
      tabs.push(browser({ name: 'twice', doc, hasty: true, token: withSocket(check, () => tabs[n].socket) }))
    }
    await until(() => tabs.every((b) => !b.socket.shouldConnect), 'sent away')
    await sleep(100)
    answers = true
    for (const b of tabs) await until(() => b.said() && b.provider.isSynced, 'uploaded after all')
    await until(() => tabs.every((b) => b.doc.getText('t').toString().includes('offline 0') && b.doc.getText('t').toString().includes('offline 1')), 'both have both')
    for (const b of tabs) await b.settled()
    for (const b of tabs) b.close()
  })

  it('more than one message may hold goes up in parts, and the other pages on that socket are not cut off', async () => {
    const big = new Y.Doc()
    const text = big.getText('t')
    // written in pieces by two people, some of it taken out again
    for (let i = 0; i < 60; i++) {
      text.insert((i * 7919) % (text.length + 1), String.fromCharCode(97 + (i % 26)).repeat(60_000))
      if (i % 5 === 0) text.delete((i * 104729) % (text.length - 50), 40)
      if (i === 30) big.clientID = big.clientID + 1
    }
    assert.ok(Y.encodeStateAsUpdate(big).byteLength > 3 * 1024 * 1024)
    const first = browser({ strict: true })
    const second = browser({ strict: true, doc: big, socket: first.socket, line: first.line })
    first.type('a small page')
    await second.settled()
    await first.settled()
    // and pasted at once while connected
    big.transact(() => {
      for (let i = 0; i < 40; i++) text.insert(0, String.fromCharCode(65 + (i % 26)).repeat(60_000))
    })
    await second.settled()
    first.type('!')
    await first.settled()
    assert.equal(first.line.opened, 1, 'never closed')
    // one paragraph over a megabyte
    text.insert(0, 'y'.repeat(1.3 * 1024 * 1024))
    await second.settled()
    second.line.down()
    text.insert(0, 'z'.repeat(1.3 * 1024 * 1024))
    text.insert(0, 'small ')
    text.insert(0, 'w'.repeat(1.3 * 1024 * 1024))
    second.line.up = true
    await second.settled()
    const opened = first.line.opened
    // and one over the 2 MB of a message, of characters of one, three and four bytes
    text.insert(5, 'x한🙂'.repeat(700_000))
    await second.settled()
    first.type('!')
    await first.settled()
    assert.equal(first.line.opened, opened)
    second.close()
    first.close()
  })

  it('one value that no message can hold stays here, is told once, and goes once it is undone; the other pages go on', async () => {
    const first = browser({ strict: true, fixed: false })
    countAcksExactly(first.provider)
    let told = 0
    const second = browser({ strict: true, fixed: false, socket: first.socket, line: first.line })
    countAcksExactly(second.provider, () => told++)
    await first.settled()
    await second.settled()
    const attrs = second.doc.getMap('attrs')
    const undo = new Y.UndoManager(attrs, { captureTimeout: 0 })
    for (const again of [false, true]) {
      const opened = first.line.opened
      attrs.set('url', 'x'.repeat(2.5 * 1024 * 1024))
      second.type('typed after it ')
      await sleep(100)
      assert.equal(second.said(), false, 'not uploaded')
      assert.equal(told, again ? 3 : 1)
      if (again) {
        // the whole state does not fit either
        first.line.drop()
        await until(() => first.line.opened > opened && first.provider.isSynced, 'connected again')
        await sleep(100)
        assert.equal(second.said(), false)
        assert.equal(told, 4)
      }
      first.type('!')
      await first.settled()
      undo.undo()
      await second.settled()
      assert.ok(second.textThere().includes('typed after it'))
      assert.equal(first.line.opened, opened + (again ? 1 : 0), 'never closed by the server')
      if (!again) {
        // what is undone may come back, and stays here again
        undo.redo()
        await sleep(50)
        assert.equal(told, 2)
        undo.undo()
        await second.settled()
      }
    }
    second.close()
    first.close()
  })

  it('asked during a pause it tries at once, or 3 s after the last try, and goes on 3 s apart however often it is asked', async () => {
    const b = browser()
    await b.settled()
    const at: number[] = []
    b.socket.on('status', ({ status }: any) => status === 'connecting' && at.push(Date.now()))
    const retry = createReconnect(b.socket, Date.now, () => 0)
    retry()
    await sleep(20)
    assert.equal(b.line.opened, 1, 'connected: nothing to do')
    Object.assign(b.socket.configuration, { delay: 60_000, minDelay: 60_000, maxDelay: 60_000 })
    b.line.down()
    await until(() => b.line.opened === 2 && !b.socket.webSocket, 'waiting for a minute')
    assert.equal(b.socket.status, 'connecting', 'what its status says meanwhile')
    b.type('written meanwhile')
    Object.assign(b.socket.configuration, { delay: 1000, minDelay: 1000, maxDelay: 30_000 })
    for (const end = Date.now() + 10_000; Date.now() < end; await sleep(50)) retry()
    assert.deepEqual([b.socket.configuration.delay, b.socket.configuration.minDelay], [1000, 1000])
    const gaps = at.slice(1).map((t, i) => t - at[i])
    assert.ok(gaps.length >= 2, `it does try: ${gaps}`)
    assert.ok(Math.min(...gaps) >= 2_950, `3 s apart: ${gaps}`)
    b.line.up = true
    await b.settled()
    b.close()
  })
})
