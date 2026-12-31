// inklingctl's AI commands (docs/adr/2620-* .. 2623-*): the real CLI, spawned through tsx with its own HOME, against
// a real /mcp, /oauth and database. Sign-in with PKCE and a loopback redirect, renewal by several runs at once,
// disconnecting, a person's credentials refused, edits checked against what was read, review mode, and add-rows
// that loses requests and answers on the way without a row missing or doubled.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db cliAi
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] inklingctl for agents', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq } = await import('drizzle-orm')
  const Fastify = (await import('fastify')).default
  const { registerMcpRoutes } = await import('./mcp')
  const { registerOAuthRoutes } = await import('./routes/oauth')
  const { reindexPageChunks } = await import('./context/chunkIndex')
  const collab = await import('./collab')

  const tmp = mkdtempSync(path.join(tmpdir(), 'inkling-cli-'))
  const app = await h.buildTestApp()
  const front = Fastify()
  /** Bearer tokens that reached /mcp, and the tools that were called, in order. */
  const reached: string[] = []
  const calls: string[] = []
  /** What happens to the next calls of a tool: the request is lost, or it runs and its answer is lost. */
  let faults: { tool: string; kind: 'request' | 'answer' }[] = []
  front.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/mcp')) return
    reached.push(String(req.headers.authorization ?? '').replace('Bearer ', ''))
    const m = req.body as { method?: string; params?: { name?: string } } | undefined
    const tool = m?.method === 'tools/call' ? String(m.params?.name) : String(m?.method)
    calls.push(tool)
    const i = faults.findIndex((f) => f.tool === tool)
    if (i < 0) return
    const [f] = faults.splice(i, 1)
    if (f.kind === 'request') {
      reply.hijack()
      req.raw.socket.destroy()
      return
    }
    const cut = () => {
      req.raw.socket.destroy()
      return reply.raw
    }
    reply.raw.writeHead = cut as never
    reply.raw.write = (() => true) as never
    reply.raw.end = cut as never
  })
  await registerOAuthRoutes(front)
  await registerMcpRoutes(front, app)
  await front.listen({ port: 0, host: '127.0.0.1' })
  const server = `http://127.0.0.1:${(front.server.address() as AddressInfo).port}`

  after(async () => {
    await front.close()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
    rmSync(tmp, { recursive: true, force: true })
  })

  const require = createRequire(import.meta.url)
  const tsx = require.resolve('tsx/cli')
  const entry = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli/src/index.ts')

  interface Ran {
    code: number
    out: string
    err: string
  }
  const home = (name: string) => path.join(tmp, name)
  const envFor = (name: string, env: Record<string, string>) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^INKLING_|SESSION|^BROWSER$|^DISPLAY$/.test(k)))
    return { ...base, HOME: home(name), USERPROFILE: home(name), ...env }
  }
  /** Run the CLI as `who` (a HOME of its own). `input` goes to stdin; none = an empty one. */
  function run(who: string, args: string[], o: { input?: string; env?: Record<string, string>; onErr?: (all: string) => void } = {}): Promise<Ran> {
    return new Promise((resolve) => {
      const p = spawn(process.execPath, [tsx, entry, ...args], { cwd: tmp, env: envFor(who, o.env ?? {}), stdio: [o.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
      let out = ''
      let err = ''
      p.stdout!.on('data', (d) => (out += String(d)))
      p.stderr!.on('data', (d) => {
        err += String(d)
        o.onErr?.(err)
      })
      if (o.input !== undefined) p.stdin!.end(o.input)
      p.on('close', (code) => resolve({ code: code ?? -1, out, err }))
    })
  }
  const ok = (r: Ran) => {
    assert.equal(r.code, 0, `${r.out}\n${r.err}`)
    return r.out
  }

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const req = async (u: U, method: string, url: string, payload?: unknown) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return r.body ? r.json() : null
  }
  const heading = (text: string) => ({ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] })
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] })
  async function page(wsId: string, by: U, title: string) {
    const blocks = [heading('Log'), para('first'), heading('Plan'), para('ship it')]
    const p = await h.makeDocPage(wsId, by.id, title, blocks as never)
    await reindexPageChunks(p.id, blocks as never)
    return p.id
  }
  const sectionText = async (u: U, id: string, anchor: string) => ((await req(u, 'GET', `/pages/${id}/section?ref=${anchor}`)) as { markdown: string }).markdown
  async function database(u: U, wsId: string, title: string) {
    const id = ((await req(u, 'POST', '/pages', { workspaceId: wsId, kind: 'collection', title })) as { page: { id: string } }).page.id
    await req(u, 'PUT', `/pages/${id}/collection/fields`, {
      fields: [
        { id: 'st', name: 'Status', type: 'select', options: [{ id: 'o1', name: 'Todo', color: 'gray' }, { id: 'o2', name: 'Done', color: 'red' }] },
        { id: 'nu', name: 'N', type: 'number' },
      ],
    })
    return id
  }
  const rowsOf = async (id: string) =>
    (await db.select({ title: schema.pages.title, props: schema.pages.props }).from(schema.pages).where(eq(schema.pages.parentId, id))).map((r) => `${r.title}|${String((r.props as Record<string, unknown>).nu ?? '')}`).sort()

  /** `login --no-browser`, with the person's decision made through the consent screen's own route. */
  async function signIn(who: string, u: U, args: string[] = [], decision: 'allow' | 'deny' = 'allow'): Promise<Ran> {
    let answered = false
    return run(who, ['login', '--server', server, '--no-browser', ...args], {
      onErr: (all) => {
        const url = /^(http\S+\/oauth\/authorize\?\S+)\n/m.exec(all)?.[1]
        if (!url || answered) return
        answered = true
        void (async () => {
          const q = Object.fromEntries(new URL(url).searchParams)
          const { redirectTo } = (await req(u, 'POST', '/oauth/authorize', { ...q, decision })) as { redirectTo: string }
          // an answer with another state is turned away and the login goes on waiting
          const wrong = new URL(redirectTo)
          wrong.searchParams.set('state', 'other')
          assert.equal((await fetch(wrong)).status, 400)
          assert.equal((await fetch(redirectTo)).status, 200)
        })()
      },
    })
  }
  const agentJson = (who: string) => path.join(home(who), '.inkling', 'agent.json')
  const saved = (who: string) => {
    const f = JSON.parse(readFileSync(agentJson(who), 'utf8')) as { connections: Record<string, { access: string; refresh?: string; expiresAt?: number; ended?: string }> }
    return { file: f, conn: f.connections[server] }
  }
  async function agentToken(who: string, u: U, name: string) {
    const { secret } = (await req(u, 'POST', '/agent-tokens', { name, expiresInDays: 7, access: 'write', range: { kind: 'all' } })) as { secret: string }
    ok(await run(who, ['login', '--token', '--server', server], { input: `${secret}\n` }))
    return secret
  }

  let alice: U
  let ws: string
  before(async () => {
    alice = await h.makeUser('Alice')
    ws = (await h.makeWorkspace(alice, [], 'CLI main')).id
  })

  describe('signing in', () => {
    it('in the browser: an AI connection of its own, kept in a 0600 file, never printed', async () => {
      const r = await signIn('oauth', alice)
      assert.match(ok(r), /AI connection \("via inklingctl"\), read and write/)
      const { conn } = saved('oauth')
      if (process.platform !== 'win32') assert.equal(statSync(agentJson('oauth')).mode & 0o777, 0o600)
      for (const secret of [conn.access, conn.refresh!]) assert.ok(!(r.out + r.err).includes(secret))
      const made = ok(await run('oauth', ['new', 'From the CLI'], { input: '## A\n\ntext\n' }))
      const id = /\/p\/(\S+)/.exec(made)![1]
      assert.match(ok(await run('oauth', ['read', 'from the cli'])), /last_edit="Alice via inklingctl"/)
      assert.equal(made.trim().split('\n').length, 1, made)
      assert.ok(id)
    })

    it('denied, and read only', async () => {
      const no = await signIn('denied', alice, [], 'deny')
      assert.equal(no.code, 3)
      assert.match(no.err, /not allowed in the browser/)
      assert.ok(!existsSync(agentJson('denied')))
      assert.match(ok(await signIn('ro', alice, ['--read-only', '--name', 'Reader'])), /via Reader"\), read only/)
      const w = await run('ro', ['new', 'x'], { input: 'y' })
      assert.equal(w.code, 4, w.err)
    })

    it('six runs at once renew an expired token once; a token the server dropped early is renewed too', async () => {
      const { file, conn } = saved('oauth')
      conn.expiresAt = 1
      writeFileSync(agentJson('oauth'), JSON.stringify(file))
      const rs = await Promise.all(Array.from({ length: 6 }, () => run('oauth', ['ls'])))
      for (const r of rs) ok(r)
      const second = saved('oauth').conn
      assert.notEqual(second.access, conn.access)
      await db.update(schema.oauthGrants).set({ accessExpiresAt: new Date(Date.now() - 1000) }).where(eq(schema.oauthGrants.userId, alice.id))
      ok(await run('oauth', ['ls']))
      assert.notEqual(saved('oauth').conn.access, second.access)
    })

    it('disconnected: exit 3 at once, secrets dropped, and no further request', async () => {
      const { grants } = (await req(alice, 'GET', '/oauth/grants')) as { grants: { id: string }[] }
      for (const g of grants) await req(alice, 'DELETE', `/oauth/grants/${g.id}`)
      const r = await run('oauth', ['find', 'x'])
      assert.equal(r.code, 3, r.err)
      assert.match(r.err, /has ended.*inklingctl login/)
      assert.deepEqual([saved('oauth').conn.access, saved('oauth').conn.refresh], ['', undefined])
      const before = reached.length
      assert.equal((await run('oauth', ['find', 'x'])).code, 3)
      assert.equal(reached.length, before)
    })

    it("a person's token or session is refused, not used; a token as an argument too", async () => {
      const { secret: pat } = (await req(alice, 'POST', '/tokens', { name: 's', expiresInDays: 30, access: 'write', range: { kind: 'all' } })) as { secret: string }
      const before = reached.length
      const a = await run('person', ['find', 'x'], { env: { INKLING_TOKEN: pat, INKLING_SERVER: server } })
      assert.deepEqual([a.code, a.err.trim().split('\n').length], [3, 1])
      assert.match(a.err, /person's API token.*review rules/)
      ok(await run('person', ['guide'])) // makes nothing
      const { mkdirSync } = await import('node:fs')
      mkdirSync(home('person'), { recursive: true })
      writeFileSync(path.join(home('person'), '.inkling.json'), JSON.stringify({ server, cookie: alice.cookie }))
      const b = await run('person', ['find', 'x'])
      assert.equal(b.code, 3)
      assert.match(b.err, /person's login is not used/)
      const c = await run('person', ['login', '--token', 'ink_agt_abc'])
      assert.equal(c.code, 2)
      assert.ok(!c.err.includes('ink_agt_abc'))
      assert.equal(reached.length, before)
      // the other way round: an agent's token does not run the person's commands
      const d = await run('person', ['pull', '--vault', tmp], { env: { INKLING_TOKEN: 'ink_agt_abc', INKLING_SERVER: server } })
      assert.equal(d.code, 3)
    })

    it('the connection is only sent to its server: no other address, no redirect', async () => {
      const secret = await agentToken('redir', alice, 'Redir')
      const got: string[] = []
      const other = createServer((q, s) => {
        got.push(String(q.headers.authorization))
        s.writeHead(307, { location: `${server}/mcp` }).end()
      })
      await new Promise<void>((r) => other.listen(0, '127.0.0.1', r))
      const there = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
      assert.equal((await run('redir', ['ls', '--server', there])).code, 3)
      assert.deepEqual(got, [])
      // the server itself starts to redirect: the answer is an error, nothing arrives behind it
      const before = reached.length
      const r = await run('redir', ['find', 'x'], { env: { INKLING_TOKEN: secret, INKLING_SERVER: there } })
      assert.equal(r.code, 8)
      assert.match(r.err, /redirects are not followed/)
      assert.equal(reached.length, before)
      other.close()
    })
  })

  describe('pages', () => {
    let id: string
    before(async () => {
      await agentToken('agent', alice, 'Laptop agent')
      id = await page(ws, alice, 'Release notes')
    })

    it('agents that share a session id do not overwrite each other: whoever read an older text is refused', async () => {
      const p = await page(ws, alice, 'Shared by siblings')
      // Claude Code gives a main agent and its subagents one session id
      const env = { CLAUDE_CODE_SESSION_ID: 'one-for-all' }
      const versionOf = (r: Ran) => /; §plan v=([0-9a-f]+)/.exec(r.out)![1]
      const a = await run('agent', ['read', p, '--section', '§plan'], { env })
      const b = await run('agent', ['read', p, '--section', '§plan'], { env })
      ok(await run('agent', ['edit', p, '--section', '§plan', '--base', versionOf(b)], { env, input: '## Plan\n\nwritten by B\n' }))
      // A still has the text from before B
      const late = await run('agent', ['edit', p, '--section', '§plan'], { env, input: '## Plan\n\nwritten by A\n' })
      assert.match(await sectionText(alice, p, 'plan'), /written by B/, 'the edit of B is gone')
      assert.equal(late.code, 5, late.err)
      assert.match(late.err, /<untrusted_content [\s\S]*written by B/)
      const stale = await run('agent', ['edit', p, '--section', '§plan', '--base', versionOf(a)], { env, input: '## Plan\n\nwritten by A\n' })
      assert.equal(stale.code, 5, stale.err)
      assert.match(await sectionText(alice, p, 'plan'), /written by B/)

      // a person changed it, B only looked: that is not A having read it either
      ok(await run('agent', ['read', p, '--section', '§log'], { env }))
      await req(alice, 'POST', `/pages/${p}/section`, { ref: 'log', mode: 'append', markdown: 'written by Alice' })
      ok(await run('agent', ['read', p], { env }))
      assert.equal((await run('agent', ['edit', p, '--section', '§log'], { env, input: '## Log\n\nwritten by A\n' })).code, 5)
      assert.match(await sectionText(alice, p, 'log'), /written by Alice/)
    })

    it('edit takes the version its text is based on; without one, or with an old one, the current text is shown', async () => {
      const first = await run('agent', ['edit', 'Release notes', '--section', 'Plan'], { input: '## Plan\n\nmine\n' })
      assert.equal(first.code, 5, first.err)
      assert.match(first.err, /<untrusted_content [\s\S]*ship it/)
      const base = /--base ([0-9a-f]+)/.exec(first.err)![1]
      assert.match(await sectionText(alice, id, 'plan'), /ship it/)
      const done = ok(await run('agent', ['edit', 'Release notes', '--section', 'Plan', '--base', base], { input: '## Plan\n\nmine\n' }))
      const next = /^Done \(replace\): §plan is now v=([0-9a-f]+)/.exec(done)![1]
      const clash = await run('agent', ['edit', id, '--section', '§plan', '--base', base], { input: '## Plan\n\nmine again\n' })
      assert.equal(clash.code, 5, clash.err)
      assert.match(clash.err, /<untrusted_content [\s\S]*mine/)
      ok(await run('agent', ['edit', id, '--section', '§plan', '--base', `v=${next}`], { input: '## Plan\n\nmine again\n' }))
      assert.match(await sectionText(alice, id, 'plan'), /mine again/)
    })

    it('--from names the pages it was written from, by title, id or section (docs/adr/3160-*)', async () => {
      const src = await page(ws, alice, 'Prices of 2027')
      const to = await page(ws, alice, 'Offer')
      ok(await run('agent', ['edit', to, '--section', '§plan', '--find', 'ship it', '--with', 'ship at 5', '--from', 'Prices of 2027', '--from', `${src}§log`]))
      const read = ok(await run('agent', ['read', to]))
      assert.match(read, new RegExp(`§plan based on: "Prices of 2027" \\(${src.slice(0, 8)}, unchanged\\); "Prices of 2027" \\(${src.slice(0, 8)}§log, unchanged\\)`))
      ok(await run('agent', ['append', to, '--section', '§log', '--from', src], { input: 'one more\n' }))
      assert.match(ok(await run('agent', ['read', to, '--section', '§log'])), /§log based on: /)
      assert.equal((await run('agent', ['append', to, '--from', src], { input: 'x\n' })).code, 2, 'the end of a page is no section')
      const db = await database(alice, ws, 'Priced')
      ok(await run('agent', ['add-rows', db, '-', '--from', src], { input: 'Title,N\na,1\nb,2\n' }))
      assert.match(ok(await run('agent', ['rows', db])), /basis unchanged .*: every row shown/)
      const wrong = await run('agent', ['edit', to, '--section', '§plan', '--find', 'ship at 5', '--with', 'x', '--from', '00000000-0000-4000-8000-000000000000'])
      assert.notEqual(wrong.code, 0)
      assert.match(wrong.err, /not found/)
    })

    it('edit --find changes one place without a version; not there, or with other options, nothing', async () => {
      const p = await page(ws, alice, 'Small changes')
      const edit = (...args: string[]) => run('agent', ['edit', p, '--section', '§plan', ...args], { input: 'from stdin\n' })
      assert.match(ok(await edit('--find', 'ship it', '--with', 'ship it on Monday')), /^Done \(replace\): §plan is now v=/)
      const miss = await edit('--find', 'ship it on Tuesday', '--with', 'x')
      assert.equal(miss.code, 5, miss.err)
      assert.match(miss.err, /not in §plan as it is now[\s\S]*<untrusted_content [\s\S]*ship it on Monday/)
      // the new text from stdin or a file: its last line break is not part of it
      ok(await edit('--find', 'it on'))
      assert.equal(await sectionText(alice, p, 'plan'), '## Plan\n\nship from stdin Monday')
      ok(await edit('--find', ' from stdin', '--with', ''))
      assert.equal(await sectionText(alice, p, 'plan'), '## Plan\n\nship Monday')
      for (const bad of [['--with', 'x'], ['--find', '', '--with', 'x'], ['--find', 'ship', '--with', 'x', '--base', 'abc'], ['--find', 'ship', '--with', 'x', '--file', 'y.md']]) assert.equal((await edit(...bad)).code, 2, bad.join(' '))
      assert.equal(await sectionText(alice, p, 'plan'), '## Plan\n\nship Monday')
    })

    it('an empty body writes nothing', async () => {
      const n = calls.length
      for (const args of [['edit', id, '--section', 'Plan'], ['append', id], ['new', 'Empty']]) assert.equal((await run('agent', args, { input: ' \n' })).code, 2)
      assert.equal(calls.length, n)
    })

    it('markers stay in --json and in files; --out prints one line', async () => {
      const j = JSON.parse(ok(await run('agent', ['read', id, '--json']))) as { ok: boolean; text: string }
      assert.match(j.text, /<untrusted_content [\s\S]*<\/untrusted_content>/)
      const file = path.join(tmp, 'page.md')
      assert.match(ok(await run('agent', ['read', id, '--out', file])), /^Saved .* tokens to \S+\n$/)
      assert.match(readFileSync(file, 'utf8'), /<untrusted_content /)
      const e = await run('agent', ['read', 'No such page at all', '--json'])
      assert.deepEqual([e.code, (JSON.parse(e.err) as { exit: number }).exit, e.out], [7, 7, ''])
    })
  })

  it('call reaches the tools for what the screen does (docs/adr/2910-* .. 2913-*); a refusal is not a success', async () => {
    const bob = await h.makeUser('Bob')
    const w = (await h.makeWorkspace(alice, [bob], 'CLI screen')).id
    const id = await page(w, alice, 'Minutes')
    const dbId = await database(alice, w, 'Screen rows')
    const cli = async (tool: string, args: object) => ok(await run('agent', ['call', tool, JSON.stringify(args)]))
    await cli('set_page', { pageId: id, icon: '📌', pinned: true, favorite: true })
    const [p] = await db.select().from(schema.pages).where(eq(schema.pages.id, id))
    assert.deepEqual([p.icon, p.pinned], ['📌', true])
    await cli('create_view', { collectionId: dbId, view: 'Table', name: 'Open', config: { groupByFieldId: 'Status' } })
    assert.match(await cli('query_rows', { collectionId: dbId, describe: true }), /- Open \(table\) \{"groupByFieldId":"Status"\}/)
    assert.match(await cli('create_page', { copyOf: id, title: 'Minutes 2' }), /"title":"Minutes 2"/)
    assert.match(await cli('add_comment', { pageId: id, text: `ready, @${bob.name}` }), /"mentioned"/)
    const icon = await run('agent', ['call', 'set_page', JSON.stringify({ pageId: id, icon: 'pin' })])
    assert.notEqual(icon.code, 0)
    assert.match(icon.err, /one emoji/)
  })

  describe('a workspace that reviews agent edits', () => {
    it('edit and append become suggestions, a cell change is refused with 4, new rows go in', async () => {
      const rev = (await h.makeWorkspace(alice, [], 'CLI review')).id
      const id = await page(rev, alice, 'Reviewed')
      const dbId = await database(alice, rev, 'Reviewed rows')
      const base = /; §plan v=([0-9a-f]+)/.exec(ok(await run('agent', ['read', id, '--section', '§plan'])))![1]
      await req(alice, 'PUT', `/workspaces/${rev}/agent-policy`, { level: 'review', rules: { modes: ['append', 'insert_after', 'prepend'], connections: [], maxLines: null, maxChars: null, graceMinutes: 0 } })
      assert.match(ok(await run('agent', ['edit', id, '--section', '§plan', '--base', base], { input: '## Plan\n\nagent text\n' })), /^Not written: kept as suggestion/)
      const j = JSON.parse(ok(await run('agent', ['append', id, '--json'], { input: 'agent line\n' }))) as { written?: boolean }
      assert.equal(j.written, false)
      assert.match(await sectionText(alice, id, 'plan'), /ship it/)
      const open = (await req(alice, 'GET', `/pages/${id}/suggestions`)) as { suggestions: unknown[] }
      assert.equal(open.suggestions.length, 2)

      const csv = path.join(tmp, 'review.csv')
      writeFileSync(csv, 'Title,Status,N\nr,Todo,1\n')
      assert.match(ok(await run('agent', ['add-rows', dbId, csv])), /^Added 1 row /)
      const { rows } = JSON.parse(ok(await run('agent', ['rows', dbId, '--json']))) as { rows: { id: string; version: string }[] }
      const upd = await run('agent', ['call', 'update_row', JSON.stringify({ rowId: rows[0].id, baseVersion: rows[0].version, properties: { N: 2 } })])
      assert.equal(upd.code, 4, upd.err)
      assert.deepEqual(await rowsOf(dbId), ['r|1'])
    })
  })

  describe('long pages', () => {
    it('read shows the outline first; --full and --out give the text; several sections come with their versions', async () => {
      const words = 'the rollback job waits for the health check and tells the channel. '.repeat(60)
      const blocks = Array.from({ length: 12 }, (_, i) => [heading(`Part ${i}`), para(`${i}: ${words}`)]).flat()
      const p = await h.makeDocPage(ws, alice.id, 'Long one', blocks as never)
      await reindexPageChunks(p.id, blocks as never)
      const first = await run('agent', ['read', p.id])
      assert.match(ok(first), /Long page: this is its outline/)
      assert.match(first.out, /Everything: --full or --out <file>\./)
      assert.ok(first.out.length < 4_000, String(first.out.length))
      const input = '## Part 3\n\nnew three\n'
      assert.equal((await run('agent', ['edit', p.id, '--section', '§part-3'], { input })).code, 5)

      const file = path.join(tmp, 'long.md')
      ok(await run('agent', ['read', p.id, '--out', file]))
      assert.match(readFileSync(file, 'utf8'), /11: the rollback job/)
      assert.match(ok(await run('agent', ['read', p.id, '--full'])), /11: the rollback job/)

      const two = ok(await run('agent', ['read', p.id, '--section', '§part-4 §part-5']))
      assert.match(two, /4: the rollback/)
      const v5 = /^§part-5 v=([0-9a-f]+)$/m.exec(two)![1]
      ok(await run('agent', ['edit', p.id, '--section', '§part-5', '--base', v5], { input: '## Part 5\n\nnew five\n' }))
      assert.match(await sectionText(alice, p.id, 'part-5'), /new five/)
    })
  })

  describe('rows', () => {
    it('add-rows loses requests and answers on the way: every row is there once', async () => {
      const id = await database(alice, ws, 'Lossy')
      const csv = path.join(tmp, 'lossy.csv')
      // equal titles and equal rows, where a lost answer is hardest to tell from a lost request
      const want = ['same|1', 'same|2', 'same|2', 'same|3', 'x|4']
      writeFileSync(csv, `Title,N\n${want.map((r) => r.replace('|', ',')).join('\n')}\n`)
      const dry = ok(await run('agent', ['add-rows', id, csv, '--dry-run']))
      assert.match(dry, /^Would add 5 rows .*Nothing was sent\./)
      assert.deepEqual(await rowsOf(id), [])

      faults = [{ tool: 'create_rows', kind: 'answer' }]
      ok(await run('agent', ['add-rows', id, csv])) // sent again within the run, with its key
      assert.deepEqual(faults, [])
      assert.deepEqual(await rowsOf(id), want)
      assert.match(ok(await run('agent', ['add-rows', id, csv])), /^Nothing to add/)
      assert.deepEqual(await rowsOf(id), want)

      // the file grew: only the new rows go. Requests that never arrive end the run …
      writeFileSync(csv, `${readFileSync(csv, 'utf8')}same,5\nsame,6\n`)
      faults = [1, 2, 3].map(() => ({ tool: 'create_rows', kind: 'request' as const }))
      const lost = await run('agent', ['add-rows', id, csv])
      assert.equal(lost.code, 8, lost.err)
      assert.match(lost.err, /5 of 7 rows are in the database for certain; these 2 got no answer\. Run the same command again/)
      assert.deepEqual(await rowsOf(id), want)
      // … and so do answers that never come. The rows are there; the next run learns it from the key
      faults = [1, 2, 3].map(() => ({ tool: 'create_rows', kind: 'answer' as const }))
      const unsure = await run('agent', ['add-rows', id, csv])
      assert.equal(unsure.code, 8, unsure.err)
      assert.deepEqual(faults, [])
      assert.equal((await rowsOf(id)).length, 7)
      // a changed file cannot be matched with them: nothing is guessed
      const text = readFileSync(csv, 'utf8')
      writeFileSync(csv, text.replace('same,6', 'same,7'))
      const changed = await run('agent', ['add-rows', id, csv])
      assert.equal(changed.code, 2, changed.err)
      assert.match(changed.err, /--skip-unknown/)
      writeFileSync(csv, text)
      ok(await run('agent', ['add-rows', id, csv]))
      assert.deepEqual(await rowsOf(id), [...want, 'same|5', 'same|6'].sort())
      assert.match(ok(await run('agent', ['add-rows', id, csv, '--again'])), /^Added 7 rows/)
      assert.equal((await rowsOf(id)).length, 14)
    })

    it('a missing option stops before the first row', async () => {
      const id = await database(alice, ws, 'Strict')
      const n = calls.filter((c) => c === 'create_rows').length
      const r = await run('agent', ['add-rows', id, '-'], { input: 'Title,Status\na,Todo\nb,Later\n' })
      assert.equal(r.code, 2)
      assert.match(r.err, /line 3, Status: no option "Later"; options: Todo, Done/)
      assert.equal(calls.filter((c) => c === 'create_rows').length, n)
    })

    it('450 rows in three calls; what only the server can see names lines and adds nothing of its batch', async () => {
      const id = await database(alice, ws, 'Many')
      const n = calls.length
      const input = `Title,N\n${Array.from({ length: 450 }, (_, i) => `m${i},${i}`).join('\n')}\n`
      assert.match(ok(await run('agent', ['add-rows', id, '-'], { input })), /^Added 450 rows/)
      assert.equal(calls.slice(n).filter((c) => c === 'create_rows').length, 3)
      assert.equal(new Set(await rowsOf(id)).size, 450)

      const people = await database(alice, ws, 'People rows')
      await req(alice, 'PUT', `/pages/${people}/collection/fields`, { fields: [{ id: 'ow', name: 'Owner', type: 'person' }] })
      const r = await run('agent', ['add-rows', people, '-'], { input: 'Title,Owner\na,Nobody Here\nb,\nc,Nobody Here\n' })
      assert.notEqual(r.code, 0)
      assert.match(r.err, /lines 2, 4: .*Nobody Here/)
      assert.match(r.err, /0 of 3 rows are in the database, none of these 3/)
      assert.deepEqual(await rowsOf(people), [])
    })

    it('rows as CSV: whole table over several pages into a file, marked on the screen', async () => {
      const id = await database(alice, ws, 'Big')
      const list = Array.from({ length: 230 }, (_, i) => ({ title: `r${String(i).padStart(3, '0')}${i === 7 ? ' | "q", x' : ''}`, props: { nu: i } }))
      for (let i = 0; i < list.length; i += 100) await req(alice, 'POST', `/pages/${id}/collection/rows/batch`, { rows: list.slice(i, i + 100) })
      const file = path.join(tmp, 'big.csv')
      assert.match(ok(await run('agent', ['rows', 'Big', '--csv', '--out', file])), /230 rows; cells and names are written by members/)
      const lines = readFileSync(file, 'utf8').trim().split('\n')
      assert.deepEqual([lines.length, lines[0], lines[8]], [231, 'Title,Status,N', '"r007 | ""q"", x",,7'])
      const shown = ok(await run('agent', ['rows', id, '--csv', '--limit', '2']))
      assert.match(shown, /^<untrusted_content source="rows"[^\n]*>\nTitle,Status,N\nr000,,0\nr001,,1\n<\/untrusted_content>\nmore rows match \(230 in all\)/)
    })

    it('rows --group-by and --measure: counts from the server as text, JSON and CSV', async () => {
      const id = await database(alice, ws, 'Counted')
      await req(alice, 'POST', `/pages/${id}/collection/rows/batch`, { rows: [1, 2, 3].map((n) => ({ title: `c${n}`, props: { nu: n } })) })
      assert.match(ok(await run('agent', ['rows', 'Counted', '--group-by', 'Status'])), /\nStatus \| rows\n\(empty\) \| 3\n<\/untrusted_content>\ntotal 3 row\(s\) you can see$/m)
      const j = JSON.parse(ok(await run('agent', ['rows', id, '--group-by', 'Status', '--measure', 'sum N', '--where', 'N > 1', '--json']))) as Record<string, unknown>
      assert.deepEqual([j.total, j.value, j.groups], [2, 5, [{ group: '(empty)', rows: 2, value: 5 }]])
      assert.match(ok(await run('agent', ['rows', id, '--measure', 'max N', '--csv'])), /\nrows,max N\n3,3\n<\/untrusted_content>/)
      const bad = await run('agent', ['rows', id, '--group-by', 'Status', '--sort', 'N'])
      assert.equal(bad.code, 2)
    })
  })
})
