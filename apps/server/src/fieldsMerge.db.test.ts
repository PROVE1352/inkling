// Two people edit the properties of one database at the same time (docs/adr/2720-*): PUT …/collection/fields
// with `baseFields`, the list the editor was opened with. Changes to different properties all stay; the same
// property changed twice is refused with its name and what is stored, and nothing is written.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { CollectionField } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] two people edit the properties of one database', { skip: !HAS_DB }, async () => {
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

  const START: CollectionField[] = [
    { id: 'st', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do', color: 'gray' }, { id: 'done', name: 'Done', color: 'green' }] },
    { id: 'nt', name: 'Notes', type: 'text' },
    { id: 'du', name: 'Due', type: 'date' },
  ]
  const collection = async (fields = START): Promise<string> => {
    const created = await req(alice, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Tasks' })
    assert.equal(created.statusCode, 200, created.body)
    const id = created.json().page.id as string
    const put = await req(alice, 'PUT', `/pages/${id}/collection/fields`, { fields })
    assert.equal(put.statusCode, 200, put.body)
    return id
  }
  const read = async (u: U, id: string): Promise<CollectionField[]> => (await req(u, 'GET', `/pages/${id}/collection?rows=0`)).json().collection.fields
  const save = (u: U, id: string, baseFields: CollectionField[], fields: CollectionField[]) => req(u, 'PUT', `/pages/${id}/collection/fields`, { fields, baseFields })
  const names = (fs: CollectionField[]) => fs.map((f) => f.name)
  const edit = (fs: CollectionField[], id: string, patch: Partial<CollectionField>) => fs.map((f) => (f.id === id ? { ...f, ...patch } : f))

  it('changes to different properties both stay: added, renamed, removed', async () => {
    const id = await collection()
    const a = await read(alice, id)
    const b = await read(bob, id)
    assert.equal((await save(alice, id, a, [...edit(a, 'nt', { name: 'Memo' }), { id: 'cost', name: 'Cost', type: 'number' }])).statusCode, 200)
    const second = await save(bob, id, b, [...b.filter((f) => f.id !== 'du'), { id: 'own', name: 'Owner', type: 'person' }])
    assert.equal(second.statusCode, 200, second.body)
    assert.deepEqual(names(await read(alice, id)), ['Status', 'Memo', 'Cost', 'Owner'])
    assert.deepEqual(second.json().collection.fields, await read(bob, id), 'the answer is the merged list')
  })

  it('sent at the same moment, ten times over', async () => {
    for (let i = 0; i < 10; i++) {
      const id = await collection()
      const base = await read(alice, id)
      const res = await Promise.all([
        save(alice, id, base, edit(base, 'nt', { name: 'Memo' })),
        save(bob, id, base, [...base, { id: 'own', name: 'Owner', type: 'person' }]),
      ])
      assert.deepEqual(res.map((r) => r.statusCode), [200, 200])
      assert.deepEqual(names(await read(alice, id)), ['Status', 'Memo', 'Due', 'Owner'])
    }
  })

  it('two people add an option to the same property from a cell: both options stay', async () => {
    const id = await collection()
    const base = await read(alice, id)
    const st = base[0]
    const add = (oid: string, name: string) => edit(base, 'st', { options: [...st.options!, { id: oid, name, color: 'blue' }] })
    assert.equal((await save(alice, id, base, add('rev', 'Review'))).statusCode, 200)
    assert.equal((await save(bob, id, base, add('blk', 'Blocked'))).statusCode, 200)
    assert.deepEqual((await read(alice, id))[0].options!.map((o) => o.name), ['To do', 'Done', 'Review', 'Blocked'])
  })

  it('the same property changed twice: 409 names it, says what is stored, and writes nothing', async () => {
    const id = await collection()
    const base = await read(alice, id)
    assert.equal((await save(alice, id, base, edit(base, 'nt', { name: 'Memo' }))).statusCode, 200)
    const mine = [...edit(base, 'nt', { name: 'Remarks' }), { id: 'own', name: 'Owner', type: 'person' as const }]
    const refused = await save(bob, id, base, mine)
    assert.equal(refused.statusCode, 409, refused.body)
    const err = refused.json().error
    assert.equal(err.code, 'FIELDS_CONFLICT')
    assert.deepEqual(err.conflicts, [{ id: 'nt', name: 'Memo', current: { id: 'nt', name: 'Memo', type: 'text' } }])
    assert.deepEqual(names(await read(alice, id)), ['Status', 'Memo', 'Due'])

    // keeping one's own: the same save, based on what the answer said is stored
    const again = await save(bob, id, edit(base, 'nt', { name: 'Memo' }), mine)
    assert.equal(again.statusCode, 200, again.body)
    assert.deepEqual(names(await read(alice, id)), ['Status', 'Remarks', 'Due', 'Owner'])
  })

  it('a property one removed and the other changed is a conflict both ways', async () => {
    for (const removedFirst of [true, false]) {
      const id = await collection()
      const base = await read(alice, id)
      const removed = base.filter((f) => f.id !== 'nt')
      const renamed = edit(base, 'nt', { name: 'Memo' })
      const [first, second] = removedFirst ? [removed, renamed] : [renamed, removed]
      assert.equal((await save(alice, id, base, first)).statusCode, 200)
      const res = await save(bob, id, base, second)
      assert.equal(res.statusCode, 409, res.body)
      assert.deepEqual(res.json().error.conflicts.map((c: { id: string; current: unknown }) => [c.id, c.current === null]), [['nt', removedFirst]])
    }
  })

  it('a pair property that a two-way relation added meanwhile survives a save on the other database', async () => {
    const target = await collection()
    const source = await collection()
    const bobsList = await read(bob, target)
    const s = await read(alice, source)
    const rel = await save(alice, source, s, [...s, { id: 'rel', name: 'Tasks', type: 'relation', relation: { targetPageId: target, twoWay: true } }])
    assert.equal(rel.statusCode, 200, rel.body)
    assert.equal((await save(bob, target, bobsList, edit(bobsList, 'nt', { name: 'Memo' }))).statusCode, 200)
    const now = await read(alice, target)
    assert.equal(now.length, 4)
    assert.equal(now[3].relation?.pairFieldId, 'rel')
    assert.equal((await read(alice, source)).find((f) => f.id === 'rel')?.relation?.twoWay, true)
  })

  it('the merged list is checked like any other: limits and one Parent item', async () => {
    const id = await collection()
    const base = await read(alice, id)
    const parent = (fid: string): CollectionField => ({ id: fid, name: 'Parent', type: 'relation', relation: { targetPageId: id, subItems: true } })
    assert.equal((await save(alice, id, base, [...base, parent('p1')])).statusCode, 200)
    const two = await save(bob, id, base, [...base, parent('p2')])
    assert.equal(two.statusCode, 400, two.body)
    assert.match(two.json().error.message, /one Parent item/)

    const many = (p: string, n: number) => Array.from({ length: n }, (_, i): CollectionField => ({ id: `${p}${i}`, name: `${p}${i}`, type: 'text' }))
    const big = await collection([])
    assert.equal((await save(alice, big, [], many('a', 120))).statusCode, 200)
    assert.equal((await save(bob, big, [], many('b', 120))).statusCode, 400)
    assert.equal((await read(alice, big)).length, 120)
  })

  it('without a base the whole list is replaced as before, and a stale baseVersion alone is still FIELDS_CHANGED', async () => {
    const id = await collection()
    const got = (await req(alice, 'GET', `/pages/${id}/collection?rows=0`)).json()
    const base = got.collection.fields as CollectionField[]
    assert.equal((await save(alice, id, base, [...base, { id: 'own', name: 'Owner', type: 'person' }])).statusCode, 200)
    const stale = await req(bob, 'PUT', `/pages/${id}/collection/fields`, { fields: base, baseVersion: got.fieldsVersion })
    assert.equal(stale.statusCode, 409)
    assert.equal(stale.json().error.code, 'FIELDS_CHANGED')
    assert.equal((await req(bob, 'PUT', `/pages/${id}/collection/fields`, { fields: base })).statusCode, 200)
    assert.deepEqual(names(await read(alice, id)), ['Status', 'Notes', 'Due'])
  })

  it('someone who cannot edit gets neither the merge nor the conflict', async () => {
    const id = await collection()
    const base = await read(alice, id)
    const carol = await h.makeUser('carol')
    const outside = await save(carol, id, base, edit(base, 'nt', { name: 'X' }))
    assert.ok([403, 404].includes(outside.statusCode), outside.body)
    assert.ok(!outside.body.includes('conflicts'))
  })
})
