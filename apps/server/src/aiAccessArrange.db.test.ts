import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

// Pins, title order and copies meet AI access (docs/adr/2764-*, 2911-*, 2913-*): what a connection may arrange
// in a list whose dividers set a level, and what a copy keeps.
const HAS_DB = !!process.env.DATABASE_URL
// The routes a connection got with set_page and create_page(copyOf). Without them only the browser parts run.
const OPEN = existsSync(path.join(import.meta.dirname, 'mcpTools/setPage.ts'))
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `/tmp/inkling-ai-arrange-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

describe('[db] AI access: arranging and copying', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const { rowIndexingIdle } = await import('./rowTemplates')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await rowIndexingIdle()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type Res = { statusCode: number; body: string; json: () => any }
  let kim: Awaited<ReturnType<typeof h.makeUser>>
  let ws: string
  let token: string
  const as = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: kim.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const api = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const ok = async (r: Promise<Res>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const page = async (title: string, parentId: string | null = null, more: object = {}) =>
    (await ok(as('POST', '/pages', { workspaceId: ws, title, ...(parentId ? { parentId } : {}), ...more }))).page.id as string
  const level = (id: string, body: object) => ok(as('PUT', `/pages/${id}/ai-access`, body))
  const rule = async (id: string) => (await ok(as('GET', `/pages/${id}/ai-access`))).access.effective.level as string
  /** a, [hidden line] h1, h2, [open line] o1 */
  const sectioned = async () => {
    const root = await page('Root')
    const m: Record<string, string> = {}
    for (const n of ['d', 'c', 'b', 'a']) m[n] = await page(n, root)
    // manual order as made
    await ok(as('PUT', `/pages/${m.c}/divider`, { on: true, label: 'closed' }))
    await level(m.c, { target: 'section', level: 'none' })
    await ok(as('PUT', `/pages/${m.a}/divider`, { on: true, label: 'open' }))
    await level(m.a, { target: 'section', level: null })
    if ((await rule(m.a)) !== 'edit') await level(m.a, { target: 'section', level: 'edit' })
    return { root, m }
  }

  before(async () => {
    kim = await h.makeUser('Kim')
    ws = (await h.makeWorkspace(kim, [])).id
    token = (await ok(as('POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret
  })

  it('a person who changes the order of a list: no page opens, and later pages stand in the section they are shown in', async () => {
    const { root, m } = await sectioned()
    assert.deepEqual([await rule(m.d), await rule(m.c), await rule(m.b), await rule(m.a)], ['edit', 'none', 'none', 'edit'])
    await ok(as('PUT', `/pages/${root}/child-sort`, { childSort: 'title' })) // a | b, c, … in title order: a(open line), b, c(hidden line), d
    assert.equal(await rule(m.d), 'none', 'below the hidden line now')
    assert.equal(await rule(m.b), 'none', 'what it had it keeps')
    assert.equal(await rule(await page('aa', root)), 'edit', 'between a and b: the open section')
    assert.equal(await rule(await page('zz', root)), 'none', 'after c: the hidden one')
    await ok(as('PUT', `/pages/${root}/child-sort`, { childSort: 'manual' }))
    assert.equal(await rule(m.c), 'none')
  })

  it('a connection does not pin, unpin or sort there; elsewhere it may', { skip: !OPEN }, async () => {
    const { root, m } = await sectioned()
    for (const r of [
      await api('PUT', `/pages/${root}/child-sort`, { childSort: 'title' }),
      await api('PUT', `/pages/${m.a}/pin`, { pinned: true }),
      await api('PATCH', `/pages/${m.a}`, { sortOrder: 1 }),
      await api('PATCH', `/pages/${m.a}`, { sortOrder: 9_000_000 }),
    ]) {
      assert.equal(r.statusCode, 403, r.body)
      assert.doesNotMatch(r.body, /closed|"c"|"b"/)
    }
    assert.equal(await rule(await page('later', root)), 'edit', 'the last section is still the open one')
    await ok(as('PUT', `/pages/${m.a}/pin`, { pinned: true }))
    assert.equal((await api('PUT', `/pages/${m.a}/pin`, { pinned: false })).statusCode, 403)
    // a page that is no divider moves inside the list as before
    assert.equal((await api('PUT', `/pages/${m.d}/pin`, { pinned: true })).statusCode, 200)
    const plain = await page('Plain')
    await page('x', plain)
    assert.equal((await api('PUT', `/pages/${plain}/child-sort`, { childSort: 'title' })).statusCode, 200)
  })

  it('a copy a connection makes: as limited as its original, visible to it, silent about hidden subpages', { skip: !OPEN }, async () => {
    const src = await page('Source')
    await level(await page('hidden below', src), { level: 'none' })
    const whole = await api('POST', `/pages/${src}/duplicate`, {})
    assert.equal(whole.json().error.code, 'AI_PARTIAL_TREE')
    const one = await ok(api('POST', `/pages/${src}/duplicate`, { subpages: false, title: 'Copy' }))
    assert.equal(one.pages.length, 1)
    assert.doesNotMatch(JSON.stringify(one), /hidden/)
    // the original's own limit comes along
    const ro = await page('Read only')
    await level(ro, { level: 'read' })
    const copied = await ok(api('POST', `/pages/${ro}/duplicate`, { subpages: false, parentId: null, scope: 'shared' }))
    assert.equal(await rule(copied.pages[0].id), 'read')
    // next to its original in a list that ends in a hidden section: the copy is one the connection sees
    const list = await page('List')
    const [first, last] = [await page('first', list), await page('last', list)]
    await ok(as('PUT', `/pages/${last}/divider`, { on: true, label: 'closed' }))
    await level(last, { target: 'section', level: 'none' })
    const near = await ok(api('POST', `/pages/${first}/duplicate`, { subpages: false }))
    assert.equal((await api('GET', `/pages/${near.pages[0].id}/outline`)).statusCode, 200)
    // where only adding is allowed
    const log = await page('Log')
    await level(log, { level: 'append', format: 'dated' })
    const into = await api('POST', `/pages/${first}/duplicate`, { subpages: false, parentId: log })
    assert.ok(into.statusCode === 400 || into.statusCode === 403, into.body)
  })

  it('a copy of a database keeps which row templates and rows are hidden from AI, and has no votes', async () => {
    const coll = await page('Db', null, { kind: 'collection', fields: [{ id: 'v', name: 'Votes', type: 'votes', votes: {} }] })
    const secret = (await ok(as('POST', `/pages/${coll}/collection/rows`, { title: 'zqxsecret' }))).row.id as string
    await ok(as('PUT', `/pages/${secret}/votes/v`, { voted: true, anonymous: false }))
    await level(secret, { level: 'none' })
    await ok(as('POST', `/pages/${coll}/collection/row-templates`, { name: 'zqx template', fromRowId: secret }))
    const copy = (await ok(as('POST', `/pages/${coll}/duplicate`, {}))).pages[0].id as string
    assert.deepEqual((await ok(api('GET', `/pages/${copy}/collection/row-templates`))).templates, [])
    assert.equal((await ok(as('GET', `/pages/${copy}/collection/row-templates`))).templates.length, 1)
    const rows = (await ok(as('GET', `/pages/${copy}/collection`))).rows as { id: string; props: { v: number } }[]
    assert.deepEqual([rows.length, rows[0].props.v, await rule(rows[0].id)], [1, 0, 'none'])
    assert.deepEqual((await ok(api('GET', `/pages/${copy}/collection`))).rows, [])
  })
})
