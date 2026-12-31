/**
 * Row history benchmark (docs/adr/2820-*). Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/scratch MODE=speed npx tsx scripts/row-history-bench.ts
 *   DATABASE_URL=postgres://…/scratch MODE=size ROWS=10000 EDITS=100000 npx tsx scripts/row-history-bench.ts
 *
 * Creates its own user, workspace and database in a migrated SCRATCH database and never cleans up.
 * speed: one cell (1,200 requests), 500 cells in one request (12), rows added 500 at a time. Uses only APIs from before
 * the history, so it runs against an older tree too; run both in turns.
 * size: EDITS single-cell requests over ROWS rows, then table and index bytes, reading and housekeeping.
 */
import { performance } from 'node:perf_hooks'
process.env.PUBLIC_URL ||= 'https://notes.example.com/'; process.env.DATA_DIR ||= '/tmp/bench'
const h = await import('../src/mcpTools/testHarness'); const { db, closeDb } = await import('../src/db/index'); const { sql } = await import('drizzle-orm')
const { drainChangeLog } = await import('../src/context/changeLog')
const app = await h.buildTestApp(); const u = await h.makeUser('B'); const ws = await h.makeWorkspace(u)
const req = async (m: string, url: string, p?: object) => { const r = await app.inject({ method: m as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(p ? { payload: p } : {}) }); if (r.statusCode >= 300) throw new Error(url + r.body.slice(0, 300)); return r.json() }
const c = (await req('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'T' })).page.id
const F = [{ id: 'st', name: 'Status', type: 'select', options: [0, 1, 2, 3].map((i) => ({ id: `o${i}`, name: `O${i}`, color: 'gray' })) }, { id: 'note', name: 'Note', type: 'text' }, { id: 'n', name: 'N', type: 'number' }, { id: 'due', name: 'Due', type: 'date' }]
await req('PUT', `/pages/${c}/collection/fields`, { fields: F })
const N = Number(process.env.ROWS ?? 2000); const ids: string[] = []; const tAdd = performance.now()
for (let i = 0; i < N; i += 500) ids.push(...(await req('POST', `/pages/${c}/collection/rows/batch`, { rows: Array.from({ length: Math.min(500, N - i) }, (_, j) => ({ title: `Row ${i + j}`, props: { st: 'o0', note: `note ${i + j}`, n: i + j, due: '2027-01-01' } })) })).rows.map((r: { id: string }) => r.id))
const addMs = performance.now() - tAdd
/** The nth edit of a row: another property each time, always a new value. */
const val = (k: number) => { const n = Math.floor(k / 4); return [{ st: `o${n % 4}` }, { note: `memo number ${k} with some words` }, { n: k * 7 }, { due: `2027-0${1 + (n % 9)}-1${n % 10}` }][k % 4] }
const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
if (process.env.MODE === 'speed') {
  const one: number[] = []; const batch: number[] = []
  for (let k = 0; k < 200; k++) await req('PATCH', `/pages/${ids[k]}/props`, { props: val(k) })
  await drainChangeLog(1000)
  for (let k = 0; k < 1200; k++) { const t = performance.now(); await req('PATCH', `/pages/${ids[(k * 7) % N]}/props`, { props: val(k + 1) }); one.push(performance.now() - t) }
  await drainChangeLog(1000)
  for (let k = 0; k < 12; k++) { const t = performance.now(); await req('PATCH', `/pages/${c}/collection/rows/batch`, { rows: ids.slice(0, 500).map((id, i) => ({ id, props: val(k * 3 + i + k) })) }); batch.push(performance.now() - t) }
  console.log(JSON.stringify({ cell: +med(one).toFixed(3), cellMean: +(one.reduce((a, b) => a + b) / one.length).toFixed(3), batch500: +med(batch).toFixed(1), add500: +(addMs / (N / 500)).toFixed(1) }))
} else {
  const E = Number(process.env.EDITS ?? 100_000); const t0 = performance.now(); const conc = 6
  await Promise.all(Array.from({ length: conc }, async (_, w) => { for (let k = w; k < E; k += conc) { await req('PATCH', `/pages/${ids[(k * 7919) % N]}/props`, { props: val(Math.floor(k / N) + (k % N) + 1) }); if (k % 20000 === 0) console.error(k, Math.round(performance.now() - t0)) } }))
  let t = performance.now(); await drainChangeLog(100_000); console.log('queue emptied', (performance.now() - t).toFixed(0), 'ms')
  await db.execute(sql`VACUUM ANALYZE row_changes`)
  const [s] = (await db.execute(sql`SELECT count(*)::int AS lines, pg_table_size('row_changes')::int AS "table", pg_indexes_size('row_changes')::int AS idx, (SELECT sum(pg_column_size(cells))::int FROM row_changes) AS cells, (SELECT avg(pg_column_size(r.*))::int FROM row_changes r) AS row FROM row_changes`)) as unknown as object[]
  console.log(JSON.stringify(s))
  for (const [name, url] of [['database history', `/pages/${c}/row-history`], ['row history', `/pages/${ids[0]}/row-history`]]) { const a: number[] = []; for (let i = 0; i < 30; i++) { const t = performance.now(); await req('GET', url); a.push(performance.now() - t) } console.log(name, med(a).toFixed(1), 'ms') }
  const { purgeRowHistory } = await import('../src/rowHistory/record'); t = performance.now(); console.log('housekeeping, nothing due', await purgeRowHistory(db, new Date(), 90), (performance.now() - t).toFixed(0), 'ms')
  await db.execute(sql`UPDATE row_changes SET at = now() - interval '91 days' WHERE id <= (SELECT min(id) + 49999 FROM row_changes)`); t = performance.now(); console.log('housekeeping, 50,000 lines due', await purgeRowHistory(db, new Date(), 90), (performance.now() - t).toFixed(0), 'ms')
}
await (await import('../src/collab')).destroyCollab(); await app.close(); await closeDb(); process.exit(0)
