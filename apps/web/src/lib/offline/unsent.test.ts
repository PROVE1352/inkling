// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Edits are kept on the device until the server has stored them, also with the setting at its default, off
// (docs/adr/3110-*, 3111-*). With a real server that is killed: apps/server/src/crashKeeps.db.test.ts.
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import * as Y from 'yjs'
import { DOC_SCHEMA_VERSION } from '@inkling/shared'
import { decide } from './decide'
import { createPageCopy } from './pageCopy'
import { _setStoreFactoryForTests, adoptUser, forgetCopy, getStore, offlineStatus, openPageCopy, refreshCounts, setOfflineEnabled, wipeOffline } from './runtime'
import { followStored } from './stored'
import { createMemoryStore, OfflineStoreError } from './store'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const REMOTE = {}
const type = (doc, s) => doc.getText('t').insert(doc.getText('t').length, s)
const said = (doc) => doc.getText('t').toString()
const b64 = (u) => Buffer.from(u).toString('base64')
const stored = async (store, user = 'u', page = 'p') => {
  const d = await store.getDoc(user, page)
  if (!d) return null
  const doc = new Y.Doc()
  for (const u of d.updates) Y.applyUpdate(doc, u)
  return said(doc)
}

let store
/** `on`: true or false as somebody chose it, undefined: the default of a browser tab */
async function start(on = undefined) {
  store = createMemoryStore()
  _setStoreFactoryForTests(async () => store, on === true, true, on === undefined)
  await adoptUser({ id: 'u' })
}
let sessions = 0
async function tab(content = '') {
  const doc = new Y.Doc()
  const copy = await openPageCopy({ pageId: 'p', wsId: 'w', doc, session: `s${++sessions}`, title: 'Page' })
  const found = copy && (await copy.load())
  copy?.start((o) => o === REMOTE)
  if (content) {
    const from = new Y.Doc()
    type(from, content)
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(from), REMOTE)
  }
  return { doc, copy, found }
}

