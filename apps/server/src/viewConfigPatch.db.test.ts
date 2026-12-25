// Two people change one view of a database at the same time (docs/adr/2722-*): PATCH /collection-views/:id
// with `configPatch`, only the settings that change. One widens a column while the other filters: both stay.
// A whole `config`, as older apps and API clients send it, replaces the settings as before.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { ViewConfig } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] two people change one view', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const alice = await h.makeUser('alice')
  const bob = await h.makeUser('bob')
  const ws = await h.makeWorkspace(alice, [bob])
  const req = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const table = async (config: ViewConfig = {}) => {
    const created = await req(alice, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Tasks' })
    const coll = created.json().page.id as string
    const view = (await req(alice, 'GET', `/pages/${coll}/collection?rows=0`)).json().collection.views[0].id as string
    assert.equal((await req(alice, 'PATCH', `/collection-views/${view}`, { config })).statusCode, 200)
    const stored = async (): Promise<ViewConfig> =>
      (await req(alice, 'GET', `/pages/${coll}/collection?rows=0`)).json().collection.views.find((v: { id: string }) => v.id === view).config
    return { coll, view, stored }
  }
  const patch = (u: U, view: string, configPatch: unknown, more: object = {}) => req(u, 'PATCH', `/collection-views/${view}`, { configPatch, ...more })
  const FILTERS = [{ fieldId: 'st', op: 'notEmpty' as const }]

  it('a column width and a filter set at the same moment both stay, ten times over', async () => {
    for (let i = 0; i < 10; i++) {
      const v = await table({ sorts: [{ fieldId: 'st', dir: 'asc' }] })
      const res = await Promise.all([patch(alice, v.view, { columnWidths: { st: 320 } }), patch(bob, v.view, { filters: FILTERS })])
      assert.deepEqual(res.map((r) => r.statusCode), [200, 200], res.map((r) => r.body).join())
      assert.deepEqual(await v.stored(), { sorts: [{ fieldId: 'st', dir: 'asc' }], columnWidths: { st: 320 }, filters: FILTERS })
    }
  })

  it('widths of different columns both stay; null takes a setting or one width away', async () => {
    const v = await table({ columnWidths: { st: 200 }, titleWidth: 400, hiddenFields: ['a'] })
    await patch(alice, v.view, { columnWidths: { nt: 300 } })
    const res = await patch(bob, v.view, { columnWidths: { du: 250, st: null }, titleWidth: null, hiddenFields: null })
    assert.equal(res.statusCode, 200, res.body)
    assert.deepEqual(await v.stored(), { columnWidths: { nt: 300, du: 250 } })
    assert.deepEqual(res.json().view.config, await v.stored(), 'the answer is what is stored')
    await patch(bob, v.view, { columnWidths: { nt: null, du: null } })
    assert.deepEqual(await v.stored(), {})
  })

  it('a setting is replaced as a whole and checked; a refused patch writes nothing', async () => {
    const v = await table({ sorts: [{ fieldId: 'st', dir: 'asc' }] })
    assert.equal((await patch(alice, v.view, { sorts: [{ fieldId: 'nt', dir: 'desc' }] }, { name: 'Renamed' })).statusCode, 200)
    for (const bad of [{ columnWidths: { st: 149 } }, { sorts: 'x' }, { zoom: 'year' }, { titleWidth: 100 }]) {
      assert.equal((await patch(alice, v.view, { ...bad, filters: FILTERS })).statusCode, 400, JSON.stringify(bad))
    }
    const wide = (from: number) => ({ columnWidths: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${from + i}`, 200])) })
    assert.equal((await patch(alice, v.view, wide(0))).statusCode, 200)
    assert.equal((await patch(alice, v.view, wide(150))).statusCode, 400, 'the limit counts what is stored')
    assert.equal((await req(alice, 'PATCH', `/collection-views/${v.view}`, { config: {}, configPatch: {} })).statusCode, 400)
    const now = await v.stored()
    assert.deepEqual(now.sorts, [{ fieldId: 'nt', dir: 'desc' }])
    assert.equal(now.filters, undefined)
  })

  it('a whole config replaces the settings as before: this is how a change was lost', async () => {
    const v = await table({ titleWidth: 300 })
    assert.equal((await req(alice, 'PATCH', `/collection-views/${v.view}`, { config: { titleWidth: 300, columnWidths: { st: 320 } } })).statusCode, 200)
    assert.equal((await req(bob, 'PATCH', `/collection-views/${v.view}`, { config: { titleWidth: 300, filters: FILTERS } })).statusCode, 200)
    assert.deepEqual(await v.stored(), { titleWidth: 300, filters: FILTERS })
  })

  it('someone outside, or behind an edit lock, changes nothing', async () => {
    const v = await table()
    const carol = await h.makeUser('carol')
    assert.equal((await patch(carol, v.view, { titleWidth: 300 })).statusCode, 404)
    assert.equal((await req(alice, 'PUT', `/pages/${v.coll}/lock`, { locked: true })).statusCode, 200)
    const locked = await patch(bob, v.view, { titleWidth: 300 })
    assert.equal(locked.statusCode, 403, locked.body)
    assert.deepEqual(await v.stored(), {})
  })
})
