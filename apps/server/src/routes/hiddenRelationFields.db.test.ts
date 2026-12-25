// An AI connection changes part of a database that has a relation to a database hidden from it (docs/adr/2761-*):
// PUT …/collection/fields with `baseFields` (docs/adr/2720-*), and the cells of a row. What it cannot see stays as it
// is stored, and no answer names it.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/routes/hiddenRelationFields.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { CollectionField } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
const NIL = '00000000-0000-0000-0000-000000000000'

describe('[db] a relation to a database hidden from AI, changed in part', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const { createApiToken } = await import('../apiTokens')
  const collab = await import('../collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  const ann = await h.makeUser('ann')
  const ws = await h.makeWorkspace(ann)
  const token = (await createApiToken(ann.id, { name: 'agent', expiresInDays: null, access: 'write', range: { kind: 'all' } })).secret
  const call = (headers: Record<string, string>) => (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const person = call({ cookie: ann.cookie })
  const agent = call({ authorization: `Bearer ${token}` })
  const ok = async (r: ReturnType<typeof person>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const make = async (title: string, parentId?: string, kind = 'collection') =>
    (await ok(person('POST', '/pages', { workspaceId: ws.id, kind, title, ...(parentId ? { parentId } : {}) }))).page.id as string
  const stored = async (id: string) => ((await db.execute(sql`SELECT fields FROM collections WHERE page_id = ${id}`)) as unknown as { fields: CollectionField[] }[])[0].fields
  const props = async (id: string) => ((await db.execute(sql`SELECT props FROM pages WHERE id = ${id}`)) as unknown as { props: Record<string, unknown> }[])[0].props
  const put = (as: typeof person, id: string, body: Record<string, unknown>) => as('PUT', `/pages/${id}/collection/fields`, body)
  const edit = (fs: CollectionField[], id: string, patch: Partial<CollectionField>) => fs.map((f) => (f.id === id ? { ...f, ...patch } : f))
  const by = (fs: CollectionField[], id: string) => fs.find((f) => f.id === id)

  /** a database with a text and a relation to a second one, hidden from AI unless `open` */
  const setup = async (twoWay: boolean) => {
    const far = await make('Far secret')
    const near = await make('Near')
    const base: CollectionField[] = [{ id: 'nt', name: 'Notes', type: 'text' }, { id: 'lk', name: 'Link', type: 'relation', relation: { targetPageId: far, ...(twoWay ? { twoWay: true } : {}) } }]
    await ok(put(person, near, { fields: base }))
    const farRows = [await make('Far secret row', far, 'doc'), await make('Far secret row 2', far, 'doc')]
    const row = await make('Near row', near, 'doc')
    await ok(person('PATCH', `/pages/${row}/props`, { props: { lk: farRows, nt: 'a' } }))
    await ok(person('PUT', `/pages/${far}/ai-access`, { level: 'none' }))
    const secrets = [far, ...farRows, 'Far secret', ...(await stored(far)).map((f) => f.id).filter((x) => x.length > 6)]
    const silent = (body: string) => {
      for (const s of secrets) assert.ok(!body.includes(s), `${s} in ${body.slice(0, 500)}`)
    }
    const read = async () => {
      const r = await agent('GET', `/pages/${near}/collection?rows=0`)
      assert.equal(r.statusCode, 200, r.body)
      silent(r.body)
      return r.json().collection.fields as CollectionField[]
    }
    return { far, near, row, farRows, silent, read }
  }

  for (const twoWay of [false, true]) {
    describe(twoWay ? 'two-way' : 'one-way', () => {
      it('what a person changed meanwhile and what the agent changed both stay, the relation as it is stored', async () => {
        const x = await setup(twoWay)
        const seen = await x.read()
        assert.equal(by(seen, 'lk')!.relation!.targetPageId, NIL)
        const before = by(await stored(x.near), 'lk')!.relation
        await ok(put(person, x.near, { fields: [...(await stored(x.near)), { id: 'cost', name: 'Cost', type: 'number' }] }))
        const r = await put(agent, x.near, { fields: edit(seen, 'nt', { name: 'Memo' }), baseFields: seen })
        assert.equal(r.statusCode, 200, r.body)
        x.silent(r.body)
        const now = await stored(x.near)
        assert.deepEqual(now.map((f) => f.name), ['Memo', 'Link', 'Cost'])
        assert.deepEqual(by(now, 'lk')!.relation, before)
      })

      it('the relation can be renamed without being seen', async () => {
        const x = await setup(twoWay)
        const seen = await x.read()
        const before = by(await stored(x.near), 'lk')!.relation
        await ok(put(person, x.near, { fields: edit(await stored(x.near), 'nt', { name: 'Memo' }) }))
        const r = await put(agent, x.near, { fields: edit(seen, 'lk', { name: 'Project' }), baseFields: seen })
        assert.equal(r.statusCode, 200, r.body)
        x.silent(r.body)
        const now = await stored(x.near)
        assert.deepEqual([now.map((f) => f.name), by(now, 'lk')!.relation], [['Memo', 'Project'], before])
      })

      it('both renamed it: the refusal shows the name now, and names no database', async () => {
        const x = await setup(twoWay)
        const seen = await x.read()
        await ok(put(person, x.near, { fields: edit(await stored(x.near), 'lk', { name: 'Client' }) }))
        const r = await put(agent, x.near, { fields: edit(seen, 'lk', { name: 'Project' }), baseFields: seen })
        assert.equal(r.statusCode, 409, r.body)
        assert.equal(r.json().error.code, 'FIELDS_CONFLICT')
        assert.ok(r.body.includes('Client'))
        assert.ok(r.body.includes(NIL), r.body)
        x.silent(r.body)
        assert.equal(by(await stored(x.near), 'lk')!.name, 'Client')
      })

      it('a relation a person added after the agent read the list stays, and does not stop the agent', async () => {
        const x = await setup(twoWay)
        const seen = await x.read()
        await ok(put(person, x.near, { fields: [...(await stored(x.near)), { id: 'l2', name: 'Second', type: 'relation', relation: { targetPageId: x.far, ...(twoWay ? { twoWay: true } : {}) } }] }))
        const second = by(await stored(x.near), 'l2')
        const r = await put(agent, x.near, { fields: edit(seen, 'nt', { name: 'Memo' }), baseFields: seen })
        assert.equal(r.statusCode, 200, r.body)
        x.silent(r.body)
        assert.deepEqual(by(await stored(x.near), 'l2'), second)
      })

      it('a person took the relation away meanwhile: the agent does not bring it back', async () => {
        const x = await setup(twoWay)
        const seen = await x.read()
        await ok(put(person, x.near, { fields: (await stored(x.near)).filter((f) => f.id !== 'lk') }))
        const r = await put(agent, x.near, { fields: edit(seen, 'nt', { name: 'Memo' }), baseFields: seen })
        assert.equal(r.statusCode, 200, r.body)
        x.silent(r.body)
        assert.deepEqual((await stored(x.near)).map((f) => f.name), ['Memo'])
      })

      it('the cells of a row: links it cannot see stay, whether it writes that cell or another', async () => {
        const x = await setup(twoWay)
        for (const p of [{ nt: 'b' }, { lk: [] }, { lk: null }, { lk: [NIL] }]) {
          const r = await agent('PATCH', `/pages/${x.row}/props`, { props: p })
          assert.equal(r.statusCode, 200, r.body)
          x.silent(r.body)
          assert.deepEqual((await props(x.row)).lk, x.farRows, JSON.stringify(p))
        }
        assert.equal((await props(x.row)).nt, 'b')
        // an id it once knew answers like one that does not exist
        const answers = []
        for (const id of [x.farRows[0], '11111111-1111-4111-8111-111111111111']) {
          const r = await agent('PATCH', `/pages/${x.row}/props`, { props: { lk: [id] } })
          x.silent(r.body)
          answers.push([r.statusCode, r.json().page?.props ?? r.json().props])
        }
        assert.deepEqual(answers[0], answers[1])
        assert.deepEqual((await props(x.row)).lk, x.farRows)
      })
    })
  }

  it('taking a two-way one away, pointing it elsewhere or making it one-way is refused, with and without baseFields', async () => {
    const x = await setup(true)
    const other = await make('Other')
    const seen = await x.read()
    const before = await stored(x.near)
    const farBefore = await stored(x.far)
    const lists = [
      seen.filter((f) => f.id !== 'lk'),
      edit(seen, 'lk', { type: 'text', relation: undefined }),
      edit(seen, 'lk', { relation: { targetPageId: other } }),
      edit(seen, 'lk', { relation: { targetPageId: x.far } }),
    ]
    for (const fields of lists) {
      for (const baseFields of [undefined, seen]) {
        const r = await put(agent, x.near, { fields, ...(baseFields ? { baseFields } : {}) })
        assert.equal(r.statusCode, 400, r.body)
        x.silent(r.body.replaceAll(other, ''))
      }
    }
    assert.deepEqual(await stored(x.near), before)
    assert.deepEqual(await stored(x.far), farBefore)
  })
})
