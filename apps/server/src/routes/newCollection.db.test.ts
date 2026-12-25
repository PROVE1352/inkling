// POST /pages with the first properties and views of a database (docs/adr/2670-*): one transaction with the
// page, the rules of PUT …/collection/fields, and without the arguments the answer of before.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

type Field = { id: string; name: string; type: string; options?: unknown[]; relation?: { targetPageId: string; twoWay?: boolean; pairFieldId?: string } }
type View = { name: string; type: string; config: Record<string, unknown>; sortOrder: number }

describe('[db] a new database with its own properties and views', { skip: !process.env.DATABASE_URL }, async () => {
  if (!process.env.DATABASE_URL) return
  const h = await import('../mcpTools/testHarness')
  const L = await import('../limits')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  after(async () => {
    await app.close()
    await closeDb()
    setTimeout(() => process.exit(0), 300).unref()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  let ada: U
  let bob: U
  let gus: U
  let ws: { id: string }
  const as = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const make = (u: U, body: Record<string, unknown>) => as(u, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', ...body })
  const definition = async (u: U, id: string) =>
    (await as(u, 'GET', `/pages/${id}/collection?rows=0`)).json().collection as { fields: Field[]; views: View[] }
  /** Rows of every table a half-made database could be left in. */
  const counts = async () => {
    const [r] = (await db.execute(sql`
      SELECT (SELECT count(*)::int FROM pages WHERE workspace_id = ${ws.id}) AS pages,
             (SELECT count(*)::int FROM collections c JOIN pages p ON p.id = c.page_id WHERE p.workspace_id = ${ws.id}) AS collections,
             (SELECT count(*)::int FROM collection_views v JOIN pages p ON p.id = v.page_id WHERE p.workspace_id = ${ws.id}) AS views`)) as unknown as Record<string, number>[]
    return { ...r }
  }
  const refused = async (u: U, body: Record<string, unknown>, status: number, what: string) => {
    const before = await counts()
    const r = await make(u, body)
    assert.equal(r.statusCode, status, `${what}: ${r.body}`)
    assert.deepEqual(await counts(), before, `${what}: nothing is left`)
    return r.json().error as { code: string; message: string }
  }

  const STATUS = { id: 'st', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'Todo', color: 'gray' }] }
  const DUE = { id: 'due', name: 'Due', type: 'date' }

  before(async () => {
    ada = await h.makeUser('Ada')
    bob = await h.makeUser('Bob')
    gus = await h.makeUser('Gus')
    ws = await h.makeWorkspace(ada, [bob])
  })

  it('without the arguments: the three default properties and one table view, as before', async () => {
    const r = await make(ada, { title: 'Plain' })
    assert.equal(r.statusCode, 200, r.body)
    assert.deepEqual(Object.keys(r.json()), ['page'])
    const d = await definition(ada, r.json().page.id)
    assert.deepEqual(d.fields.map((f) => [f.name, f.type, f.options?.length ?? 0]), [['Status', 'select', 3], ['Assignee', 'person', 0], ['Due', 'date', 0]])
    assert.deepEqual(d.views.map((v) => [v.name, v.type, v.config, v.sortOrder]), [['Table', 'table', {}, 1000]])
  })

  it('stores the given properties and the views in their order, under the parent asked for', async () => {
    const parent = (await as(ada, 'POST', '/pages', { workspaceId: ws.id, title: 'Home', scope: 'private' })).json().page.id
    const views = [
      { name: 'Table', type: 'table' },
      { name: 'Board', type: 'board', config: { groupByFieldId: 'st' } },
      { name: 'Calendar', type: 'calendar', config: { dateFieldId: 'due' } },
    ]
    const r = await make(ada, { title: 'Tasks', parentId: parent, fields: [STATUS, DUE], views })
    assert.equal(r.statusCode, 200, r.body)
    const { page } = r.json()
    assert.deepEqual([page.kind, page.title, page.parentId, page.scope], ['collection', 'Tasks', parent, 'private'])
    const d = await definition(ada, page.id)
    assert.deepEqual(d.fields, [STATUS, DUE])
    assert.deepEqual(d.views.map((v) => [v.name, v.type, v.config]), [['Table', 'table', {}], ['Board', 'board', { groupByFieldId: 'st' }], ['Calendar', 'calendar', { dateFieldId: 'due' }]])
  })

  it('one argument alone: the other keeps its default; no properties at all is allowed', async () => {
    const onlyFields = await definition(ada, (await make(ada, { fields: [] })).json().page.id)
    assert.deepEqual([onlyFields.fields, onlyFields.views.map((v) => v.type)], [[], ['table']])
    const onlyViews = await definition(ada, (await make(ada, { views: [{ name: 'L', type: 'list' }] })).json().page.id)
    assert.deepEqual([onlyViews.fields.length, onlyViews.views.map((v) => v.type)], [3, ['list']])
  })

  it('a definition the fields PUT would refuse is a 400 and leaves nothing', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['unknown type', { fields: [{ id: 'a', name: 'A', type: 'vote' }] }],
      ['no name', { fields: [{ id: 'a', name: ' ', type: 'text' }] }],
      ['not a list', { fields: { id: 'a', name: 'A', type: 'text' } }],
      ['same id twice', { fields: [STATUS, { ...DUE, id: 'st' }] }],
      ['51 options', { fields: [{ ...STATUS, options: Array.from({ length: 51 }, (_, i) => ({ id: `o${i}`, name: `${i}`, color: 'gray' })) }] }],
      ['two ID properties', { fields: [{ id: 'a', name: 'A', type: 'uniqueId' }, { id: 'b', name: 'B', type: 'uniqueId' }] }],
      ['formula of nothing', { fields: [{ id: 'a', name: 'A', type: 'formula', formula: { expression: 'prop("Gone")' } }] }],
      ['relation without a target', { fields: [{ id: 'a', name: 'A', type: 'relation' }] }],
      ['unknown view type', { views: [{ name: 'V', type: 'graph' }] }],
      ['no views', { views: [] }],
      ['21 views', { views: Array.from({ length: 21 }, () => ({ name: 'V', type: 'table' })) }],
      ['a document with properties', { kind: 'doc', fields: [DUE] }],
      ['a document with views', { kind: undefined, views: [{ name: 'V', type: 'table' }] }],
    ]
    for (const [what, body] of cases) await refused(ada, body, 400, what)
    assert.equal((await refused(ada, { fields: [STATUS, { ...DUE, id: 'st' }] }, 400, 'ids')).message, 'Duplicate field IDs')
  })

  it('a relation: another member\'s private database reads like a missing one; two-way adds the partner property', async () => {
    const hidden = (await make(bob, { title: 'Secret plans', scope: 'private' })).json().page.id
    const rel = (targetPageId: string, twoWay = false) => ({ fields: [{ id: 'r', name: 'Project', type: 'relation', relation: { targetPageId, twoWay } }] })
    const a = await refused(ada, rel(hidden), 400, 'hidden target')
    const b = await refused(ada, rel('00000000-0000-4000-8000-000000000000'), 400, 'missing target')
    assert.deepEqual(a, b)

    const target = (await make(bob, { title: 'Projects', fields: [] })).json().page.id
    const made = await make(ada, { title: 'Tasks', ...rel(target, true) })
    assert.equal(made.statusCode, 200, made.body)
    const id = made.json().page.id
    const [mine] = (await definition(ada, id)).fields
    const [theirs] = (await definition(ada, target)).fields
    assert.deepEqual([theirs.name, theirs.relation], ['Tasks', { targetPageId: id, twoWay: true, pairFieldId: 'r' }])
    assert.equal(mine.relation?.pairFieldId, theirs.id)

    // the partner property is a write to the other database: its lock holds here too
    assert.equal((await as(ada, 'PUT', `/pages/${target}/lock`, { locked: true, editorIds: [] })).statusCode, 200)
    const carl = await h.makeUser('Carl')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws.id}, ${carl.id}, 'member')`)
    await refused(carl, rel(target, true), 403, 'two-way into a locked database')
    assert.equal((await definition(ada, target)).fields.length, 1)
    assert.equal((await make(carl, { title: 'One way', ...rel(target) })).statusCode, 200, 'one way writes nothing there')
  })

  it('who may create where is unchanged: locked parent, stranger, hidden parent, guest', async () => {
    const mine = { fields: [DUE], views: [{ name: 'T', type: 'table' }] }
    const locked = (await as(bob, 'POST', '/pages', { workspaceId: ws.id, kind: 'folder', title: 'Locked' })).json().page.id
    assert.equal((await as(ada, 'PUT', `/pages/${locked}/lock`, { locked: true, editorIds: [] })).statusCode, 200)
    const dora = await h.makeUser('Dora')
    await refused(dora, mine, 403, 'not a member')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws.id}, ${dora.id}, 'member')`)
    await refused(dora, { ...mine, parentId: locked }, 403, 'locked parent')
    const priv = (await as(bob, 'POST', '/pages', { workspaceId: ws.id, title: 'Bob only', scope: 'private' })).json().page.id
    await refused(ada, { ...mine, parentId: priv }, 400, 'hidden parent')

    // a guest with edit makes a database under the shared page as before, but does not define properties
    const shared = (await as(ada, 'POST', '/pages', { workspaceId: ws.id, title: 'For Gus' })).json().page.id
    await db.insert(schema.pageGrants).values({ pageId: shared, userId: gus.id, level: 'edit', createdBy: ada.id })
    assert.equal((await make(gus, { parentId: shared })).statusCode, 200)
    assert.equal((await refused(gus, { ...mine, parentId: shared }, 403, 'guest')).code, 'GUEST_OUTSIDE')
    assert.equal((await refused(gus, { views: mine.views, parentId: shared }, 403, 'guest views')).code, 'GUEST_OUTSIDE')
  })

  it('the page limit and the storage limit hold, and the definition counts as storage at once', async () => {
    const n = (await counts()).pages
    let restore = L.setLimitsForTests({ pagesPerWorkspace: n })
    try {
      assert.equal((await refused(ada, { fields: [DUE] }, 403, 'page limit')).code, 'LIMIT_PAGES')
    } finally {
      restore()
    }
    restore = L.setLimitsForTests({ workspaceStorageMb: 1 })
    try {
      const used = async () => Number(((await db.execute(sql`SELECT storage_bytes AS b FROM workspaces WHERE id = ${ws.id}`)) as unknown as { b: string }[])[0].b)
      const before = await used()
      const fields = Array.from({ length: 100 }, (_, i) => ({ id: `f${i}`, name: `Property ${i}`, type: 'text' }))
      assert.equal((await make(ada, { fields })).statusCode, 200)
      assert.ok((await used()) - before >= JSON.stringify(fields).length, 'the properties are counted')
      await db.execute(sql`INSERT INTO files (workspace_id, created_by, name, mime, size) VALUES (${ws.id}, ${ada.id}, 'big.bin', 'application/octet-stream', ${2 * 1024 * 1024})`)
      const S = await import('../quota/storage')
      assert.equal((await S.recountWorkspaceStorage(ws.id)).over, true)
      assert.equal((await refused(ada, { fields: [DUE] }, 413, 'full workspace')).code, 'LIMIT_STORAGE')
    } finally {
      restore()
    }
  })
})
