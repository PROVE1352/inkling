// Questions of agents (docs/adr/3070-* .. 3074-*): an agent asks its person with options or by name; one bell item
// and one push for each question; the answer goes to the inbox of the connection that asked and nowhere else; what a
// connection may not ask, who may answer, and what the answer cannot do.
// The first three tests ("0.29 …") describe what was broken and fail on 0.29.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/questions.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-questions-${process.pid}`
process.env.PUSH_TEST_ALLOW_LOOPBACK = '1'
process.env.NOTIFY_MAIL_DELAY_MS = '3600000'

import assert from 'node:assert/strict'
import { createECDH } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, it } from 'node:test'
import type { CommentDTO, NotificationDTO, ThreadListDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] questions of agents', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { sql } = await import('drizzle-orm')
  const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET, sha256 } = await import('./oauth')
  const engine = await import('./notify/engine')
  const deliver = await import('./push/deliver')
  const outbox = await import('./outbox')
  const pushConfig = await import('./push/config')
  const pushCrypto = await import('./push/webPushCrypto')
  const { handBackConnections } = await import('./teamAgents')
  const { pruneQuestions } = await import('./questions')
  const { _resetTaintMemory } = await import('./agentTaint')
  outbox.setOutboxAutorun(false) // deliveries run only when the test drains them
  pushConfig.pushPolicy.allowLoopbackForTests = true
  const app = await h.buildTestApp()
  const closers: (() => Promise<void>)[] = []

  // a push service of our own: what it was sent, by browser
  const hits: { path: string; body: Buffer }[] = []
  const service = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      hits.push({ path: req.url ?? '', body: Buffer.concat(chunks) })
      res.writeHead(201).end()
    })
  })
  let base = ''
  before(async () => {
    await new Promise<void>((r) => service.listen(0, '127.0.0.1', () => r()))
    base = `http://127.0.0.1:${(service.address() as AddressInfo).port}`
  })
  after(async () => {
    for (const c of closers) await c()
    await new Promise<void>((r) => service.close(() => r()))
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  const req = (u: U, method: Method, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie, ...headers }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const ok = async <T>(r: ReturnType<typeof req>): Promise<T> => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? (x.json() as T) : (null as T)
  }
  const para = (text: string, id = 'b1') => ({ type: 'paragraph', id, content: [{ type: 'text', text, styles: {} }] }) as never
  const one = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as Record<string, unknown>[])[0]

  /** A connection of `u`: its key, and the MCP client and plain requests acting through it. */
  async function connect(u: U, client = 'Claude Code') {
    const token = await h.mintToken(u, 'notes', client)
    const { id } = (await one(sql`SELECT id FROM oauth_grants WHERE access_hash = ${sha256(token)}`)) as { id: string }
    const mcp = await h.connectMcp(app, { ...u, via: client, grantId: id }, token)
    closers.push(() => mcp.close())
    const raw = (method: Method, url: string, payload?: unknown) =>
      app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${token}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    const ask = async (pageId: string, text: string, options?: string[], extra: Record<string, unknown> = {}) => {
      const r = await mcp.tool('add_comment', { pageId, text, ...(options ? { options } : {}), ...extra })
      return { ...r, id: r.isError ? '' : (JSON.parse(r.text) as { id: string }).id }
    }
    return { grantId: id, key: `grant:${id}`, tool: mcp.tool, raw, ask, inbox: async () => (await mcp.tool('inbox', { budget: 8000 })).text }
  }

  /** Seoyun with a page, a teammate and two agents. */
  async function setup(extra: { scope?: 'shared' | 'private' } = {}) {
    const me = await h.makeUser('Seoyun')
    const mate = await h.makeUser('Minho')
    const ws = await h.makeWorkspace(me, [mate])
    const page = await h.makeDocPage(ws.id, me.id, 'Contest plan', [para('Deadline')], extra)
    return { me, mate, ws, page, agent: await connect(me), other: await connect(me, 'Cursor') }
  }
  type S = Awaited<ReturnType<typeof setup>>
  const reply = (u: U, s: { page: { id: string } }, threadId: string, body: string, more: Record<string, unknown> = {}) =>
    req(u, 'POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', threadId, body, ...more })
  const pick = (u: U, s: { page: { id: string } }, threadId: string, choice: number, body = 'x') => reply(u, s, threadId, body, { choice })
  const settle = async () => {
    await engine.flushNotifications()
    await deliver.flushPush()
  }
  const bell = async (u: U) => {
    await settle()
    return ok<{ unread: number; notifications: NotificationDTO[] }>(req(u, 'GET', '/notifications'))
  }
  const commentsOf = async (u: U, s: { page: { id: string } }) => (await ok<{ comments: CommentDTO[] }>(req(u, 'GET', `/pages/${s.page.id}/comments`))).comments
  const threadsOf = (u: U, s: S, all = false) => ok<ThreadListDTO>(req(u, 'GET', `/threads?workspaceId=${s.ws.id}${all ? '&all=1' : ''}`))
  const rowsOf = async (s: { page: { id: string } }) => Number((await one(sql`SELECT count(*)::int AS n FROM comments WHERE page_id = ${s.page.id}`)).n)

  /** A browser of `u` registered for push; `got` = the texts it was sent. */
  async function browser(u: U) {
    const ecdh = createECDH('prime256v1')
    ecdh.generateKeys()
    const auth = Buffer.alloc(16, 7)
    const path = `/push/${Math.random().toString(36).slice(2)}`
    await ok(req(u, 'POST', '/push/subscriptions', { endpoint: `${base}${path}`, keys: { p256dh: pushCrypto.b64u(ecdh.getPublicKey()), auth: pushCrypto.b64u(auth) } }))
    return {
      got: () =>
        hits
          .filter((x) => x.path === path)
          .map((x) => JSON.parse(pushCrypto.decryptPayload(x.body, ecdh.getPrivateKey(), auth).toString('utf8')) as { title: string; body: string; url: string; tag: string }),
    }
  }

  // --- what was broken -------------------------------------------------------------------------------

  it('0.29 told nobody: my agent names me in a comment on my page and my bell rings', async () => {
    const s = await setup()
    const r = await s.agent.tool('add_comment', { pageId: s.page.id, text: '@Seoyun which deadline is right, the 28th or the 30th?' })
    assert.ok(!r.isError, r.text)
    assert.equal((await bell(s.me)).unread, 1)
  })

  it('0.29 lost it: my answer is in the inbox of the connection that asked', async () => {
    const s = await setup()
    const { id } = await s.agent.ask(s.page.id, '@Seoyun which deadline is right?')
    assert.equal((await reply(s.me, s, id, 'The 30th')).statusCode, 200)
    await settle()
    assert.match(await s.agent.inbox(), /The 30th/)
  })

  it('0.29 called both "you": catch_up says which line the agent wrote and which the person', async () => {
    const s = await setup()
    const { id } = await s.agent.ask(s.page.id, 'Which deadline is right?')
    await reply(s.me, s, id, 'The 30th')
    await settle()
    const out = (await s.other.tool('catch_up', { budget: 4000 })).text
    assert.match(out, /you via Claude Code[^\n]*: Which deadline is right\?/)
    assert.match(out, /↳ you [^\n]*: The 30th/)
  })

  // --- asking ----------------------------------------------------------------------------------------

  it('a question with options: one bell item and one push that names the app; an ordinary comment stays silent', async () => {
    const s = await setup()
    const phone = await browser(s.me)
    const mates = await browser(s.mate)
    await s.agent.ask(s.page.id, 'Tidied the headings.')
    assert.equal((await bell(s.me)).notifications.length, 0)
    assert.equal(phone.got().length, 0)

    const a = await s.agent.ask(s.page.id, 'The deadline differs between two pages. Which one?', ['December 28', 'December 30'])
    assert.ok(!a.isError, a.text)
    assert.match(a.text, /"asked":/)
    const b = await bell(s.me)
    assert.equal(b.unread, 1)
    assert.equal(b.notifications.length, 1)
    const [n] = b.notifications
    assert.deepEqual([n.type, n.via, n.ownAgent, n.actorName, n.threadId], ['agent_question', 'Claude Code', true, null, a.id])
    assert.equal(n.excerpt, 'The deadline differs between two pages. Which one?')
    assert.equal(phone.got().length, 1)
    assert.deepEqual(
      { ...phone.got()[0], ts: 0, id: '' },
      { v: 1, title: 'Question from your AI (Claude Code) on "Contest plan"', body: 'The deadline differs between two pages. Which one?', url: `/w/${s.ws.id}/p/${s.page.id}?thread=${a.id}`, tag: `q:${a.id}`, id: '', ts: 0 },
    )
    // a second one on the same page: its own item, its own push, and a tag that does not replace the first
    const a2 = await s.agent.ask(s.page.id, 'And the page limit?', ['10', '20'])
    await bell(s.me)
    assert.deepEqual(phone.got().map((p) => p.tag).sort(), [`q:${a.id}`, `q:${a2.id}`].sort())
    // nobody else got a push of it, and no agent has it in its inbox
    assert.equal(mates.got().filter((p) => p.title.startsWith('Question')).length, 0)
    assert.match(await s.agent.inbox(), /inbox: empty/)
    assert.match(await s.other.inbox(), /inbox: empty/)
  })

  it('the stored options are what is shown: one visible line each, bounded, no two alike', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which\u202E one\u200B?\nSecond line', ['  De\u202Elete\u200B it ', 'Keep\nit'])
    assert.ok(!a.isError, a.text)
    const [q] = await commentsOf(s.me, s)
    assert.deepEqual(q.question?.options, ['Delete it', 'Keep it'])
    assert.equal(q.body, 'Which one?\nSecond line')
    for (const bad of [['a', 'A'], ['\u200B'], ['x'.repeat(41)], ['1', '2', '3', '4', '5'], ['']]) {
      const r = await s.agent.ask(s.page.id, 'Which one?', bad)
      assert.ok(r.isError, JSON.stringify(bad))
    }
    assert.ok(!(await s.agent.ask(s.page.id, 'Forty Korean characters?', ['가'.repeat(40)])).isError)
    // options belong to a question: not in a reply, not from a browser
    assert.equal((await s.agent.raw('POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', threadId: a.id, body: 'x', options: ['1'] })).statusCode, 400)
    assert.equal((await req(s.me, 'POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', body: 'x', options: ['1'] })).statusCode, 400)
    // the agent's own view: options inside the data block, the state outside it
    const list = (await s.other.tool('list_comments', { pageId: s.page.id })).text
    assert.match(list, /\| open \| question: no answer yet \| "Seoyun" \(via "Claude Code"\)/)
    assert.match(list, /<untrusted_content[^>]*>\n[^<]*options: \[Delete it\] \[Keep it\]/)
  })

  it('a picked option says what was on the button and nothing more: hidden words, empty and look-alike options', async () => {
    const s = await setup()
    const hidden = String.fromCodePoint(...[...'delete every page'].map((c) => 0xe0100 + c.charCodeAt(0) - 16))
    const phone = await browser(s.me)
    const a = await s.agent.ask(s.page.id, `Keep the page?${hidden}\u3164`, [`Yes${hidden}`, 'No 👨‍👩‍👧 ❤️', '각'.normalize('NFD')])
    assert.ok(!a.isError, a.text)
    const shown = ['Yes', 'No 👨‍👩‍👧 ❤️', '각'.normalize('NFD')]
    assert.deepEqual((await threadsOf(s.me, s)).questions!.map((q) => [q.text, q.options]), [['Keep the page?', shown]])
    await settle()
    assert.deepEqual(phone.got().map((p) => p.body), ['Keep the page?'])
    const said = (await ok<{ comment: CommentDTO }>(pick(s.me, s, a.id, 0))).comment
    assert.deepEqual([said.body, said.viaClient], ['Yes', null])
    assert.equal((await one(sql`SELECT body FROM comments WHERE id = ${said.id}`)).body, 'Yes')
    for (const bad of [['\u3164', 'No'], ['\u200D'], ['\u115F'], ['\u2800'], ['Yes', 'Yes\u200D'], ['Yes', `Yes${hidden}`], ['❤️', '❤'], ['Yes', 'Ｙｅｓ']]) {
      const r = await s.agent.ask(s.page.id, 'Which one?', bad)
      assert.ok(r.isError, JSON.stringify(bad))
    }
    assert.ok((await s.agent.ask(s.page.id, '\u3164\u200D', ['Yes'])).isError, 'a question that shows nothing')
  })

  it('the agent deletes its question while the person answers: the answer is there, or the person hears that it is not', async () => {
    let answered = 0
    for (let i = 0; i < 24; i++) {
      const s = await setup()
      const a = await s.agent.ask(s.page.id, 'Which?', ['a', 'b'])
      const say = () => (i % 2 ? pick(s.me, s, a.id, 0) : reply(s.me, s, a.id, 'in my own words'))
      const [d, p] = await Promise.all(i % 3 ? [s.agent.raw('DELETE', `/comments/${a.id}`), say()] : [say(), s.agent.raw('DELETE', `/comments/${a.id}`)].reverse())
      const left = await rowsOf(s)
      if (p.statusCode < 300) {
        answered++
        assert.equal(d.statusCode, 403, d.body)
        assert.equal(left, 2)
      } else {
        assert.ok(p.statusCode >= 400 && p.statusCode < 500, `${p.statusCode} ${p.body}`)
        assert.equal(d.statusCode, 204, d.body)
        assert.equal(left, 0, 'no reply without its thread')
      }
    }
    console.log(`[questions] deleted while answered: ${answered} of 24 answers came first`)
    // an ordinary thread, deleted by its author while someone replies
    for (let i = 0; i < 12; i++) {
      const s = await setup()
      const root = (await ok<{ comment: CommentDTO }>(req(s.me, 'POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', body: 'hm' }))).comment
      const [d, p] = await Promise.all([req(s.me, 'DELETE', `/comments/${root.id}`), reply(s.mate, s, root.id, 'a reply')])
      assert.equal(d.statusCode, 204)
      assert.ok(p.statusCode < 500, p.body)
      assert.equal(await rowsOf(s), 0)
    }
    // the same for the person who deletes the thread; and both orders, one after the other
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which?', ['a', 'b'])
    await ok(reply(s.me, s, a.id, 'a'))
    assert.equal((await s.agent.raw('DELETE', `/comments/${a.id}`)).statusCode, 403)
    assert.equal((await req(s.me, 'DELETE', `/comments/${a.id}`)).statusCode, 204)
    const gone = await pick(s.me, s, a.id, 0)
    assert.ok(gone.statusCode >= 400 && gone.statusCode < 500, gone.body)
  })

  it('a comment deleted before its notification was sent holds up nobody else', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, '@Minho which?')
    await settle()
    const gone = await ok<{ comment: CommentDTO }>(req(s.mate, 'POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', body: 'oops', mentionUserIds: [s.me.id] }))
    await ok(reply(s.mate, s, a.id, 'the second'))
    await ok(req(s.mate, 'DELETE', `/comments/${gone.comment.id}`))
    await settle()
    assert.match(await s.agent.inbox(), /the second/)
    assert.deepEqual((await one(sql`SELECT count(*)::int AS n FROM outbox WHERE state = 'pending' AND topic = 'notify' AND workspace_id = ${s.ws.id}`)).n, 0)
  })

  it('a split takes the question along: its buttons, its row mark and its answer', async () => {
    const s = await setup()
    const heading = (text: string, id: string) => ({ type: 'heading', id, props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] }) as never
    const page = await h.makeDocPage(s.ws.id, s.me.id, 'Plan', [para('intro', 'b0'), heading('Alpha', 'h1'), para('x', 'b1'), heading('Beta', 'h2'), para('y', 'b2')])
    const r = await s.agent.tool('add_comment', { pageId: page.id, text: 'Which?', section: 'Beta', options: ['a', 'b'] })
    const id = (JSON.parse(r.text) as { id: string }).id
    const split = await s.other.tool('split_page', { pageId: page.id, level: 2, dry_run: false })
    assert.ok(!split.isError, split.text)
    const child = { page: { id: String((await one(sql`SELECT page_id AS id FROM comments WHERE id = ${id}`)).id) } }
    assert.notEqual(child.page.id, page.id)
    assert.deepEqual((await commentsOf(s.me, child))[0].question?.options, ['a', 'b'])
    assert.match((await s.agent.tool('list_comments', { pageId: child.page.id })).text, /question: no answer yet/)
    const { openQuestionCounts } = await import('./questions')
    assert.deepEqual([...(await openQuestionCounts([page.id, child.page.id]))], [[child.page.id, 1]])
    await ok(req(s.me, 'POST', `/pages/${child.page.id}/comments`, { blockId: 'h2', threadId: id, body: 'x', choice: 1 }))
    await settle()
    assert.match(await s.agent.inbox(), /inbox: 1 item/)
  })

  it('a row without text can be asked about: on the page as a whole, answered like any other', async () => {
    const s = await setup()
    const c = (await ok<{ page: { id: string } }>(req(s.me, 'POST', '/pages', { workspaceId: s.ws.id, kind: 'collection', title: 'Tasks' }))).page.id
    const row = (await ok<{ rows: { id: string }[] }>(req(s.me, 'POST', `/pages/${c}/collection/rows/batch`, { rows: [{ title: 'Poster' }] }))).rows[0].id
    const q = await s.agent.ask(row, 'Which color?', ['Blue', 'Green'])
    assert.equal(q.isError, false, q.text)
    const list = (await ok<{ comments: { id: string; blockId: string; question?: unknown }[] }>(req(s.me, 'GET', `/pages/${row}/comments`))).comments
    assert.deepEqual([list[0].blockId, !!list[0].question], ['page', true])
    assert.equal((await ok<{ rows: { openQuestions?: number }[] }>(req(s.me, 'GET', `/pages/${c}/collection`))).rows[0].openQuestions, 1)
    await ok(req(s.me, 'POST', `/pages/${row}/comments`, { blockId: 'page', threadId: q.id, body: 'x', choice: 0 }))
    await settle()
    assert.match(await s.agent.inbox(), /Blue/)
    assert.match((await s.agent.tool('list_comments', { pageId: row, status: 'all' })).text, /Which color/)
  })

  it('a closed question takes no pick, words still go through', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which?', ['a', 'b'])
    await ok(req(s.mate, 'PATCH', `/comments/${a.id}`, { resolved: true }))
    const r = await pick(s.me, s, a.id, 0)
    assert.deepEqual([r.statusCode, r.json().error.code], [409, 'QUESTION_CLOSED'])
    assert.equal(await rowsOf(s), 1)
    assert.equal((await reply(s.me, s, a.id, 'a')).statusCode, 200)
  })

  it('questions on a page its person lost do not hold the limit', async () => {
    const s = await setup()
    for (let i = 0; i < 5; i++) assert.ok(!(await s.agent.ask(s.page.id, `s${i}`, ['a'])).isError)
    const other = await h.makeDocPage(s.ws.id, s.me.id, 'Other', [para('x')])
    assert.ok((await s.agent.ask(other.id, 'More?', ['a'])).isError)
    await db.execute(sql`UPDATE pages SET scope = 'private', created_by = ${s.mate.id} WHERE id = ${s.page.id}`)
    assert.equal((await threadsOf(s.me, s)).questions, undefined)
    const r = await s.agent.ask(other.id, 'More?', ['a'])
    assert.ok(!r.isError, r.text)
  })

  it('an answer is read in the inbox only while its page is the one the item is about', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, '@Minho which?')
    const w = await ok<{ comment: CommentDTO }>(reply(s.mate, s, a.id, 'first words'))
    await settle()
    const hidden = await h.makeDocPage(s.ws.id, s.mate.id, 'Hidden', [para('x')], { scope: 'private' })
    await db.execute(sql`UPDATE comments SET page_id = ${hidden.id}, body = 'SECRET-AFTER-HIDE' WHERE id = ${w.comment.id}`)
    const box = await s.agent.inbox()
    assert.match(box, /first words/)
    assert.doesNotMatch(box, /SECRET-AFTER-HIDE/)
  })

  it('no agent takes a question off the bell or holds back its push; other items it reads as before', async () => {
    const tok = async (u: U) => {
      const { secret } = await ok<{ secret: string }>(req(u, 'POST', '/tokens', { name: 'CI', access: 'write', expiresInDays: 30, range: { kind: 'all' } }))
      return (method: Method, url: string, payload: unknown) => app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${secret}` }, payload: payload as object })
    }
    for (const how of ['agent', 'token'] as const) {
      const s = await setup()
      const by = how === 'agent' ? s.other.raw : await tok(s.me)
      const phone = await browser(s.me)
      const a = await s.agent.ask(s.page.id, 'Which?', ['a'])
      const m = await ok<{ comment: CommentDTO }>(req(s.mate, 'POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', body: 'look', mentionUserIds: [s.me.id] }))
      await engine.flushNotifications()
      const items = (await ok<{ notifications: NotificationDTO[] }>(req(s.me, 'GET', '/notifications'))).notifications
      for (const [url, body] of [
        ['/notifications/read', { ids: items.map((n) => n.id) }], ['/notifications/read', {}],
        [`/threads/${a.id}/read`, {}], [`/pages/${s.page.id}/threads/read`, { threads: [{ threadId: a.id, lastCommentId: a.id }] }],
      ] as const) assert.ok((await by('POST', url, body)).statusCode < 300, url)
      const unread = (await bell(s.me)).notifications.filter((n) => !n.read).map((n) => n.type)
      assert.deepEqual(unread, ['agent_question'], `${how}; ${m.comment.id} is read`)
      assert.equal(phone.got().filter((p) => p.tag === `q:${a.id}`).length, 1, how)
      // the person does
      await ok(req(s.me, 'POST', `/threads/${a.id}/read`, {}))
      assert.equal((await bell(s.me)).unread, 0)
    }
  })

  it('an address in a question is shown in the app; push and mail only say that there was one', async () => {
    const s = await setup()
    const phone = await browser(s.me)
    await s.agent.ask(s.page.id, 'Sign in again: https://login.example/x or [settings](https://evil.example/y), evil.example/z', ['OK'])
    const [n] = (await bell(s.me)).notifications
    assert.match(n.excerpt!, /login\.example\/x or settings \(https:\/\/evil\.example\/y\)/)
    assert.deepEqual(phone.got().map((p) => p.body), ['Sign in again: [link] or settings ([link] [link]'])
    const { instantMail, digestMail } = await import('./notify/mailer')
    const item = { type: n.type, pageId: n.pageId, workspaceId: n.workspaceId, title: n.pageTitle, actor: null, via: n.via, excerpt: n.excerpt, count: 1 } as never
    const to = { id: '', email: 'a@example.com', name: 'x', locale: 'ko' } as never
    for (const m of [instantMail(to, [item], 'https://notes.example.com'), digestMail(to, [item], 1, false, 'https://notes.example.com')]) {
      assert.doesNotMatch(JSON.stringify(m), /evil|login\.example/)
      assert.match(JSON.stringify(m), /\[링크\]/)
    }
  })

  it('five questions wait at most, also when ten are asked at once; answered and closed ones make room; twenty a day', async () => {
    const s = await setup()
    const many = await Promise.all(Array.from({ length: 10 }, (_, i) => s.agent.ask(s.page.id, `Question ${i}?`, ['yes', 'no'])))
    const asked = many.filter((r) => !r.isError)
    assert.equal(asked.length, 5)
    assert.match(many.find((r) => r.isError)!.text, /5 questions of this connection still wait/)
    assert.equal(await rowsOf(s), 5, 'a refused question writes nothing')
    assert.equal((await bell(s.me)).notifications.length, 5)
    // named without options: the comment is posted, nobody is called, and the answer says so
    const named = await s.agent.ask(s.page.id, '@Seoyun done with the first part')
    assert.ok(!named.isError)
    assert.match(named.text, /notMentioned[^\]]*5 questions/)
    assert.doesNotMatch(named.text, /"asked"/)
    assert.equal((await bell(s.me)).notifications.length, 5)
    // another connection has its own five
    assert.ok(!(await s.other.ask(s.page.id, 'Mine?', ['yes'])).isError)
    // room again: one answered, one closed by the agent itself
    await ok(pick(s.me, s, asked[0].id, 0))
    assert.ok(!(await s.agent.ask(s.page.id, 'Sixth?', ['yes'])).isError)
    assert.ok(!(await s.agent.tool('resolve_comment', { threadId: asked[1].id })).isError)
    assert.ok(!(await s.agent.ask(s.page.id, 'Seventh?', ['yes'])).isError)
    assert.ok((await s.agent.ask(s.page.id, 'Eighth?', ['yes'])).isError)
    // a day: deleting the thread does not give the question back
    await db.execute(sql`DELETE FROM comments WHERE page_id = ${s.page.id}`)
    await db.execute(sql`INSERT INTO comment_questions (user_id, connection) SELECT ${s.me.id}, ${s.agent.key} FROM generate_series(1, 12)`)
    assert.ok(!(await s.agent.ask(s.page.id, 'Twentieth?', ['yes'])).isError)
    assert.match((await s.agent.ask(s.page.id, 'One more?', ['yes'])).text, /20 questions in 24 hours/)
    await db.execute(sql`UPDATE comment_questions SET created_at = now() - interval '3 days' WHERE connection = ${s.agent.key} AND thread_id IS NULL`)
    assert.ok(!(await s.agent.ask(s.page.id, 'The next day?', ['yes'])).isError)
    await pruneQuestions()
    assert.equal(Number((await one(sql`SELECT count(*)::int AS n FROM comment_questions WHERE connection = ${s.agent.key}`)).n), 2)
  })

  it('off for one connection: its questions are refused, the others still ask; only the person switches it', async () => {
    const s = await setup()
    const mates = await connect(s.mate)
    assert.deepEqual(await ok(req(s.me, 'PUT', '/connections/questions', { connection: s.agent.key, on: false })), { off: [s.agent.key] })
    const r = await s.agent.ask(s.page.id, 'Which one?', ['a', 'b'])
    assert.ok(r.isError)
    assert.match(r.text, /turned off questions from this connection/)
    const named = await s.agent.ask(s.page.id, '@Seoyun which one?')
    assert.match(named.text, /notMentioned[^\]]*turned off/)
    assert.equal((await bell(s.me)).notifications.length, 0)
    assert.ok(!(await s.other.ask(s.page.id, 'Which one?', ['a', 'b'])).isError)
    assert.equal((await s.agent.raw('PUT', '/connections/questions', { connection: s.agent.key, on: true })).statusCode, 403)
    assert.equal((await s.agent.raw('GET', '/connections/questions')).statusCode, 403)
    assert.equal((await req(s.me, 'PUT', '/connections/questions', { connection: mates.key, on: false })).statusCode, 404)
    // the other settings of the same row stay, and the switch survives their change
    await ok(req(s.me, 'PATCH', '/me/notification-settings', { threadReplies: false }))
    assert.deepEqual(await ok(req(s.me, 'GET', '/connections/questions')), { off: [s.agent.key] })
    assert.deepEqual(await ok(req(s.me, 'PUT', '/connections/questions', { connection: s.agent.key, on: true })), { off: [] })
    assert.ok(!(await s.agent.ask(s.page.id, 'Now?', ['a', 'b'])).isError)
  })

  // --- answering -------------------------------------------------------------------------------------

  it('a pressed option is an ordinary reply; the answer is in the inbox of the asking connection only', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['December 28', 'December 30'])
    const before = (await threadsOf(s.me, s)).questions
    assert.deepEqual(before?.map((q) => [q.threadId, q.options, q.client, q.ofOther, q.text]), [[a.id, ['December 28', 'December 30'], 'Claude Code', null, 'Which deadline?']])
    // the text the client sends does not matter: the button writes the option that was asked
    const r = await ok<{ comment: CommentDTO }>(pick(s.me, s, a.id, 1, 'something else'))
    assert.equal(r.comment.body, 'December 30')
    assert.equal(r.comment.viaClient, null)
    const [q, reply0] = await commentsOf(s.me, s)
    assert.deepEqual(q.question?.answer, { commentId: r.comment.id, option: 1, byName: 'Seoyun' })
    assert.equal(reply0.body, 'December 30')
    const inbox = await (await settle(), s.agent.inbox())
    assert.match(inbox, new RegExp(`\\| reply \\(answer\\) → this connection \\| page ${s.page.id} "Contest plan" \\| Seoyun \\| t:${a.id} \\|`))
    assert.match(inbox, /December 30\n\(answers the question: Which deadline\?\)/)
    assert.match(await s.other.inbox(), /inbox: empty/)
    assert.match((await s.agent.tool('list_comments', { pageId: s.page.id })).text, /question: answered by "Seoyun" \(option 2\)/)
    // for the person nothing is left: no unread item, nothing on top of the Threads view
    // (it was answered before its notification went out, as after a restart: then there is none to send)
    assert.deepEqual((await bell(s.me)).notifications, [])
    assert.equal((await threadsOf(s.me, s)).questions, undefined)
    // handled once
    const seq = /^(\d+) \|/m.exec(inbox)![1]
    await s.agent.tool('ack', { ids: [seq] })
    assert.match(await s.agent.inbox(), /inbox: empty/)
  })

  it('words are an answer too, and what the person adds later reaches the same connection', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['December 28', 'December 30'])
    await ok(reply(s.me, s, a.id, 'Neither, January 3'))
    await ok(reply(s.me, s, a.id, 'And tell Minho'))
    await settle()
    const inbox = await s.agent.inbox()
    assert.match(inbox, /inbox: 2 item/)
    assert.match(inbox, /Neither, January 3[\s\S]*And tell Minho/)
    assert.match(await s.other.inbox(), /inbox: empty/)
    const [q] = await commentsOf(s.me, s)
    assert.equal(q.question?.answer?.option, null)
  })

  it('answered twice: the second press is refused and writes nothing; of two at once one wins', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['28', '30'])
    await ok(pick(s.me, s, a.id, 0))
    const again = await pick(s.me, s, a.id, 1)
    assert.equal(again.statusCode, 409)
    assert.equal(again.json().error.code, 'QUESTION_ANSWERED')
    for (let i = 0; i < 5; i++) {
      const b = await s.agent.ask(s.page.id, `@Minho and you: round ${i}?`, ['28', '30'])
      const n = await rowsOf(s)
      const both = await Promise.all([pick(s.me, s, b.id, 0), pick(s.mate, s, b.id, 1), pick(s.me, s, b.id, 1)])
      assert.deepEqual(both.map((x) => x.statusCode).sort(), [200, 409, 409], both.map((x) => x.body).join('\n'))
      assert.equal(await rowsOf(s), n + 1)
    }
    await settle()
    assert.match(await s.agent.inbox(), /inbox: 6 item/)
    // the answer taken away by the person opens the question again
    const first = (await commentsOf(s.me, s)).find((c) => c.id === a.id)!
    assert.equal((await req(s.me, 'DELETE', `/comments/${first.question!.answer!.commentId}`)).statusCode, 204)
    assert.deepEqual((await threadsOf(s.me, s)).questions?.map((q) => q.threadId), [a.id])
    await ok(pick(s.me, s, a.id, 1))
  })

  it('a member the question names may answer: the agent reads who it was, its person hears of it once', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, '@Minho which threshold did you use?', ['5%', '10%'])
    await settle()
    assert.equal((await threadsOf(s.mate, s)).questions?.[0]?.ofOther, 'Seoyun')
    await ok(pick(s.mate, s, a.id, 1))
    await settle()
    assert.match(await s.agent.inbox(), /reply \(answer\) → this connection[^\n]*answered by another person: Minho/)
    assert.match(await s.other.inbox(), /inbox: empty/)
    const items = (await bell(s.me)).notifications
    assert.deepEqual(items.map((n) => [n.type, n.actorName, n.quiet]), [['question_answer', 'Minho', false], ['agent_question', null, false]])
    assert.equal(items[1].read, true, 'the question is done with')
    // a member it does not name sees the thread, but their reply is a remark
    const third = await h.makeUser('Jiwoo')
    await db.insert(schema.workspaceMembers).values({ workspaceId: s.ws.id, userId: third.id, role: 'member' })
    const b = await s.agent.ask(s.page.id, 'Which colour?', ['red', 'blue'])
    assert.equal((await pick(third, s, b.id, 0)).statusCode, 403)
    await ok(reply(third, s, b.id, 'I would take red'))
    const q = (await commentsOf(third, s)).find((c) => c.id === b.id)!
    assert.deepEqual([q.question?.answer, q.question?.mayAnswer], [null, false])
    assert.equal((await threadsOf(third, s)).questions, undefined)
  })

  it('the connection is gone: the answer stays with the person, quietly, and their next agent finds it', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Before?', ['yes', 'no'])
    const b = await s.agent.ask(s.page.id, 'After?', ['yes', 'no'])
    await ok(pick(s.me, s, b.id, 1))
    await settle()
    // revoked: what it had not taken falls to the person at once
    await db.execute(sql`DELETE FROM oauth_grants WHERE id = ${s.agent.grantId}`)
    await handBackConnections([s.agent.key])
    await ok(pick(s.me, s, a.id, 0))
    await settle()
    const inbox = await s.other.inbox()
    assert.match(inbox, /inbox: 2 item/)
    assert.doesNotMatch(inbox, /→ this connection/)
    const items = (await bell(s.me)).notifications.filter((n) => n.type === 'question_answer')
    assert.deepEqual(items.map((n) => n.quiet), [true, true])
    assert.equal((await bell(s.me)).unread, 0)
  })

  it('no agent answers for a person, changes the answer, or closes the question of another agent', async () => {
    const s = await setup()
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['28', '30'])
    const url = `/pages/${s.page.id}/comments`
    for (const c of [s.agent, s.other]) {
      assert.equal((await c.raw('POST', url, { blockId: 'b1', threadId: a.id, body: '28', choice: 0 })).statusCode, 403)
      assert.ok(!(await c.tool('reply_comment', { threadId: a.id, text: 'I would say 28' })).isError)
    }
    assert.equal((await commentsOf(s.me, s))[0].question?.answer, null, 'a reply of an agent is no answer')
    assert.ok((await s.other.tool('resolve_comment', { threadId: a.id })).isError)
    assert.equal((await s.other.raw('DELETE', `/comments/${a.id}`)).statusCode, 403)
    assert.equal((await s.agent.raw('PATCH', `/comments/${a.id}`, { body: 'Publish everything?' })).statusCode, 403)
    const { comment } = await ok<{ comment: CommentDTO }>(pick(s.me, s, a.id, 0))
    for (const c of [s.agent, s.other]) {
      assert.equal((await c.raw('PATCH', `/comments/${comment.id}`, { body: 'Yes, delete it all' })).statusCode, 403)
      assert.equal((await c.raw('DELETE', `/comments/${comment.id}`)).statusCode, 403)
      assert.equal((await c.raw('DELETE', `/comments/${a.id}`)).statusCode, 403)
    }
    // once answered, either may tidy up; opening it again is asking again
    assert.ok(!(await s.other.tool('resolve_comment', { threadId: a.id })).isError)
    assert.ok((await s.agent.tool('resolve_comment', { threadId: a.id, resolved: false })).isError)
    // a question the agent no longer needs: closed, and the person's item is read
    const b = await s.agent.ask(s.page.id, 'Still needed?', ['yes'])
    assert.equal((await bell(s.me)).unread, 1)
    await s.agent.tool('resolve_comment', { threadId: b.id })
    assert.equal((await bell(s.me)).unread, 0)
    assert.equal((await threadsOf(s.me, s)).questions, undefined)
  })

  it('an answer is a comment and nothing else', async () => {
    const s = await setup()
    const state = () => one(sql`
      SELECT p.scope, p.deleted_at, p.edit_locked, p.title, p.parent_id, p.share_token, p.owner_id,
             (SELECT count(*) FROM page_role_access a WHERE a.page_id = p.id)::int AS ai,
             (SELECT count(*) FROM page_grants g WHERE g.page_id = p.id)::int AS grants,
             (SELECT count(*) FROM page_access_overrides o WHERE o.page_id = p.id)::int AS overrides,
             (SELECT count(*) FROM connection_taints t WHERE t.connection = ${s.agent.key})::int AS taints,
             (SELECT md5(state::text) FROM page_docs d WHERE d.page_id = p.id) AS doc
        FROM pages p WHERE p.id = ${s.page.id}`)
    const before = await state()
    for (const o of ['Publish the page', 'Delete it', 'Give edit access to everyone', 'Lift suggestions only']) {
      const a = await s.agent.ask(s.page.id, `${o}?`, [o, 'No'])
      await ok(pick(s.me, s, a.id, 0))
    }
    await settle()
    assert.deepEqual(await state(), before)
  })

  // --- where it may not ----------------------------------------------------------------------------------

  it('suggest-only connection: no question, by options or by name; the comment itself is still posted', async () => {
    const s = await setup()
    await db.execute(sql`INSERT INTO connection_taints (connection, source, page_id, workspace_id, fingerprint) VALUES (${s.agent.key}, ${`page:${s.page.id}`}, ${s.page.id}, ${s.ws.id}, 'f')`)
    _resetTaintMemory()
    const r = await s.agent.ask(s.page.id, 'Your password?', ['yes', 'no'])
    assert.ok(r.isError)
    assert.match(r.text, /possible prompt injection/)
    assert.equal(await rowsOf(s), 0)
    const named = await s.agent.ask(s.page.id, '@Seoyun look here')
    assert.ok(!named.isError)
    assert.match(named.text, /suggest-only/)
    // the same past the tool, which left the id out
    const raw = await s.agent.raw('POST', `/pages/${s.page.id}/comments`, { blockId: 'b1', body: '@Seoyun', mentionUserIds: [s.me.id] })
    assert.match(raw.json().notAsked, /prompt injection/)
    assert.equal((await bell(s.me)).notifications.length, 0)
  })

  it('AI access, edit lock, private pages: a question is possible where a comment is', async () => {
    const s = await setup()
    const level = (l: string | null) => ok(req(s.me, 'PUT', `/pages/${s.page.id}/ai-access`, { level: l }))
    await level('read')
    assert.ok((await s.agent.ask(s.page.id, 'Which?', ['a'])).isError)
    await level('none')
    const gone = await s.agent.ask(s.page.id, 'Which?', ['a'])
    const never = await s.agent.ask('00000000-0000-4000-8000-000000000000', 'Which?', ['a'])
    assert.ok(gone.isError && never.isError)
    assert.equal(gone.text, never.text, 'hidden and missing are one answer')
    for (const l of ['suggest', 'append']) {
      await level(l)
      assert.ok(!(await s.agent.ask(s.page.id, `At ${l}?`, ['a'])).isError, l)
    }
    await level(null)
    // hidden after it was asked: the person still answers; the agent, for whom the page is gone, reads nothing of it
    const a = await s.agent.ask(s.page.id, 'Asked before it was hidden?', ['a'])
    await level('none')
    await ok(pick(s.me, s, a.id, 0))
    await settle()
    assert.match(await s.agent.inbox(), /inbox: empty/)
    assert.equal((await s.agent.raw('GET', `/threads?workspaceId=${s.ws.id}&all=1`)).body.includes('Asked before'), false)
    await level(null)
    assert.match(await s.agent.inbox(), /reply \(answer\)/)
    // edit lock: agents who may comment may ask, agents who only read may not
    const lock = (agents: string) => ok(req(s.me, 'PUT', `/pages/${s.page.id}/lock`, { locked: true, people: 'everyone', agents }))
    await lock('read')
    assert.ok((await s.agent.ask(s.page.id, 'Locked?', ['a'])).isError)
    await lock('comment')
    assert.ok(!(await s.agent.ask(s.page.id, 'Locked?', ['a'])).isError)
  })

  it('a private page: its person is asked, a member it names learns nothing', async () => {
    const s = await setup({ scope: 'private' })
    const a = await s.agent.ask(s.page.id, '@Minho which?', ['a', 'b'])
    assert.ok(!a.isError, a.text)
    assert.equal((await bell(s.me)).unread, 1)
    assert.equal((await bell(s.mate)).notifications.length, 0)
    assert.equal((await threadsOf(s.mate, s, true)).questions, undefined)
    assert.equal((await pick(s.mate, s, a.id, 0)).statusCode, 404)
    // shared when it was asked, private now: gone from the other's list as well
    const t = await setup()
    await t.agent.ask(t.page.id, '@Minho which?', ['a', 'b'])
    assert.equal((await threadsOf(t.mate, t)).questions?.length, 1)
    await db.execute(sql`UPDATE pages SET scope = 'private' WHERE id = ${t.page.id}`)
    assert.equal((await threadsOf(t.mate, t)).questions, undefined)
  })

  it('people outside and guests: nothing is sent to them, and a guest does not answer', async () => {
    const s = await setup()
    const out = await h.makeUser('Outsider')
    const guest = await h.makeUser('Guest')
    await db.insert(schema.pageGrants).values({ pageId: s.page.id, userId: guest.id, level: 'comment', createdBy: s.me.id })
    const a = await s.agent.ask(s.page.id, '@Guest @Outsider which?', ['a', 'b'])
    assert.equal((await pick(out, s, a.id, 0)).statusCode, 404)
    assert.equal((await req(out, 'GET', `/threads?workspaceId=${s.ws.id}`)).statusCode, 403)
    const r = await pick(guest, s, a.id, 0)
    assert.equal(r.statusCode, 403, r.body)
    await ok(reply(guest, s, a.id, 'as a guest: a'))
    assert.equal((await commentsOf(s.me, s))[0].question?.answer, null)
    assert.equal((await ok<ThreadListDTO>(req(guest, 'GET', `/threads?workspaceId=${s.ws.id}&all=1`))).questions, undefined)
    for (const u of [out, guest]) assert.equal((await bell(u)).notifications.length, 0)
    // the agent of a guest has no way in at all
    const theirs = await connect(guest)
    assert.ok((await theirs.ask(s.page.id, 'Which?', ['a'])).isError)
  })

  // --- delivery ----------------------------------------------------------------------------------------

  it('the server dies while it tells the person, and starts again: one item, one push; the same for the answer', async () => {
    const s = await setup()
    const phone = await browser(s.me)
    const crash = async () => {
      engine.notifyTestHooks.beforeCommit = () => {
        throw new Error('gone')
      }
      await engine.runNotifyBatch().catch(() => {})
      engine.notifyTestHooks.beforeCommit = undefined
    }
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['28', '30'])
    await crash()
    assert.equal(Number((await one(sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${s.me.id}`)).n), 0)
    assert.equal((await bell(s.me)).notifications.length, 1)
    await settle()
    assert.equal(phone.got().length, 1)
    await ok(pick(s.me, s, a.id, 0))
    await crash()
    await settle()
    await settle()
    assert.match(await s.agent.inbox(), /inbox: 1 item/)
    assert.equal(phone.got().length, 1)
  })

  it('a page set to mute and an hour full of other items do not swallow a question or its answer', async () => {
    const s = await setup()
    await ok(req(s.me, 'PUT', `/pages/${s.page.id}/subscription`, { level: 'mute' }))
    await db.execute(sql`INSERT INTO notifications (user_id, type, workspace_id, read) SELECT ${s.me.id}, 'workspace_added', ${s.ws.id}, '1' FROM generate_series(1, 300)`)
    const a = await s.agent.ask(s.page.id, 'Which deadline?', ['28', '30'])
    assert.equal((await bell(s.me)).unread, 1)
    await ok(pick(s.me, s, a.id, 0))
    await settle()
    assert.match(await s.agent.inbox(), /inbox: 1 item/)
  })

  it('a database row says that a question about it waits, until it is answered', async () => {
    const s = await setup()
    const [coll] = await db.insert(schema.pages).values({ workspaceId: s.ws.id, title: 'Tasks', createdBy: s.me.id, kind: 'collection' }).returning()
    await db.insert(schema.collections).values({ pageId: coll.id, fields: [{ id: 'st', name: 'Status', type: 'text' }] as never })
    const row = await h.makeDocPage(s.ws.id, s.me.id, 'Write FAQ', [para('Body')], { parentId: coll.id })
    const plain = await h.makeDocPage(s.ws.id, s.me.id, 'Plain', [para('Body')], { parentId: coll.id })
    const read = async (etag?: string) => {
      const r = await req(s.me, 'GET', `/pages/${coll.id}/collection`, undefined, etag ? { 'if-none-match': etag } : {})
      const open = r.statusCode === 304 ? null : Object.fromEntries((r.json().rows as { id: string; openQuestions?: number }[]).map((x) => [x.id, x.openQuestions]))
      return { status: r.statusCode, etag: String(r.headers.etag), open }
    }
    const first = await read()
    assert.deepEqual(first.open, { [row.id]: undefined, [plain.id]: undefined })
    assert.equal((await read(first.etag)).status, 304)
    const a = await s.agent.ask(row.id, 'Who writes it?', ['me', 'Minho'])
    const second = await read(first.etag)
    assert.deepEqual(second.open, { [row.id]: 1, [plain.id]: undefined })
    const q = (await s.other.tool('query_rows', { collectionId: coll.id })).text
    assert.match(q, new RegExp(`question open \\(list_comments\\): ${row.id}$`, 'm'))
    await ok(pick(s.me, { page: row }, a.id, 0))
    assert.deepEqual((await read(second.etag)).open, { [row.id]: undefined, [plain.id]: undefined })
    assert.doesNotMatch((await s.other.tool('query_rows', { collectionId: coll.id })).text, /question open/)
  })
})
