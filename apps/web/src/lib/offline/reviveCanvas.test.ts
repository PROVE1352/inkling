// Kept cards of a canvas go back into it (docs/adr/3145-*).
// Run: node scripts/run-tests.mjs apps/web/src/lib/offline/reviveCanvas.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { isBlank } from './newPages'
import { createPageCopy } from './pageCopy'
import { cardsOf, isCanvas, rebase, reviveCanvas } from './reviveCanvas'
import { createMemoryStore, type RecoveryItem } from './store'

type Card = { id: string; type: string; x: number; y: number; width: number; height: number; text?: string }
const card = (id: string, x: number, text: string): Card => ({ id, type: 'text', x, y: 0, width: 200, height: 110, text })
const put = (d: Y.Doc, ...cards: Card[]) => d.transact(() => cards.forEach((c) => d.getMap('cnodes').set(c.id, c)))
const line = (d: Y.Doc, id: string, fromNode: string, toNode: string) => d.getMap('cedges').set(id, { id, fromNode, toNode })
const has = (d: Y.Doc) => [...(d.getMap('cnodes') as Y.Map<Card>).values()].map((c) => `${c.id}@${c.x}:${c.text}`).sort().join(' ')
const lines = (d: Y.Doc) => [...d.getMap('cedges').keys()].sort().join(' ')
function copyOf(d: Y.Doc): Y.Doc {
  const c = new Y.Doc()
  Y.applyUpdate(c, Y.encodeStateAsUpdate(d))
  return c
}
/** the server's canvas with two cards, and a device that had it */
function both() {
  const page = new Y.Doc()
  put(page, card('a', 0, 'one'), card('b', 10, 'two'))
  const kept = copyOf(page)
  return { page, kept, mine: new Set([kept.clientID]) }
}

describe('kept cards of a canvas', () => {
  it('new cards and lines, words and places go back, and twice is the same as once', () => {
    const { page, kept, mine } = both()
    put(kept, card('a', 50, 'one'), card('a', 50, 'one more'), card('c', 5, 'new'))
    line(kept, 'l', 'a', 'c')
    assert.deepEqual(reviveCanvas(page, kept, mine).clashes, [])
    assert.equal(has(page), 'a@50:one more b@10:two c@5:new')
    assert.equal(lines(page), 'l')
    assert.equal(reviveCanvas(page, kept, mine).added, 0)
  })

  it('a card somebody else wrote on since is asked about, and each answer is what it says', () => {
    for (const [pick, want] of [['mine', 'a@0:my words'], ['current', 'a@0:theirs'], ['both', 'a-k@24:my words a@0:theirs']] as const) {
      const { page, kept, mine } = both()
      put(kept, card('a', 0, 'my words'))
      put(page, card('a', 0, 'theirs'))
      assert.deepEqual(reviveCanvas(page, kept, mine).clashes, [{ id: 'a', mine: 'my words', current: 'theirs' }])
      for (let i = 0; i < 2; i++) reviveCanvas(page, kept, mine, new Map([['a', pick]]))
      assert.equal(has(page), `${want} b@10:two`)
    }
  })

  it('moved here and there, the page keeps its place without a question', () => {
    const { page, kept, mine } = both()
    put(kept, card('a', 70, 'one'))
    put(page, card('a', 90, 'one'))
    assert.deepEqual(reviveCanvas(page, kept, mine), { added: 0, clashes: [] })
    assert.equal(has(page), 'a@90:one b@10:two')
  })

  it('a card that was deleted meanwhile is asked about; a line to it does not come back', () => {
    const { page, kept, mine } = both()
    put(kept, card('a', 0, 'one, and more'))
    line(kept, 'l', 'a', 'b')
    page.getMap('cnodes').delete('a')
    assert.deepEqual(reviveCanvas(page, kept, mine).clashes, [{ id: 'a', mine: 'one, and more', current: null }])
    assert.equal(has(page), 'b@10:two')
    assert.equal(lines(page), '')
    reviveCanvas(page, kept, mine, new Map([['a', 'both']]))
    assert.equal(has(page), 'a@0:one, and more b@10:two')
  })

  it("other people's cards in the copy are not mine to bring back", () => {
    const { page, kept, mine } = both()
    const other = copyOf(page)
    put(other, card('t', 0, 'theirs'))
    Y.applyUpdate(kept, Y.encodeStateAsUpdate(other))
    put(kept, card('c', 0, 'mine'))
    reviveCanvas(page, kept, mine)
    assert.equal(has(page), 'a@0:one b@10:two c@0:mine')
  })

  it('what arrived before is not brought back over a later deletion', () => {
    const { page, kept, mine } = both()
    put(kept, card('c', 0, 'mine'))
    Y.applyUpdate(page, Y.encodeStateAsUpdate(kept))
    page.getMap('cnodes').delete('c')
    assert.deepEqual(reviveCanvas(page, kept, mine), { added: 0, clashes: [] })
    assert.equal(has(page), 'a@0:one b@10:two')
  })

  it('a canvas is known by what it holds', () => {
    const { page } = both()
    assert.equal(isCanvas(copyOf(page)), true)
    assert.equal(isBlank(copyOf(page)), false)
    assert.deepEqual(cardsOf(page).map((c) => c.text), ['one', 'two'])
    const text = new Y.Doc()
    text.getXmlFragment('document').insert(0, [new Y.XmlElement('blockGroup')])
    assert.equal(isCanvas(copyOf(text)), false)
  })
})

