// The days after a shared workspace was deleted (docs/adr/2810-*): any owner can restore it, no owner can
// delete it for good, the other members are told, and it is seen by nobody: members, guests, AI
// connections, searches, public links, public forms, webhooks. A restore brings all of them back.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db workspaceGrace
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { DeletedWorkspaceDTO, WorkspaceDeletePreviewDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
const DAY = 86_400_000

describe('[db] the grace of a deleted shared workspace', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { reindexPageChunks } = await import('./context/chunkIndex')
  const { hashShareToken } = await import('./secretsAtRest')
  const { purgeExpiredWorkspaces } = await import('./workspaceDeletion')
  const { SHARED_PURGE_GRACE_DAYS, permanentDeleteFrom } = await import('./workspaceLive')
  const { setLimitsForTests } = await import('./limits')
  const { enqueueWebhookEvent, invalidateWebhookCache, runWebhookPass } = await import('./webhooks')
  const collab = await import('./collab')
  const { AppError } = await import('./errors')
  const Fastify = (await import('fastify')).default
  const app = await h.buildTestApp()
  // the pages a link opens, on their own server (buildTestApp has the signed-in routes)
  const pub = Fastify()
  pub.setErrorHandler((err, _req, reply) => reply.code(err instanceof AppError ? err.status : 500).send({ error: String(err) }))
  await pub.register(
    async (api) => (await import('./routes/public')).registerPublicRoutes(api),
    { prefix: '/api' },
  )
  await pub.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const call = (u: U | null, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: u ? { cookie: u.cookie } : {}, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const setDeleted = (id: string, daysAgo: number) =>
    db.update(schema.workspaces).set({ deletedAt: new Date(Date.now() - daysAgo * DAY) }).where(eq(schema.workspaces.id, id))
  const listed = async (u: U) => ((await call(u, 'GET', '/workspaces/deleted')).json() as { workspaces: DeletedWorkspaceDTO[] }).workspaces

  let O: U, P: U, M: U, G: U
  before(async () => {
    ;[O, P, M, G] = [await h.makeUser('Owner'), await h.makeUser('Partner'), await h.makeUser('Member'), await h.makeUser('Guest')]
  })
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await pub.close()
    await closeDb()
  })
  const shared = async () => {
    const ws = await h.makeWorkspace(O, [P, M])
    await db.execute(sql`UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ${ws.id} AND user_id = ${P.id}`)
    return ws
  }

  it('no owner deletes it for good before the grace is over; the list says from when', async () => {
    const ws = await shared()
    const purge = (u: U) => call(u, 'DELETE', `/workspaces/${ws.id}/permanent`, { name: ws.name })
    const preview = (await call(O, 'GET', `/workspaces/${ws.id}/delete-preview`)).json() as WorkspaceDeletePreviewDTO
    assert.equal(preview.graceDays, SHARED_PURGE_GRACE_DAYS)
    assert.equal((await call(O, 'DELETE', `/workspaces/${ws.id}`, { name: ws.name })).statusCode, 204)
    for (const u of [O, P]) {
      const r = await purge(u)
      assert.equal(r.statusCode, 409, r.body)
      assert.equal(r.json().error.code, 'WORKSPACE_GRACE')
      const w = (await listed(u)).find((x) => x.id === ws.id)!
      assert.equal(r.json().error.permanentFrom, w.permanentFrom)
      assert.ok(Math.abs(Date.parse(w.permanentFrom!) - Date.now() - SHARED_PURGE_GRACE_DAYS * DAY) < 60_000)
    }
    // no member or guest learns more than "you may not" / "there is no such workspace"
    assert.equal((await purge(M)).statusCode, 403)
    assert.equal((await purge(G)).statusCode, 404)
    assert.ok(!(await listed(M)).some((x) => x.id === ws.id))

    // the hourly clean-up does not touch it either, before or after the grace, until the restore window ends
    await setDeleted(ws.id, SHARED_PURGE_GRACE_DAYS + 1)
    await purgeExpiredWorkspaces(new Date(), () => {})
    assert.equal((await listed(P)).find((x) => x.id === ws.id)!.permanentFrom, null)
    assert.equal((await purge(P)).statusCode, 204)
    assert.equal((await purge(P)).statusCode, 404)
  })

  it('the other owner restores it; a restore and a purge in the same moment never lose it inside the grace', async () => {
    for (let i = 0; i < 5; i++) {
      const ws = await shared()
      assert.equal((await call(O, 'DELETE', `/workspaces/${ws.id}`, { name: ws.name })).statusCode, 204)
      const [gone, back] = await Promise.all([call(O, 'DELETE', `/workspaces/${ws.id}/permanent`, { name: ws.name }), call(P, 'POST', `/workspaces/${ws.id}/restore`)])
      assert.equal(back.statusCode, 200, back.body)
      assert.ok([404, 409].includes(gone.statusCode), gone.body)
    }
  })

  it('alone it goes at once, and a shorter restore window shortens the grace', async () => {
    const mine = await h.makeWorkspace(O)
    assert.equal((await call(O, 'GET', `/workspaces/${mine.id}/delete-preview`)).json().graceDays, 0)
    assert.equal((await call(O, 'DELETE', `/workspaces/${mine.id}`, { name: mine.name })).statusCode, 204)
    assert.equal((await listed(O)).find((x) => x.id === mine.id)!.permanentFrom, null)
    assert.equal((await call(O, 'DELETE', `/workspaces/${mine.id}/permanent`, { name: mine.name })).statusCode, 204)
    const undo = setLimitsForTests({ workspaceRestoreDays: 2 })
    try {
      const at = new Date()
      assert.equal(permanentDeleteFrom(at, 3)!.getTime(), at.getTime() + 2 * DAY)
      assert.equal(permanentDeleteFrom(new Date(Date.now() - 2 * DAY), 3), null)
    } finally {
      undo()
    }
  })

  it('members, guests, AI connections, searches, public links, forms and webhooks see nothing of it; a restore brings it back', async () => {
    const ws = await shared()
    const word = `zeppelin${randomUUID().slice(0, 6)}`
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: `the ${word} plan`, styles: {} }] }] as never
    const raw = `tok${randomUUID().replaceAll('-', '')}`
    const page = await h.makeDocPage(ws.id, O.id, `Title ${word}`, blocks, { shareToken: hashShareToken(raw) })
    await reindexPageChunks(page.id, blocks)
    await db.insert(schema.pageGrants).values({ pageId: page.id, userId: G.id, level: 'view' } as never)
    const coll = (await call(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Answers' })).json().page.id as string
    const view = (await call(O, 'POST', `/pages/${coll}/collection/views`, { name: 'Form', type: 'form', config: { form: { title: 'F', fields: [{ fieldId: 'title', required: true }] } } })).json().view.id as string
    const form = (await call(O, 'POST', `/collection-views/${view}/form-link`, {})).json().token as string
    assert.ok(form)
    const [hook] = await db.insert(schema.workspaceWebhooks).values({ workspaceId: ws.id, url: `https://hooks.slack.com/services/T1/B1/${word}`, kind: 'slack', events: ['page_created'], createdBy: O.id } as never).returning({ id: schema.workspaceWebhooks.id })
    invalidateWebhookCache(ws.id)
    const event = { type: 'page_created' as const, workspaceId: ws.id, pageId: page.id, actorId: O.id }
    const token = await h.mintToken(M)
    const mcp = await h.connectMcp(app, M, token)

    const seen = async () => {
      const out: Record<string, boolean> = {}
      const has = (s: string) => s.includes(word) || s.includes(ws.name) || s.includes(ws.id)
      out.memberList = has((await call(M, 'GET', '/workspaces')).body)
      out.memberPage = (await call(M, 'GET', `/pages/${page.id}/outline`)).statusCode === 200
      out.memberSearch = has((await call(M, 'GET', `/workspaces/${ws.id}/search?q=${word}`)).body)
      out.guestList = has((await call(G, 'GET', '/workspaces')).body)
      out.guestPage = has((await call(G, 'GET', `/workspaces/${ws.id}/pages`)).body)
      out.changes = has((await call(M, 'GET', '/changes')).body)
      // tools print the first eight characters of an id
      out.aiList = has((await mcp.tool('list_workspaces')).text)
      out.aiSearch = (await mcp.tool('search', { query: word })).text.includes(page.id.slice(0, 8))
      out.aiContext = (await mcp.tool('find_context', { query: word })).text.includes(page.id.slice(0, 8))
      out.aiRead = !(await mcp.tool('read_page', { pageId: page.id })).isError
      out.publicLink = (await pub.inject({ url: `/api/public/${raw}` })).statusCode === 200
      out.form = (await app.inject({ url: `/api/public/forms/${form}` })).statusCode === 200
      return out
    }
    const all = await seen()
    assert.deepEqual(Object.keys(all).filter((k) => !all[k] && k !== 'changes'), [], 'everything is reachable while it is live')
    assert.equal(await enqueueWebhookEvent(db, event), 1)
    assert.equal((await call(O, 'DELETE', `/workspaces/${ws.id}`, { name: ws.name })).statusCode, 204)
    const none = await seen()
    // an answer to the form, a delivery queued just before the deletion, an event after it
    assert.equal((await app.inject({ method: 'POST', url: `/api/public/forms/${form}`, payload: { values: { title: 'late' } } })).statusCode, 404)
    assert.equal(await enqueueWebhookEvent(db, event), 0)
    await db.execute(sql`UPDATE outbox SET available_at = now() WHERE topic = 'webhook' AND workspace_id = ${ws.id}`) // new pages wait a moment for their title
    for (let i = 0; i < 100; i++) {
      await runWebhookPass()
      const [d] = (await db.execute(sql`SELECT state, last_error AS error FROM outbox WHERE topic = 'webhook' AND workspace_id = ${ws.id}`)) as unknown as { state: string; error: string | null }[]
      if (d.state === 'pending') await new Promise((r) => setTimeout(r, 50))
      else {
        assert.deepEqual([d.state, d.error], ['done', 'skipped: hook gone or disabled'])
        break
      }
      assert.ok(i < 99, 'the queued delivery was settled')
    }
    assert.deepEqual(Object.keys(none).filter((k) => none[k]), [], 'nothing of it is reachable in the grace')
    // writes of a connection that still knows the page
    assert.equal((await mcp.tool('update_page', { pageId: page.id, markdown: 'x', mode: 'append' })).isError, true)
    // told: the other owner and the member, not the guest
    const told = async (u: U) => ((await call(u, 'GET', '/notifications')).json().notifications as { type: string; workspaceName: string }[]).some((n) => n.type === 'workspace_deleted' && n.workspaceName === ws.name)
    assert.deepEqual([await told(P), await told(M), await told(O), await told(G)], [true, true, false, false])
    assert.equal((await call(P, 'POST', `/workspaces/${ws.id}/restore`)).statusCode, 200)
    assert.deepEqual(await seen(), all)
    const [after] = await db.select({ enabled: schema.workspaceWebhooks.enabled, failures: schema.workspaceWebhooks.failureCount }).from(schema.workspaceWebhooks).where(eq(schema.workspaceWebhooks.id, hook.id))
    assert.deepEqual([after.enabled, after.failures], ['1', 0], 'the webhook is as it was')
    await mcp.close()
  })
})
