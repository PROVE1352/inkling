// What one AI of a person did (docs/adr/3221-*): that it is what was written down, in order and in parts that fit together, that things on a page the
// reader may not open are missing without a word, now and after they lost it, and that only people of the workspace read it.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/agentTimeline.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-timeline-${process.pid}`
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import type { AgentTimelineDTO, TimelineItemDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] the timeline of an agent', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { desc, eq, sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('./context/changeLog')
  const { flushDocIndex } = await import('./docIndexer')
  const app = await h.buildTestApp()
  const more: FastifyInstance = (await import('fastify')).default()
  await more.register(import('@fastify/cookie'))
  await more.register(async (api) => (await import('./routes/roles')).registerRoleRoutes(api), { prefix: '/api' })
  await more.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const agentOf = async (u: U, name: string) => {
    const token = await h.mintToken(u, 'notes', name)
    const [g] = await db.select({ id: schema.oauthGrants.id, clientId: schema.oauthGrants.clientId }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, u.id)).orderBy(desc(schema.oauthGrants.createdAt)).limit(1)
    return { token, ...(await h.connectMcp(app, u, token, { user: { ...u, via: name, grantId: g.id, clientId: g.clientId } })) }
  }
  type A = Awaited<ReturnType<typeof agentOf>>
  let ann: U
  let bob: U
  let eve: U
  let ws: string
  let board: string
  let role: string
  let a: A
  let other: A
  const row: Record<string, string> = {}
  const doc: Record<string, string> = {}

  const web = (u: U, method: string, url: string, payload?: unknown, x = app) => x.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload === undefined ? {} : { payload: payload as object }) })
  const good = async (r: ReturnType<typeof web>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const ok = (r: { text: string; isError: boolean }) => {
    assert.equal(r.isError, false, r.text)
    return r.text
  }
  const settle = async () => {
    for (const id of Object.values(doc)) await flushDocIndex(id)
    await drainChangeLog()
  }
  const url = (client: string, q = '', u = ann) => `/workspaces/${ws}/agent-timeline?userId=${u.id}&client=${encodeURIComponent(client)}${q}`
  const read = async (reader: U, client = 'Claude Code', q = ''): Promise<AgentTimelineDTO> => {
    await settle()
    return good(web(reader, 'GET', url(client, q)))
  }
  const of = <K extends TimelineItemDTO['kind']>(t: AgentTimelineDTO, kind: K) => t.items.filter((i) => i.kind === kind) as Extract<TimelineItemDTO, { kind: K }>[]
  const set = async (x: A, id: string, properties: object, args: object = {}) =>
    ok(await x.tool('update_row', { rowId: id, baseVersion: ((await good(web(ann, 'GET', `/pages/${id}/row?raw=1`))) as { row: { version: string } }).row.version, properties, ...args }))

  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    eve = await h.makeUser('Eve')
    ws = (await h.makeWorkspace(ann, [bob])).id
    a = await agentOf(ann, 'Claude Code')
    other = await agentOf(ann, 'Codex')
    role = (await good(web(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Leads' }, more))).role.id
    board = (await good(web(ann, 'POST', '/pages/from-template', { workspaceId: ws, builtinKey: 'agentBoard', locale: 'en' }))).page.id
    const { fields } = (await good(web(ann, 'GET', `/pages/${board}/collection`))).collection
    const opts: Record<string, string> = { todo: 'To do', doing: 'In progress', blocked: 'Blocked', review: 'Review', done: 'Done' }
    await good(web(ann, 'PUT', `/pages/${board}/collection/fields`, {
      fields: fields.map((f: { id: string; name: string; options?: { id: string }[] }) => (f.id === 'status' ? { ...f, name: 'Status', options: f.options!.map((o) => ({ ...o, name: opts[o.id] })) } : f.id === 'evidence' ? { ...f, name: 'Evidence' } : f)),
    }))
    for (const [k, title] of [['plan', 'Plan'], ['pay', 'Salaries'], ['rules', 'Rules']]) {
      doc[k] = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title }))).page.id
      await good(web(ann, 'POST', `/pages/${doc[k]}/content`, { mode: 'replace', markdown: '## One\n\nx\n\n## Two\n\ny' }))
    }
    await settle()
    ok(await a.tool('create_rows', { collectionId: board, rows: ['numbers', 'letter', 'secret'].map((t) => ({ Title: t, Status: 'To do' })) }))
    await settle()
    for (const r of (await good(web(ann, 'GET', `/pages/${board}/collection`))).rows) row[r.title] = r.id
    ok(await a.tool('claim_section', { pageId: row.numbers }))
    await set(a, row.numbers, { Status: 'In progress' })
    for (const id of [doc.plan, doc.pay]) for (const s of ['One', 'Two']) {
      ok(await a.tool('patch_section', { pageId: id, section: s, mode: 'append', markdown: `more ${s}` }))
      await settle()
    }
    ok(await a.tool('add_comment', { pageId: row.numbers, body: 'Which year?', options: ['2026', '2027'] }))
    const { threads } = await good(web(ann, 'GET', `/pages/${row.numbers}/comments`)).then((x) => ({ threads: x.threads ?? x.comments }))
    await good(web(ann, 'POST', `/pages/${row.numbers}/comments`, { blockId: 'b1', threadId: threads[0].threadId ?? threads[0].id, body: 'This one' }))
    ok(await a.tool('patch_section', { pageId: doc.plan, section: 'One', mode: 'append', markdown: 'an idea', suggest: true }))
    ok(await a.tool('claim_section', { pageId: row.letter }))
    ok(await a.tool('release_section', { pageId: row.letter, outcome: 'not_needed' }))
    ok(await a.tool('claim_section', { pageId: row.secret }))
    ok(await other.tool('patch_section', { pageId: doc.plan, section: 'Two', mode: 'append', markdown: 'by another app' }))
    ok(await a.tool('release_section', { pageId: row.numbers }))
    await set(a, row.numbers, { Status: 'Done', Evidence: 'Table in Plan' }, { from: [doc.plan, doc.pay] })
  })
  after(async () => {
    await a.close()
    await other.close()
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await more.close()
    await closeDb()
  })

  it('has what was written down, newest first, and nothing of another app', async () => {
    const t = await read(ann)
    assert.equal(t.next, null)
    assert.deepEqual(t.items.map((i) => i.at), [...t.items.map((i) => i.at)].sort().reverse())
    assert.equal(new Set(t.items.map((i) => i.id)).size, t.items.length)
    assert.deepEqual(of(t, 'rowsAdded').map((i) => [i.pageId, i.count]), [[board, 3]])
    assert.deepEqual(of(t, 'status').map((i) => [i.pageTitle, i.state, i.name]), [['numbers', 'done', 'Done'], ['numbers', 'doing', 'In progress']])
    assert.deepEqual(of(t, 'ended').map((i) => [i.pageTitle, i.outcome]), [['letter', 'not_needed']])
    // one thing for a claim: when it was taken and how it was let go; the one that ended with a word is that
    assert.deepEqual(of(t, 'claimed').map((i) => [i.pageTitle, i.anchor, i.end, !!i.from, !!i.expiresAt]), [['numbers', null, 'released', true, false], ['secret', null, undefined, false, true]])
    assert.ok(of(t, 'ended')[0].from! <= of(t, 'ended')[0].at)
    const [q] = of(t, 'asked')
    assert.deepEqual([q.text, q.answer?.text, q.answer?.by], ['Which year?', 'This one', 'Ann'])
    assert.deepEqual(of(t, 'suggested').map((i) => [i.pageTitle, i.status]), [['Plan', 'open']])
    const plan = of(t, 'edited').find((i) => i.pageId === doc.plan)!
    assert.deepEqual([plan.count, [...plan.places].sort()], [2, ['One', 'Two']])
    assert.deepEqual(of(await read(ann, 'Codex'), 'edited').map((i) => i.count), [1])
    assert.deepEqual((await read(ann, 'Nobody')).items, [])
  })

  it('a closed task comes with its evidence and what it was written from', async () => {
    const [done, doing] = of(await read(ann), 'status')
    assert.equal(done.evidence, 'Table in Plan')
    assert.deepEqual(done.sources!.map((s) => s.title).sort(), ['Plan', 'Salaries'])
    assert.deepEqual([doing.evidence, doing.sources], [undefined, undefined])
    assert.ok(!of(await read(ann), 'edited').some((i) => i.pageId === row.numbers), 'its evidence is not an edit beside it')
  })

  it('a claim: one that ran out ended when its time was up, before and after that is written down; one from before this was written down tells what is known', async () => {
    const secret = async () => of(await read(ann), 'claimed').filter((i) => i.pageId === row.secret).map(({ at, from, end, expiresAt }) => ({ at, from, end, expiresAt }))
    const [live] = await secret()
    await db.execute(sql`UPDATE section_leases SET expires_at = now() - interval '25 hours' WHERE page_id = ${row.secret}`)
    await db.execute(sql`UPDATE row_changes SET at = now() - interval '26 hours' WHERE page_id = ${row.secret} AND kind = 'claim_taken'`)
    const [over, ...rest] = await secret()
    assert.deepEqual([rest.length, over.end, over.expiresAt, Math.round((Date.parse(over.at) - Date.parse(over.from!)) / 1000)], [0, 'lapsed', undefined, 60 * 60])
    await (await import('./leases')).sweepExpiredLeases()
    assert.deepEqual(await secret(), [over])
    // one without the line that it was taken
    await db.execute(sql`DELETE FROM row_changes WHERE page_id = ${row.secret} AND kind = 'claim_taken'`)
    assert.deepEqual(await secret(), [{ at: over.at, from: undefined, end: 'lapsed', expiresAt: undefined }])
    await db.execute(sql`DELETE FROM row_changes WHERE page_id = ${row.secret} AND kind = 'claim_lapsed'`)
    ok(await a.tool('claim_section', { pageId: row.secret }))
    await db.execute(sql`DELETE FROM row_changes WHERE page_id = ${row.secret} AND kind = 'claim_taken'`)
    const [again] = await secret()
    assert.ok(again.at > live.at && again.expiresAt && !again.end)
  })

  it('read in parts it is the same, with nothing twice', async () => {
    const all = (await read(ann)).items.map((i) => i.id)
    const got: string[] = []
    let q = ''
    for (let i = 0; i < 40; i++) {
      const t = await read(ann, 'Claude Code', `&limit=2${q}`)
      got.push(...t.items.map((x) => x.id))
      if (!t.next) break
      q = `&before=${encodeURIComponent(t.next)}`
    }
    assert.deepEqual(got, all)
  })

  it('changes of the rules agents follow are marked', async () => {
    await good(web(ann, 'PUT', `/pages/${doc.rules}/agent-instructions`, { mode: 'always' }))
    ok(await a.tool('patch_section', { pageId: doc.rules, section: 'One', mode: 'append', markdown: 'a rule', suggest: true }))
    const marked = (await read(ann)).items.filter((i) => i.rule)
    assert.deepEqual(marked.map((i) => [i.kind, i.pageTitle]), [['suggested', 'Rules']])
  })

  it('a change that was taken back says so', async () => {
    const { calls } = await good(web(ann, 'GET', `/pages/${row.numbers}/row-history`))
    const last = calls[0].call
    await good(web(ann, 'POST', `/pages/${row.numbers}/row-history/undo`, { call: last }))
    const t = await read(ann)
    assert.equal(of(t, 'edited').find((i) => i.pageId === row.numbers)?.reverted, 1)
    assert.equal(of(t, 'status')[0].evidence, undefined, 'it is not done any more')
  })

  it('is for people of the workspace', async () => {
    assert.equal((await web(eve, 'GET', url('Claude Code'))).statusCode, 403)
    const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } = await import('./oauth')
    const r = await app.inject({ method: 'GET', url: `/api${url('Claude Code')}`, headers: { authorization: `Bearer ${a.token}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET } })
    assert.equal(r.statusCode, 403)
  })

  it('what was done on a page the reader may not open is missing, and nothing says so', async () => {
    const before = await read(bob)
    assert.ok(before.items.some((i) => i.pageId === doc.pay))
    for (const id of [doc.pay, row.secret, row.letter]) await good(web(ann, 'PUT', `/pages/${id}/limit`, { roleIds: [role] }, more))
    const t = await read(bob)
    const words = JSON.stringify(t)
    for (const x of [doc.pay, row.secret, row.letter, 'Salaries', 'secret', 'letter']) assert.ok(!words.includes(x), x)
    assert.deepEqual(of(t, 'rowsAdded').map((i) => [i.pageId, i.count]), [[row.numbers, 1]])
    assert.deepEqual(Object.keys(t).sort(), ['items', 'next', 'since'])
    // the same answer as if those pages had never been
    assert.deepEqual(t.items.map((i) => i.pageId).filter((p) => ![doc.plan, doc.rules, row.numbers].includes(p)), [])
    assert.ok(JSON.stringify(await read(ann)).includes('Salaries'))
    // the whole database out of sight, and a page made private
    await good(web(ann, 'PUT', `/pages/${board}/limit`, { roleIds: [role] }, more))
    assert.deepEqual((await read(bob)).items.map((i) => i.pageId).filter((p) => ![doc.plan, doc.rules].includes(p)), [])
    // out of the workspace: not even that
    await db.execute(sql`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${bob.id}`)
    assert.equal((await web(bob, 'GET', url('Claude Code'))).statusCode, 403)
  })
})
