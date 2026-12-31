// Writing several rows checks who may write inside its transaction (docs/adr/1071-*, 2824-*): what changes between the checks
// before it and the write, or between two tries of a write that a deadlock ended, counts. Imports and assignments with it.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/rowGate.db.test.ts
import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it } from 'node:test'
import { DEFAULT_AUTO_ACCEPT_RULES } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] several rows, and who may write them', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { drainOutbox } = await import('./outbox')
  const { drainChangeLog } = await import('./context/changeLog')
  const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } = await import('./oauth')
  const app = await h.buildTestApp()

  // The next transaction: the caller's `run` decides what happens around it.
  type Fn = (tx: never) => Promise<unknown>
  const real = db.transaction.bind(db) as unknown as (fn: Fn) => Promise<unknown>
  let around: ((fn: Fn) => Promise<unknown>) | null = null
  Object.assign(db, {
    transaction(fn: Fn) {
      const run = around
      return run ? run(fn) : real(fn)
    },
  })
  const deadlock = () => Object.assign(new Error('Failed query'), { cause: { code: '40P01', message: 'deadlock detected' } })
  /** The write's first try is the victim of a deadlock, and `change` is committed before the second. */
  const betweenTries = (change: () => Promise<unknown>) => {
    around = async (fn) => {
      around = null
      const victim = deadlock()
      await real(async (tx) => {
        await fn(tx)
        throw victim
      }).catch((err: unknown) => {
        if (err !== victim) throw err
      })
      await change()
      throw victim
    }
  }
  /** `change` is committed after the checks of the request, right before its transaction. */
  const beforeWrite = (change: () => Promise<unknown>) => {
    around = async (fn) => {
      around = null
      await change()
      return real(fn)
    }
  }
  afterEach(() => {
    around = null
  })
  after(async () => {
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Who = U | { bearer: string }
  let ada: U
  let eve: U
  const as = (u: Who, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: 'bearer' in u ? { authorization: `Bearer ${u.bearer}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET } : { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const req = async (u: Who, method: string, url: string, payload?: unknown) => {
    const r = await as(u, method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const rowsOf = async (c: string) => [...((await db.execute(sql`SELECT title, props->>'note' AS note FROM pages WHERE parent_id = ${c}::uuid ORDER BY sort_order`)) as unknown as { title: string; note: string | null }[])]
  /** A database with two rows in a workspace of its own, a member, and that member's connection. */
  const setUp = async () => {
    const bob = await h.makeUser('Bob')
    const ws = await h.makeWorkspace(ada, [bob, eve])
    const c = (await req(ada, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Tasks' })).page.id as string
    await req(ada, 'PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'note', name: 'Note', type: 'text' }, { id: 'who', name: 'Who', type: 'person' }] })
    const ids = (await req(ada, 'POST', `/pages/${c}/collection/rows/batch`, { rows: [{ title: 'a', props: { note: 'old' } }, { title: 'b', props: { note: 'old' } }] })).rows.map((r: { id: string }) => r.id) as string[]
    const ai = { bearer: await h.mintToken(bob, 'notes', 'Claude') }
    return { ws, bob, ai, c, ids }
  }
  type S = Awaited<ReturnType<typeof setUp>>

  before(async () => {
    ada = await h.makeUser('Ada')
    eve = await h.makeUser('Eve')
  })

  const paste = (u: Who, s: S) => as(u, 'PATCH', `/pages/${s.c}/collection/rows/batch`, { rows: s.ids.map((id) => ({ id, props: { note: 'new' } })) })
  const pastePerson = (u: Who, s: S) => as(u, 'PATCH', `/pages/${s.c}/collection/rows/batch`, { rows: s.ids.map((id) => ({ id, props: { note: 'new', who: eve.id } })) })
  const add = (u: Who, s: S) => as(u, 'POST', `/pages/${s.c}/collection/rows/batch`, { rows: [{ title: 'x', props: {} }, { title: 'y', props: {} }] })
  const addMany = (u: Who, s: S) => as(u, 'POST', `/pages/${s.c}/collection/rows/many`, { rows: [{ title: 'x' }, { title: 'y' }] })
  const writes = { paste, pastePerson, add, addMany }

  const changes: Record<string, { who: 'bob' | 'ai'; make: (s: S) => Promise<unknown>; not?: string[] }> = {
    'the person left the workspace': { who: 'bob', make: (s) => req(ada, 'DELETE', `/workspaces/${s.ws.id}/members/${s.bob.id}`) },
    'the database was locked': { who: 'bob', make: (s) => req(ada, 'PUT', `/pages/${s.c}/lock`, { locked: true }) },
    // new rows are not under that row
    'one of the rows was locked': { who: 'bob', make: (s) => req(ada, 'PUT', `/pages/${s.ids[1]}/lock`, { locked: true }), not: ['add', 'addMany'] },
    'AI may only read the database now': { who: 'ai', make: (s) => req(ada, 'PUT', `/pages/${s.c}/ai-access`, { level: 'read' }) },
    'AI does not see the database any more': { who: 'ai', make: (s) => req(ada, 'PUT', `/pages/${s.c}/ai-access`, { level: 'none' }) },
    'AI edits wait for a person now': { who: 'ai', make: (s) => req(ada, 'PUT', `/workspaces/${s.ws.id}/agent-policy`, { level: 'review', rules: DEFAULT_AUTO_ACCEPT_RULES }), not: ['add', 'addMany'] },
    'the connection was blocked': { who: 'ai', make: (s) => req(ada, 'POST', `/workspaces/${s.ws.id}/agents/blocks`, { userId: s.bob.id }) },
  }
  for (const [when, arm] of [['between two tries', betweenTries], ['right before the write', beforeWrite]] as const) {
    for (const [name, change] of Object.entries(changes)) {
      it(`${name}, ${when}: nothing is written`, async () => {
        for (const [way, write] of Object.entries(writes)) {
          const s = await setUp()
          const u = change.who === 'ai' ? s.ai : s.bob
          let made = false
          arm(async () => {
            await change.make(s)
            made = true
          })
          const res = await write(u, s)
          assert.ok(made, `${way}: the change came in between`)
          const rows = await rowsOf(s.c)
          if (change.not?.includes(way)) {
            assert.equal(res.statusCode, 200, `${way}: ${res.body}`)
            assert.equal(rows.length, 4, way)
            continue
          }
          assert.ok(res.statusCode === 403 || res.statusCode === 404, `${way}: ${res.statusCode} ${res.body.slice(0, 200)}`)
          assert.deepEqual(rows, [{ title: 'a', note: 'old' }, { title: 'b', note: 'old' }], way)
        }
      })
    }
  }

  it('without such a change the second try writes, once', async () => {
    for (const [way, write] of Object.entries(writes)) {
      for (const who of ['bob', 'ai'] as const) {
        const s = await setUp()
        betweenTries(async () => {})
        const res = await write(s[who], s)
        assert.equal(res.statusCode, 200, `${way}: ${res.body.slice(0, 200)}`)
        assert.deepEqual((await rowsOf(s.c)).map((r) => r.title + (r.note ?? '')), way.startsWith('paste') ? ['anew', 'bnew'] : ['aold', 'bold', 'x', 'y'], `${way} ${who}`)
      }
    }
  })

  it('rows made while the database becomes private are private too', async () => {
    const s = await setUp()
    betweenTries(() => req(ada, 'PATCH', `/pages/${s.c}`, { scope: 'private' }))
    const res = await add(ada, s)
    assert.equal(res.statusCode, 200, res.body)
    const scopes = (await db.execute(sql`SELECT DISTINCT scope FROM pages WHERE parent_id = ${s.c}::uuid`)) as unknown as { scope: string }[]
    assert.deepEqual(scopes.map((x) => x.scope), ['private'])
  })

  it('somebody whom another write has just assigned is not told a second time', async () => {
    const told = async (s: S) => {
      await drainChangeLog()
      await drainOutbox('notify')
      const [r] = (await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${eve.id}::uuid AND type = 'task_assigned' AND page_id = ${s.ids[0]}::uuid`)) as unknown as { n: number }[]
      return r.n
    }
    for (const arm of [beforeWrite, betweenTries]) {
      const s = await setUp()
      arm(async () => {
        await req(ada, 'PATCH', `/pages/${s.ids[0]}/props`, { props: { who: eve.id } })
        assert.equal(await told(s), 1)
        await db.execute(sql`DELETE FROM notifications WHERE user_id = ${eve.id}::uuid`) // seen and gone: a second one would show
      })
      assert.equal((await pastePerson(s.bob, s)).statusCode, 200)
      assert.equal(await told(s), 0)
    }
    // the other way round: taken off meanwhile, so the paste is what puts them there
    const s = await setUp()
    await req(ada, 'PATCH', `/pages/${s.ids[0]}/props`, { props: { who: eve.id } })
    assert.equal(await told(s), 1)
    await db.execute(sql`DELETE FROM notifications WHERE user_id = ${eve.id}::uuid`)
    beforeWrite(() => req(ada, 'PATCH', `/pages/${s.ids[0]}/props`, { props: { who: null } }))
    assert.equal((await pastePerson(s.bob, s)).statusCode, 200)
    assert.equal(await told(s), 1)
  })

  it('an import whose label cannot be written is an import that worked, with the client on its pages', async () => {
    const s = await setUp()
    const form = (name: string, text: string) => {
      const b = 'xxBOUNDARYxx'
      return { headers: { authorization: `Bearer ${s.ai.bearer}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET, 'content-type': `multipart/form-data; boundary=${b}` }, payload: `--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/markdown\r\n\r\n${text}\r\n--${b}--\r\n` }
    }
    const template = (await req(ada, 'POST', `/workspaces/${s.ws.id}/templates`, { fromPageId: (await h.makeDocPage(s.ws.id, ada.id, 'Plan', [])).id, name: 'Plan' })).template.id as string
    const quiet = console.error
    console.error = () => {}
    let failed = 0
    around = (fn) => {
      if (!/markCreatedVia/.test(new Error().stack ?? '')) return real(fn)
      failed++
      return Promise.reject(deadlock())
    }
    try {
      const ways: [string, () => ReturnType<typeof as>][] = [
        ['one file', () => app.inject({ method: 'POST', url: `/api/workspaces/${s.ws.id}/import`, ...form('One.md', '# One') })],
        ['folder', () => app.inject({ method: 'POST', url: `/api/workspaces/${s.ws.id}/import-folder`, ...form('Two.md', '# Two') })],
        ['document', () => as(s.ai, 'POST', `/workspaces/${s.ws.id}/documents`, { title: 'Three', markdown: 'x' })],
        ['template', () => as(s.ai, 'POST', '/pages/from-template', { workspaceId: s.ws.id, templateId: template, title: 'Four' })],
      ]
      for (const [way, write] of ways) {
        const was = failed
        const res = await write()
        assert.equal(res.statusCode, 200, `${way}: ${res.body.slice(0, 300)}`)
        assert.ok(failed > was, `${way}: the label failed`)
      }
    } finally {
      console.error = quiet
      around = null
    }
    const made = (await db.execute(sql`SELECT title, created_via AS via FROM pages WHERE workspace_id = ${s.ws.id}::uuid AND title IN ('One', 'Two', 'Three', 'Four') ORDER BY title`)) as unknown as { title: string; via: string | null }[]
    assert.deepEqual([...made], ['Four', 'One', 'Three', 'Two'].map((title) => ({ title, via: 'Claude' })))
  })
})
