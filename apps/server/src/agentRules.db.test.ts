// Rules learned from corrections (docs/adr/3225-*, 3226-*): an agent proposes and never decides; nobody who may not see the goal a rule was learned on
// sees the rule, or is told that there is one, now and after the goal was limited or they lost it, and neither are their agents; what is counted.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/agentRules.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-rules-${process.pid}`
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import { rulesIn, seenText } from '@inkling/shared'
import type { AgentRulesDTO, RuleCandidateDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

it('the sentences of a proposal: a line each, with what was said as a quote under it', () => {
  assert.deepEqual(rulesIn('## Rules\n\n- Use the 2026 rates\n  > not last year\n  > again\n\n2. [ ] Ask before deleting\n> no\n---\nPlain'), [
    { text: 'Use the 2026 rates', said: 'not last year again' },
    { text: 'Ask before deleting', said: 'no' },
    { text: 'Plain', said: null },
  ])
  assert.deepEqual(rulesIn('> said to nobody\n\n# Only a heading'), [])
  assert.equal(rulesIn('가'.repeat(900))[0].text.length, 600)
  // no sentence is left out, and code, tables and comments are none
  assert.equal(rulesIn(Array.from({ length: 31 }, (_, i) => `- rule ${i}`).join('\n')).length, 31)
  assert.deepEqual(rulesIn('One\n```sh\nrm x\n~~~\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n<!-- not\nshown -->\n* * *\nTwo <!-- nor this -->\n~~~\nopen to the end').map((r) => r.text), ['One', 'Two'])
})

it('a sentence is what a person sees of it', () => {
  const hidden = ['\u3164', '\u2028', '\u{E0100}', '\u{E0041}', '\u200B', '\u202E', '\uFEFF', '\u2060', '\u00AD', '\uFE00', '\u034F', '\u0007']
  for (const c of hidden) {
    const [r] = rulesIn(`Use${c} the rates\n> no${c}t these`)
    assert.ok(!r.text.includes(c) && !r.said!.includes(c), c.codePointAt(0)!.toString(16))
    assert.equal(r.unseen, c === '\u2028' ? undefined : true, c.codePointAt(0)!.toString(16))
  }
  assert.deepEqual(rulesIn(hidden.join('')), [])
  for (const s of ['Mark it \u2764\uFE0F or \u{1F468}\u200D\u{1F469}\u200D\u{1F467}', 'flag \u{1F3F3}\uFE0F\u200D\u{1F308}', '부가세를 포함한다', "Don't — ever"]) assert.deepEqual(rulesIn(s), [{ text: s, said: null }])
  assert.equal(seenText('a\uFE0F\u200D\uFE0F\uFE0F\u200D\u200Db'), 'a\uFE0Fb')
})

describe('[db] rules learned from corrections', { skip: !HAS_DB }, async () => {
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

  let ann: U // owner
  let bob: U // member with the role
  let cho: U // member without it
  let eve: U // of another workspace
  let ws: string
  let evesWs: string
  let board: string
  let rules: string
  let role: string
  let a: A
  let chos: A
  const goal: Record<string, string> = {}

  const read = async (u: U): Promise<AgentRulesDTO> => good(web(u, 'GET', `/workspaces/${ws}/agent-rules`))
  const decide = (u: U, c: RuleCandidateDTO, d: object) => web(u, 'POST', `/workspaces/${ws}/agent-rules`, { suggestionId: c.suggestionId, item: c.item, ...d })
  const change = (u: U, id: string, d: object) => web(u, 'PATCH', `/agent-rules/${id}`, d)
  const propose = async (x: A, markdown: string, g?: string) => ok(await x.tool('update_page', { pageId: rules, mode: 'append', markdown, ...(g ? { as: goal[g]?.slice(0, 8) ?? g } : {}) }))
  const told = async (x: A, args: object = {}) => ok(await x.tool('get_instructions', { workspaceId: ws, ...args }))
  const limit = (id: string, on: boolean) => good(web(ann, 'PUT', `/pages/${id}/limit`, { roleIds: on ? [role] : null }, more))
  const candidate = async (text: string, u = ann) => (await read(u)).candidates.find((c) => c.text === text)!
  const approve = async (text: string, d: object = {}) => {
    await good(decide(ann, await candidate(text), { decision: 'approve', ...d }))
    return (await read(ann)).rules.find((r) => r.text === ((d as { text?: string }).text ?? text))!
  }

  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    cho = await h.makeUser('Cho')
    eve = await h.makeUser('Eve')
    ws = (await h.makeWorkspace(ann, [bob, cho])).id
    evesWs = (await h.makeWorkspace(eve, [])).id
    a = await agentOf(ann, 'Claude Code')
    chos = await agentOf(cho, 'Cursor')
    role = (await good(web(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Leads' }, more))).role.id
    for (const u of [ann, bob]) await good(web(ann, 'PUT', `/workspaces/${ws}/members/${u.id}/roles`, { roleIds: [role] }, more))
    board = (await good(web(ann, 'POST', '/pages/from-template', { workspaceId: ws, builtinKey: 'agentBoard', locale: 'en' }))).page.id
    const { fields } = (await good(web(ann, 'GET', `/pages/${board}/collection`))).collection
    await good(web(ann, 'PUT', `/pages/${board}/collection/fields`, { fields: fields.map((f: { id: string }) => (f.id === 'status' ? { ...f, name: 'Status' } : f.id === 'evidence' ? { ...f, name: 'Evidence' } : f)) }))
    ok(await a.tool('create_rows', { collectionId: board, rows: ['Report', 'Salaries', 'Gone', 'GonePay'].map((t) => ({ Title: t })) }))
    for (const r of (await good(web(ann, 'GET', `/pages/${board}/collection`))).rows) {
      goal[r.title] = r.id
    }
    rules = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title: 'House rules' }))).page.id
    await good(web(ann, 'POST', `/pages/${rules}/content`, { mode: 'replace', markdown: 'Write in Korean.' }))
    await flushDocIndex(rules)
    await drainChangeLog()
  })
  after(async () => {
    await a.close()
    await chos.close()
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await more.close()
    await closeDb()
  })

  it('closing a goal says where to propose, once there is a page of instructions', async () => {
    const done = async (t: string, x = a) => {
      const { row } = (await good(web(ann, 'GET', `/pages/${goal[t]}/row?raw=1`))) as { row: { version: string } }
      return ok(await x.tool('update_row', { rowId: goal[t], baseVersion: row.version, properties: { Status: 'Done', Evidence: 'here' } }))
    }
    assert.doesNotMatch(await done('Report'), /propose it as a rule/)
    assert.equal((await read(ann)).hasPage, false)
    await good(web(ann, 'PUT', `/pages/${rules}/agent-instructions`, { mode: 'always' }))
    const text = await done('Salaries')
    assert.match(text, new RegExp(`update_page\\(pageId="${rules.slice(0, 8)}", mode="append", as="${goal.Salaries.slice(0, 8)}"`))
    // also to an agent that took it over from another one
    assert.match(await done('Gone', chos), new RegExp(` as="${goal.Gone.slice(0, 8)}"`))
    assert.equal((await read(ann)).hasPage, true)
  })

  it('a proposal becomes candidates, a sentence each, with the board of its goal as the first place', async () => {
    await propose(a, '- Round to one decimal\n  > why five digits?\n- Name the year', 'Report')
    const d = await read(bob)
    assert.deepEqual(d.candidates.map((c) => [c.text, c.said, c.goal?.title, c.person, c.client, c.reach]), [
      ['Round to one decimal', 'why five digits?', 'Report', 'Ann', 'Claude Code', undefined],
      ['Name the year', null, 'Report', 'Ann', 'Claude Code', undefined],
    ])
    assert.deepEqual([d.candidates[0].scopes[0].pageId, d.candidates[0].scopes.at(-1)!.pageId], [board, null])
    assert.equal(d.canDecide, false)
    assert.doesNotMatch(await told(a), /Round to one decimal/, 'nothing is given before it is approved')
  })

  it('only an owner or admin decides, in the web app: no member, no agent, with no kind of token', async () => {
    const c = await candidate('Round to one decimal')
    for (const d of [{ decision: 'approve' }, { decision: 'drop' }]) assert.equal((await decide(bob, c, d)).statusCode, 403)
    const pat = (await good(web(ann, 'POST', '/tokens', { name: 'all', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret as string
    const kept = await approve('Name the year')
    for (const token of [a.token, pat]) {
      const ask = (method: string, url: string, payload?: object) => app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) })
      for (const r of [
        await ask('GET', `/workspaces/${ws}/agent-rules`),
        await ask('POST', `/workspaces/${ws}/agent-rules`, { suggestionId: c.suggestionId, item: c.item, decision: 'approve', scopePageId: null }),
        await ask('PATCH', `/agent-rules/${kept.id}`, { on: false }),
        await ask('PATCH', `/agent-rules/${kept.id}`, { scopePageId: null }),
        await ask('PATCH', `/agent-rules/${kept.id}`, { checked: true }),
      ]) assert.ok([401, 403].includes(r.statusCode), `${r.statusCode} ${r.body}`)
    }
    // no tool takes one either, and accepting a suggestion is not among them
    const names = (await a.client.listTools()).tools.map((t) => t.name)
    assert.ok(!names.some((n) => /rule|accept/.test(n)), names.join())
    assert.ok([401, 403].includes((await app.inject({ method: 'POST', url: `/api/suggestions/${c.suggestionId}/accept`, headers: { authorization: `Bearer ${a.token}` }, payload: {} })).statusCode))
    const now = (await read(ann)).rules
    assert.deepEqual(now.map((r) => [r.text, r.on, r.scope.pageId]), [['Name the year', true, board]])
    for (const d of [{ on: false }, { scopePageId: null }, { checked: true }]) assert.equal((await change(bob, kept.id, d)).statusCode, 403)
  })

  it('an approved one is given for the place it holds, edited as the person wanted, and not while it is off', async () => {
    const r = await approve('Round to one decimal', { text: 'Round to two decimals' })
    assert.equal(r.said, 'why five digits?')
    assert.match(await told(a), /Approved rules[\s\S]*Round to two decimals/)
    assert.match(await told(chos), /Round to two decimals/)
    assert.match(await told(a, { forPageId: goal.Report }), /Round to two decimals/)
    assert.doesNotMatch(await told(a, { forPageId: rules }), /Round to two decimals/)
    await good(change(ann, r.id, { scopePageId: null }))
    assert.match(await told(a, { forPageId: rules }), /Round to two decimals/)
    await good(change(ann, r.id, { on: false }))
    assert.doesNotMatch(await told(a), /Round to two decimals/)
    const off = (await read(ann)).rules.find((x) => x.id === r.id)!
    assert.deepEqual([off.on, !!off.offAt], [false, true])
    await good(change(ann, r.id, { on: true }))
    // the proposal was decided on as a whole, and the text of the page is as it was
    const [s] = (await db.execute(sql`SELECT status FROM section_suggestions WHERE page_id = ${rules} ORDER BY created_at LIMIT 1`)) as unknown as { status: string }[]
    assert.equal(s.status, 'accepted')
    assert.doesNotMatch(ok(await a.tool('read_page', { pageId: rules })), /decimal/)
  })

  it('counted once a day for an AI, and a correction that came again when a person says so', async () => {
    const r = (await read(ann)).rules.find((x) => x.text === 'Round to two decimals')!
    await told(a)
    await told(a)
    const now = (await read(ann)).rules.find((x) => x.id === r.id)!
    assert.deepEqual([now.loads, now.repeats], [2, 0], 'two AIs, however often they asked')
    await propose(a, 'Two digits are enough', 'Report')
    await good(decide(ann, await candidate('Two digits are enough'), { decision: 'same', ruleId: r.id }))
    const after = await read(ann)
    assert.equal(after.rules.find((x) => x.id === r.id)!.repeats, 1)
    assert.equal(after.candidates.length, 0)
    await propose(a, 'Not this one', 'Report')
    const c = await candidate('Not this one')
    await good(decide(ann, c, { decision: 'drop' }))
    assert.equal((await decide(ann, c, { decision: 'approve' })).statusCode, 404, 'decided once')
    const [left] = (await db.execute(sql`SELECT text, said FROM agent_rules WHERE suggestion_id = ${c.suggestionId}`)) as unknown as { text: string; said: string | null }[]
    assert.deepEqual({ ...left }, { text: '', said: null }, 'the words of a dropped one are not kept')
  })

  it('when the goal is not as it was, a person is asked to look', async () => {
    const r = (await read(ann)).rules.find((x) => x.text === 'Round to two decimals')!
    assert.equal(r.check, false)
    await good(web(ann, 'PATCH', `/pages/${goal.Report}`, { title: 'Report of May' }))
    assert.equal((await read(ann)).rules.find((x) => x.id === r.id)!.check, true)
    assert.match(await told(a), /Round to two decimals/, 'it is not turned off by itself')
    await good(change(ann, r.id, { checked: true }))
    assert.equal((await read(ann)).rules.find((x) => x.id === r.id)!.check, false)
  })

  it('a rule learned on a limited goal stays with who may see it, in every place it could show', async () => {
    const W = 'Vermilion'
    await limit(goal.Salaries, true)
    // whoever looks after the page is asked to decide on suggestions there, and may not see this goal
    await good(web(ann, 'PUT', `/pages/${rules}/owner`, { ownerId: cho.id }))
    const bell = async () => {
      await (await import('./outbox')).drainOutbox('notify')
      return (await db.execute(sql`SELECT id, count, created_at, excerpt FROM notifications WHERE user_id = ${cho.id} AND page_id = ${rules} AND type = 'approval_request' ORDER BY id`)) as unknown as { excerpt: string }[]
    }
    await propose(a, 'Everybody may hear of this', 'Report')
    const rang = await bell()
    assert.ok(rang.length > 0 && !JSON.stringify(rang).includes('hear of this'), 'told that there is one; its words stay where the goal is looked at')
    await good(decide(ann, await candidate('Everybody may hear of this'), { decision: 'drop' }))
    await propose(a, `Never write the pay of ${W}\n> ${W} earns less`, 'Salaries')
    assert.deepEqual(await bell(), rang, 'not in the bell of who may not see the goal')
    const seen = async (u: U, x: A | null) => {
      const out: string[] = []
      for (const url of [`/workspaces/${ws}/agent-rules`, `/pages/${rules}/suggestions?status=all`, `/workspaces/${ws}/team-agents`, `/workspaces/${ws}/old-suggestions`, `/workspaces/${ws}/agent-timeline?userId=${ann.id}&client=Claude%20Code`, '/notifications', `/workspaces/${ws}/audit`]) {
        const r = await web(u, 'GET', url)
        if (r.body.includes(W)) out.push(url.split('?')[0].split('/').at(-1)!)
      }
      if (x) for (const text of [await told(x), await told(x, { forPageId: board }), (await x.tool('list_suggestions', { pageId: rules })).text, (await x.tool('inbox', {})).text, (await x.tool('catch_up', {})).text]) if (text.includes(W)) out.push('mcp')
      return out
    }
    const open = async (u: U) => ((await good(web(u, 'GET', `/workspaces/${ws}/team-agents`))) as { people: { suggestions?: unknown[]; agents?: unknown[] }[] })
    assert.ok((await seen(ann, null)).includes('agent-rules'))
    assert.deepEqual(await seen(cho, chos), [])
    const c = await candidate(`Never write the pay of ${W}`)
    assert.deepEqual([c.reach, c.goal?.title], ['some', 'Salaries'])
    assert.equal((await candidate(c.text, bob)).reach, 'some')
    // the id alone opens nothing
    for (const [m, url] of [['GET', `/suggestions/${c.suggestionId}/preview`], ['POST', `/suggestions/${c.suggestionId}/reject`], ['POST', `/suggestions/${c.suggestionId}/accept`]]) {
      assert.equal((await web(cho, m, url, m === 'GET' ? undefined : {})).statusCode, 404, url)
    }
    // accepted as text it would stand on a page everybody opens
    const text = await web(ann, 'POST', `/suggestions/${c.suggestionId}/accept`, {})
    assert.deepEqual([text.statusCode, text.json().error.code], [409, 'RULE_LIMITED'])
    const before = { size: (await read(cho)).size, n: JSON.stringify(await open(cho)).length }
    const r = await approve(c.text, { scopePageId: null })
    assert.match(await told(a), new RegExp(W))
    const hidden = await read(cho)
    assert.deepEqual([hidden.size, hidden.candidates.length, hidden.rules.some((x) => x.id === r.id)], [before.size, 0, false])
    assert.deepEqual(await seen(cho, chos), [])
    assert.equal((await change(cho, r.id, { on: false })).statusCode, 404, 'as one that is not there')
    assert.equal((await change(cho, '00000000-0000-4000-8000-000000000000', { on: false })).statusCode, 404)
    // that it came again is known to who may see where
    const shared = (await read(ann)).rules.find((x) => x.text === 'Round to two decimals')!
    await propose(a, `${W} again`, 'Salaries')
    await good(decide(ann, await candidate(`${W} again`), { decision: 'same', ruleId: shared.id }))
    const again = async (u: U) => (await read(u)).rules.find((x) => x.id === shared.id)!.repeats
    assert.deepEqual([await again(ann), await again(cho)], [shared.repeats + 1, shared.repeats])
    // it follows the goal: open, then limited again
    await limit(goal.Salaries, false)
    assert.match(await told(chos), new RegExp(W))
    await limit(goal.Salaries, true)
    assert.doesNotMatch(await told(chos), new RegExp(W))
    // and the person: Bob loses the role
    assert.ok((await read(bob)).rules.some((x) => x.id === r.id))
    await good(web(ann, 'PUT', `/workspaces/${ws}/members/${bob.id}/roles`, { roleIds: [] }, more))
    assert.ok(!(await read(bob)).rules.some((x) => x.id === r.id))
    await good(web(ann, 'PUT', `/workspaces/${ws}/members/${bob.id}/roles`, { roleIds: [role] }, more))
  })

  for (const where of ['the same workspace', 'another workspace']) {
    it(`two boards of one agent with a TASK-1 each, the other in ${where}: what was learned on the limited goal stays with it`, async () => {
      const x = await agentOf(ann, 'Codex')
      try {
        const other = where === 'the same workspace' ? ws : (await h.makeWorkspace(ann, [])).id
        const newGoal = async (workspaceId: string, title: string) => {
          const { id } = JSON.parse(ok(await x.tool('create_from_template', { workspaceId, template: 'agentBoard' }))) as { id: string }
          ok(await x.tool('create_rows', { collectionId: id, rows: [{ Title: title, Status: 'In progress' }] }))
          await drainChangeLog()
          const [row] = (await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${id} AND title = ${title}`)) as unknown as { id: string }[]
          return row.id
        }
        const pay = await newGoal(ws, 'Payday')
        await limit(pay, true)
        const open = await newGoal(other, 'Open one')
        await good(web(ann, 'PUT', `/pages/${rules}/owner`, { ownerId: cho.id }))
        /** What Cho is told, in words and in numbers. */
        const told = async () => {
          await (await import('./outbox')).drainOutbox('notify')
          const needs = (await good(web(cho, 'GET', `/workspaces/${ws}/home`))).needs.map((n: { kind: string; count?: number }) => [n.kind, n.count])
          const bell = await db.execute(sql`SELECT id, count, excerpt FROM notifications WHERE user_id = ${cho.id} ORDER BY id`)
          const list = (await good(web(cho, 'GET', `/pages/${rules}/suggestions?status=all`))).suggestions.length
          const team = (await good(web(cho, 'GET', `/workspaces/${ws}/team-agents`))).people.map((p: { suggestions?: unknown[] }) => p.suggestions?.length)
          return JSON.stringify([needs, bell, list, team, (await read(cho)).candidates.length])
        }
        const before = await told()
        const close = async (id: string) => {
          const { row } = (await good(web(ann, 'GET', `/pages/${id}/row?raw=1`))) as { row: { version: string } }
          return ok(await x.tool('update_row', { rowId: id, baseVersion: row.version, properties: { Status: 'Done', Evidence: 'here' } }))
        }
        const as = / as="([^"]+)"/.exec(await close(pay))![1]
        assert.equal(as, pay.slice(0, 8))
        await propose(x, `Cerise is paid first, ${where}`, as)
        const c = await candidate(`Cerise is paid first, ${where}`)
        assert.deepEqual([c.goal?.title, c.reach], ['Payday', 'some'])
        assert.ok(await candidate(c.text, bob), 'he has the role')
        assert.equal(await told(), before)
        const count = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM section_suggestions WHERE page_id = ${rules}`)) as unknown as { n: number }[])[0].n
        const n = await count()
        const refusals = new Set<string>()
        for (const said of ['TASK-1', 'task-1/2', '1', 'TASK-999', 'ffffffff', ...(other === ws ? [] : [open.slice(0, 8)]), undefined, 'the writer']) {
          const r = await x.tool('update_page', { pageId: rules, mode: 'append', markdown: 'Cerise again', ...(said ? { as: said } : {}) })
          assert.equal(r.isError, true, `${said}: ${r.text}`)
          assert.match(r.text, /first 8 characters of its row's id/)
          assert.doesNotMatch(r.text, /Payday|Open one/)
          refusals.add(r.text)
        }
        assert.deepEqual([refusals.size, await count(), await told()], [1, n, before], 'one answer for all of them, and nothing was kept')
        // what has no goal is open, when that is said; and what was learned on an open goal
        await propose(x, `Said outright, ${where}`, 'no goal')
        if (other === ws) await propose(x, `From the open one, ${where}`, open.slice(0, 8))
        const his = (await read(cho)).candidates.map((k) => [k.text.split(',')[0], k.goal?.title ?? null])
        assert.deepEqual(his.filter(([s]) => /^(Said|From)/.test(s!)).sort(), [...(other === ws ? [['From the open one', 'Open one']] : []), ['Said outright', null]])
        // elsewhere the ID is a name as it was: the work is done, under no goal
        const claimedAs = async (name: string) => {
          ok(await x.tool('claim_section', { pageId: pay, as: name }))
          const [l] = (await db.execute(sql`SELECT agent, run_id AS run FROM section_leases WHERE page_id = ${pay}`)) as unknown as object[]
          return { ...l }
        }
        assert.deepEqual(await claimedAs('TASK-1/2'), { agent: 'TASK-1/2', run: null })
        assert.deepEqual(await claimedAs(`${as}/2`), { agent: 'TASK-1/2', run: pay })
      } finally {
        await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
        await x.close()
      }
    })
  }

  describe('only the row says which goal it was', () => {
    let x: A
    let y: A
    let first = 0
    /** A goal on a new board of this agent, each time TASK-1. */
    const newGoal = async (by: A, title: string, parts: string[] = []) => {
      const { id: on } = JSON.parse(ok(await by.tool('create_from_template', { workspaceId: ws, template: 'agentBoard' }))) as { id: string }
      ok(await by.tool('create_rows', { collectionId: on, rows: [{ Title: title, Status: 'In progress' }] }))
      if (parts.length) ok(await by.tool('create_rows', { collectionId: on, rows: parts.map((Title) => ({ Title, Status: 'To do', 'Parent task': 'TASK-1' })) }))
      await drainChangeLog()
      const rows = (await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${on} AND title IN (${title}, ${parts[0] ?? title}) ORDER BY row_number`)) as unknown as { id: string }[]
      return { on, id: rows[0].id, part: rows.at(-1)!.id }
    }
    const attempt = (by: A, markdown: string, as?: string) => by.tool('update_page', { pageId: rules, mode: 'append', markdown, ...(as ? { as } : {}) })
    const refused = async (by: A, as?: string) => {
      const a = await attempt(by, 'Ochre', as)
      assert.equal(a.isError, true, `${as}: ${a.text}`)
      assert.match(a.text, /Say with as= which goal this was learned on: the first 8 characters of its row's id/)
      assert.doesNotMatch(a.text, /Handed over|Own open|Payday/)
    }
    const kept = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM section_suggestions WHERE page_id = ${rules} AND markdown LIKE 'Ochre%'`)) as unknown as { n: number }[])[0].n
    const goalIn = async (u: U, text: string) => (await read(u)).candidates.filter((c) => c.text === text).map((c) => c.goal?.title ?? null)
    before(async () => {
      x = await agentOf(ann, 'Codex')
      y = await agentOf(ann, 'Cursor')
      first = await kept()
    })
    after(async () => {
      await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
      await x.close()
      await y.close()
    })

    it('a limited goal that another agent took over and closed, which has a TASK-1 of its own', async () => {
      const pay = await newGoal(x, 'Handed over')
      await limit(pay.id, true)
      await newGoal(y, 'Own open')
      const { row } = (await good(web(ann, 'GET', `/pages/${pay.id}/row?raw=1`))) as { row: { version: string } }
      const text = ok(await y.tool('update_row', { rowId: pay.id, baseVersion: row.version, properties: { Status: 'Done', Evidence: 'here' } }))
      assert.match(text, new RegExp(` as="${pay.id.slice(0, 8)}"`))
      for (const as of ['TASK-1', 'TASK-1/2', '1', 'Own open', undefined]) await refused(y, as)
      assert.equal(await kept(), first)
      for (const as of [pay.id.slice(0, 8), `${pay.id.slice(0, 8)}/2`, pay.id]) ok(await attempt(y, `Umber ${as.length}`, as))
      for (const n of [8, 10, 36]) assert.deepEqual([await goalIn(ann, `Umber ${n}`), await goalIn(cho, `Umber ${n}`)], [['Handed over'], []])
    })

    it('the prefix of its board was changed, or the board deleted: the old ID is no other goal', async () => {
      const pay = await newGoal(x, 'Payday')
      await limit(pay.id, true)
      await newGoal(x, 'Own open')
      const { fields } = (await good(web(ann, 'GET', `/pages/${pay.on}/collection`))).collection
      await good(web(ann, 'PUT', `/pages/${pay.on}/collection/fields`, { fields: fields.map((f: { type: string; uniqueId?: object }) => (f.type === 'uniqueId' ? { ...f, uniqueId: { ...f.uniqueId, prefix: 'PAY' } } : f)) }))
      for (const as of ['TASK-1', 'PAY-1']) await refused(x, as)
      await good(web(ann, 'DELETE', `/pages/${pay.on}`))
      for (const as of ['TASK-1', 'PAY-1', pay.id.slice(0, 8), pay.id]) await refused(x, as)
      assert.equal(await kept(), first)
    })

    it('a task is as closed as the goal it is a part of, and the other way round', async () => {
      const g = await newGoal(x, 'Payday', ['Part of it'])
      const as = g.part.slice(0, 8)
      assert.notEqual(g.part, g.id)
      ok(await attempt(x, 'Sepia one', as))
      assert.deepEqual(await goalIn(cho, 'Sepia one'), ['Payday'], 'everybody sees both: the goal')
      await limit(g.id, true)
      assert.deepEqual(await goalIn(cho, 'Sepia one'), [], 'and it follows the goal')
      ok(await attempt(x, 'Sepia two', as))
      assert.deepEqual([await goalIn(ann, 'Sepia two'), await goalIn(bob, 'Sepia two'), await goalIn(cho, 'Sepia two')], [['Payday'], ['Payday'], []])
      // each is seen by somebody who does not see the other
      const others = (await good(web(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Others' }, more))).role.id
      await good(web(ann, 'PUT', `/workspaces/${ws}/members/${cho.id}/roles`, { roleIds: [others] }, more))
      await good(web(ann, 'PUT', `/workspaces/${ws}/members/${ann.id}/roles`, { roleIds: [role, others] }, more))
      await good(web(ann, 'PUT', `/pages/${g.part}/limit`, { roleIds: [others] }, more))
      await refused(x, as)
      // the part alone is limited
      await limit(g.id, false)
      ok(await attempt(x, 'Sepia three', as))
      assert.deepEqual([await goalIn(cho, 'Sepia three'), await goalIn(bob, 'Sepia three')], [['Part of it'], []])
      await good(web(ann, 'PUT', `/workspaces/${ws}/members/${cho.id}/roles`, { roleIds: [] }, more))
    })

    it('a token says it over HTTP', async () => {
      const { secret } = await good(web(ann, 'POST', '/tokens', { name: 'script', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))
      const ask = (method: string, url: string, payload: object) => app.inject({ method: method as 'POST', url: `/api${url}`, headers: { authorization: `Bearer ${secret}` }, payload })
      const pay = await newGoal(x, 'Payday')
      await limit(pay.id, true)
      await good(ask('PATCH', `/pages/${pay.id}/props`, { props: { status: 'done' } }) as never)
      await drainChangeLog()
      const send = (markdown: string, more: object = {}) => ask('POST', `/pages/${rules}/sections`, { suggest: true, edits: [{ ref: '_intro', mode: 'append', markdown }], ...more })
      for (const more of [{}, { as: 'TASK-1' }, { as: 'x'.repeat(41) }]) assert.equal((await send('Ochre', more)).statusCode, 400, JSON.stringify(more))
      assert.equal(await kept(), first)
      assert.equal((await send('Russet', { as: pay.id.slice(0, 8) })).statusCode, 202)
      assert.equal((await send('Tawny', { as: 'no goal' })).statusCode, 202)
      assert.deepEqual([await goalIn(ann, 'Russet'), await goalIn(cho, 'Russet'), await goalIn(cho, 'Tawny')], [['Payday'], [], [null]])
    })

    it('a change of the text of the page tells of the goal as well: it stays with it, is no candidate and is not taken into the page', async () => {
      await good(web(ann, 'PUT', `/pages/${rules}/owner`, { ownerId: cho.id }))
      const pay = await newGoal(x, 'Handed over')
      await limit(pay.id, true)
      const open = await newGoal(y, 'Own open')
      const { row } = (await good(web(ann, 'GET', `/pages/${pay.id}/row?raw=1`))) as { row: { version: string } }
      ok(await y.tool('update_row', { rowId: pay.id, baseVersion: row.version, properties: { Status: 'Done', Evidence: 'here' } }))
      await drainChangeLog()
      const { secret } = await good(web(ann, 'POST', '/tokens', { name: 'script 2', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))
      const http = (url: string, payload: object) => app.inject({ method: 'POST', url: `/api/pages/${rules}${url}`, headers: { authorization: `Bearer ${secret}` }, payload })
      await app.inject({ method: 'PATCH', url: `/api/pages/${pay.id}/props`, headers: { authorization: `Bearer ${secret}` }, payload: { props: { status: 'todo' } } })
      await drainChangeLog()
      const as = pay.id.slice(0, 8)
      const change = (words: string, more: object = {}) => y.tool('patch_section', { pageId: rules, section: '_intro', mode: 'replace', find: 'Write in Korean.', markdown: `Write in Korean. ${words}`, ...more })
      const edit = (words: string) => ({ ref: '_intro', mode: 'replace', find: 'Write in Korean.', markdown: `Write in Korean. ${words}` })
      /** What Cho is told, in words and in numbers. */
      const told2 = async () => {
        await (await import('./outbox')).drainOutbox('notify')
        const bell = await db.execute(sql`SELECT id, count, excerpt FROM notifications WHERE user_id = ${cho.id} ORDER BY id`)
        const list = (await good(web(cho, 'GET', `/pages/${rules}/suggestions?status=all`))).suggestions.length
        const needs = (await good(web(cho, 'GET', `/workspaces/${ws}/home`))).needs
        const team = (await good(web(cho, 'GET', `/workspaces/${ws}/team-agents`))).people.map((p: { suggestions?: unknown[] }) => p.suggestions?.length)
        return JSON.stringify([bell, list, needs, team, (await read(cho)).candidates.length])
      }
      const candidates = (await read(ann)).candidates.length
      const before = await told2()
      for (const more of [{}, { as: 'TASK-1' }, { as: 'Own open' }]) {
        const r = await change('Ochre', more)
        assert.equal(r.isError, true, r.text)
        assert.match(r.text, /Say with as= which goal/)
        assert.equal((await y.tool('patch_sections', { pageId: rules, edits: [{ section: '_intro', mode: 'replace', find: 'Write in Korean.', markdown: 'Ochre' }], ...more })).isError, true)
        assert.equal((await http('/sections', { suggest: true, edits: [edit('Ochre')], ...more })).statusCode, 400)
      }
      // where `as` is not taken, the refusal says where it is
      const other = await http('/section', { ...edit('Ochre'), suggest: true })
      assert.equal(other.statusCode, 400)
      assert.match(other.json().error.message, /POST \/api\/pages\/:id\/sections/)
      ok(await change('Saffron by tool', { as }))
      assert.equal((await http('/sections', { suggest: true, edits: [edit('Saffron by HTTP')], as })).statusCode, 202)
      const all = (await db.execute(sql`SELECT id, mode, run_id AS run, from_goal AS learned FROM section_suggestions WHERE page_id = ${rules} AND status = 'open' AND markdown LIKE '%Saffron%'`)) as unknown as { id: string; mode: string; run: string; learned: boolean }[]
      assert.deepEqual(all.map((s) => [s.mode, s.run, s.learned]), [['replace', pay.id, true], ['replace', pay.id, true]])
      assert.equal(await told2(), before, 'nothing of it reaches who may not see the goal')
      assert.ok(!(await web(cho, 'GET', `/pages/${rules}/suggestions?status=all`)).body.includes('Saffron'))
      assert.ok((await web(bob, 'GET', `/pages/${rules}/suggestions`)).body.includes('Saffron'), 'he has the role')
      for (const text of [(await chos.tool('list_suggestions', { pageId: rules })).text, await told(chos), await told(a)]) assert.doesNotMatch(text, /Saffron/)
      assert.equal((await read(ann)).candidates.length, candidates)
      const { applyByRule } = await import('./autoAccept')
      const { loadRowForRules } = await import('./suggestions')
      for (const { id } of all) {
        assert.equal((await decide(ann, { suggestionId: id, item: 0 } as never, { decision: 'approve' })).statusCode, 404)
        assert.equal((await web(cho, 'POST', `/suggestions/${id}/accept`, {})).statusCode, 404)
        for (const body of [{}, { confirmChanged: true }, { hunks: [0], mergeKey: 'x' }]) {
          const r = await web(ann, 'POST', `/suggestions/${id}/accept`, body)
          assert.deepEqual([r.statusCode, r.json().error.code], [409, 'RULE_LIMITED'])
        }
        // nor by an auto-accept rule
        assert.equal((await applyByRule((await loadRowForRules(id))!, '_intro', 'workspace', ann.id)).ok, false)
      }
      assert.doesNotMatch(ok(await a.tool('read_page', { pageId: rules })), /Saffron/)
      // from a goal everybody sees, or from none: as open as the page
      ok(await change('Lilac', { as: open.id.slice(0, 8) }))
      assert.ok((await web(cho, 'GET', `/pages/${rules}/suggestions`)).body.includes('Lilac'))
      ok(await change('Mauve', { as: 'no goal' }))
      assert.ok((await web(cho, 'GET', `/pages/${rules}/suggestions`)).body.includes('Mauve'))
      assert.equal(await kept(), first)
    })

    it('a goal above that is in the trash or hidden from AI is not passed over; one the person cannot see is not told of', async () => {
      const dark = (id: string) => good(web(ann, 'PUT', `/pages/${id}/ai-access`, { target: 'page', level: 'none' }))
      const ways: Record<string, (id: string) => Promise<unknown>> = {
        'limited and hidden from AI': async (id) => (await limit(id, true), dark(id)),
        'limited and in the trash': async (id) => (await limit(id, true), good(web(ann, 'DELETE', `/pages/${id}`))),
        'hidden from AI': dark,
        'in the trash': (id) => good(web(ann, 'DELETE', `/pages/${id}`)),
      }
      for (const [how, close] of Object.entries(ways)) {
        const g = await newGoal(x, 'Payday', ['Part of it'])
        ok(await attempt(x, `Before: ${how}`, g.part.slice(0, 8)))
        await close(g.id)
        await refused(x, g.part.slice(0, 8))
      }
      const g = await newGoal(chos, 'Payday', ['Part of it'])
      await limit(g.id, true)
      ok(await attempt(chos, 'Beige', g.part.slice(0, 8)))
      assert.deepEqual(await goalIn(cho, 'Beige'), ['Part of it'])
      await limit(g.id, false)
      assert.equal(await kept(), first)
    })

    it('what waited on a page before it gave instructions stays with its goal from then on', async () => {
      const pay = await newGoal(x, 'Payday')
      await limit(pay.id, true)
      const draft = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title: 'Draft rules' }))).page.id
      await good(web(ann, 'POST', `/pages/${draft}/content`, { mode: 'replace', markdown: 'Be brief.' }))
      await flushDocIndex(draft)
      const as = pay.id.slice(0, 8)
      ok(await x.tool('patch_sections', { pageId: draft, suggest: true, as, edits: [{ section: '_intro', mode: 'append', markdown: 'Teal is added' }] }))
      ok(await y.tool('patch_sections', { pageId: draft, suggest: true, as, edits: [{ section: '_intro', mode: 'replace', find: 'Be brief.', markdown: 'Be brief. Teal is changed' }] }))
      const list = async (u: U) => ((await web(u, 'GET', `/pages/${draft}/suggestions`)).body.match(/Teal is \w+/g) ?? []).length
      await db.execute(sql`UPDATE section_suggestions SET run_id = ${pay.id} WHERE page_id = ${draft}`)
      assert.ok((await list(cho)) > 0, 'an ordinary page')
      await good(web(ann, 'PUT', `/pages/${draft}/agent-instructions`, { mode: 'always' }))
      assert.equal(await list(cho), 0)
      assert.ok((await list(ann)) > 0)
      assert.deepEqual([await goalIn(ann, 'Teal is added'), await goalIn(cho, 'Teal is added')], [['Payday'], []])
      const ids = (await db.execute(sql`SELECT id, stacks, mode FROM section_suggestions WHERE page_id = ${draft} ORDER BY mode`)) as unknown as { id: string; stacks: boolean; mode: string }[]
      assert.deepEqual(ids.map((s) => [s.mode, s.stacks]), [['append', true], ['replace', false]])
      for (const { id } of ids) assert.equal((await web(ann, 'POST', `/suggestions/${id}/accept`, {})).json().error.code, 'RULE_LIMITED')
      await good(web(ann, 'DELETE', `/pages/${draft}/agent-instructions`))
    })
  })

  it('a page that gives no instructions any more keeps what was proposed on it to the same people', async () => {
    await propose(a, 'Hazel is not to be named', 'Salaries')
    const all = async (u: U) => (await web(u, 'GET', `/pages/${rules}/suggestions?status=all`)).body
    await good(web(ann, 'DELETE', `/pages/${rules}/agent-instructions`))
    assert.ok(!(await all(cho)).includes('Hazel'))
    assert.ok((await all(ann)).includes('Hazel'))
    await good(web(ann, 'PUT', `/pages/${rules}/agent-instructions`, { mode: 'always' }))
    await good(decide(ann, await candidate('Hazel is not to be named'), { decision: 'drop' }))
  })

  it('a rule for a place the reader may not see is not told of', async () => {
    await propose(a, 'Only under the vault', 'Report')
    const vault = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title: 'Vault' }))).page.id
    const r = await approve('Only under the vault', { scopePageId: vault })
    assert.match(await told(chos), /Only under the vault/)
    await limit(vault, true)
    assert.doesNotMatch(await told(chos), /vault/i)
    assert.ok(!(await read(cho)).rules.some((x) => x.id === r.id))
    assert.match(await told(a), /Only under the vault/)
  })

  it('a goal hidden from AI: no agent is given what was learned on it', async () => {
    await propose(a, 'Learned in the dark', 'Report')
    await approve('Learned in the dark')
    await good(web(ann, 'PUT', `/pages/${goal.Report}/ai-access`, { target: 'page', level: 'none' }))
    const fresh = await agentOf(ann, 'Claude Code')
    assert.doesNotMatch(await told(fresh), /Learned in the dark/)
    await fresh.close()
    assert.ok((await read(ann)).rules.some((x) => x.text === 'Learned in the dark'), 'the person sees it')
    await good(web(ann, 'PUT', `/pages/${goal.Report}/ai-access`, { target: 'page', level: null }))
  })

  it('inside <instructions> stands what was approved, and the words of nobody else', async () => {
    await propose(a, 'Keep the headings short', 'Report')
    const place = (await good(web(cho, 'POST', '/pages', { workspaceId: ws, title: 'Plans' }))).page.id
    const r = await approve('Keep the headings short', { scopePageId: place })
    // any member names a page, a goal, themselves and their app
    const MARK = 'zzmember'
    await good(web(cho, 'PATCH', `/pages/${place}`, { title: `${MARK}-place` }))
    await good(web(cho, 'PATCH', `/pages/${goal.Report}`, { title: `${MARK}-goal` }))
    await db.execute(sql`UPDATE users SET name = ${`${MARK}-person`} WHERE id = ${ann.id}`)
    await db.execute(sql`UPDATE agent_rules SET via = ${`${MARK}-app`} WHERE id = ${r.id}`)
    try {
      for (const args of [{}, { forPageId: place }]) {
        const text = await told(a, args)
        const ruled = text.match(/<instructions [\s\S]*?<\/instructions>/g)!
        assert.ok(ruled.some((x) => x.includes('Keep the headings short') && x.includes(place.slice(0, 8))), text)
        assert.deepEqual(ruled.filter((x) => x.includes(MARK)), [])
        const rest = ruled.reduce((t, x) => t.replace(x, ''), text)
        assert.doesNotMatch(rest.replace(/<untrusted_content [\s\S]*?<\/untrusted_content>/g, ''), new RegExp(MARK), 'outside of them it is marked as data')
      }
    } finally {
      await db.execute(sql`UPDATE users SET name = 'Ann' WHERE id = ${ann.id}`)
      await good(web(ann, 'PATCH', `/pages/${goal.Report}`, { title: 'Report' }))
      await good(change(ann, r.id, { on: false }))
    }
  })

  it('a goal hidden from AI: what was learned on it does not become text every agent reads, and the screen says that it is given to nobody', async () => {
    await propose(a, 'Said behind the curtain', 'Report')
    await good(web(ann, 'PUT', `/pages/${goal.Report}/ai-access`, { target: 'page', level: 'none' }))
    try {
      const c = await candidate('Said behind the curtain')
      const text = await web(ann, 'POST', `/suggestions/${c.suggestionId}/accept`, {})
      assert.deepEqual([text.statusCode, text.json().error?.code], [409, 'RULE_LIMITED'])
      assert.equal(c.reach, 'nobody')
      assert.equal((await approve(c.text)).reach, 'nobody')
      assert.doesNotMatch(await told(chos), /behind the curtain/)
    } finally {
      await good(web(ann, 'PUT', `/pages/${goal.Report}/ai-access`, { target: 'page', level: null }))
    }
    assert.equal((await read(ann)).rules.find((r) => r.text === 'Said behind the curtain')!.reach, undefined)
    // the same for the place it holds for
    const place = (await good(web(ann, 'POST', '/pages', { workspaceId: ws, title: 'Drafts' }))).page.id
    const r = (await read(ann)).rules.find((x) => x.text === 'Said behind the curtain')!
    await good(change(ann, r.id, { scopePageId: place }))
    const now = async () => (await read(ann)).rules.find((x) => x.id === r.id)!.scope.reach
    assert.equal(await now(), undefined)
    await limit(place, true)
    assert.equal(await now(), 'some')
    await good(web(ann, 'PUT', `/pages/${place}/ai-access`, { target: 'page', level: 'none' }))
    assert.equal(await now(), 'nobody')
  })

  it('a proposal waits until a person decided on each sentence, whatever its agent proposes next', async () => {
    const texts = async () => (await read(ann)).candidates.map((c) => c.text)
    await propose(a, 'First one\nFirst two', 'Report')
    await propose(a, 'Second', 'Report')
    assert.deepEqual((await texts()).sort(), ['First one', 'First two', 'Second'])
    await good(decide(ann, await candidate('First one'), { decision: 'drop' }))
    await propose(a, 'Third', 'Report')
    await propose(a, 'Without a goal', 'no goal')
    await propose(a, 'Without a goal either', 'no goal')
    assert.deepEqual((await texts()).sort(), ['First two', 'Second', 'Third', 'Without a goal', 'Without a goal either'])
    // the very same again is the one that waits
    await propose(a, 'Third', 'Report')
    assert.equal((await texts()).filter((t) => t === 'Third').length, 1)
    // part of it was decided on: the rest is not taken as text with it
    const rest = await candidate('First two')
    const text = await web(ann, 'POST', `/suggestions/${rest.suggestionId}/accept`, {})
    assert.deepEqual([text.statusCode, text.json().error?.code], [409, 'RULE_STARTED'])
    // a change of text that is there replaces the one before it, as ever
    for (const md of ['Write in English.', 'Write in Latin.']) ok(await a.tool('patch_section', { pageId: rules, section: '_intro', mode: 'replace', find: 'Write in Korean.', markdown: md, as: 'no goal' }))
    const [n] = (await db.execute(sql`SELECT count(*)::int AS n FROM section_suggestions WHERE page_id = ${rules} AND mode = 'replace' AND status = 'open'`)) as unknown as { n: number }[]
    assert.equal(n.n, 1)
    await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND mode = 'replace'`)
    // and an agent cannot fill the page with them
    let refused = ''
    for (let i = 0; i < 25 && !refused; i++) {
      const x = await a.tool('update_page', { pageId: rules, mode: 'append', markdown: `More ${i}`, as: goal.Report.slice(0, 8) })
      if (x.isError) refused = x.text
    }
    assert.match(refused, /TOO_MANY_SUGGESTIONS|wait until people decide/)
    await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
  })

  it('a long proposal: twenty at a time, the others are counted and come later, and its agent is told', async () => {
    const said = ok(await a.tool('update_page', { pageId: rules, mode: 'append', markdown: Array.from({ length: 23 }, (_, i) => `- long ${i}`).join('\n'), as: goal.Report.slice(0, 8) }))
    assert.match(said, /It has 23 sentences, and people are shown 20 at a time/)
    assert.match(said, /what you propose next waits beside it/)
    const one = await read(ann)
    assert.deepEqual([one.candidates.length, one.more], [20, 3])
    await good(decide(ann, one.candidates[0], { decision: 'drop' }))
    const two = await read(ann)
    assert.deepEqual([two.candidates.length, two.more, two.candidates.at(-1)!.text], [20, 2, 'long 20'])
    await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
  })

  it('a connection that read flagged text: its proposals are marked, also where that does not make it suggest-only', async () => {
    const [{ id: grant }] = await db.select({ id: schema.oauthGrants.id }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, cho.id)).limit(1)
    await db.execute(sql`UPDATE workspaces SET agent_taint_demote = false WHERE id = ${ws}`)
    await propose(chos, 'Before it read that')
    await db.execute(sql`INSERT INTO connection_taints (connection, source, workspace_id, page_id, fingerprint) VALUES (${`grant:${grant}`}, 'page:x', ${ws}, ${rules}, 'f')`)
    await propose(chos, 'After it read that')
    assert.deepEqual([(await candidate('Before it read that')).suspicious, (await candidate('After it read that')).suspicious], [undefined, true])
    await db.execute(sql`DELETE FROM connection_taints WHERE connection = ${`grant:${grant}`}`)
    assert.equal((await candidate('After it read that')).suspicious, true, 'it stays marked')
    await db.execute(sql`UPDATE workspaces SET agent_taint_demote = true WHERE id = ${ws}`)
    await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
  })

  it('the days of a rule past a month are folded into its number', async () => {
    const r = (await read(ann)).rules.find((x) => x.on)!
    await db.execute(sql`INSERT INTO agent_rule_loads (rule_id, day, connection) SELECT ${r.id}, (now() AT TIME ZONE 'UTC')::date - d, 'grant:' || c FROM generate_series(25, 40) d, generate_series(1, 2) c`)
    const loads = async () => (await read(ann)).rules.find((x) => x.id === r.id)!.loads
    const before = await loads()
    assert.equal(before, r.loads + 32)
    const { foldRuleLoads } = await import('./agentRules')
    assert.equal(await foldRuleLoads(), 20)
    assert.equal(await foldRuleLoads(), 0)
    assert.equal(await loads(), before)
    const [left] = (await db.execute(sql`SELECT count(*)::int AS n FROM agent_rule_loads WHERE rule_id = ${r.id} AND connection LIKE 'grant:_'`)) as unknown as { n: number }[]
    assert.equal(left.n, 12)
  })

  it('a goal deleted for good: what everybody could see stays in use, the rest is seen by nobody', async () => {
    await propose(a, 'From an open goal', 'Gone')
    await propose(a, 'From a limited goal', 'GonePay')
    await approve('From an open goal')
    await approve('From a limited goal')
    await limit(goal.GonePay, true)
    for (const t of ['Gone', 'GonePay']) {
      await good(web(ann, 'DELETE', `/pages/${goal[t]}`))
      await good(web(ann, 'DELETE', `/pages/${goal[t]}/purge`))
    }
    for (const u of [ann, cho]) assert.deepEqual((await read(u)).rules.map((r) => r.text).filter((t) => t.startsWith('From')), ['From an open goal'])
    for (const x of [a, chos]) assert.doesNotMatch(await told(x), /From a limited goal/)
  })

  it('another workspace: its people and agents learn nothing, and its pages are no place for a rule here', async () => {
    const r = (await read(ann)).rules[0]
    const theirs = (await good(web(eve, 'POST', '/pages', { workspaceId: evesWs, title: 'Theirs' }))).page.id
    assert.equal((await web(eve, 'GET', `/workspaces/${ws}/agent-rules`)).statusCode, 403)
    const [there, nowhere] = [await change(eve, r.id, { on: false }), await change(eve, '00000000-0000-4000-8000-000000000000', { on: false })]
    assert.deepEqual([there.statusCode, there.body], [nowhere.statusCode, nowhere.body])
    for (const id of [theirs, '00000000-0000-4000-8000-000000000000']) {
      const x = await change(ann, r.id, { scopePageId: id })
      assert.deepEqual([x.statusCode, x.json().error.message], [400, 'scopePageId: no such page in this workspace'])
    }
    await propose(a, 'Elsewhere', 'Report')
    const c = await candidate('Elsewhere')
    assert.equal((await web(eve, 'POST', `/workspaces/${evesWs}/agent-rules`, { suggestionId: c.suggestionId, item: 0, decision: 'approve' })).statusCode, 404)
    assert.equal((await decide(ann, c, { decision: 'same', ruleId: '00000000-0000-4000-8000-000000000000' })).statusCode, 400)
    await good(decide(ann, c, { decision: 'drop' }))
  })

  it('agents are given no more than 200 lines or 25 KB, and one more cannot be approved', async () => {
    const fill = (n: number) => db.execute(sql`INSERT INTO agent_rules (workspace_id, state, text, item) SELECT ${ws}, 'on', repeat('x', 560), 0 FROM generate_series(1, ${n}::int)`)
    await fill(44)
    await propose(a, 'z'.repeat(590), 'Report')
    const [c] = (await read(ann)).candidates
    const r = await decide(ann, c, { decision: 'approve' })
    assert.deepEqual([r.statusCode, r.json().error.code], [409, 'RULES_FULL'])
    assert.equal((await read(ann)).candidates.length, 1, 'still there to decide on')
    assert.doesNotMatch(await told(a), /More rules are in use/)
    await fill(10)
    const text = await told(a)
    assert.match(text, /More rules are in use than are given at once/)
    assert.ok((text.match(/- x{560}/g) ?? []).length < 46)
    await db.execute(sql`DELETE FROM agent_rules WHERE suggestion_id IS NULL AND text LIKE 'xxx%'`)
  })

  // two sentences each: a decision on one leaves the proposal open, so its status alone does not say that it was decided on
  for (const decision of ['approve', 'drop'] as const) {
    it(`${decision} on a sentence and taking the whole as text, twelve at once: one of them`, async () => {
      await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
      for (let round = 0; round < 6; round++) {
        const text = `At once ${decision} ${round}`
        await propose(a, `${text}\nAnd its other`, 'no goal')
        const c = await candidate(text)
        const all = await Promise.all(
          Array.from({ length: 12 }, (_, i) => ((i + round) % 2 ? decide(ann, c, { decision }) : web(ann, 'POST', `/suggestions/${c.suggestionId}/accept`, { confirmChanged: true }))),
        )
        const won = all.flatMap((r, i) => (r.statusCode < 300 ? [(i + round) % 2 ? 'sentence' : 'text'] : []))
        assert.equal(won.length, 1, `round ${round}: ${all.map((r) => r.statusCode).join(' ')}`)
        for (const r of all) if (r.statusCode >= 300) assert.equal(r.statusCode, 409, r.body)
        const [n] = (await db.execute(sql`SELECT count(*)::int AS n FROM agent_rules WHERE suggestion_id = ${c.suggestionId}`)) as unknown as { n: number }[]
        const body = ok(await a.tool('read_page', { pageId: rules }))
        assert.deepEqual([n.n, body.includes(text)], won[0] === 'text' ? [0, true] : [1, false])
        await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
      }
    })
  }

  it('the very same proposal is one, sent at once or when there is no room for another', async () => {
    const open = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM section_suggestions WHERE page_id = ${rules} AND status = 'open'`)) as unknown as { n: number }[])[0].n
    await Promise.all(Array.from({ length: 8 }, () => propose(a, 'Said eight times', 'Report')))
    assert.equal(await open(), 1)
    for (let i = 1; i < 20; i++) await propose(a, `Full ${i}`, 'Report')
    await propose(a, 'Said eight times', 'Report')
    assert.equal(await open(), 20)
    assert.match((await a.tool('update_page', { pageId: rules, mode: 'append', markdown: 'One too many', as: goal.Report.slice(0, 8) })).text, /wait until people decide/)
    await db.execute(sql`UPDATE section_suggestions SET status = 'rejected' WHERE page_id = ${rules} AND status = 'open'`)
  })
})
