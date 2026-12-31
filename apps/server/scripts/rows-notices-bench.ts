/**
 * What an open database costs the server while an agent writes into it (docs/adr/3183-*): WRITES cells one after the other (default 200, one every
 * PAUSE ms, default 100) with VIEWERS people (default 5) who have it open. Three ways, each for SECONDS (default 45) in all: nobody reads
 * (the writes alone), everybody asks every 15 s, and everybody asks when told. Prints the reads, how long the server was busy (event loop), and how
 * long after a write a viewer had it. Needs a migrated scratch DATABASE_URL (it does not clean up). In process; the connections are stand-ins.
 *
 *   cd apps/server && DATABASE_URL=… ROWS=1045 node --import tsx scripts/rows-notices-bench.ts
 */
import { performance } from 'node:perf_hooks'
import { sql } from 'drizzle-orm'

process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-rowsbench-${process.pid}`
const env = (name: string, or: number) => Number(process.env[name] ?? or)
const [ROWS, VIEWERS, WRITES, PAUSE, SECONDS] = [env('ROWS', 1_045), env('VIEWERS', 5), env('WRITES', 200), env('PAUSE', 100), env('SECONDS', 45)]
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const h = await import('../src/mcpTools/testHarness')
  const { db, closeDb } = await import('../src/db/index')
  const { registerHocuspocus } = await import('../src/liveConnections')
  const live = await import('../src/liveChanges')
  const app = await h.buildTestApp()
  const people = await Promise.all(Array.from({ length: VIEWERS + 1 }, (_, i) => h.makeUser(`P${i}`)))
  const [agent, ...viewers] = people
  const ws = (await h.makeWorkspace(agent, viewers)).id
  const call = async (u: (typeof people)[number], method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload: payload as object } : {}) })
    if (r.statusCode >= 300) throw new Error(`${method} ${url}: ${r.statusCode} ${r.body.slice(0, 200)}`)
    return r.json()
  }
  const id = (await call(agent, 'POST', '/pages', { workspaceId: ws, kind: 'collection', title: 'Main' })).page.id as string
  await call(agent, 'PUT', `/pages/${id}/collection/fields`, {
    fields: [{ id: 'st', name: 'Status', type: 'select', options: [{ id: 'a', name: 'A', color: 'gray' }] }, { id: 'n', name: 'N', type: 'number' }, { id: 't', name: 'T', type: 'text' }, { id: 'd', name: 'D', type: 'date' }],
  })
  await db.execute(sql`
    INSERT INTO pages (workspace_id, parent_id, kind, title, sort_order, created_by, props)
    SELECT ${ws}, ${id}, 'doc', 'Row ' || i, i, ${agent.id}, jsonb_build_object('st', 'a', 'n', 0, 't', left(repeat(md5(i::text), 2), 40), 'd', '2026-12-27') FROM generate_series(1, ${ROWS}::int) i`)
  await db.execute(sql`ANALYZE pages`)
  const rows = ((await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${id} ORDER BY sort_order LIMIT ${WRITES}`)) as unknown as { id: string }[]).map((r) => r.id)

  let round = 0
  const run = async (way: 'nobody' | 'clock' | 'told') => {
    round++
    const written = new Map<string, number>()
    const late: number[] = []
    let reads = 0
    let over = false
    const screens = viewers.map((u) => {
      let rev = '0'
      let asking = false
      let more = false
      const ask = async (): Promise<void> => {
        if (over) return
        if (asking) return void (more = true)
        asking = true
        const a = await call(u, 'GET', `/pages/${id}/collection?since=${rev}`)
        reads++
        const now = performance.now()
        for (const r of (a.delta ? a.delta.rows : []) as { id: string; props: { n: number } }[]) if (r.props.n === round && written.has(r.id)) late.push(now - written.get(r.id)!)
        rev = a.rev
        asking = false
        if (more) {
          more = false
          await ask()
        }
      }
      return { u, ask }
    })
    const spread = () => 200 + Math.random() * 300
    if (way === 'told') {
      const documents = new Map(screens.map((s) => [`inbox:${s.u.id}`, { getConnections: () => [{
        context: {},
        sendStateless: (m: string) => {
          if ((JSON.parse(m) as { db?: string[] }).db?.includes(id)) setTimeout(() => void s.ask(), spread())
        },
      }] }]))
      registerHocuspocus({ documents } as never)
      live.startLiveChanges()
      await wait(3_000)
    }
    if (way !== 'nobody') for (const s of screens) await s.ask()
    await wait(1_000)
    reads = 0
    const clocks = way === 'clock' ? screens.map((s) => { const at = setTimeout(() => { void s.ask(); s.u && clocks.push(setInterval(() => void s.ask(), 15_000)) }, Math.random() * 15_000); return at }) : []
    const from = performance.eventLoopUtilization()
    const t0 = performance.now()
    for (const r of rows) {
      await call(agent, 'PATCH', `/pages/${r}/props`, { props: { n: round } })
      written.set(r, performance.now())
      await wait(PAUSE)
    }
    const wrote = performance.now() - t0
    await wait(Math.max(0, SECONDS * 1_000 - wrote))
    const busy = performance.eventLoopUtilization(from).active
    over = true
    for (const c of clocks) clearTimeout(c)
    live.stopLiveChanges()
    await wait(500)
    late.sort((a, b) => a - b)
    const at = (q: number) => (late.length ? `${Math.round(late[Math.floor((late.length - 1) * q)])} ms` : '-')
    console.log(`${way.padEnd(6)} ${ROWS} rows, ${VIEWERS} viewers, ${WRITES} writes in ${(wrote / 1_000).toFixed(0)} s: ${reads} reads, busy ${Math.round(busy)} ms of ${SECONDS} s; a write seen after p50 ${at(0.5)}, p95 ${at(0.95)}, last ${at(1)}`)
  }
  await run('nobody')
  await run('clock')
  await run('told')
  await app.close()
  await closeDb()
}
main().then(() => process.exit(0), (err: unknown) => {
  console.error(err)
  process.exit(1)
})
