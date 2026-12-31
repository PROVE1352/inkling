// [db] GET /pages/:id/collection?since=… (docs/adr/3118-*): the last answer and what changed since make up the whole answer,
// for every viewer, whatever happened in between. Random steps; SEED repeats a run.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-delta-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { applyCollectionDelta } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
/* eslint-disable @typescript-eslint/no-explicit-any */

describe('[db] what changed in a database since the last answer', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { deltaStats } = await import('./collectionDelta')
  const apps = await (await import('./sweepKit')).sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  let ann: U
  let bob: U
  let gil: U
  let ws: string
  let table: string
  let other: string
  const send = (u: U, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    (/\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app).inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie, ...headers }, payload: payload as object })
  const ok = async (u: U, method: string, url: string, payload?: unknown): Promise<any> => {
    const r = await send(u, method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : null
  }
  const page = async (title: string, extra: object = {}): Promise<string> => (await ok(ann, 'POST', '/pages', { workspaceId: ws, kind: 'doc', title, ...extra })).page.id
  const get = (u: U, since?: string) => ok(u, 'GET', `/pages/${table}/collection${since === undefined ? '' : `?since=${since}`}`)
  const SEED = Number(process.env.SEED ?? 7)
  let x = SEED
  const rnd = (n: number) => (x = (x * 1103515245 + 12345) % 2147483648) % n

  let rows: string[]
  let others: string[]
  let role: string
  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    gil = await h.makeUser('Gil')
    ws = (await h.makeWorkspace(ann, [bob], 'Acme')).id
    role = (await ok(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id
    table = await page('Table', { kind: 'collection' })
    other = await page('Other', { kind: 'collection' })
    await ok(ann, 'PUT', `/pages/${table}/collection/fields`, {
      fields: [
        { id: 'n', name: 'N', type: 'number' },
        { id: 'rel', name: 'Rel', type: 'relation', relation: { targetPageId: other } },
        { id: 'cnt', name: 'Links', type: 'rollup', rollup: { relationFieldId: 'rel', targetFieldId: 'title', fn: 'showUnique' } },
        { id: 'dbl', name: 'Double', type: 'formula', formula: { expression: 'prop("N") * 2' } },
        { id: 'who', name: 'Who', type: 'person' },
      ],
    })
    others = await Promise.all([1, 2, 3].map((i) => page(`Other ${i}`, { parentId: other })))
    rows = []
    for (let i = 0; i < 30; i++) rows.push(await page(`Row ${i}`, { parentId: table }))
    // a guest of the table; the other database is not shared with them
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${table}, ${gil.id}, 'view')`)
  })

  it('a client that does not ask with `since` gets what it always got', async () => {
    const r = await get(ann)
    assert.ok(!('rev' in r) && !('delta' in r))
    const { rev, ...whole } = await get(ann, '0')
    assert.match(rev, /^[\w-]{20,40}$/)
    assert.deepEqual(whole, r)
    assert.equal((await get(ann, 'something-unknown')).rows.length, 30)
  })

  it(`random changes, three viewers (seed ${SEED})`, async () => {
    const steps: Record<string, () => Promise<unknown>> = {
      cell: () => ok(ann, 'PATCH', `/pages/${rows[rnd(rows.length)]}/props`, { props: { n: rnd(100), who: rnd(2) ? bob.id : null } }),
      link: () => ok(ann, 'PATCH', `/pages/${rows[rnd(rows.length)]}/props`, { props: { rel: others.filter(() => rnd(2)) } }),
      title: () => ok(ann, 'PATCH', `/pages/${rows[rnd(rows.length)]}`, { title: `T${rnd(1000)}` }),
      linkedTitle: () => ok(ann, 'PATCH', `/pages/${others[rnd(3)]}`, { title: `O${rnd(1000)}` }),
      add: async () => rows.push(await page(`New ${rnd(1000)}`, { parentId: table })),
      trash: async () => rows.length > 20 && ok(ann, 'DELETE', `/pages/${rows.splice(rnd(rows.length), 1)[0]}`),
      move: () => db.execute(sql`UPDATE pages SET sort_order = ${rnd(40_000)} WHERE id = ${rows[rnd(rows.length)]}`),
      limit: () => ok(ann, 'PUT', `/pages/${rows[rnd(rows.length)]}/limit`, { roleIds: rnd(3) ? [role] : null }),
      limitLinked: () => ok(ann, 'PUT', `/pages/${others[rnd(3)]}/limit`, { roleIds: rnd(2) ? [role] : null }),
      elsewhere: () => ok(ann, 'PATCH', `/pages/${other}`, { title: `Elsewhere ${rnd(1000)}` }),
      view: () => ok(ann, 'POST', `/pages/${table}/collection/views`, { name: `V${rnd(1000)}`, type: 'table' }),
    }
    const names = Object.keys(steps)
    const people = [ann, bob, gil]
    const held = await Promise.all(people.map((u) => get(u, '0')))
    const before = { ...deltaStats }
    const seen = [new Set<string>(), new Set<string>(), new Set<string>()]
    for (let k = 0; k < 120; k++) {
      const what: string[] = []
      for (let i = rnd(3); i >= 0; i--) {
        what.push(names[rnd(names.length)])
        await steps[what.at(-1)!]()
      }
      for (const [i, u] of people.entries()) {
        if (rnd(3) === 0) continue // looks again later
        const { rev, ...last } = held[i]
        const a = await get(u, rev)
        const now = 'delta' in a ? applyCollectionDelta(last, rev, a) : a
        assert.ok(now, `step ${k} (${what})`)
        const { rev: _r, ...made } = now as any
        assert.deepEqual(made, await get(u), `step ${k} (${what}), ${u.name}`)
        for (const r of made.rows) seen[i].add(r.id)
        held[i] = { ...made, rev: a.rev }
      }
    }
    assert.ok(deltaStats.delta - before.delta > 150, `${deltaStats.delta - before.delta} of them in parts`)
  })

  it('nothing changed here though the workspace did: no row is sent; what one viewer got is not compared with for another', async () => {
    const a = await get(ann, '0')
    await ok(ann, 'PATCH', `/pages/${other}`, { title: 'Again' })
    const b = await get(ann, a.rev)
    assert.equal(b.rev, a.rev)
    assert.deepEqual([b.delta.rows, b.delta.gone, b.delta.refs, b.delta.order], [[], [], {}, undefined])
    const theirs = await get(bob, a.rev)
    assert.ok(!('delta' in theirs), 'all of it')
    assert.equal(theirs.rows.length, (await get(bob)).rows.length)
  })

  it('still answers 304 to the ETag it gave', async () => {
    const first = await send(ann, 'GET', `/pages/${table}/collection?since=0`)
    const again = await send(ann, 'GET', `/pages/${table}/collection?since=${first.json().rev}`, undefined, { 'if-none-match': String(first.headers.etag) })
    assert.equal(again.statusCode, 304)
  })
})
