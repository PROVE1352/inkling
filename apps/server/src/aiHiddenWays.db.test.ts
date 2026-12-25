import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

// Ways a hidden page came out besides the page itself (security review of 0.29, docs/adr/2761-*): what is made from it,
// what points to it, and what is counted over it.
const HAS_DB = !!process.env.DATABASE_URL
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `/tmp/inkling-ai-ways-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

describe('[db] pages hidden from AI: made from, pointed to, counted', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { monthKey, flushSplitIndexing } = await import('./routes/splitPage')
  const { rowIndexingIdle } = await import('./rowTemplates')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await flushSplitIndexing()
    await rowIndexingIdle()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Res = { statusCode: number; body: string; json: () => any }
  let kim: U
  let ws: string
  let token: string
  const as = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: kim.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const api = (method: string, url: string, payload?: unknown, t = token) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${t}` }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const ok = async (r: Promise<Res>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const page = async (title: string, parentId: string | null = null, more: object = {}) =>
    (await ok(as('POST', '/pages', { workspaceId: ws, title, ...(parentId ? { parentId } : {}), ...more }))).page.id as string
  const write = (id: string, markdown: string, mode = 'append') => ok(as('POST', `/pages/${id}/content`, { markdown, mode }))
  const level = (id: string, body: Record<string, unknown>) => ok(as('PUT', `/pages/${id}/ai-access`, body))
  const hide = (id: string) => level(id, { level: 'none' })
  const rule = async (id: string) => (await ok(as('GET', `/pages/${id}/ai-access`))).access.effective.level as string
  const seen = async (id: string) => (await api('GET', `/pages/${id}/outline`)).statusCode === 200
  const row = async (db1: string, title: string, props: object = {}, template: string | null = null) =>
    (await ok(as('POST', `/pages/${db1}/collection/rows`, { title, props, template }))).row.id as string
  const mint = async (range: object) => (await ok(as('POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range }))).secret as string
  const connect = async (work: (m: Awaited<ReturnType<typeof h.connectMcp>>) => Promise<void>) => {
    const m = await h.connectMcp(app, kim, await h.mintToken(kim), { user: { ...kim, via: 'Agent' } })
    try {
      await work(m)
    } finally {
      await m.close()
    }
  }

  const app2 = (await import('fastify')).default()
  await app2.register(import('@fastify/cookie'))
  const { AppError } = await import('./errors')
  app2.setErrorHandler((err, _req, reply) => (err instanceof AppError ? reply.code(err.status).send({ error: { code: err.code } }) : reply.code(500).send({ error: String(err) })))
  await app2.register(async (r) => (await import('./routes/sync')).registerSyncRoutes(r), { prefix: '/api' })
  after(() => app2.close())
  const vault = (method: string, url: string, payload?: object) =>
    app2.inject({ method: method as 'POST', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) }) as Promise<Res>

  before(async () => {
    kim = await h.makeUser('Kim')
    ws = (await h.makeWorkspace(kim, [])).id
    token = await mint({ kind: 'all' })
  })

  describe('row templates', () => {
    let coll: string
    let made: string
    let plain: string
    before(async () => {
      coll = await page('Tasks', null, { kind: 'collection', fields: [{ id: 'n', name: 'Note', type: 'text' }] })
      const secret = await row(coll, 'zqxsecret plan', { n: 'zqxsecret value' })
      await write(secret, 'zqxsecret body')
      await hide(secret)
      plain = (await ok(as('POST', `/pages/${coll}/collection/row-templates`, { name: 'Plain', title: 'plain' }))).template.id
      made = (await ok(as('POST', `/pages/${coll}/collection/row-templates`, { name: 'From the secret', fromRowId: secret, isDefault: true }))).template.id
    })

    it('one made from a hidden row is in no answer: list, by id, as the default, by name', async () => {
      const list = await ok(api('GET', `/pages/${coll}/collection/row-templates`))
      assert.deepEqual([list.templates.map((t: { id: string }) => t.id), list.defaultId], [[plain], null])
      for (const r of [await api('GET', `/collection-row-templates/${made}`), await api('PATCH', `/collection-row-templates/${made}`, { name: 'x' }), await api('DELETE', `/collection-row-templates/${made}`), await api('POST', `/pages/${coll}/collection/rows`, { template: made })]) {
        assert.equal(r.statusCode, 404, r.body)
        assert.doesNotMatch(r.body, /zqx/)
      }
      const auto = await ok(api('POST', `/pages/${coll}/collection/rows`, { title: 'by default' }))
      assert.equal(auto.templateId, null)
      assert.doesNotMatch(JSON.stringify(auto), /zqx/)
      await connect(async (m) => {
        for (const [name, args] of [['query_rows', { collectionId: coll, describe: true }], ['create_row', { collectionId: coll, title: 'mcp' }], ['create_row', { collectionId: coll, title: 'mcp', template: 'From the secret' }]] as const) {
          assert.doesNotMatch((await m.tool(name, args)).text.replace('From the secret', ''), /zqx|From the secret/, name)
        }
      })
    })

    it('a row a person makes from it is hidden too, and they are told; the way back is the page itself', async () => {
      const r = await ok(as('POST', `/pages/${coll}/collection/rows`, { title: 'mine' }))
      assert.equal(r.aiHidden, true)
      assert.equal(await seen(r.row.id), false)
      await level(r.row.id, { level: null })
      assert.equal(await seen(r.row.id), true)
      const many = await ok(as('POST', `/pages/${coll}/collection/rows/many`, { rows: [{ title: 'm1' }, { title: 'm2' }] }))
      assert.deepEqual([many.aiHidden, await seen(many.rows[0].id), await seen(many.rows[1].id)], [true, false, false])
      const other = await ok(as('POST', `/pages/${coll}/collection/rows`, { title: 'plain one', template: plain }))
      assert.deepEqual([other.aiHidden, await seen(other.row.id)], [undefined, true])
    })

    it('copies keep it: the database duplicated, and saved as a template', async () => {
      const copy = (await ok(as('POST', `/pages/${coll}/duplicate`, { subpages: false }).then(async (r) => (r.statusCode < 300 ? r : as('POST', `/pages/${coll}/duplicate`, {}))))).pages[0].id as string
      const list = await ok(api('GET', `/pages/${copy}/collection/row-templates`))
      assert.deepEqual(list.templates.map((t: { name: string }) => t.name), ['Plain'])
      const t = (await ok(as('POST', `/workspaces/${ws}/templates`, { name: 'Structure', fromPageId: coll }))).template.id as string
      assert.ok(!(await ok(api('GET', `/workspaces/${ws}/templates`))).templates.some((x: { id: string }) => x.id === t))
    })

    it('another type for a property it uses is for a person', async () => {
      const fields = [{ id: 'n', name: 'Note', type: 'number' }]
      const r = await api('PUT', `/pages/${coll}/collection/fields`, { fields })
      assert.deepEqual([r.statusCode, r.json().error.code], [403, 'AI_PARTIAL_TREE'])
    })
  })

  describe('a log that splits itself', () => {
    it('with the current subpage hidden: nothing of it is told, and the connection gets one of its own', async () => {
      const log = await page('Log')
      await ok(as('PUT', `/pages/${log}/rotation`, { mode: 'month' }))
      const first = await ok(as('POST', `/pages/${log}/rotation/target`))
      await write(first.pageId, 'zqxsecret month')
      await hide(first.pageId)
      assert.equal((await ok(api('GET', `/pages/${log}/rotation`))).current, null)
      const mine = await ok(api('POST', `/pages/${log}/rotation/target`))
      assert.notEqual(mine.pageId, first.pageId)
      assert.deepEqual([mine.title, mine.created], [monthKey(), true], 'no "(2)": that would tell of the other one')
      assert.equal(await seen(mine.pageId), true)
      await connect(async (m) => {
        const r = await m.tool('update_page', { pageId: log, markdown: 'an entry', mode: 'append' })
        assert.equal(r.isError, false, r.text)
        assert.ok(!r.text.includes(first.pageId.slice(0, 8)))
      })
      const again = await ok(api('POST', `/pages/${log}/rotation/target`))
      assert.deepEqual([again.pageId, again.created], [mine.pageId, false], 'not one more each time')
      assert.match((await as('GET', `/pages/${mine.pageId}/export?format=md`)).body, /an entry/)
      assert.doesNotMatch((await as('GET', `/pages/${first.pageId}/export?format=md`)).body, /an entry/)
      // by size: a hidden current one is not counted either
      const big = await page('Big log')
      await ok(as('PUT', `/pages/${big}/rotation`, { mode: 'size', maxBytes: 64 * 1024 }))
      await write(big, `${'long text '.repeat(9000)}`)
      const cur = await ok(as('POST', `/pages/${big}/rotation/target`))
      assert.equal(cur.rotated, true)
      await hide(cur.pageId)
      const next = await ok(api('POST', `/pages/${big}/rotation/target`))
      assert.ok(next.pageId !== cur.pageId && !/\(\d\)/.test(next.title), JSON.stringify(next))
    })

    it('where AI may only add, adding goes on into a new month, in the set form', async () => {
      const log = await page('Dated log')
      await ok(as('PUT', `/pages/${log}/rotation`, { mode: 'month' }))
      await level(log, { level: 'append', format: 'dated' })
      await connect(async (m) => {
        const good = await m.tool('update_page', { pageId: log, markdown: '## 2026-12-25\n\ndone', mode: 'append' })
        assert.equal(good.isError, false, good.text)
        const bad = await m.tool('update_page', { pageId: log, markdown: 'no date', mode: 'append' })
        assert.equal(bad.isError, true, bad.text)
        assert.match(bad.text, /date/)
      })
      const to = await ok(api('POST', `/pages/${log}/rotation/target`))
      assert.equal(await rule(to.pageId), 'append')
      const text = (await as('GET', `/pages/${to.pageId}/export?format=md`)).body
      assert.ok(text.includes('done') && !text.includes('no date'))
    })
  })

  it('the default place of new pages: not told when hidden, nor to a connection that does not reach it', async () => {
    const place = await page('zqxsecret place')
    await ok(as('PUT', `/workspaces/${ws}/settings/agent-default-parent`, { pageId: place }))
    const told = async (t: string) => {
      const list = await api('GET', '/workspaces', undefined, t)
      const settings = await api('GET', `/workspaces/${ws}/settings`, undefined, t)
      return [list.body, settings.body].some((b) => b.includes(place) || b.includes('zqxsecret'))
    }
    assert.equal(await told(token), true)
    const elsewhere = await page('Elsewhere')
    const small = await mint({ kind: 'subtree', pageId: elsewhere })
    assert.equal(await told(small), false, 'outside the subtree of the token')
    await hide(place)
    assert.equal(await told(token), false)
    await ok(as('PUT', `/workspaces/${ws}/settings/agent-default-parent`, { pageId: null }))
  })

  it('find_context: the words of a hidden page do not move the scores of the others', async () => {
    const w = (await h.makeWorkspace(kim, [])).id
    const { _resetContextCache } = await import('./context/contextCache')
    const { reindexPageChunks } = await import('./context/chunkIndex')
    const { currentBlocks } = await import('./context/sectionSource')
    const put = async (title: string, md: string, parentId?: string) => {
      const id = (await ok(as('POST', '/pages', { workspaceId: w, title, ...(parentId ? { parentId } : {}) }))).page.id as string
      await write(id, md, 'replace')
      await reindexPageChunks(id, (await currentBlocks(id)) as never)
      return id
    }
    const root = await put('Root', 'nothing')
    for (let i = 0; i < 3; i++) await put(`Measure ${i}`, 'yardstick filler filler', root)
    const target = await put('Target', 'guessword filler filler', root)
    const scoresOf = async (t: string) => {
      _resetContextCache()
      const r = await ok(api('GET', `/context?workspaceId=${w}&q=${encodeURIComponent('guessword yardstick')}`, undefined, t))
      return JSON.stringify((r.fragments as { pageId: string; score?: number }[]).map((f) => [f.pageId, f.score]))
    }
    const sub = await mint({ kind: 'subtree', pageId: root })
    const [was, wasSub] = [await scoresOf(token), await scoresOf(sub)]
    assert.ok(was.includes(target))
    const secrets = []
    for (let i = 0; i < 12; i++) secrets.push(await put(`Hidden ${i}`, 'guessword guessword'))
    assert.equal(await scoresOf(sub), wasSub, 'pages outside the range of a connection')
    assert.notEqual(await scoresOf(token), was)
    for (const id of secrets) await hide(id)
    assert.equal(await scoresOf(token), was)
  })

  it('a page made from a template of a hidden page is hidden, and whoever made it is told', async () => {
    const secret = await page('zqxsecret source')
    await write(secret, 'zqxsecret text')
    await hide(secret)
    const t = (await ok(as('POST', `/workspaces/${ws}/templates`, { name: 'From hidden', fromPageId: secret }))).template.id as string
    const r = await ok(as('POST', '/pages/from-template', { workspaceId: ws, templateId: t }))
    assert.deepEqual([r.aiHidden, await seen(r.page.id)], [true, false])
    await level(r.page.id, { level: null })
    assert.equal(await seen(r.page.id), true)
    assert.equal((await api('POST', '/pages/from-template', { workspaceId: ws, templateId: t })).statusCode, 404)
  })

  it('the usage a connection is told counts what it sees', async () => {
    const w = (await h.makeWorkspace(kim, [])).id
    const make = async (title: string, parentId?: string) => (await ok(as('POST', '/pages', { workspaceId: w, title, ...(parentId ? { parentId } : {}) }))).page.id as string
    const [a, b] = [await make('a'), await make('b')]
    await make('under a', a)
    const usage = async (t: string) => (await ok(api('GET', `/workspaces/${w}/usage`, undefined, t))) as { pages: number; storageBytes: number }
    assert.equal((await usage(token)).pages, 3)
    assert.equal((await usage(await mint({ kind: 'subtree', pageId: a }))).pages, 2)
    await hide(b)
    const before = await usage(token)
    assert.equal(before.pages, 2)
    await write(b, 'long hidden text '.repeat(500), 'replace')
    assert.deepEqual(await usage(token), before)
  })

  it('rows added again with the same key come back without links to what was hidden since', async () => {
    const people = await page('Linked people', null, { kind: 'collection', fields: [] })
    const [seenRow, hiddenRow] = [await row(people, 'Ann', {}), await row(people, 'zqxsecret Bob', {})]
    const coll = await page('With links', null, { kind: 'collection', fields: [{ id: 'r', name: 'Who', type: 'relation', relation: { targetPageId: people } }] })
    const add = () => ok(api('POST', `/pages/${coll}/collection/rows/many`, { key: 'k-1', rows: [{ title: 'one', props: { r: [seenRow] } }] }))
    const id = (await add()).rows[0].id as string
    await ok(as('PATCH', `/pages/${id}/props`, { props: { r: [seenRow, hiddenRow] } }))
    await hide(hiddenRow)
    const again = await add()
    assert.ok(again.repeated)
    assert.deepEqual(again.rows[0].props.r, [seenRow])
    assert.ok(!JSON.stringify(again).includes(hiddenRow))
  })

  it('view settings and relations name no hidden page, and what is sent back does not lose it', async () => {
    const people = await page('People', null, { kind: 'collection', fields: [] })
    const gone = await row(people, 'zqxsecret person')
    const near = await page('Near', null, { kind: 'collection', fields: [{ id: 'r', name: 'Who', type: 'relation', relation: { targetPageId: people } }, { id: 't', name: 'T', type: 'text' }] })
    const link = await row(near, 'x', { r: [gone] })
    const view = (await ok(as('GET', `/pages/${near}/collection`))).collection.views[0].id as string
    const config = { filter: { mode: 'and', items: [{ fieldId: 'r', op: 'contains', value: gone }, { fieldId: 't', op: 'contains', value: 'a' }] } }
    await ok(as('PATCH', `/collection-views/${view}`, { config }))
    await hide(gone)
    const got = await api('GET', `/pages/${near}/collection`)
    assert.ok(!got.body.includes(gone), got.body)
    const shown = got.json().collection.views[0].config
    shown.filter.items[1].value = 'b'
    const sent = await api('PATCH', `/collection-views/${view}`, { config: shown })
    assert.equal(sent.statusCode, 200, sent.body)
    assert.ok(!sent.body.includes(gone))
    const kept = (await ok(as('GET', `/pages/${near}/collection`))).collection.views[0].config
    assert.deepEqual(kept.filter.items.map((i: { value: string }) => i.value), [gone, 'b'])
    // the links of the hidden row would be lost from the text
    const fields = got.json().collection.fields as { id: string }[]
    const text = await api('PUT', `/pages/${near}/collection/fields`, { fields: fields.map((f) => (f.id === 'r' ? { id: 'r', name: 'Who', type: 'text' } : f)) })
    assert.equal(text.statusCode, 403, text.body)
    // and its database hidden as a whole: the real id is answered like one that does not exist
    await hide(people)
    const masked = (await ok(api('GET', `/pages/${near}/collection`))).collection.fields as { id: string }[]
    const naming = (id: string) => api('PUT', `/pages/${near}/collection/fields`, { fields: masked.map((f) => (f.id === 'r' ? { ...f, relation: { targetPageId: id } } : f)) })
    const [real, none] = [await naming(people), await naming('11111111-1111-4111-8111-111111111111')]
    assert.deepEqual([real.statusCode, real.body], [none.statusCode, none.body])
    assert.equal((await api('PUT', `/pages/${near}/collection/fields`, { fields: masked.map((f) => (f.id === 'r' ? { id: 'r', name: 'Who', type: 'text' } : f)) })).statusCode, 400)
    assert.deepEqual((await ok(as('GET', `/pages/${near}/collection`))).rows.find((x: { id: string }) => x.id === link).props.r, [gone])
  })

  it('a row AI may only read keeps its value when a connection changes the type of the property', async () => {
    const coll = await page('Types', null, { kind: 'collection', fields: [{ id: 'h', name: 'H', type: 'text' }] })
    const [locked, free] = [await row(coll, 'locked', { h: '12' }), await row(coll, 'free', { h: '13' })]
    await level(locked, { level: 'read' })
    const fields = [{ id: 'h', name: 'H', type: 'number' }]
    const r = await api('PUT', `/pages/${coll}/collection/fields`, { fields })
    assert.equal(r.statusCode, 403, r.body)
    const props = async (id: string) => ((await db.execute(sql`SELECT props FROM pages WHERE id = ${id}`)) as unknown as { props: { h: unknown } }[])[0].props.h
    assert.deepEqual([await props(locked), await props(free)], ['12', '13'])
    assert.equal((await api('PUT', `/pages/${coll}/collection/fields`, { fields: [{ id: 'h', name: 'New name', type: 'text' }] })).statusCode, 200)
    await level(locked, { level: null })
    assert.equal((await api('PUT', `/pages/${coll}/collection/fields`, { fields })).statusCode, 200)
    assert.deepEqual([await props(locked), await props(free)], [12, 13])
  })

  it('a heading inside a list item does not get past the headings of a template', async () => {
    const src = await page('Shape')
    await write(src, '## Done\n\n## Next')
    const t = (await ok(as('POST', `/workspaces/${ws}/templates`, { name: 'Shape', fromPageId: src }))).template.id as string
    const log = await page('Shaped log')
    await level(log, { level: 'append', format: 'template', templateId: t })
    const add = (markdown: string) => api('POST', `/pages/${log}/content`, { markdown, mode: 'append' })
    assert.equal((await add('## Done\n\n- a\n\n  # Something else\n\n## Next')).statusCode, 400)
    assert.equal((await add('## Done\n\n- a\n\n## Next')).statusCode, 200)
  })

  it('vault sync does not write a page that was hidden while the note was read', async () => {
    const p = await page('Vault race')
    await write(p, 'start', 'replace')
    const { revision } = (await ok(vault('POST', `/workspaces/${ws}/sync/read`, { ids: [p] }))).pages[0] as { revision: string }
    // hidden after the first checks: the gate asks again before the text is written
    const { hocuspocus } = collab
    const open = hocuspocus.openDirectConnection.bind(hocuspocus)
    let once = true
    hocuspocus.openDirectConnection = (async (...args: Parameters<typeof open>) => {
      const c = await open(...args)
      if (once) {
        once = false
        await hide(p)
      }
      return c
    }) as typeof hocuspocus.openDirectConnection
    try {
      const r = await vault('PUT', `/pages/${p}/sync/md`, { markdown: 'overwritten', expectedRevision: revision })
      assert.ok(r.statusCode >= 400, `${r.statusCode} ${r.body}`)
    } finally {
      hocuspocus.openDirectConnection = open as typeof hocuspocus.openDirectConnection
    }
    assert.doesNotMatch((await as('GET', `/pages/${p}/export?format=md`)).body, /overwritten/)
  })

  it('a Tasks document hidden from AI: a connection gets one of its own, once', async () => {
    const w = (await h.makeWorkspace(kim, [])).id
    const add = async (r: Promise<Res>) => (await ok(r)).pageId as string
    const first = await add(as('POST', `/workspaces/${w}/tasks`, { title: 'mine', date: '2026-12-30' }))
    assert.equal(await add(api('POST', `/workspaces/${w}/tasks`, { title: 'from AI', date: '2026-12-30' })), first)
    await hide(first)
    const own = await add(api('POST', `/workspaces/${w}/tasks`, { title: 'zqx', date: '2026-12-30' }))
    assert.notEqual(own, first)
    assert.equal(await add(api('POST', `/workspaces/${w}/tasks`, { title: 'zqx 2', date: '2026-12-30' })), own)
  })

  it('a request says where the page is and what would open, and opens nothing else by the time it is answered', async () => {
    const [a, b] = [await page('Project A'), await page('Project B')]
    const [inA, inB] = [await page('Notes', a), await page('Notes', b)]
    await ok(as('PUT', `/pages/${inA}/divider`, { on: true, label: 'line' }))
    await level(inA, { target: 'section', level: 'read' })
    const second = await page('Second', a)
    await level(second, { level: 'read' })
    await level(inB, { level: 'read' })
    assert.equal((await api('PUT', `/pages/${inA}/ai-access`, { target: 'section', level: 'edit' })).statusCode, 202)
    assert.equal((await api('PUT', `/pages/${inB}/ai-access`, { level: 'edit' })).statusCode, 202)
    const open = async () => (await ok(as('GET', `/workspaces/${ws}/ai-access/requests`))).requests as { id: string; pageId: string; place: string[]; would: { stamp: string; opens: { total: number }; more: number; moreTitles: string[] } }[]
    const [ra, rb] = [(await open()).find((r) => r.pageId === inA)!, (await open()).find((r) => r.pageId === inB)!]
    assert.deepEqual([ra.place, rb.place], [['Project A'], ['Project B']], 'two pages of one name are told apart')
    assert.deepEqual([ra.would.opens.total, ra.would.more, ra.would.moreTitles, rb.would.moreTitles], [0, 1, ['Notes'], ['Notes']], JSON.stringify([ra.would, rb.would]))
    // before the answer a page is made in that section
    const payroll = await page('Payroll', a)
    assert.equal(await rule(payroll), 'read')
    const stale = await as('POST', `/ai-access-requests/${ra.id}/decide`, { accept: true, seen: ra.would.stamp })
    assert.deepEqual([stale.statusCode, stale.json().error.code], [409, 'AI_ACCESS_CHANGED'])
    assert.equal(await rule(payroll), 'read')
    const now = (await open()).find((r) => r.pageId === inA)!
    assert.ok(now.would.moreTitles.some((t) => t.includes('Payroll')), JSON.stringify(now.would))
    await ok(as('POST', `/ai-access-requests/${ra.id}/decide`, { accept: true, seen: now.would.stamp }))
    assert.deepEqual([await rule(payroll), await rule(second)], ['edit', 'read'])
  })

  it('opening pages with a line or a move needs the edit rights a change of the page needs', async () => {
    const lee = await h.makeUser('Lee')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${lee.id}, 'member')`)
    const asLee = (method: string, url: string, payload: object) => app.inject({ method: method as 'PUT', url: `/api${url}`, headers: { cookie: lee.cookie }, payload }) as Promise<Res>
    const root = await page('Shared list')
    const make = async (title: string) => (await ok(asLee('POST', '/pages', { workspaceId: ws, title, parentId: root }))).page.id as string
    const [line, mine] = [await make('line'), await page('mine', root)]
    await ok(asLee('PUT', `/pages/${line}/divider`, { on: true }))
    await ok(asLee('PUT', `/pages/${line}/ai-access`, { target: 'section', level: 'read' }))
    await ok(as('PUT', `/pages/${mine}/lock`, { locked: true }))
    const r = await asLee('PUT', `/pages/${line}/divider`, { on: false, openToAi: [mine] })
    assert.equal(r.statusCode, 403, r.body)
    assert.equal(await rule(mine), 'read')
    await ok(as('PUT', `/pages/${mine}/lock`, { locked: false }))
    await ok(asLee('PUT', `/pages/${line}/divider`, { on: false, openToAi: [mine] }))
    assert.equal(await rule(mine), 'edit')
  })

  it('vault sync does not ask to delete sub-pages the connection cannot see', async () => {
    const parent = await page('Open parent')
    await write(parent, 'text', 'replace')
    const child = await page('zqxsecret child', parent)
    await hide(child)
    const { revision } = (await ok(vault('POST', `/workspaces/${ws}/sync/read`, { ids: [parent] }))).pages[0] as { revision: string }
    const del = () => vault('DELETE', `/pages/${parent}/sync?expectedRevision=${encodeURIComponent(revision)}`)
    const r = await del()
    assert.deepEqual([r.statusCode, r.json().error.code], [403, 'AI_PARTIAL_TREE'], r.body)
    await level(child, { level: null })
    assert.equal((await del()).json().error.code, 'HAS_CHILDREN', 'one it sees is said')
  })

  it('an option or a property that a row closed to the connection holds is taken away by a person', async () => {
    const S = (names: string[], more: object = {}) => ({ id: 's', name: 'State', type: 'select', options: names.map((n) => ({ id: n, name: n, color: 'gray' })), ...more })
    const Tags = (names: string[]) => ({ id: 'm', name: 'Tags', type: 'multiSelect', options: names.map((n) => ({ id: n, name: n, color: 'gray' })) })
    const coll = await page('Options', null, { kind: 'collection', fields: [S(['a', 'b', 'c', 'd']), Tags(['x', 'y'])] })
    const [hiddenRow, readRow] = [await row(coll, 'zqxsecret', { s: 'b', m: ['x'] }), await row(coll, 'read only', { s: 'c' })]
    await row(coll, 'open', { s: 'a', m: ['y'] })
    await hide(hiddenRow)
    await level(readRow, { level: 'read' })
    const ask = async (fields: object[]) => {
      const [check, save] = [await api('POST', `/pages/${coll}/collection/fields/check`, { fields }), await api('PUT', `/pages/${coll}/collection/fields`, { fields })]
      assert.equal(check.statusCode, save.statusCode, `${check.body} ${save.body}`)
      return save.statusCode === 200 ? 200 : (save.json().error.code as string)
    }
    assert.equal(await ask([S(['a', 'c', 'd']), Tags(['x', 'y'])]), 'AI_PARTIAL_TREE', 'the hidden row holds it')
    assert.equal(await ask([S(['a', 'b', 'c', 'd']), Tags(['y'])]), 'AI_PARTIAL_TREE', 'in a list of several')
    assert.equal(await ask([S(['a', 'b', 'd']), Tags(['x', 'y'])]), 'AI_PARTIAL_TREE', 'a row it may only read holds it')
    assert.equal(await ask([S(['a', 'b', 'c', 'd'])]), 'AI_PARTIAL_TREE', 'the whole property')
    assert.equal(await ask([S(['b', 'c']), Tags(['x'])]), 200, 'held by open rows or by none')
    await ok(as('PUT', `/pages/${coll}/collection/fields`, { fields: [S(['c']), Tags(['x'])] }))
  })

  describe('votes', () => {
    const votes = (more: object = {}) => ({ id: 'v', name: 'Votes', type: 'votes', votes: more })
    const vote = (rowId: string, cookie: string, anonymous = false) =>
      app.inject({ method: 'PUT', url: `/api/pages/${rowId}/votes/v`, headers: { cookie }, payload: { voted: true, anonymous } }) as Promise<Res>
    const poll = (more: object = {}) => page('Poll', null, { kind: 'collection', fields: [votes(more)] })
    const setFields = (id: string, fields: object[], t = token) => api('PUT', `/pages/${id}/collection/fields`, { fields }, t)
    let cho: U
    before(async () => {
      cho = await h.makeUser('Cho')
      await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${cho.id}, 'member')`)
    })

    it('names stay hidden for a connection, votes or not: the answer tells nothing of votes on hidden rows', async () => {
      const [none, some] = [await poll({ anonymous: true }), await poll({ anonymous: true })]
      await row(none, 'open')
      await row(some, 'open')
      const secret = await row(some, 'zqxsecret topic')
      await ok(vote(secret, cho.cookie, true))
      await hide(secret)
      const answers = [await setFields(none, [votes()]), await setFields(some, [votes()])]
      assert.deepEqual(answers.map((r) => [r.statusCode, r.json().error.code]), [[409, 'VOTES_HIDDEN'], [409, 'VOTES_HIDDEN']])
      assert.equal(answers[0].body, answers[1].body)
      // by way of another type and back
      await ok(setFields(none, [{ id: 'v', name: 'Votes', type: 'text' }]))
      assert.equal((await setFields(none, [votes()])).statusCode, 409)
      // the other settings are its to change, and a person turns names on where nobody voted
      await ok(setFields(some, [votes({ anonymous: true, max: 2 })]))
      await ok(as('PUT', `/pages/${none}/collection/fields`, { fields: [votes()] }))
      await ok(setFields(none, [votes({ anonymous: true })]))
    })

    it('a row AI may only read gets no count written into it', async () => {
      const coll = await poll()
      const [locked, free] = [await row(coll, 'locked'), await row(coll, 'free')]
      await ok(vote(locked, cho.cookie))
      await level(locked, { level: 'read' })
      const r = await setFields(coll, [{ id: 'v', name: 'Votes', type: 'number' }])
      assert.deepEqual([r.statusCode, r.json().error.code], [403, 'AI_PARTIAL_TREE'])
      const [{ props }] = (await db.execute(sql`SELECT props FROM pages WHERE id = ${locked}`)) as unknown as { props: object }[]
      assert.deepEqual(props, {})
      await level(locked, { level: null })
      await ok(setFields(coll, [{ id: 'v', name: 'Votes', type: 'number' }]))
      assert.equal(await seen(free), true)
    })

    it('a connection to one tree knows the people whose votes it is shown, and no one from hidden rows or hidden names', async () => {
      const coll = await poll()
      const open = await row(coll, 'open')
      const small = await mint({ kind: 'subtree', pageId: coll })
      const members = async () => (await api('GET', `/workspaces/${ws}/members`, undefined, small)).body
      const rows = async () => (await api('GET', `/pages/${coll}/collection`, undefined, small)).body
      assert.ok(!(await members()).includes(cho.id))
      await ok(vote(open, cho.cookie))
      assert.deepEqual([(await rows()).includes(cho.id), (await members()).includes(cho.id)], [true, true])
      await hide(open)
      assert.deepEqual([(await rows()).includes(cho.id), (await members()).includes(cho.id)], [false, false])
      await level(open, { level: null })
      await ok(as('PUT', `/pages/${coll}/collection/fields`, { fields: [votes({ anonymous: true })] }))
      assert.deepEqual([(await rows()).includes(cho.id), (await members()).includes(cho.id)], [false, false])
    })
  })
})
