// Going back to 0.29 with limited pages in the database (docs/adr/3013-*). That version knows 'shared' and 'private' only, reads
// with the condition copied here, and writes the scope of a page itself when it makes, moves or restores one. A limited
// page must come up in none of its lists, whatever it writes.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitRollback.db.test.ts
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limit-rollback-${process.pid}`
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] 0.29 on a database with limited pages', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await closeDb()
  })
  const [owner, kim] = await Promise.all([h.makeUser('Owner'), h.makeUser('Kim')])
  const ws = (await h.makeWorkspace(owner, [kim])).id
  const rows = async (q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Record<string, string | boolean | null>[]
  const add = async (title: string, parent: string | null, scope = 'shared') =>
    (await rows(sql`INSERT INTO pages (workspace_id, parent_id, title, created_by, scope) VALUES (${ws}, ${parent}, ${title}, ${kim.id}, ${scope}) RETURNING id`))[0].id as string
  const vault = await add('vault', null)
  const inner = await add('inner', vault)
  const open = await add('open', null)
  const mine = await add('mine', null, 'private')
  const [lim] = await rows(sql`INSERT INTO page_limits (page_id, workspace_id) VALUES (${vault}, ${ws}) RETURNING id`)
  assert.ok(lim.id)
  await db.execute(sql`SELECT inkling_limits_settle(${vault}::uuid)`)

  /** visibleTo of 0.29.1 (pageDto.ts:125), and what it gives out to everybody */
  const list = async (person: string) =>
    (await rows(sql`SELECT title FROM pages p WHERE p.workspace_id = ${ws} AND (p.scope = 'shared' OR (p.scope = 'private' AND p.created_by = ${person})) ORDER BY title`)).map((r) => r.title)

  it('shows limited pages to nobody, their author and the owner included, and the others as ever', async () => {
    assert.deepEqual(await list(kim.id), ['mine', 'open'])
    assert.deepEqual(await list(owner.id), ['open'])
  })

  it('writes its own word for the section and does not open them', async () => {
    await add('new in it', vault) // a page made there, as 'shared'
    await db.execute(sql`UPDATE pages SET scope = 'shared' WHERE workspace_id = ${ws} AND scope <> 'private'`) // a change of section
    await db.execute(sql`UPDATE pages SET parent_id = NULL, scope = 'shared' WHERE id = ${inner}`) // moved out: brings the limit along
    await db.execute(sql`UPDATE pages SET deleted_at = now() WHERE id = ${inner}`)
    await db.execute(sql`UPDATE pages SET deleted_at = NULL, parent_id = ${open} WHERE id = ${inner}`) // the trash and back
    await db.execute(sql`UPDATE pages SET share_token = 'zz-link' WHERE id = ${vault}`) // a link that would publish it
    assert.deepEqual(await list(kim.id), ['mine', 'open'])
    assert.equal((await rows(sql`SELECT share_token FROM pages WHERE id = ${vault}`))[0].share_token, null)
    // the other way: under the limit, then the log too
    await db.execute(sql`UPDATE pages SET parent_id = ${vault}, scope = 'shared' WHERE id = ${open}`)
    assert.deepEqual(await list(kim.id), ['mine'])
    assert.equal((await rows(sql`SELECT scope FROM pages WHERE id = ${mine}`))[0].scope, 'private')
  })

  it('back on this version they are what they were', async () => {
    const sees = async (page: string, who: string) => (await rows(sql`SELECT inkling_sees(${page}::uuid, ${who}::uuid) AS yes`))[0].yes
    assert.deepEqual([await sees(vault, owner.id), await sees(vault, kim.id), await sees(inner, owner.id), await sees(inner, kim.id)], [true, false, true, false])
  })
})