describe('the setting at its default for a browser tab', () => {
  beforeEach(() => start())

  it('reading keeps nothing; an edit keeps the page until the server has stored it', async () => {
    const { doc, copy } = await tab('from the server')
    copy.setGen(3, Y.encodeStateVector(doc))
    await copy.flush()
    assert.equal(await stored(store), null)
    type(doc, ', mine')
    await copy.flush()
    assert.equal(await stored(store), 'from the server, mine')
    assert.equal((await store.getDoc('u', 'p')).record.gen, 3)
    assert.equal(copy.durable(), true)
    assert.equal(copy.leaveSafe(), false, 'no server has had it: closing the tab asks, as it did before')
    const mark = copy.uploaded()
    assert.equal(copy.unsent(), false)
    assert.equal(copy.pending(), true, 'in the memory of a server is not enough')
    await copy.confirmed(mark, Y.encodeStateVector(doc))
    assert.equal(copy.pending(), false)
    assert.equal(await stored(store), null)
    assert.equal(await getStore(), null, 'nothing else is kept with the setting off')
  })

  it('typed between the question and the answer: that stays', async () => {
    const { doc, copy } = await tab('a')
    type(doc, 'b')
    const mark = copy.uploaded()
    type(doc, 'c')
    await copy.confirmed(mark)
    assert.equal(copy.pending(), true)
    await copy.flush()
    assert.equal(await stored(store), 'abc')
    await copy.confirmed(copy.uploaded())
    assert.equal(await stored(store), null)
    type(doc, 'd')
    await copy.flush()
    assert.equal(await stored(store), 'abcd', 'the whole page again, not the letter alone')
  })

  it('two tabs: neither takes away what the other still waits for', async () => {
    const a = await tab('x')
    const b = await tab()
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE)
    type(a.doc, '1')
    await a.copy.flush()
    type(b.doc, '2')
    await b.copy.flush()
    await a.copy.confirmed(a.copy.uploaded())
    assert.match(await stored(store), /1/)
    assert.match(await stored(store), /2/)
    type(a.doc, '3')
    await a.copy.flush()
    await b.copy.confirmed(b.copy.uploaded())
    assert.match(await stored(store), /3/)
    // another window dropped the record under an edit that is still pending
    await store.deleteDoc('u', 'p')
    type(a.doc, '4')
    await a.copy.flush()
    assert.match(await stored(store), /x.*3.*4/, 'the page is there again, not a piece that fits nowhere')
    await a.copy.confirmed(a.copy.uploaded())
    assert.equal(await stored(store), null)
  })

  /** the device takes a moment for everything, as IndexedDB does */
  function slow(s, ms) {
    for (const k of ['append', 'patch', 'clearPending', 'compact']) {
      const f = s[k]
      s[k] = async (...a) => {
        await sleep(ms)
        const r = await f(...a)
        await sleep(0)
        return r
      }
    }
    return s
  }
  const record = async () => {
    const d = await store.getDoc('u', 'p')
    const doc = new Y.Doc()
    for (const u of d?.updates ?? []) Y.applyUpdate(doc, u)
    return { d, doc, text: said(doc), whole: !doc.store.pendingStructs && !doc.store.pendingDs }
  }

  it('somebody else types while the record goes: none is left, and what I type next can be read from the device', async () => {
    slow(store, 3)
    const other = new Y.Doc()
    type(other, 'x')
    const { doc, copy } = await tab()
    const theirs = () => {
      type(other, 'o')
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)), REMOTE)
    }
    theirs()
    for (let i = 0; i < 12; i++) {
      type(doc, 'm')
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(other)))
      await copy.flush()
      const gone = copy.confirmed(copy.uploaded())
      await sleep(i % 4)
      theirs()
      await gone
      theirs()
      await copy.flush()
      assert.equal((await record()).d, null, `round ${i}: nothing waits, nothing is kept`)
      theirs()
    }
    type(doc, 'LAST')
    await copy.flush()
    assert.equal(copy.durable(), true)
    const r = await record()
    assert.equal(r.whole, true)
    assert.equal(r.text, said(doc))
  })

  it('stored on the server while the write to the device was on its way: nothing stays behind', async () => {
    slow(store, 5)
    const { doc, copy } = await tab('a')
    for (const wait of [0, 2, 8]) {
      type(doc, 'b')
      const writing = copy.flush()
      await sleep(wait)
      await copy.confirmed(copy.uploaded())
      await writing
      assert.equal((await record()).d, null)
    }
    const more = new Y.Doc()
    Y.applyUpdate(more, Y.encodeStateAsUpdate(doc))
    type(more, 'theirs')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(more, Y.encodeStateVector(doc)), REMOTE)
    type(doc, 'c')
    await copy.flush()
    assert.equal((await record()).text, said(doc))
  })

  it('whenever a copy says it is durable, the device alone gives back what the server has not stored: two tabs, others typing, random order', async () => {
    let checked = 0
    for (let seed = 1; seed <= 12; seed++) {
      let x = seed * 7919
      const rnd = (n) => (x = (x * 1103515245 + 12345) & 0x7fffffff) % n
      await start()
      slow(store, 1)
      const hub = new Y.Doc() // what the server has in memory
      type(hub, '-')
      const tabs = [await tab(), await tab()]
      const mine = tabs.map(() => new Set())
      const inDb = new Set()
      const sync = (t, up) => {
        if (up) Y.applyUpdate(hub, Y.encodeStateAsUpdate(t.doc, Y.encodeStateVector(hub)))
        Y.applyUpdate(t.doc, Y.encodeStateAsUpdate(hub, Y.encodeStateVector(t.doc)), REMOTE)
      }
      for (const t of tabs) sync(t)
      let letter = 0x4e00
      const running = []
      const check = async () => {
        for (const [i, t] of tabs.entries()) {
          if (!t.copy.durable() || !t.copy.pending()) continue
          const need = [...mine[i]].filter((c) => !inDb.has(c))
          const d = store.dump().docs.get('u\u0000p')
          const doc = new Y.Doc()
          for (const u of d?.updates ?? []) Y.applyUpdate(doc, u)
          for (const c of need) assert.ok(said(doc).includes(c), `seed ${seed}: ${c} of tab ${i} is not to be had from the device`)
          checked += need.length
        }
      }
      for (let step = 0; step < 45; step++) {
        const i = rnd(2)
        const t = tabs[i]
        const what = rnd(10)
        if (what < 3) {
          const c = String.fromCharCode(letter++)
          t.doc.getText('t').insert(rnd(said(t.doc).length + 1), c)
          mine[i].add(c)
        } else if (what < 6) {
          hub.getText('t').insert(rnd(said(hub).length + 1), 'o')
          for (const u of tabs) sync(u)
        } else if (what < 9) await t.copy.flush()
        else {
          sync(t, true)
          for (const u of tabs) sync(u)
          const mark = t.copy.uploaded()
          const has = [...said(hub)]
          running.push(
            sleep(rnd(4)).then(() => {
              for (const c of has) inDb.add(c)
              return t.copy.confirmed(mark)
            }),
          )
        }
        await sleep(rnd(3))
        await check()
      }
      await Promise.all(running)
      for (const t of tabs) {
        sync(t, true)
        await t.copy.flush()
      }
      for (const c of said(hub)) inDb.add(c)
      for (const t of tabs) await t.copy.confirmed(t.copy.uploaded())
      for (const t of tabs) await t.copy.flush()
      assert.equal((await record()).d, null, `seed ${seed}: all is stored, nothing is kept`)
    }
    assert.ok(checked > 70, `${checked} letters looked for`)
  })

  it('a copy of a window where the setting is on is not touched', async () => {
    const full = new Y.Doc()
    type(full, 'kept for reading')
    await store.append('u', 'p', Y.encodeStateAsUpdate(full), { wsId: 'w', gen: 1 })
    const { doc, copy, found } = await tab('new')
    assert.equal(found, null)
    type(doc, '!')
    await copy.flush()
    await copy.confirmed(copy.uploaded())
    assert.match(await stored(store), /kept for reading/)
  })

  it('signing out, a session that ended, somebody else signing in: nothing stays and nothing is written after', async () => {
    for (const end of [() => wipeOffline(), () => wipeOffline('expired'), () => adoptUser({ id: 'other' })]) {
      await start()
      const { doc, copy } = await tab('a')
      type(doc, 'b')
      await copy.flush()
      assert.equal((await store.listDocs('u')).length, 1)
      type(doc, 'c')
      await end()
      await copy.flush()
      assert.deepEqual(await store.listDocs('u'), [])
      assert.deepEqual(await store.listRecovery('u'), [])
      await wipeOffline()
    }
  })

  it('no access any more: the copy goes', async () => {
    const { doc, copy } = await tab('a')
    type(doc, 'b')
    await copy.flush()
    copy.dispose()
    await forgetCopy('p')
    assert.deepEqual(await store.listDocs('u'), [])
  })

  it('storage that is full or blocked: the page goes on as without a copy, and says nothing', async () => {
    const { doc, copy } = await tab('a')
    store.failWith = new OfflineStoreError('quota', 'full')
    type(doc, 'b')
    await copy.flush()
    assert.equal(copy.durable(), false)
    assert.equal(copy.idle(), true, 'and syncs without the gate')
    assert.equal(offlineStatus().storage, 'off')
    store.failWith = null
    type(doc, 'c')
    await copy.flush()
    assert.equal(await stored(store), 'abc', 'room again: the whole page')
    copy.dispose()

    _setStoreFactoryForTests(() => Promise.reject(new OfflineStoreError('unavailable', 'private window')), false, true, true)
    await adoptUser({ id: 'u' })
    assert.equal((await tab()).copy, null)
    assert.equal(offlineStatus().storage, 'off')

    // a browser that never answers does not hold the page up
    _setStoreFactoryForTests(() => new Promise(() => {}), false, true, true)
    void adoptUser({ id: 'u' })
    const at = Date.now()
    assert.equal((await tab()).copy, null)
    assert.ok(Date.now() - at < 2000)
  })

  it('what a server had once is not reported as waiting, what none had is', async () => {
    const { doc, copy } = await tab('a')
    type(doc, 'b')
    await copy.flush()
    await refreshCounts()
    assert.equal(offlineStatus().pendingPages, 1)
    copy.keepSent(copy.uploaded())
    await copy.flush()
    await sleep(0)
    await refreshCounts()
    assert.equal(offlineStatus().pendingPages, 0)
    assert.equal((await store.listDocs('u')).length, 1)
  })
})

