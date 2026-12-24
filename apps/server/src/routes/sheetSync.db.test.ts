// A-M13 (docs/adr/2618-*): the sheet is fetched for up to 20 s, and a column edited meanwhile was written
// over with the columns read before the fetch. The sheet here is a function that edits the database
// through the API while the sync waits for it.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { after, afterEach, describe, it } from 'node:test'
import type { CollectionField } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] sheet sync and edits made while the sheet is fetched', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq } = await import('drizzle-orm')
  const { runSheetSync, sheetSource } = await import('./sheetSync')
  const { destroyCollab } = await import('../collab')
  const app = await h.buildTestApp()
  const realFetch = sheetSource.fetchCsv

  afterEach(() => {
    sheetSource.fetchCsv = realFetch
  })
  after(async () => {
    await destroyCollab()
    await app.close()
    await closeDb()
  })

  async function setup() {
    const o = await h.makeUser('sheet-owner')
    const ws = await h.makeWorkspace(o)
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) => {
      const res = await app.inject({ method, url: `/api${url}`, headers: { cookie: o.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
      assert.ok(res.statusCode < 300, `${method} ${url}: ${res.statusCode} ${res.body}`)
      return res.json()
    }
    const id = (await call('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Stock' })).page.id as string
    const fields = async () =>
      (await db.select({ fields: schema.collections.fields }).from(schema.collections).where(eq(schema.collections.pageId, id)))[0].fields as CollectionField[]
    const rows = async () =>
      (await db.select({ title: schema.pages.title, props: schema.pages.props }).from(schema.pages).where(eq(schema.pages.parentId, id))) as { title: string; props: Record<string, unknown> }[]
    await call('PUT', `/pages/${id}/collection/fields`, { fields: [{ id: 'f_count', name: 'Count', type: 'number' }] })
    await db.insert(schema.collectionSheetSyncs).values({
      pageId: id,
      workspaceId: ws.id,
      url: 'https://docs.google.com/spreadsheets/d/e/test/pub?output=csv',
      keyColumn: 'Item',
      createdBy: o.id,
    })
    return { o, ws, id, call, fields, rows }
  }

  it('a column added and one renamed during the fetch are kept, next to the sheet\'s new column', async () => {
    const s = await setup()
    sheetSource.fetchCsv = async () => {
      await s.call('PUT', `/pages/${s.id}/collection/fields`, {
        fields: [
          { id: 'f_count', name: 'COUNT', type: 'number' },
          { id: 'f_owner', name: 'Owner', type: 'text' },
        ],
      })
      return 'Item,Count,Note\nApple,3,red\nPear,5,green\n'
    }
    assert.deepEqual(await runSheetSync(s.id), { inserted: 2, updated: 0, unchanged: 0 })
    const now = await s.fields()
    assert.deepEqual(now.map((f) => f.name), ['COUNT', 'Owner', 'Note'])
    assert.equal(now[0].id, 'f_count')
    assert.deepEqual((await s.rows()).map((r) => [r.title, r.props.f_count]).sort(), [['Apple', 3], ['Pear', 5]])
  })

  it('a column edited during a run without new rows is kept too', async () => {
    const s = await setup()
    sheetSource.fetchCsv = async () => 'Item,Count\nApple,3\n'
    await runSheetSync(s.id)
    sheetSource.fetchCsv = async () => {
      await s.call('PUT', `/pages/${s.id}/collection/fields`, {
        fields: [...(await s.fields()), { id: 'f_owner', name: 'Owner', type: 'text' }],
      })
      return 'Item,Count,Note\nApple,4,red\n'
    }
    assert.deepEqual(await runSheetSync(s.id), { inserted: 0, updated: 1, unchanged: 0 })
    assert.deepEqual((await s.fields()).map((f) => f.name), ['Count', 'Owner', 'Note'])
  })

  it('a row with the same key added during the fetch is updated, not added twice', async () => {
    const s = await setup()
    sheetSource.fetchCsv = async () => {
      await s.call('POST', '/pages', { workspaceId: s.ws.id, parentId: s.id, kind: 'doc', title: 'Apple' })
      return 'Item,Count\nApple,3\n'
    }
    assert.deepEqual(await runSheetSync(s.id), { inserted: 0, updated: 1, unchanged: 0 })
    assert.deepEqual((await s.rows()).map((r) => [r.title, r.props.f_count]), [['Apple', 3]])
  })
})
