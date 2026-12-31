// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Pages written without a connection (docs/adr/3041-*, 3042-*) against a server that loses answers, drops the
// line and takes places away. Every case ends on two counts: texts lost and pages made twice, both 0.
// The same against the real routes and sockets: apps/server/src/clientPages.db.test.ts.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { clientPageId } from '@inkling/shared'
import { isBlank, noteParts, seedDoc } from './newPages'
import { createOutbox, quickFolderKey } from './outbox'
import { createPageCopy } from './pageCopy'
import { decide } from './decide'
import { createMemoryStore, hasPending } from './store'

const text = (doc) => doc.getXmlFragment('document').toString().replace(/<\/paragraph>/g, '\n').replace(/<[^>]*>/g, '').trim()
const refuse = (status, code) => Object.assign(new Error(code), { status, code })

class Server {
  pages = new Map()
  docs = new Map()
  posts = 0
  online = true
  /** answers lost after the server did its work */
  lose = 0
  /** requests that get through before the line drops again */
  allow = Infinity
  gone = new Set() // parents that may not be used
  member = true
  full = false
  /** where each text went up */
  shownIn = []

  touch() {
    if (!this.online || this.allow <= 0) throw new TypeError('offline')
    this.allow--
  }
  answer(v) {
    if (this.lose > 0) {
      this.lose--
      throw new TypeError('answer lost')
    }
    return v
  }
  create(user, input) {
    this.touch()
    this.posts++
    if (!this.member) throw refuse(403, 'FORBIDDEN')
    const id = clientPageId(user, input.clientKey)
    const made = this.pages.get(id)
    if (made) return this.answer({ ...made })
    if (this.broken?.(input)) throw refuse(500, 'INTERNAL')
    if (this.full) throw refuse(413, 'LIMIT_PAGES')
    if (input.parentId && (this.gone.has(input.parentId) || !this.pages.has(input.parentId) || this.pages.get(input.parentId).deletedAt)) throw refuse(400, 'VALIDATION')
    const parent = this.pages.get(input.parentId)
    if (input.scope === 'private' && parent && parent.scope !== 'private') throw refuse(400, 'VALIDATION')
    const page = { id, workspaceId: input.workspaceId, parentId: input.parentId ?? null, kind: input.kind, scope: parent?.scope ?? input.scope ?? 'shared', title: input.title, deletedAt: null, sortOrder: 0 }
    this.pages.set(id, page)
    this.docs.set(id, new Y.Doc())
    return this.answer({ ...page })
  }
  list = () => [...this.pages.values()].filter((p) => !p.deletedAt)
}

/** One tab: an outbox over the store of the device, with the upload the way pageCopy.ts does it. */
function tab(store, server, user = 'u1') {
  const open = new Set()
  let waiting = []
  const recount = async () => {
    waiting = (await store.listDocs(user)).filter(hasPending).map((d) => ({ pageId: d.pageId, wsId: d.wsId, title: d.title }))
  }
  const box = createOutbox({
    store: async () => store,
    user: () => user,
    online: () => server.online,
    isOpen: (id) => open.has(id),
    waiting: () => waiting,
    storageFailed: (e) => {
      throw e
    },
    recount: () => void recount(),
    sleep: () => new Promise((r) => setTimeout(r, 1)),
    server: () => ({
      create: async (i) => server.create(user, i),
      update: async (id, i) => {
        server.touch()
        Object.assign(server.pages.get(id), i)
      },
      trash: async (id) => {
        server.touch()
        server.pages.get(id).deletedAt = 'now'
      },
      upload: async ({ pageId, wsId }) => {
        const doc = new Y.Doc()
        const copy = createPageCopy({ store, userId: user, pageId, wsId, doc, session: `up${Math.random()}` })
        if (!(await copy.load())) return 'sent'
        server.touch()
        server.shownIn.push([pageId, server.pages.get(pageId).scope])
        Y.applyUpdate(server.docs.get(pageId), Y.encodeStateAsUpdate(doc))
        server.answer(1)
        await copy.acked()
        await box.finish(pageId)
        copy.dispose()
        return 'sent'
      },
    }),
  })
  box.events = []
  box.subscribe((e) => box.events.push(e))
  return Object.assign(box, { open, stop: () => box.reset(), recount })
}

const settle = async (box) => {
  await box.recount()
  await box.run()
}
const left = async (store, user = 'u1') => ({ records: (await store.listNew(user)).length, unsent: (await store.listDocs(user)).filter(hasPending).length })
const NOTHING = { records: 0, unsent: 0 }
const device = async (user = 'u1') => {
  const store = createMemoryStore()
  await store.claim(user)
  return store
}
const write = (box, title, lines = [`text of ${title}`], more = {}) => box.create({ wsId: 'w', kind: 'doc', title, lines, ...more })
const titles = (server) => server.list().map((p) => p.title).sort()

