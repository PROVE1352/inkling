// run-tests: db-exclusive
// Writes that Postgres picks as the victim of a deadlock are done again, not answered with 500 (docs/adr/2824-*).
// db-exclusive: it puts a trigger on `pages`, and creating one waits for (and holds up) every other writer.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/deadlockRetry.db.test.ts
import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] a deadlock in a write', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const { default: postgres } = await import('postgres')
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  const outside = postgres(process.env.DATABASE_URL!, { max: 1 })

  let ada: Awaited<ReturnType<typeof h.makeUser>>
  let ws: { id: string }
  let c = ''
  let other = ''
  const ask = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: ada.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const req = async (method: string, url: string, payload?: unknown) => {
    const r = await ask(method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const addRow = async (title: string) => (await req('POST', `/pages/${c}/collection/rows/batch`, { rows: [{ title, props: {} }] })).rows[0].id as string
  const one = async <T>(q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as T[])[0]
  /** The next `n` statements that write a page of this workspace end as a deadlock's victim. */
  const fail = (n: number) => outside`SELECT setval('zz_deadlocks', ${100 - n})`

  before(async () => {
    ada = await h.makeUser('Ada')
    ws = await h.makeWorkspace(ada)
    const mk = async (title: string) => (await req('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title })).page.id as string
    c = await mk('Tasks')
    other = await mk('Other')
    await req('PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'note', name: 'Note', type: 'text' }, { id: 'rel', name: 'Rel', type: 'relation', relation: { targetPageId: other, twoWay: true } }] })
    // a sequence counts on when the transaction rolls back
    await outside.unsafe(`
      DROP SEQUENCE IF EXISTS zz_deadlocks; CREATE SEQUENCE zz_deadlocks; SELECT setval('zz_deadlocks', 100);
      CREATE OR REPLACE FUNCTION zz_deadlock() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF nextval('zz_deadlocks') <= 100 THEN RAISE EXCEPTION 'deadlock detected' USING ERRCODE = '40P01'; END IF; RETURN NEW; END $$;
      DROP TRIGGER IF EXISTS zz_deadlock ON pages;
      CREATE TRIGGER zz_deadlock BEFORE INSERT OR UPDATE ON pages FOR EACH ROW WHEN (NEW.workspace_id = '${ws.id}') EXECUTE FUNCTION zz_deadlock()`)
  })
  afterEach(() => fail(0))
  after(async () => {
    await outside.unsafe('DROP TRIGGER IF EXISTS zz_deadlock ON pages; DROP FUNCTION IF EXISTS zz_deadlock; DROP SEQUENCE IF EXISTS zz_deadlocks')
    await outside.end()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  it('every way a row or page is written: done again, and once', async () => {
    const [r, r2, gone, linked] = [await addRow('R'), await addRow('R2'), await addRow('Gone'), (await req('POST', `/pages/${other}/collection/rows/batch`, { rows: [{ title: 'L', props: {} }] })).rows[0].id as string]
    const doc = (await req('POST', '/pages', { workspaceId: ws.id, kind: 'doc', title: 'Doc' })).page.id as string
    const rows = async () => Number((await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM pages WHERE parent_id = ${c}::uuid AND deleted_at IS NULL`)).n)
    const ways: [string, () => ReturnType<typeof ask>, number][] = [
      ['rename', () => ask('PATCH', `/pages/${r}`, { title: 'R renamed' }), 0],
      ['one cell', () => ask('PATCH', `/pages/${r}/props`, { props: { note: 'a' } }), 0],
      ['a two-way link', () => ask('PATCH', `/pages/${r}/props`, { props: { rel: [linked] } }), 0],
      ['paste', () => ask('PATCH', `/pages/${c}/collection/rows/batch`, { rows: [{ id: r, props: { note: 'b' } }, { id: r2, props: { note: 'b' } }] }), 0],
      ['rows', () => ask('POST', `/pages/${c}/collection/rows/batch`, { rows: [{ title: 'x', props: {} }, { title: 'y', props: {} }] }), 2],
      ['one row', () => ask('POST', '/pages', { workspaceId: ws.id, parentId: c, kind: 'doc', title: 'z' }), 1],
      ['a row with values', () => ask('POST', `/pages/${c}/collection/rows`, { title: 'w', props: { note: 'n', rel: [linked] } }), 1],
      ['order', () => ask('PATCH', `/pages/${r}`, { sortOrder: 5 }), 0],
      ['duplicate', () => ask('POST', `/pages/${r}/duplicate`), 1],
      ['move out', () => ask('PATCH', `/pages/${r2}`, { parentId: other }), -1],
      ['move back', () => ask('PATCH', `/pages/${r2}`, { parentId: c }), 1],
      ['trash', () => ask('DELETE', `/pages/${gone}`), -1],
      ['restore', () => ask('POST', `/pages/${gone}/restore`), 1],
      ['pin', () => ask('PUT', `/pages/${doc}/pin`, { pinned: true }), 0],
      ['lock', () => ask('PUT', `/pages/${doc}/lock`, { locked: true }), 0],
      ['public link', () => ask('POST', `/pages/${doc}/share`, {}), 0],
    ]
    for (const [name, write, more] of ways) {
      const before = await rows()
      await fail(1)
      const res = await write()
      assert.ok(res.statusCode < 300, `${name}: ${res.statusCode} ${res.body.slice(0, 200)}`)
      assert.ok(Number((await one<{ v: string }>(sql`SELECT last_value AS v FROM zz_deadlocks`)).v) > 100, `${name}: the write met the deadlock`)
      assert.equal((await rows()) - before, more, `${name}: rows`)
    }
    assert.deepEqual(await one(sql`SELECT title, props->>'note' AS note, props->'rel' AS rel FROM pages WHERE id = ${r}::uuid`), { title: 'R renamed', note: 'b', rel: [linked] })
    const { back } = await one<{ back: string[] }>(sql`SELECT p.props->(f->>'id') AS back FROM pages p, collections o, jsonb_array_elements(o.fields) f WHERE p.id = ${linked}::uuid AND o.page_id = ${other}::uuid AND f->>'type' = 'relation'`)
    assert.equal(back.filter((x) => x === r).length, 1, 'the other side of the link once')
  })

  it('one that never gets through is answered as busy, and nothing is written', async () => {
    const r = await addRow('Same')
    await fail(50)
    const res = await ask('PATCH', `/pages/${r}`, { title: 'Other' })
    assert.deepEqual([res.statusCode, res.json().error.code, res.headers['retry-after']], [503, 'WORKSPACE_BUSY', '5'])
    await fail(0)
    assert.equal((await one<{ title: string }>(sql`SELECT title FROM pages WHERE id = ${r}::uuid`)).title, 'Same')
  })

  it('a real one: the rename waits for the row, the other side for what the rename holds', async () => {
    const r = await addRow('Real')
    let res: Awaited<ReturnType<typeof ask>> | undefined
    await outside.begin(async (q) => {
      await q`SET LOCAL deadlock_timeout = '20s'` // the other one finds out and gives way
      await q`SELECT 1 FROM pages WHERE id = ${r}::uuid FOR UPDATE`
      const renaming = ask('PATCH', `/pages/${r}`, { title: 'Done' }).then((x) => (res = x))
      for (let i = 0; i < 40; i++) {
        const [{ n }] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)
        if (n > 0) break
        await new Promise((ok) => setTimeout(ok, 20))
      }
      await q`UPDATE workspace_acl_versions SET version = version WHERE workspace_id = ${ws.id}::uuid`
      assert.equal(res, undefined, 'still waiting for the row, a second time')
      void renaming
    })
    for (let i = 0; i < 100 && !res; i++) await new Promise((ok) => setTimeout(ok, 50))
    assert.equal(res?.statusCode, 200, res?.body)
    assert.equal((await one<{ title: string }>(sql`SELECT title FROM pages WHERE id = ${r}::uuid`)).title, 'Done')
  })
})