it('nobody signed in: no database is made, not even to empty it', async () => {
  let made = 0
  _setStoreFactoryForTests(async () => (made++, createMemoryStore()), false, false, true)
  await wipeOffline('expired')
  assert.equal(made, 0)
})

it('turned off by somebody: nothing is kept at all', async () => {
  await start(false)
  assert.equal((await tab()).copy, null)
  await start()
  await setOfflineEnabled(false)
  await adoptUser({ id: 'u' })
  assert.equal((await tab()).copy, null)
})

describe('asking whether it is stored', () => {
  function follow(copy, opts = {}) {
    const sent = []
    const provider = { isSynced: true, unsyncedChanges: 0, sendStateless: (p) => sent.push(JSON.parse(p)) }
    return { sent, provider, f: followStored({ provider: () => provider, copy, ...opts }) }
  }
  const has = (doc) => b64(Y.encodeStateVector(doc))

  it('one question at a time, about what was acknowledged; only its answer counts', async () => {
    await start()
    const { doc, copy } = await tab('a')
    const { sent, provider, f } = follow(copy)
    type(doc, 'b')
    f.acknowledged()
    assert.deepEqual(sent, [], 'not before the server said hello')
    f.notice({ t: 'gen', gen: 0, stored: has(doc) })
    type(doc, 'c')
    f.acknowledged()
    assert.deepEqual(sent, [{ t: 'stored?', n: 1 }])
    f.notice({ t: 'stored', n: 7, stored: has(doc) })
    await sleep(5)
    assert.equal(copy.pending(), true)
    provider.unsyncedChanges = 1
    f.notice({ t: 'stored', n: 1, stored: has(doc) })
    await sleep(5)
    assert.equal(copy.pending(), true, 'c came after the question')
    provider.unsyncedChanges = 0
    f.acknowledged()
    assert.equal(sent.length, 2)
    f.notice({ t: 'stored', n: 2, stored: has(doc) })
    await sleep(5)
    assert.equal(copy.pending(), false)
    assert.equal(f.leave(), null)
  })

  it('an answer that does not cover what was asked about does not count: the server had put the edit aside', async () => {
    await start()
    const { doc, copy } = await tab('a')
    const { sent, f } = follow(copy)
    const before = has(doc)
    f.notice({ t: 'gen', gen: 0, stored: before })
    // the words of another tab of this browser, which the server has not got yet, and mine after them
    const other = new Y.Doc()
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
    type(other, 'theirs')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)), REMOTE)
    type(doc, 'mine')
    await copy.flush()
    f.acknowledged()
    f.notice({ t: 'stored', n: 1, stored: before })
    await sleep(5)
    assert.equal(copy.pending(), true)
    assert.equal(await stored(store), 'atheirsmine')
    for (let i = 0; i < 80 && sent.length < 2; i++) await sleep(25)
    assert.equal(sent.at(-1).n, 2, 'asked again by itself')
    f.notice({ t: 'stored', n: 2, stored: has(doc) })
    await sleep(5)
    assert.equal(copy.pending(), false)
    f.stop?.()
  })

  it('a copy that is only read hears now and then what is stored: a restored backup is told from a crash', async () => {
    await start(true)
    const { doc, copy } = await tab('a')
    const { sent, f } = follow(copy, { refreshMs: 20 })
    f.notice({ t: 'gen', gen: 0, stored: has(doc) })
    const opened = Y.decodeStateVector(Buffer.from(has(doc), 'base64'))
    const other = new Y.Doc()
    type(other, 'an hour of theirs')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), REMOTE)
    await sleep(60)
    assert.equal(sent.length, 1, 'one question')
    f.notice({ t: 'stored', n: 1, stored: has(doc) })
    await sleep(60)
    assert.equal(sent.length, 1, 'and none while nobody writes')
    f.stop()
    await copy.flush()
    const kept = (await store.getDoc('u', 'p')).record
    const decided = decide(
      { pending: false, gen: 0, sv: Y.decodeStateVector(Y.encodeStateVector(doc)), localClients: new Set(), stored: Y.decodeStateVector(kept.stored) },
      { kind: 'ok', gen: 0, canEdit: true, trashed: false, sv: opened },
      (x) => x,
    )
    assert.deepEqual(decided, { kind: 'recover', reason: 'replaced' })
  })

  it('a new connection is asked anew: its server may be another one', async () => {
    await start()
    const { doc, copy } = await tab('a')
    const { sent, provider, f } = follow(copy)
    f.notice({ t: 'gen', gen: 0, stored: has(doc) })
    type(doc, 'b')
    f.acknowledged()
    provider.isSynced = false
    f.notice({ t: 'gen', gen: 0, stored: has(doc) })
    f.notice({ t: 'stored', n: 1, stored: has(doc) })
    await sleep(5)
    assert.equal(copy.pending(), true, 'an answer to the old question says nothing any more')
    provider.isSynced = true
    f.acknowledged()
    assert.equal(sent.at(-1).n, 2)
  })

  it('a server of before never answers: there the acknowledgement counts, as it did', async () => {
    await start(true)
    const { doc, copy } = await tab('a')
    const { sent, f } = follow(copy)
    f.notice({ t: 'gen', gen: 0 })
    type(doc, 'b')
    f.acknowledged()
    await sleep(5)
    assert.deepEqual([sent, copy.pending()], [[], false])
  })

  it('the notice of a new generation is not mistaken for such a server', async () => {
    await start(true)
    const { doc, copy } = await tab('a')
    const { f } = follow(copy)
    type(doc, 'b')
    f.notice({ t: 'gen', gen: 4, bump: true })
    f.acknowledged()
    await sleep(5)
    assert.deepEqual([copy.gen(), copy.pending()], [4, true])
  })
})

