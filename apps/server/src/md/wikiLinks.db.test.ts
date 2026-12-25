// Downloads name links by the target's title now, imports and agent writes find them again, and a
// hidden page's title never leaves (docs/adr/2741-*, KNOWN-ISSUES LINK-7).
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-wikilinks-${process.pid}`

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import type { AnyBlock, LinkInline } from './convert'

const HAS_DB = !!process.env.DATABASE_URL
mkdirSync(path.join(process.env.DATA_DIR!, 'uploads'), { recursive: true })

describe('[db] page links out and back', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { closeDb, db } = await import('../db/index')
  const schema = await import('../db/schema')
  const { eq } = await import('drizzle-orm')
  const { currentBlocks, readOutline } = await import('../context/sectionSource')
  const collab = await import('../collab')
  const JSZip = (await import('jszip')).default
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  const alice = await h.makeUser('alice')
  const bob = await h.makeUser('bob')
  const ws = await h.makeWorkspace(alice, [bob])
  const get = async (url: string) => {
    const res = await app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: alice.cookie } })
    assert.equal(res.statusCode, 200, res.body.slice(0, 300))
    return res
  }
  const upload = async (workspaceId: string, name: string, body: Buffer) => {
    const b = 'wikilinks-boundary'
    const res = await app.inject({
      method: 'POST',
      url: `/api/workspaces/${workspaceId}/import`,
      headers: { cookie: alice.cookie, 'content-type': `multipart/form-data; boundary=${b}` },
      payload: Buffer.concat([
        Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        body,
        Buffer.from(`\r\n--${b}--\r\n`),
      ]),
    })
    assert.ok(res.statusCode < 300, res.body.slice(0, 300))
  }
  const text = (t: string) => ({ type: 'text' as const, text: t, styles: {} })
  const link = (id: string, shown: string, w = ws.id): LinkInline => ({ type: 'link', href: `/w/${w}/p/${id}`, content: [text(shown)] })
  const para = (...content: unknown[]): AnyBlock => ({ type: 'paragraph', props: {}, content: content as never, children: [] })
  const linksOf = async (pageId: string) =>
    (await currentBlocks(pageId))
      .flatMap((b) => (Array.isArray(b.content) ? b.content : []))
      .filter((i): i is LinkInline => i.type === 'link')
      .map((l) => [l.href.split('/p/')[1], l.content.map((c) => c.text).join('')])

  const version = async (pageId: string) => (await readOutline(pageId)).find((s) => s.anchor === 'links')!.version

  const plan = await h.makeDocPage(ws.id, alice.id, 'Plan v2', [para(text('the plan'))], { sortOrder: 1 })
  const first = await h.makeDocPage(ws.id, alice.id, 'Notes', [para(text('first'))], { sortOrder: 2 })
  const second = await h.makeDocPage(ws.id, alice.id, 'Notes', [para(text('second'))], { sortOrder: 3 })
  const slash = await h.makeDocPage(ws.id, alice.id, 'In/Out', [para(text('slash'))], { sortOrder: 4 })
  const secret = await h.makeDocPage(ws.id, bob.id, 'Layoffs in May', [para(text('hidden'))], { scope: 'private', ownerId: bob.id, sortOrder: 5 } as never)
  const home = await h.makeDocPage(
    ws.id,
    alice.id,
    'Home',
    [para(text('See '), link(plan.id, 'Plan'), text(', '), link(first.id, 'Notes'), text(', '), link(second.id, 'more notes'), text(', '), link(slash.id, 'In/Out'), text(', '), link(secret.id, 'a page'), text('.'))],
    { sortOrder: 6 },
  )

  it('a Markdown download writes the title now with the shown text, and only the shown text of a page it cannot see', async () => {
    const md = (await get(`/pages/${home.id}/export?format=md&notation=file`)).body
    assert.match(md, /See \[\[Plan v2\|Plan\]\], \[\[Notes\]\], \[\[Notes\|more notes\]\], \[\[In\/Out\]\], \[\[a page\]\]\./)
    assert.doesNotMatch(md, /Layoffs/)
    // plain (link previews, scripts) and the agents' notation keep the 0.28 text
    for (const n of ['plain', 'agent']) {
      assert.match((await get(`/pages/${home.id}/export?format=md&notation=${n}`)).body, /See \[\[Plan\]\], \[\[Notes\]\], \[\[more notes\]\], \[\[In\/Out\]\], \[\[a page\]\]\./, n)
    }
  })

  it('a workspace zip imported elsewhere links the same pages: renamed, same-named, with a slash in the name', async () => {
    const zip = (await get(`/workspaces/${ws.id}/export`)).rawPayload
    const files = await JSZip.loadAsync(zip)
    const all = (await Promise.all(Object.values(files.files).map((f) => (f.dir ? '' : f.async('string'))))).join('\n') + Object.keys(files.files).join('\n')
    assert.doesNotMatch(all, /Layoffs/)
    const other = await h.makeWorkspace(alice)
    await upload(other.id, 'export.zip', zip)
    const rows = await db.select({ id: schema.pages.id, title: schema.pages.title }).from(schema.pages).where(eq(schema.pages.workspaceId, other.id))
    const byId = new Map(rows.map((r) => [r.id, r.title]))
    const copy = rows.find((r) => r.title === 'Home')!
    const slashName = Object.keys(files.files).find((f) => /^In.*Out\.md$/.test(f))!.replace(/\.md$/, '')
    assert.deepEqual(
      (await linksOf(copy.id)).map(([id, shown]) => [byId.get(id), shown]),
      [['Plan v2', 'Plan'], ['Notes', 'Notes'], ['Notes (2)', 'more notes'], [slashName, 'In/Out']],
    )
    const index = await db.select().from(schema.pageLinks).where(eq(schema.pageLinks.sourcePageId, copy.id))
    assert.equal(index.length, 4)
  })

  it('an agent that edits a paragraph and sends its links back keeps them', async () => {
    const page = await h.makeDocPage(ws.id, alice.id, 'Agent page', [
      { type: 'heading', props: { level: 2 }, content: [text('Links')], children: [] } as AnyBlock,
      para(text('Read '), link(plan.id, 'the old plan'), text(' first.')),
    ])
    const mcp = await h.connectMcp(app, alice, await h.mintToken(alice))
    const read = await mcp.tool('read_page', { pageId: page.id })
    assert.match(read.text, /Read \[\[the old plan\]\] first\./)
    const patched = await mcp.tool('patch_section', { pageId: page.id, section: 'links', baseVersion: await version(page.id), markdown: '## Links\n\nPlease read [[the old plan]] first, then [[Plan v2|this]].', mode: 'replace' })
    assert.ok(!patched.isError, patched.text)
    assert.deepEqual(await linksOf(page.id), [[plan.id, 'the old plan'], [plan.id, 'this']])
    const batch = await mcp.tool('patch_sections', { pageId: page.id, edits: [{ section: 'links', baseVersion: await version(page.id), markdown: '## Links\n\nNow [[the old plan]] again.', mode: 'replace' }] })
    assert.ok(!batch.isError, batch.text)
    assert.deepEqual(await linksOf(page.id), [[plan.id, 'the old plan']])
    await mcp.close()
    const put = await app.inject({
      method: 'POST',
      url: `/api/pages/${page.id}/content`,
      headers: { cookie: alice.cookie },
      payload: { markdown: 'Whole new text with [[the old plan]] and [[nothing here]].', mode: 'replace' },
    })
    assert.ok(put.statusCode < 300, put.body)
    assert.deepEqual(await linksOf(page.id), [[plan.id, 'the old plan']])
  })
})