describe('edits that waited on the device while somebody else worked on the canvas', () => {
  const line = (id: string, fromNode: string, toNode: string, color?: string) => ({ id, fromNode, toNode, ...(color ? { color } : {}) })
  const set = (d: Y.Doc, ...cs: Card[]) => d.transact(() => cs.forEach((c) => d.getMap('cnodes').set(c.id, c)), 'local')
  const del = (d: Y.Doc, ...ids: string[]) => d.transact(() => ids.forEach((id) => d.getMap('cnodes').delete(id)), 'local')
  /** the server's canvas, and a device with a copy of it whose edits are kept in `store` */
  async function device() {
    const store = createMemoryStore()
    await store.claim('u')
    const server = new Y.Doc()
    set(server, card('a', 0, 'one'), card('b', 10, 'two'), card('c', 20, 'three'))
    server.getMap('cedges').set('ab', line('ab', 'a', 'b'))
    const asked: Omit<RecoveryItem, 'id'>[] = []
    let canKeep = true
    const open = async (from?: Y.Doc) => {
      const doc = new Y.Doc()
      const copy = createPageCopy({ store, userId: 'u', pageId: 'p', wsId: 'w', doc, session: `s${Math.random()}`, onlyUnsent: true })
      await copy.load()
      copy.start((o) => o === 'server')
      if (from) Y.applyUpdate(doc, Y.encodeStateAsUpdate(from), 'server')
      return {
        doc,
        copy,
        /** what the gate does, and the merge after it */
        sync: async () => {
          const id = doc.clientID // the provider knows this one
          await rebase({ doc, copy, state: Y.encodeStateAsUpdate(server), keep: async (q) => canKeep && !!asked.push({ ...q, userId: 'u', pageId: 'p', wsId: 'w', title: '', reason: 'both', createdAt: 0 }) })
          assert.equal(doc.clientID, id)
          Y.applyUpdate(doc, Y.encodeStateAsUpdate(server), 'server')
          Y.applyUpdate(server, Y.encodeStateAsUpdate(doc))
          assert.equal(has(server), has(doc))
          assert.equal(lines(server), lines(doc))
        },
        close: async () => {
          await copy.flush()
          copy.dispose()
        },
      }
    }
    return { server, open, store, asked, full: () => (canKeep = false) }
  }
  const REPEAT = 12 // which of two writes a plain merge keeps depends on random numbers

  it('a card moved here and written on there has both, in the open tab and after it was closed', async () => {
    for (let i = 0; i < REPEAT; i++) {
      const { server, open, asked } = await device()
      let t = await open(server)
      set(t.doc, card('a', 50, 'one'))
      set(server, card('a', 0, 'one!'))
      if (i % 2) {
        await t.close()
        t = await open()
        assert.equal(has(t.doc), 'a@50:one b@10:two c@20:three')
      }
      await t.sync()
      assert.equal(has(server), 'a@50:one! b@10:two c@20:three')
      // the line goes again before anything was stored: the next round knows what this one settled
      set(server, card('a', 50, 'one!!'))
      set(t.doc, { ...card('a', 50, 'one!'), color: '3' } as Card)
      await t.sync()
      assert.equal(has(server), 'a@50:one!! b@10:two c@20:three')
      assert.equal((server.getMap('cnodes').get('a') as { color?: string }).color, '3')
      assert.equal(asked.length, 0)
    }
  })

  it('deleted there: a card that was only moved here stays deleted, with the lines to it; written on here, it is asked about', async () => {
    for (let i = 0; i < REPEAT; i++) {
      const { server, open, asked } = await device()
      const t = await open(server)
      set(t.doc, card('b', 99, 'two'), card('c', 20, 'three, more'))
      t.doc.getMap('cedges').set('bc', line('bc', 'b', 'c'))
      t.doc.getMap('cedges').set('ab', line('ab', 'a', 'b', '2'))
      del(server, 'b', 'c')
      server.getMap('cedges').delete('ab')
      await t.sync()
      assert.equal(has(server), 'a@0:one')
      assert.equal(lines(server), '')
      assert.equal(asked.length, 1)
      const kept = new Y.Doc()
      Y.applyUpdate(kept, asked[0].state)
      assert.deepEqual(reviveCanvas(server, kept, new Set(asked[0].localClients), new Map(), asked[0].base).clashes, [{ id: 'c', mine: 'three, more', current: null }])
      reviveCanvas(server, kept, new Set(asked[0].localClients), new Map([['c', 'both']]), asked[0].base)
      assert.equal(has(server), 'a@0:one c@20:three, more')
    }
  })

  it('deleted here: gone, unless somebody wrote on it meanwhile; deleted and made again by an undo, it stays', async () => {
    for (let i = 0; i < REPEAT; i++) {
      const { server, open, asked } = await device()
      const t = await open(server)
      del(t.doc, 'a', 'b', 'c')
      t.doc.getMap('cedges').delete('ab')
      set(t.doc, card('c', 20, 'three'))
      set(server, card('a', 5, 'one'), card('b', 10, 'two!'))
      await t.sync()
      assert.equal(has(server), 'b@10:two! c@20:three')
      assert.equal(lines(server), '')
      assert.equal(asked.length, 0)
    }
  })

  it('what the server had already is not decided again: a later change there stays', async () => {
    const { server, open, asked } = await device()
    const t = await open(server)
    set(t.doc, card('a', 1, 'mine'))
    del(t.doc, 'c')
    Y.applyUpdate(server, Y.encodeStateAsUpdate(t.doc)) // acknowledged, not stored yet
    set(server, card('a', 1, 'theirs, after mine'))
    set(t.doc, card('b', 11, 'two'))
    await t.sync()
    assert.equal(has(server), 'a@1:theirs, after mine b@11:two')
    assert.equal(asked.length, 0)
  })

  it('a card stored in between starts anew: its old value is forgotten here and on the device', async () => {
    const { server, open, store, asked } = await device()
    const t = await open(server)
    del(t.doc, 'c')
    const mark = t.copy.uploaded()
    set(t.doc, card('a', 1, 'one'))
    Y.applyUpdate(server, Y.encodeStateAsUpdate(t.doc))
    await t.copy.confirmed(mark)
    set(t.doc, card('a', 2, 'one'))
    await t.close()
    assert.deepEqual([...(await store.getDoc('u', 'p'))!.record.base!.keys()], ['cnodes\0a'])
    set(server, card('c', 20, 'three')) // somebody takes the deletion back
    const again = await open()
    await again.sync()
    assert.equal(has(server), 'a@2:one b@10:two c@20:three')
    assert.equal(asked.length, 0)
  })

  it('nowhere to keep the question: both cards stay', async () => {
    const { server, open, full } = await device()
    full()
    const t = await open(server)
    set(t.doc, card('a', 0, 'mine'))
    set(server, card('a', 0, 'theirs'))
    await t.sync()
    assert.equal(has(server), 'a-k@24:mine a@0:theirs b@10:two c@20:three')
  })

  it('alone on the canvas nothing is written twice', async () => {
    const { server, open } = await device()
    const t = await open(server)
    set(t.doc, card('a', 50, 'mine'), card('n', 0, 'new'))
    del(t.doc, 'b')
    const before = Y.encodeStateVector(t.doc)
    await t.sync()
    assert.deepEqual(Y.encodeStateVector(t.doc), before)
    assert.equal(has(server), 'a@50:mine c@20:three n@0:new')
  })
})
