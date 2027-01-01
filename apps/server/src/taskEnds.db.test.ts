// How a task ended (docs/adr/3220-*): who hears of it, that nobody else does, that nothing tells of a row somebody may not see, and that it is
// told once.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/taskEnds.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-ends-${process.pid}`
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import type { NotificationDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] how a task ended', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { desc, eq, sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('./context/changeLog')
  const { flushNotifications } = await import('./notify/engine')
  const app = await h.buildTestApp()
  const more: FastifyInstance = (await import('fastify')).default()
  await more.register(import('@fastify/cookie'))
  await more.register(async (api) => (await import('./routes/roles')).registerRoleRoutes(api), { prefix: '/api' })
  await more.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const agentOf = async (u: U, name: string) => {
    const token = await h.mintToken(u, 'notes', name)
    const [g] = await db.select({ id: schema.oauthGrants.id, clientId: schema.oauthGrants.clientId }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, u.id)).orderBy(desc(schema.oauthGrants.createdAt)).limit(1)
    return { key: `grant:${g.id}`, ref: `${u.id}/grant:${g.id}`, ...(await h.connectMcp(app, u, token, { user: { ...u, via: name, grantId: g.id, clientId: g.clientId } })) }
  }
  type A = Awaited<ReturnType<typeof agentOf>>
  let ann: U
  let bob: U
  let cat: U
  let ws: string
  let board: string
  let role: string
  /** Ann's coordinator, another app of hers, Bob's and Cat's. */
  let one: A
  let two: A
  let bobs: A
  let cats: A
  const open: A[] = []

  const web = (u: U, method: string, url: string, payload?: unknown, a = app) => a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload === undefined ? {} : { payload: payload as object }) })
  const good = async (r: ReturnType<typeof web>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const ok = (r: { text: string; isError: boolean }) => {
    assert.equal(r.isError, false, r.text)
    return r.text
  }
  /** Rows a connection makes, by title. */
  const madeBy = async (a: A, titles: string[]) => {
    ok(await a.tool('create_rows', { collectionId: board, rows: titles.map((title) => ({ Title: title, Status: 'To do' })) }))
    await drainChangeLog()
    return ids()
  }
  const ids = async (): Promise<Record<string, string>> => Object.fromEntries((await good(web(ann, 'GET', `/pages/${board}/collection`))).rows.map((r: { title: string; id: string }) => [r.title, r.id]))
  const byPerson = async (u: U, titles: string[]) => {
    await good(web(u, 'POST', `/pages/${board}/collection/rows/batch`, { rows: titles.map((title) => ({ title, props: { status: 'todo' } })) }))
    await drainChangeLog()
    return ids()
  }
  const props = (id: string, p: object, u: U = ann) => good(web(u, 'PATCH', `/pages/${id}/props`, { props: p }))
  /** `a` comes before `b`, which is in the hands of `who`. */
  const joined = async (a: string, b: string, who?: A) => props(b, { after: [a], ...(who ? { 'agent:who': who.ref } : {}) })
  const claim = async (a: A, id: string) => ok(await a.tool('claim_section', { pageId: id }))
  const release = (a: A, id: string, outcome?: string, section?: string) => a.tool('release_section', { pageId: id, ...(outcome ? { outcome } : {}), ...(section ? { section } : {}) })
  const set = async (a: A, id: string, status: string) =>
    a.tool('update_row', { rowId: id, baseVersion: ((await good(web(ann, 'GET', `/pages/${id}/row?raw=1`))) as { row: { version: string } }).row.version, properties: { Status: status } })
  /** What the inbox of a connection says of ended tasks. */
  const heard = async (a: A) => {
    await flushNotifications()
    return ok(await a.tool('inbox', { kinds: ['assigned'], workspaceId: ws })).split('\n').filter((l) => l.includes('(ended: '))
  }
  const bell = async (u: U) => {
    await flushNotifications()
    return ((await good(web(u, 'GET', '/notifications'))).notifications as NotificationDTO[]).filter((n) => n.type === 'task_ended' && n.workspaceId === ws)
  }
  const silent = async (...who: (A | U)[]) => {
    for (const w of who) assert.deepEqual('tool' in w ? await heard(w) : await bell(w), [])
  }
  const kinds = async (id: string) => ((await db.execute(sql`SELECT kind FROM row_changes WHERE page_id = ${id} AND kind LIKE 'ended%' ORDER BY id`)) as unknown as { kind: string }[]).map((r) => r.kind)
  const hide = (id: string) => good(web(ann, 'PUT', `/pages/${id}/limit`, { roleIds: [role] }, more))

  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    cat = await h.makeUser('Cat')
  })
  beforeEach(async () => {
    for (const a of open.splice(0)) await a.close()
    ws = (await h.makeWorkspace(ann, [bob, cat])).id
    one = await agentOf(ann, 'Claude Code')
    two = await agentOf(ann, 'Cursor')
    bobs = await agentOf(bob, 'Codex')
    cats = await agentOf(cat, 'Gemini CLI')
    open.push(one, two, bobs, cats)
    role = (await good(web(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Leads' }, more))).role.id
    board = (await good(web(ann, 'POST', '/pages/from-template', { workspaceId: ws, builtinKey: 'agentBoard', locale: 'en' }))).page.id
    const { fields } = (await good(web(ann, 'GET', `/pages/${board}/collection`))).collection
    const opts: Record<string, string> = { todo: 'To do', doing: 'In progress', blocked: 'Blocked', review: 'Review', done: 'Done' }
    await good(web(ann, 'PUT', `/pages/${board}/collection/fields`, {
      fields: [...fields.map((f: { id: string; name: string; options?: { id: string }[] }) => (f.id === 'status' ? { ...f, name: 'Status', options: f.options!.map((o) => ({ ...o, name: opts[o.id] })) } : f)), { id: 'who', name: 'Who', type: 'person' }],
    }))
  })
  after(async () => {
    for (const a of open) await a.close()
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await more.close()
    await closeDb()
  })

  it('is told to the connection that put the task there and to the agent with the next one, and to nobody else', async () => {
    const id = await madeBy(one, ['a', 'b', 'c'])
    await joined(id.a, id.b, two)
    await joined(id.b, id.c, cats) // two steps away
    await claim(bobs, id.a)
    assert.match(ok(await release(bobs, id.a, 'failed')), /^Released row \S+ as failed\.$/)
    const [asked, ...rest] = await heard(one)
    assert.equal(rest.length, 0)
    assert.match(asked, new RegExp(`\\| assigned \\(ended: failed; you put it there\\) \\| page ${id.a} "a" \\| Bob \\(via Codex\\)`))
    assert.doesNotMatch(asked, /this connection|another person/)
    const next = await heard(two)
    assert.equal(next.length, 1)
    assert.match(next[0], /\(ended: failed; it comes before or after a task you hold\)/)
    await silent(bobs, cats, ann, bob, cat)
    assert.deepEqual(await kinds(id.a), ['ended_failed'])
    // in the overview of what happened as well, in the same words
    assert.match(ok(await one.tool('catch_up', { workspaceId: ws })), /assigned \(ended: failed; you put it there\) · page/)
    ok(await one.tool('ack', { ids: [asked.split(' ')[0]] }))
    assert.deepEqual(await heard(one), [])
  })

  it('a claim makes a task one\'s own as well, also of the task before', async () => {
    const id = await madeBy(one, ['a', 'b'])
    await claim(cats, id.a)
    await joined(id.a, id.b)
    await props(id.b, { status: 'doing' })
    await claim(bobs, id.b)
    ok(await release(bobs, id.b, 'not_needed'))
    assert.match((await heard(cats)).join(), /\(ended: not needed; it comes/)
    // done already: nobody works on it any more
    await props(id.a, { status: 'done' })
    await claim(bobs, id.b)
    ok(await release(bobs, id.b, 'failed'))
    assert.equal((await heard(cats)).length, 1)
  })

  it('without a word nobody is told and nothing is kept', async () => {
    const id = await madeBy(one, ['a', 'b'])
    await joined(id.a, id.b, two)
    await claim(bobs, id.a)
    assert.match(ok(await release(bobs, id.a)), /^Released row \S+\.$/)
    await silent(one, two, ann, bob)
    assert.deepEqual(await kinds(id.a), [])
    const r = await release(bobs, id.a, 'failed') // no claim, no word
    assert.equal(r.isError, true)
    await silent(one, two)
  })

  it('a person who asked has it in the bell; of what their own agent did, only what was not done', async () => {
    const id = await byPerson(ann, ['a', 'b'])
    await claim(bobs, id.a)
    ok(await release(bobs, id.a, 'done'))
    const [n, ...rest] = await bell(ann)
    assert.equal(rest.length, 0)
    assert.deepEqual([n.ended, n.actorName, n.via, n.excerpt, n.ownAgent], [{ outcome: 'done', why: 'asked' }, 'Bob', 'Codex', null, undefined])
    await silent(one, two, bobs, cats, bob) // not in the inboxes of the person's agents
    await claim(one, id.b)
    ok(await release(one, id.b, 'done'))
    assert.equal((await bell(ann)).length, 1)
    await claim(one, id.b)
    ok(await release(one, id.b, 'failed'))
    const own = (await bell(ann))[0]
    assert.deepEqual([own.ended, own.actorName, own.via, own.ownAgent], [{ outcome: 'failed', why: 'asked' }, null, 'Claude Code', true])
  })

  it('closing says done, once, whichever comes first', async () => {
    const id = await madeBy(one, ['a', 'b', 'c', 'd'])
    await joined(id.a, id.b, two)
    await joined(id.c, id.d, two)
    await claim(bobs, id.a)
    ok(await set(bobs, id.a, 'Done'))
    assert.equal((await heard(two)).length, 1)
    await drainChangeLog()
    ok(await release(bobs, id.a, 'done'))
    assert.equal((await heard(two)).length, 1)
    assert.equal((await heard(one)).length, 1)
    await claim(bobs, id.c)
    ok(await release(bobs, id.c, 'done'))
    ok(await set(bobs, id.c, 'Done'))
    assert.equal((await heard(two)).length, 2)
    // opened again and closed again is news
    await drainChangeLog()
    await props(id.c, { status: 'doing' })
    await drainChangeLog()
    ok(await set(bobs, id.c, 'Done'))
    assert.equal((await heard(two)).length, 3)
  })

  it('a person who closes a task tells the agents next to it, not who asked', async () => {
    const id = await byPerson(ann, ['a', 'b', 'c'])
    await joined(id.a, id.b, two)
    await joined(id.c, id.b, two)
    await props(id.a, { status: 'done' }, bob)
    assert.equal((await heard(two)).length, 0, 'the link was replaced')
    await good(web(bob, 'PATCH', `/pages/${board}/collection/rows/batch`, { rows: [{ id: id.c, props: { status: 'done' } }, { id: id.a, props: { status: 'done' } }] }))
    assert.equal((await heard(two)).length, 1)
    await silent(ann, bob)
  })

  it('a task somebody may not see is not told of, and the answer is the same', async () => {
    const id = await madeBy(one, ['a', 'b', 'c', 'd'])
    await joined(id.a, id.b, bobs)
    await joined(id.c, id.d, bobs)
    await hide(id.b) // his task is out of his sight
    await hide(id.c) // the one that ends is
    const said: string[] = []
    for (const x of [id.a, id.c]) {
      await claim(two, x)
      said.push(ok(await release(two, x, 'failed')).replace(x, ''))
    }
    await silent(bobs, bob)
    assert.equal(said[0], said[1])
    assert.equal((await heard(one)).length, 2)
    // told, and hidden later: gone from the inbox, and not counted
    const more2 = await madeBy(one, ['e', 'f'])
    await joined(more2.e, more2.f, bobs)
    await claim(two, more2.e)
    ok(await release(two, more2.e, 'failed'))
    assert.equal((await heard(bobs)).length, 1)
    await hide(more2.e)
    await silent(bobs)
    assert.match(ok(await bobs.tool('inbox', { workspaceId: ws, kinds: ['assigned'] })), /0 unacknowledged|unacknowledged in total/)
  })

  it('a task hidden from AI is not told of to an agent', async () => {
    const id = await madeBy(one, ['a', 'b'])
    await joined(id.a, id.b, two)
    await good(web(ann, 'PUT', `/pages/${id.b}/ai-access`, { target: 'page', level: 'none' }))
    await claim(bobs, id.a)
    ok(await release(bobs, id.a, 'failed'))
    await silent(two)
    assert.equal((await heard(one)).length, 1)
  })

  it('somebody who left hears nothing', async () => {
    const id = await byPerson(bob, ['a', 'b'])
    await joined(id.a, id.b, bobs)
    await claim(two, id.a)
    await db.execute(sql`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${bob.id}`)
    ok(await release(two, id.a, 'failed'))
    await flushNotifications()
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE type = 'task_ended' AND page_id = ${id.a}`)) as unknown as { n: number }[]
    assert.equal(n, 0)
    // the task assigned to his agent before he left would be handed back to him in another test on this database
    await db.execute(sql`DELETE FROM notifications WHERE workspace_id = ${ws}`)
  })

  it('whoever claims it next is told that it was not done, until its status is set', async () => {
    const id = await madeBy(one, ['a'])
    await claim(bobs, id.a)
    ok(await release(bobs, id.a, 'failed'))
    assert.match(await claim(cats, id.a), /Given back before as failed by another person via "Codex", /)
    ok(await release(cats, id.a))
    ok(await set(cats, id.a, 'Blocked'))
    await drainChangeLog()
    assert.doesNotMatch(await claim(two, id.a), /Given back before/)
  })

  it('is no change of the row: not in its history, nothing to undo, and in the way of no undo', async () => {
    const id = await madeBy(one, ['a'])
    ok(await set(one, id.a, 'Blocked'))
    await drainChangeLog()
    await claim(bobs, id.a)
    ok(await release(bobs, id.a, 'failed'))
    const { calls } = await good(web(ann, 'GET', `/pages/${id.a}/row-history`))
    assert.deepEqual(calls.map((c: { rows: { event?: string }[] }) => c.rows.length), [1, 1])
    await good(web(ann, 'POST', `/pages/${id.a}/row-history/undo`, { call: calls[1].call })) // the row was made: nobody worked on it since
    assert.equal((await ids()).a, undefined)
  })

  it('a section of a task page is told of by name; one of another page reaches nobody', async () => {
    const id = await madeBy(one, ['a'])
    await good(web(ann, 'POST', `/pages/${id.a}/content`, { mode: 'replace', markdown: '## Numbers\n\nx' }))
    const doc = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title: 'Plan' }))).page.id
    await good(web(ann, 'POST', `/pages/${doc}/content`, { mode: 'replace', markdown: '## Numbers\n\nx' }))
    for (const p of [id.a, doc]) {
      ok(await bobs.tool('claim_section', { pageId: p, section: 'Numbers' }))
      ok(await release(bobs, p, 'failed', 'Numbers'))
    }
    const lines = await heard(one)
    assert.equal(lines.length, 1)
    assert.match(lines[0], /page \S+ "a" §numbers/)
    await silent(ann, two, cats)
    assert.deepEqual(await kinds(id.a), [])
  })
})
