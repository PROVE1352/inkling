// Claims on rows in the history of rows (docs/adr/3222-*): that taking and letting go leave one line each, with how and when, that making a claim last
// longer leaves none, and that nothing takes them for a change of the row.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/claimLines.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-claimlines-${process.pid}`

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] claims in the history of rows', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { desc, eq, sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('./context/changeLog')
  const { sweepExpiredLeases } = await import('./leases')
  const { dropRowClaims, endClaimsOfGone } = await import('./rowClaims')
  const { purgeRowHistory } = await import('./rowHistory/record')
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const agentOf = async (u: U, name: string) => {
    const token = await h.mintToken(u, 'notes', name)
    const [g] = await db.select({ id: schema.oauthGrants.id, clientId: schema.oauthGrants.clientId }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, u.id)).orderBy(desc(schema.oauthGrants.createdAt)).limit(1)
    return { name, grantId: g.id, key: `grant:${g.id}`, ...(await h.connectMcp(app, u, token, { user: { ...u, via: name, grantId: g.id, clientId: g.clientId } })) }
  }
  type A = Awaited<ReturnType<typeof agentOf>>
  let ann: U
  let bob: U
  let ws: string
  let board: string
  let row: string
  let one: A
  let other: A
  let bobs: A
  const open: A[] = []

  const web = async (u: U, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload === undefined ? {} : { payload: payload as object }) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return r.body ? r.json() : null
  }
  const ok = (r: { text: string; isError: boolean }) => {
    assert.equal(r.isError, false, r.text)
    return r.text
  }
  const claim = (a: A, as?: string) => a.tool('claim_section', { pageId: row, ...(as ? { as } : {}) })
  const release = (a: A, outcome?: string) => a.tool('release_section', { pageId: row, ...(outcome ? { outcome } : {}) })
  const version = async () => (await web(ann, 'GET', `/pages/${row}/row`)).row.version as string
  const write = async (a: A, note: string) => a.tool('update_row', { rowId: row, properties: { Note: note }, baseVersion: await version() })
  const timeIsUp = (ago: string) => db.execute(sql`UPDATE section_leases SET expires_at = now() - ${ago}::interval WHERE page_id = ${row}`)
  /** `taken Claude Code`, oldest first. */
  const lines = async () =>
    ((await db.execute(sql`SELECT kind, via, conn IS NOT NULL AS conn FROM row_changes WHERE page_id = ${row} AND cells IS NULL AND kind <> 'added' ORDER BY id`)) as unknown as { kind: string; via: string | null; conn: boolean }[]).map(
      (l) => `${l.kind.replace('claim_', '')} ${l.conn ? l.via : 'person'}`,
    )
  const minutesAgo = async (kind: string) =>
    ((await db.execute(sql`SELECT round(extract(epoch FROM now() - at) / 60)::int AS m FROM row_changes WHERE page_id = ${row} AND kind = ${kind} ORDER BY id DESC LIMIT 1`)) as unknown as { m: number }[])[0].m

  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    ws = (await h.makeWorkspace(ann, [bob])).id
    one = await agentOf(ann, 'Claude Code')
    other = await agentOf(ann, 'Codex')
    bobs = await agentOf(bob, 'Gemini CLI')
    open.push(one, other, bobs)
    board = (await web(ann, 'POST', '/pages', { workspaceId: ws, kind: 'collection', title: 'Tasks' })).page.id
    await web(ann, 'PUT', `/pages/${board}/collection/fields`, { fields: [{ id: 'note', name: 'Note', type: 'text' }] })
  })
  after(async () => {
    for (const a of open) await a.close()
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await closeDb()
  })
  beforeEach(async () => {
    row = (await web(ann, 'POST', `/pages/${board}/collection/rows/batch`, { rows: [{ title: 'Report', props: {} }] })).rows[0].id
    await drainChangeLog()
  })

  it('taken and given back: a line each, and none for a claim that only lasts longer', async () => {
    ok(await claim(one))
    for (let i = 0; i < 3; i++) ok(await claim(one))
    ok(await write(one, 'mine'))
    assert.deepEqual(await lines(), ['taken Claude Code'])
    ok(await release(one))
    assert.deepEqual(await lines(), ['taken Claude Code', 'released Claude Code'])
    assert.equal((await release(one)).isError, true)
    assert.equal((await lines()).length, 2)
  })

  it('a refused claim leaves none', async () => {
    ok(await claim(one))
    assert.equal((await claim(bobs)).isError, true)
    assert.equal((await claim(other)).isError, true)
    assert.deepEqual(await lines(), ['taken Claude Code'])
    // twelve at once: one gets it
    row = (await web(ann, 'POST', `/pages/${board}/collection/rows/batch`, { rows: [{ title: 'Busy', props: {} }] })).rows[0].id
    await Promise.all(Array.from({ length: 12 }, (_, i) => claim([one, other, bobs][i % 3], `w${i}`)))
    assert.equal((await lines()).length, 1)
  })

  it('given back with a word: that is the line', async () => {
    ok(await claim(one))
    ok(await release(one, 'failed'))
    assert.deepEqual(await lines(), ['taken Claude Code', 'ended_failed Claude Code'])
  })

  it('a person lets it go: said of the one who had it, and the word is theirs', async () => {
    ok(await claim(one))
    await web(ann, 'DELETE', `/pages/${row}/claims`)
    ok(await claim(one))
    await web(ann, 'DELETE', `/pages/${row}/claims?outcome=not_needed`)
    assert.deepEqual(await lines(), ['taken Claude Code', 'revoked Claude Code', 'taken Claude Code', 'revoked Claude Code', 'ended_not_needed person'])
  })

  it('time ran out: written once, at the time it was, whoever comes across it', async () => {
    // another agent of the person takes it over
    ok(await claim(one))
    await timeIsUp('20 minutes')
    assert.deepEqual(await lines(), ['taken Claude Code'])
    ok(await claim(other))
    assert.deepEqual(await lines(), ['taken Claude Code', 'lapsed Claude Code', 'taken Codex'])
    assert.equal(await minutesAgo('claim_lapsed'), 20)
    // it takes it anew itself, by claiming and by writing
    await timeIsUp('30 minutes')
    ok(await claim(other))
    await timeIsUp('40 minutes')
    ok(await write(other, 'again'))
    assert.deepEqual((await lines()).slice(3), ['lapsed Codex', 'taken Codex', 'lapsed Codex', 'taken Codex'])
    assert.equal(await minutesAgo('claim_lapsed'), 40)
    // given back after the time
    await timeIsUp('50 minutes')
    ok(await release(one))
    assert.deepEqual((await lines()).slice(7), ['lapsed Codex'])
    // nobody: housekeeping, a day later
    ok(await claim(one))
    await timeIsUp('1 hour')
    await sweepExpiredLeases()
    assert.equal((await lines()).length, 9)
    await timeIsUp('25 hours')
    await sweepExpiredLeases()
    await sweepExpiredLeases()
    assert.deepEqual((await lines()).slice(8), ['taken Claude Code', 'lapsed Claude Code'])
    assert.equal(await minutesAgo('claim_lapsed'), 25 * 60)
  })

  it('a connection that is gone or may only suggest', async () => {
    ok(await claim(one))
    await dropRowClaims(db, one.key)
    assert.deepEqual(await lines(), ['taken Claude Code', 'demoted Claude Code'])
    const gone = await agentOf(ann, 'Old app')
    open.push(gone)
    ok(await claim(gone))
    await endClaimsOfGone(null)
    assert.equal((await lines()).length, 3, 'it is there')
    await db.delete(schema.oauthGrants).where(eq(schema.oauthGrants.id, gone.grantId))
    await endClaimsOfGone(null)
    await endClaimsOfGone([gone.key])
    assert.deepEqual((await lines()).slice(2), ['taken Old app', 'gone Old app'])
    // taken over before housekeeping came by
    const late = await agentOf(ann, 'Late app')
    open.push(late)
    ok(await claim(late))
    await db.delete(schema.oauthGrants).where(eq(schema.oauthGrants.id, late.grantId))
    ok(await claim(bobs))
    assert.deepEqual((await lines()).slice(4), ['taken Late app', 'gone Late app', 'taken Gemini CLI'])
  })

  it('is no change of the row: not in its version, history, undo, change notices or the change feed', async () => {
    const cursorOf = (said: string) => /[\w-]{8,}\s*$/.exec(said)![0].trim()
    ok(await bobs.tool('query_rows', { collectionId: board }))
    ok(await bobs.tool('read_page', { pageId: row }))
    ok(await write(one, 'first'))
    await drainChangeLog()
    ok(await bobs.tool('read_page', { pageId: row }))
    ok(await bobs.tool('list_workspaces'))
    const cursor = cursorOf(ok(await bobs.tool('changes_since', { workspaceId: ws })))
    const state = async () => {
      await drainChangeLog()
      const [p] = (await db.execute(sql`SELECT updated_at, props FROM pages WHERE id = ${row}`)) as unknown as object[]
      const { calls } = await web(ann, 'GET', `/pages/${row}/row-history`)
      const all = await web(ann, 'GET', `/pages/${board}/row-history`)
      const [log] = (await db.execute(sql`SELECT count(*)::int AS n FROM page_changes WHERE workspace_id = ${ws}`)) as unknown as object[]
      return { p, calls, n: all.calls.length, log, version: await version() }
    }
    const was = await state()
    ok(await claim(one))
    ok(await release(one))
    ok(await claim(one))
    await timeIsUp('1 minute')
    ok(await claim(other))
    ok(await release(other, 'failed'))
    assert.ok((await lines()).length >= 6)
    assert.deepEqual(await state(), was)
    assert.doesNotMatch(ok(await bobs.tool('list_workspaces')), /Others changed this/)
    const since = ok(await bobs.tool('changes_since', { workspaceId: ws, cursor }))
    assert.ok(!since.includes(row) && !since.includes('Report'), since)
    // what it undoes is its last change, not a claim; and another's claim since is no work on the row
    const undone = await web(ann, 'POST', `/pages/${row}/row-history/undo`, { call: was.calls[0].call })
    assert.equal(undone.cells, 1)
    assert.deepEqual(undone.skipped, [])
  })

  it('claims do not push old values out of the history', async () => {
    ok(await write(one, 'kept'))
    await drainChangeLog()
    await db.execute(sql`INSERT INTO row_changes (page_id, collection_id, call_id, kind, source) SELECT ${row}::uuid, ${board}::uuid, gen_random_uuid(), 'claim_taken', 'mcp' FROM generate_series(1, 520)`)
    await purgeRowHistory(db, new Date(), 90)
    const left = (await db.execute(sql`SELECT kind, count(*)::int AS n FROM row_changes WHERE page_id = ${row} GROUP BY kind ORDER BY kind`)) as unknown as { kind: string; n: number }[]
    assert.deepEqual([...left.map((l) => [l.kind, l.n])], [['added', 1], ['cells', 1], ['claim_taken', 500]])
  })
})
