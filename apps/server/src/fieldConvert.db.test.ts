// A property's type changes and its values go with it (docs/adr/2730-*): every pair of types, what does not fit,
// the way back, who sees what in the answers, the same rules over MCP, and what 10,000 rows cost in events.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { CollectionField, FieldChangesDTO, FieldType } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] changing a property type', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { formatCell } = await import('./collectionQuery/values')
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  let ada: U
  let bob: U
  let ws: { id: string }
  let mcp: Awaited<ReturnType<typeof h.connectMcp>>
  let projects: string
  let alpha: string
  after(async () => {
    await mcp?.close()
    await app.close()
    await closeDb()
  })

  const raw = (u: U, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie, ...headers }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const req = async (u: U, method: string, url: string, payload?: unknown, headers?: Record<string, string>) => {
    const r = await raw(u, method, url, payload, headers)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const table = async (title: string, fields: CollectionField[], values: unknown[], u = ada, extra: Record<string, unknown> = {}) => {
    const { page } = await req(u, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title, fields, ...extra })
    const ids: string[] = []
    for (let i = 0; i < values.length; i += 500) {
      const made = await db
        .insert(schema.pages)
        .values(values.slice(i, i + 500).map((v, k) => ({ workspaceId: ws.id, parentId: page.id, kind: 'doc' as const, scope: page.scope, title: `r${i + k}`, props: (v === undefined ? {} : { x: v }) as object, sortOrder: i + k + 1, createdBy: u.id })))
        .returning({ id: schema.pages.id })
      ids.push(...made.map((r) => r.id))
    }
    return { id: page.id as string, ids }
  }
  const put = (id: string, fields: CollectionField[], u = ada, headers?: Record<string, string>) =>
    req(u, 'PUT', `/pages/${id}/collection/fields`, { fields }, headers) as Promise<{ collection: { fields: CollectionField[] }; changes?: FieldChangesDTO['changes'] }>
  const check = (id: string, fields: CollectionField[], u = ada) => req(u, 'POST', `/pages/${id}/collection/fields/check`, { fields }) as Promise<FieldChangesDTO>
  const load = async (id: string, u = ada) => {
    const r = await req(u, 'GET', `/pages/${id}/collection`)
    return { field: r.collection.fields[0] as CollectionField, fields: r.collection.fields as CollectionField[], rows: r.rows as { id: string; props: Record<string, unknown> }[], refs: r.refs as Record<string, { title: string }> }
  }
  const names = () => new Map([[ada.id, 'Ada'], [bob.id, 'Bob']])
  /** What each cell says on the screen. */
  const shown = async (id: string) => {
    const { field, rows, refs } = await load(id)
    const refTitles = new Map(Object.entries(refs).map(([k, v]) => [k, v.title]))
    return rows.map((r) => formatCell({ kind: 'field', field } as Parameters<typeof formatCell>[0], '', r.props, { refTitles, personNames: names() }))
  }
  const stored = async (id: string) =>
    (await db.select({ props: schema.pages.props }).from(schema.pages).where(eq(schema.pages.parentId, id)).orderBy(schema.pages.sortOrder)).map((r) => r.props as Record<string, unknown>)
  const OPTS = [{ id: 'aaaa0001', name: 'Todo', color: 'gray' as const }, { id: 'aaaa0002', name: '2026-12-20', color: 'red' as const }, { id: 'aaaa0003', name: '12', color: 'blue' as const }]
  const of = (type: FieldType, more: Partial<CollectionField> = {}): CollectionField => ({ id: 'x', name: 'X', type, ...more })

  before(async () => {
    ada = await h.makeUser('Ada')
    bob = await h.makeUser('Bob')
    ws = await h.makeWorkspace(ada, [bob])
    mcp = await h.connectMcp(app, ada, await h.mintToken(ada, 'notes', 'Claude'), { user: { ...ada, via: 'Claude' } })
    const p = await table('Projects', [of('text')], [undefined])
    projects = p.id
    alpha = p.ids[0]
    await req(ada, 'PATCH', `/pages/${alpha}`, { title: 'Alpha' })
  })

  // source type → its cells; target type → what they say afterwards ('' = blank)
  const SRC = (): Record<string, { field: CollectionField; cells: unknown[] }> => ({
    text: { field: of('text'), cells: ['Todo', '1,200원', '2026. 12. 20.', 'O', 'Ada', 'a, b'] },
    number: { field: of('number'), cells: [12, 1, 0] },
    select: { field: of('select', { options: OPTS }), cells: ['aaaa0001', 'aaaa0002', 'aaaa0003'] },
    multiSelect: { field: of('multiSelect', { options: OPTS }), cells: [['aaaa0001', 'aaaa0003'], ['aaaa0002'], []] },
    date: { field: of('date'), cells: ['2026-12-20'] },
    checkbox: { field: of('checkbox'), cells: [true, false, undefined] },
    person: { field: of('person'), cells: [ada.id, bob.id] },
    url: { field: of('url'), cells: ['https://a.example/x'] },
    relation: { field: of('relation', { relation: { targetPageId: projects } }), cells: [[alpha]] },
    formula: { field: of('formula', { formula: { expression: '1 + 1' } }), cells: [undefined] },
  })
  const WANT: Record<string, Record<string, string[]>> = {
    text: {
      number: ['', '1200', '', '', '', ''],
      select: ['Todo', '1,200원', '2026. 12. 20.', 'O', 'Ada', 'a, b'],
      multiSelect: ['Todo', '1,200원', '2026. 12. 20.', 'O', 'Ada', 'a, b'],
      date: ['', '', '2026-12-20', '', '', ''],
      checkbox: ['false', 'false', 'false', 'true', 'false', 'false'],
      person: ['', '', '', '', 'Ada', ''],
      url: ['Todo', '1,200원', '2026. 12. 20.', 'O', 'Ada', 'a, b'],
      relation: ['', '', '', '', '', ''],
      formula: ['', '', '', '', '', ''],
    },
    number: { text: ['12', '1', '0'], select: ['12', '1', '0'], multiSelect: ['12', '1', '0'], date: ['', '', ''], checkbox: ['false', 'true', 'false'], person: ['', '', ''], url: ['12', '1', '0'] },
    select: { text: ['Todo', '2026-12-20', '12'], number: ['', '', '12'], multiSelect: ['Todo', '2026-12-20', '12'], date: ['', '2026-12-20', ''], checkbox: ['false', 'false', 'false'], person: ['', '', ''], url: ['Todo', '2026-12-20', '12'] },
    multiSelect: { text: ['Todo, 12', '2026-12-20', ''], select: ['', '2026-12-20', ''], number: ['', '', ''], date: ['', '2026-12-20', ''], url: ['Todo, 12', '2026-12-20', ''] },
    date: { text: ['2026-12-20'], select: ['2026-12-20'], multiSelect: ['2026-12-20'], number: [''], checkbox: ['false'], url: ['2026-12-20'] },
    checkbox: { text: ['✓', '', ''], select: ['✓', '', ''], number: ['1', '', ''], date: ['', '', ''] },
    person: { text: ['Ada', 'Bob'], select: ['Ada', 'Bob'], multiSelect: ['Ada', 'Bob'], number: ['', ''], checkbox: ['false', 'false'], url: ['Ada', 'Bob'] },
    url: { text: ['https://a.example/x'], select: ['https://a.example/x'], email: ['https://a.example/x'], number: [''] },
    relation: { text: ['Alpha'], select: ['Alpha'], multiSelect: ['Alpha'], number: [''], person: [''] },
    formula: { text: [''], number: [''] },
  }
  const EXTRA: Partial<Record<FieldType, Partial<CollectionField>>> = { select: { options: [] }, multiSelect: { options: [] }, formula: { formula: { expression: '1 + 1' } } }

  for (const from of Object.keys(WANT)) {
    it(`${from} → every type: the cells say the same, or are counted; and all of them come back`, async () => {
      const src = SRC()[from]
      const wrong: string[] = []
      for (const to of Object.keys(WANT[from]) as FieldType[]) {
        const t = await table(`${from}-${to}`, [src.field], src.cells)
        const was = await stored(t.id)
        const wasShown = await shown(t.id)
        const keep = ['select', 'multiSelect'].includes(from) && ['select', 'multiSelect'].includes(to) ? { options: OPTS } : {}
        const target = to === 'relation' ? of('relation', { relation: { targetPageId: projects } }) : of(to, { ...EXTRA[to], ...keep })
        const said = await raw(ada, 'POST', `/pages/${t.id}/collection/fields/check`, { fields: [target] })
        const r = await put(t.id, [target])
        const now = await shown(t.id)
        if (process.env.PAIRS) console.log(JSON.stringify({ from, to, stored: await stored(t.id), shown: now, changes: r.changes }))
        if (to !== 'formula' && JSON.stringify(now) !== JSON.stringify(WANT[from][to])) wrong.push(`${from}→${to}: ${JSON.stringify(now)} instead of ${JSON.stringify(WANT[from][to])}`)
        if (said.statusCode !== 200 || JSON.stringify(said.json().changes) !== JSON.stringify(r.changes)) wrong.push(`${from}→${to}: the check said ${said.body.slice(0, 200)}, the change did ${JSON.stringify(r.changes)}`)
        await put(t.id, [src.field])
        if (JSON.stringify(await shown(t.id)) !== JSON.stringify(wasShown)) wrong.push(`${from}→${to}→${from}: ${JSON.stringify(await shown(t.id))} instead of ${JSON.stringify(wasShown)}`)
        const back = (await stored(t.id)).map((p) => (to === 'person' ? { x: p.x } : p)) // who a name was is kept next to it
        const extra = back.flatMap((p) => Object.keys(p)).filter((k) => k !== 'x')
        if (extra.length) wrong.push(`${from}→${to}→${from}: left ${extra}`)
        if (!['select', 'multiSelect', 'checkbox', 'formula'].includes(from) && JSON.stringify(back) !== JSON.stringify(was)) wrong.push(`${from}→${to}→${from}: stored ${JSON.stringify(back)} instead of ${JSON.stringify(was)}`)
      }
      assert.deepEqual(wrong, [])
    })
  }

  it('text → select: one option per value in the order of the rows; two spellings stay two', async () => {
    const t = await table('Opt', [of('text')], ['신입', ' 재학 ', '신입', 'Done', 'done', '', undefined])
    const c = await check(t.id, [of('select', { options: [] })])
    assert.deepEqual(c.changes, [{ fieldId: 'x', name: 'X', from: 'text', to: 'select', values: 5, misfits: 0, examples: [], newOptions: ['신입', '재학', 'Done', 'done'] }])
    assert.deepEqual((await load(t.id)).field.options, undefined, 'the check writes nothing')
    await put(t.id, [of('select', { options: [{ id: 'mine', name: '재학', color: 'pink' }] })])
    const { field, rows } = await load(t.id)
    assert.deepEqual(field.options!.map((o) => o.name), ['재학', '신입', 'Done', 'done'])
    assert.equal(rows[1].props.x, 'mine', 'an option typed before saving takes its values')
  })

  it('60 different values: the 50 used most become options, the others are named and come back', async () => {
    const vals = Array.from({ length: 60 }, (_, i) => `v${i}`)
    const t = await table('Many', [of('text')], [...vals, 'v59', 'v59', 'x'.repeat(61)])
    const [c] = (await put(t.id, [of('select', { options: [] })])).changes!
    assert.equal(c.newOptions.length, 50)
    assert.ok(c.newOptions.includes('v59'))
    assert.deepEqual([c.values, c.misfits, c.examples.length], [63, 11, 3])
    const cells = await shown(t.id)
    assert.equal(cells.filter(Boolean).length, 52)
    await put(t.id, [of('text')])
    assert.equal((await stored(t.id))[62].x, 'x'.repeat(61))
    assert.deepEqual((await stored(t.id)).slice(0, 60).map((p) => p.x), vals)
  })

  it('a cell written after the change keeps what was written; one left alone gives its old value back', async () => {
    const t = await table('Back', [of('text')], ['미정', '추후', '3만', '20,000원'])
    await put(t.id, [of('number')])
    await req(ada, 'PATCH', `/pages/${t.ids[0]}/props`, { props: { x: 7 } })
    await req(ada, 'PATCH', `/pages/${t.ids[1]}/props`, { props: { x: 7 } })
    await req(ada, 'PATCH', `/pages/${t.ids[1]}/props`, { props: { x: null } })
    await req(ada, 'PATCH', `/pages/${t.id}/collection/rows/batch`, { rows: [{ id: t.ids[2], props: { x: 30000 } }] })
    await put(t.id, [of('text')])
    assert.deepEqual((await stored(t.id)).map((p) => p.x), ['7', undefined, '30000', '20,000원'])
  })

  it('old values never travel: rows, one row, templates and the change feed do not carry them', async () => {
    const t = await table('Quiet', [of('text')], ['비밀 메모'])
    await put(t.id, [of('number')])
    assert.ok(JSON.stringify(await stored(t.id)).includes('비밀 메모'))
    for (const url of [`/pages/${t.id}/collection`, `/pages/${t.ids[0]}/row?raw=1`]) assert.doesNotMatch((await raw(ada, 'GET', url)).body, /비밀|was:/, url)
    await req(ada, 'PATCH', `/pages/${t.ids[0]}/props`, { props: { 'was:x': { t: 'text', v: 'planted', s: '' } } })
    await put(t.id, [of('text')])
    assert.deepEqual((await stored(t.id))[0], { x: '비밀 메모' })
  })

  it('values of a type change made before this release are found again', async () => {
    // 0.28 left the text under a select without options
    const t = await table('Old', [of('select', { options: [] })], ['신입', '재학', 'ab12cd34'])
    await put(t.id, [of('text')])
    assert.deepEqual(await shown(t.id), ['신입', '재학', ''])
  })

  it('links and rows the editor cannot see: not in the counts, the examples or the options, and not lost', async () => {
    const secret = await table('Bob only', [of('text')], [undefined], bob, { scope: 'private' })
    await db.update(schema.pages).set({ title: 'Hidden plan' }).where(eq(schema.pages.id, secret.ids[0]))
    const rel = of('relation', { relation: { targetPageId: secret.id } })
    const t = await table('Shared', [of('text')], [[secret.ids[0]]])
    await db.update(schema.collections).set({ fields: [rel] }).where(eq(schema.collections.pageId, t.id))
    const res = await raw(ada, 'POST', `/pages/${t.id}/collection/fields/check`, { fields: [of('text')] })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(res.json().changes.map((c: { values: number; misfits: number }) => [c.values, c.misfits]), [[0, 0]])
    const done = await raw(ada, 'PUT', `/pages/${t.id}/collection/fields`, { fields: [of('text')] })
    assert.doesNotMatch(done.body + (await raw(ada, 'GET', `/pages/${t.id}/collection`)).body, new RegExp(`Hidden plan|${secret.ids[0]}`))
    await put(t.id, [rel], bob)
    assert.deepEqual((await stored(t.id))[0].x, [secret.ids[0]])

    // the title of a page only Bob sees is not written into a database others see, but he is told
    const own = await put(t.id, [of('text')], bob)
    assert.deepEqual([own.changes![0].values, own.changes![0].misfits, own.changes![0].examples], [1, 1, ['Hidden plan']])
    assert.doesNotMatch(JSON.stringify((await load(t.id)).rows), /Hidden plan/)
    await put(t.id, [rel], bob)
    assert.deepEqual((await stored(t.id))[0], { x: [secret.ids[0]] })

    const bin = await table('Bin', [of('text')], ['kept', 'thrown away'])
    await req(ada, 'DELETE', `/pages/${bin.ids[1]}`)
    const c = await put(bin.id, [of('select', { options: [] })])
    assert.deepEqual([c.changes![0].values, c.changes![0].newOptions], [1, ['kept']])
    await put(bin.id, [of('text')])
    assert.equal((await stored(bin.id))[1].x, 'thrown away', 'a row in the trash is converted both ways')
  })

  it('the check needs what the change needs', async () => {
    const t = await table('Locked', [of('text')], ['a'])
    const mine = await table('Mine', [of('text')], ['a'], ada, { scope: 'private' })
    const guest = await h.makeUser('Out')
    const body = { fields: [of('number')] }
    assert.equal((await raw(guest, 'POST', `/pages/${t.id}/collection/fields/check`, body)).statusCode, (await raw(guest, 'PUT', `/pages/${t.id}/collection/fields`, body)).statusCode)
    assert.equal((await raw(bob, 'POST', `/pages/${mine.id}/collection/fields/check`, body)).statusCode, 404)
    await req(ada, 'PUT', `/pages/${t.id}/lock`, { locked: true, editorIds: [] })
    const [a, b] = [await raw(bob, 'POST', `/pages/${t.id}/collection/fields/check`, body), await raw(bob, 'PUT', `/pages/${t.id}/collection/fields`, body)]
    assert.deepEqual([a.statusCode, a.json().error.code], [b.statusCode, b.json().error.code])
    assert.equal(a.statusCode, 403)
  })

  it('options taken away are counted by the rows that hold them', async () => {
    const t = await table('Gone', [of('select', { options: OPTS })], ['aaaa0001', 'aaaa0001', 'aaaa0002'])
    assert.deepEqual((await check(t.id, [of('select', { options: OPTS.slice(1) })])).removedOptions, [{ fieldId: 'x', name: 'X', options: ['Todo'], rows: 2 }])
    assert.deepEqual((await check(t.id, [of('select', { options: OPTS })])).removedOptions, [])
  })

  it('row template defaults go with the property', async () => {
    const t = await table('Tpl', [of('text')], ['신입'])
    const { template } = await req(ada, 'POST', `/pages/${t.id}/collection/row-templates`, { name: 'New', props: { x: '신입' } })
    await put(t.id, [of('select', { options: [] })])
    const [row] = await db.select({ props: schema.collectionRowTemplates.props }).from(schema.collectionRowTemplates).where(eq(schema.collectionRowTemplates.id, template.id))
    assert.equal((row.props as { x: string }).x, (await load(t.id)).field.options![0].id)
  })

  it('row template defaults that do not fit are kept but not sent', async () => {
    const t = await table('TplQuiet', [of('text')], ['1'])
    const { template } = await req(ada, 'POST', `/pages/${t.id}/collection/row-templates`, { name: 'New', props: { x: '비밀 메모' } })
    await put(t.id, [of('number')])
    const [row] = await db.select({ props: schema.collectionRowTemplates.props }).from(schema.collectionRowTemplates).where(eq(schema.collectionRowTemplates.id, template.id))
    assert.ok(JSON.stringify(row.props).includes('비밀 메모'))
    const list = await raw(ada, 'GET', `/pages/${t.id}/collection/row-templates`)
    assert.ok(list.body.includes(template.id))
    assert.doesNotMatch(list.body, /비밀|was:/)
  })

  it('one person changes the type while another renames the property: both stay (docs/adr/2720-*)', async () => {
    const t = await table('Both', [of('text')], ['신입', '재학'])
    const base = [(await load(t.id)).field]
    await put(t.id, [of('select', { options: [] })])
    const options = (await load(t.id)).field.options!
    assert.deepEqual(options.map((o) => o.name), ['신입', '재학'])
    await req(ada, 'PUT', `/pages/${t.id}/collection/fields`, { fields: [{ ...base[0], name: '분류' }], baseFields: base })
    const { field } = await load(t.id)
    assert.deepEqual([field.name, field.type, field.options], ['분류', 'select', options])
    assert.deepEqual(await stored(t.id), options.map((o) => ({ x: o.id })))
  })

  it('update_fields: the same change, and what does not fit is named', async () => {
    const t = await table('Agent', [of('text')], ['12', '미정'])
    const r = await mcp.tool('update_fields', { collectionId: t.id, change: [{ field: 'X', type: 'number' }] })
    assert.equal(r.isError, false, r.text)
    assert.match(r.text, /1 of 2 values do(es)? not fit/)
    assert.match(r.text, /미정/)
    assert.deepEqual(await shown(t.id), ['12', ''])
    const b = await mcp.tool('update_fields', { collectionId: t.id, change: [{ field: 'X', type: 'select', options: ['12'] }] })
    assert.equal(b.isError, false, b.text)
    assert.deepEqual(await shown(t.id), ['12', '미정'])
  })

  it('10,000 rows: one transaction, no event, webhook or edit time per row', async () => {
    const t = await table('Big', [of('text')], Array.from({ length: 10_000 }, (_, i) => (i % 100 ? `팀 ${i % 40}` : `메모 ${i}`)))
    const count = async () => ((await db.execute(sql`SELECT (SELECT count(*)::int FROM outbox WHERE payload::text LIKE ${`%${ws.id}%`}) AS o, (SELECT count(*)::int FROM page_changes WHERE workspace_id = ${ws.id}) AS c, (SELECT max(updated_at)::text FROM pages WHERE parent_id = ${t.id}) AS u`)) as unknown as object[])[0]
    const before = await count()
    const time = async (what: string, f: () => Promise<unknown>) => {
      const at = performance.now()
      const r = await f()
      console.log(`      ${what}: ${Math.round(performance.now() - at)} ms`)
      return r
    }
    await time('check', () => check(t.id, [of('select', { options: [] })]))
    const r = (await time('text → select', () => put(t.id, [of('select', { options: [] })]))) as Awaited<ReturnType<typeof put>>
    assert.equal(r.changes![0].values, 10_000)
    assert.equal(r.changes![0].newOptions.length, 50)
    await time('select → text', () => put(t.id, [of('text')]))
    assert.deepEqual(await count(), before)
    assert.equal((await stored(t.id))[100].x, '메모 100')
  })
})
