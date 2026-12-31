/**
 * What pages only some roles see cost (docs/adr/3013-*): the page list, search, one page, a new page and a move,
 * for a member and the owner, in one workspace of `--pages` pages without limits, with one limited folder, and with
 * `--limits` limits. In-process app, sequential, warm.
 *
 *   cd apps/server && DATABASE_URL=postgres://…/<scratch db> npx tsx scripts/page-limits-bench.ts [--pages 5000] [--limits 100] [--n 60]
 *
 * `--plain`: only the first part, for the code from before (same data, no roles there).
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limits-bench-${process.pid}`
import { performance } from 'node:perf_hooks'
import { sql } from 'drizzle-orm'

const arg = (name: string, d: number) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? Number(process.argv[i + 1]) : d
}
const PAGES = arg('pages', 5_000)
const LIMITS = arg('limits', 100)
const N = arg('n', 60)
const PLAIN = process.argv.includes('--plain')
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]
const fmt = (xs: number[]) => `p50 ${pct(xs, 50).toFixed(2)} p95 ${pct(xs, 95).toFixed(2)}`

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { db, closeDb } = await import('../src/db/index')
  const app = await h.buildTestApp()
  const [owner, kim] = [await h.makeUser('Owner'), await h.makeUser('Kim')]
  const ws = (await h.makeWorkspace(owner, [kim])).id
  // ids that can be worked out again, in the form of random ones (the routes take no others)
  const uid = (key: ReturnType<typeof sql>) => sql`overlay(overlay(md5(${ws} || ${key}) placing '4' from 13) placing '8' from 17)::uuid`
  // folders of 50 pages, each in ten chains of five
  await db.execute(sql`
    INSERT INTO pages (id, workspace_id, title, kind, created_by, sort_order)
    SELECT ${uid(sql`'f' || f`)}, ${ws}, 'folder ' || f, 'folder', ${owner.id}, f FROM generate_series(0, ${Math.ceil(PAGES / 50) - 1}) f`)
  for (let depth = 0; depth < 5; depth++) {
    await db.execute(sql`
      INSERT INTO pages (id, workspace_id, parent_id, title, created_by, sort_order)
      SELECT ${uid(sql`'p' || i`)}, ${ws}, CASE WHEN i % 5 = 0 THEN ${uid(sql`'f' || (i / 50)`)} ELSE ${uid(sql`'p' || (i - 1)`)} END, 'report number ' || i, ${owner.id}, i
        FROM generate_series(0, ${PAGES - 1}) i WHERE i % 5 = ${depth}`)
  }
  await db.execute(sql`INSERT INTO page_texts (page_id, text) SELECT id, title || ' quarterly value plan ' || md5(id::text) FROM pages WHERE workspace_id = ${ws}`)
  await db.execute(sql`ANALYZE`)
  const id = async (key: string) => ((await db.execute(sql`SELECT ${uid(sql`${key}::text`)} AS id`)) as unknown as { id: string }[])[0].id
  const deep = await id('p4')
  const [spot, a, b] = [await id('p104'), await id('f1'), await id('f3')]

  const ask = async (u: typeof owner, method: string, url: string, payload?: object) => {
    const t0 = performance.now()
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
    const ms = performance.now() - t0
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body}`)
    return ms
  }
  const measure = async (what: string) => {
    const [{ rows, hidden }] = (await db.execute(PLAIN ? sql`SELECT count(*)::int AS rows, 0 AS hidden FROM pages WHERE workspace_id = ${ws}` : sql`
      SELECT count(*)::int AS rows, count(*) FILTER (WHERE id IN (SELECT inkling_limits_hide(${kim.id}::uuid)))::int AS hidden FROM pages WHERE workspace_id = ${ws}`)) as unknown as { rows: number; hidden: number }[]
    console.log(`\n${what}: ${rows} pages, ${hidden} hidden from the member`)
    const ways: [string, (u: typeof owner, i: number) => Promise<number>][] = [
      ['page list', (u) => ask(u, 'GET', `/workspaces/${ws}/pages`)],
      ['search', (u, i) => ask(u, 'GET', `/workspaces/${ws}/search?q=report%20${i % 90}`)],
      ['one page', (u) => ask(u, 'GET', `/pages/${deep}/outline`)],
      ['new page', (_u, i) => ask(owner, 'POST', '/pages', { workspaceId: ws, title: `new ${i}`, parentId: deep })],
      ['move of 5', (_u, i) => ask(owner, 'PATCH', `/pages/${spot}`, { parentId: i % 2 ? a : b })],
    ]
    for (const [name, run] of ways) {
      const by: string[] = []
      for (const [who, u] of [['owner', owner], ['member', kim]] as const) {
        if (who === 'member' && (name === 'new page' || name === 'move of 5')) continue
        const xs: number[] = []
        for (let i = -8; i < N; i++) {
          const ms = await run(u, Math.abs(i))
          if (i >= 0) xs.push(ms)
        }
        by.push(`${who} ${fmt(xs)}`)
      }
      console.log(`  ${name.padEnd(10)} ${by.join('   ')}`)
    }
  }

  await measure('no limit')
  if (!PLAIN) {
    const [role] = (await db.execute(sql`INSERT INTO workspace_roles (workspace_id, name) VALUES (${ws}, 'Execs') RETURNING id`)) as unknown as { id: string }[]
    const limit = async (from: number, to: number) => {
      const t0 = performance.now()
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          WITH l AS (INSERT INTO page_limits (page_id, workspace_id) SELECT ${uid(sql`'f' || f`)}, ${ws} FROM generate_series(${from}::int, ${to}::int) f RETURNING id)
          INSERT INTO page_limit_roles (limit_id, role_id) SELECT id, ${role.id} FROM l`)
        await tx.execute(sql`SELECT inkling_limits_settle(${uid(sql`'f' || f`)}) FROM generate_series(${from}::int, ${to}::int) f`)
      })
      console.log(`\nlimiting ${to - from + 1} folders of 50 pages: ${(performance.now() - t0).toFixed(1)} ms`)
      await db.execute(sql`ANALYZE`)
    }
    await limit(5, 5)
    await measure('1 limit')
    const last = Math.min(4 + LIMITS, Math.ceil(PAGES / 50) - 1)
    if (last > 5) await limit(6, last)
    await measure(`${last - 4} limits`)
  }
  await app.close()
  await closeDb()
  process.exit(0)
}
void main()
