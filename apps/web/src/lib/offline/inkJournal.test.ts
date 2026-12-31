// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Strokes a closed tab left on this device go on top of what the page has now (docs/adr/3112-*). The layer that writes
// them: components/ink/inkAnswers.test.ts.
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { unanswered } from '../inkSync'
import { connectInk, inkChanges, replayInk, sendKeptInk } from './inkJournal'
import { _setStoreFactoryForTests, adoptUser, wipeOffline } from './runtime'
import { createMemoryStore, OfflineStoreError } from './store'

const s = (id) => ({ id, color: '#000000', size: 2, points: [1, 2, 0.5] })
const ids = (l) => l && l.map((x) => x.id).join('')
const list = (str) => [...str].map(s)
const base = (str) => ({ updatedAt: 'v0', ids: new Set(str) })
/** `out`: the saves without an answer that each change went out with */
const kept = (now, was, out = {}) => {
  const c = inkChanges(list(now), base(was))
  const gone = new Set(c.gone)
  return {
    ...c,
    tried: Object.fromEntries(Object.entries(out).map(([id, no]) => [id, gone.has(id) ? -no : no])),
    born: Object.fromEntries(c.added.map((x) => [x.id, out[x.id] ?? 0])),
  }
}

describe('changes put on the list of now', () => {
  it('mine is added, what I erased goes; what others drew and erased stays as they left it', () => {
    assert.equal(ids(replayInk(list('abc'), kept('acx', 'abc'))), 'acx')
    assert.equal(ids(replayInk(list('cd'), kept('acx', 'abc'))), 'cdx')
    assert.equal(ids(replayInk([], kept('abcx', 'abc'))), 'x', 'cleared by somebody: only mine is new')
  })
  it('all of it there already: nothing to save', () => {
    assert.equal(replayInk(list('acx'), kept('acx', 'abc')), null)
  })
  it('the save was done without an answer, and somebody erased one of its strokes since: it stays erased', () => {
    assert.equal(replayInk(list('aby'), kept('abxy', 'ab', { x: 1, y: 1 })), null)
    // z went out with a later save, which may never have come: it is not given up
    assert.equal(ids(replayInk(list('aby'), kept('abxyz', 'ab', { x: 1, y: 1, z: 2 }))), 'abyz')
    // and one they put back after we had erased it is there
    assert.equal(replayInk(list('aby'), kept('by', 'ab', { y: 1, a: 1 })), null)
  })
  it('an earlier save without an answer: what it may have erased or added counts as a change', () => {
    const b = unanswered(base('ab'), list('bx'))
    assert.deepEqual(inkChanges(list('abx'), b).added.map((x) => x.id), ['a', 'x'])
    assert.deepEqual(inkChanges(list('b'), b).gone.sort(), ['a', 'x'])
    assert.deepEqual(inkChanges(list('x'), undefined), { added: list('x'), gone: [] })
  })
})

