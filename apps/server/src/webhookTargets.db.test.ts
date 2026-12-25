// Webhooks tied to a page or a section (docs/adr/2600-*, 2601-*) against a real database: which events
// pass a target, how body changes are collected into one delivery, and that a target which is gone or
// private sends nothing.
// run-tests: db-exclusive
// (another file's process on the same database may apply this file's change-log rows, with its own `updateWindow`)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.NODE_ENV ||= 'test'

import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, afterEach, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] webhooks tied to a page or a section', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  process.env.WEBHOOK_TEST_ALLOW_LOOPBACK = '1'
  const H = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const outbox = await import('./outbox')
  const webhooks = await import('./webhooks')
  const { MAX_OPEN_BATCHES, updateWindow } = await import('./webhookUpdates')
  const { reindexPageChunks } = await import('./context/chunkIndex')
  const { drainChangeLog } = await import('./context/changeLog')
  const { noteLiveEdit, withEditActor } = await import('./context/attribution')
  const { blocksToStateBuffer } = await import('./md/convert')
  const { AppError } = await import('./errors')
  const { ZodError } = await import('zod')
  const Fastify = (await import('fastify')).default

  const app = Fastify()
  await app.register(import('@fastify/cookie'))
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { code: err.code, message: err.message } })
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION', message: err.message } })
    return reply.code(500).send({ error: { code: 'INTERNAL', message: String(err) } })
  })
  await app.register(async (api) => (await import('./routes/webhooks')).registerWebhookRoutes(api), { prefix: '/api' })
  await app.ready()

  type Hit = { path: string; raw: string; body: any } // eslint-disable-line @typescript-eslint/no-explicit-any
  const hits: Hit[] = []
  let hold: Promise<void> | null = null
  const server = createServer((req, res) => {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c) => (raw += c))
    req.on('end', async () => {
      hits.push({ path: req.url ?? '', raw, body: JSON.parse(raw) })
      if (hold) await hold
      res.writeHead(200).end('ok')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  afterEach(() => {
    hold = null
    hits.length = 0
    Object.assign(updateWindow, { quietMs: 60_000, maxMs: 5 * 60_000 })
  })
  after(async () => {
    await outbox.stopOutboxWorker()
    await app.close()
    await (await import('./collab')).destroyCollab()
    await closeDb()
    await new Promise<void>((r) => server.close(() => r()))
  })

  type U = Awaited<ReturnType<typeof H.makeUser>>
  type B = Record<string, unknown>
  const owner = await H.makeUser('Olivia')
  const owner2 = await H.makeUser('Omar')
  const member = await H.makeUser('Mina')
  const req = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, who: U = owner) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: who.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })

  const para = (id: string, text: string): B => ({ id, type: 'paragraph', content: [{ type: 'text', text, styles: {} }] })
  const head = (id: string, level: number, text: string): B => ({ id, type: 'heading', props: { level }, content: [{ type: 'text', text, styles: {} }] })
  /** Setup (h-setup) › Backups (h-backups); Usage (h-usage) */
  const doc = (o: Partial<Record<'setup' | 'setupTitle' | 'backups' | 'usage', string>> = {}): B[] => [
    head('h-setup', 1, o.setupTitle ?? 'Setup'),
    para('p1', o.setup ?? 'one'),
    head('h-backups', 2, 'Backups'),
    para('p2', o.backups ?? 'two'),
    head('h-usage', 1, 'Usage'),
    para('p3', o.usage ?? 'three'),
  ]

  async function makeWs() {
    const ws = await H.makeWorkspace(owner, [member], 'Target WS')
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: owner2.id, role: 'owner' })
    return ws
  }
  /** A page that has been there for a day, with its first body logged. */
  async function page(wsId: string, title: string, blocks: B[] = doc(), extra: Partial<typeof schema.pages.$inferInsert> = {}) {
    const p = await H.makeDocPage(wsId, owner.id, title, blocks as never, { createdAt: new Date(Date.now() - 86_400_000), ...extra })
    if (blocks.length) {
      await reindexPageChunks(p.id, blocks as never)
      await drainChangeLog()
    }
    return p.id
  }
  /** One edit of the whole body, logged like a save. */
  async function edit(pageId: string, blocks: B[], by: { userId: string; via: string | null } | null = { userId: owner.id, via: null }) {
    await db.update(schema.pageDocs).set({ state: blocksToStateBuffer(blocks as never) }).where(eq(schema.pageDocs.pageId, pageId))
    if (by) await withEditActor([pageId], by, () => reindexPageChunks(pageId, blocks as never))
    else await reindexPageChunks(pageId, blocks as never)
    await drainChangeLog()
  }
  async function hook(wsId: string, target: unknown, events: string[] = ['page_updated'], kind: 'generic' | 'slack' | 'discord' = 'generic') {
    const r = await req('POST', `/workspaces/${wsId}/webhooks`, { url: `${base}/${kind}`, events, kind, target })
    assert.equal(r.statusCode, 200, r.body)
    return r.json().webhook as { id: string; target: { pageId: string; title: string; heading: string | null; missing: string | null; subtree: boolean } | null }
  }
  const dto = async (wsId: string, id: string, who: U = owner) =>
    ((await req('GET', `/workspaces/${wsId}/webhooks`, undefined, who)).json().webhooks as { id: string; target: { title: string; heading: string | null; missing: string | null } }[]).find((h) => h.id === id)!.target
  const waiting = async (wsId: string) =>
    (await db.execute(sql`
      SELECT id::text AS id, dedupe_key AS key, state, last_error AS error, payload->'event'->>'pageId' AS "pageId",
             (extract(epoch from available_at - now()) * 1000)::float8 AS "dueMs", (extract(epoch from available_at - created_at) * 1000)::float8 AS "spanMs"
        FROM outbox WHERE topic = 'webhook' AND state = 'pending' AND workspace_id = ${wsId} ORDER BY id
    `)) as unknown as { id: string; key: string | null; state: string; pageId: string; dueMs: number; spanMs: number }[]
  /**
   * Send everything that waits, as if its time had come. Returns every hit since the last call: an event
   * without a delay goes out as soon as it is queued, so its hit may be here before this is called.
   */
  async function send(wsId: string): Promise<Hit[]> {
    await webhooks.flushWebhookEmits()
    await db.execute(sql`UPDATE outbox SET available_at = now() WHERE topic = 'webhook' AND state = 'pending' AND workspace_id = ${wsId}`)
    for (let i = 0; i < 300; i++) {
      await outbox.drainOutbox('webhook')
      if (webhooks._queueSize() === 0 && (await waiting(wsId)).length === 0) break
      await new Promise((r) => setTimeout(r, 20))
    }
    return hits.splice(0)
  }
  const names = (h: Hit) => h.body.sections.map((s: { heading: string; change: string }) => `${s.change} ${s.heading}`)

  it('a target must be a shared, live page of the workspace, and events must fit it', async () => {
    const ws = await makeWs()
    const other = await makeWs()
    const P = await page(ws.id, 'Plan')
    const bad = async (target: unknown, events: string[], why: string) => {
      const r = await req('POST', `/workspaces/${ws.id}/webhooks`, { url: `${base}/x`, events, kind: 'generic', target })
      assert.equal(r.statusCode, 400, `${why}: ${r.body}`)
    }
    await bad(undefined, ['page_updated'], 'page_updated without a target')
    await bad(null, ['comment', 'page_updated'], 'page_updated with target null')
    await bad({ pageId: P, blockId: 'h-setup' }, ['page_updated', 'comment'], 'a section with another event')
    await bad({ pageId: P, blockId: 'h-setup' }, ['comment'], 'a section without page_updated')
    await bad({ pageId: P, blockId: 'h-setup', subtree: true }, ['page_updated'], 'a section with subpages')
    await bad({ pageId: P, blockId: 'p1' }, ['page_updated'], 'a block that is no heading')
    await bad({ pageId: await page(other.id, 'Elsewhere') }, ['comment'], 'another workspace')
    await bad({ pageId: await page(ws.id, 'Mine', doc(), { scope: 'private' }) }, ['comment'], 'my private page')
    await bad({ pageId: await page(ws.id, 'Theirs', doc(), { scope: 'private', createdBy: owner2.id }) }, ['comment'], "someone else's private page")
    await bad({ pageId: await page(ws.id, 'Trash', doc(), { deletedAt: new Date() }) }, ['comment'], 'a page in the trash')
    await bad({ pageId: crypto.randomUUID() }, ['comment'], 'no such page')
    await bad({ pageId: 'x' }, ['comment'], 'no id')
    assert.equal((await req('POST', `/workspaces/${ws.id}/webhooks`, { url: `${base}/x`, events: ['page_updated'], kind: 'generic', target: { pageId: P } }, member)).statusCode, 403)

    const h = await hook(ws.id, { pageId: P, blockId: 'h-backups' })
    assert.deepEqual(h.target, { pageId: P, title: 'Plan', blockId: 'h-backups', heading: 'Backups', missing: null, subtree: false })
    // PATCH is checked against what the hook will be
    const patch = (body: unknown) => req('PATCH', `/webhooks/${h.id}`, body)
    assert.equal((await patch({ events: ['comment'] })).statusCode, 400)
    assert.equal((await patch({ target: null })).statusCode, 400, 'page_updated would be left without a target')
    assert.equal((await patch({ enabled: false })).statusCode, 200)
    const wide = await patch({ target: { pageId: P, subtree: true }, events: ['page_updated', 'comment'], enabled: true })
    assert.equal(wide.statusCode, 200, wide.body)
    assert.deepEqual(wide.json().webhook.target, { pageId: P, title: 'Plan', blockId: null, heading: null, missing: null, subtree: true })
    const none = await patch({ target: null, events: ['comment'] })
    assert.equal(none.json().webhook.target, null)
    const audit = (await db.execute(sql`
      SELECT before, after FROM workspace_audit_events WHERE workspace_id = ${ws.id} AND action = 'webhook.updated' ORDER BY created_at DESC, id DESC LIMIT 1
    `)) as unknown as { before: unknown; after: unknown }[]
    assert.deepEqual(audit[0], { before: { events: ['page_updated', 'comment'], target: { pageId: P, subtree: true, blockId: null } }, after: { events: ['comment'], target: null } })
  })

  it('changes are collected: a quiet minute, at most five; one signed delivery with names, no text', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Plan')
    await hook(ws.id, { pageId: P })
    await edit(P, doc({ setup: 'SECRET body text' }))
    let [w, ...more] = await waiting(ws.id)
    assert.equal(more.length, 0)
    assert.ok(w.dueMs > 50_000 && w.dueMs <= 60_000, `a minute from now: ${w.dueMs}`)

    // 30 s later: another section, by an agent. The same row waits a new minute.
    await db.execute(sql`UPDATE outbox SET available_at = available_at - interval '30 seconds', created_at = created_at - interval '30 seconds' WHERE id = ${w.id}`)
    await edit(P, doc({ setup: 'SECRET body text', usage: 'more' }), { userId: member.id, via: 'Claude' })
    let next = await waiting(ws.id)
    assert.deepEqual(next.map((x) => x.id), [w.id], 'one row per hook and page')
    assert.ok(next[0].dueMs > 50_000, `moved to a minute after the last change: ${next[0].dueMs}`)

    // Still editing 4.5 minutes in: the row is due five minutes after the first change.
    await db.execute(sql`UPDATE outbox SET created_at = now() - interval '270 seconds' WHERE id = ${w.id}`)
    await edit(P, doc({ setup: 'SECRET body text 2', usage: 'more' }))
    next = await waiting(ws.id)
    assert.ok(Math.abs(next[0].spanMs - 300_000) < 10, `capped: ${next[0].spanMs}`)

    const [hit, ...rest] = await send(ws.id)
    assert.equal(rest.length, 0)
    const b = hit.body
    assert.equal(b.type, 'page_updated')
    assert.deepEqual(b.page, { id: P, title: 'Plan', url: `https://notes.example.com/w/${ws.id}/p/${P}` })
    assert.deepEqual(names(hit), ['modified Setup', 'modified Usage'])
    assert.equal(b.sections[0].anchor, 'setup')
    assert.equal(b.sectionsTotal, 2)
    assert.equal(b.url, b.page.url, 'several sections: the page')
    assert.deepEqual(b.editors, [{ id: owner.id, name: 'Olivia', via: null }, { id: member.id, name: 'Mina', via: 'Claude' }])
    assert.deepEqual(b.actor, { id: owner.id, name: 'Olivia', via: null }, 'the last editor')
    assert.ok(!hit.raw.includes('SECRET'))
    assert.equal((await send(ws.id)).length, 0, 'sent once')

    // The finished row does not stand in the way of the next batch.
    await edit(P, doc({ setup: 'SECRET body text 3', usage: 'more' }))
    const [again] = await send(ws.id)
    assert.deepEqual(names(again), ['modified Setup'])
    assert.equal(again.body.url, `https://notes.example.com/w/${ws.id}/p/${P}#h=Setup&b=h-setup`, 'one section: its heading')
    assert.notEqual(again.body.id, b.id)
  })

  it('sends by itself when the page has been quiet, and during steady editing', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Clock')
    await hook(ws.id, { pageId: P })
    Object.assign(updateWindow, { quietMs: 1_500, maxMs: 60_000 })
    hits.length = 0
    await edit(P, doc({ usage: 'a' }))
    await edit(P, doc({ usage: 'b' }))
    for (let i = 0; i < 100 && hits.length === 0; i++) await new Promise((r) => setTimeout(r, 100))
    assert.equal(hits.length, 1)

    Object.assign(updateWindow, { quietMs: 60_000, maxMs: 1_500 })
    hits.length = 0
    await edit(P, doc({ usage: 'c' }))
    for (let i = 0; i < 100 && hits.length === 0; i++) await new Promise((r) => setTimeout(r, 100))
    assert.equal(hits.length, 1)
  })

  it('Slack and Discord get who, page and section names in one or two lines, escaped', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Plan <b> & *co*')
    await hook(ws.id, { pageId: P }, ['page_updated'], 'slack')
    await hook(ws.id, { pageId: P }, ['page_updated'], 'discord')
    await edit(P, doc({ setup: 'x', usage: 'y' }))
    let sent = await send(ws.id)
    const slack = sent.find((h) => h.path === '/slack')!.body.text as string
    const discord = sent.find((h) => h.path === '/discord')!.body.content as string
    const url = `https://notes.example.com/w/${ws.id}/p/${P}`
    assert.equal(slack, `Olivia updated "Plan &lt;b&gt; &amp; *co*"\n> Setup · Usage\n<${url}|Open in Inkling>`)
    assert.equal(discord, `Olivia updated "Plan <b\\> & \\*co\\*"\n> Setup · Usage\n<${url}>`)

    await edit(P, doc({ setup: 'x', usage: 'z' }))
    sent = await send(ws.id)
    assert.equal(sent.find((h) => h.path === '/slack')!.body.text, `Olivia updated "Usage" in "Plan &lt;b&gt; &amp; *co*"\n<${url}#h=Usage&amp;b=h-usage|Open in Inkling>`)
  })

  it('a section: itself and the headings under it, through a rename, until it is gone', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Guide')
    const h = await hook(ws.id, { pageId: P, blockId: 'h-setup' })
    await hook(ws.id, { pageId: P, blockId: 'h-setup' }, ['page_updated'], 'slack')
    await edit(P, doc({ usage: 'not mine' }))
    assert.equal((await waiting(ws.id)).length, 0, 'another section of the page')

    await edit(P, doc({ usage: 'not mine', backups: 'hourly' }))
    let sent = await send(ws.id)
    assert.deepEqual(names(sent.find((x) => x.path === '/generic')!), ['modified Backups'], 'a heading under it')
    assert.match(sent.find((x) => x.path === '/slack')!.body.text, /^Olivia updated "Setup" in "Guide"\n> Backups\n/)

    await edit(P, doc({ usage: 'not mine', backups: 'hourly', setupTitle: 'Install' }))
    sent = await send(ws.id)
    assert.deepEqual(names(sent.find((x) => x.path === '/generic')!), ['modified Install'], 'renaming it is a change; the heading under it did not change')
    assert.equal((await dto(ws.id, h.id)).heading, 'Install')
    await edit(P, doc({ usage: 'not mine', backups: 'hourly', setupTitle: 'Install', setup: 'after the rename' }))
    assert.equal((await send(ws.id)).length, 2, 'still followed')

    // The heading is deleted while a change waits: nothing goes out, and it does not widen to the page.
    await edit(P, doc({ usage: 'not mine', backups: 'daily', setupTitle: 'Install', setup: 'after the rename' }))
    const without = doc({ usage: 'other', backups: 'weekly' }).slice(2)
    await edit(P, without)
    assert.equal((await send(ws.id)).length, 0)
    await edit(P, [...without, para('p9', 'later')])
    assert.equal((await waiting(ws.id)).length, 0)
    const gone = await dto(ws.id, h.id)
    assert.deepEqual([gone.missing, gone.heading, gone.title], ['section', 'Install', 'Guide'])
    // the hook can still be switched off or pointed elsewhere
    assert.equal((await req('PATCH', `/webhooks/${h.id}`, { enabled: false })).statusCode, 200)
    assert.equal((await req('PATCH', `/webhooks/${h.id}`, { target: { pageId: P, blockId: 'h-usage' } })).json().webhook.target.missing, null)
  })

  it('subpages count by the tree at delivery; every subscribed event is narrowed', async () => {
    const ws = await makeWs()
    const root = await page(ws.id, 'Root')
    const mid = await page(ws.id, 'Mid', doc(), { parentId: root })
    const leaf = await page(ws.id, 'Leaf', doc(), { parentId: mid })
    const out = await page(ws.id, 'Outside')
    await hook(ws.id, { pageId: root, subtree: true }, ['page_updated', 'comment', 'page_created'])
    await edit(leaf, doc({ usage: 'x' }))
    await edit(out, doc({ usage: 'x' }))
    assert.deepEqual((await waiting(ws.id)).map((w) => w.pageId), [leaf])
    // moved out before the batch is sent: not in the target any more
    await db.update(schema.pages).set({ parentId: out }).where(eq(schema.pages.id, mid))
    assert.equal((await send(ws.id)).length, 0)
    // moved in: in the target from now on
    await db.update(schema.pages).set({ parentId: root }).where(eq(schema.pages.id, out))
    await edit(leaf, doc({ usage: 'y' }))
    assert.deepEqual((await send(ws.id)).map((h) => h.body.page.title), ['Leaf'])
    await db.update(schema.pages).set({ parentId: null }).where(eq(schema.pages.id, out))

    const comment = async (pageId: string) => {
      const [c] = await db.insert(schema.comments).values({ pageId, authorId: owner.id, blockId: 'x', threadId: crypto.randomUUID(), body: 'hi' }).returning()
      webhooks.emitWebhookEvent({ type: 'comment', workspaceId: ws.id, pageId, actorId: owner.id, commentId: c.id })
      await webhooks.flushWebhookEmits()
    }
    await comment(out)
    assert.equal((await waiting(ws.id)).length, 0, 'clearly outside: not even queued')
    await comment(root)
    const child = await page(ws.id, 'Child', [], { parentId: root })
    webhooks.emitWebhookEvent({ type: 'page_created', workspaceId: ws.id, pageId: child, actorId: owner.id })
    webhooks.emitWebhookEvent({ type: 'page_created', workspaceId: ws.id, pageId: out, actorId: owner.id })
    assert.deepEqual((await send(ws.id)).map((h) => `${h.body.type} ${h.body.page.title}`).sort(), ['comment Root', 'page_created Child'])

    // Without "include subpages" a child is outside.
    const only = await makeWs()
    const top = await page(only.id, 'Top')
    const sub = await page(only.id, 'Sub', doc(), { parentId: top })
    await hook(only.id, { pageId: top })
    await edit(sub, doc({ usage: 'x' }))
    assert.equal((await waiting(only.id)).length, 0)
  })

  it('a target that turned private, went to the trash or was purged sends nothing', async () => {
    const ws = await makeWs()
    const root = await page(ws.id, 'Payroll')
    const child = await page(ws.id, 'Child', doc(), { parentId: root })
    const h = await hook(ws.id, { pageId: root, subtree: true }, ['page_updated', 'comment'])
    await edit(root, doc({ usage: 'x' }))
    await edit(child, doc({ usage: 'x' }))
    assert.equal((await waiting(ws.id)).length, 2)
    await db.update(schema.pages).set({ scope: 'private', title: 'Payroll 2027' }).where(eq(schema.pages.id, root))
    assert.equal((await send(ws.id)).length, 0, 'neither the private page nor the shared one below it')
    await edit(root, doc({ usage: 'private words' }))
    assert.equal((await waiting(ws.id)).length, 0, 'private edits are not collected')
    assert.deepEqual([(await dto(ws.id, h.id)).missing, (await dto(ws.id, h.id)).title], ['page', 'Payroll 2027'], 'its author sees the title')
    assert.deepEqual([(await dto(ws.id, h.id, owner2)).missing, (await dto(ws.id, h.id, owner2)).title], ['page', ''], 'another owner does not')

    await db.update(schema.pages).set({ scope: 'shared', deletedAt: new Date() }).where(eq(schema.pages.id, root))
    await edit(child, doc({ usage: 'y' }))
    assert.equal((await send(ws.id)).length, 0)
    assert.equal((await dto(ws.id, h.id, owner2)).missing, 'page')
    await db.update(schema.pages).set({ deletedAt: null }).where(eq(schema.pages.id, root))
    await edit(child, doc({ usage: 'z' }))
    assert.equal((await send(ws.id)).length, 1, 'restored: flows again')

    await edit(child, doc({ usage: 'zz' }))
    await db.update(schema.pages).set({ parentId: null }).where(eq(schema.pages.id, child))
    await db.delete(schema.pages).where(eq(schema.pages.id, root))
    assert.equal((await db.select().from(schema.workspaceWebhooks).where(eq(schema.workspaceWebhooks.id, h.id))).length, 0, 'the hook goes with its page')
    assert.equal((await send(ws.id)).length, 0)
  })

  it('digests list the pages of the target only, and are not sent when none is left', async () => {
    const ws = await makeWs()
    const root = await page(ws.id, 'Root')
    const kid = await page(ws.id, 'Kid', doc(), { parentId: root })
    const out = await page(ws.id, 'Out')
    await hook(ws.id, { pageId: root, subtree: true }, ['review_due', 'agent_digest'])
    webhooks.emitWebhookEvent({ type: 'review_due', workspaceId: ws.id, pageId: out, pageIds: [out, kid, root] })
    webhooks.emitWebhookEvent({ type: 'agent_digest', workspaceId: ws.id, pageId: out, pageIds: [out] })
    const sent = await send(ws.id)
    assert.deepEqual(sent.map((h) => [h.body.type, h.body.pages.map((p: { title: string }) => p.title), h.body.total]), [['review_due', ['Kid', 'Root'], 2]])
  })

  it('a change that was taken back is not sent', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Undo')
    await hook(ws.id, { pageId: P })
    await edit(P, doc({ usage: 'typo' }))
    await edit(P, doc())
    assert.equal((await waiting(ws.id)).length, 1)
    assert.equal((await send(ws.id)).length, 0)
  })

  it('a change made while a batch is being sent goes into the next one; each is sent once', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Race')
    await hook(ws.id, { pageId: P })
    await edit(P, doc({ usage: 'a' }))
    let release!: () => void
    hold = new Promise((r) => (release = r))
    hits.length = 0
    await db.execute(sql`UPDATE outbox SET available_at = now() WHERE topic = 'webhook' AND state = 'pending' AND workspace_id = ${ws.id}`)
    await outbox.drainOutbox('webhook')
    for (let i = 0; i < 200 && hits.length === 0; i++) await new Promise((r) => setTimeout(r, 10))
    assert.equal(hits.length, 1, 'in flight')
    await edit(P, doc({ usage: 'a', setup: 'b' }))
    assert.equal((await waiting(ws.id)).length, 2, 'a second row while the first is out')
    const [first] = hits.splice(0)
    release()
    hold = null
    for (let i = 0; i < 200 && webhooks._queueSize() > 0; i++) await new Promise((r) => setTimeout(r, 10))
    const second = await send(ws.id)
    assert.deepEqual(names(first), ['modified Usage'])
    assert.deepEqual(second.map(names), [['modified Setup']])
  })

  it('survives a restart: the waiting batch is taken over, extended and sent once', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Restart')
    await hook(ws.id, { pageId: P })
    await edit(P, doc({ usage: 'a' }))
    // written by a process that is gone
    await db.execute(sql`UPDATE outbox SET origin = 'gone' WHERE topic = 'webhook' AND workspace_id = ${ws.id}`)
    await edit(P, doc({ usage: 'a', setup: 'b' }))
    assert.equal((await waiting(ws.id)).length, 1)
    await db.execute(sql`UPDATE outbox SET origin = 'gone', available_at = now() - interval '11 seconds' WHERE topic = 'webhook' AND workspace_id = ${ws.id}`)
    // two consumers at once, as two processes would
    await Promise.all([webhooks.runWebhookPass(), webhooks.runWebhookPass()])
    for (let i = 0; i < 200 && (webhooks._queueSize() > 0 || hits.length === 0); i++) await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(hits.splice(0).map(names), [['modified Usage', 'modified Setup']])

    // Died after leasing the row: the lease runs out and the same delivery goes out, not a merged one.
    await edit(P, doc({ usage: 'c', setup: 'b' }))
    await db.execute(sql`
      UPDATE outbox SET locked_until = now() - interval '1 second', attempts = attempts + 1, dedupe_key = NULL, available_at = now()
       WHERE topic = 'webhook' AND state = 'pending' AND workspace_id = ${ws.id}`)
    await edit(P, doc({ usage: 'c', setup: 'd' }))
    // Two deliveries in flight at once: they may arrive in either order (docs/WEBHOOKS.md, "no ordering").
    assert.deepEqual((await send(ws.id)).map(names).sort(), [['modified Setup'], ['modified Usage']])
  })

  it("a new page's first body is its creation, unless the page itself is the target", async () => {
    const ws = await makeWs()
    const root = await page(ws.id, 'Root')
    await hook(ws.id, { pageId: root, subtree: true }, ['page_updated', 'page_created'])
    const fresh = await page(ws.id, 'Fresh', doc(), { parentId: root, createdAt: new Date() })
    assert.equal((await waiting(ws.id)).length, 0, 'page_created reports it')
    await edit(fresh, doc({ usage: 'x' }))
    assert.equal((await waiting(ws.id)).length, 1, 'later edits are changes')
    await send(ws.id)
    // an empty page that is filled a day later
    const blank = await H.makeDocPage(ws.id, owner.id, 'Blank', [], { parentId: root, createdAt: new Date(Date.now() - 86_400_000) })
    await edit(blank.id, doc())
    assert.deepEqual((await send(ws.id)).map(names), [['added Setup', 'added Backups', 'added Usage']])
    // a hook made for a page that is still empty
    const mine = await H.makeDocPage(ws.id, owner.id, 'Mine', [])
    await hook(ws.id, { pageId: mine.id })
    await edit(mine.id, doc())
    assert.equal((await send(ws.id)).length, 1)
  })

  it('names everyone who typed; an unknown author is "Someone"', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Typing')
    await hook(ws.id, { pageId: P }, ['page_updated'], 'slack')
    await edit(P, doc({ usage: 'system' }), null)
    assert.match((await send(ws.id))[0].body.text, /^Someone updated "Usage" in "Typing"/)
    noteLiveEdit(P, owner.id)
    noteLiveEdit(P, member.id)
    await edit(P, doc({ usage: 'typed together' }), null)
    assert.match((await send(ws.id))[0].body.text, /^Olivia, Mina updated "Usage" in "Typing"/)
  })

  it('a batch waiting when the hook is pointed elsewhere is dropped', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'One')
    const Q = await page(ws.id, 'Two')
    const h = await hook(ws.id, { pageId: P, blockId: 'h-usage' })
    await edit(P, doc({ usage: 'x' }))
    assert.equal((await req('PATCH', `/webhooks/${h.id}`, { target: { pageId: P, blockId: 'h-setup' } })).statusCode, 200)
    assert.equal((await send(ws.id)).length, 0, 'the old section')
    await edit(P, doc({ usage: 'x', setup: 'x' }))
    assert.equal((await req('PATCH', `/webhooks/${h.id}`, { target: { pageId: Q } })).statusCode, 200)
    assert.equal((await send(ws.id)).length, 0, 'the old page')
  })

  it('hooks without a target are as before; an automation reaches a hook by name whatever its target', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Plain')
    const Q = await page(ws.id, 'Other')
    const plain = await hook(ws.id, undefined, ['comment'])
    assert.equal(plain.target, null)
    await edit(P, doc({ usage: 'x' }))
    assert.equal((await waiting(ws.id)).length, 0)
    // a stray subscription in the database does not turn into a feed of the whole workspace
    await db.update(schema.workspaceWebhooks).set({ events: ['comment', 'page_updated'] }).where(eq(schema.workspaceWebhooks.id, plain.id))
    webhooks.invalidateWebhookCache(ws.id)
    await edit(P, doc({ usage: 'y' }))
    assert.equal((await waiting(ws.id)).length, 0)

    const tied = await hook(ws.id, { pageId: P }, ['page_updated'])
    await outbox.enqueue(db, [
      { topic: 'webhook', workspaceId: ws.id, payload: { hookId: tied.id, event: { type: 'automation', workspaceId: ws.id, pageId: Q, actorId: owner.id, field: 'Rule', message: 'go' } } },
    ])
    assert.deepEqual((await send(ws.id)).map((h) => `${h.body.type} ${h.body.page.title}`), ['automation Other'])
  })

  it('open batches never fill the queue other events need', async () => {
    const ws = await makeWs()
    const P = await page(ws.id, 'Busy')
    const h = await hook(ws.id, { pageId: P })
    await db.execute(sql`
      INSERT INTO outbox (topic, origin, workspace_id, payload, available_at)
      SELECT 'webhook', 'gone', ${ws.id}::uuid, jsonb_build_object('hookId', ${h.id}::text, 'event', jsonb_build_object('type', 'page_updated')), now() + interval '1 hour'
        FROM generate_series(1, ${MAX_OPEN_BATCHES})`)
    await edit(P, doc({ usage: 'x' }))
    assert.equal((await waiting(ws.id)).length, MAX_OPEN_BATCHES)
    await db.execute(sql`DELETE FROM outbox WHERE workspace_id = ${ws.id} AND topic = 'webhook'`)
  })
})
