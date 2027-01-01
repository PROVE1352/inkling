// The first screen of a workspace (docs/adr/3233-*): what waits for the reader, what AIs are at work on, and a line about each page edited last;
// nothing of a page the reader may not see, in any of them.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/home.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-home-${process.pid}`
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'
import type { HomeDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] the first screen of a workspace', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { desc, eq, sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('./context/changeLog')
  const { drainOutbox } = await import('./outbox')
  const app = await h.buildTestApp()
  const more: FastifyInstance = (await import('fastify')).default()
  await more.register(import('@fastify/cookie'))
  await more.register(
    async (api) => {
      await (await import('./routes/roles')).registerRoleRoutes(api)
      await (await import('./routes/pageAccess')).registerPageAccessRoutes(api)
    },
    { prefix: '/api' },
  )
  await more.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const agentOf = async (u: U, name: string) => {
    const token = await h.mintToken(u, 'notes', name)
    const [g] = await db.select({ id: schema.oauthGrants.id, clientId: schema.oauthGrants.clientId }).from(schema.oauthGrants).where(eq(schema.oauthGrants.userId, u.id)).orderBy(desc(schema.oauthGrants.createdAt)).limit(1)
    return { token, grantId: g.id, ...(await h.connectMcp(app, u, token, { user: { ...u, via: name, grantId: g.id, clientId: g.clientId } })) }
  }
  type A = Awaited<ReturnType<typeof agentOf>>
  let ann: U
  let bob: U
  let gil: U
  let ws: string
  let anns: A
  let bobs: A
  let role: string
  const open: A[] = []

  const web = (u: U, method: string, url: string, payload?: unknown, a = app) =>
    a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload === undefined ? {} : { payload: payload as object }) })
  const good = async (r: ReturnType<typeof web>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const ok = (r: { text: string; isError: boolean }) => {
    assert.equal(r.isError, false, r.text)
    return r.text
  }
  const home = (u: U): Promise<HomeDTO> => good(web(u, 'GET', `/workspaces/${ws}/home`))
  const limit = (id: string) => good(web(ann, 'PUT', `/pages/${id}/limit`, { roleIds: [role] }, more))
  const page = async (u: U, title: string, body = '', extra: object = {}): Promise<string> => {
    const { id } = (await good(web(u, 'POST', '/pages', { workspaceId: ws, kind: 'doc', title, ...extra }))).page
    if (body) await good(web(u, 'POST', `/pages/${id}/content`, { mode: 'replace', markdown: body }))
    return id
  }
  const settle = async () => {
    await drainChangeLog()
    await drainOutbox('notify')
  }
  const board = async (a: A = anns) => (JSON.parse(ok(await a.tool('create_from_template', { workspaceId: ws, template: 'agentBoard' }))) as { id: string }).id
  const add = async (a: A, collectionId: string, rows: Record<string, unknown>[]): Promise<string[]> => {
    ok(await a.tool('create_rows', { collectionId, rows }))
    await drainChangeLog()
    return ((await db.execute(sql`SELECT id FROM pages WHERE parent_id = ${collectionId} ORDER BY row_number DESC LIMIT ${rows.length}`)) as unknown as { id: string }[]).map((x) => x.id).reverse()
  }
  /** The pages were edited in this order, the last one just now. */
  const inOrder = async (...ids: string[]) => {
    await db.execute(sql`UPDATE pages SET updated_at = now() - interval '9 days' WHERE workspace_id = ${ws}`)
    for (const [i, id] of ids.entries()) await db.execute(sql`UPDATE pages SET updated_at = now() - make_interval(mins => ${ids.length - i}) WHERE id = ${id}`)
  }

  before(async () => {
    ann = await h.makeUser('Ann')
    bob = await h.makeUser('Bob')
    gil = await h.makeUser('Gil')
  })
  beforeEach(async () => {
    for (const a of open.splice(0)) await a.close()
    ws = (await h.makeWorkspace(ann, [bob])).id
    anns = await agentOf(ann, 'Claude Code')
    bobs = await agentOf(bob, 'Codex')
    open.push(anns, bobs)
    role = (await good(web(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Leads' }, more))).role.id
    await good(web(ann, 'PUT', `/workspaces/${ws}/members/${ann.id}/roles`, { roleIds: [role] }, more))
  })
  after(async () => {
    for (const a of open) await a.close()
    await (await import('./rowTemplates')).rowIndexingIdle()
    await (await import('./collab')).destroyCollab()
    await app.close()
    await more.close()
    await closeDb()
  })

  it('an empty workspace has nothing to say; who is not in it, and an AI, are refused', async () => {
    assert.deepEqual(await home(ann), { needs: [], tasks: [], taskCount: 0, boards: [], recent: [] })
    assert.equal((await web(gil, 'GET', `/workspaces/${ws}/home`)).statusCode, 403)
    const token = (await good(web(ann, 'POST', '/tokens', { name: 'x', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret
    assert.equal((await app.inject({ method: 'GET', url: `/api/workspaces/${ws}/home`, headers: { authorization: `Bearer ${token}` } })).statusCode, 403)
  })

  describe('what waits for the reader', () => {
    it('a question, suggestions by page and a mention, each for who it is for, until it is dealt with', async () => {
      const draft = await page(ann, 'Draft', '## Plan\n\nold words')
      const rules = await page(ann, 'Rules', '## One\n\na\n\n## Two\n\nb')
      await settle()
      ok(await anns.tool('add_comment', { pageId: draft, body: 'Track one or two?', options: ['one', 'two'] }))
      for (const section of ['One', 'Two']) ok(await bobs.tool('patch_section', { pageId: rules, section, mode: 'append', markdown: 'more', suggest: true }))
      const block = (await good(web(bob, 'POST', `/pages/${draft}/comments`, { blockId: 'b1', body: 'Ann, what about this?', mentionUserIds: [ann.id] }))).comment
      await settle()

      const mine = (await home(ann)).needs
      assert.deepEqual(mine.map((n) => [n.kind, n.pageTitle]), [['question', 'Draft'], ['mention', 'Draft'], ['suggestions', 'Rules']])
      const [q, m, s] = mine
      assert.ok(q.kind === 'question' && q.text === 'Track one or two?' && q.client === 'Claude Code' && q.ofOther === null)
      assert.ok(m.kind === 'mention' && m.text === 'Ann, what about this?' && m.by === 'Bob' && m.threadId === block.threadId)
      assert.ok(s.kind === 'suggestions' && s.count === 2 && s.by.join() === 'Codex')
      // Bob was asked nothing and is not named; he may decide on the suggestions as well
      assert.deepEqual((await home(bob)).needs.map((n) => n.kind), ['suggestions'])

      // answered, read, decided on: gone
      const thread = q.kind === 'question' ? q.threadId : ''
      await good(web(ann, 'POST', `/pages/${draft}/comments`, { blockId: 'b1', threadId: thread, choice: 0, body: 'one' }))
      await good(web(ann, 'POST', `/threads/${block.threadId}/read`, {}))
      for (const x of (await good(web(ann, 'GET', `/pages/${rules}/suggestions`))).suggestions) await good(web(ann, 'POST', `/suggestions/${x.id}/reject`, {}))
      await settle()
      assert.deepEqual((await home(ann)).needs, [])
    })
    it('a mention in a closed thread does not wait any more', async () => {
      const id = await page(ann, 'Draft', 'x')
      const { threadId } = (await good(web(bob, 'POST', `/pages/${id}/comments`, { blockId: 'b1', body: 'Ann?', mentionUserIds: [ann.id] }))).comment
      await settle()
      assert.equal((await home(ann)).needs.length, 1)
      await db.execute(sql`UPDATE comments SET resolved = '1' WHERE id = ${threadId}`)
      assert.deepEqual((await home(ann)).needs, [])
    })
    it('suggestions only for who may decide on them, and nothing of a page that is limited, private or thrown away', async () => {
      const ids = await Promise.all(['Locked', 'Limited', 'Gone'].map((t) => page(ann, t, '## One\n\na')))
      await settle()
      for (const id of ids) ok(await anns.tool('patch_section', { pageId: id, section: 'One', mode: 'append', markdown: 'more', suggest: true }))
      for (const id of ids) await good(web(ann, 'POST', `/pages/${id}/comments`, { blockId: 'b1', body: 'Bob?', mentionUserIds: [bob.id] }))
      await settle()
      assert.equal((await home(bob)).needs.length, 6)
      await good(web(ann, 'PUT', `/pages/${ids[0]}/lock`, { locked: true }))
      await limit(ids[1])
      await good(web(ann, 'DELETE', `/pages/${ids[2]}`))
      const his = await home(bob)
      assert.deepEqual(his.needs.map((n) => [n.kind, n.pageTitle]), [['mention', 'Locked']])
      assert.doesNotMatch(JSON.stringify(his), /Limited|Gone/)
      assert.deepEqual((await home(ann)).needs.map((n) => n.pageTitle).sort(), ['Limited', 'Locked'])
    })
  })

  describe('what AIs are at work on', () => {
    it('goals with their tasks, and rows they claimed; what is blocked first; only what is written down', async () => {
      const b = await board()
      const goal = (await add(anns, b, [{ Title: 'Winners of the last years', Status: 'In progress' }]))[0]
      await add(anns, b, ['Done', 'Done', 'In progress', 'To do', 'To do'].map((Status, i) => ({ Title: `Part ${i}`, Status, 'Parent task': 'TASK-1' })))
      const stuck = (await add(bobs, b, [{ Title: 'Table of criteria', Status: 'Blocked' }]))[0]
      ok(await bobs.tool('add_comment', { pageId: stuck, body: 'Which year?', options: ['2025', '2026'] }))
      // tasks for anybody: nobody has one in hand until it is claimed
      const loose = await add(anns, b, [{ Title: 'Loose 1', Status: 'To do' }, { Title: 'Loose 2', Status: 'To do' }])
      await add(anns, b, [{ Title: 'Not begun', Status: 'To do' }])
      await add(anns, b, [{ Title: 'Closed', Status: 'Done' }])
      const plain = (await home(ann)).tasks
      assert.deepEqual(plain.map((x) => [x.id, x.title, x.client, x.person ?? null, x.done, x.tasks, x.blocked, x.asks]), [
        [stuck, 'Table of criteria', 'Codex', 'Bob', 0, 0, true, true],
        [goal, 'Winners of the last years', 'Claude Code', null, 2, 5, false, false],
      ])
      ok(await bobs.tool('claim_section', { pageId: loose[0] }))
      await db.execute(sql`UPDATE section_leases SET created_at = now() - interval '8 minutes' WHERE page_id = ${loose[0]}`)
      const now = await home(ann)
      const claimed = now.tasks.find((x) => x.id === loose[0])!
      assert.deepEqual([claimed.title, claimed.client, claimed.person, claimed.tasks], ['Loose 1', 'Codex', 'Bob', 0])
      assert.equal(Math.round((Date.now() - Date.parse(claimed.since)) / 60_000), 8)
      assert.deepEqual(now.boards, [b])
      // the time ran out: nobody has it in hand
      await db.execute(sql`UPDATE section_leases SET expires_at = now() - interval '1 minute' WHERE page_id = ${loose[0]}`)
      assert.ok(!(await home(ann)).tasks.some((x) => x.id === loose[0]))
    })
    it('at most fifty, what is blocked among them, and the number of all; each database is named before it is read', async () => {
      const b = await board()
      const rows = await add(anns, b, Array.from({ length: 60 }, (_, i) => ({ Title: `Row ${i}`, Status: i === 59 ? 'Blocked' : 'To do' })))
      ok(await anns.tool('claim_section', { pageId: rows[0] }))
      await db.execute(sql`
        INSERT INTO section_leases (page_id, anchor, block_id, workspace_id, user_id, connection, via, expires_at, created_at)
        SELECT p.id, l.anchor, l.block_id, l.workspace_id, l.user_id, l.connection, l.via, l.expires_at, l.created_at - interval '1 minute'
          FROM pages p, section_leases l WHERE l.page_id = ${rows[0]} AND p.parent_id = ${b} AND p.id <> l.page_id AND p.title LIKE 'Row %'`)
      const d = await home(ann)
      assert.deepEqual([d.tasks.length, d.taskCount, d.tasks[0].title, d.boards], [50, 60, 'Row 59', [b]])
      // a goal on another board
      const other = await board()
      await add(anns, other, [{ Title: 'Goal', Status: 'In progress' }])
      const opened: string[] = []
      const { readHome } = await import('./home')
      const all = await readHome(ws, ann as never, 'owner', (id) => opened.push(id))
      assert.deepEqual([...new Set(opened)].sort(), [b, other].sort())
      assert.deepEqual([all.boards, all.taskCount], [[b, other].sort(), 61])
      await db.execute(sql`DELETE FROM section_leases WHERE workspace_id = ${ws}`) // a person may hold 60 at once, everywhere together
    })
    it('blocked, answered, and answered with nobody there to go on: as in Team agents', async () => {
      const b = await board()
      await add(anns, b, [{ Title: 'Goal', Status: 'In progress' }])
      const parts = await add(anns, b, ['One', 'Two'].map((Title) => ({ Title, Status: 'Blocked', 'Parent task': 'TASK-1' })))
      // a row somebody claimed, outside of the goal
      const [lone] = await add(anns, b, [{ Title: 'Lone', Status: 'Blocked' }, { Title: 'Beside', Status: 'To do' }])
      ok(await anns.tool('claim_section', { pageId: lone }))
      const [still] = await add(bobs, b, [{ Title: 'Stuck since long', Status: 'Blocked' }])
      await db.execute(sql`UPDATE pages SET created_at = now() - interval '5 minutes' WHERE id = ${still}`)
      for (const id of [...parts, lone]) ok(await anns.tool('add_comment', { pageId: id, body: 'Which one?', options: ['a', 'b'] }))
      const answer = async (id: string) => {
        const q = (await good(web(ann, 'GET', `/threads?workspaceId=${ws}`))).questions.find((x: { pageId: string }) => x.pageId === id)
        await good(web(ann, 'POST', `/pages/${id}/comments`, { threadId: q.threadId, blockId: q.blockId, choice: 0, body: 'a' }))
      }
      const now = async (u = ann) => Object.fromEntries((await home(u)).tasks.map((x) => [x.title, [x.blocked && 'blocked', x.answered && 'answered', x.asks && 'asks'].filter(Boolean).join(' ')]))
      const stuck = { 'Stuck since long': 'blocked' }
      assert.deepEqual(await now(), { Goal: 'blocked asks', Lone: 'blocked asks', ...stuck })
      await answer(parts[0])
      await answer(lone)
      assert.deepEqual(await now(), { Goal: 'blocked asks', Lone: 'answered', ...stuck }, 'the other part of the goal still waits')
      await answer(parts[1])
      assert.deepEqual(await now(), { Goal: 'answered', Lone: 'answered', ...stuck })
      assert.deepEqual(await now(bob), await now())
      assert.equal((await home(ann)).tasks[0].id, still, 'what is blocked first, also when it is older')
      const [run] = (await good(web(ann, 'GET', `/workspaces/${ws}/team-agents`))).runs.filter((r: { title: string }) => r.title === 'Goal')
      assert.deepEqual([run.blocked, run.answered], [0, 2])
      // a part that is hidden counts for nobody who does not see it
      await good(web(ann, 'PATCH', `/pages/${parts[1]}/props`, { props: { status: 'todo' } }))
      await good(web(ann, 'PATCH', `/pages/${parts[1]}/props`, { props: { status: 'blocked' } }))
      assert.equal((await now(bob)).Goal, 'blocked', 'a person set it')
      await limit(parts[1])
      assert.deepEqual([(await now(bob)).Goal, (await now()).Goal], ['answered', 'blocked'])
      // the connection is gone: a person has to look again
      await db.execute(sql`UPDATE oauth_grants SET refresh_expires_at = now() - interval '1 minute' WHERE id = ${anns.grantId}`)
      assert.equal((await now(bob)).Goal, 'blocked')
    })
    it('a board or a task the reader may not see is not there, in the numbers neither', async () => {
      const b = await board()
      await add(anns, b, [{ Title: 'Goal', Status: 'In progress' }])
      const [secret] = await add(anns, b, [{ Title: 'Secret part', Status: 'Blocked', 'Parent task': 'TASK-1' }, { Title: 'Open part', Status: 'In progress', 'Parent task': 'TASK-1' }])
      const [lone] = await add(anns, b, [{ Title: 'Lone secret', Status: 'To do' }, { Title: 'Beside', Status: 'To do' }])
      ok(await anns.tool('claim_section', { pageId: lone }))
      assert.deepEqual((await home(bob)).tasks.map((x) => [x.title, x.tasks, x.blocked]), [['Goal', 2, true], ['Lone secret', 0, false]])
      await limit(secret)
      await limit(lone)
      const his = await home(bob)
      assert.deepEqual(his.tasks.map((x) => [x.title, x.tasks, x.blocked]), [['Goal', 1, false]])
      assert.doesNotMatch(JSON.stringify(his), /ecret/)
      await limit(b)
      const none = await home(bob)
      assert.deepEqual([none.tasks, none.boards], [[], []])
      assert.doesNotMatch(JSON.stringify(none), new RegExp(`Goal|${b}`))
    })
  })

  describe('pages edited last', () => {
    it('the first line that is not the title, and who edited: me, a person, an AI', async () => {
      const a = await page(ann, 'Ideas', '# Ideas\n\nA coach for traps\n\nmore')
      const b = await page(bob, 'Rules', `${'long '.repeat(60)}`)
      const c = await page(ann, 'Empty')
      await settle()
      ok(await anns.tool('update_page', { pageId: a, markdown: 'added', mode: 'append' }))
      await settle()
      await inOrder(c, b, a)
      assert.deepEqual((await home(ann)).recent.map((r) => [r.id, r.key === r.id, r.by]), [
        [a, true, { kind: 'ai', name: 'Claude Code' }],
        [b, true, { kind: 'person', name: 'Bob' }],
        [c, true, { kind: 'me' }],
      ])
      const lines = (await home(ann)).recent.map((r) => r.line)
      assert.equal(lines[0], 'A coach for traps')
      assert.ok(lines[1]!.startsWith('long long') && lines[1]!.length <= 140 && lines[1]!.endsWith('…'))
      assert.equal(lines[2], null)
      const { firstLine } = await import('./home')
      assert.equal(firstLine('\n 📅 2027-01-07 \nSend it 📅 2027-01-07\nmore', 'To do'), 'Send it')
    })
    it('rows of one database that follow each other are one entry, with the database itself', async () => {
      const b = await board()
      const rows = await add(anns, b, Array.from({ length: 7 }, (_, i) => ({ Title: `Row ${i}`, Status: 'To do' })))
      const doc = await page(ann, 'Doc', 'x')
      await inOrder(doc, rows[0], rows[1], b, rows[2], rows[3], rows[4], rows[5], rows[6])
      assert.deepEqual((await home(ann)).recent.slice(0, 2).map((r) => [r.key, r.id]), [[b, rows[6]], [doc, doc]])
      await inOrder(rows[0], doc, rows[1], rows[2])
      assert.deepEqual((await home(ann)).recent.slice(0, 3).map((r) => [r.key, r.id]), [[b, rows[2]], [doc, doc], [b, rows[0]]])
    })
    it('no line of a page that is private, limited or thrown away', async () => {
      const ids = [await page(ann, 'Private one', 'private words', { scope: 'private' }), await page(ann, 'Limited one', 'limited words'), await page(ann, 'Gone one', 'gone words'), await page(ann, 'Open one', 'open words')]
      await settle()
      await limit(ids[1])
      await good(web(ann, 'DELETE', `/pages/${ids[2]}`))
      const text = JSON.stringify((await home(bob)).recent)
      assert.match(text, /open words/)
      for (const [i, word] of ['private', 'limited', 'gone'].entries()) assert.ok(!text.includes(`${word} words`) && !text.includes(ids[i]), word)
      assert.match(JSON.stringify((await home(ann)).recent), /private words.*|limited words/)
    })
    it('a guest reads of what was shared, not who edited it, and of no work of AIs', async () => {
      const shared = await page(ann, 'Shared', 'shared words')
      const inside = await page(ann, 'Inside', 'inside words', { parentId: shared })
      const other = await page(ann, 'Other', 'other words')
      const b = await board()
      const [row, beside] = await add(anns, b, [{ Title: 'Given row', Status: 'In progress' }, { Title: 'Kept row', Status: 'In progress' }])
      ok(await anns.tool('claim_section', { pageId: row }))
      ok(await anns.tool('add_comment', { pageId: shared, body: 'Which one?', options: ['a', 'b'] }))
      for (const id of [shared, row]) await good(web(ann, 'PUT', `/pages/${id}/access`, { userId: gil.id, level: 'edit' }, more))
      await settle()
      const his = await home(gil)
      assert.deepEqual(new Set(his.recent.map((r) => r.id)), new Set([shared, inside, row]))
      assert.ok(his.recent.every((r) => r.key === r.id && !r.by), 'the database he does not see is not named')
      assert.deepEqual([his.needs, his.tasks, his.boards], [[], [], []])
      const text = JSON.stringify(his)
      for (const x of [other, b, beside, 'other words', 'Kept row', 'Claude', 'Ann']) assert.ok(!text.includes(x), x)
    })
  })
})
