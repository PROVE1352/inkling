// Whole pages read and sections written count by the page's size; exports of anything else keep their 20 a
// minute (requestLimit.ts chargePage, docs/adr/3060-*).
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db pageWork
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] work on pages is limited by their size', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb, db } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { call } = await import('./mcpTools/core')
  const { resetRequestLimits } = await import('./requestLimit')

  const app = await h.buildTestApp({ rateLimit: true })
  type Mcp = Awaited<ReturnType<typeof h.connectMcp>>
  const open: Mcp[] = []
  let owner: Awaited<ReturnType<typeof h.makeUser>>
  let ws: string
  let small: string
  let large: string
  let mcp: Mcp
  const connect = async (user = owner) => {
    const m = await h.connectMcp(app, user, await h.mintToken(user))
    open.push(m)
    return m
  }
  const body = (chars: number) =>
    [
      { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text: 'Log', styles: {} }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'word '.repeat(chars / 5), styles: {} }] },
    ] as never
  before(async () => {
    owner = await h.makeUser('Olivia')
    ws = (await h.makeWorkspace(owner)).id
    small = (await h.makeDocPage(ws, owner.id, 'Small', body(100))).id
    large = (await h.makeDocPage(ws, owner.id, 'Large', body(1_200_000))).id
    const [row] = (await db.execute(sql`SELECT octet_length(state) AS n FROM page_docs WHERE page_id = ${large}`)) as unknown as { n: number }[]
    assert.ok(row.n > 1024 * 1024)
  })
  beforeEach(async () => {
    resetRequestLimits()
    mcp = await connect()
  })
  after(async () => {
    for (const m of open) await m.close()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  /** How many of `n` calls, five at a time, were answered with something else than "too many requests". */
  const passed = async (n: number, f: (i: number) => Promise<{ text: string }>) => {
    let ok = 0
    for (let i = 0; i < n; i += 5) for (const r of await Promise.all(Array.from({ length: Math.min(5, n - i) }, (_, j) => f(i + j)))) if (!/RATE_LIMITED/.test(r.text)) ok++
    return ok
  }
  const whole = (m: Pick<Mcp, 'tool'>, pageId: string) => m.tool('read_page', { pageId, full: true })
  /** A request as the tools make it, whether or not one of them makes this one. */
  const request = (m: Pick<Mcp, 'ctx'>, method: 'GET' | 'POST', path: string, body?: unknown) =>
    call(m.ctx, method, `/api/pages/${path}`, body ? { json: body } : {}).then(
      (r) => ({ text: r.body }),
      (e: Error) => ({ text: e.message }),
    )

  it('subagents of one connection read small pages as often as they need', async () => {
    assert.equal(await passed(120, () => whole(mcp, small)), 120)
    const list = await Promise.all(Array.from({ length: 20 }, async (_, i) => (await h.makeDocPage(ws, owner.id, `S${i}`, body(100))).id))
    assert.equal(await passed(40, () => mcp.tool('read_pages', { pageIds: list })), 40, 'lists of small pages too')
  })

  it('a page of 1 MB: 20 whole reads a minute, with read_page and /pages/read together', async () => {
    assert.equal(await passed(15, () => whole(mcp, large)), 15)
    assert.equal(await passed(10, () => request(mcp, 'GET', `read?ids=${large}`)), 5)
    assert.equal(await passed(1, () => whole(mcp, large)), 0)
    const r = await mcp.tool('read_page', { pageId: large, section: 'Log' })
    assert.equal(r.isError, false, 'a section of it is no whole read')
  })

  it('more connections of the same account do not add up without an end; another person is not affected', async () => {
    let ok = 0
    for (let c = 0; c < 6; c++) {
      const m = await connect()
      ok += await passed(21, () => whole(m, large))
    }
    assert.equal(ok, 80, 'four connections\' worth')
    const minho = await h.makeUser('Minho')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${minho.id}, 'member')`)
    assert.equal(await passed(1, async () => whole(await connect(minho), large)), 1)
  })

  it('section writes: 120 a minute for both tools together, 30 each on a page of 1 MB', async () => {
    // The limit comes before the work: a page that has no sections refuses these at once, so they fit into a minute.
    const board = async (chars: number) => (await h.makeDocPage(ws, owner.id, 'Board', body(chars), { kind: 'canvas' })).id
    const edit = { ref: 'Log', mode: 'append', markdown: 'x' }
    const write = (id: string, several: boolean) => request(mcp, 'POST', several ? `${id}/sections` : `${id}/section`, several ? { edits: [edit] } : edit)
    const [few, many] = [await board(100), await board(1_200_000)]
    assert.match((await write(few, false)).text, /editable sections/)
    assert.equal(await passed(125, (i) => write(few, i % 2 === 0)), 119)
    resetRequestLimits()
    assert.equal(await passed(35, () => write(many, false)), 30)
    assert.equal(await passed(35, () => write(many, true)), 30)
  })

  it('zip, plain Markdown and a database as a table keep 20 a minute between them, whatever their size', async () => {
    const rows = await h.makeDocPage(ws, owner.id, 'Rows', [], { kind: 'collection' })
    const ways = [`${small}/export?format=zip`, `${small}/export?format=md`, `${small}/export?format=md&notation=file`, `${small}/export`, `${rows.id}/export?format=md&notation=agent`]
    assert.equal(await passed(25, (i) => request(mcp, 'GET', ways[i % ways.length])), 20)
    assert.equal(await passed(1, () => request(mcp, 'GET', `${small}/export?format=md&notation=agent`)), 1)
  })

  it('a page the caller cannot see answers 404, also when its limit is used up', async () => {
    const stranger = await h.makeUser('Stranger')
    const theirs = await connect(stranger)
    for (let i = 0; i < 25; i++) assert.match((await request(theirs, 'GET', `${large}/export?format=zip`)).text, /not found|NOT_FOUND/i)
  })
})
