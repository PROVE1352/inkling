/**
 * What a screen with a large database open gets every 15 s (docs/adr/3118-*): the whole answer against `?since=…`. Not part of CI.
 * Needs a migrated scratch DATABASE_URL (it does not clean up). One database of ROWS rows (default 10,000): a select, a
 * number, a text of 40 characters, a date, and a link to one of 2,000 rows of another. In process (app.inject), one viewer.
 * p50 / p95 over N calls each (default 15), one warm-up excluded, the two kinds in turn; gzip -6. Then VIEWERS members (default 1,5) ask `?since=…`
 * at the same moment after a change: the time until the last answer, and of that how long the server itself was busy (event loop) and how long
 * it only waited for the database.
 *
 *   cd apps/server && DATABASE_URL=… node --import tsx scripts/collection-poll-bench.ts
 */
import { performance } from 'node:perf_hooks'
import { gzipSync } from 'node:zlib'
import { applyCollectionDelta } from '@inkling/shared'

process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-pollbench-${process.pid}`
const ROWS = Number(process.env.ROWS ?? 10_000)
const N = Number(process.env.N ?? 15)
const VIEWERS = (process.env.VIEWERS ?? '1,5').split(',').map(Number)

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { db, closeDb } = await import('../src/db/index')
  const { sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  const ann = await h.makeUser('ann')
  const people = [ann, ...(await Promise.all(Array.from({ length: Math.max(...VIEWERS) - 1 }, (_, i) => h.makeUser(`viewer ${i}`))))]
  const ws = await h.makeWorkspace(ann, people.slice(1))
  const call = async (method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: ann.cookie }, ...(payload ? { payload: payload as object } : {}) })
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body.slice(0, 200)}`)
    return r
  }
  const table = async (title: string): Promise<string> => (await call('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title })).json().page.id
  const [main, linked] = [await table('Main'), await table('Linked')]
  await call('PUT', `/pages/${main}/collection/fields`, {
    fields: [
      { id: 'st', name: 'Status', type: 'select', options: [{ id: 'a', name: 'A', color: 'gray' }, { id: 'b', name: 'B', color: 'blue' }] },
      { id: 'pts', name: 'Points', type: 'number' },
      { id: 'txt', name: 'Note', type: 'text' },
      { id: 'due', name: 'Due', type: 'date' },
      { id: 'rel', name: 'Linked', type: 'relation', relation: { targetPageId: linked } },
    ],
  })
  await db.execute(sql`INSERT INTO pages (workspace_id, parent_id, kind, title, sort_order, created_by) SELECT ${ws.id}, ${linked}, 'doc', 'Linked ' || i, i, ${ann.id} FROM generate_series(1, 2000) i`)
  await db.execute(sql`
    WITH l AS (SELECT array_agg(id) AS ids FROM pages WHERE parent_id = ${linked})
    INSERT INTO pages (workspace_id, parent_id, kind, title, sort_order, created_by, props)
    SELECT ${ws.id}, ${main}, 'doc', 'Row ' || i, i, ${ann.id},
           jsonb_build_object('st', 'a', 'pts', i, 'txt', left(repeat(md5(i::text), 2), 40), 'due', '2026-12-27', 'rel', jsonb_build_array(l.ids[1 + i % 2000]))
      FROM generate_series(1, ${ROWS}::int) i, l`)
  const [{ id: row }] = (await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${main} LIMIT 1`)) as unknown as { id: string }[]

  const times: Record<string, number[]> = { whole: [], first: [], since: [], apply: [] }
  const size: Record<string, string> = {}
  const timed = async (name: string, i: number, url: string) => {
    const t = performance.now()
    const r = await call('GET', url)
    if (i > 0) times[name].push(performance.now() - t)
    size[name] = `${(r.rawPayload.length / 1024).toFixed(1)} KB, gzip ${(gzipSync(r.rawPayload).length / 1024).toFixed(1)} KB`
    return r.json()
  }
  const url = `/pages/${main}/collection`
  for (let i = 0; i <= N; i++) {
    await timed('whole', i, url)
    const { rev, ...had } = await timed('first', i, `${url}?since=0`)
    await call('PATCH', `/pages/${row}/props`, { props: { pts: 100_000 + i } })
    const d = await timed('since', i, `${url}?since=${rev}`)
    if (!d.delta || d.delta.rows.length !== 1) throw new Error('expected one row')
    const t = performance.now()
    if (applyCollectionDelta(had, rev, d)?.rows.length !== ROWS) throw new Error('does not fit')
    if (i > 0) times.apply.push(performance.now() - t)
  }
  for (const [k, v] of Object.entries(times)) {
    v.sort((a, b) => a - b)
    console.log(`${k.padEnd(6)} p50 ${v[Math.floor(v.length / 2)].toFixed(1)} ms, p95 ${v[Math.min(v.length - 1, Math.floor(v.length * 0.95))].toFixed(1)} ms${size[k] ? `; ${size[k]}` : ''}`)
  }
  for (const n of VIEWERS) {
    const got: [wall: number, busy: number][] = []
    for (let i = 0; i <= N; i++) {
      const ask = async (u: (typeof people)[number], since: string) => (await app.inject({ method: 'GET', url: `/api${url}?since=${since}`, headers: { cookie: u.cookie } })).json()
      const revs = await Promise.all(people.slice(0, n).map((u) => ask(u, '0')))
      await call('PATCH', `/pages/${row}/props`, { props: { pts: 200_000 + n * 1000 + i } })
      const [t, e] = [performance.now(), performance.eventLoopUtilization()]
      const all = await Promise.all(people.slice(0, n).map((u, k) => ask(u, revs[k].rev)))
      const wall = performance.now() - t
      if (all.some((a) => a.delta?.rows.length !== 1)) throw new Error('expected one row')
      if (i > 0) got.push([wall, performance.eventLoopUtilization(e).active])
    }
    const mid = (k: 0 | 1) => got.map((x) => x[k]).sort((a, b) => a - b)[Math.floor(got.length / 2)]
    console.log(`${n} at once: p50 ${mid(0).toFixed(1)} ms, the server busy for ${mid(1).toFixed(1)} ms of it`)
  }
  await app.close()
  await closeDb()
}
main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