describe('sending what is left', () => {
  let store, page, log
  const record = (over = {}) => ({ pageId: 'p', ...kept('abx', 'ab'), at: Date.now() - 60_000, ...over })
  const left = async () => (await store.listSnapshots('u', 'ink:')).map((r) => r.key)
  beforeEach(async () => {
    store = createMemoryStore()
    log = []
    page = { strokes: list('ab'), at: 1, refuse: null }
    const version = () => `v${page.at}`
    connectInk({
      get: async () => {
        if (page.gone) throw Object.assign(new Error('gone'), page.gone)
        return { pageId: 'p', strokes: page.strokes, updatedAt: version() }
      },
      put: async (_id, strokes, expected) => {
        log.push(`${ids(strokes)} on ${expected}`)
        page.before?.()
        if (page.refuse) throw Object.assign(new Error('no'), page.refuse)
        if (expected !== version()) throw Object.assign(new Error('conflict'), { status: 412, details: { ink: { pageId: 'p', strokes: page.strokes, updatedAt: version() } } })
        page.strokes = strokes
        page.at++
      },
    })
    _setStoreFactoryForTests(async () => store, false, true, true)
    await adoptUser({ id: 'u' })
    await sendKeptInk()
  })

  it('goes up once, and the record is gone', async () => {
    await store.putSnapshot('u', 'ink:p:old:1', record())
    await sendKeptInk()
    assert.deepEqual([ids(page.strokes), await left(), log], ['abx', [], ['abx on v1']])
    await sendKeptInk()
    assert.equal(log.length, 1)
  })
  it('somebody saves in between: on their version', async () => {
    await store.putSnapshot('u', 'ink:p:old:1', record())
    page.before = () => {
      page.before = null
      page.strokes = list('bc')
      page.at++
    }
    await sendKeptInk()
    assert.deepEqual([ids(page.strokes), await left()], ['bcx', []])
  })
  it('no answer: it stays, and is not sent twice into a page that has it', async () => {
    await store.putSnapshot('u', 'ink:p:old:1', record())
    page.refuse = {}
    await sendKeptInk()
    assert.deepEqual(await left(), ['ink:p:old:1'])
    page.refuse = null
    page.strokes = list('ax') // it was done, and b erased since
    page.at = 5
    await sendKeptInk()
    assert.deepEqual([ids(page.strokes), await left(), log.length], ['ax', [], 1])
  })
  it('a tab that is open keeps its own: it holds a lock, or else has written a moment ago', async () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    const as = (locks) => Object.defineProperty(globalThis, 'navigator', { value: { onLine: true, locks }, configurable: true })
    try {
      as({ query: async () => ({ held: [{ name: 'inkling-ink:other' }] }) })
      await store.putSnapshot('u', 'ink:p:other:1', record())
      await sendKeptInk()
      as(undefined)
      await store.putSnapshot('u', 'ink:p:other:1', record({ at: Date.now() }))
      await sendKeptInk()
      assert.deepEqual([log, await left()], [[], ['ink:p:other:1']])
      as({ query: async () => ({ held: [] }) })
      await sendKeptInk()
      assert.deepEqual([log.length, await left()], [1, []])
    } finally {
      Object.defineProperty(globalThis, 'navigator', real)
    }
  })
  it('deleted, or not mine to see any more: the copy goes, nothing is sent', async () => {
    for (const gone of [{ status: 404 }, { status: 403, code: 'FORBIDDEN' }]) {
      await store.putSnapshot('u', 'ink:p:old:1', record())
      page.gone = gone
      await sendKeptInk()
      assert.deepEqual([log, await left()], [[], []])
    }
    // about the session, not the page
    await store.putSnapshot('u', 'ink:p:old:1', record())
    page.gone = { status: 403, code: 'TWO_FACTOR_REQUIRED' }
    await sendKeptInk()
    assert.equal((await left()).length, 1)
  })
  it('locked: kept for the next start; after thirty days it goes', async () => {
    await store.putSnapshot('u', 'ink:p:old:1', record())
    page.refuse = { status: 403, code: 'PAGE_LOCKED' }
    await sendKeptInk()
    await sendKeptInk()
    assert.deepEqual([(await left()).length, log.length], [1, 1], 'and not asked for again and again')
    await store.deleteSnapshot('u', 'ink:p:old:1')
    await store.putSnapshot('u', 'ink:p:older:1', record({ at: Date.now() - 31 * 24 * 3_600_000 }))
    await sendKeptInk()
    assert.deepEqual([await left(), log.length], [[], 1])
  })
  it('signed out, or somebody else signed in: gone, and never sent', async () => {
    for (const end of [() => wipeOffline(), () => wipeOffline('expired'), () => adoptUser({ id: 'other' })]) {
      await adoptUser({ id: 'u' })
      await store.putSnapshot('u', 'ink:p:old:1', record())
      await end()
      await sendKeptInk()
      assert.deepEqual([await left(), log], [[], []])
    }
  })
  it('no storage: silent', async () => {
    _setStoreFactoryForTests(() => Promise.reject(new OfflineStoreError('unavailable', 'x')), false, true, true)
    await adoptUser({ id: 'u' })
    await sendKeptInk()
    connectInk(null)
  })
})
