// Sidebar dividers (docs/adr/2598-*): a line above a page's row, with an optional label. Who may
// switch it, what the page list carries, and what it does not touch (copies, the change feed,
// versions, the search index, list_pages).
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/sidebarDividers.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-dividers-${process.pid}`

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { PageMetaDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] sidebar dividers', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const collab = await import('./collab')
  const { bumpAcl } = await import('./aclVersion')
  const { createApiToken } = await import('./apiTokens')
  const { renderPageList } = await import('./mcp')
  const { eq, sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const asCookie = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const asToken = (token: string, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) })

  let owner: U, member: U, viewer: U, guest: U, outsider: U
  let ws: { id: string }
  const create = async (u: U, title: string, extra: Record<string, unknown> = {}) => {
    const r = await asCookie(u, 'POST', '/api/pages', { workspaceId: ws.id, title, ...extra })
    assert.equal(r.statusCode, 200, r.body)
    return (r.json() as { page: PageMetaDTO }).page
  }
  const tree = async (u: U) => {
    const r = await asCookie(u, 'GET', `/api/workspaces/${ws.id}/pages`)
    assert.equal(r.statusCode, 200, r.body)
    return (r.json() as { pages: PageMetaDTO[] }).pages
  }
  const divider = (u: U, id: string, body: unknown) => asCookie(u, 'PUT', `/api/pages/${id}/divider`, body)
  const row = async (id: string) => {
    const [r] = await db
      .select({ on: schema.pages.dividerBefore, label: schema.pages.dividerLabel, updatedAt: schema.pages.updatedAt })
      .from(schema.pages)
      .where(eq(schema.pages.id, id))
    return r
  }

  before(async () => {
    owner = await h.makeUser('Owner')
    member = await h.makeUser('Member')
    viewer = await h.makeUser('Viewer')
    guest = await h.makeUser('Guest')
    outsider = await h.makeUser('Outsider')
    ws = await h.makeWorkspace(owner, [member, viewer])
  })

  it('on with a label, a plain line, rename, off: stored on the page, carried by the page list to every member', async () => {
    const a = await create(owner, '00 Summary')
    const b = await create(owner, '05 Results')
    const before = await row(b.id)
    // a label is trimmed
    let r = await divider(member, b.id, { on: true, label: '  Results  ' })
    assert.equal(r.statusCode, 200, r.body)
    let page = (r.json() as { page: PageMetaDTO }).page
    assert.equal(page.dividerBefore, true)
    assert.equal(page.dividerLabel, 'Results')
    assert.deepEqual(await row(b.id).then((x) => [x.on, x.label]), [true, 'Results'])
    assert.deepEqual((await row(b.id)).updatedAt, before.updatedAt, 'a divider is not an edit of the page (docs/adr/2782-*)')
    // every member's page list carries it; pages without one carry nothing
    for (const u of [owner, member, viewer]) {
      const pages = await tree(u)
      const got = pages.find((p) => p.id === b.id)!
      assert.equal(got.dividerBefore, true)
      assert.equal(got.dividerLabel, 'Results')
      const plain = pages.find((p) => p.id === a.id)!
      assert.equal('dividerBefore' in plain, false)
      assert.equal('dividerLabel' in plain, false)
    }
    // an empty or blank label is a plain line (null), as is a missing one
    for (const body of [{ on: true, label: '' }, { on: true, label: '   ' }, { on: true }, { on: true, label: null }]) {
      r = await divider(owner, b.id, body)
      assert.equal(r.statusCode, 200, r.body)
      page = (r.json() as { page: PageMetaDTO }).page
      assert.equal(page.dividerBefore, true)
      assert.equal('dividerLabel' in page, false, JSON.stringify(body))
      assert.equal((await row(b.id)).label, null)
    }
    // rename
    r = await divider(owner, b.id, { on: true, label: '실험 결과' })
    assert.equal((r.json() as { page: PageMetaDTO }).page.dividerLabel, '실험 결과')
    // off clears the label too, even when one is sent
    r = await divider(owner, b.id, { on: false, label: 'ignored' })
    assert.equal(r.statusCode, 200, r.body)
    page = (r.json() as { page: PageMetaDTO }).page
    assert.equal('dividerBefore' in page, false)
    assert.deepEqual(await row(b.id).then((x) => [x.on, x.label]), [false, null])
    // the first sibling may carry one too (its label heads the group)
    assert.equal((await divider(owner, a.id, { on: true, label: 'Start' })).statusCode, 200)
  })

  it('a label longer than 40 characters (after trimming) is refused, not cut; 40 is fine', async () => {
    const p = await create(owner, 'Long label')
    const forty = '가'.repeat(40)
    const ok = await divider(owner, p.id, { on: true, label: `  ${forty}  ` })
    assert.equal(ok.statusCode, 200, ok.body)
    assert.equal((ok.json() as { page: PageMetaDTO }).page.dividerLabel, forty)
    // characters, not UTF-16 units: 40 emoji are 80 units and still fine
    const emoji = '📌'.repeat(40)
    assert.equal((await divider(owner, p.id, { on: true, label: emoji })).statusCode, 200)
    const tooLong = await divider(owner, p.id, { on: true, label: 'x'.repeat(41) })
    assert.equal(tooLong.statusCode, 400, tooLong.body)
    assert.equal((await row(p.id)).label, emoji, 'the refused write changed nothing')
    // shape: on is required, unknown keys refused
    assert.equal((await divider(owner, p.id, { label: 'x' })).statusCode, 400)
    assert.equal((await divider(owner, p.id, { on: true, color: 'red' })).statusCode, 400)
  })

  it('refused for people who may only view the page, guests, outsiders and tokens', async () => {
    const p = await create(owner, 'Read only here')
    // a member whose level on this page is view (page_grants, docs/adr/1251-*)
    await db.transaction(async (tx) => {
      await bumpAcl(tx, ws.id)
      await tx.insert(schema.pageGrants).values({ pageId: p.id, userId: viewer.id, level: 'view', createdBy: owner.id })
    })
    const v = await divider(viewer, p.id, { on: true, label: 'No' })
    assert.equal(v.statusCode, 403, v.body)
    // a member on a locked page (only the owner and owners/admins edit, docs/adr/0970-*)
    const locked = await create(owner, 'Locked')
    assert.equal((await asCookie(owner, 'PUT', `/api/pages/${locked.id}/lock`, { locked: true })).statusCode, 200)
    assert.equal((await divider(member, locked.id, { on: true })).statusCode, 403)
    // a guest with edit access to a page does not arrange the workspace's tree
    const shared = await create(owner, 'Shared with a guest')
    await db.insert(schema.pageGrants).values({ pageId: shared.id, userId: guest.id, level: 'edit', createdBy: owner.id })
    assert.equal((await divider(guest, shared.id, { on: true })).statusCode, 403)
    assert.equal((await divider(outsider, p.id, { on: true })).statusCode, 404)
    // an API token draws dividers since 0.29 (docs/adr/2764-*), with its person's rights; an MCP token is not for REST
    const api = (await createApiToken(owner.id, { name: 'script', expiresInDays: null, access: 'write', range: { kind: 'all' } })).secret
    const viewerApi = (await createApiToken(viewer.id, { name: 'script', expiresInDays: null, access: 'write', range: { kind: 'all' } })).secret
    assert.equal((await asToken(viewerApi, 'PUT', `/api/pages/${p.id}/divider`, { on: true })).statusCode, 403)
    const oauth = await h.mintToken(owner)
    assert.equal((await asToken(oauth, 'PUT', `/api/pages/${p.id}/divider`, { on: true })).statusCode, 401)
    // nothing was written by any of them
    for (const id of [p.id, locked.id, shared.id]) assert.deepEqual(await row(id).then((x) => [x.on, x.label]), [false, null])
    // the owner may, and so may the owner's token
    assert.equal((await asToken(api, 'PUT', `/api/pages/${p.id}/divider`, { on: true })).statusCode, 200)
    assert.equal((await divider(owner, p.id, { on: true })).statusCode, 200)
  })

  it('follows the page when it moves; a duplicate does not copy it', async () => {
    const folder = await create(owner, 'Folder', { kind: 'folder' })
    const p = await create(owner, 'Moves', { parentId: folder.id })
    const child = await create(owner, 'Child of moves', { parentId: p.id })
    assert.equal((await divider(owner, p.id, { on: true, label: 'Group' })).statusCode, 200)
    assert.equal((await divider(owner, child.id, { on: true })).statusCode, 200)
    const moved = await asCookie(owner, 'PATCH', `/api/pages/${p.id}`, { parentId: null })
    assert.equal(moved.statusCode, 200, moved.body)
    const after = (await tree(owner)).find((x) => x.id === p.id)!
    assert.equal(after.parentId, null)
    assert.equal(after.dividerLabel, 'Group')
    const dup = await asCookie(owner, 'POST', `/api/pages/${p.id}/duplicate`)
    assert.equal(dup.statusCode, 200, dup.body)
    const dupPages = (dup.json() as { pages: PageMetaDTO[] }).pages
    assert.equal(dupPages.length, 2, 'the copy and its child')
    for (const c of dupPages) assert.equal('dividerBefore' in c, false)
    const copies = await Promise.all(dupPages.map((c) => row(c.id)))
    for (const c of copies) assert.deepEqual([c.on, c.label], [false, null])
    // the original keeps its own
    assert.deepEqual(await row(child.id).then((x) => [x.on, x.label]), [true, null])
  })

  it('is not a body change: no page_changes row, no version, no search-index write', async () => {
    const p = await h.makeDocPage(ws.id, owner.id, 'Body stays', [{ type: 'paragraph', content: 'hello' }] as never)
    await db.insert(schema.pageTexts).values({ pageId: p.id, text: 'hello' })
    const count = async () => {
      const [c] = (await db.execute(sql`
        SELECT (SELECT count(*) FROM page_changes WHERE page_id = ${p.id})::int AS changes,
               (SELECT count(*) FROM page_snapshots WHERE page_id = ${p.id})::int AS versions,
               (SELECT updated_at FROM page_texts WHERE page_id = ${p.id}) AS indexed
      `)) as unknown as { changes: number; versions: number; indexed: Date }[]
      return c
    }
    const before = await count()
    assert.equal((await divider(owner, p.id, { on: true, label: 'A' })).statusCode, 200)
    assert.equal((await divider(owner, p.id, { on: true, label: 'B' })).statusCode, 200)
    assert.equal((await divider(owner, p.id, { on: false })).statusCode, 200)
    const afterAll = await count()
    assert.equal(afterAll.changes, before.changes)
    assert.equal(afterAll.versions, before.versions)
    assert.equal(new Date(afterAll.indexed).getTime(), new Date(before.indexed).getTime())
  })

  it('list_pages prints the same with or without dividers (they are for people)', async () => {
    const w2 = await h.makeWorkspace(owner, [])
    const mk = async (title: string) => {
      const r = await asCookie(owner, 'POST', '/api/pages', { workspaceId: w2.id, title })
      assert.equal(r.statusCode, 200, r.body)
      return (r.json() as { page: PageMetaDTO }).page
    }
    await mk('00 Summary')
    const b = await mk('05 Results')
    await mk('11 Graphs')
    const list = async () =>
      ((await asCookie(owner, 'GET', `/api/workspaces/${w2.id}/pages`)).json() as { pages: PageMetaDTO[] }).pages
    const plain = await list()
    const outs = (pages: PageMetaDTO[]) => (['json', 'lines', 'compact'] as const).map((format) => renderPageList(pages, { format }))
    const without = outs(plain)
    assert.equal((await divider(owner, b.id, { on: true, label: 'Results' })).statusCode, 200)
    const withDivider = await list()
    assert.equal(withDivider.find((p) => p.id === b.id)?.dividerLabel, 'Results')
    assert.deepEqual(outs(withDivider), without)
  })
})
