/**
 * Deleting a page forever: what looking for other uses of its files costs (docs/adr/2606-*). Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/scratch npx tsx scripts/file-uses-bench.ts [--pages 1000,5000,10000] [--files 1,50] [--runs 3]
 *
 * Creates its own workspaces in a migrated SCRATCH database and never cleans up. Each page has a body of
 * 24 paragraphs, every 5th page a picture of its own, and 4 stored versions. The deleted page holds
 * --files pictures; half of them are used by one other page. Reports, per size, the median of --runs:
 * the first look (no lock), the time the tree lock is held, the same with a deleted page without files,
 * and the longest event-loop stall seen during a purge.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { performance } from 'node:perf_hooks'

process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-file-uses-bench-${process.pid}`
mkdirSync(`${process.env.DATA_DIR}/uploads`, { recursive: true })

const arg = (name: string, or: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : or)
const SIZES = arg('--pages', '1000,5000,10000').split(',').map(Number)
const FILES = arg('--files', '1,50').split(',').map(Number)
const RUNS = Number(arg('--runs', '3'))

const { sql } = await import('drizzle-orm')
const { db, closeDb } = await import('../src/db/index')
const schema = await import('../src/db/schema')
const h = await import('../src/mcpTools/testHarness')
const { blocksToStateBuffer } = await import('../src/md/convert')
const { planFiles, purgeWithPlan } = await import('../src/fileUses')
const { withTreeLock } = await import('../src/pageTree')
type Blocks = Parameters<typeof blocksToStateBuffer>[0]

const image = (id: string) => ({ type: 'image', props: { url: `/files/${id}` } })
const para = (i: number) => ({ type: 'paragraph', content: [{ type: 'text', text: `${i} ${randomUUID()} measured against the baseline, ${randomUUID()}`, styles: {} }] })
const body = (images: string[]) => blocksToStateBuffer([...Array.from({ length: 24 }, (_, i) => para(i)), ...images.map(image)] as unknown as Blocks)
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]

const user = await h.makeUser('fub')
async function addPage(ws: string, state: Buffer, trashed = false) {
  const [p] = await db.insert(schema.pages).values({ workspaceId: ws, title: 'x', createdBy: user.id, deletedAt: trashed ? new Date() : null }).returning({ id: schema.pages.id })
  await db.insert(schema.pageDocs).values({ pageId: p.id, state })
  return p.id
}
async function doomed(ws: string, n: number) {
  const id = await addPage(ws, body([]), true)
  if (n === 0) return id
  const files = await db.insert(schema.files).values(Array.from({ length: n }, () => ({ workspaceId: ws, pageId: id, name: 'a.png', mime: 'image/png', size: 10, createdBy: user.id }))).returning({ id: schema.files.id })
  await db.update(schema.pageDocs).set({ state: body(files.map((f) => f.id)) }).where(sql`page_id = ${id}`)
  await addPage(ws, body(files.slice(0, Math.ceil(n / 2)).map((f) => f.id)))
  return id
}

for (const size of SIZES) {
  const ws = (await h.makeWorkspace(user)).id
  const plain = Array.from({ length: 20 }, () => body([]))
  for (let i = 0; i < size; i += 500) {
    const n = Math.min(500, size - i)
    const rows = await db.insert(schema.pages).values(Array.from({ length: n }, () => ({ workspaceId: ws, title: 'x', createdBy: user.id }))).returning({ id: schema.pages.id })
    const state = (j: number) => (j % 5 === 0 ? body([randomUUID()]) : plain[j % 20])
    await db.insert(schema.pageDocs).values(rows.map((r, j) => ({ pageId: r.id, state: state(j) })))
    for (let v = 0; v < 4; v++) await db.insert(schema.pageSnapshots).values(rows.map((r, j) => ({ pageId: r.id, state: plain[(j + v) % 20] })))
  }
  await db.execute(sql`ANALYZE`)
  const [{ mb }] = (await db.execute(sql`SELECT round(sum(octet_length(state)) / 1048576.0, 1)::text AS mb FROM page_docs d JOIN pages p ON p.id = d.page_id WHERE p.workspace_id = ${ws}`)) as unknown as { mb: string }[]
  for (const n of [0, ...FILES]) {
    const look: number[] = []
    const held: number[] = []
    let stall = 0
    for (let r = 0; r < RUNS; r++) {
      const id = await doomed(ws, n)
      let last = performance.now()
      const beat = setInterval(() => {
        const now = performance.now()
        stall = Math.max(stall, now - last - 5)
        last = now
      }, 5)
      const t0 = performance.now()
      const plan = await planFiles(ws, [id])
      const t1 = performance.now()
      const res = await withTreeLock(ws, async (tx) => {
        const from = performance.now()
        const out = await purgeWithPlan(tx, [id], plan)
        held.push(performance.now() - from)
        return out
      })
      clearInterval(beat)
      look.push(t1 - t0)
      if (res.fileIds.length !== Math.floor(n / 2)) throw new Error(`deleted ${res.fileIds.length} of ${n} files`)
    }
    console.log(`pages ${size} (bodies ${mb} MB, ${size * 4} versions), files ${n}: first look ${median(look).toFixed(0)} ms, lock held ${median(held).toFixed(0)} ms, longest stall ${stall.toFixed(0)} ms`)
  }
}
await closeDb()
process.exit(0)
