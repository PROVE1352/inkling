// run-tests: db-exclusive
// (the scan walks every collection of the database and would write reminders into other files' data)
// Due reminders against a real database (docs/adr/2701-*): the due view's date and only unfinished work,
// once a day, and not again after the person cleared it.
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] due reminders', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, eq, inArray } = await import('drizzle-orm')
  const { localTodayISO, scanDueReminders } = await import('./reminders')
  const collab = await import('../collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  const alice = await h.makeUser('alice')
  const ws = await h.makeWorkspace(alice)
  const today = localTodayISO()
  const reminders = (ids: string[]) =>
    db.select().from(schema.notifications).where(and(eq(schema.notifications.type, 'reminder'), inArray(schema.notifications.pageId, ids)))

  const [table] = await db.insert(schema.pages).values({ workspaceId: ws.id, createdBy: alice.id, title: 'Work', kind: 'collection' }).returning()
  await db.insert(schema.collections).values({
    pageId: table.id,
    fields: [
      { id: 'start', name: 'Start', type: 'date' },
      { id: 'due', name: 'Due date', type: 'date' },
      { id: 'done', name: 'Done', type: 'checkbox' },
    ],
  } as never)
  const row = async (title: string, props: Record<string, unknown>) =>
    (await db.insert(schema.pages).values({ workspaceId: ws.id, createdBy: alice.id, parentId: table.id, title, props } as never).returning())[0].id

  it("tells a row's due date only, not its start date, and nothing about finished rows", async () => {
    const starts = await row('starts today', { start: today, due: '2999-01-01' })
    const due = await row('due today', { start: '2020-01-01', due: today })
    const only = await row('one date', { start: today })
    const done = await row('finished', { due: today, done: true })
    await scanDueReminders(() => {})
    await scanDueReminders(() => {})
    assert.deepEqual((await reminders([starts, due, only, done])).map((n) => n.pageId).sort(), [due, only].sort())
  })

  it('names the tasks of a page, opens at the first, and does not come back after it was cleared', async () => {
    const page = await h.makeDocPage(ws.id, alice.id, 'Notes', [{ type: 'paragraph', content: [] }])
    await db.insert(schema.pageTasks).values([
      { pageId: page.id, workspaceId: ws.id, blockId: 't1', text: 'Send the zip', due: today, updatedAt: new Date(1) },
      { pageId: page.id, workspaceId: ws.id, blockId: 't2', text: 'Call Bob', due: today, updatedAt: new Date(2) },
      { pageId: page.id, workspaceId: ws.id, blockId: 't3', text: 'Finished', due: today, checked: true },
    ])
    await scanDueReminders(() => {})
    const [n, ...more] = await reminders([page.id])
    assert.equal(more.length, 0)
    assert.deepEqual([n.anchor, n.excerpt], ['t1', 'Send the zip · Call Bob'])
    const r = await app.inject({ method: 'POST', url: '/api/notifications/clear', headers: { cookie: alice.cookie }, payload: { ids: [n.id] } })
    assert.deepEqual(r.json().cleared, [n.id])
    await scanDueReminders(() => {})
    assert.equal((await reminders([page.id])).length, 1)
  })
})
