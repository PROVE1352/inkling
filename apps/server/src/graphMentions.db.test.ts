// Title mentions of the graph view (docs/adr/2631-*, 2633-*): a page a viewer cannot see is in no line and
// changes none; ranges, guests, waiting workspaces and the trash included. Then the index behind them,
// and a mention made a link.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] title mentions of the graph', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { and, eq } = await import('drizzle-orm')
  const collab = await import('./collab')
  const { createApiToken } = await import('./apiTokens')
  const { mentionIndexStats } = await import('./mentionIndex')
  const app = await h.buildTestApp()
  const closers: (() => Promise<void>)[] = []
  after(async () => {
    for (const c of closers) await c()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Mcp = Awaited<ReturnType<typeof h.connectMcp>>
  const agent = async (u: U, token?: string): Promise<Mcp> => {
    const m = await h.connectMcp(app, u, token ?? (await h.mintToken(u)))
    closers.push(m.close)
    return m
  }
  const get = (u: U, url: string) => app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: u.cookie } })
  const send = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'POST', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload === undefined ? {} : { payload: payload as object }) })
  const page = async (m: Mcp, args: Record<string, unknown>): Promise<string> => {
    const r = await m.tool('create_page', args)
    assert.equal(r.isError, false, r.text)
    return (JSON.parse(r.text) as { id: string }).id
  }

  const alice = await h.makeUser('alice')
  const bob = await h.makeUser('bob')
  const A = await agent(alice)

  // "Observatory plan" links and names a hidden page of alice, and names "Copper Lantern"
  const ws = await h.makeWorkspace(alice, [bob])
  const w = { workspaceId: ws.id }
  const secret = await page(A, { ...w, title: 'Quiet Harbor', markdown: 'The passphrase is under the third brick, not in the Copper Lantern.', private: true })
  const plan = await page(A, {
    ...w,
    title: 'Observatory plan',
    markdown: 'Dome motor supplier contact: [[Quiet Harbor]].\n\n## Lenses\nMirror cleaning schedule is kept in Copper Lantern.\n\n## Doors\nNight guard phone list: Quiet Harbor.',
  })
  const lantern = await page(A, { ...w, title: 'Copper Lantern', markdown: 'Every second Tuesday, with distilled water only.' })
  type Line = { source: string; target: string }
  const lines = async (u: U, id: string) => ((await get(u, `/workspaces/${id}/graph/mentions`)).json() as { edges: Line[] }).edges
  const sorted = (xs: Line[]) => [...xs].sort((a, b) => (a.source < b.source ? -1 : 1))

  describe('private pages', () => {
    it('a line is there when both ends are visible', async () => {
      assert.deepEqual(await lines(bob, ws.id), [{ source: plan, target: lantern }])
      assert.deepEqual(await lines(alice, ws.id), sorted([{ source: plan, target: lantern }, { source: secret, target: lantern }]), 'a pair that is linked is not also a mention')
      assert.ok(!(await get(bob, `/workspaces/${ws.id}/graph/mentions`)).body.includes(secret))
    })

    it('a private page with the same title does not take a mention away from others', async () => {
      const twin = await page(A, { ...w, title: 'Copper Lantern', markdown: 'mine', private: true })
      assert.equal((await lines(bob, ws.id)).length, 1, 'bob sees one page of that name')
      assert.equal((await lines(alice, ws.id)).length, 0, 'alice sees two: nothing says which one is meant')
      await send(alice, 'DELETE', `/pages/${twin}`)
      assert.equal((await lines(alice, ws.id)).length, 2)
    })

    it('a page made private is gone at once', async () => {
      await db.update(schema.pages).set({ scope: 'private', updatedAt: new Date() }).where(eq(schema.pages.id, lantern))
      assert.deepEqual(await lines(bob, ws.id), [])
      await db.update(schema.pages).set({ scope: 'shared', updatedAt: new Date() }).where(eq(schema.pages.id, lantern))
      assert.equal((await lines(bob, ws.id)).length, 1)
    })
  })

  it('a parent, a child and a trashed page', async () => {
    const t = await h.makeWorkspace(alice)
    const wt = { workspaceId: t.id }
    const bridge = await page(A, { ...wt, title: 'Rope bridge', markdown: 'Below it lies the Far island.' })
    await page(A, { ...wt, title: 'Far island', parentId: bridge, markdown: 'The Rope bridge ends here.' })
    const shore = await page(A, { ...wt, title: 'Near shore', markdown: 'First the Rope bridge.' })
    assert.deepEqual(await lines(alice, t.id), [{ source: shore, target: bridge }], 'parent and child are connected already')
    await A.tool('trash_page', { pageId: shore })
    assert.deepEqual(await lines(alice, t.id), [])
  })

  it('rows of a database are at neither end', async () => {
    const d = await h.makeWorkspace(alice)
    const wd = { workspaceId: d.id }
    const made = async (tool: string, args: Record<string, unknown>) => {
      const r = await A.tool(tool, args)
      assert.equal(r.isError, false, r.text)
      return /[0-9a-f]{8}-[0-9a-f-]{27}/.exec(r.text)![0]
    }
    const projects = await made('create_collection', { ...wd, title: 'Projects', fields: [{ name: 'State', type: 'text' }] })
    const row = await made('create_row', { collectionId: projects, title: 'Boathouse' })
    const tide = await page(A, { ...wd, title: 'Tide table', markdown: 'High at noon, says the Boathouse.' })
    assert.equal((await send(alice, 'POST', `/pages/${row}/content`, { mode: 'append', markdown: 'See the Tide table.' })).statusCode, 200)
    const plain = await page(A, { ...wd, title: 'Winch manual', markdown: 'See the Tide table.' })
    assert.deepEqual(await lines(alice, d.id), [{ source: plain, target: tide }])
  })

  it('a connection limited to one subtree sees lines inside it only', async () => {
    const r = await h.makeWorkspace(alice)
    const wr = { workspaceId: r.id }
    const root = await page(A, { ...wr, title: 'Garden club', markdown: 'Everything of the club.' })
    const outside = await page(A, { ...wr, title: 'Iron Orchard', markdown: 'Back to Pebble Nine.' })
    const seeds = await page(A, { ...wr, title: 'Seed swap', parentId: root, markdown: 'Ladder rental: Iron Orchard. Soil test results are in Pebble Nine.' })
    const pebble = await page(A, { ...wr, title: 'Pebble Nine', parentId: root, markdown: 'Slightly acid.' })
    assert.equal((await lines(alice, r.id)).length, 3)
    const t = await createApiToken(alice.id, { name: 'club', expiresInDays: null, access: 'read', range: { kind: 'subtree', pageId: root } as never })
    const res = await app.inject({ method: 'GET', url: `/api/workspaces/${r.id}/graph/mentions`, headers: { authorization: `Bearer ${t.secret}` } })
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(res.json(), { edges: [{ source: seeds, target: pebble }] })
    assert.ok(!res.body.includes(outside))
  })

  it('guests and outsiders are refused; a workspace waiting to be included is closed to agents', async () => {
    const guest = await h.makeUser('guest')
    const outsider = await h.makeUser('outsider')
    await db.insert(schema.pageGrants).values({ pageId: plan, workspaceId: ws.id, userId: guest.id, level: 'view', createdBy: alice.id } as never)
    const url = `/workspaces/${ws.id}/graph/mentions`
    for (const u of [guest, outsider]) {
      const r = await get(u, url)
      assert.ok([403, 404].includes(r.statusCode), `${u.name} ${r.statusCode}`)
      assert.ok(!r.body.includes(plan) && !r.body.includes(lantern))
    }
    const mine = and(eq(schema.workspaceMembers.workspaceId, ws.id), eq(schema.workspaceMembers.userId, bob.id))
    await db.update(schema.workspaceMembers).set({ agentsPending: true }).where(mine)
    const waiting = await app.inject({ method: 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${await h.mintToken(bob)}` } })
    assert.ok([401, 403, 404].includes(waiting.statusCode), `${waiting.statusCode}`)
    assert.ok(!waiting.body.includes(plan) && !waiting.body.includes(lantern))
    assert.equal((await get(bob, url)).statusCode, 200, 'the person sees their workspace')
    await db.update(schema.workspaceMembers).set({ agentsPending: false }).where(mine)
  })

  it('an edit of one page reads one text again; a new title is looked up, not every text', async () => {
    const m = await h.makeWorkspace(alice)
    const wm = { workspaceId: m.id }
    for (let k = 0; k < 6; k++) await page(A, { ...wm, title: `Filler sheet ${'abcdef'[k]}x`, markdown: `Text ${k}` })
    const talk = await page(A, { ...wm, title: 'Talk outline', markdown: 'Open with the Marble Kettle story, 대리석주전자에서 시작.' })
    const edges = () => lines(alice, m.id)
    assert.deepEqual(await edges(), [])
    const before = mentionIndexStats.texts
    const kettle = await page(A, { ...wm, title: 'Marble Kettle', markdown: 'It whistled.' })
    assert.deepEqual(await edges(), [{ source: talk, target: kettle }])
    assert.ok(mentionIndexStats.texts - before <= 2, `${mentionIndexStats.texts - before} texts read`)
    await A.tool('rename_page', { pageId: kettle, title: '대리석주전자' })
    assert.deepEqual(await edges(), [{ source: talk, target: kettle }], 'by its Korean name with a particle')
    await A.tool('rename_page', { pageId: kettle, title: '2026-12-24' })
    assert.deepEqual(await edges(), [])
  })

  describe('a mention made a link', () => {
    it('sets the link on the words that are there; the page leaves the unlinked list', async () => {
      const l = await h.makeWorkspace(alice, [bob])
      const wl = { workspaceId: l.id }
      const target = await page(A, { ...wl, title: 'Velvet Compass', markdown: 'north' })
      const src = await page(A, { ...wl, title: 'Trip', markdown: 'Code `Velvet Compass` first.\n\nPack the **velvet compass** and rope.' })
      assert.deepEqual(await lines(bob, l.id), [{ source: src, target }])
      const unlinked = async () => ((await get(bob, `/pages/${target}/unlinked`)).json() as { pages: { id: string }[] }).pages.map((p) => p.id)
      assert.deepEqual(await unlinked(), [src])
      const r = await send(bob, 'POST', `/pages/${target}/unlinked/${src}/link`)
      assert.equal(r.statusCode, 200, r.body)
      assert.deepEqual(await unlinked(), [])
      const md = (await A.tool('read_page', { pageId: src })).text
      assert.match(md, /Code `Velvet Compass` first\./)
      assert.match(md, /Pack the .*velvet compass.* and rope\./)
      assert.deepEqual(await lines(bob, l.id), [], 'the dotted line is a link now')
      assert.equal((await send(bob, 'POST', `/pages/${target}/unlinked/${src}/link`)).statusCode, 409, 'nothing left to link')
    })

    it('follows the source page: its lock, its privacy; not for agents', async () => {
      const l = await h.makeWorkspace(alice, [bob])
      const wl = { workspaceId: l.id }
      const target = await page(A, { ...wl, title: 'Birch Ladder', markdown: 'tall' })
      const locked = await page(A, { ...wl, title: 'Locked', markdown: 'The birch ladder.' })
      const hidden = await page(A, { ...wl, title: 'Mine', markdown: 'The birch ladder.', private: true })
      const lock = await send(alice, 'PUT', `/pages/${locked}/lock`, { locked: true })
      assert.equal(lock.statusCode, 200, lock.body)
      assert.equal((await send(bob, 'POST', `/pages/${target}/unlinked/${locked}/link`)).statusCode, 403)
      assert.equal((await send(bob, 'POST', `/pages/${target}/unlinked/${hidden}/link`)).statusCode, 404)
      const { secret: token } = await createApiToken(alice.id, { name: 'script', expiresInDays: null, access: 'write', range: { kind: 'all' } as never })
      const byAgent = await app.inject({ method: 'POST', url: `/api/pages/${target}/unlinked/${locked}/link`, headers: { authorization: `Bearer ${token}` } })
      assert.equal(byAgent.statusCode, 403)
    })
  })
})
