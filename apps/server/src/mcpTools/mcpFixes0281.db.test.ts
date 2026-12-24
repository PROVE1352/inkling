// MCP tool defects fixed in 0.28.1 (docs/adr/2610-* .. 2613-*), one describe per defect (D1–D15 of the
// audit): private pages are private from the start, a finished write never reads as a failure, what
// agents may do where edits are reviewed, names in view configs, creating several documents at once,
// update_fields against a person's edit in between, renaming options, and the smaller ones.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'
import type { CollectionField, ViewConfig } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] MCP fixes 0.28.1', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, eq, isNull, sql } = await import('drizzle-orm')
  const { sha256 } = await import('../oauth')
  const collab = await import('../collab')
  const { drainChangeLog } = await import('../context/changeLog')
  const { flushNotifications } = await import('../notify/engine')

  const app = await h.buildTestApp()
  const limited = await h.buildTestApp({ rateLimit: true })
  const alice = await h.makeUser('Alice')
  const bob = await h.makeUser('Bob')
  const ws = await h.makeWorkspace(alice, [bob])
  // a workspace whose agent edits all wait for a person
  const reviewed = await h.makeWorkspace(alice, [bob])

  type Mcp = Awaited<ReturnType<typeof h.connectMcp>>
  const open: Mcp[] = []
  const connect = async (over: Record<string, unknown> = {}, u = alice): Promise<Mcp> => {
    const token = await h.mintToken(u, 'notes', `${u.name} Agent`)
    const [grant] = await db.select({ id: schema.oauthGrants.id }).from(schema.oauthGrants).where(eq(schema.oauthGrants.accessHash, sha256(token)))
    const m = await h.connectMcp(app, { ...u, via: `${u.name} Agent`, grantId: grant.id }, token, over)
    open.push(m)
    return m
  }
  const A = await connect()

  after(async () => {
    for (const m of open) await m.close()
    await collab.destroyCollab()
    await app.close()
    await limited.close()
    await closeDb()
  })

  const req = (u: { cookie: string }, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const word = () => `zq${randomUUID().slice(0, 8)}`
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/
  const idIn = (t: string) => {
    const m = UUID.exec(t)
    assert.ok(m, `no id in: ${t}`)
    return m[0]
  }
  const fieldsOf = async (id: string) =>
    ((await db.select({ f: schema.collections.fields }).from(schema.collections).where(eq(schema.collections.pageId, id)))[0]?.f ?? []) as CollectionField[]
  const field = async (id: string, name: string) => {
    const f = (await fieldsOf(id)).find((x) => x.name === name)
    assert.ok(f, `no field ${name}`)
    return f
  }
  const rowsOf = (id: string) =>
    db
      .select({ id: schema.pages.id, title: schema.pages.title, props: schema.pages.props })
      .from(schema.pages)
      .where(and(eq(schema.pages.parentId, id), isNull(schema.pages.deletedAt)))
  const propsOf = async (rowId: string) =>
    ((await db.select({ p: schema.pages.props }).from(schema.pages).where(eq(schema.pages.id, rowId)))[0]?.p ?? {}) as Record<string, unknown>
  const rowVersion = async (rowId: string) => (await req(alice, 'GET', `/pages/${rowId}/row`)).json().row.version as string
  const collection = async (workspaceId = ws.id, fields: Record<string, unknown>[] = [
    { name: 'Status', type: 'select', options: ['Todo', 'Doing', 'Done'] },
    { name: 'Notes', type: 'text' },
    { name: 'Cost', type: 'number' },
    { name: 'Due', type: 'date' },
    { name: 'Owner', type: 'person' },
  ]) => {
    const r = await A.tool('create_collection', { workspaceId, title: `DB ${word()}`, fields })
    assert.equal(r.isError, false, r.text)
    return idIn(r.text)
  }
  const row = async (collectionId: string, title: string, properties: Record<string, unknown> = {}) => {
    const r = await A.tool('create_row', { collectionId, title, properties })
    assert.equal(r.isError, false, r.text)
    return idIn(r.text)
  }

  // -------------------------------------------------------------------------
  describe('D1 create_page(private=true)', () => {
    it('is private from the first moment, body and exact title included, with nothing left to go wrong', async () => {
      const w = word()
      const title = `급여/계획 ${w}`
      const calls: string[] = []
      const seenShared: string[] = []
      const m = await connect({
        app: h.interceptApp(app, {
          // the second request of 0.28.0 (move to the private section) is refused
          before: (r) => (r.method === 'PATCH' ? h.errorAnswer(429, 'RATE_LIMITED') : undefined),
          after: async (r) => {
            calls.push(`${r.method} ${r.url}`)
            const shared = await db
              .select({ id: schema.pages.id })
              .from(schema.pages)
              .where(and(eq(schema.pages.workspaceId, ws.id), eq(schema.pages.scope, 'shared'), sql`${schema.pages.title} LIKE ${`%${w}%`}`))
            if (shared.length) seenShared.push(`${r.method} ${r.url}`)
          },
        }),
      })
      const r = await m.tool('create_page', { workspaceId: ws.id, title, markdown: `# ${title}\n\n비밀 본문 ${w} @Bob`, private: true })
      assert.deepEqual(seenShared, [], 'the page was shared after these requests')
      assert.equal(r.isError, false, r.text)
      const out = JSON.parse(r.text) as { id: string; title: string; section: string; parentId: string | null }
      assert.equal(out.title, title)
      assert.equal(out.section, 'private')
      assert.equal(out.parentId, null)
      const [p] = await db.select().from(schema.pages).where(eq(schema.pages.id, out.id))
      assert.equal(p.scope, 'private')
      assert.equal(p.title, title)
      assert.equal(p.createdVia, 'Alice Agent')
      assert.equal(calls.filter((c) => !c.startsWith('GET')).length, 1, `one write: ${calls.join(', ')}`)
      const body = (await A.tool('read_page', { pageId: out.id })).text
      assert.match(body, new RegExp(`비밀 본문 ${w}`))
      assert.equal(body.split(`급여/계획 ${w}`).length - 1, 1, 'the title is not repeated in the body')
    })

    it('leaves no trace for other members: change log, feed, webhooks, notifications', async () => {
      await db.insert(schema.workspaceWebhooks).values({ workspaceId: ws.id, kind: 'slack', url: 'https://hooks.slack.com/services/T/B/x', events: ['page_created', 'page_updated', 'comment'] as never })
      const w = word()
      const B = await connect({}, bob)
      const cursor = /cursor: (\S+)/.exec((await B.tool('changes_since', {})).text)?.[1]
      assert.ok(cursor)
      const r = await A.tool('create_page', { workspaceId: ws.id, title: `연봉/표 ${w}`, markdown: `## 표\n\n숫자 ${w} @Bob`, private: true })
      assert.equal(r.isError, false, r.text)
      const id = (JSON.parse(r.text) as { id: string }).id
      const queued = (await db.execute(sql`SELECT topic FROM outbox WHERE payload::text LIKE ${`%${id}%`} AND topic IN ('webhook', 'notify')`)) as unknown as unknown[]
      assert.equal(queued.length, 0, 'nothing queued for webhooks or notifications')
      await drainChangeLog()
      await flushNotifications()
      const log = await db.select({ kind: schema.pageChanges.kind, scope: schema.pageChanges.scope }).from(schema.pageChanges).where(eq(schema.pageChanges.pageId, id))
      assert.deepEqual(log, [{ kind: 'page_added', scope: 'private' }])
      for (const text of [
        (await B.tool('changes_since', { cursor })).text,
        (await B.tool('list_pages', { workspaceId: ws.id })).text,
        (await B.tool('search', { query: w })).text.replaceAll(`"${w}"`, ''),
        (await req(bob, 'GET', `/workspaces/${ws.id}/activity`)).body,
      ]) {
        assert.ok(!text.includes(id) && !text.includes(`연봉/표 ${w}`), text)
      }
      const told = await db.select().from(schema.notifications).where(and(eq(schema.notifications.userId, bob.id), eq(schema.notifications.pageId, id)))
      assert.equal(told.length, 0)
    })

    it('shared and nested documents are created as before, also with characters a file name cannot hold', async () => {
      const shared = JSON.parse((await A.tool('create_page', { workspaceId: ws.id, title: 'a/b: c?', markdown: '---\nx: 1\n---\n## H\n\nbody' })).text) as { id: string; title: string; section: string }
      assert.equal(shared.title, 'a/b: c?')
      assert.equal(shared.section, 'shared')
      const child = JSON.parse((await A.tool('create_page', { title: 'child', parentId: shared.id })).text) as { id: string; parentId: string; workspaceId: string }
      assert.equal(child.parentId, shared.id)
      assert.equal(child.workspaceId, ws.id)
      const read = (await A.tool('read_page', { pageId: shared.id })).text
      assert.match(read, /## H\n\nbody/)
      assert.doesNotMatch(read, /x: 1/)
      await drainChangeLog()
      const [added] = await db.select().from(schema.pageChanges).where(and(eq(schema.pageChanges.pageId, shared.id), eq(schema.pageChanges.kind, 'page_added')))
      assert.equal(added.viaClient, 'Alice Agent')
    })

    it('a long non-English body (over 1 MiB) still fits in one call', async () => {
      const r = await A.tool('create_page', { workspaceId: ws.id, title: `길다 ${word()}`, markdown: '가나다라마바사아자차\n\n'.repeat(35_000) })
      assert.equal(r.isError, false, r.text.slice(0, 400))
    })
  })

  // -------------------------------------------------------------------------
  describe('D5 several documents', () => {
    const conn = async () => h.connectMcp(limited, { ...alice, via: 'Alice Agent' }, await h.mintToken(alice, 'notes', 'Alice Agent'))
    it('five at once and thirty in a minute are all created; a limit against floods stays', async () => {
      const m = await conn()
      open.push(m)
      const at = (title: string) => m.tool('create_page', { workspaceId: ws.id, title, markdown: `## H\n\n${title}` })
      const five = await Promise.all([1, 2, 3, 4, 5].map((n) => at(`p${n}`)))
      assert.deepEqual(five.filter((r) => r.isError).map((r) => r.text), [])
      for (let i = 6; i <= 30; i++) {
        const r = await at(`p${i}`)
        assert.equal(r.isError, false, `#${i}: ${r.text}`)
      }
      let refused = 0
      for (let i = 31; i <= 70; i++) if ((await at(`p${i}`)).isError) refused++
      assert.ok(refused > 0, 'some limit applies')
    })
  })

})
