// [db] POST /pages/:id/duplicate: relations between copied databases lead into the copy (docs/adr/3116-*), the originals
// stay as they were, and who may see what is asked as before.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-copyrel-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
/* eslint-disable @typescript-eslint/no-explicit-any */

describe('[db] a copied database', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const apps = await (await import('./sweepKit')).sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  let ann: U
  let bob: U
  let ws: string
  const ok = async (u: U, method: string, url: string, payload?: unknown): Promise<any> => {
    const app = /\/(limit|roles)\b/.test(url) ? apps.more : apps.app
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, payload: payload as object })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : null
  }
  const page = async (u: U, title: string, extra: object = {}): Promise<string> => (await ok(u, 'POST', '/pages', { workspaceId: ws, kind: 'doc', title, ...extra })).page.id
  const coll = (title: string, parentId: string | null = null) => page(ann, title, { kind: 'collection', parentId })
  const setFields = (id: string, fields: object[]) => ok(ann, 'PUT', `/pages/${id}/collection/fields`, { fields })
  const read = (id: string, u = ann) => ok(u, 'GET', `/pages/${id}/collection`)
  const link = (row: string, field: string, to: string[]) => ok(ann, 'PATCH', `/pages/${row}/props`, { props: { [field]: to } })
  /** Everything stored of a database: its properties, views, and the rows with their cells. */
  const stored = async (id: string) =>
    JSON.stringify(
      await db.execute(sql`
        SELECT c.fields, (SELECT jsonb_agg(v.config ORDER BY v.id) FROM collection_views v WHERE v.page_id = c.page_id) AS views,
               (SELECT jsonb_agg(jsonb_build_array(p.id, p.title, p.props) ORDER BY p.id) FROM pages p WHERE p.parent_id = c.page_id) AS rows
          FROM collections c WHERE c.page_id = ${id}`),
    )
  /** title → titles linked in that cell, as the screen gets it */
  const links = async (id: string, field: string, u = ann) => {
    const r = await read(id, u)
    return Object.fromEntries(r.rows.map((x: any) => [x.title, (x.props[field] ?? []).map((l: string) => `${r.refs[l].title}@${r.refs[l].parentId}`)]))
  }
  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    ws = (await h.makeWorkspace(ann, [bob], 'Acme')).id
  })

  it('a relation to itself: sub-items, a two-way pair and a filter on a row', async () => {
    const tasks = await coll('Tasks')
    await setFields(tasks, [
      { id: 'parent', name: 'Parent item', type: 'relation', relation: { targetPageId: tasks, subItems: true } },
      { id: 'blocks', name: 'Blocks', type: 'relation', relation: { targetPageId: tasks, twoWay: true } },
    ])
    const back = (await read(tasks)).collection.fields.find((f: any) => f.id !== 'parent' && f.id !== 'blocks' && f.type === 'relation')
    const [a, b] = [await page(ann, 'A', { parentId: tasks }), await page(ann, 'B', { parentId: tasks })]
    await link(b, 'parent', [a])
    await link(a, 'blocks', [b])
    await ok(ann, 'POST', `/pages/${tasks}/collection/views`, { name: 'Under A', type: 'table', config: { filters: [{ fieldId: 'parent', op: 'contains', value: a }] } })
    const was = await stored(tasks)

    const copies = (await ok(ann, 'POST', `/pages/${tasks}/duplicate`, {})).pages as { id: string; title: string }[]
    const copy = copies[0].id
    const copyOf = (t: string) => copies.find((p) => p.title === t)!.id
    const fields = (await read(copy)).collection.fields as any[]
    assert.deepEqual(fields.filter((f) => f.type === 'relation').map((f) => f.relation.targetPageId), [copy, copy, copy])
    assert.equal(fields.find((f) => f.id === 'blocks').relation.pairFieldId, back.id)
    assert.equal(fields.find((f) => f.id === back.id).relation.pairFieldId, 'blocks')
    assert.deepEqual(await links(copy, 'parent'), { A: [], B: [`A@${copy}`] })
    assert.deepEqual(await links(copy, 'blocks'), { A: [`B@${copy}`], B: [] })
    assert.deepEqual(await links(copy, back.id), { A: [], B: [`A@${copy}`] })
    const views = (await read(copy)).collection.views as any[]
    assert.equal(views.find((v) => v.name === 'Under A').config.filters[0].value, copyOf('A'))
    assert.equal(await stored(tasks), was, 'the original is as it was')

    // the pair works inside the copy, and taking it apart there leaves the original's alone
    await link(copyOf('A'), 'blocks', [])
    assert.deepEqual(await links(copy, back.id), { A: [], B: [] })
    await setFields(copy, fields.filter((f) => f.id !== 'blocks'))
    assert.equal(await stored(tasks), was)

    // the database alone, without its rows
    const bare = (await ok(ann, 'POST', `/pages/${tasks}/duplicate`, { subpages: false })).pages[0].id
    assert.deepEqual((await read(bare)).collection.fields.filter((f: any) => f.type === 'relation').map((f: any) => f.relation.targetPageId), [bare, bare, bare])
    assert.equal(await stored(tasks), was)
  })

  it('databases of a copied folder follow each other; one outside stays the target, and its pair stays the original’s', async () => {
    const folder = await page(ann, 'Project', { kind: 'folder' })
    const tasks = await coll('Tasks', folder)
    const people = await coll('People', folder)
    const outside = await coll('Customers')
    await setFields(tasks, [
      { id: 'who', name: 'Who', type: 'relation', relation: { targetPageId: people, twoWay: true } },
      { id: 'cust', name: 'Customer', type: 'relation', relation: { targetPageId: outside, twoWay: true } },
      { id: 'n', name: 'Customers', type: 'rollup', rollup: { relationFieldId: 'who', targetFieldId: 'title', fn: 'count' } },
    ])
    const row = await page(ann, 'Call', { parentId: tasks })
    const kim = await page(ann, 'Kim', { parentId: people })
    const acme = await page(ann, 'Acme', { parentId: outside })
    await link(row, 'who', [kim])
    await link(row, 'cust', [acme])
    const was = [await stored(tasks), await stored(people), await stored(outside)]

    const copies = (await ok(ann, 'POST', `/pages/${folder}/duplicate`, {})).pages as { id: string; title: string; kind: string }[]
    const of = (t: string) => copies.find((p) => p.title === t)!.id
    assert.deepEqual(await links(of('Tasks'), 'who'), { Call: [`Kim@${of('People')}`] })
    assert.deepEqual(await links(of('Tasks'), 'cust'), { Call: [`Acme@${outside}`] })
    const fields = (await read(of('Tasks'))).collection.fields as any[]
    assert.deepEqual(fields.find((f) => f.id === 'cust').relation, { targetPageId: outside })
    assert.equal((await read(of('Tasks'))).rows[0].props.n, 1)
    const pair = fields.find((f) => f.id === 'who').relation.pairFieldId
    assert.deepEqual(await links(of('People'), pair), { Kim: [`Call@${of('Tasks')}`] })
    assert.deepEqual([await stored(tasks), await stored(people), await stored(outside)], was)

    // what is done in the copy does not reach the database outside, nor the original's pair
    await link(of('Call'), 'cust', [])
    await link(of('Call'), 'cust', [acme])
    await setFields(of('Tasks'), fields.filter((f) => f.id !== 'cust'))
    assert.deepEqual([await stored(tasks), await stored(people), await stored(outside)], was)
  })

  it('a row somebody may not see is refused as before, or limited in the copy as well; one in the trash is not named by the copy', async () => {
    const role = (await ok(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id
    const tasks = await coll('Plans')
    await setFields(tasks, [{ id: 'rel', name: 'Related', type: 'relation', relation: { targetPageId: tasks } }])
    const [open, secret] = [await page(ann, 'Open', { parentId: tasks }), await page(ann, 'Secret', { parentId: tasks })]
    await link(open, 'rel', [secret, open])
    await ok(ann, 'PUT', `/pages/${secret}/limit`, { roleIds: [role] })
    const was = await stored(tasks)

    const refused = await apps.app.inject({ method: 'POST', url: `/api/pages/${tasks}/duplicate`, headers: { cookie: bob.cookie }, payload: {} })
    assert.equal(refused.json().error.code, 'PARTIAL_TREE')

    // copied by someone who sees it, the copy is limited as well, and the link says nothing to the others
    const mine = (await ok(ann, 'POST', `/pages/${tasks}/duplicate`, {})).pages as { id: string; title: string }[]
    assert.deepEqual(await links(mine[0].id, 'rel'), { Open: [`Secret@${mine[0].id}`, `Open@${mine[0].id}`], Secret: [] })
    assert.deepEqual(await links(mine[0].id, 'rel', bob), { Open: [`Open@${mine[0].id}`] })
    assert.ok(!JSON.stringify(await read(mine[0].id, bob)).includes(mine.find((p) => p.title === 'Secret')!.id))
    assert.equal(await stored(tasks), was)

    await ok(ann, 'PUT', `/pages/${secret}/limit`, { roleIds: null })
    await ok(ann, 'DELETE', `/pages/${secret}`)
    const copy = (await ok(bob, 'POST', `/pages/${tasks}/duplicate`, {})).pages[0].id
    const kept = await stored(copy)
    assert.ok(!kept.includes(secret) && !kept.includes(open), kept)
    assert.deepEqual(await links(copy, 'rel', bob), { Open: [`Open@${copy}`] })
  })
})
