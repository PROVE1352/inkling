// A write that waits lock_timeout for its workspace's tree lock (docs/adr/0801-*, 0807-*) answers 503 with
// Retry-After, not a 500, and changes nothing. A template import waits for a heavy-job slot.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db lockTimeout
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { lockTimeoutError } from './errors'

const HAS_DB = !!process.env.DATABASE_URL

describe('lock timeout as an answer', () => {
  it('finds SQLSTATE 55P03 under the drizzle wrapper and leaves every other error alone', () => {
    const wrapped = Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' }) })
    const busy = lockTimeoutError(wrapped)!
    assert.deepEqual([busy.status, busy.code, busy.retryAfter], [503, 'WORKSPACE_BUSY', 5])
    assert.ok(lockTimeoutError({ code: '55P03' }))
    assert.equal(lockTimeoutError({ cause: { code: '40P01' } })?.status, 503, 'a deadlock that writeTx gave up on')
    for (const other of [null, undefined, 'x', new Error('x'), { code: '23505' }, { cause: { code: '57014' } }]) assert.equal(lockTimeoutError(other), null)
  })
})

describe('[db] busy workspace', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq } = await import('drizzle-orm')
  const { lockTree } = await import('./pageTree')
  const { heavyJobs } = await import('./heavyJobs')
  const app = await h.buildTestApp()
  after(async () => {
    await app.close()
    await closeDb()
  })

  it('moving a page while the tree lock is held for longer than lock_timeout: 503 + Retry-After, page unmoved', async () => {
    const u = await h.makeUser('mover')
    const ws = await h.makeWorkspace(u)
    const [a, b] = [await h.makeDocPage(ws.id, u.id, 'A', []), await h.makeDocPage(ws.id, u.id, 'B', [])]
    let free!: () => void
    const held = new Promise<void>((r) => (free = r))
    let took!: () => void
    const taken = new Promise<void>((r) => (took = r))
    const holder = db.transaction(async (tx) => {
      await lockTree(tx, ws.id)
      took()
      await held
    })
    await taken
    const move = () => app.inject({ method: 'PATCH', url: `/api/pages/${b.id}`, headers: { cookie: u.cookie }, payload: { parentId: a.id } })
    try {
      const r = await move()
      assert.equal(r.statusCode, 503, r.body)
      assert.equal(r.json().error.code, 'WORKSPACE_BUSY')
      assert.equal(r.headers['retry-after'], '5')
    } finally {
      free()
      await holder
    }
    const parent = async () => (await db.select({ p: schema.pages.parentId }).from(schema.pages).where(eq(schema.pages.id, b.id)))[0].p
    assert.equal(await parent(), null)
    assert.equal((await move()).statusCode, 200)
    assert.equal(await parent(), a.id)
  })

  it('a template import takes a heavy-job slot, and is told to wait when the person has too many', async () => {
    const u = await h.makeUser('importer')
    const ws = await h.makeWorkspace(u)
    const boundary = 'xxBOUNDARYxx'
    const send = () =>
      app.inject({
        method: 'POST',
        url: `/api/workspaces/${ws.id}/templates/import`,
        headers: { cookie: u.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Weekly.md"\r\nContent-Type: text/markdown\r\n\r\n# Weekly\n\n- [ ] plan\n\r\n--${boundary}--\r\n`,
      })
    const started = heavyJobs.status().totals.started
    assert.equal((await send()).statusCode, 200)
    assert.equal(heavyJobs.status().totals.started, started + 1)
    const mine = await Promise.all(Array.from({ length: heavyJobs.limits.perUser }, () => heavyJobs.acquire(u.id, 'export-zip')))
    const refused = await send()
    assert.equal(refused.statusCode, 429, refused.body)
    assert.equal(refused.json().error.code, 'HEAVY_JOBS_PER_USER')
    for (const release of mine) release()
    assert.equal((await send()).statusCode, 200)
  })
})
