// Number-only tags indexed before 0.29 go at boot (docs/adr/2802-*).
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] number-only tags', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq } = await import('drizzle-orm')
  const { dropNumberTags, reindexPageTags } = await import('./tagIndex')
  after(() => closeDb())

  it('leave the index and do not come back when the page is indexed again', async () => {
    const owner = await h.makeUser('nt')
    const ws = await h.makeWorkspace(owner)
    const blocks = [{ type: 'paragraph', content: [{ type: 'text', text: '#191919 #ink #2026/12', styles: {} }] }] as never
    const page = await h.makeDocPage(ws.id, owner.id, 'Colors', blocks)
    await db.insert(schema.pageTags).values(['191919', 'ink', '2026/12'].map((tag) => ({ pageId: page.id, tag })))
    const tags = async () => (await db.select().from(schema.pageTags).where(eq(schema.pageTags.pageId, page.id))).map((r) => r.tag).sort()
    assert.ok((await dropNumberTags()) >= 1)
    assert.deepEqual(await tags(), ['2026/12', 'ink'])
    await reindexPageTags(page.id, blocks)
    assert.deepEqual(await tags(), ['2026/12', 'ink'])
  })
})
