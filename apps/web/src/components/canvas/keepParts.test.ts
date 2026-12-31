// Two people on one card at the same moment (docs/adr/3170-*).
// Run: node scripts/run-tests.mjs apps/web/src/components/canvas/keepParts.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { createPageCopy } from '../../lib/offline/pageCopy'
import { rebase } from '../../lib/offline/reviveCanvas'
import { createMemoryStore } from '../../lib/offline/store'
import { createCanvasUndo, LOCAL_ORIGIN } from './canvasUndo'
import { keepParts } from './keepParts'

type Card = { id: string; type: string; x: number; y: number; width: number; height: number; color?: string; text?: string }
const start: Card = { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 110, text: 'one' }

type Peer = {
  doc: Y.Doc
  /** what is on its way: from the server, and to it */
  inbox: Uint8Array[]
  outbox: Uint8Array[]
  mayWrite: boolean
  undo: ReturnType<typeof createCanvasUndo>
  card: (id?: string) => Card | undefined
  set: (patch: Partial<Card>, id?: string) => void
  del: (id?: string) => void
  /** one message arrives; false: there was none */
  up: () => boolean
  down: () => boolean
}
/** A server and the tabs on it. Nothing arrives before it is asked to. */
class Net {
  server = new Y.Doc()
  peers: Peer[] = []
  constructor() {
    this.server.on('update', (u: Uint8Array, from: unknown) => this.peers.forEach((p) => p !== from && p.inbox.push(u)))
  }
  /** `keeps` false: a tab of 0.40, which drops what was written apart */
  join(clientID: number, keeps = true): Peer {
    const doc = new Y.Doc()
    doc.clientID = clientID
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(this.server), 'server')
    const cards = doc.getMap<Card>('cnodes')
    const undo = createCanvasUndo(doc.getMap('cnodes'), doc.getMap('cedges'))
    const peer: Peer = {
      doc,
      inbox: [],
      outbox: [],
      mayWrite: true,
      undo,
      card: (id = 'a') => cards.get(id),
      set: (patch: Partial<Card>, id = 'a') => {
        undo.step()
        doc.transact(() => cards.set(id, { ...cards.get(id)!, ...patch }), LOCAL_ORIGIN)
      },
      del: (id = 'a') => {
        undo.step()
        doc.transact(() => cards.delete(id), LOCAL_ORIGIN)
      },
      up: () => {
        const u = peer.outbox.shift()
        if (u) Y.applyUpdate(this.server, u, peer)
        return !!u
      },
      down: () => {
        const u = peer.inbox.shift()
        if (u) Y.applyUpdate(doc, u, 'server')
        return !!u
      },
    }
    doc.on('update', (u: Uint8Array, origin: unknown) => origin !== 'server' && peer.outbox.push(u))
    if (keeps) keepParts(doc, () => peer.mayWrite)
    this.peers.push(peer)
    return peer
  }
  /** everything arrives; how many messages that took */
  settle(order: Peer[] = this.peers): number {
    let n = 0
    for (let more = true; more; ) {
      more = false
      for (const p of order) while (p.up()) (more = true), n++
      for (const p of order) while (p.down()) (more = true), n++
      assert.ok(n < 5000, 'it does not come to rest')
    }
    for (const p of this.peers) assert.deepEqual(p.doc.getMap('cnodes').toJSON(), this.server.getMap('cnodes').toJSON())
    return n
  }
  get card(): Card | undefined {
    return this.server.getMap<Card>('cnodes').get('a')
  }
}

/** Two tabs with the same card, for both answers to which of two entries Yjs keeps, and for both orders of arrival. */
function eachWay(name: string, run: (net: Net, a: Peer, b: Peer, settle: () => number) => void, keeps: [boolean, boolean] = [true, true]) {
  for (const [idA, idB] of [[10, 20], [20, 10]]) {
    for (const first of ['a', 'b']) {
      it(`${name} (${idA} and ${idB}, ${first} arrives first)`, () => {
        const net = new Net()
        net.server.clientID = 1
        net.server.getMap('cnodes').set('a', start)
        const a = net.join(idA, keeps[0])
        const b = net.join(idB, keeps[1])
        run(net, a, b, () => net.settle(first === 'a' ? [a, b] : [b, a]))
      })
    }
  }
}

