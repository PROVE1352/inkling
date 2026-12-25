// What a bearer connection may reach besides the pages themselves (docs/adr/2765-*, 2766-*):
//   - where agent edits wait for a person (policy "auto" / "review"), an agent does not trash, restore,
//     move or rename what is there either, and may still add;
//   - no token reads another person's email; one limited to a page tree gets only the people in it;
//   - "agents can read handwriting" off counts for personal API tokens as for MCP connections.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-reach-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] reach of bearer connections: reviewed structure, people, handwriting', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { sql } = await import('drizzle-orm')
  const { DEFAULT_AUTO_ACCEPT_RULES } = await import('@inkling/shared')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  const asCookie = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const asToken = (token: string, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const pat = async (u: U, range: unknown = { kind: 'all' }) => {
    const r = await asCookie(u, 'POST', '/tokens', { name: 'reach', expiresInDays: 30, access: 'write', range })
    assert.equal(r.statusCode, 201, r.body)
    return (r.json() as { secret: string }).secret
  }
  const agent = async (u: U) => h.connectMcp(app, u, await h.mintToken(u), { user: { ...u, via: 'Agent' } })
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] })

  describe('a workspace that reviews agent edits', () => {
    let kim: U
    let ws: { id: string }
    before(async () => {
      kim = await h.makeUser('Kim')
      ws = await h.makeWorkspace(kim)
    })
    const setPolicy = async (level: string) => {
      const r = await asCookie(kim, 'PUT', `/workspaces/${ws.id}/agent-policy`, { level, rules: DEFAULT_AUTO_ACCEPT_RULES })
      assert.ok(r.statusCode < 300, r.body)
    }
    const row = async (id: string) =>
      ((await db.execute(sql`SELECT title, parent_id AS "parentId", deleted_at AS "deletedAt" FROM pages WHERE id = ${id}`)) as unknown as { title: string; parentId: string | null; deletedAt: unknown }[])[0]

    for (const level of ['review', 'auto']) {
      it(`${level}: trash, move and rename are refused with the reason, adding is not`, async () => {
        const home = await h.makeDocPage(ws.id, kim.id, `Home ${level}`, [para('x')])
        const plan = await h.makeDocPage(ws.id, kim.id, `Plan ${level}`, [para('x')])
        await setPolicy(level)
        const m = await agent(kim)
        for (const [name, args] of [
          ['trash_page', { pageId: plan.id }],
          ['move_page', { pageId: plan.id, parentId: home.id }],
          ['rename_page', { pageId: plan.id, title: 'Renamed' }],
        ] as [string, Record<string, unknown>][]) {
          const r = await m.tool(name, args)
          assert.equal(r.isError, true, `${name}: ${r.text}`)
          assert.match(r.text, /PAGE_LOCKED/, name)
          assert.match(r.text, /agent edit policy/, name)
        }
        const now = await row(plan.id)
        assert.deepEqual({ ...now }, { title: `Plan ${level}`, parentId: null, deletedAt: null })
        const made = await m.tool('create_page', { workspaceId: ws.id, parentId: home.id, title: 'New', markdown: 'text' })
        assert.equal(made.isError, false, made.text)
        await m.close()
        // the person is not held back
        assert.equal((await asCookie(kim, 'PATCH', `/pages/${plan.id}`, { title: 'By Kim' })).statusCode, 200)
        assert.equal((await asCookie(kim, 'DELETE', `/pages/${plan.id}`)).statusCode, 204)
        // nor does an agent take a page back out of the trash
        const m2 = await agent(kim)
        const back = await m2.tool('restore_page', { pageId: plan.id })
        assert.equal(back.isError, true, back.text)
        assert.ok((await row(plan.id)).deletedAt)
        await m2.close()
      })
    }

    it('direct: as before', async () => {
      const plan = await h.makeDocPage(ws.id, kim.id, 'Plan direct', [para('x')])
      await setPolicy('direct')
      const m = await agent(kim)
      assert.equal((await m.tool('rename_page', { pageId: plan.id, title: 'Renamed' })).isError, false)
      assert.equal((await m.tool('trash_page', { pageId: plan.id })).isError, false)
      await m.close()
    })
  })

  describe('people and handwriting', () => {
    let kim: U, lee: U, park: U
    let ws: { id: string }
    let root: { id: string }
    before(async () => {
      kim = await h.makeUser('Kim')
      lee = await h.makeUser('Lee Seen')
      park = await h.makeUser('Park Unseen')
      ws = await h.makeWorkspace(kim, [lee, park])
      root = await h.makeDocPage(ws.id, kim.id, 'Project', [para('x')])
      await h.makeDocPage(ws.id, lee.id, 'Inside, by Lee', [para('x')], { parentId: root.id })
      await h.makeDocPage(ws.id, park.id, 'Outside, by Park', [para('x')])
    })

    it('members: a token gets names without email; the web app is as before', async () => {
      const t = await pat(kim)
      const r = await asToken(t, 'GET', `/workspaces/${ws.id}/members`)
      assert.equal(r.statusCode, 200)
      assert.match(r.body, /Lee Seen/)
      assert.match(r.body, /Park Unseen/)
      for (const u of [lee, park]) assert.ok(!r.body.includes(u.email), 'an email reached a token')
      assert.ok((await asCookie(kim, 'GET', `/workspaces/${ws.id}/members`)).body.includes(lee.email))
    })

    it('members: a token limited to a page tree gets the people in it, and itself', async () => {
      const t = await pat(kim, { kind: 'subtree', pageId: root.id })
      const r = await asToken(t, 'GET', `/workspaces/${ws.id}/members`)
      assert.equal(r.statusCode, 200)
      assert.deepEqual((r.json() as { members: { name: string }[] }).members.map((m) => m.name).sort(), ['Kim', 'Lee Seen'])
    })

    it('people of other workspaces cannot be looked up with a token', async () => {
      const t = await pat(kim)
      const r = await asToken(t, 'GET', `/workspaces/${ws.id}/member-candidates?q=park`)
      assert.equal(r.statusCode, 403)
    })

    it('handwriting: off for agents is off for API tokens too, reading and saving', async () => {
      await db.insert(schema.pageInk).values({ pageId: root.id, strokes: [{ id: 's1', marker: 'stroke-marker' }] as never, updatedBy: kim.id })
      const t = await pat(kim)
      const read = await asToken(t, 'GET', `/pages/${root.id}/ink`)
      assert.equal(read.statusCode, 403)
      assert.equal(read.json().error.code, 'AGENT_INK_OFF')
      // the conflict answer of a save carries the strokes that are there
      const save = await asToken(t, 'PUT', `/pages/${root.id}/ink`, { strokes: [], expectedUpdatedAt: null })
      assert.equal(save.statusCode, 403)
      assert.ok(!save.body.includes('stroke-marker'))
      await db.execute(sql`UPDATE workspaces SET agent_ink_read = true WHERE id = ${ws.id}`)
      assert.equal((await asToken(t, 'GET', `/pages/${root.id}/ink`)).statusCode, 200)
    })
  })
})
