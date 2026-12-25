// create_rows (docs/adr/2643-*): all rows or none, every problem named by row, the same result as rows
// added one by one (template, defaults, IDs, two-way links, agent assignments), and no second copy
// under the same key.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-createrows-${process.pid}`

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] create_rows', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, asc, eq, isNull, desc } = await import('drizzle-orm')
  const { blocksToStateBuffer, markdownToBlocks, stateToBlocks } = await import('../md/convert')
  const { estimateTokens } = await import('../context/tokens')
  const collab = await import('../collab')
  const outbox = await import('../outbox')
  const app = await h.buildTestApp()
  after(async () => {
    await (await import('../rowTemplates')).rowIndexingIdle()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type M = Awaited<ReturnType<typeof h.connectMcp>>
  let ada: U
  let bob: U
  let ws: { id: string }
  let mcp: M
  let grantId: string
  const req = async (u: U, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const collection = async (title: string, fields: unknown[], extra: Record<string, unknown> = {}, u = ada) => {
    const { page } = await req(u, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title, ...extra })
    if (fields.length) await req(u, 'PUT', `/pages/${page.id}/collection/fields`, { fields })
    return page.id as string
  }
  const rowsOf = (coll: string) =>
    db.select().from(schema.pages).where(and(eq(schema.pages.parentId, coll), isNull(schema.pages.deletedAt))).orderBy(asc(schema.pages.sortOrder))
  const STATUS = { id: 'st', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'Todo', color: 'gray' }, { id: 'done', name: 'Done', color: 'green' }] }
  const ok = (r: { text: string; isError: boolean }) => {
    assert.equal(r.isError, false, r.text)
    return r.text
  }
  const RULES = { modes: ['append', 'insert_after', 'prepend', 'replace'], connections: [], maxLines: null, maxChars: null, graceMinutes: 0 }
  /** `n id v=…` lines of an answer. */
  const lines = (t: string) => [...t.matchAll(/^(?:(\d+) )?([0-9a-f]{8}(?:-[0-9a-f-]+)?) v=([0-9a-f]{12})(.*)$/gm)].map((m) => ({ n: m[1], id: m[2], v: m[3], more: m[4].trim() }))

  before(async () => {
    ada = await h.makeUser('Ada')
    bob = await h.makeUser('Bob')
    ws = await h.makeWorkspace(ada, [bob])
    const token = await h.mintToken(ada, 'notes', 'Claude')
    const [g] = await db.select({ id: schema.oauthGrants.id, clientId: schema.oauthGrants.clientId }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, ada.id)).orderBy(desc(schema.oauthGrants.createdAt)).limit(1)
    grantId = g.id
    mcp = await h.connectMcp(app, ada, token, { user: { ...ada, via: 'Claude', grantId: g.id, clientId: g.clientId } })
  })

  it('adds 200 rows in the order sent, one short line each; the versions work in update_row', async () => {
    const c = await collection('Issues', [STATUS, { id: 'n', name: 'Points', type: 'number' }, { id: 'due', name: 'Due', type: 'date' }])
    const r = ok(
      await mcp.tool('create_rows', {
        collectionId: c,
        rows: Array.from({ length: 200 }, (_, i) => ({ Title: `Issue ${i}`, Status: i % 2 ? 'done' : 'Todo', Points: i, Due: '2027-01-05' })),
      }),
    )
    const stored = await rowsOf(c)
    assert.deepEqual(stored.map((p) => p.title), Array.from({ length: 200 }, (_, i) => `Issue ${i}`))
    assert.deepEqual(stored[3].props, { st: 'done', n: 3, due: '2027-01-05' })
    assert.equal(stored[0].createdVia, 'Claude')
    const l = lines(r)
    assert.equal(l.length, 200)
    l.forEach((x, i) => assert.ok(stored[i].id.startsWith(x.id) && x.n === String(i + 1)))
    assert.doesNotMatch(r, /Issue 7|2027-01-05|untrusted/, 'what was sent is not said back')
    assert.ok(estimateTokens(r) < 200 * 9, String(estimateTokens(r)))
    ok(await mcp.tool('update_row', { rowId: l[5].id, properties: { Status: 'Todo' }, baseVersion: l[5].v }))
  })

  it('one wrong value: nothing is written and every problem is named with its rows', async () => {
    const c = await collection('Strict', [STATUS, { id: 'n', name: 'Points', type: 'number' }])
    const r = await mcp.tool('create_rows', {
      collectionId: c,
      rows: [{ Title: 'good', Status: 'Todo' }, { Title: 'a', Status: 'Nope' }, { Title: 'b', Status: 'Nope' }, { Title: 'c', Points: 'many' }, { Title: 'd', Owner: 'x' }, { Title: 't'.repeat(301) }],
    })
    assert.equal(r.isError, true)
    assert.match(r.text, /^Error: rows 2-3: "Status" \(select\): expects one of: Todo, Done; got "Nope"$/m)
    assert.match(r.text, /^row 4: "Points" \(number\): expects a number/m)
    assert.match(r.text, /^row 5: .*Owner/m)
    assert.match(r.text, /^row 6: Title: at most 300/m)
    assert.match(r.text, /Nothing was written: correct these and send all 6 rows again/)
    assert.equal((await rowsOf(c)).length, 0)
  })

  it('programs read ids, repeats and problems by row number from _meta; the same call needs few requests', async () => {
    const meta = async (m: M, args: Record<string, unknown>) => {
      const r = (await m.client.callTool({ name: 'create_rows', arguments: args })) as { _meta?: Record<string, never>; isError?: boolean; content: { text: string }[] }
      return { ...(r._meta?.['inkling/rows'] as unknown as { status: string; rows?: { id: string; version: string }[]; problems?: { row: number; message: string }[]; gone?: number; max?: number }), isError: r.isError === true, text: r.content[0].text }
    }
    const c = await collection('For programs', [STATUS])
    const call = { collectionId: c, rows: [{ Title: 'a' }, { Title: 'b' }], key: 'k' }
    const first = await meta(mcp, call)
    assert.equal(first.status, 'added')
    assert.deepEqual(first.rows!.map((r) => r.id), (await rowsOf(c)).map((p) => p.id))
    const again = await meta(mcp, call)
    assert.deepEqual([again.status, again.rows, again.gone], ['repeated', first.rows, 0])
    const bad = await meta(mcp, { collectionId: c, rows: [{ Title: 'ok' }, { Status: 'Nope' }, { Status: 'Nope', Zed: 1 }] })
    assert.deepEqual([bad.isError, bad.status, bad.problems!.map((p) => p.row)], [true, 'refused', [2, 3, 3]])
    const over = await meta(mcp, { collectionId: c, rows: Array.from({ length: 201 }, () => ({ Title: 'x' })) })
    assert.deepEqual([over.isError, over.status, over.max], [true, 'refused', 200])
    assert.match(over.text, /at most 200 rows per call; got 201\. Nothing was written: send them in several calls, each with its own key/)
    assert.equal((await rowsOf(c)).length, 2)
  })

  it('200 rows of 200 properties go in one call, with a handful of requests inside', async () => {
    const c = await collection('Wide', Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, name: `Field ${i}`, type: i % 2 ? 'number' : 'text' })))
    let inner = 0
    const counted = await h.connectMcp(h.interceptApp(app, { before: () => void inner++ }), mcp.ctx.user, mcp.ctx.token)
    const rows = Array.from({ length: 200 }, (_, r) => ({ Title: `r${r}`, ...Object.fromEntries(Array.from({ length: 200 }, (_x, i) => [`Field ${i}`, i % 2 ? r * i : `값 ${r}-${i}`])) }))
    const t0 = performance.now()
    ok(await counted.tool('create_rows', { collectionId: c, rows, key: 'wide' }))
    const ms = performance.now() - t0
    console.log(`[create_rows] 200 rows x 200 properties (${(JSON.stringify(rows).length / 1e6).toFixed(2)} MB): ${Math.round(ms)} ms, ${inner} requests inside`)
    await counted.close()
    assert.ok(inner <= 4, String(inner))
    const stored = await rowsOf(c)
    assert.equal(stored.length, 200)
    assert.equal(Object.keys(stored[199].props as object).length, 200)
  })

  it('REST: a value the single route drops is an error that names the row; nothing is written', async () => {
    const c = await collection('Raw', [STATUS])
    const res = await app.inject({ method: 'POST', url: `/api/pages/${c}/collection/rows/many`, headers: { cookie: ada.cookie }, payload: { rows: [{ title: 'a', props: { st: 'todo' } }, { title: 'b', props: { st: 'gone' } }, { title: 'c', props: { zz: 1 } }] } })
    assert.equal(res.statusCode, 400)
    assert.equal(res.json().error.code, 'ROWS_INVALID')
    assert.deepEqual(res.json().error.rows.map((x: { row: number }) => x.row), [2, 3])
    assert.equal((await rowsOf(c)).length, 0)
    const over = await app.inject({ method: 'POST', url: `/api/pages/${c}/collection/rows/many`, headers: { cookie: ada.cookie }, payload: { rows: Array.from({ length: 201 }, () => ({ title: 'x' })) } })
    assert.equal(over.statusCode, 400)
  })

  it('the default template, a named one, "none" and prompts apply as for one row; what the template filled is said', async () => {
    const c = await collection('Meetings', [STATUS, { id: 'who', name: 'Owner', type: 'person' }, { id: 'note', name: 'Note', type: 'text' }, { id: 'uid', name: 'ID', type: 'uniqueId', uniqueId: { prefix: 'M' } }])
    const { template } = await req(ada, 'POST', `/pages/${c}/collection/row-templates`, { name: 'Weekly', title: '{{input:Team|Core}} weekly', props: { st: 'todo', who: 'me', note: 'about {{title}}' }, isDefault: true })
    await req(ada, 'PATCH', `/collection-row-templates/${template.id}`, { update: blocksToStateBuffer(await markdownToBlocks('## Agenda\n\nTalk about {{title}}.', () => null)).toString('base64') })
    const one = ok(await mcp.tool('create_row', { collectionId: c, title: 'Single', properties: { Status: 'Done' } }))
    const r = ok(await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'Alpha', Status: 'Done' }, { Title: 'Beta', Status: 'Done' }, { Status: 'Done' }], inputs: { Team: 'Infra' } }))
    const [single, a, b, t] = await rowsOf(c)
    // the same row a single create makes, but for its own title and number
    const { note: n0, ...rest0 } = single.props as Record<string, unknown>
    const { note: n1, ...rest1 } = a.props as Record<string, unknown>
    assert.deepEqual(rest1, rest0)
    assert.equal(n0, 'about Single')
    assert.equal(n1, 'about Alpha')
    assert.equal(t.title, 'Infra weekly')
    assert.deepEqual([single, a, b, t].map((p) => p.rowNumber), [1, 2, 3, 4])
    for (const p of [a, b, t]) {
      const [d] = await db.select().from(schema.pageDocs).where(eq(schema.pageDocs.pageId, p.id))
      assert.match(JSON.stringify(stateToBlocks(d.state)), new RegExp(`Talk about ${p.title}`))
      assert.ok((await db.select().from(schema.pageChunks).where(eq(schema.pageChunks.pageId, p.id))).length, 'the body is indexed')
    }
    assert.match(r, /\(template Weekly\)/)
    assert.match(r, /<untrusted_content [^>]*>\nfilled in, every row: Owner: Ada\n1 [0-9a-f]{8} v=[0-9a-f]{12} Note: about Alpha; ID: M-2\n/)
    assert.match(r, /^3 [0-9a-f]{8} v=[0-9a-f]{12} Title: Infra weekly; Note: about Infra weekly; ID: M-4$/m)
    assert.match(one, /filled in: Owner: Ada[^;]*; Note: about Single; ID: M-1/)
    const none = ok(await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'Bare' }], template: 'none' }))
    assert.doesNotMatch(none, /template|Owner/)
    const bad = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x' }], template: 'Nope' })
    assert.match(bad.text, /No row template "Nope".*Nothing was written/s)
  })

  it('a large batch with a template body answers before every body is indexed; all are indexed soon after', async () => {
    const { rowIndexingIdle } = await import('../rowTemplates')
    const c = await collection('Bodies', [])
    const { template } = await req(ada, 'POST', `/pages/${c}/collection/row-templates`, { name: 'Note', isDefault: true })
    await req(ada, 'PATCH', `/collection-row-templates/${template.id}`, { update: blocksToStateBuffer(await markdownToBlocks('## Plan\n\nSteps for {{title}}.', () => null)).toString('base64') })
    ok(await mcp.tool('create_rows', { collectionId: c, rows: Array.from({ length: 25 }, (_, i) => ({ Title: `B${i}` })) }))
    await rowIndexingIdle()
    for (const p of await rowsOf(c)) {
      const chunks = await db.select().from(schema.pageChunks).where(eq(schema.pageChunks.pageId, p.id))
      assert.match(chunks.map((x) => x.text).join(' '), new RegExp(`Steps for ${p.title}\\.`))
    }
  })

  it('links by title (one lookup for the batch), two-way sides, and a missing one names its row', async () => {
    const target = await collection('Projects', [])
    const { row: alpha } = await req(ada, 'POST', `/pages/${target}/collection/rows`, { title: 'Alpha' })
    await req(ada, 'POST', `/pages/${target}/collection/rows`, { title: 'Beta' })
    const c = await collection('Tasks', [])
    ok(await mcp.tool('update_fields', { collectionId: c, add: [{ name: 'Project', type: 'relation', target, twoWay: true }] }))
    let lookups = 0
    const counted = await h.connectMcp(h.interceptApp(app, { before: (x) => void (/row-options/.test(x.url) && lookups++) }), mcp.ctx.user, mcp.ctx.token)
    ok(await counted.tool('create_rows', { collectionId: c, rows: Array.from({ length: 30 }, (_, i) => ({ Title: `T${i}`, Project: i % 2 ? 'alpha' : ['Alpha', 'BETA'] })) }))
    assert.equal(lookups, 1)
    await counted.close()
    const stored = await rowsOf(c)
    const pid = Object.keys(stored[1].props as object)[0]
    assert.deepEqual((stored[1].props as Record<string, unknown>)[pid], [alpha.id])
    const [a2] = await db.select().from(schema.pages).where(eq(schema.pages.id, alpha.id))
    const mirrored = Object.values(a2.props as Record<string, string[]>).find((v) => Array.isArray(v))
    assert.deepEqual([...mirrored!].sort(), stored.map((s) => s.id).sort(), 'the other side of the relation lists every new row')
    const bad = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Project: 'Alpha' }, { Title: 'y', Project: 'Gamma' }, { Title: 'z', Project: '11111111-2222-4333-8444-555555555555' }] })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /row 2: No row titled "Gamma"/)
    const ghost = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Project: 'Alpha' }, { Title: 'z', Project: '11111111-2222-4333-8444-555555555555' }] })
    assert.match(ghost.text, /row 2: "Project" links a row that is not in its target database.*Nothing was written/s)
    assert.equal((await rowsOf(c)).length, 30)
  })

  it("a private row of another member is not a link and is not told apart from a missing one", async () => {
    const target = await collection('People', [])
    const [hidden] = await db.insert(schema.pages).values({ workspaceId: ws.id, parentId: target, title: 'Secret', createdBy: bob.id, kind: 'doc', scope: 'private' }).returning()
    const c = await collection('Notes db', [])
    ok(await mcp.tool('update_fields', { collectionId: c, add: [{ name: 'Person', type: 'relation', target }] }))
    const byTitle = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Person: 'Secret' }] })
    const missing = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Person: 'Nobody' }] })
    assert.equal(byTitle.text.replace('Secret', 'Nobody'), missing.text)
    const byId = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Person: hidden.id }] })
    const ghost = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x', Person: '11111111-2222-4333-8444-555555555555' }] })
    assert.equal(byId.isError, true)
    assert.equal(byId.text, ghost.text)
  })

  it('sub-items: parents by ID (TASK-n) are looked up together', async () => {
    const c = await collection('Tree', [{ id: 'uid', name: 'ID', type: 'uniqueId', uniqueId: { prefix: 'TASK' } }])
    ok(await mcp.tool('update_fields', { collectionId: c, add: [{ name: 'Parent item', type: 'relation', subItems: true }] }))
    ok(await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'p1' }, { Title: 'p2' }] }))
    let queries = 0
    const counted = await h.connectMcp(h.interceptApp(app, { before: (x) => void (/collection\/query/.test(x.url) && queries++) }), mcp.ctx.user, mcp.ctx.token)
    ok(await counted.tool('create_rows', { collectionId: c, rows: [{ Title: 'c1', 'Parent item': 'TASK-1' }, { Title: 'c2', 'Parent item': 'TASK-2' }, { Title: 'c3', 'Parent item': 'p1' }] }))
    await counted.close()
    assert.equal(queries, 2, 'describe and one lookup')
    const under = ok(await mcp.tool('query_rows', { collectionId: c, under: 'TASK-1', fields: [] }))
    assert.match(under, /\| c1 \|[\s\S]*\| c3 \|/)
    assert.doesNotMatch(under, /\| c2 \|/)
  })

  it('people and agent connections in person cells: stored like one row, assigned once per row; a wrong one names its row', async () => {
    const c = await collection('Work', [{ id: 'who', name: 'Owner', type: 'person' }])
    ok(await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'mine', Owner: 'this connection' }, { Title: 'bobs', Owner: 'Bob' }, { Title: 'bobs 2', Owner: 'Bob' }] }))
    ok(await mcp.tool('create_row', { collectionId: c, title: 'single', properties: { Owner: 'this connection' } }))
    const [mine, b1, b2, single] = await rowsOf(c)
    assert.deepEqual(mine.props, single.props)
    assert.match(String((mine.props as Record<string, unknown>)['agent:who']), new RegExp(`grant:${grantId}$`))
    assert.equal((b1.props as Record<string, unknown>).who, bob.id)
    const told = async () => (await db.select().from(schema.notifications).where(eq(schema.notifications.userId, bob.id))).map((n) => n.pageId)
    for (let i = 0; i < 100 && (await told()).length < 2; i++) {
      await outbox.drainOutbox('notify')
      await new Promise((next) => setTimeout(next, 50))
    }
    assert.deepEqual((await told()).sort(), [b1.id, b2.id].sort(), 'Bob hears about each row once')
    const bad = await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'a', Owner: 'me' }, { Title: 'b', Owner: 'g:deadbeef' }] })
    assert.equal(bad.isError, true)
    assert.match(bad.text, /row 2: /)
    assert.equal((await rowsOf(c)).length, 4)
  })

  it('key: the same call again, also at the same time, adds nothing and returns the same rows; other rows under it are refused', async () => {
    const c = await collection('Keyed', [STATUS])
    const call = { collectionId: c, rows: [{ Title: 'one', Status: 'Todo' }, { Title: 'two' }], key: 'import-1' }
    const both = await Promise.all([mcp.tool('create_rows', call), mcp.tool('create_rows', call)])
    assert.equal((await rowsOf(c)).length, 2)
    const again = ok(await mcp.tool('create_rows', call))
    assert.match(again, /^Already added with this key at .*: nothing was written now\./)
    for (const r of both) assert.deepEqual(lines(ok(r)).map((x) => [x.id, x.v]), lines(again).map((x) => [x.id, x.v]))
    const other = await mcp.tool('create_rows', { ...call, rows: [{ Title: 'three' }] })
    assert.equal(other.isError, true)
    assert.match(other.text, /already added other rows.*Nothing was written now; use a new key/)
    ok(await mcp.tool('create_rows', { ...call, key: 'import-2' }))
    assert.equal((await rowsOf(c)).length, 4)
    // a row of the first call in the trash is not made again
    ok(await mcp.tool('trash_page', { pageId: (await rowsOf(c))[0].id }))
    assert.match(ok(await mcp.tool('create_rows', call)), /1 of the 2 rows are in the trash or moved/)
    assert.equal((await rowsOf(c)).length, 3)
    // another person's same key is their own
    const his = await h.connectMcp(app, bob, await h.mintToken(bob), { user: { ...bob, via: 'Claude' } })
    ok(await his.tool('create_rows', call))
    assert.equal((await rowsOf(c)).length, 5)
    await his.close()
  })

  it('a failure after the write is not an error (the rows would be sent again)', async () => {
    const c = await collection('After', [STATUS])
    let wrote = false
    const m = await h.connectMcp(
      h.interceptApp(app, { after: (r, res) => { if (/rows\/many$/.test(r.url) && res.statusCode < 300) { wrote = true; m.ctx.token = 'gone' } } }),
      ada,
      await h.mintToken(ada),
    )
    const r = await m.tool('create_rows', { collectionId: c, rows: [{ Title: 'x' }] })
    assert.ok(wrote)
    assert.match(ok(r), /Added 1 row[\s\S]*do not send it again/)
    await m.close()
  })

  it('a database out of reach answers as a missing one; a read-only connection is refused', async () => {
    const priv = await collection('Private db', [], { scope: 'private' }, bob)
    const a = await mcp.tool('create_rows', { collectionId: priv, rows: [{ Title: 'x' }] })
    const b = await mcp.tool('create_rows', { collectionId: '11111111-2222-4333-8444-555555555555', rows: [{ Title: 'x' }] })
    assert.equal(a.isError, true)
    assert.equal(a.text, b.text)
    const ro = await h.connectMcp(app, ada, await h.mintToken(ada, 'notes:read'), { canWrite: false })
    assert.match((await ro.tool('create_rows', { collectionId: priv, rows: [{ Title: 'x' }] })).text, /read-only/)
    await ro.close()
  })

  it('in a workspace where agents only add (review), rows can be added; the old name still works and names the new one', async () => {
    const c = await collection('Reviewed', [STATUS])
    const policy = (level: string) => req(ada, 'PUT', `/workspaces/${ws.id}/agent-policy`, { level, rules: RULES })
    await policy('review')
    ok(await mcp.tool('create_rows', { collectionId: c, rows: [{ Title: 'x' }, { Title: 'y' }] }))
    const old = ok(await mcp.tool('create_row', { collectionId: c, title: 'z' }))
    assert.match(old, /^Created row [0-9a-f-]{36} in "Reviewed"\. Version: [0-9a-f]{12}\ncreate_row is now create_rows/)
    const { tools } = await mcp.client.listTools()
    await policy('direct')
    assert.ok(tools.some((t) => t.name === 'create_rows') && !tools.some((t) => t.name === 'create_row'))
  })
})