describe('pages written without a connection', () => {
  it('one and ten: all there once, with their text', async () => {
    for (const n of [1, 10]) {
      const store = await device()
      const server = new Server()
      server.online = false
      const box = tab(store, server)
      const made = []
      for (let i = 0; i < n; i++) made.push(await write(box, `p${i}`))
      assert.equal(box.mergeInto('w', []).length, n, 'in the tree at once')
      server.online = true
      await settle(box)
      assert.equal(server.list().length, n)
      for (const p of made) assert.equal(text(server.docs.get(p.id)), `text of ${p.title}`)
      assert.deepEqual(await left(store), NOTHING)
      assert.deepEqual(box.mergeInto('w', []), [], 'and no placeholder is left')
      box.stop()
    }
  })

  it('a subpage of a page that is not there yet goes after its parent, however they were stored', async () => {
    const store = await device()
    const server = new Server()
    const box = tab(store, server)
    const child = await write(box, 'child', ['c'], { parentId: clientPageId('u1', '1'.repeat(32)) })
    const parent = await write(box, 'parent', ['p'], { key: '1'.repeat(32) })
    await settle(box)
    assert.equal(server.pages.get(child.id).parentId, parent.id)
    assert.equal(server.posts, 2, 'nobody was asked twice')
    box.stop()
  })

  it('the answer to the request is lost, again and again: one page', async () => {
    const store = await device()
    const server = new Server()
    const box = tab(store, server)
    const p = await write(box, 'a')
    server.lose = 3
    for (let i = 0; i < 5; i++) await settle(box)
    assert.ok(server.posts > 1, 'it was sent again')
    assert.equal(server.list().length, 1)
    assert.equal(text(server.docs.get(p.id)), 'text of a')
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('back for one request at a time: every page ends up there once', async () => {
    const store = await device()
    const server = new Server()
    const box = tab(store, server)
    for (let i = 0; i < 10; i++) await write(box, `p${i}`)
    for (let i = 0; i < 40 && (await left(store)).records; i++) {
      server.allow = 1
      server.lose = i % 3 === 0 ? 1 : 0
      await settle(box)
    }
    assert.equal(server.list().length, 10)
    assert.deepEqual([...server.docs.values()].map(text).sort(), Array.from({ length: 10 }, (_, i) => `text of p${i}`))
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('two tabs send at the same moment', async () => {
    const store = await device()
    const server = new Server()
    const a = tab(store, server)
    for (let i = 0; i < 5; i++) await write(a, `p${i}`)
    const b = tab(store, server)
    await b.load()
    await Promise.all([settle(a), settle(b)])
    await Promise.all([settle(a), settle(b)])
    assert.deepEqual(titles(server), ['p0', 'p1', 'p2', 'p3', 'p4'])
    for (const d of server.docs.values()) assert.equal(text(d).split('text of').length - 1, 1, 'and no text twice')
    assert.deepEqual(await left(store), NOTHING)
    a.stop()
    b.stop()
  })

  it('the app is closed in between: the next start goes on where it was', async () => {
    const store = await device()
    const server = new Server()
    server.online = false
    const before = tab(store, server)
    const p = await write(before, 'draft')
    before.stop()
    server.online = true
    server.allow = 1 // the page is made, the text does not get through
    const second = tab(store, server)
    await second.load()
    await settle(second)
    second.stop()
    assert.equal(text(server.docs.get(p.id)), '')
    assert.equal((await left(store)).records, 1, 'the record waits for the text')
    server.allow = Infinity
    const third = tab(store, server)
    await third.load()
    await settle(third)
    assert.equal(text(server.docs.get(p.id)), 'text of draft')
    assert.equal(server.list().length, 1)
    third.stop()
  })

  it('renamed and given an icon before and while it goes up', async () => {
    const store = await device()
    const server = new Server()
    const box = tab(store, server)
    const p = await write(box, 'old')
    assert.equal(await box.edit(p.id, { title: 'new', icon: 'x' }), true)
    const create = server.create.bind(server)
    let done
    server.create = (u, i) => {
      done = box.edit(p.id, { title: 'newer' })
      return create(u, i)
    }
    await settle(box)
    await done
    await settle(box)
    assert.equal(server.pages.get(p.id).title, 'newer')
    assert.equal(server.pages.get(p.id).icon, 'x')
    assert.equal(await box.edit(p.id, { title: 'later' }), false, 'the server has it: changes go there')
    box.stop()
  })
})

describe('a place that is not there any more', () => {
  it('the parent went to the trash: the page stands at the top of the private section, and it is said', async () => {
    const store = await device()
    const server = new Server()
    server.gone.add('parent')
    const box = tab(store, server)
    const p = await write(box, 'a', ['x'], { parentId: 'parent' })
    await settle(box)
    assert.deepEqual([server.pages.get(p.id).parentId, server.pages.get(p.id).scope], [null, 'private'])
    assert.equal(box.events.filter((e) => e.type === 'moved').length, 1)
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('not a member any more: the text becomes a recovery item, nothing is left waiting', async () => {
    const store = await device()
    const server = new Server()
    server.member = false
    const box = tab(store, server)
    const p = await write(box, 'a')
    await settle(box)
    const [item] = await store.listRecovery('u1')
    assert.equal(item.reason, 'unplaced')
    const d = new Y.Doc()
    Y.applyUpdate(d, item.state)
    assert.equal(text(d), 'text of a')
    assert.equal(item.pageId, p.id)
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('a full workspace: it stays here, says why, does not hold up the others, and goes when there is room', async () => {
    const store = await device()
    const server = new Server()
    const box = tab(store, server)
    server.full = true
    const p = await write(box, 'a')
    await settle(box)
    assert.equal(box.list()[0].refused, 'LIMIT_PAGES')
    server.full = false
    await write(box, 'b')
    await settle(box)
    assert.deepEqual(titles(server), ['a', 'b'])
    assert.equal(text(server.docs.get(p.id)), 'text of a')
    box.stop()
  })

  it('deleted before it went up: blank ones just go, written ones land in the trash of the server; undo brings one back', async () => {
    const store = await device()
    const server = new Server()
    server.online = false
    const box = tab(store, server)
    const blank = await box.create({ wsId: 'w', kind: 'doc' })
    const kept = await write(box, 'written', ['x'], { parentId: 'folder' })
    const undone = await write(box, 'undone', ['y'])
    for (const p of [blank, kept, undone]) assert.equal(await box.discard(p.id), true)
    assert.deepEqual(box.mergeInto('w', []), [], 'gone from the tree')
    assert.equal(await box.undiscard(undone.id), true)
    server.online = true
    await settle(box)
    assert.deepEqual(titles(server), ['undone'])
    assert.equal(server.pages.has(blank.id), false)
    assert.equal(server.pages.get(kept.id).deletedAt, 'now')
    assert.equal(server.pages.get(kept.id).scope, 'private', 'nobody else saw it pass')
    assert.equal(text(server.docs.get(kept.id)), 'x')
    box.stop()
  })
})

describe('who the unsent pages belong to (3042)', () => {
  it('an expired session or another account keeps them out of reach until their author is back', async () => {
    const store = await device('alice')
    const server = new Server()
    server.online = false
    const box = tab(store, server, 'alice')
    const p = await write(box, 'mine')
    await store.append('alice', 'seen', Y.encodeStateAsUpdate(seedDoc(['of the server'])), { wsId: 'w' })
    await store.putSnapshot('alice', 'me', { id: 'alice' })
    box.stop()
    assert.equal(await store.wipe(() => true), true, 'the session ran out')
    assert.equal(await store.owner(), null)
    assert.equal(await store.getSnapshot('alice', 'me'), null, 'the app does not start from it')
    assert.equal(await store.getDoc('alice', 'seen'), null, 'copies of the server go as before')
    await store.claim('bob')
    assert.deepEqual(await store.listNew('bob'), [])
    assert.deepEqual(await store.listDocs('bob'), [])
    await store.claim('alice')
    server.online = true
    const again = tab(store, server, 'alice')
    await again.load()
    await settle(again)
    assert.equal(text(server.docs.get(p.id)), 'text of mine')
    again.stop()
  })

  it('logging out deletes the own ones (it asked), not those of somebody else', async () => {
    const store = await device('alice')
    const server = new Server()
    server.online = false
    const box = tab(store, server, 'alice')
    await write(box, 'hers')
    await store.claim('bob')
    const his = tab(store, server, 'bob')
    await write(his, 'his')
    assert.equal(await store.wipe((u) => u !== 'bob'), true)
    assert.deepEqual([(await store.listNew('alice')).length, (await store.listNew('bob')).length], [1, 0])
    assert.equal(await store.wipe(), false)
    assert.equal((await store.listNew('alice')).length, 0)
  })

  it('after thirty days they go', async () => {
    let at = 0
    const store = createMemoryStore({ now: () => at })
    await store.claim('alice')
    const box = createOutbox({ store: async () => store, user: () => 'alice', server: () => null, online: () => false, isOpen: () => false, waiting: () => [], storageFailed() {}, recount() {}, now: () => at })
    await write(box, 'old')
    at = 31 * 24 * 3_600_000
    await store.claim('bob')
    assert.deepEqual(await store.listNew('alice'), [])
    assert.deepEqual(await store.listDocs('alice'), [])
  })
})

describe('quick notes', () => {
  it('two devices without a connection mean the same folder', async () => {
    const server = new Server()
    for (const title of ['phone', 'tablet']) {
      const store = await device()
      const box = tab(store, server)
      const parentId = await box.quickFolder('w', [], 'Quick notes')
      await write(box, title, [], { parentId, scope: 'private' })
      await settle(box)
      box.stop()
    }
    const folders = server.list().filter((p) => p.kind === 'folder')
    assert.equal(folders.length, 1)
    assert.equal(server.list().filter((p) => p.parentId === folders[0].id).length, 2)
  })

  it('the folder is in the trash: the waiting notes go to a new one, and the next note finds it', async () => {
    const store = await device()
    const server = new Server()
    server.create('u1', { workspaceId: 'w', kind: 'folder', title: 'Q', scope: 'private', clientKey: quickFolderKey('w') })
    const old = server.list()[0]
    old.deletedAt = 'before'
    const box = tab(store, server)
    const note = await write(box, 'n', [], { parentId: await box.quickFolder('w', [], 'Q') })
    await settle(box)
    await settle(box)
    const folder = server.list().find((p) => p.kind === 'folder')
    assert.notEqual(folder.id, old.id)
    assert.equal(server.pages.get(note.id).parentId, folder.id)
    assert.equal(await box.quickFolder('w', server.list(), 'Q'), folder.id)
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('a page made from a kept text passes the gate, whoever wrote its paragraphs', async () => {
    const store = await device()
    const doc = seedDoc(['theirs'])
    const mine = new Y.Doc()
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(doc))
    mine.getMap('m').set('k', 1)
    const box = tab(store, new Server())
    const page = await box.create({ wsId: 'w', kind: 'doc', scope: 'private', title: 'back', state: Y.encodeStateAsUpdate(mine) })
    const { record } = await store.getDoc('u1', page.id)
    const local = { pending: hasPending(record), gen: record.gen, sv: Y.decodeStateVector(Y.encodeStateVector(mine)), localClients: new Set(record.localClients), schema: record.schema }
    const server = { kind: 'ok', gen: 0, canEdit: true, trashed: false, sv: Y.encodeStateVector(new Y.Doc()) }
    assert.deepEqual(decide(local, server, Y.decodeStateVector), { kind: 'merge' })
    box.stop()
  })

  it('the first line is the title, a long one stays in the text', () => {
    assert.deepEqual(noteParts('\n 우유 사기 \n\n두부도\n'), { title: '우유 사기', lines: ['두부도'] })
    assert.deepEqual(noteParts('하나'), { title: '하나', lines: [] })
    assert.equal(noteParts(' \n '), null)
    const long = '가'.repeat(100)
    assert.deepEqual(noteParts(long), { title: '가'.repeat(79) + '…', lines: [long] })
  })

  it('tells a blank page from one with something in it', () => {
    assert.equal(isBlank(seedDoc([])), true)
    assert.equal(isBlank(new Y.Doc()), true)
    assert.equal(isBlank(seedDoc(['a'])), false)
    assert.equal(isBlank(seedDoc(['', 'b'])), false)
  })
})

describe('changed here after a request whose answer was lost', () => {
  it('the title typed since is the title there', async () => {
    const store = await device(), server = new Server(), box = tab(store, server)
    server.lose = 1
    const p = await write(box, '', ['body'])
    await settle(box)
    assert.equal(server.pages.get(p.id).title, '')
    await box.edit(p.id, { title: 'minutes' })
    await settle(box)
    await settle(box)
    assert.equal(server.pages.get(p.id).title, 'minutes')
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('moved to the private section since: the text goes up only when it is there, also if that answer is lost', async () => {
    const store = await device(), server = new Server(), box = tab(store, server)
    server.lose = 1
    const p = await write(box, 'diary', ['secret'], { scope: 'shared' })
    await settle(box)
    await box.edit(p.id, { scope: 'private', parentId: null })
    server.allow = 1 // the page is asked for again, then the line drops before it is moved
    await settle(box)
    assert.deepEqual([server.pages.get(p.id).scope, server.shownIn], ['shared', []])
    server.allow = Infinity
    await settle(box)
    await settle(box)
    assert.equal(server.pages.get(p.id).scope, 'private')
    assert.deepEqual(server.shownIn, [[p.id, 'private']])
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })

  it('moved into a folder that is not made yet, and thrown away', async () => {
    const store = await device(), server = new Server(), box = tab(store, server)
    server.lose = 1
    const p = await write(box, 'one', ['a'])
    await settle(box)
    server.online = false
    const f = await box.create({ wsId: 'w', kind: 'folder', title: 'folder', scope: 'private' })
    await box.edit(p.id, { parentId: f.id })
    server.online = true
    await settle(box)
    await settle(box)
    assert.deepEqual([server.pages.get(p.id).parentId, server.pages.get(p.id).scope], [f.id, 'private'])
    server.lose = 1
    const q = await write(box, 'two', ['b'])
    await settle(box)
    await box.discard(q.id)
    await settle(box)
    await settle(box)
    assert.deepEqual([server.pages.get(q.id).scope, server.pages.get(q.id).deletedAt], ['private', 'now'])
    assert.deepEqual(server.shownIn.map((x) => x[1]), ['private', 'private'])
    assert.deepEqual(await left(store), NOTHING)
    box.stop()
  })
})

it('a page the server fails on waits alone and says so; the others go up; it goes up once that is over', async () => {
  const store = await device(), server = new Server(), box = tab(store, server)
  const bad = await write(box, 'bad')
  const under = await write(box, 'under bad', ['x'], { parentId: bad.id })
  await write(box, 'good')
  server.broken = (i) => i.title === 'bad'
  await settle(box)
  await settle(box)
  assert.deepEqual(titles(server), ['good'])
  assert.deepEqual(box.list().filter((n) => n.refused).map((n) => [n.id, n.refused]), [[bad.id, 'INTERNAL']])
  server.broken = null
  await settle(box)
  await settle(box)
  assert.deepEqual(titles(server), ['bad', 'good', 'under bad'])
  assert.equal(server.pages.get(under.id).parentId, bad.id)
  assert.deepEqual(await left(store), NOTHING)
  box.stop()
})

it('what the server cannot store is taken out of a title and of a note', async () => {
  const store = await device(), server = new Server(), box = tab(store, server)
  const p = await write(box, 'a\0b\ud800c \ud83d\ude00')
  assert.equal(p.title, 'ab\ufffdc \ud83d\ude00')
  await box.edit(p.id, { title: '\0x' })
  assert.equal(box.list()[0].title, 'x')
  assert.deepEqual(noteParts('t\0itle\nb\0ody'), { title: 'title', lines: ['body'] })
  box.stop()
})

describe('the folder of the quick notes was moved to the shared section', () => {
  it('known here: the next note gets a new private folder', async () => {
    const store = await device(), server = new Server(), box = tab(store, server)
    const a = await box.quickFolder('w', [], 'Quick notes')
    await settle(box)
    server.pages.get(a).scope = 'shared'
    const b = await box.quickFolder('w', server.list(), 'Quick notes')
    assert.notEqual(b, a)
    await write(box, 'pin', ['1234'], { scope: 'private', parentId: b })
    await settle(box)
    await settle(box)
    assert.equal(server.pages.get(b).scope, 'private')
    assert.deepEqual(server.shownIn.map((x) => x[1]), ['private'])
    assert.equal(await box.quickFolder('w', server.list(), 'Quick notes'), b)
    box.stop()
  })

  it('not known here: neither the text nor the title is ever in the shared section', async () => {
    const store = await device(), server = new Server(), box = tab(store, server)
    const a = await box.quickFolder('w', [], 'Quick notes')
    await settle(box)
    const stale = server.list().map((p) => ({ ...p }))
    server.pages.get(a).scope = 'shared'
    const p = await write(box, 'pin', ['1234'], { scope: 'private', parentId: await box.quickFolder('w', stale, 'Quick notes') })
    await settle(box)
    await settle(box)
    assert.deepEqual([server.pages.get(p.id).scope, server.pages.get(p.id).parentId], ['private', null])
    assert.deepEqual(server.shownIn, [[p.id, 'private']])
    // a device that has never seen the folder asks for it by its key
    const other = tab(await device(), server)
    const c = await other.quickFolder('w', [], 'Quick notes')
    const q = await write(other, 'pin 2', ['5678'], { scope: 'private', parentId: c })
    await settle(other)
    await settle(other)
    assert.equal(server.pages.get(q.id).scope, 'private')
    assert.notEqual(server.pages.get(q.id).parentId, a)
    box.stop()
    other.stop()
  })
})
