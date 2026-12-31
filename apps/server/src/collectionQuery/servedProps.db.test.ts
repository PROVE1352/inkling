// Values nobody sees on the screen (docs/adr/2905-*): what a removed property left in the rows and what a row brought
// from another database. They may not leave to a guest, a connection, a template, a public link or a file, and
// nothing else may have copied them.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { CollectionField, CollectionViewDTO, RowDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] stored values that are not served', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const { votesHeardBy, watchVotes, votesWatchedBy } = await import('../votes')
  const JSZip = (await import('jszip')).default
  const app = await h.buildTestApp()
  const side = (await import('fastify')).default()
  await side.register(import('@fastify/cookie'))
  await side.register(
    async (api) => {
      await (await import('../routes/pageAccess')).registerPageAccessRoutes(api)
      await (await import('../routes/public')).registerPublicRoutes(api)
    },
    { prefix: '/api' },
  )
  await side.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Bundle = { collection: { fields: CollectionField[]; views: CollectionViewDTO[] }; rows: RowDTO[]; people?: Record<string, string> }
  const W = randomBytes(3).toString('hex')
  // one word per place a value can hide in
  const word = (s: string) => `${s}${W}`
  const LEFT = word('leftover')
  const MOVED = word('salary')
  const SOUGHT = word('sought')
  const HELP = word('helptext')
  const DEFAULT = word('presetnote')
  const WORDS = [LEFT, MOVED, SOUGHT, HELP, DEFAULT]
  const KEPT = word('kept')

  let O: U // owner
  let M: U // named in a removed person property, and nowhere else
  let G: U // guest, may edit the database
  let L: U // guest of one row alone
  let ws: { id: string }
  let token: string
  let mcp: Awaited<ReturnType<typeof h.connectMcp>>
  let main: string
  let secretRow: string
  let row: string
  let moved: string
  let tpl: string

  const raw = (u: U | string, method: string, url: string, payload?: unknown, on = app) =>
    on.inject({
      method: method as 'GET',
      url: `/api${url}`,
      headers: typeof u === 'string' ? (u ? { authorization: `Bearer ${u}` } : {}) : { cookie: u.cookie },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    })
  const req = async (u: U | string, method: string, url: string, payload?: unknown, on = app) => {
    const r = await raw(u, method, url, payload, on)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const share = (page: string, u: U, level: string) => req(O, 'PUT', `/pages/${page}/access`, { userId: u.id, level }, side)
  const clean = (body: string, where: string, more: string[] = []) => {
    for (const w of [...WORDS, M.id, secretRow, ...more]) assert.ok(!body.includes(w), `${where} gives away ${w}: ${body.slice(Math.max(0, body.indexOf(w) - 200), body.indexOf(w) + 80)}`)
  }

  before(async () => {
    O = await h.makeUser('Olga')
    M = await h.makeUser('Milo')
    G = await h.makeUser('Gina')
    L = await h.makeUser('Lars')
    ws = await h.makeWorkspace(O, [M])
    token = (await req(O, 'POST', '/tokens', { name: 'full', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret
    mcp = await h.connectMcp(app, O, await h.mintToken(O, 'notes', 'Claude'), { user: { ...O, via: 'Claude' } })
    const collection = async (title: string, fields: CollectionField[]) => (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title, scope: 'shared', fields })).page.id as string
    const add = async (c: string, title: string, props: Record<string, unknown>) => (await req(O, 'POST', `/pages/${c}/collection/rows`, { title, props, template: null })).row.id as string

    const staff = await collection(`Staff ${W}`, [{ id: 'sal', name: 'Pay', type: 'text' }])
    const secret = await collection(`Hidden ${W}`, [{ id: 'x', name: 'X', type: 'text' }])
    secretRow = await add(secret, `Hidden row ${W}`, {})
    const keep: CollectionField[] = [{ id: 'note', name: 'Note', type: 'text' }, { id: 'by', name: 'Author', type: 'createdBy' }]
    const gone: CollectionField[] = [
      { id: 'old', name: 'Old', type: 'text' },
      { id: 'who', name: 'Who', type: 'person' },
      { id: 'lnk', name: 'Link', type: 'relation', relation: { targetPageId: secret } },
    ]
    main = await collection(`Main ${W}`, [...keep, ...gone])
    row = await add(main, 'first', { note: KEPT, old: LEFT, who: M.id, lnk: [secretRow] })
    moved = await add(staff, 'second', { sal: MOVED })
    await req(O, 'PATCH', `/pages/${moved}`, { parentId: main })
    tpl = (await req(O, 'POST', `/pages/${main}/collection/row-templates`, { name: 'Preset', title: 'preset', props: { note: 'n', old: DEFAULT, who: M.id } })).template.id
    const views = (await req(O, 'GET', `/pages/${main}/collection`)).collection.views as CollectionViewDTO[]
    await req(O, 'PATCH', `/collection-views/${views[0].id}`, {
      config: { filter: { mode: 'or', items: [{ fieldId: 'note', op: 'notEmpty' }, { fieldId: 'old', op: 'contains', value: SOUGHT }, { mode: 'or', items: [{ fieldId: 'old', op: 'ne', value: SOUGHT }] }] } },
    })
    await req(O, 'POST', `/pages/${main}/collection/views`, { name: 'Form', type: 'form', config: { form: { fields: [{ fieldId: 'title' }, { fieldId: 'old', description: HELP }] } } })
    await req(O, 'PUT', `/pages/${main}/collection/fields`, { fields: keep })
    await share(main, G, 'edit')
    await share(row, L, 'edit')
  })
  after(async () => {
    await mcp?.close()
    await app.close()
    await side.close()
    await closeDb()
  })

  it('the values are still stored: a member puts the property back and has them again', async () => {
    const r = (await req(O, 'GET', `/pages/${main}/collection`)) as Bundle
    assert.equal(r.rows.find((x) => x.id === row)!.props.old, LEFT)
    assert.equal(r.rows.find((x) => x.id === moved)!.props.sal, MOVED)
  })

  it('a guest gets the values of the properties there are, from every route', async () => {
    const all = (await req(G, 'GET', `/pages/${main}/collection`)) as Bundle
    assert.deepEqual(Object.keys(all.rows.find((x) => x.id === row)!.props).sort(), ['by', 'note'])
    assert.equal(all.rows.find((x) => x.id === row)!.props.note, KEPT)
    for (const url of [`/pages/${main}/collection`, `/pages/${main}/collection?rows=0`, `/pages/${row}/row?raw=1`, `/pages/${moved}/row?raw=1`, `/pages/${main}/collection/row-templates`, `/pages/${main}/collection/row-options`]) {
      const r = await raw(G, 'GET', url)
      assert.equal(r.statusCode, 200, url)
      clean(r.body, url)
    }
    for (const id of [row, moved]) clean((await raw(G, 'PATCH', `/pages/${id}/props`, { props: { note: KEPT } })).body, 'PATCH props')
    const many = { rows: [{ title: 'by guest', props: { note: 'x' } }], template: null, key: `k-${W}` }
    const made = await req(G, 'POST', `/pages/${main}/collection/rows/many`, many)
    // the same request again answers with the row as it is now, whatever it was given since
    await db.execute(sql`UPDATE pages SET props = props || ${JSON.stringify({ sal: MOVED, 'agent:who': `${M.id}|grant:x`, lnk: [secretRow] })}::jsonb WHERE id = ${made.rows[0].id}`)
    const again = await raw(G, 'POST', `/pages/${main}/collection/rows/many`, many)
    assert.ok(again.statusCode === 200 && again.json().repeated, again.body)
    clean(again.body, 'POST rows/many, repeated')
    clean((await raw(G, 'POST', `/pages/${main}/collection/rows`, { template: tpl })).body, 'POST rows with a template')
  })

  it('a guest of one row alone gets neither its values nor the id of its database', async () => {
    const r = await raw(L, 'PATCH', `/pages/${row}/props`, { props: { zz: 1 } })
    assert.equal(r.statusCode, 200, r.body)
    assert.deepEqual([r.json().row.props, r.json().row.parentId], [{}, null])
    clean(r.body, 'PATCH props of a lone row', [main, KEPT])
    clean((await raw(L, 'PATCH', `/pages/${row}`, { title: 'first' })).body, 'renaming a lone row', [main])
  })

  it('a guest cannot tell members from others by who may be assigned', async () => {
    const d = (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: `People ${W}`, scope: 'shared', fields: [{ id: 'p', name: 'P', type: 'person' }] })).page.id as string
    await share(d, G, 'edit')
    const answers = await Promise.all([M.id, L.id].map((p) => raw(G, 'POST', `/pages/${d}/collection/rows`, { title: 'x', props: { p }, template: null })))
    assert.deepEqual(answers.map((a) => [a.statusCode, a.json().error.code]), [[403, 'GUEST_PERSON'], [403, 'GUEST_PERSON']])
  })

  it('filters: people and rows are named only where one of the guest’s rows holds them; the rows shown stay the same', async () => {
    const { matchesViewFilter, viewFilterOf } = await import('@inkling/shared')
    const secret = (await req(O, 'GET', `/pages/${secretRow}/row?raw=1`)).collection.id as string
    const fields: CollectionField[] = [
      { id: 'p', name: 'P', type: 'person' },
      { id: 'r', name: 'R', type: 'relation', relation: { targetPageId: secret } },
      { id: 'n', name: 'N', type: 'rollup', rollup: { relationFieldId: 'r', targetFieldId: 'title', fn: 'count' } },
      { id: 's', name: 'S', type: 'rollup', rollup: { relationFieldId: 'r', targetFieldId: 'x', fn: 'showUnique' } },
    ]
    const c = (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: `Filters ${W}`, scope: 'shared', fields })).page.id as string
    await req(O, 'POST', `/pages/${c}/collection/rows`, { title: 'mine', props: { p: O.id, r: [secretRow] }, template: null })
    await req(O, 'POST', `/pages/${c}/collection/rows`, { title: 'nobody', template: null })
    const conditions = [
      ...[O.id, M.id].flatMap((value) => (['eq', 'ne'] as const).map((op) => ({ fieldId: 'p', op, value }))),
      { fieldId: 'r', op: 'contains' as const, value: secretRow },
      ...(['eq', 'ne', 'gt', 'lt'] as const).flatMap((op) => [0, 987641].map((value) => ({ fieldId: 'n', op, value }))),
      ...(['contains', 'ne'] as const).map((op) => ({ fieldId: 's', op, value: SOUGHT })),
    ]
    for (const [i, cond] of conditions.entries()) await req(O, 'POST', `/pages/${c}/collection/views`, { name: `view ${i}`, type: 'table', config: { filters: [cond] } })
    await share(c, G, 'view')
    const body = (await raw(G, 'GET', `/pages/${c}/collection`)).body
    const d = JSON.parse(body) as Bundle
    const configs = JSON.stringify(d.collection.views.map((v) => v.config))
    for (const w of [M.id, secretRow, SOUGHT, '987641']) assert.ok(!configs.includes(w), `a filter gives away ${w}`)
    assert.ok(configs.includes(O.id), 'the person of a row they see stays, or the view would be empty')
    const shown = (filter: ReturnType<typeof viewFilterOf>) => d.rows.filter((r) => matchesViewFilter(r.props, d.collection.fields, filter)).map((r) => r.title)
    for (const [i, cond] of conditions.entries()) assert.deepEqual(shown(viewFilterOf(d.collection.views[i + 1].config)), shown(viewFilterOf({ filters: [cond] })), JSON.stringify(cond))
  })

  it('a connection: REST with a token, and the tools of an AI', async () => {
    const rest = [
      `/pages/${main}/collection`, `/pages/${main}/collection?rows=0`, `/pages/${row}/row?raw=1`, `/pages/${row}/row`, `/pages/${moved}/row`, `/pages/${main}/collection/query?fields=*`,
      `/pages/${main}/collection/query?describe=1`, `/pages/${main}/collection/row-templates`, `/collection-row-templates/${tpl}`, `/pages/${main}/export?format=md`, `/pages/${row}/export?format=md`,
      `/pages/${row}/changes`, `/workspaces/${ws.id}/changes`, `/pages/read?ids=${row}`, ...WORDS.map((w) => `/search?q=${w}`), ...WORDS.map((w) => `/context?query=${w}`),
    ]
    for (const url of rest) {
      const r = await raw(token, 'GET', url)
      assert.ok(r.statusCode < 500, `${url}: ${r.statusCode}`)
      // the query of a search comes back in its answer
      clean(r.body.replaceAll(decodeURIComponent(/(?:q|query)=(.*)$/.exec(url)?.[1] ?? '\0'), ''), url)
    }
    clean((await raw(token, 'PATCH', `/pages/${moved}/props`, { props: { note: 'a' } })).body, 'PATCH props')
    clean((await raw(token, 'PATCH', `/collection-row-templates/${tpl}`, { name: 'Preset' })).body, 'PATCH template')
    for (const q of ['TABLE Pay, Old, Who, Link', 'LIST WHERE Old != null']) clean((await raw(token, 'POST', `/workspaces/${ws.id}/query`, { query: q })).body, q)
    clean((await raw(token, 'POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: main }, groupBy: { field: 'old' }, measure: { fn: 'count' } })).body, 'a chart of a removed property')
    const version = (await req(token, 'GET', `/pages/${row}/row`)).row.version as string
    for (const [name, args] of [
      ['query_rows', { collectionId: main }],
      ['query_rows', { collectionId: main, describe: true }],
      ['read_page', { pageId: main }],
      ['read_page', { pageId: row }],
      ['read_page', { pageId: moved }],
      ['find_context', { query: LEFT }],
      ['search', { query: MOVED }],
      ['changes_since', {}],
      ['catch_up', {}],
      ['update_row', { rowId: row, baseVersion: version, properties: { Note: KEPT } }],
    ] as [string, Record<string, unknown>][]) {
      const r = await mcp.tool(name, args)
      // the hidden row is a page of this person: a feed may list it as one
      clean(r.text.replaceAll(String(args.query ?? '\0'), '').replaceAll(/changes_since|catch_up/.test(name) ? secretRow : '\0', ''), name)
    }
  })

  it('a connection that changes a view or the properties: the answer is as clean, and what it was not shown is kept', async () => {
    const stored = async () => (await db.execute(sql`SELECT id, type, config FROM collection_views WHERE page_id = ${main} ORDER BY sort_order`)) as unknown as { id: string; type: string; config: Record<string, unknown> }[]
    const before = await stored()
    const text = JSON.stringify(before)
    assert.ok(text.includes(SOUGHT) && text.includes(HELP))
    const read = (await req(token, 'GET', `/pages/${main}/collection`)).collection as Bundle['collection']
    clean((await raw(token, 'PUT', `/pages/${main}/collection/fields`, { fields: read.fields })).body, 'PUT fields')
    for (const v of read.views) {
      for (const payload of [{ name: v.name }, { config: v.config }, { configPatch: { filter: v.config.filter ?? null, form: v.config.form ?? null } }]) {
        const r = await raw(token, 'PATCH', `/collection-views/${v.id}`, payload)
        assert.equal(r.statusCode, 200, r.body)
        clean(r.body, `PATCH view ${JSON.stringify(payload)}`)
        assert.deepEqual(await stored(), before, JSON.stringify(payload))
      }
    }
    // it takes out what it saw
    const [table] = before
    await req(token, 'PATCH', `/collection-views/${table.id}`, { config: {} })
    const left = JSON.stringify((await stored())[0].config)
    assert.ok(left.includes(SOUGHT) && !left.includes('note'), left)
    // a person in the browser has all of it, and replaces all of it
    await req(O, 'PATCH', `/collection-views/${table.id}`, { config: {} })
    assert.deepEqual((await stored())[0].config, {})
    const back = await req(O, 'PATCH', `/collection-views/${table.id}`, { config: table.config })
    assert.ok(JSON.stringify(back.view.config).includes(SOUGHT))
    const filters = [{ fieldId: 'zzz', op: 'eq', value: SOUGHT }]
    const added = await raw(token, 'POST', `/pages/${main}/collection/views`, { name: 'by token', type: 'table', config: { filters } })
    assert.equal(added.statusCode, 200, added.body)
    clean(added.body, 'POST view')
    await req(O, 'DELETE', `/collection-views/${added.json().view.id}`)
  })

  it('a row of a hidden database, shared alone, gives its title and nothing through rollups, formulas or filters', async () => {
    const { matchesViewFilter, viewFilterOf } = await import('@inkling/shared')
    const make = async (title: string, fields: CollectionField[]) => (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title, scope: 'shared', fields })).page.id as string
    const add = async (c: string, title: string, props: Record<string, unknown>) => (await req(O, 'POST', `/pages/${c}/collection/rows`, { title, props, template: null })).row.id as string
    const pay = await make(`Pay ${W}`, [{ id: 'amt', name: 'Amount', type: 'number' }, { id: 'txt', name: 'Text', type: 'text' }])
    const paid = await add(pay, 'visible title', { amt: 987641, txt: MOVED })
    const roll = (id: string, targetFieldId: string, fn: 'count' | 'sum' | 'showUnique'): CollectionField => ({ id, name: id, type: 'rollup', rollup: { relationFieldId: 'r', targetFieldId, fn } })
    const calc = (id: string, expression: string): CollectionField => ({ id, name: id, type: 'formula', formula: { expression } })
    const c = await make(`Asks ${W}`, [
      { id: 'r', name: 'R', type: 'relation', relation: { targetPageId: pay } },
      { id: 'k', name: 'K', type: 'number' },
      roll('n', 'title', 'count'), roll('s', 'amt', 'sum'), roll('u', 'txt', 'showUnique'),
      calc('fu', 'prop("u")'), calc('ff', 'prop("fu") + "!"'), calc('fk', 'prop("n") * 1000 + prop("k")'), calc('open', 'prop("k") + 1'),
    ])
    const mine = await add(c, 'linked', { r: [paid], k: 5 })
    await add(c, 'plain', { k: 9 })
    const conditions = [
      ...['n', 's', 'u', 'fu', 'ff', 'fk'].flatMap((fieldId) => (['eq', 'ne', 'contains', 'gt', 'lt'] as const).flatMap((op) => [987641, -987641, 1, 7, MOVED].map((value) => ({ fieldId, op, value })))),
      { fieldId: 'open', op: 'eq' as const, value: 6 },
      { fieldId: 'open', op: 'eq' as const, value: 424242 },
    ]
    for (let i = 0; i < conditions.length; i += 10) {
      const items = conditions.slice(i, i + 10).map((x) => ({ mode: 'and' as const, items: [x] }))
      await req(O, 'POST', `/pages/${c}/collection/views`, { name: `view ${i}`, type: 'table', config: { filter: { mode: 'or', items } } })
    }
    await share(c, G, 'edit')
    await share(paid, G, 'view')
    const body = (await raw(G, 'GET', `/pages/${c}/collection`)).body
    for (const w of [MOVED, '987641', pay]) assert.ok(!body.includes(w), `gives away ${w}: ${body.slice(Math.max(0, body.indexOf(w) - 200), body.indexOf(w) + 40)}`)
    const d = JSON.parse(body) as Bundle & { refs: Record<string, { title: string; parentId: string | null }> }
    assert.deepEqual([d.refs[paid].title, d.refs[paid].parentId], ['visible title', null], 'the row itself is theirs')
    const { r, n, s, u, fu, fk } = d.rows.find((x) => x.id === mine)!.props
    assert.deepEqual({ r, n, s, u, fk }, { r: [paid], n: 0, s: null, u: [], fk: 5 })
    assert.ok(!fu)
    const row1 = (await raw(G, 'PATCH', `/pages/${mine}/props`, { props: { k: 5 } })).body
    for (const w of [MOVED, '987641']) assert.ok(!row1.includes(w), `PATCH props gives away ${w}`)
    // the filters pick the rows they would pick by the values the guest has
    const served = d.collection.views.slice(1).flatMap((v) => v.config.filter!.items)
    const shown = (filter: ReturnType<typeof viewFilterOf>) => d.rows.filter((x) => matchesViewFilter(x.props, d.collection.fields, filter)).map((x) => x.title)
    assert.equal(served.length, conditions.length)
    for (const [i, cond] of conditions.entries()) assert.deepEqual(shown({ mode: 'and', items: [served[i]] }), shown({ mode: 'and', items: [cond] }), JSON.stringify([cond, served[i]]))
    assert.ok(body.includes('424242'), 'a formula over what the guest sees keeps its filter')
    // with the database shared too, they get all of it
    await share(pay, G, 'view')
    const all = (await req(G, 'GET', `/pages/${c}/collection`)) as Bundle
    assert.equal(all.rows.find((x) => x.id === mine)!.props.s, 987641)
  })

  it('a template file names no member, no row and no database from outside; made again it works', async () => {
    const make = async (title: string, parentId: string | null, fields: CollectionField[]) =>
      (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title, ...(parentId ? { parentId } : { scope: 'shared' }), fields })).page.id as string
    const add = async (c: string, title: string, props: Record<string, unknown>) => (await req(O, 'POST', `/pages/${c}/collection/rows`, { title, props, template: null })).row.id as string
    const secret = (await req(O, 'GET', `/pages/${secretRow}/row?raw=1`)).collection.id as string
    const root = (await req(O, 'POST', '/pages', { workspaceId: ws.id, title: `Kit ${W}`, scope: 'shared' })).page.id as string
    const teams = await make(`Teams ${W}`, root, [])
    const red = await add(teams, `Red ${W}`, {})
    const blue = await add(teams, `Blue ${W}`, {})
    const work = await make(`Work ${W}`, root, [
      { id: 'team', name: 'Team', type: 'relation', relation: { targetPageId: teams } },
      { id: 'n', name: 'N', type: 'rollup', rollup: { relationFieldId: 'team', targetFieldId: 'title', fn: 'count' } },
      { id: 'out', name: 'Out', type: 'relation', relation: { targetPageId: secret, twoWay: true } },
      { id: 'outn', name: 'OutN', type: 'rollup', rollup: { relationFieldId: 'out', targetFieldId: 'title', fn: 'showUnique' } },
      { id: 'own', name: 'Owner', type: 'person' },
      { id: 'cb', name: 'By', type: 'createdBy' },
      { id: 'note', name: 'Note', type: 'text' },
    ])
    await add(work, `Job ${W}`, { team: [red], out: [secretRow], own: M.id, note: KEPT })
    await add(work, `Other ${W}`, { team: [blue], note: 'x' })
    const has = (fieldId: string, value?: string) => ({ fieldId, op: value === undefined ? ('notEmpty' as const) : ('contains' as const), ...(value === undefined ? {} : { value }) })
    const views = (await req(O, 'GET', `/pages/${work}/collection`)).collection.views as CollectionViewDTO[]
    await req(O, 'PATCH', `/collection-views/${views[0].id}`, { config: { filters: [has('team', red), has('own', M.id), has('cb', O.id), has('out', secretRow), has('outn', SOUGHT)] } })
    await req(O, 'POST', `/pages/${work}/collection/views`, { name: 'Tree', type: 'table', config: { filter: { mode: 'or', items: [has('team', red), { mode: 'and', items: [has('own', M.id), has('note')] }] } } })
    await req(O, 'POST', `/pages/${work}/collection/views`, { name: 'Form', type: 'form', config: { form: { fields: [{ fieldId: 'title' }, { fieldId: 'own', description: 'Whose?' }] } } })
    await req(O, 'POST', `/pages/${work}/collection/row-templates`, { name: 'Mine', title: 'mine', props: { own: 'me', note: 'n' } })

    const t = (await req(O, 'POST', `/workspaces/${ws.id}/templates`, { fromPageId: root, name: `Kit ${W}`, includeSubpages: true, includeRows: true })).template.id as string
    const file = await raw(O, 'GET', `/workspaces/${ws.id}/templates/${t}/export`)
    const zip = await JSZip.loadAsync(file.rawPayload)
    const manifest = await zip.file('inkling-template.json')!.async('string')
    for (const w of [M.id, O.id, secretRow, secret, SOUGHT, red, blue, teams, work, root]) assert.ok(!manifest.includes(w), `the file names ${w}: ${manifest.slice(Math.max(0, manifest.indexOf(w) - 200), manifest.indexOf(w) + 40)}`)
    assert.ok(manifest.includes('Whose?') && manifest.includes(KEPT))

    // in another workspace, by someone else
    const B = await h.makeUser('Bea')
    const far = await h.makeWorkspace(B)
    const cut = `cut${W}`
    const payload = Buffer.concat([Buffer.from(`--${cut}\r\nContent-Disposition: form-data; name="file"; filename="kit.zip"\r\nContent-Type: application/zip\r\n\r\n`), file.rawPayload, Buffer.from(`\r\n--${cut}--\r\n`)])
    const imported = await app.inject({ method: 'POST', url: `/api/workspaces/${far.id}/templates/import`, headers: { cookie: B.cookie, 'content-type': `multipart/form-data; boundary=${cut}` }, payload })
    assert.equal(imported.statusCode, 200, imported.body)
    for (const [who, place, from] of [[B, far.id, imported.json().template.id], [O, ws.id, t]] as [U, string, string][]) {
      const made = (await req(who, 'POST', '/pages/from-template', { workspaceId: place, templateId: from })).pages as { id: string; title: string }[]
      const at = (title: string) => made.find((p) => p.title === `${title} ${W}`)!.id
      const d = (await req(who, 'GET', `/pages/${at('Work')}/collection`)) as Bundle
      const job = d.rows.find((x) => x.title === `Job ${W}`)!.props
      assert.deepEqual([job.team, job.n, job.note], [[at('Red')], 1, KEPT])
      const [first, tree, form] = d.collection.views.map((v) => v.config)
      assert.deepEqual(first.filters!.find((c) => c.fieldId === 'team'), has('team', at('Red')), 'the filter looks for the new row')
      assert.deepEqual((tree.filter!.items as { fieldId?: string }[])[0], has('team', at('Red')))
      assert.equal(form.form!.fields.length, 2)
      if (who !== B) continue
      assert.deepEqual(first.filters, [has('team', at('Red'))])
      assert.deepEqual(tree.filter, { mode: 'or', items: [has('team', at('Red')), { mode: 'and', items: [has('note')] }] })
      assert.deepEqual(d.collection.fields.map((f) => [f.id, f.type]), [['team', 'relation'], ['n', 'rollup'], ['out', 'text'], ['own', 'person'], ['cb', 'createdBy'], ['note', 'text']])
      assert.equal(job.out, undefined)
      const { matchesViewFilter, viewFilterOf } = await import('@inkling/shared')
      assert.deepEqual(d.rows.filter((x) => matchesViewFilter(x.props, d.collection.fields, viewFilterOf(first))).map((x) => x.title), [`Job ${W}`])
      const templates = (await req(who, 'GET', `/pages/${at('Work')}/collection/row-templates`)).templates as { props: object }[]
      assert.deepEqual(templates.map((x) => x.props), [{ own: 'me', note: 'n' }])
    }
  })

  it('a template of the database, new or saved before: its file, its outline and what is made of it', async () => {
    const t = (await req(O, 'POST', `/workspaces/${ws.id}/templates`, { fromPageId: main, name: `T ${W}`, includeRows: true })).template.id as string
    const stored = async () => JSON.stringify(((await db.execute(sql`SELECT content FROM templates WHERE id = ${t}`)) as unknown as { content: unknown }[])[0].content)
    clean(await stored(), 'the stored template')
    assert.ok((await stored()).includes(KEPT))
    // as 0.28 stored it
    const old = JSON.parse(await stored()) as { root: { rowTemplates: { props: object }[]; children: { props?: object }[] } }
    for (const c of old.root.children) c.props = { ...c.props, sal: MOVED, 'agent:who': M.id }
    for (const r of old.root.rowTemplates) r.props = { ...r.props, old: DEFAULT }
    await db.execute(sql`UPDATE templates SET content = ${JSON.stringify(old)}::jsonb WHERE id = ${t}`)
    const file = await raw(O, 'GET', `/workspaces/${ws.id}/templates/${t}/export`)
    assert.equal(file.statusCode, 200)
    const zip = await JSZip.loadAsync(file.rawPayload)
    const texts = await Promise.all(Object.values(zip.files).map((f) => f.async('string')))
    clean(texts.join('\n'), 'the template file')
    assert.ok(texts.join('\n').includes(KEPT))
    clean((await raw(O, 'GET', `/workspaces/${ws.id}/templates/${t}/preview`)).body, 'preview')
    await req(O, 'POST', '/pages/from-template', { workspaceId: ws.id, templateId: t })
    const copies = (await db.execute(sql`
      SELECT p.props::text AS t FROM pages p JOIN pages c ON c.id = p.parent_id WHERE c.title = ${`Main ${W}`} AND c.id <> ${main}
      UNION ALL SELECT r.props::text FROM collection_row_templates r JOIN pages c ON c.id = r.collection_id WHERE c.title LIKE ${`%${W}`} AND c.id <> ${main}
    `)) as unknown as { t: string }[]
    assert.ok(copies.some((r) => r.t.includes(KEPT)))
    clean(copies.map((r) => r.t).join('\n'), 'pages made from the template')
  })

  it('a public link: the database, its file and a document that shows it', async () => {
    const doc = (await req(O, 'POST', '/pages', { workspaceId: ws.id, title: `Doc ${W}`, scope: 'shared' })).page.id as string
    await req(O, 'PATCH', `/pages/${main}`, { parentId: doc })
    const charted = { source: { type: 'collection', collectionId: main }, kind: 'bar', groupBy: { field: 'old' } }
    await req(O, 'POST', `/pages/${doc}/content`, { markdown: `<!-- inkling:pageEmbed ${JSON.stringify({ pageId: main, viewId: '' })} -->\n\n<!-- inkling:chart ${JSON.stringify({ config: JSON.stringify(charted) })} -->\n`, mode: 'append' })
    const tokens: string[] = []
    for (const id of [main, doc]) {
      tokens.push((await req(O, 'POST', `/pages/${id}/share`, {})).token)
      await req(O, 'PATCH', `/pages/${id}/share`, { allowDownload: true })
    }
    for (const url of tokens.flatMap((k) => [`/public/${k}`, `/public/${k}/export.md`])) {
      const r = await raw('', 'GET', url, undefined, side)
      assert.equal(r.statusCode, 200, `${url} ${r.body.slice(0, 200)}`)
      if (url.includes(tokens[0])) assert.ok(r.body.includes(KEPT), url)
      clean(r.body, url)
    }
  })

  it('a conditional batch write (`was`) answers and compares nothing the caller could not read', async () => {
    const page = async (title: string, scope: string) => (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'doc', title, scope })).page.id as string
    const target = (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: `Target ${W}`, scope: 'shared', fields: [] })).page.id as string
    const linked = async (title: string) => (await req(O, 'POST', `/pages/${target}/collection/rows`, { title, props: {}, template: null })).row.id as string
    const [privateLink, hiddenLink] = [await linked(word('privatelink')), await linked(word('hiddenlink'))]
    const fields: CollectionField[] = [
      { id: 'note', name: 'Note', type: 'text' },
      { id: 'lnk', name: 'Link', type: 'relation', relation: { targetPageId: target } },
      { id: 'sum', name: 'Sum', type: 'rollup', rollup: { relationFieldId: 'lnk', targetFieldId: 'title', fn: 'count' } } as unknown as CollectionField,
      { id: 'fx', name: 'Fx', type: 'formula', formula: { expression: '1' } } as CollectionField,
      { id: 'v', name: 'Votes', type: 'votes', votes: { anonymous: true } },
      { id: 'by', name: 'By', type: 'createdBy' },
    ]
    const c = (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: `Was ${W}`, scope: 'shared', fields })).page.id as string
    const make = async (title: string) => (await req(O, 'POST', `/pages/${c}/collection/rows`, { title, props: { note: 'seen', lnk: [privateLink, hiddenLink] }, template: null })).row.id as string
    const [open, own, dark] = [await make('open'), await make(word('ownrow')), await make(word('darkrow'))]
    const other = await page('elsewhere', 'shared')
    await db.execute(sql`UPDATE pages SET props = props || ${JSON.stringify({ gone: LEFT })}::jsonb WHERE id = ${open}`)
    await db.execute(sql`UPDATE pages SET scope = 'private' WHERE id IN (${privateLink}, ${own})`)
    await req(O, 'PUT', `/pages/${hiddenLink}/ai-access`, { level: 'none' })
    await req(O, 'PUT', `/pages/${open}/votes/v`, { voted: true, anonymous: true })

    const url = `/pages/${c}/collection/rows/batch`
    const ids = [open, own, dark, other]
    const all = Object.fromEntries([...fields.map((f) => f.id), 'gone', 'title'].map((k) => [k, null]))
    const secrets = (u: U | string) => [privateLink, LEFT, word('ownrow'), O.id, ...(typeof u === 'string' ? [hiddenLink] : [])]
    for (const u of [M, token]) {
      // asking without writing, and asking for more than is written
      assert.equal((await raw(u, 'PATCH', url, { rows: ids.map((id) => ({ id, was: { props: all } })) })).statusCode, 400)
      const r = await req(u, 'PATCH', url, { rows: ids.map((id) => ({ id, props: { note: 'x' }, was: { title: '?', props: all } })) })
      for (const row of r.rows) assert.deepEqual(Object.keys(row.props), ['note'], 'only the cell that was sent')
      // the private row is the owner's, whose token this is
      assert.deepEqual(r.rows.map((x: { id: string }) => x.id).sort(), [open, dark, ...(typeof u === 'string' ? [own] : [])].sort())
      for (const w of secrets(u).filter((w) => typeof u !== 'string' || ![privateLink, word('ownrow'), O.id].includes(w))) assert.ok(!JSON.stringify(r).includes(w), `${w} given away`)
      // a right and a wrong guess look the same
      const guess = async (k: string, value: unknown) => {
        const g = await req(u, 'PATCH', url, { rows: [{ id: open, title: 'open', props: { [k]: null }, was: { title: 'open', props: { [k]: value } } }] })
        return JSON.stringify(g)
      }
      for (const [k, right] of [['lnk', [privateLink, hiddenLink]], ['gone', LEFT], ['v', 1], ['sum', 2], ['by', O.id]] as const) {
        const [a, b] = [await guess(k, right), await guess(k, 'no')]
        assert.equal(a, b, k)
        for (const w of [privateLink, hiddenLink, LEFT, O.id]) assert.ok(!a.includes(w), `${k} gives away ${w}`)
      }
    }
    assert.deepEqual((await req(O, 'GET', `/pages/${c}/collection`)).rows.find((x: RowDTO) => x.id === open).props.lnk, [privateLink, hiddenLink], 'the relation is still there')
    // a row hidden from AI: like every row the caller does not see, left alone and not spoken of (docs/adr/3012-*)
    await req(O, 'PUT', `/pages/${dark}/ai-access`, { level: 'none' })
    const refused = await raw(token, 'PATCH', url, { rows: [{ id: dark, props: { note: 'y' }, was: { props: { note: 'x' } } }] })
    assert.deepEqual([refused.statusCode, refused.json()], [200, { updated: 0, rows: [] }])
    assert.notEqual((await req(O, 'GET', `/pages/${c}/collection`)).rows.find((x: RowDTO) => x.id === dark).props.note, 'y')
    await share(c, G, 'edit')
    const g = await raw(G, 'PATCH', url, { rows: [{ id: open, props: { note: null }, was: { props: { note: 'x' } } }] })
    assert.ok([403, 404].includes(g.statusCode), g.body)
    assert.ok(!g.body.includes('seen'), g.body)
  })

  it('nothing else keeps a copy: search index, change feed, notifications, webhooks, outbox', async () => {
    await (await import('../context/changeLog')).drainChangeLog()
    const cols = (await db.execute(sql`
      SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables x USING (table_schema, table_name)
       WHERE c.table_schema = 'public' AND x.table_type = 'BASE TABLE' AND c.data_type IN ('text', 'jsonb', 'json', 'character varying', 'tsvector')
    `)) as unknown as { t: string; c: string }[]
    // the rows themselves, the presets of their templates and the views; `templates` has the 0.28 copy made above
    const own = new Set(['pages.props', 'collection_row_templates.props', 'collection_views.config', 'templates.content'])
    const found: string[] = []
    for (const { t, c } of cols) {
      if (own.has(`${t}.${c}`)) continue
      const [hit] = (await db.execute(sql`SELECT 1 AS x FROM ${sql.identifier(t)} WHERE ${sql.join(WORDS.map((w) => sql`${sql.identifier(c)}::text ILIKE ${`%${w}%`}`), sql` OR `)} LIMIT 1`)) as unknown as unknown[]
      if (hit) found.push(`${t}.${c}`)
    }
    assert.deepEqual(found, [])
  })

  it('votes: whoever lost sight of the database hears no more of them', async () => {
    const f: CollectionField[] = [{ id: 'v', name: 'V', type: 'votes' }]
    const c = (await req(O, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: `Poll ${W}`, scope: 'shared', fields: f })).page.id as string
    await share(c, G, 'view')
    for (const u of [O, G]) await req(u, 'GET', `/pages/${c}/collection`)
    assert.deepEqual((await votesHeardBy(c)).sort(), [O.id, G.id].sort())
    await req(O, 'DELETE', `/pages/${c}/access/${G.id}`, undefined, side)
    assert.deepEqual(await votesHeardBy(c), [O.id])
    assert.deepEqual(votesWatchedBy(c), [O.id])
    watchVotes(c, L.id, f)
    assert.deepEqual(await votesHeardBy(c), [O.id])
  })
})
