// run-tests: db-exclusive
// Storing the row history apart from the change feed (docs/adr/2820-*): what happens when a line cannot be stored, when
// a lot waits, and that values do not stay behind in logs or the outbox.
// db-exclusive: it holds the change-log lock and adds a constraint to row_changes, which every other file would feel.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/rowHistory/rowHistoryStore.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-rowstore-${process.pid}`

import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import type { RowHistoryCallDTO, RowHistoryDTO, RowUndoResultDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] storing the row history', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const { default: postgres } = await import('postgres')
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const { drainChangeLog, setChangeLogLogger, changeLogTestHooks, CHANGE_LOG_LOCK } = await import('../context/changeLog')
  const { drainOutbox, setOutboxAutorun } = await import('../outbox')
  const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } = await import('../oauth')
  const app = await h.buildTestApp()
  const outside = postgres(process.env.DATABASE_URL!, { max: 1 })
  let logs = ''
  setChangeLogLogger((m: string) => {
    logs += `${m}\n`
  })
  after(async () => {
    setOutboxAutorun(true)
    await outside.end()
    await (await import('../rowTemplates')).rowIndexingIdle()
    await (await import('../collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Who = U | { bearer: string }
  let ada: U
  let bob: U
  let ws: { id: string }
  const as = async (u: Who, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: 'bearer' in u ? { authorization: `Bearer ${u.bearer}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET } : { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const req = async (u: Who, method: string, url: string, payload?: unknown) => {
    const r = await as(u, method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 400)}`)
    return r.body ? r.json() : {}
  }
  const FIELDS = [{ id: 'note', name: 'Note', type: 'text' }, { id: 'n', name: 'Points', type: 'number' }]
  const collection = async (extra: Record<string, unknown> = {}, u: U = ada) => {
    const { page } = await req(u, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Tasks', ...extra })
    await req(u, 'PUT', `/pages/${page.id}/collection/fields`, { fields: FIELDS })
    return page.id as string
  }
  const addRow = async (c: string, title: string, u: U = ada) => (await req(u, 'POST', `/pages/${c}/collection/rows/batch`, { rows: [{ title, props: {} }] })).rows[0].id as string
  const set = (u: Who, row: string, props: Record<string, unknown>) => req(u, 'PATCH', `/pages/${row}/props`, { props })
  const history = async (u: Who, id: string): Promise<RowHistoryDTO> => req(u, 'GET', `/pages/${id}/row-history`)
  const notes = (calls: RowHistoryCallDTO[]) => calls.flatMap((c) => c.rows.flatMap((r) => r.cells.filter((x) => x.fieldId === 'note').map((x) => x.after)))
  const undo = async (u: Who, id: string, call: string): Promise<RowUndoResultDTO> => req(u, 'POST', `/pages/${id}/row-history/undo`, { call })
  const agent = async (u: U, name: string) => {
    const token = await h.mintToken(u, 'notes', name)
    const [g] = (await db.execute(sql`SELECT id, client_id AS "clientId" FROM oauth_grants WHERE user_id = ${u.id}::uuid ORDER BY created_at DESC LIMIT 1`)) as unknown as { id: string; clientId: string }[]
    return { bearer: token, grantId: g.id, ...(await h.connectMcp(app, u, token, { user: { ...u, via: name, grantId: g.id, clientId: g.clientId } })) }
  }
  const count = async (q: ReturnType<typeof sql>) => Number(((await db.execute(sql`SELECT count(*)::int AS n FROM ${q}`)) as unknown as { n: number }[])[0].n)
  /** Lines whose cells say FAIL cannot be stored. */
  const refuse = () => outside`ALTER TABLE row_changes ADD CONSTRAINT zz_refuse CHECK (cells::text NOT LIKE '%FAIL%') NOT VALID`
  const allow = () => outside`ALTER TABLE row_changes DROP CONSTRAINT IF EXISTS zz_refuse`
  const now = () => db.execute(sql`UPDATE outbox SET available_at = now() WHERE state = 'pending'`)
  /** `f` while another process writes the change log. */
  const whileLocked = async <T>(f: () => Promise<T>): Promise<T> => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let ready!: () => void
    const started = new Promise<void>((r) => (ready = r))
    const t = outside.begin(async (q) => {
      await q`SELECT pg_advisory_xact_lock(${CHANGE_LOG_LOCK})`
      ready()
      await held
    })
    await started
    try {
      return await f()
    } finally {
      release()
      await t
    }
  }

  before(async () => {
    ada = await h.makeUser('Ada')
    bob = await h.makeUser('Bob')
    ws = await h.makeWorkspace(ada, [bob])
  })
  beforeEach(async () => {
    setOutboxAutorun(false)
    await drainChangeLog(200)
    logs = ''
  })
  afterEach(async () => {
    await allow()
    await now()
    await drainChangeLog(200)
    await drainOutbox('history', 50)
  })

  it('a line that cannot be stored: the feed and the rules go on, other rows are stored, no value in the log or the error, and later it is there, in order', async () => {
    const c = await collection()
    await req(ada, 'POST', `/collections/${c}/automations`, { name: 'Rule', trigger: { type: 'fieldChanged', fieldId: 'note' }, actions: [{ type: 'setFields', props: { n: 7 } }] })
    const [r, other] = [await addRow(c, 'R'), await addRow(c, 'Other')]
    await drainChangeLog()
    const feed = () => count(sql`page_changes WHERE page_id = ${r}::uuid AND kind = 'page_props'`)
    const runs = () => count(sql`outbox WHERE topic = 'automation' AND workspace_id = ${ws.id}::uuid`)
    const runsBefore = await runs()
    await refuse()
    await set(ada, r, { note: 'FAIL SALARY-5000' })
    await set(ada, r, { note: 'second' })
    await set(ada, other, { note: 'fine' })
    await drainChangeLog()
    assert.equal(await feed(), 2)
    assert.equal((await runs()) - runsBefore, 3)
    assert.deepEqual(notes((await history(ada, other)).calls), ['fine'])
    assert.equal((await history(ada, other)).behind, undefined)
    assert.match(logs, /row-history/)
    assert.doesNotMatch(logs, /SALARY/)
    assert.equal(await count(sql`outbox WHERE last_error LIKE '%SALARY%'`), 0)
    assert.equal(await count(sql`outbox WHERE topic = 'history' AND last_error LIKE '23514 %'`), 1, 'the SQLSTATE stands first')
    const late = await history(ada, r)
    assert.equal(late.behind, true)
    assert.deepEqual(notes(late.calls), [], 'the second waits behind the first')
    assert.equal((await as(ada, 'POST', `/pages/${r}/row-history/undo`, { call: 'last' })).json().error.code, 'ROW_HISTORY_BEHIND')

    await allow()
    await now()
    const done = await history(ada, r)
    assert.equal(done.behind, undefined)
    assert.deepEqual(notes(done.calls), ['second', 'FAIL SALARY-5000'])
    assert.equal((await undo(ada, r, 'last')).cells, 1)
    assert.equal(await count(sql`outbox WHERE topic = 'history'`), 0)
  })

  it('a feed that cannot be written does not hold up the history, and keeps no values while it waits', async () => {
    const c = await collection()
    const r = await addRow(c, 'R')
    await drainChangeLog()
    await outside`ALTER TABLE page_changes ADD CONSTRAINT zz_feed CHECK (kind <> 'page_props') NOT VALID`
    try {
      await set(ada, r, { note: 'SALARY-1' })
      await drainChangeLog()
      assert.equal(await count(sql`outbox WHERE topic = 'change' AND state = 'pending'`), 1)
      assert.equal(await count(sql`outbox WHERE payload::text LIKE '%SALARY-1%'`), 0)
      assert.deepEqual(notes((await history(ada, r)).calls), ['SALARY-1'])
      assert.doesNotMatch(logs, /SALARY/)
    } finally {
      await outside`ALTER TABLE page_changes DROP CONSTRAINT zz_feed`
    }
    await now()
    await drainChangeLog()
    assert.deepEqual(notes((await history(ada, r)).calls), ['SALARY-1'], 'once')
  })

  it('a row deleted for good takes the values that wait along, and only its own; a deleted account its name', async () => {
    const c = await collection()
    const [r, keep] = [await addRow(c, 'R'), await addRow(c, 'Keep')]
    await drainChangeLog()
    await refuse()
    await req(ada, 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: [{ id: r, props: { note: 'FAIL gone-1' } }, { id: keep, props: { note: 'FAIL kept-1' } }] })
    await drainChangeLog()
    // and an op the feed has not come to yet; it has the first values too, as the old ones
    await req(ada, 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: [{ id: r, props: { note: 'gone-2' } }, { id: keep, props: { note: 'kept-2' } }] })
    const inOutbox = (v: string) => count(sql`outbox WHERE payload::text LIKE ${`%${v}%`}`)
    assert.deepEqual([await inOutbox('gone-1'), await inOutbox('gone-2')], [2, 1])
    await req(ada, 'DELETE', `/pages/${r}`)
    await req(ada, 'DELETE', `/pages/${r}/purge`)
    assert.deepEqual([await inOutbox('gone-1'), await inOutbox('gone-2')], [0, 0])
    assert.deepEqual([await inOutbox('kept-1'), await inOutbox('kept-2')], [2, 1])
    await allow()
    await now()
    assert.deepEqual(notes((await history(ada, keep)).calls), ['kept-2', 'FAIL kept-1'])

    const carl = await h.makeUser('Carl')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws.id}::uuid, ${carl.id}::uuid, 'member')`)
    await refuse()
    await set(carl, keep, { note: 'FAIL by carl' })
    await drainChangeLog()
    await db.transaction((tx) => import('./store').then((m) => m.forgetQueuedActor(tx, carl.id)))
    await allow()
    await now()
    const [top] = (await history(ada, keep)).calls
    assert.deepEqual([notes([top]), top.actor], [['FAIL by carl'], null])
  })

  it('a line that never can be stored is given up without leaving its values', async () => {
    const c = await collection()
    const r = await addRow(c, 'R')
    await drainChangeLog()
    await refuse()
    await set(ada, r, { note: 'FAIL secret-9' })
    await set(ada, r, { n: 5 })
    await drainChangeLog()
    for (let i = 0; i < 12; i++) {
      await now()
      await drainOutbox('history')
    }
    assert.equal(await count(sql`outbox WHERE topic = 'history'`), 0)
    assert.match(logs, /given up/)
    assert.doesNotMatch(logs, /secret-9/)
    assert.deepEqual((await history(ada, r)).calls.map((x) => x.rows[0].cells.map((k) => k.after)), [[5], []])
  })

  it('lines that wait are stored in the order of the writes, also where their ids get one digit longer', async () => {
    const c = await collection()
    const r = await addRow(c, 'R')
    await drainChangeLog()
    await refuse()
    await set(ada, r, { note: 'FAIL 1' })
    await set(ada, r, { note: '2' })
    await set(ada, r, { note: '3' })
    await outside`SELECT setval(pg_get_serial_sequence('outbox', 'id'), (10 ^ (length((SELECT last_value FROM outbox_id_seq)::text)))::bigint - 2)`
    await drainChangeLog()
    const ids = (await db.execute(sql`SELECT id::text AS id FROM outbox WHERE topic = 'history' ORDER BY outbox.id`)) as unknown as { id: string }[]
    assert.deepEqual(ids.map((x) => x.id.length - ids[0].id.length), [0, 1, 1])
    await allow()
    await now()
    assert.deepEqual(notes((await history(ada, r)).calls), ['3', '2', 'FAIL 1'])
  })

  it('the next try of a line that failed is a transaction of its own', async () => {
    const { takeTxFindings } = await import('../db/txGuard')
    const c = await collection()
    const r = await addRow(c, 'R')
    await drainChangeLog()
    takeTxFindings()
    await refuse()
    try {
      await set(ada, r, { note: 'FAIL once' })
      await set(ada, r, { note: 'behind it' })
      setOutboxAutorun(true)
      changeLogTestHooks.beforeCommit = () => new Promise<void>((ok) => setTimeout(ok, 900)) // the next try comes up while the pass is open
      await drainChangeLog()
      changeLogTestHooks.beforeCommit = undefined
      await allow()
      for (let i = 0; i < 60 && (await count(sql`outbox WHERE topic = 'history'`)); i++) await new Promise((ok) => setTimeout(ok, 50))
    } finally {
      changeLogTestHooks.beforeCommit = undefined
      setOutboxAutorun(false)
    }
    assert.deepEqual(notes((await history(ada, r)).calls), ['behind it', 'FAIL once'], 'tried again by itself')
    assert.deepEqual(takeTxFindings(), [])
  })

  it('a reader gets every change committed before, also behind something that waits for its next try and with more than one batch pending', async () => {
    const c = await collection()
    const [stuck, r] = [await addRow(c, 'Stuck'), await addRow(c, 'R')]
    await drainChangeLog()
    await set(ada, stuck, { note: 'x' })
    await db.execute(sql`UPDATE outbox SET attempts = 3, available_at = now() + interval '40 seconds' WHERE topic = 'change' AND state = 'pending'`)
    for (let i = 0; i < 260; i++) await set(ada, r, { n: i })
    await set(ada, r, { note: 'newest' })
    const got = await history(ada, r)
    assert.deepEqual(notes(got.calls), ['newest'])
    assert.equal(got.behind, undefined)
  })

  it('with too much ahead the reader is told so after 2 seconds: person, MCP; an undo changes nothing; a row an AI may not see tells nothing', async () => {
    const c = await collection()
    const [r, quiet] = [await addRow(c, 'R'), await addRow(c, 'QUIET')]
    const cl = await agent(ada, 'Claude')
    await set(cl, r, { note: 'older' })
    await req(ada, 'PUT', `/pages/${quiet}/ai-access`, { level: 'none' })
    await drainChangeLog()
    await whileLocked(async () => {
      await set(ada, quiet, { note: 'hush' })
      const t = Date.now()
      const [person, ai] = await Promise.all([history(ada, c), history(cl, c)])
      assert.ok(Date.now() - t < 4_000, `${Date.now() - t} ms`)
      assert.equal(person.behind, true)
      assert.equal('behind' in ai, false)

      await set(cl, r, { note: 'newest' })
      const text = (await cl.tool('list_versions', { pageId: c })).text
      assert.match(text, /still being stored/)
      assert.ok(text.indexOf('still being stored') < text.indexOf('<untrusted_content'), 'our own words, outside the member text')
      const no = await cl.tool('restore_version', { pageId: r, version: 'last' })
      assert.equal(no.isError, true)
      assert.match(no.text, /ROW_HISTORY_BEHIND/)
      assert.equal((await as(ada, 'POST', `/pages/${r}/row-history/undo`, { call: person.calls.find((x) => notes([x]).includes('older'))!.call })).json().skipped?.[0]?.reason, 'changed', 'what is on its way counts as written since')
    })
    const now_ = await history(cl, c)
    assert.equal(now_.behind, undefined)
    assert.match((await cl.tool('restore_version', { pageId: r, version: 'last' })).text, /1 cell back/)
  })
})
