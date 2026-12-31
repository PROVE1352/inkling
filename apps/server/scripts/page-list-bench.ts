/**
 * What an open screen gets of the list of pages while somebody writes (docs/adr/3155-*): the whole list against `?since=…`, and the answer
 * when nothing changed. Not part of CI. Needs a migrated scratch DATABASE_URL (it does not clean up). PAGES pages (default
 * 2,000) in folders of 50. In process (app.inject), one viewer. p50 / p95 over N calls each (default 20), one warm-up
 * excluded, the kinds in turn; gzip -6. Then VIEWERS members (default 1,5) ask `?since=…` at the same moment after a change: the time until the
 * last answer, and of that how long the server itself was busy (event loop) and how long it only waited for the database.
 *
 *   cd apps/server && DATABASE_URL=… node --import tsx scripts/page-list-bench.ts
 */
import { performance } from 'node:perf_hooks'
import { gzipSync } from 'node:zlib'

process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-listbench-${process.pid}`
const PAGES = Number(process.env.PAGES ?? 2_000)
const N = Number(process.env.N ?? 20)
const VIEWERS = (process.env.VIEWERS ?? '1,5').split(',').map(Number)

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { db, closeDb } = await import('../src/db/index')
  const { sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  const ann = await h.makeUser('ann')
  const people = [ann, ...(await Promise.all(Array.from({ length: Math.max(...VIEWERS) - 1 }, (_, i) => h.makeUser(`viewer ${i}`))))]
  const ws = await h.makeWorkspace(ann, people.slice(1))
  await db.execute(sql`
    WITH f AS (INSERT INTO pages (workspace_id, kind, title, sort_order, created_by) SELECT ${ws.id}, 'folder', 'Folder ' || i, i, ${ann.id} FROM generate_series(1, ${PAGES}::int / 50) i RETURNING id),
         l AS (SELECT array_agg(id) AS ids FROM f)
    INSERT INTO pages (workspace_id, parent_id, kind, title, icon, sort_order, created_by)
    SELECT ${ws.id}, l.ids[1 + i % array_length(l.ids, 1)], 'doc', 'Notes of the meeting ' || i, '📄', i, ${ann.id} FROM generate_series(1, ${PAGES}::int - ${PAGES}::int / 50) i, l`)
  await db.execute(sql`ANALYZE pages`)
  const [{ id }] = (await db.execute(sql`SELECT id FROM pages WHERE workspace_id = ${ws.id} AND kind = 'doc' LIMIT 1`)) as unknown as { id: string }[]
  const times: Record<string, number[]> = {}
  const size: Record<string, string> = {}
  const url = `/api/workspaces/${ws.id}/pages`
  const timed = async (name: string, i: number, query = '', etag?: string) => {
    const t = performance.now()
    const r = await app.inject({ method: 'GET', url: url + query, headers: { cookie: ann.cookie, ...(etag ? { 'if-none-match': etag } : {}) } })
    const ms = performance.now() - t
    if (r.statusCode >= 400) throw new Error(`${r.statusCode} ${r.body.slice(0, 200)}`)
    if (i > 0) (times[name] ??= []).push(ms)
    size[name] = `${r.statusCode}, ${(r.rawPayload.length / 1024).toFixed(1)} KB, gzip ${(gzipSync(r.rawPayload).length / 1024).toFixed(1)} KB`
    return r
  }
  for (let i = 0; i <= N; i++) {
    const whole = await timed('whole', i)
    await timed('same', i, '', String(whole.headers.etag))
    const { rev } = (await timed('first', i, '?since=0')).json()
    await db.execute(sql`UPDATE pages SET updated_at = now() WHERE id = ${id}`)
    await timed('since', i, `?since=${rev}`)
  }
  for (const [k, v] of Object.entries(times)) {
    v.sort((a, b) => a - b)
    console.log(`${k.padEnd(6)} p50 ${v[Math.floor(v.length / 2)].toFixed(1)} ms, p95 ${v[Math.min(v.length - 1, Math.floor(v.length * 0.95))].toFixed(1)} ms; ${size[k]}`)
  }
  for (const n of VIEWERS) {
    const got: [wall: number, busy: number][] = []
    for (let i = 0; i <= N; i++) {
      const ask = async (u: (typeof people)[number], since: string) => (await app.inject({ method: 'GET', url: `${url}?since=${since}`, headers: { cookie: u.cookie } })).json()
      const revs = await Promise.all(people.slice(0, n).map((u) => ask(u, '0')))
      await db.execute(sql`UPDATE pages SET updated_at = now() WHERE id = ${id}`)
      const [t, e] = [performance.now(), performance.eventLoopUtilization()]
      const all = await Promise.all(people.slice(0, n).map((u, k) => ask(u, revs[k].rev)))
      const wall = performance.now() - t
      if (all.some((a) => a.delta?.rows.length !== 1)) throw new Error('expected one page')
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
