// When a note was changed, next to who changed it (docs/adr/2871-*): find_context, section reads and
// search say the day; a section older than its page's last edit says its own.
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-editdates-${process.pid}`

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] edit dates in agent output', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('../context/changeLog')
  const { estimateTokens } = await import('../context/tokens')
  const collab = await import('../collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  let mcp: Awaited<ReturnType<typeof h.connectMcp>>
  let wsId: string
  let old: string
  const year = new Date().getUTCFullYear()
  const today = new Date().toISOString().slice(5, 10)
  // text of the size notes have, so the cost below is a real share
  const body = (word: string) => `The ${word} runs from the release branch. ${'Check the queue, wait for the workers to drain and post the result in the team channel before you go on. '.repeat(5)}`
  const make = async (title: string, markdown: string) => {
    const r = await mcp.tool('create_page', { workspaceId: wsId, title, markdown })
    assert.equal(r.isError, false, r.text)
    await drainChangeLog()
    return (JSON.parse(r.text) as { id: string }).id
  }
  /** every logged change of a page, and the page, moved to another day */
  const backdate = async (id: string, at: string) => {
    await db.execute(sql`UPDATE page_changes SET changed_at = ${at}::timestamptz WHERE page_id = ${id}`)
    await db.execute(sql`UPDATE pages SET updated_at = ${at}::timestamptz WHERE id = ${id}`)
  }
  const patch = async (id: string, section: string, markdown: string) => {
    const r = await mcp.tool('patch_section', { pageId: id, section, mode: 'append', markdown })
    assert.equal(r.isError, false, r.text)
    await drainChangeLog()
  }

  before(async () => {
    const ann = await h.makeUser('Ann')
    wsId = (await h.makeWorkspace(ann)).id
    mcp = await h.connectMcp(app, { ...ann, via: 'Test Agent' }, await h.mintToken(ann))
    old = await make('Deploy window', `## Window\n\n${body('zeppelin deploy')}\n\n## Contacts\n\n${body('contact list')}`)
    await backdate(old, `${year - 1}-09-03T12:00:00Z`)
  })
  after(() => mcp.close())

  const find = async (query: string) => (await mcp.tool('find_context', { query, workspaceId: wsId })).text

  it('find_context: the day of the last edit, next to who made it', async () => {
    assert.match(await find('zeppelin deploy'), new RegExp(`; edited by Ann via Test Agent ${year - 1}-09-03[;)]`))
    assert.equal(await find('zeppelin deploy'), await find('zeppelin deploy'), 'byte-identical')
  })

  it('a section untouched by a later edit keeps its own day', async () => {
    await patch(old, 'contacts', 'Call Kim first.')
    assert.match(await find('zeppelin deploy'), new RegExp(`; edited by Ann via Test Agent ${today}, section ${year - 1}-09-03[;)]`))
    // the edited one is as new as the page
    assert.match(await find('call Kim first'), new RegExp(`; edited by Ann via Test Agent ${today}[;)]`))
    const one = (await mcp.tool('read_page', { pageId: old, section: 'window' })).text
    assert.match(one, new RegExp(`^\\(page ${old.slice(0, 8)}; §window v=[0-9a-f]+\\)\ncan: .*\nedited: ${year - 1}-09-03$`, 'm'))
    const two = (await mcp.tool('read_page', { pageId: old, section: '§window §contacts' })).text
    assert.match(two, new RegExp(`^edited: ${year - 1}-09-03 §window; ${today} §contacts$`, 'm'))
    assert.match(two, /^§window v=[0-9a-f]+$/m) // clients read the version at the end of these lines
  })

  it('once the log is pruned: the page\'s own date, and "earlier" for a section it no longer covers', async () => {
    const id = await make('Pruned', `## One\n\n${body('quokka')}\n\n## Two\n\n${body('wallaby')}`)
    await db.execute(sql`DELETE FROM page_changes WHERE page_id = ${id}`)
    await db.execute(sql`UPDATE pages SET updated_at = ${`${year - 1}-10-02T12:00:00Z`}::timestamptz WHERE id = ${id}`)
    assert.match(await find('quokka'), new RegExp(`; edited ${year - 1}-10-02[;)]`))
    await patch(id, 'two', 'A new line.')
    assert.match(await find('quokka'), new RegExp(`; edited by Ann via Test Agent ${today}, section earlier[;)]`))
    assert.match((await mcp.tool('read_page', { pageId: id, section: 'one' })).text, new RegExp(`^edited: before ${today}$`, 'm'))
  })

  it('search: the day last on each line; JSON has the whole date', async () => {
    const t = (await mcp.tool('search', { query: 'Deploy window', workspaceId: wsId })).text
    assert.match(t, new RegExp(`^${old.slice(0, 8)} \\| Deploy window \\| ${today}$`, 'm'))
    const j = JSON.parse((await mcp.tool('search', { query: 'Deploy window', workspaceId: wsId, format: 'json' })).text) as { results: { updated: string }[] }
    assert.equal(j.results[0].updated, `${year}-${today}`)
  })

  it('costs less than 3% of an answer', async () => {
    const names = ['billing', 'search', 'mail', 'uploads', 'exports', 'webhooks', 'sync', 'calendar']
    for (const n of names) await make(`Runbook ${n}`, `## Steps for ${n}\n\n${body(`narwhal ${n}`).replaceAll('queue', `${n} queue`)}\n\n## Notes\n\n${body(`${n} notes`)}`)
    const share = (t: string, dates: RegExp) => {
      const without = t.replace(dates, '')
      assert.notEqual(without, t)
      return { with: estimateTokens(t), without: estimateTokens(without) }
    }
    const day = `(?:\\d{4}-)?\\d\\d-\\d\\d`
    const all = {
      find_context: share(await find('narwhal'), new RegExp(` ${day}(?:, section (?:${day}|earlier))?(?=[;)])`, 'g')),
      'read_page section': share((await mcp.tool('read_page', { pageId: old, section: 'window' })).text, new RegExp(`^edited: ${day}\n`, 'gm')),
      search: share((await mcp.tool('search', { query: 'narwhal', workspaceId: wsId })).text, new RegExp(` \\| ${day}$`, 'gm')),
    }
    for (const [k, v] of Object.entries(all)) console.log(`[edit dates] ${k}: ${v.without} → ${v.with} tok (+${((100 * (v.with - v.without)) / v.without).toFixed(1)}%)`)
    for (const k of ['find_context', 'read_page section'] as const) assert.ok(all[k].with / all[k].without < 1.03, k)
    // a search line is about 30 tokens and the day 2 of them; over the three together it stays small
    const sum = Object.values(all).reduce((a, v) => ({ with: a.with + v.with, without: a.without + v.without }), { with: 0, without: 0 })
    assert.ok(sum.with / sum.without < 1.03, JSON.stringify(all))
  })
})