describe('what may go back to the server', () => {
  // the document: 1 made the page (10 long), 2 is somebody else, 3 is this tab
  const local = (over = {}) => ({ pending: true, gen: 0, sv: new Map([[1, 10], [2, 5], [3, 4]]), localClients: new Set([3]), schema: DOC_SCHEMA_VERSION, stored: new Map([[1, 10]]), sent: true, ...over })
  const server = (sv, over = {}) => ({ kind: 'ok', gen: 0, canEdit: true, trashed: false, sv: new Map(sv), ...over })
  const at = (l, s) => {
    const d = decide(l, s, (x) => x)
    return d.reason ? `${d.kind} ${d.reason}` : d.kind
  }
  it('lost in a crash, mine and what I saw of others: merged. Without the stored part of the page: kept aside', () => {
    assert.equal(at(local(), server([[1, 10]])), 'merge')
    assert.equal(at(local({ pending: false, localClients: new Set() }), server([[1, 10]])), 'merge')
    assert.equal(at(local(), server([[1, 7]])), 'recover replaced')
    assert.equal(at(local({ stored: null }), server([[1, 10]])), 'recover replaced', 'a server that never said what it stored')
  })
  it('restored, locked, trashed or in need of a newer app since: kept aside if text is missing there, else nothing is asked', () => {
    const has = [[1, 10], [2, 5], [3, 4]]
    const lacks = [[1, 10], [2, 5]]
    const newer = { needs: DOC_SCHEMA_VERSION }
    const old = { schema: DOC_SCHEMA_VERSION - 1 }
    for (const [over, l, kept, name] of [
      [{ gen: 1 }, {}, 'recover restored', 'stored'],
      [{ canEdit: false }, {}, 'recover readonly', 'stored'],
      [newer, old, 'recover outdated', 'stored'],
      [{ trashed: true }, {}, 'recover trashed', 'trashed'],
    ]) {
      assert.equal(at(local(l), server(lacks, over)), kept)
      assert.equal(at(local({ ...l, sent: false }), server(has, over)), `reset ${name}`)
      assert.equal(at(local(l), server(has, over)), name === 'trashed' ? 'reset trashed' : 'merge')
      // in memory there, not in its database yet
      assert.equal(at(local(l), server(has, { ...over, stored: new Map(lacks) })), kept)
    }
  })
  it('no access: forgotten', () => assert.equal(at(local(), { kind: 'gone' }), 'forget'))
})

it('a large page: writing it down once per pause costs little', async () => {
  const s = createMemoryStore()
  await s.claim('u')
  const doc = new Y.Doc()
  for (let i = 0; i < 400; i++) type(doc, 'words '.repeat(80))
  const copy = createPageCopy({ store: s, userId: 'u', pageId: 'p', wsId: 'w', doc, session: 's', onlyUnsent: true })
  copy.start(() => false)
  type(doc, 'x')
  const at = performance.now()
  await copy.flush()
  assert.ok(performance.now() - at < 200)
})
