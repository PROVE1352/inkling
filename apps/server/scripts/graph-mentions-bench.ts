/**
 * Title mentions of the graph view at size (docs/adr/2631-*): the first reading of a workspace's texts,
 * the readings after it, and one after a page is renamed. Not part of CI.
 *
 *   cd apps/server
 *   DATABASE_URL=postgres://…/scratch node --expose-gc --import tsx scripts/graph-mentions-bench.ts [--pages 5000]
 *
 * Fills a migrated SCRATCH database (never cleaned up) with one workspace: the evaluation wiki
 * (evalSet.ts, padded) and N other pages, of which 30 % hold 1–5 links and 38 % write another page's
 * title without a link (the shares measured on a running instance).
 */
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-mentionsbench-${process.pid}`

import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { sql } from 'drizzle-orm'

const at = process.argv.indexOf('--pages')
const PAGES = at > 0 ? Number(process.argv[at + 1]) : 5000

let seed = 11
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) >>> 0
  return (seed >>> 8) % n
}
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]

async function build() {
  const h = await import('../src/mcpTools/testHarness')
  const { db } = await import('../src/db/index')
  const schema = await import('../src/db/schema')
  const { ALL_EVAL_PAGES, padPages, fillerText } = await import('../src/context/evalSet')
  const { reindexPageLinks } = await import('../src/md/linkIndex')
  const { reindexPageText } = await import('../src/md/textIndex')
  const { blocksToStateBuffer } = await import('../src/md/convert')
  const app = await h.buildTestApp()
  const owner = await h.makeUser('mentionsbench')
  const mcp = await h.connectMcp(app, owner, await h.mintToken(owner))
  const ws = await h.makeWorkspace(owner, [], 'bench mentions')
  const known: { id: string; title: string }[] = []
  for (const p of padPages(ALL_EVAL_PAGES)) {
    const r = await mcp.tool('create_page', { workspaceId: ws.id, title: p.title, markdown: p.markdown })
    if (r.isError) throw new Error(r.text)
    known.push({ id: JSON.parse(r.text).id, title: p.title })
  }
  const vocab = 'deploy rollback backup retention schedule restore paging incident severity limit requests minute plan price member flag rollout search index latency cache session database migration'.split(' ')
  const vocabKo = '배포 롤백 백업 보존 일정 복구 장애 등급 호출 회의 결정 출시 검색 인덱스 지연 캐시 세션 연결 권한 승인 디자인 성능 정리 대비'.split(' ')
  for (let i = 0; i < PAGES; i += 200) {
    const rows = await db
      .insert(schema.pages)
      .values(Array.from({ length: Math.min(200, PAGES - i) }, (_, j) => ({ workspaceId: ws.id, title: `Note ${i + j} ${pick(vocab)}`, createdBy: owner.id })))
      .returning({ id: schema.pages.id, title: schema.pages.title })
    known.push(...rows)
    for (const [j, r] of rows.entries()) {
      const ko = rnd(3) === 0
      const links = rnd(100) < 30 ? 1 + rnd(5) : 0
      const mentions = rnd(100) < 38
      const blocks: unknown[] = []
      for (let s = 0, sections = 3 + rnd(4); s < sections; s++) {
        blocks.push({ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: ko ? '결정 사항' : 'Decisions', styles: {} }] })
        for (let para = 0; para < 2; para++) {
          const words = Array.from({ length: 10 }, () => pick(ko ? vocabKo : vocab)).join(' ')
          const content: unknown[] = [{ type: 'text', text: `${fillerText(i + j + s + para, 30, ko)} ${words}`, styles: {} }]
          if (mentions && s === 1 && para === 0) content.push({ type: 'text', text: ` ${pick(known).title}.`, styles: {} })
          if (s < links && para === 0) {
            const t = pick(known)
            content.push({ type: 'text', text: ' ', styles: {} }, { type: 'link', href: `/w/${ws.id}/p/${t.id}`, content: [{ type: 'text', text: t.title, styles: {} }] })
          }
          blocks.push({ type: 'paragraph', content })
        }
      }
      await db.insert(schema.pageDocs).values({ pageId: r.id, state: blocksToStateBuffer(blocks as never) })
      await reindexPageLinks(r.id, blocks as never)
      await reindexPageText(r.id, blocks as never)
    }
  }
  for (const t of ['pages', 'page_links', 'page_texts']) await db.execute(sql.raw(`ANALYZE ${t}`))
  return { app, owner, ws: ws.id, renamed: known[0] }
}

async function main() {
  const { app, owner, ws, renamed } = await build()
  const { db } = await import('../src/db/index')
  const { titleHits, mentionIndexStats, _resetMentionIndex } = await import('../src/mentionIndex')
  const { createSession, SESSION_COOKIE } = await import('../src/auth')
  const time = async (n: number, f: () => Promise<unknown>) => {
    const xs: number[] = []
    for (let i = 0; i < n; i++) {
      const s = performance.now()
      await f()
      xs.push(performance.now() - s)
    }
    xs.sort((a, b) => a - b)
    return `p50 ${xs[Math.floor(n / 2)].toFixed(1)} ms, p95 ${xs[Math.min(n - 1, Math.floor(n * 0.95))].toFixed(1)} ms`
  }
  const [size] = (await db.execute(sql`SELECT count(*)::int AS pages, sum(length(t.text))::bigint AS chars FROM pages p JOIN page_texts t ON t.page_id = p.id WHERE p.workspace_id = ${ws}`)) as unknown as { pages: number; chars: string }[]
  console.log(`${size.pages} pages with text, ${(Number(size.chars) / 1e6).toFixed(1)} M characters`)
  _resetMentionIndex()
  const loop = monitorEventLoopDelay({ resolution: 5 })
  global.gc?.()
  const heap = process.memoryUsage().heapUsed
  loop.enable()
  const s = performance.now()
  await titleHits(ws)
  const first = performance.now() - s
  loop.disable()
  global.gc?.()
  console.log(`first reading: ${first.toFixed(0)} ms, ${mentionIndexStats.texts} texts, longest event-loop pause ${(loop.max / 1e6).toFixed(0)} ms, heap +${((process.memoryUsage().heapUsed - heap) / 1e6).toFixed(1)} MB`)
  console.log(`nothing changed: ${await time(20, () => titleHits(ws))}`)
  let k = 0
  console.log(`one page renamed: ${await time(10, async () => {
    await db.execute(sql`UPDATE pages SET title = ${`Magpie edition ${k++}`} WHERE id = ${renamed.id}`)
    await titleHits(ws)
  })}`)
  await db.execute(sql`UPDATE pages SET title = ${renamed.title} WHERE id = ${renamed.id}`)
  const cookie = `${SESSION_COOKIE}=${(await createSession(owner.id)).token}`
  const get = (url: string) => app.inject({ method: 'GET', url, headers: { cookie } })
  const mentions = (await get(`/api/workspaces/${ws}/graph/mentions`)).json() as { edges: unknown[] }
  console.log(`${mentions.edges.length} mentions`)
  console.log(`GET /graph: ${await time(20, () => get(`/api/workspaces/${ws}/graph`))}`)
  console.log(`GET /graph/mentions: ${await time(20, () => get(`/api/workspaces/${ws}/graph/mentions`))}`)
  process.exit(0)
}
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