describe('one card changed by two people at the same moment', () => {
  const pairs: [string, Partial<Card>, Partial<Card>][] = [
    ['words and place', { text: 'two' }, { x: 50, y: 60 }],
    ['words and size', { text: 'two' }, { width: 300, height: 200 }],
    ['place and colour', { x: 50, y: 60 }, { color: '3' }],
    ['a resize from the corner and words', { x: 5, y: 6, width: 300, height: 200 }, { text: 'two' }],
  ]
  for (const [name, one, other] of pairs) {
    eachWay(`${name}: both stay`, (net, a, b, settle) => {
      a.set(one)
      b.set(other)
      settle()
      assert.deepEqual(net.card, { ...start, ...one, ...other })
    })
  }

  eachWay('written on several times and moved twice, before anything arrives: the last of each stays', (net, a, b, settle) => {
    for (const text of ['t', 'tw', 'two']) a.set({ text })
    b.set({ x: 50 })
    b.set({ x: 70 })
    settle()
    assert.deepEqual(net.card, { ...start, text: 'two', x: 70 })
  })

  eachWay('a colour taken off stays off', (net, a, b, settle) => {
    a.set({ color: '3' })
    settle()
    a.set({ color: undefined })
    b.set({ text: 'two' })
    settle()
    assert.equal(net.card!.color, undefined)
    assert.equal(net.card!.text, 'two')
  })

  eachWay('the same part changed by both: one of the two, the same for everybody, and the rest of both', (net, a, b, settle) => {
    a.set({ x: 50, text: 'two' })
    b.set({ x: 90, color: '3' })
    settle()
    assert.deepEqual(net.card, { ...start, x: net.card!.x, text: 'two', color: '3' })
    // as it was: the entry Yjs keeps
    assert.equal(net.card!.x, a.doc.clientID > b.doc.clientID ? 50 : 90)
  })

  eachWay('put back by somebody who saw it: it stays back, also when another entry comes in later', (net, a, b, settle) => {
    a.set({ x: 50 })
    settle()
    b.set({ x: 0 })
    a.set({ text: 'two' })
    settle()
    assert.deepEqual(net.card, { ...start, text: 'two' })
  })

  eachWay('undone at the same moment as somebody writes: undone, with their words', (net, a, b, settle) => {
    a.set({ x: 50 })
    settle()
    a.undo.um.undo()
    b.set({ text: 'two' })
    settle()
    assert.deepEqual(net.card, { ...start, text: 'two' })
  })

  eachWay('undone before the other change arrives: not done again', (net, a, b, settle) => {
    a.set({ x: 50 })
    b.set({ text: 'two' })
    a.undo.um.undo()
    settle()
    assert.deepEqual(net.card, { ...start, text: 'two' })
  })

  eachWay('what is put back is no undo step', (_net, a, b, settle) => {
    a.set({ x: 50 })
    b.set({ text: 'two' })
    const steps = [a, b].map((p) => p.undo.um.undoStack.length)
    settle()
    assert.deepEqual([a, b].map((p) => p.undo.um.undoStack.length), steps)
  })

  eachWay('deleted while somebody writes on it: the words stay, as they do after a time without a connection', (net, a, b, settle) => {
    a.del()
    b.set({ text: 'two' })
    settle()
    assert.deepEqual(net.card, { ...start, text: 'two' })
  })

  eachWay('deleted by somebody who saw both changes: gone', (net, a, b, settle) => {
    a.set({ x: 50 })
    b.set({ text: 'two' })
    settle()
    b.del()
    settle()
    assert.equal(net.card, undefined)
  })

  it('deleted while a place is on its way back into it: gone, and an undo of the deletion brings it back', () => {
    for (const late of [false, true]) {
      const net = new Net()
      net.server.getMap('cnodes').set('a', start)
      const [a, b] = [net.join(10), net.join(20)]
      a.set({ x: 50 })
      b.set({ text: 'two' })
      if (late) {
        b.up()
        a.down()
        assert.deepEqual(a.card(), { ...start, x: 50, text: 'two' })
      }
      b.del() // it has not seen the move
      net.settle()
      assert.equal(net.card, undefined, String(late))
      b.undo.um.undo()
      net.settle()
      assert.deepEqual(net.card, { ...start, x: 50, text: 'two' })
    }
  })

  it('a card brought back by somebody with an undo is not deleted again', () => {
    const net = new Net()
    net.server.getMap('cnodes').set('a', start)
    const [a, b] = [net.join(10), net.join(20)]
    a.set({ x: 50 })
    net.settle()
    b.del()
    net.settle()
    a.undo.um.undo()
    net.settle()
    assert.deepEqual(net.card, start)
  })

  it('nothing is written while the canvas is read-only here, nor afterwards', () => {
    const net = new Net()
    net.server.getMap('cnodes').set('a', start)
    const [a, b] = [net.join(10), net.join(20)]
    a.set({ x: 50 })
    b.set({ text: 'two' })
    b.up()
    a.mayWrite = false
    a.outbox.length = 0
    a.down()
    assert.equal(a.outbox.length, 0)
    a.mayWrite = true
    b.set({ text: 'three' })
    b.up()
    a.down()
    assert.equal(a.outbox.length, 0)
    assert.deepEqual(net.card, { ...start, text: 'three' })
  })

  it('alone, or one after the other, nothing is written twice', () => {
    const net = new Net()
    net.server.getMap('cnodes').set('a', start)
    const [a, b] = [net.join(10), net.join(20)]
    a.set({ x: 50 })
    assert.equal(net.settle(), 2)
    b.set({ text: 'two' })
    assert.equal(net.settle(), 2)
  })

  it('a change that comes in right after the gate has settled an edit that waited: both stay', async () => {
    for (const id of [1, 99]) {
      const store = createMemoryStore()
      await store.claim('u')
      const net = new Net()
      net.server.getMap('cnodes').set('a', start)
      const a = net.join(10)
      const copy = createPageCopy({ store, userId: 'u', pageId: 'p', wsId: 'w', doc: a.doc, session: 's', onlyUnsent: true })
      copy.start((o) => o === 'server')
      a.set({ x: 50 })
      const b = net.join(id)
      b.set({ text: 'two' })
      b.up()
      const state = Y.encodeStateAsUpdate(net.server)
      b.set({ text: 'three' })
      await rebase({ doc: a.doc, copy, state, keep: () => Promise.resolve(false) })
      net.settle()
      assert.deepEqual(net.card, { ...start, x: 50, text: 'three' })
      await copy.flush()
      copy.dispose()
    }
  })

  eachWay(
    'with a tab of 0.40: what the newer one changed stays, and both show the same',
    (net, a, b, settle) => {
      a.set({ x: 50 })
      b.set({ text: 'two' })
      settle()
      assert.equal(net.card!.x, 50)
    },
    [true, false],
  )
})

