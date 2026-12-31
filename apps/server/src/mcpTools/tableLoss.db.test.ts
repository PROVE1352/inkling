// An agent's write that takes rows out of a table says so in its answer (docs/adr/3122-*).
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/mcpTools/tableLoss.db.test.ts
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { tableLoss, tableLossLine } from '../context/tableLoss'

const HAS_DB = !!process.env.DATABASE_URL

describe('what is worth saying about rows', () => {
  const say = (a: [number, number], b: [number, number]) => tableLossLine(tableLoss({ tables: a[0], rows: a[1] }, { tables: b[0], rows: b[1] }))
  it('three rows or a whole table; not more rows, the same, or one or two fewer', () => {
    assert.match(say([12, 99], [12, 81])!, /^table rows: 99 -> 81 /)
    assert.match(say([12, 99], [12, 96])!, /^table rows: 99 -> 96 /)
    assert.match(say([2, 11], [1, 9])!, /^tables: 2 -> 1, table rows: 11 -> 9 /)
    assert.match(say([1, 4], [0, 0])!, /^tables: 1 -> 0, table rows: 4 -> 0 /)
    for (const [a, b] of [[[1, 9], [1, 9]], [[1, 9], [1, 20]], [[1, 9], [1, 8]], [[1, 9], [1, 7]], [[2, 9], [1, 9]], [[0, 0], [1, 5]]] as [[number, number], [number, number]][]) assert.equal(say(a, b), null)
  })
})

describe('[db] rows lost by an agent write', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { closeDb } = await import('../db/index')
  const collab = await import('../collab')
  const { reindexPageChunks } = await import('../context/chunkIndex')
  const app = await h.buildTestApp()
  let kim: Awaited<ReturnType<typeof h.makeUser>>
  let ws: string
  let A: Awaited<ReturnType<typeof h.connectMcp>>
  before(async () => {
    kim = await h.makeUser('Kim')
    ws = (await h.makeWorkspace(kim)).id
    A = await h.connectMcp(app, kim, await h.mintToken(kim, 'notes', 'Claude'), { user: { ...kim, via: 'Claude' } })
  })
  after(async () => {
    await A.close()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  const table = (name: string, rows: number) => ['| No | What |', '| --- | --- |', ...Array.from({ length: rows - 1 }, (_, i) => `| ${i + 1} | ${name} ${i + 1} |`)].join('\n')
  const body = (a: number, b: number) => [`## One\n\n${a ? table('a', a) : 'gone'}`, `## Two\n\n${b ? table('b', b) : 'gone'}`, '## End\n\nlast'].join('\n\n')
  const page = async (a = 20, b = 10) => {
    const { markdownToBlocks } = await import('../md/convert')
    const blocks = await markdownToBlocks(body(a, b), () => null)
    const p = await h.makeDocPage(ws, kim.id, 'Tables', blocks)
    await reindexPageChunks(p.id, blocks)
    return p.id
  }
  const version = async (id: string, name: string) => new RegExp(`§?${name}\\b[^\\n]*v=([0-9a-f]+)`).exec((await A.tool('read_page', { pageId: id, outline: true })).text)![1]
  const replace = async (id: string, markdown: string) => {
    const base = /- version: ([0-9a-f]+)/.exec((await A.tool('read_page', { pageId: id, full: true })).text)![1]
    const r = await A.tool('update_page', { pageId: id, mode: 'replace', markdown, baseVersion: base })
    assert.equal(r.isError, false, r.text)
    return r.text
  }

  it('update_page', async () => {
    const id = await page()
    assert.match(await replace(id, body(12, 10)), /^table rows: 30 -> 22 \(on the whole page\)\. If you did not mean to/m)
    assert.doesNotMatch(await replace(id, body(12, 10)), /table rows/, 'the same again')
    assert.doesNotMatch(await replace(id, body(11, 9)), /table rows/, 'two rows are an ordinary edit')
    assert.doesNotMatch(await replace(id, body(30, 9)), /table rows/, 'more')
    assert.match(await replace(id, body(30, 0)), /^tables: 2 -> 1, table rows: 39 -> 30 /m)
    assert.doesNotMatch((await A.tool('update_page', { pageId: id, mode: 'append', markdown: 'more' })).text, /table rows/)
  })

  it('patch_section: written, deleted, one text of it; a conflict says nothing of rows', async () => {
    const id = await page()
    const patch = async (args: object) => A.tool('patch_section', { pageId: id, ...args })
    const stale = await version(id, 'one')
    const r = await patch({ section: 'one', mode: 'replace', baseVersion: stale, markdown: table('a', 5) })
    assert.match(r.text, /^Done \(replace\)/)
    assert.match(r.text, /^table rows: 30 -> 15 /m)
    const again = await patch({ section: 'one', mode: 'replace', baseVersion: stale, markdown: 'x' })
    assert.equal(again.isError, true)
    assert.doesNotMatch(again.text, /table rows:/)
    assert.doesNotMatch((await patch({ section: 'two', mode: 'append', markdown: 'a line' })).text, /table rows/)
    assert.doesNotMatch((await patch({ section: 'two', mode: 'replace', find: 'b 3', markdown: 'b three' })).text, /table rows/)
    assert.match((await patch({ section: 'two', mode: 'delete', baseVersion: await version(id, 'two') })).text, /^tables: 2 -> 1, table rows: 15 -> 5 /m)
  })

  it('patch_sections: rows moved to another section of the page are not lost', async () => {
    const id = await page()
    const both = async (a: number, b: number) =>
      (await A.tool('patch_sections', { pageId: id, edits: [{ section: 'one', mode: 'replace', baseVersion: await version(id, 'one'), markdown: table('a', a) }, { section: 'two', mode: 'replace', baseVersion: await version(id, 'two'), markdown: table('b', b) }] })).text
    assert.doesNotMatch(await both(10, 20), /table rows/)
    const r = await both(10, 4)
    assert.match(r, /^Done: 2 edits/)
    assert.match(r, /^table rows: 30 -> 14 /m)
  })

  it('a suggestion writes nothing and says nothing', async () => {
    const id = await page()
    const r = await A.tool('patch_section', { pageId: id, section: 'one', mode: 'replace', baseVersion: await version(id, 'one'), markdown: 'x', suggest: true })
    assert.equal(r.isError, false, r.text)
    assert.doesNotMatch(r.text, /table rows/)
  })
})
