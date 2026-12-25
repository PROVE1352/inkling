// "Today" and the day of created time through the routes and MCP, with the server in Seoul, New York
// (daylight saving) and without a zone (docs/adr/2740-*; KNOWN-ISSUES B-L6, AGENT-E4, COLL17-4).
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, afterEach, before, describe, it, mock } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL
const TZ = process.env.TZ
const setZone = (zone: string | undefined) => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
}

describe('[db] the server’s day', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { closeDb, db } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq } = await import('drizzle-orm')
  const collab = await import('./collab')
  const { clearChartCache } = await import('./charts/aggregate')
  const { matchesFilter } = await import('@inkling/shared')
  const app = await h.buildTestApp()
  after(async () => {
    setZone(TZ)
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  afterEach(() => {
    mock.timers.reset()
    setZone(TZ)
  })
  /** The server's clock and zone for one test. Only Date is faked. */
  const at = (iso: string, zone: string) => {
    setZone(zone)
    mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) })
  }

  const alice = await h.makeUser('alice')
  const ws = await h.makeWorkspace(alice)
  const as = async (method: string, url: string, payload?: unknown) => {
    const res = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: alice.cookie }, payload: payload as object })
    assert.equal(res.statusCode, 200, `${method} ${url}: ${res.body.slice(0, 300)}`)
    return res
  }
  const token = await h.mintToken(alice)
  const due = { id: 'due', name: 'Due', type: 'date' as const }
  const made = { id: 'ct', name: 'Created', type: 'createdTime' as const }
  let coll = ''
  let clock = ''
  // moments around midnight in Seoul (15:00Z), UTC and New York, daylight-saving days included
  const MOMENTS = [
    '2026-01-01T14:59:59.999Z', '2026-01-01T15:00:00.000Z', '2026-01-01T23:59:59.999Z', '2026-01-02T00:00:00.000Z', '2026-01-02T15:00:00.000Z',
    '2026-03-08T04:59:59.999Z', '2026-03-08T05:00:00.000Z', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00.000Z',
    '2026-11-01T03:59:59.999Z', '2026-11-01T04:00:00.000Z', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00.000Z',
  ]

  before(async () => {
    const mk = async (title: string, fields: unknown[]) => {
      const id = (await as('POST', '/pages', { workspaceId: ws.id, kind: 'collection', title })).json().page.id as string
      await as('PUT', `/pages/${id}/collection/fields`, { fields })
      return id
    }
    coll = await mk('Tasks', [due])
    clock = await mk('Clock', [made])
    await db.insert(schema.pages).values(
      ['2026-01-01', '2026-01-02', '2026-01-03'].map((d, i) => ({ workspaceId: ws.id, parentId: coll, title: `due ${d}`, createdBy: alice.id, props: { due: d }, sortOrder: i })),
    )
    await db.insert(schema.pages).values(
      MOMENTS.map((m, i) => ({ workspaceId: ws.id, parentId: clock, title: m, createdBy: alice.id, sortOrder: i, createdAt: new Date(m), updatedAt: new Date(m) })),
    )
  })

  const titles = async (id: string, filter: string) =>
    ((await as('GET', `/pages/${id}/collection/query?limit=100&filter=${encodeURIComponent(filter)}`)).json() as { rows: { cells: string[] }[] }).rows.map((r) => r.cells[0])
  const QUERY = 'LIST FROM "Tasks" WHERE due = date(today)'
  const queried = async (body: object = {}) =>
    ((await as('POST', `/workspaces/${ws.id}/query`, { source: QUERY, ...body })).json() as { rows: { title: string }[] }).rows.map((r) => r.title)
  const charted = async (body: object = {}) =>
    ((await as('POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'query', query: QUERY }, groupBy: { field: 'title' }, ...body })).json() as { groups: { label: string }[] }).groups.map((g) => g.label)

  it('Seoul, eight in the morning: today is today in filters, queries, charts and the download', async () => {
    at('2026-01-01T23:00:00.000Z', 'Asia/Seoul')
    assert.deepEqual(await titles(coll, 'Due = today'), ['due 2026-01-02'])
    assert.deepEqual(await titles(coll, 'Due < today'), ['due 2026-01-01'])
    assert.deepEqual(await titles(coll, 'Due = today+1'), ['due 2026-01-03'])
    assert.deepEqual(await queried(), ['due 2026-01-02'])
    assert.deepEqual(await charted(), ['due 2026-01-02'])
    const page = await h.makeDocPage(ws.id, alice.id, 'Morning', [
      { type: 'codeBlock', props: { language: 'dataview' }, content: [{ type: 'text', text: QUERY, styles: {} }], children: [] },
    ] as never)
    const md = (await as('GET', `/pages/${page.id}/export?format=md&notation=file`)).body
    assert.match(md, /due 2026-01-02/)
    assert.doesNotMatch(md, /due 2026-01-01/)
  })

  it('without a zone the same moment is still the first', async () => {
    at('2026-01-01T23:00:00.000Z', 'UTC')
    assert.deepEqual(await titles(coll, 'Due = today'), ['due 2026-01-01'])
    assert.deepEqual(await queried(), ['due 2026-01-01'])
    assert.deepEqual(await charted(), ['due 2026-01-01'])
  })

  it('a caller’s own day and offset win over the server’s', async () => {
    at('2026-01-01T23:00:00.000Z', 'Asia/Seoul')
    assert.deepEqual(await queried({ today: '2026-01-03', tzOffsetMinutes: 0 }), ['due 2026-01-03'])
    assert.deepEqual(await queried({ today: '2026-01-03' }), ['due 2026-01-03'])
    assert.deepEqual(await queried({ tzOffsetMinutes: -300 }), ['due 2026-01-01'])
    assert.deepEqual(await charted({ today: '2026-01-03', tzOffsetMinutes: 0 }), ['due 2026-01-03'])
  })

  it('an agent that writes `today` and asks for `today` finds its row', async () => {
    at('2026-01-01T23:00:00.000Z', 'Asia/Seoul')
    const mcp = await h.connectMcp(app, alice, token)
    const made1 = await mcp.tool('create_row', { collectionId: coll, title: 'written today', properties: { Due: 'today' } })
    assert.ok(!made1.isError, made1.text)
    const [row] = await db.select({ props: schema.pages.props }).from(schema.pages).where(eq(schema.pages.title, 'written today'))
    assert.equal((row.props as Record<string, unknown>).due, '2026-01-02')
    const found = await mcp.tool('query_rows', { collectionId: coll, filter: 'Due = today' })
    assert.ok(found.text.includes('written today') && found.text.includes('due 2026-01-02') && !found.text.includes('due 2026-01-01'), found.text)
    await mcp.close()
  })

  it('created time falls on the day of the server’s clock, daylight saving included', async () => {
    const days = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-03-07', '2026-03-08', '2026-03-09', '2026-10-31', '2026-11-01', '2026-11-02']
    setZone('Asia/Seoul')
    assert.deepEqual(await titles(clock, 'Created = 2026-01-02'), MOMENTS.slice(1, 4))
    setZone('America/New_York')
    assert.deepEqual(await titles(clock, 'Created = 2026-03-08'), MOMENTS.slice(6, 8))
    assert.deepEqual(await titles(clock, 'Created = 2026-11-01'), MOMENTS.slice(10, 12))
    setZone('UTC')
    assert.deepEqual(await titles(clock, 'Created = 2026-01-01'), MOMENTS.slice(0, 3))
    // every operator agrees with the evaluator the views, charts and automations use
    for (const zone of ['Asia/Seoul', 'America/New_York', 'UTC']) {
      setZone(zone)
      const want = (op: 'eq' | 'ne' | 'gt' | 'lt', d: string) => MOMENTS.filter((m) => matchesFilter(made, m, op, d))
      for (const d of days) {
        for (const [sign, op] of [['=', 'eq'], ['!=', 'ne'], ['>', 'gt'], ['<', 'lt']] as const) {
          assert.deepEqual(await titles(clock, `Created ${sign} ${d}`), want(op, d), `${zone}: Created ${sign} ${d}`)
        }
        assert.deepEqual(await titles(clock, `Created >= ${d}`), MOMENTS.filter((m) => !want('lt', d).includes(m)), `${zone}: >= ${d}`)
        assert.deepEqual(await titles(clock, `Created <= ${d}`), MOMENTS.filter((m) => !want('gt', d).includes(m)), `${zone}: <= ${d}`)
      }
    }
  })

  it('a chart of a view counts the rows the viewer’s own table shows', async () => {
    setZone('UTC')
    const v = (await as('POST', `/pages/${clock}/collection/views`, { name: 'second', type: 'table', config: { filters: [{ fieldId: 'ct', op: 'eq', value: '2026-01-02' }] } })).json()
    const viewId = (v.view?.id ?? v.id) as string
    const count = async (tz?: string) => {
      clearChartCache()
      const res = await as('POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: clock, viewId }, groupBy: { field: 'ct' }, ...(tz ? { tz } : {}) })
      const j = res.json() as { rowCount: number; groups: { key: string }[] }
      assert.deepEqual(j.groups.map((g) => g.key), ['2026-01-02'])
      return j.rowCount
    }
    assert.equal(await count(), 2, 'no zone given: the server’s day')
    assert.equal(await count('Asia/Seoul'), 3)
    assert.equal(await count('Not/AZone'), 2)
  })
})