describe('many changes in any order', () => {
  /** mulberry32 */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const PART = ['text', 'x', 'width', 'color'] as const

  it('2,000 rounds with 2 to 4 tabs: everybody ends with the same, it comes to rest, and no part goes back behind a change of it', () => {
    let most = 0
    for (let seed = 1; seed <= 2000; seed++) {
      const r = random(seed)
      const upTo = (n: number) => Math.floor(r() * n)
      const net = new Net()
      net.server.clientID = 1
      net.server.getMap('cnodes').set('a', { ...start, text: 't0', x: 0, width: 0, color: 'c0' })
      const ids = [11, 22, 33, 44].sort(() => r() - 0.5)
      const peers = Array.from({ length: 2 + upTo(3) }, (_, i) => net.join(ids[i]))
      /** per part: the values somebody replaced while looking at them */
      const replaced = new Map(PART.map((p) => [p, new Set<unknown>()]))
      let next = 1
      for (let step = 0; step < 24; step++) {
        const p = peers[upTo(peers.length)]
        const what = upTo(5)
        if (what === 0) {
          const part = PART[upTo(4)]
          replaced.get(part)!.add(p.card()![part])
          const n = next++
          p.set({ [part]: part === 'text' ? `t${n}` : part === 'color' ? `c${n}` : n })
        } else if (what < 3) p.up()
        else p.down()
      }
      most = Math.max(most, net.settle(peers))
      for (const part of PART) assert.ok(!replaced.get(part)!.has(net.card![part]), `seed ${seed}: ${part} went back to ${net.card![part]}`)
    }
    assert.ok(most < 400, String(most))
  })

  it('2,000 rounds with deletions, undo, redo and a tab of 0.40: the same for everybody, and it comes to rest', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const r = random(seed + 1e6)
      const upTo = (n: number) => Math.floor(r() * n)
      const net = new Net()
      net.server.clientID = 1
      net.server.getMap('cnodes').set('a', start)
      net.server.getMap('cnodes').set('b', { ...start, id: 'b' })
      const ids = [11, 22, 33, 44].sort(() => r() - 0.5)
      const peers = Array.from({ length: 2 + upTo(3) }, (_, i) => net.join(ids[i], i > 0 || seed % 2 === 0))
      for (let step = 0; step < 40; step++) {
        const p = peers[upTo(peers.length)]
        const id = upTo(3) ? 'a' : 'b'
        const what = upTo(12)
        if (what < 4 && p.card(id)) p.set([{ text: `t${step}` }, { x: upTo(3) }, { width: upTo(3) }, { color: String(upTo(3)) }][what], id)
        else if (what === 4 && p.card(id)) p.del(id)
        else if (what === 5) p.undo.um.undo()
        else if (what === 6) p.undo.um.redo()
        else if (what < 10) p.up()
        else p.down()
      }
      net.settle(peers)
    }
  })
})
