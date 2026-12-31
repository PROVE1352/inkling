/**
 * Reading a page of tables (docs/adr/3120-*, 3121-*). Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/scratch node --import tsx scripts/table-page-bench.ts [--phases] [--label x]
 *
 * An invented page of the size a team worked on: 12 tables with 99 rows of 7 columns, about 13,000
 * characters. Reports each step of a conversion on its own, then the version preview and comparison
 * (first and again), and six MCP reads at once with a light request running beside them.
 * Creates its own user, workspace and page in a migrated SCRATCH database and never cleans up.
 * --phases stops before the database. --src names another copy of src/ next to this one (an older
 * version, `git archive <commit> apps/server/src`), to run both under the same conditions.
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-tablepage-bench-${process.pid}`

import { performance } from 'node:perf_hooks'
import * as Y from 'yjs'

const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const LABEL = arg('--label') ?? 'run'
const SRC = arg('--src') ?? 'src'
const N = Number(process.env.N || 15)

const conv = (await import(`../${SRC}/md/convert`)) as typeof import('../src/md/convert')
const { displayOps } = (await import(`../${SRC}/context/diff`)) as typeof import('../src/context/diff')
const { scanInjection } = (await import(`../${SRC}/context/injectionScan`)) as typeof import('../src/context/injectionScan')
const { getServerEditor } = (await import(`../${SRC}/md/editor`)) as typeof import('../src/md/editor')
const { chunkBlocks } = (await import(`../${SRC}/context/chunker`)) as typeof import('../src/context/chunker')
const { applyStoredState } = (await import(`../${SRC}/yState`)) as typeof import('../src/yState')

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return +s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)].toFixed(1)
}
const log = (name: string, xs: number[]) => console.log(`${LABEL} ${name.padEnd(44)} p50 ${pct(xs, 0.5)}  p95 ${pct(xs, 0.95)}  max ${pct(xs, 1)}  n ${xs.length}`)

let seed = 7
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
const WORDS = ['실험', '결과', '일정', '담당', '검토', '예산', '초안', '완료', '회의', '자료', 'draft', 'owner', 'review', 'plan', 'risk', 'v2', '3월', '확인']
const words = (n: number) => Array.from({ length: n }, () => WORDS[Math.floor(rnd() * WORDS.length)]).join(' ')
const t = (text: string, styles = {}) => [{ type: 'text', text, styles }]

function tablePage(edit = 0): Record<string, unknown>[] {
  seed = 7
  const out: Record<string, unknown>[] = [{ type: 'paragraph', content: t(words(30)) }]
  for (let s = 0; s < 12; s++) {
    out.push({ type: 'heading', props: { level: 2 }, content: t(`${s + 1}. ${words(3)}`) })
    out.push({ type: 'paragraph', content: t(words(25)) })
    const rows = Array.from({ length: s < 3 ? 9 : 8 }, (_, i) => ({
      cells: Array.from({ length: 7 }, (_, c) => t(`${words(i === 0 ? 1 : 4)}${i > 0 && c === 1 && i <= edit ? ` edited ${edit}` : ''}`, c === 0 ? { bold: true } : {})),
    }))
    out.push({ type: 'table', content: { type: 'tableContent', rows } })
  }
  return out
}

const state = conv.blocksToStateBuffer(tablePage() as never)
const time = async (name: string, fn: () => unknown, n = N) => {
  for (let i = 0; i < 3; i++) await fn()
  const xs: number[] = []
  for (let i = 0; i < n; i++) {
    const at = performance.now()
    await fn()
    xs.push(performance.now() - at)
  }
  log(name, xs)
}

const blocks = conv.stateToBlocks(state)
const md = (await conv.blocksToMarkdown(blocks, { assetMode: 'absolute' })).markdown
const md2 = (await conv.blocksToMarkdown(tablePage(2) as never, { assetMode: 'absolute' })).markdown
console.log(`${LABEL} page: state ${state.length} bytes, Markdown ${md.length} chars, text ${chunkBlocks(blocks).reduce((n, c) => n + c.text.length, 0)} chars`)
const editor = getServerEditor()
await time('Yjs: apply the state', () => applyStoredState(new Y.Doc(), state))
await time('Yjs state → blocks (with apply)', () => conv.stateToBlocks(state))
await time('structuredClone', () => structuredClone(blocks))
await time('blocks → HTML (BlockNote)', () => editor.blocksToHTMLLossy(blocks as never))
await time('blocks → HTML → Markdown (BlockNote)', () => editor.blocksToMarkdownLossy(blocks as never))
await time('blocksToMarkdown (all of it)', () => conv.blocksToMarkdown(blocks, { assetMode: 'absolute', notation: 'agent' }))
await time('line diff for display', () => displayOps(md, md2))
await time('injection scan of the body', () => scanInjection(md))
await time('chunker', () => chunkBlocks(blocks))
if (process.argv.includes('--phases')) process.exit(0)

const h = (await import(`../${SRC}/mcpTools/testHarness`)) as typeof import('../src/mcpTools/testHarness')
const { db, closeDb } = (await import(`../${SRC}/db/index`)) as typeof import('../src/db/index')
const schema = (await import(`../${SRC}/db/schema`)) as typeof import('../src/db/schema')
const collab = (await import(`../${SRC}/collab`)) as typeof import('../src/collab')
const snap = (await import(`../${SRC}/snapshotStore`)) as typeof import('../src/snapshotStore')
const docWrite = (await import(`../${SRC}/md/docWrite`)) as typeof import('../src/md/docWrite')
const docIndexer = (await import(`../${SRC}/docIndexer`)) as typeof import('../src/docIndexer')
let round = 0

const app = await h.buildTestApp()
const owner = await h.makeUser('tables')
const ws = await h.makeWorkspace(owner, [])
const page = await h.makeDocPage(ws.id, owner.id, 'Tables', tablePage() as never)
const small = await h.makeDocPage(ws.id, owner.id, 'Small', [{ type: 'paragraph', content: t('hello') }] as never)
const sids: string[] = []
for (let i = 1; i <= 8; i++) {
  const s = conv.blocksToStateBuffer(tablePage(i % 8) as never)
  await snap.createSnapshot(page.id, { state: s }, `v${i}`, owner.id)
}
for (const r of await db.select({ id: schema.pageSnapshots.id, pageId: schema.pageSnapshots.pageId }).from(schema.pageSnapshots)) if (r.pageId === page.id) sids.push(r.id)

const get = async (url: string) => {
  const at = performance.now()
  const r = await app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: owner.cookie } })
  if (r.statusCode !== 200) throw new Error(`${url}: ${r.statusCode} ${r.body.slice(0, 200)}`)
  return performance.now() - at
}
for (let i = 0; i < 5; i++) await get(`/pages/${small.id}/snapshots`)
const each = async (name: string, url: (sid: string) => string) => {
  const xs: number[] = []
  for (const s of sids) xs.push(await get(url(s)))
  log(name, xs)
}
await each('compare with now, each version once', (s) => `/pages/${page.id}/snapshots/${s}/diff`)
await each('compare with now, again', (s) => `/pages/${page.id}/snapshots/${s}/diff`)
await each('preview, after the comparisons', (s) => `/pages/${page.id}/snapshots/${s}/preview`)

// six reads at once from one connection, and somebody else's light request beside them
const mcp = await h.connectMcp(app, owner, await h.mintToken(owner))
const tool = async (name: string, args: Record<string, unknown>) => {
  const at = performance.now()
  const r = await mcp.tool(name, args)
  if (r.isError) throw new Error(r.text.slice(0, 300))
  return performance.now() - at
}
const reads = async (name: string, one: (i: number) => Promise<number>) => {
  const xs: number[] = []
  const light: number[] = []
  for (let k = 0; k < 6; k++) {
    // another version each round: written, stored and indexed as an edit is
    await docWrite.writeBlocksToDoc(page.id, tablePage(1 + (round++ % 8)) as never, 'replace')
    do await new Promise((r) => setTimeout(r, 300))
    while (!docIndexer.docIndexIdle(page.id))
    let stop = false
    const beside = (async () => {
      while (!stop) {
        light.push(await get(`/pages/${small.id}/backlinks`))
        await new Promise((r) => setTimeout(r, 5))
      }
    })()
    xs.push(...(await Promise.all(Array.from({ length: 6 }, (_, i) => one(i)))))
    stop = true
    await beside
  }
  log(name, xs)
  log(`  a light request beside: ${name}`, light)
}
await reads('6 read_page(full) at once', () => tool('read_page', { pageId: page.id, full: true }))
await reads('6 read_pages at once', () => tool('read_pages', { pageIds: [page.id] }))
await reads('6 sections at once', (i) => tool('read_page', { pageId: page.id, section: `${i + 1}. ` + headingAt(i) }))

function headingAt(i: number): string {
  const b = blocks.filter((x) => x.type === 'heading')[i]
  return ((b.content as { text: string }[])[0].text ?? '').replace(/^\d+\. /, '')
}

await mcp.close()
await app.close()
await collab.hocuspocus.destroy?.()
await closeDb()
process.exit(0)
