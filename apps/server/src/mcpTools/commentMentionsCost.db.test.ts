// A comment full of @ in a workspace of 1,000 members is read in no time (docs/adr/2912-*): the server
// answers nobody while it looks names up.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db commentMentionsCost
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] looking up names in a comment', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const app = await h.buildTestApp()
  after(async () => {
    await app.close()
    await closeDb()
  })

  it('1,000 members, the longest comment: the server is not held up', async () => {
    const alice = await h.makeUser('Alice')
    const ws = await h.makeWorkspace(alice)
    await db.execute(sql`
      WITH u AS (INSERT INTO users (email, name, password_hash)
                 SELECT 'cost-' || gen_random_uuid() || '@example.com', repeat('a', 1 + i % 50) || ' ' || i, 'x' FROM generate_series(1, 1000) i RETURNING id)
      INSERT INTO workspace_members (workspace_id, user_id, role) SELECT ${ws.id}, id, 'member' FROM u`)
    const page = await h.makeDocPage(ws.id, alice.id, 'P', [{ type: 'paragraph', content: [{ type: 'text', text: 'x', styles: {} }] }] as never)
    const m = await h.connectMcp(app, { ...alice, via: 'Agent' }, await h.mintToken(alice, 'notes', 'Agent'))
    let held = 0
    let last = performance.now()
    const t = setInterval(() => {
      held = Math.max(held, performance.now() - last)
      last = performance.now()
    }, 1)
    try {
      for (const text of ['@a '.repeat(1333), '@'.concat('a'.repeat(30), ' ').repeat(125)]) {
        const r = await m.tool('add_comment', { pageId: page.id, text })
        assert.equal(r.isError, false, r.text)
        assert.ok(r.text.length < 6000, `an answer of ${r.text.length} characters`)
      }
    } finally {
      clearInterval(t)
      await m.close()
    }
    assert.ok(held < 300, `held up for ${Math.round(held)} ms`)
  })
})
