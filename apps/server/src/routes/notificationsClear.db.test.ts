// Clearing the bell, its undo and reading by opening the page, against a real database
// (docs/adr/2700-*, 2702-*): nobody else's items, other tabs hear of it, the agent inbox keeps its work,
// unread items come back unread, one reminder a page.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] clearing notifications', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const collab = await import('../collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Row = typeof schema.notifications.$inferInsert
  const alice = await h.makeUser('alice')
  const bob = await h.makeUser('bob')
  const ws = await h.makeWorkspace(alice, [bob])
  const page = (title: string) => h.makeDocPage(ws.id, alice.id, title, [{ type: 'paragraph', content: [] }])
  const plan = await page('Plan')

  const add = async (u: U, o: Partial<Row> = {}): Promise<string> => {
    const [r] = await db
      .insert(schema.notifications)
      .values({ userId: u.id, type: 'doc_mention', pageId: plan.id, workspaceId: ws.id, actorId: bob.id, ...o })
      .returning({ id: schema.notifications.id })
    return r.id
  }
  const call = async (u: U, url: string, payload: object = {}, code = 200) => {
    const r = await app.inject({ method: 'POST', url: `/api${url}`, headers: { cookie: u.cookie }, payload })
    assert.equal(r.statusCode, code, r.body)
    return r.json()
  }
  const bell = async (u: U): Promise<{ notifications: { id: string; read: boolean; quiet: boolean; threadId?: string; blockId?: string }[]; unread: number }> => {
    const r = await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie: u.cookie } })
    assert.equal(r.statusCode, 200, r.body)
    return r.json()
  }
  const has = async (u: U, id: string) => (await bell(u)).notifications.some((n) => n.id === id)
  const row = async (id: string) => (await db.select().from(schema.notifications).where(eq(schema.notifications.id, id)))[0]
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000)

  /** What the person's open tabs hear while `fn` runs. */
  const heard = async (u: U, fn: () => Promise<unknown>): Promise<string[]> => {
    const got: string[] = []
    const name = `inbox:${u.id}`
    const docs = collab.hocuspocus.documents
    docs.set(name, { broadcastStateless: (s: string) => got.push(s) } as never)
    try {
      await fn()
    } finally {
      docs.delete(name)
    }
    return got
  }

  it("clears one's own items only; another person's id changes and tells nothing", async () => {
    const mine = await add(alice)
    const theirs = await add(bob)
    const told = await heard(bob, async () => {
      const r = await call(alice, '/notifications/clear', { ids: [mine, theirs] })
      assert.deepEqual(r.cleared, [mine])
      assert.deepEqual(r.wasUnread, [mine])
    })
    assert.deepEqual(told, [])
    assert.equal(await has(alice, mine), false)
    assert.equal(await has(bob, theirs), true)
    assert.equal((await row(theirs)).read, '0')

    // nor can they be brought back or read by someone else
    await call(bob, '/notifications/clear', { ids: [theirs] })
    assert.equal((await call(alice, '/notifications/restore', { ids: [theirs], unread: [theirs] })).restored, 0)
    assert.equal(await has(bob, theirs), false)
    await call(alice, `/pages/${plan.id}/notifications/read`)
    assert.equal((await row(await add(bob))).read, '0')
  })

  it('refuses bearer tokens: an agent cannot empty the bell', async () => {
    const id = await add(alice)
    const made = await app.inject({
      method: 'POST', url: '/api/tokens', headers: { cookie: alice.cookie },
      payload: { name: 'script', expiresInDays: 30, access: 'write', range: { kind: 'all' } },
    })
    const token = made.json().secret as string
    for (const [url, payload] of [
      ['/notifications/clear', { ids: [id] }],
      ['/notifications/clear', { read: true }],
      ['/notifications/restore', { ids: [id] }],
      [`/pages/${plan.id}/notifications/read`, {}],
    ] as const) {
      const r = await app.inject({ method: 'POST', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, payload })
      assert.equal(r.statusCode, 403, `${url} ${r.body}`)
      assert.equal((await app.inject({ method: 'POST', url: `/api${url}`, payload })).statusCode, 401)
    }
    assert.equal(await has(alice, id), true)
  })

  it('needs to be told what to clear', async () => {
    for (const body of [{}, { ids: [] }, { read: false }, { ids: ['x'] }]) await call(alice, '/notifications/clear', body, 400)
  })

  it('"clear read" keeps unread items, and the undo puts everything back as it was', async () => {
    const u = await h.makeUser('carol')
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: u.id, role: 'member' })
    const read = await add(u, { read: '1' })
    const quiet = await add(u, { delivery: 'quiet' })
    const fresh = await add(u)
    const r = await call(u, '/notifications/clear', { read: true })
    assert.deepEqual([...r.cleared].sort(), [read, quiet].sort())
    assert.deepEqual((await bell(u)).notifications.map((n) => n.id), [fresh])
    assert.equal(r.unread, 1)

    const one = await call(u, '/notifications/clear', { ids: [fresh] })
    assert.equal(one.unread, 0)
    const back = await call(u, '/notifications/restore', { ids: [...r.cleared, ...one.cleared], unread: [...r.wasUnread, ...one.wasUnread] })
    assert.deepEqual(back, { restored: 3, unread: 1 })
    const items = new Map((await bell(u)).notifications.map((n) => [n.id, n]))
    assert.equal(items.get(read)?.read, true)
    assert.equal(items.get(quiet)?.quiet, true)
    assert.equal(items.get(quiet)?.read, false)
    assert.equal(items.get(fresh)?.read, false)
  })

  it('an undo next to a newer unread item of the same thread comes back read', async () => {
    const old = await add(alice, { groupKey: 'cr:one' })
    const r = await call(alice, '/notifications/clear', { ids: [old] })
    const newer = await add(alice, { groupKey: 'cr:one' })
    await call(alice, '/notifications/restore', { ids: r.cleared, unread: r.wasUnread })
    assert.equal((await row(old)).read, '1')
    assert.equal(await has(alice, old), true)
    assert.equal((await row(newer)).read, '0')
    // two cleared ones of one group in one undo
    const second = await call(alice, '/notifications/clear', { ids: [old, newer] })
    await call(alice, '/notifications/restore', { ids: second.cleared, unread: [old, newer] })
    assert.deepEqual([(await row(old)).read, (await row(newer)).read], ['1', '0'])
  })

  it('tells the other tabs of the person, once each', async () => {
    const id = await add(alice)
    const live = JSON.stringify({ t: 'notifications', read: true })
    assert.deepEqual(await heard(alice, () => call(alice, '/notifications/clear', { ids: [id] })), [live])
    assert.deepEqual(await heard(alice, () => call(alice, '/notifications/clear', { ids: [id] })), [], 'nothing left to clear')
    assert.deepEqual(await heard(alice, () => call(alice, '/notifications/restore', { ids: [id], unread: [id] })), [live])
    assert.deepEqual(await heard(alice, () => call(alice, '/notifications/read', { ids: [id] })), [live])
    const other = await add(alice)
    assert.deepEqual(await heard(alice, () => call(alice, `/pages/${plan.id}/notifications/read`)), [live])
    assert.equal((await row(other)).read, '1')
    assert.deepEqual(await heard(alice, () => call(alice, `/pages/${plan.id}/notifications/read`)), [], 'nothing left to read')
  })

  it("a cleared item stays in the agent's inbox until it is acknowledged", async () => {
    const u = await h.makeUser('dave')
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: u.id, role: 'member' })
    const id = await add(u, { mailState: 'digest' })
    const seq = String((await row(id)).seq)
    const inbox = async () =>
      ((await app.inject({ method: 'GET', url: '/api/inbox', headers: { cookie: u.cookie } })).json() as { items: { seq: string; read: boolean }[] }).items
    assert.deepEqual((await inbox()).map((i) => [i.seq, i.read]), [[seq, false]])
    await call(u, '/notifications/clear', { ids: [id] })
    assert.deepEqual((await inbox()).map((i) => [i.seq, i.read]), [[seq, true]])
    await call(u, '/inbox/ack', { ids: [seq] })
    assert.deepEqual(await inbox(), [])
  })

  it('opening the page reads what is about the page, not its comments', async () => {
    const other = await page('Other')
    const p = await page('Opened')
    const kinds = ['doc_mention', 'task_assigned', 'page_owner', 'reminder', 'page_update'] as const
    const mine = await Promise.all(kinds.map((type) => add(alice, { type, pageId: p.id })))
    const kept = await Promise.all([
      ...(['comment', 'comment_reply', 'comment_mention', 'approval_request'] as const).map((type) => add(alice, { type, pageId: p.id })),
      add(alice, { pageId: other.id }),
      add(bob, { pageId: p.id }),
    ])
    const r = await call(alice, `/pages/${p.id}/notifications/read`)
    assert.equal(r.read, kinds.length)
    for (const id of mine) assert.equal((await row(id)).read, '1')
    for (const id of kept) assert.equal((await row(id)).read, '0')
  })

  it('one due reminder a page, the newest, for a week; clearing it brings no old one back', async () => {
    const u = await h.makeUser('erin')
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: u.id, role: 'member' })
    const p = await page('Due')
    const q = await page('Long ago')
    const due = (pageId: string, days: number, o: Partial<Row> = {}) => add(u, { type: 'reminder', actorId: null, pageId, createdAt: ago(days), ...o })
    await due(p.id, 5)
    await due(p.id, 3)
    const newest = await due(p.id, 1)
    await due(q.id, 8)
    // a colleague's reminder of the same page hides nothing of mine
    await add(bob, { type: 'reminder', actorId: null, pageId: p.id, createdAt: ago(0) })
    const now = await bell(u)
    assert.deepEqual([now.notifications.map((n) => n.id), now.unread], [[newest], 1])
    const r = await call(u, '/notifications/clear', { ids: [newest] })
    assert.deepEqual([(await bell(u)).notifications, r.unread], [[], 0])
    await call(u, '/notifications/restore', { ids: r.cleared, unread: r.wasUnread })
    assert.deepEqual((await bell(u)).notifications.map((n) => n.id), [newest])
  })

  it('says which thread and which block an item is about', async () => {
    const [root] = await db
      .insert(schema.comments)
      .values({ pageId: plan.id, blockId: 'b', threadId: sql`gen_random_uuid()`, authorId: bob.id, body: 'hi' } as never)
      .returning({ id: schema.comments.id, threadId: schema.comments.threadId })
    const c = await add(alice, { type: 'comment', commentId: root.id })
    const block = crypto.randomUUID()
    const heading = crypto.randomUUID()
    await db.insert(schema.pageChunks).values({
      pageId: plan.id, ord: 900, workspaceId: ws.id, anchor: 'goals/dates', blockId: heading, level: 2, hash: 'x', sectionHash: 'x',
    })
    const byBlock = await add(alice, { anchor: block })
    const bySection = await add(alice, { anchor: 'goals/dates' })
    const gone = await add(alice, { anchor: 'goals/removed' })
    const items = new Map((await bell(alice)).notifications.map((n) => [n.id, n]))
    assert.equal(items.get(c)?.threadId, root.threadId)
    assert.equal(items.get(byBlock)?.blockId, block)
    assert.equal(items.get(bySection)?.blockId, heading)
    assert.equal(items.get(gone)?.blockId, undefined)
  })

  it("names my own agent's request; the connection of someone who is gone stays unnamed", async () => {
    const say = (author: U, via: string) =>
      db.insert(schema.sectionSuggestions).values({
        workspaceId: ws.id, pageId: plan.id, anchor: `s-${via}`, markdown: 'x', mode: 'replace', origin: 'asked', authorId: author.id, via, connection: `grant:${crypto.randomUUID()}`,
      } as never)
    await say(alice, 'My Claude')
    await say(bob, 'Bob Secret Bot')
    const mine = await add(alice, { type: 'approval_request', actorId: null, viaClient: 'My Claude' })
    const theirs = await add(alice, { type: 'approval_request', actorId: bob.id, viaClient: 'Bob Secret Bot' })
    const gone = await add(alice, { type: 'approval_request', actorId: null, viaClient: 'Bob Secret Bot' })
    const goneEdit = await add(alice, { type: 'page_update', actorId: null, viaClient: 'Bob Secret Bot' })
    const form = await add(alice, { type: 'page_update', actorId: null, viaClient: 'public form' })
    const items = new Map((await bell(alice)).notifications.map((n) => [n.id, n as unknown as { via: string | null; ownAgent?: boolean; actorName: string | null }]))
    const seen = (id: string) => [items.get(id)?.actorName, items.get(id)?.via, items.get(id)?.ownAgent]
    assert.deepEqual(seen(mine), [null, 'My Claude', true])
    assert.deepEqual(seen(theirs), ['bob', 'Bob Secret Bot', undefined])
    assert.deepEqual(seen(gone), [null, null, undefined])
    assert.deepEqual(seen(goneEdit), [null, null, undefined])
    assert.deepEqual(seen(form), [null, 'public form', undefined])
  })
})
