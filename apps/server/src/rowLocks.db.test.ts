// How writes lock page rows (docs/adr/2824-*): in id order, all of them before the first is written, and without keeping out
// what only points at a page.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/rowLocks.db.test.ts
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] locks on page rows', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const { default: postgres } = await import('postgres')
  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const app = await h.buildTestApp()
  const outside = postgres(process.env.DATABASE_URL!, { max: 2 })
  after(async () => {
    await outside.end()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  let ada: Awaited<ReturnType<typeof h.makeUser>>
  let c = ''
  let rows: string[] = []
  const ask = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: ada.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const req = async (method: string, url: string, payload?: unknown) => {
    const r = await ask(method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.json()
  }
  before(async () => {
    ada = await h.makeUser('Ada')
    const ws = await h.makeWorkspace(ada)
    c = (await req('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Tasks' })).page.id
    await req('PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'note', name: 'Note', type: 'text' }, { id: 'self', name: 'Self', type: 'relation', relation: { targetPageId: c, twoWay: true } }] })
    rows = (await req('POST', `/pages/${c}/collection/rows/batch`, { rows: Array.from({ length: 4 }, (_, i) => ({ title: `r${i}`, props: {} })) })).rows.map((r: { id: string }) => r.id).sort()
  })
  const settled = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((ok) => setTimeout(() => ok(false), ms))])

  it('a write does not wait for a transaction that only points at the row', async () => {
    const [r, r2] = rows
    const ways: [string, () => ReturnType<typeof ask>][] = [
      ['one cell', () => ask('PATCH', `/pages/${r}/props`, { props: { note: 'a' } })],
      ['a link', () => ask('PATCH', `/pages/${r}/props`, { props: { self: [r2] } })],
      ['paste', () => ask('PATCH', `/pages/${c}/collection/rows/batch`, { rows: [{ id: r, props: { note: 'b' } }, { id: r2, props: { note: 'b' } }] })],
      ['rename', () => ask('PATCH', `/pages/${r}`, { title: 'n' })],
      ['undo', () => ask('POST', `/pages/${r}/row-history/undo`, { call: 'last' })],
      ['pin', () => ask('PUT', `/pages/${r}/pin`, { pinned: true })],
    ]
    for (const [name, write] of ways) {
      await outside.begin(async (q) => {
        await q`SELECT 1 FROM pages WHERE id = ANY(${[r, r2]}::uuid[]) FOR KEY SHARE` // what a foreign key takes
        const res = write()
        assert.equal(await settled(res, 3_000), true, `${name} waited`)
        assert.ok((await res).statusCode < 300, `${name}: ${(await res).body.slice(0, 200)}`)
      })
    }
  })

  /** Holds the first row, lets `write` wait for it and looks whether `write` holds `other` meanwhile. */
  const holdsWhileWaiting = async (write: () => ReturnType<typeof ask>, first: string, other: string): Promise<boolean> => {
    let res!: ReturnType<typeof ask>
    const held = await outside.begin(async (q) => {
      await q`SELECT 1 FROM pages WHERE id = ${first}::uuid FOR NO KEY UPDATE`
      res = write()
      assert.equal(await settled(res, 500), false, 'it waits for the first row')
      return (await outside`SELECT 1 FROM pages WHERE id = ${other}::uuid FOR NO KEY UPDATE SKIP LOCKED`).length === 0
    })
    assert.equal((await res).statusCode, 200, (await res).body.slice(0, 200))
    return held
  }

  it('pasted rows are locked in id order, whatever order they come in', async () => {
    const [first, , , last] = rows
    const paste = () => ask('PATCH', `/pages/${c}/collection/rows/batch`, { rows: [last, rows[2], rows[1], first].map((id) => ({ id, props: { note: 'p' } })) })
    assert.equal(await holdsWhileWaiting(paste, first, last), false)
  })

  it('a two-way link locks both sides before it writes one', async () => {
    const [first, , , last] = rows
    assert.equal(await holdsWhileWaiting(() => ask('PATCH', `/pages/${last}/props`, { props: { self: [first] } }), first, last), false)
    // an undo writes the link's other side too
    assert.equal(await holdsWhileWaiting(() => ask('POST', `/pages/${last}/row-history/undo`, { call: 'last' }), first, last), false)
    await req('PATCH', `/pages/${last}/props`, { props: { self: [first] } })
    // taking the link away as well: the row it leaves is known from the cell
    assert.equal(await holdsWhileWaiting(() => ask('PATCH', `/pages/${last}/props`, { props: { self: [] } }), first, last), false)
  })
})
