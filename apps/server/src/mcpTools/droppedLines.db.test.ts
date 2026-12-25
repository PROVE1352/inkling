// Write tools name the `inkling:` lines they did not take (docs/adr/2794-*), and say nothing otherwise.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/mcpTools/droppedLines.db.test.ts
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] dropped lines in the answers of write tools', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { closeDb } = await import('../db/index')
  const collab = await import('../collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  const ada = await h.makeUser('Ada')
  const ws = await h.makeWorkspace(ada)
  const mcp = await h.connectMcp(app, ada, await h.mintToken(ada, 'notes'))
  const BAD = '<!-- inkling:pageEmbed {"pageId":"Roadmap"} -->'
  const ok = async (name: string, args: Record<string, unknown>) => {
    const r = await mcp.tool(name, args)
    assert.equal(r.isError, false, r.text)
    return r.text
  }

  it('create_page, update_page, patch_section and patch_sections: the write is done and the line is named', async () => {
    const made = await ok('create_page', { workspaceId: ws.id, title: 'Dropped', markdown: `## One\n\nkept text\n\n${BAD}\n\n## Two\n\nx` })
    const answer = JSON.parse(made) as { id: string; dropped: string } // still one JSON object
    assert.match(answer.dropped, /^- line 5, pageEmbed: dropped: pageId is not a full page id$/m)
    const pageId = answer.id
    const read = await ok('read_page', { pageId })
    assert.match(read, /kept text/)
    assert.ok(!read.includes('Roadmap'))
    assert.match(await ok('update_page', { pageId, mode: 'append', markdown: `more\n${BAD}` }), /^- line 2, pageEmbed/m)
    const anchor = 'one'
    assert.match(await ok('patch_section', { pageId, section: anchor, mode: 'append', markdown: '<!-- inkling:chart {"kind":} -->\n\npatched' }), /^- line 1, chart: dropped: the JSON does not parse$/m)
    assert.match(
      await ok('patch_sections', { pageId, edits: [{ section: anchor, mode: 'append', markdown: 'fine' }, { section: 'two', mode: 'append', markdown: `y\n\n${BAD}` }] }),
      /^- edit 2, line 3, pageEmbed/m,
    )
  })

  it('nothing dropped: the answer has no such note', async () => {
    const t = await ok('create_page', { workspaceId: ws.id, title: 'Clean', markdown: 'a\n\n<!-- inkling:chart {} -->' })
    assert.ok(!t.includes('Not everything was taken'), t)
    assert.doesNotThrow(() => JSON.parse(t))
  })

  it('a refused write says why it was refused, not what it would have dropped', async () => {
    const r = await mcp.tool('update_page', { pageId: '00000000-0000-4000-8000-000000000000', mode: 'append', markdown: BAD })
    assert.equal(r.isError, true)
    assert.ok(!r.text.includes('Not everything was taken'))
  })
})
