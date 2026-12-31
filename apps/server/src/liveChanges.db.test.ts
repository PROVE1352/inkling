// run-tests: db-exclusive (every write in this database wakes the watch: "nothing was told" needs a quiet one)
// Open screens are told what to ask for again (docs/adr/3125-*, 3126-*): for each kind a change reaches the people who see it,
// however it was written, and nothing is told when nothing changed or when the change is one they may not know of.
// The clients are real Hocuspocus providers over a socket.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/liveChanges.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.DATA_DIR ||= `${process.env.TMPDIR || process.env.TEMP || '/tmp'}/inkling-live-changes-${process.pid}`

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { after, before, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'
import { pace, paceSent } from './liveChanges'
import type { Paced } from './liveChanges'

const HAS_DB = !!process.env.DATABASE_URL
mkdirSync(path.join(process.env.DATA_DIR!, 'uploads'), { recursive: true })

const webDir = path.resolve(process.cwd(), '../web')
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadProvider(): Promise<any> {
  const req = createRequire(path.join(webDir, 'package.json'))
  const main = req.resolve('@hocuspocus/provider')
  return import(pathToFileURL(path.join(path.dirname(main), 'hocuspocus-provider.esm.js')).href)
}

describe('how often a screen is told', () => {
  const rule = { min: 2_000, burst: 3, every: 20_000, quiet: 20_000 }
  /** Changes at `at` (every 500 ms looked at): when messages go out. */
  function sent(changes: { at: number; quiet?: boolean }[], until: number): number[] {
    let p: Paced | undefined
    const out: number[] = []
    for (let now = 0; now <= until; now += 500) {
      for (const c of changes) if (c.at === now) p = pace(p, rule, !!c.quiet, now)
      if (p && p.due !== null && p.due <= now) {
        paceSent(p, rule, now)
        out.push(now)
      }
    }
    return out
  }
  const every = (ms: number, until: number, quiet = false) => Array.from({ length: until / ms }, (_, i) => ({ at: i * ms, quiet }))

  it('the first changes as they come, a stream of them as often as the screen would ask, and at once again after a pause', () => {
    assert.deepEqual(sent([{ at: 0 }], 60_000), [0])
    assert.deepEqual(sent(every(500, 90_000), 90_000), [0, 2_000, 4_000, 20_000, 40_000, 60_000, 80_000])
    assert.deepEqual(sent([{ at: 0 }, { at: 1_000 }, { at: 60_000 }], 90_000), [0, 2_000, 60_000])
  })
  it('typing moves only the time of the last edit: every 20 s; a new page meanwhile does not wait for that', () => {
    assert.deepEqual(sent(every(2_000, 60_000, true), 70_000), [0, 20_000, 40_000, 60_000])
    const both = sent([...every(2_000, 60_000, true), { at: 30_000 }], 60_000)
    assert.ok(both.includes(30_000), String(both))
  })
})

describe('[db] open screens are told what to ask for again', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const collab = await import('./collab')
  const live = await import('./liveChanges')
  const Y = await import('yjs')
  const { WebSocket } = await import('ws')
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await loadProvider()
  const kit = await import('./sweepKit')
  const apps = await kit.sweepApps()

  let port = 0
  let server: ReturnType<typeof createServer>
  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Json = Record<string, any>
  const open: { close: () => void }[] = []

  before(async () => {
    server = createServer((_r, s) => s.end())
    collab.attachCollab(server)
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    port = (server.address() as AddressInfo).port
    // how often is asked above and in one test below; here only whether
    for (const rule of Object.values(live.PACE)) Object.assign(rule, { min: 100, burst: 1_000 })
    live.startLiveChanges()
  })
  after(async () => {
    live.stopLiveChanges()
    for (const c of open) c.close()
    await new Promise<void>((r) => server.close(() => r()))
    await collab.destroyCollab()
    await apps.close()
    await closeDb()
  })

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const until = async (cond: () => boolean, what: string, ms = 6_000) => {
    const end = Date.now() + ms
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await sleep(20)
    }
  }
  const ok = async (u: U, method: string, url: string, payload?: unknown): Promise<Json> => {
    const a = /\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app
    const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return r.body ? (r.json() as Json) : {}
  }

  let tabs = 0
  function openTab(u: U, name: string) {
    const n = ++tabs
    const told: Json[] = []
    let live: string[] | undefined
    class CookieSocket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie: u.cookie, 'x-forwarded-for': `203.0.${(n % 250) + 1}.${(n * 7) % 250}` } })
      }
    }
    const socket = new HocuspocusProviderWebsocket({ url: `ws://127.0.0.1:${port}/collab`, WebSocketPolyfill: CookieSocket, delay: 50, minDelay: 50, maxDelay: 200 })
    const provider = new HocuspocusProvider({
      websocketProvider: socket, name, document: new Y.Doc(), token: 'cookie', broadcast: false,
      onStateless: ({ payload }: { payload: string }) => {
        const m = JSON.parse(payload) as Json
        if (m.t === 'live') live = m.k
        else if (m.t !== 'gen') told.push(m)
      },
      onClose: () => (live = undefined),
    })
    let closed = false
    const tab = {
      told,
      socket,
      live: () => live,
      heard: () => told.flatMap((m) => (m.t === 'changed' ? (m.k as string[]) : ['comments', 'suggestions', 'sections'].includes(m.t) ? [m.t as string] : [])),
      close: () => {
        if (closed) return
        closed = true
        provider.destroy()
        socket.destroy()
      },
    }
    open.push(tab)
    return tab
  }
  type Tab = ReturnType<typeof openTab>
  /** Every tab is watched and everything written so far was told. */
  const settle = async (...all: Tab[]) => {
    await until(() => all.every((t) => t.live()?.length), 'the tabs to be watched')
    let n = -1
    while (n !== all.reduce((s, t) => s + t.told.length, 0)) {
      n = all.reduce((s, t) => s + t.told.length, 0)
      await sleep(1_300)
    }
    for (const t of all) t.told.length = 0
  }

  /** ada (owner), bob and cid (members), gus (guest of the page), each with an inbox; the page open for all. */
  async function scene() {
    for (const t of open) t.close()
    const [ada, bob, cid, gus] = await Promise.all(['Ada', 'Bob', 'Cid', 'Gus'].map((n) => h.makeUser(n)))
    const ws = (await h.makeWorkspace(ada, [bob, cid])).id
    const page = async (u: U, title: string, more: Json = {}): Promise<string> => (await ok(u, 'POST', '/pages', { workspaceId: ws, title, ...more })).page.id
    const id = await page(ada, 'Plan')
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${id}, ${gus.id}, 'view')`)
    const doc = { ada: openTab(ada, id), bob: openTab(bob, id), gus: openTab(gus, id) }
    const inbox = { ada: openTab(ada, `inbox:${ada.id}`), bob: openTab(bob, `inbox:${bob.id}`), cid: openTab(cid, `inbox:${cid.id}`), gus: openTab(gus, `inbox:${gus.id}`) }
    const all = [...Object.values(doc), ...Object.values(inbox)]
    await settle(...all)
    return { ada, bob, cid, gus, ws, id, page, doc, inbox, all, settle: () => settle(...all) }
  }
  const comment = (page: string, author: string, body = 'zzwords') => {
    const id = randomUUID()
    return db.execute(sql`INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body) VALUES (${id}, ${page}, 'b', ${id}, ${author}, ${body})`).then(() => id)
  }

  it('says what it announces: to a guest only what a guest reads', async () => {
    const s = await scene()
    const [a, g, i] = [openTab(s.cid, s.id), openTab(s.gus, s.id), openTab(s.ada, `inbox:${s.ada.id}`)]
    await until(() => !!a.live() && !!g.live() && !!i.live(), 'live')
    assert.deepEqual([a.live(), g.live(), i.live()], [['comments', 'suggestions', 'sections'], ['comments'], ['pages', 'notifications', 'threads', 'later']])
  })

  it('nothing changes: nothing is told', async () => {
    const s = await scene()
    await ok(s.bob, 'GET', `/pages/${s.id}/comments`)
    await ok(s.bob, 'GET', `/workspaces/${s.ws}/pages`)
    await db.execute(sql`UPDATE users SET name = 'Zed' WHERE id = ${s.cid.id}`)
    await sleep(4_000)
    assert.deepEqual(s.all.flatMap((t) => t.told), [])
  })

  it('comments: written, changed, answered and deleted by statements no route knows of', async () => {
    const s = await scene()
    const id = await comment(s.id, s.ada.id)
    await until(() => [s.doc.ada, s.doc.bob, s.doc.gus].every((t) => t.heard().includes('comments')), 'everyone on the page')
    await s.settle()
    await db.execute(sql`UPDATE comments SET resolved = '1' WHERE id = ${id}`)
    await until(() => s.doc.bob.heard().includes('comments'), 'resolved')
    await s.settle()
    await db.execute(sql`DELETE FROM comments WHERE id = ${id}`)
    await until(() => s.doc.bob.heard().includes('comments'), 'deleted')
    await s.settle()
    // another page: nobody here
    await comment(await s.page(s.ada, 'Other'), s.ada.id)
    await sleep(1_500)
    assert.ok(!s.doc.bob.heard().includes('comments'))
  })

  it('suggestions and claims: a new one, a claim released, the text under an open one; not to a guest', async () => {
    const s = await scene()
    await db.execute(sql`INSERT INTO section_leases (page_id, anchor, workspace_id, user_id, connection, expires_at) VALUES (${s.id}, 'a', ${s.ws}, ${s.ada.id}, 'token:x', now() + interval '10 minutes')`)
    await until(() => s.doc.bob.heard().includes('suggestions'), 'the claim')
    await s.settle()
    await db.execute(sql`DELETE FROM section_leases WHERE page_id = ${s.id}`)
    await until(() => s.doc.bob.heard().includes('suggestions'), 'its release')
    await s.settle()
    await db.execute(sql`INSERT INTO section_suggestions (workspace_id, page_id, anchor, markdown, mode, origin, author_id) VALUES (${s.ws}, ${s.id}, 'a', 'zzwords', 'append', 'asked', ${s.ada.id})`)
    await until(() => s.doc.bob.heard().includes('suggestions'), 'the suggestion')
    await s.settle()
    await ok(s.ada, 'POST', `/pages/${s.id}/content`, { mode: 'append', markdown: 'one more line' })
    await until(() => s.doc.bob.heard().includes('suggestions'), 'the text it is compared with', 20_000)
    assert.ok(!s.doc.gus.told.some((m) => m.t === 'suggestions' || m.t === 'sections'))
  })

  it('section marks: when the change log has a new line for the page', async () => {
    const s = await scene()
    await ok(s.ada, 'POST', `/pages/${s.id}/content`, { mode: 'append', markdown: '## Part\n\nzzwords' })
    const { drainOutbox } = await import('./outbox')
    await drainOutbox('change')
    await until(() => s.doc.bob.heard().includes('sections'), 'the marks', 15_000)
    assert.ok(!s.doc.gus.heard().includes('sections'))
  })

  it('later and notifications: only the person whose they are', async () => {
    const s = await scene()
    await ok(s.bob, 'POST', '/later', { kind: 'page', pageId: s.id })
    await until(() => s.inbox.bob.heard().includes('later'), 'later')
    await s.settle()
    await db.execute(sql`DELETE FROM later_items WHERE user_id = ${s.bob.id}`)
    await until(() => s.inbox.bob.heard().includes('later'), 'taken off')
    await s.settle()
    await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, actor_id) VALUES (${s.bob.id}, 'doc_mention', ${s.id}, ${s.ada.id})`)
    await until(() => s.inbox.bob.heard().includes('notifications'), 'the bell')
    await s.settle()
    await db.execute(sql`UPDATE notifications SET read = '1' WHERE user_id = ${s.bob.id}`)
    await until(() => s.inbox.bob.heard().includes('notifications'), 'read elsewhere')
    assert.deepEqual([s.inbox.ada, s.inbox.cid, s.inbox.gus].flatMap((t) => t.told), [])
  })

  it('threads: a reply reaches those who follow, a deleted one too', async () => {
    const s = await scene()
    const root = await comment(s.id, s.bob.id)
    await db.execute(sql`INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) VALUES (${s.bob.id}, ${root}, ${s.id}, ${s.ws}, 'auto')`)
    await until(() => s.inbox.bob.heard().includes('threads'), 'following')
    await s.settle()
    const reply = randomUUID()
    await db.execute(sql`INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body) VALUES (${reply}, ${s.id}, 'b', ${root}, ${s.ada.id}, 'zzwords')`)
    await until(() => s.inbox.bob.heard().includes('threads'), 'the reply')
    await s.settle()
    await db.execute(sql`DELETE FROM comments WHERE id = ${reply}`)
    await until(() => s.inbox.bob.heard().includes('threads'), 'the reply taken back')
    assert.ok(![s.inbox.ada, s.inbox.cid].some((t) => t.heard().includes('threads')))
  })

  it('the list of pages: made, renamed, moved, put in the trash, gone for good, marked, ordered', async () => {
    const s = await scene()
    const pagesTold = (t: Tab) => t.told.filter((m) => m.t === 'changed' && m.k.includes('pages'))
    const step = async (what: string, run: () => Promise<unknown>) => {
      await run()
      await until(() => pagesTold(s.inbox.bob).length > 0 && pagesTold(s.inbox.cid).length > 0, what)
      assert.deepEqual(pagesTold(s.inbox.bob)[0].ws, [s.ws], what)
      assert.deepEqual(pagesTold(s.inbox.gus), [], `${what}: a guest asks by themselves`)
      await s.settle()
    }
    let id = ''
    await step('made', async () => (id = await s.page(s.ada, 'zztitle')))
    await step('renamed', () => ok(s.ada, 'PATCH', `/pages/${id}`, { title: 'zzother' }))
    // leaves updated_at alone, by a statement no route knows of
    await step('moved', () => db.execute(sql`UPDATE pages SET parent_id = ${s.id} WHERE id = ${id}`))
    await step('an AI level', () => db.execute(sql`INSERT INTO page_role_access (page_id, role, set_by, workspace_id, level) VALUES (${id}, 'ai', ${s.ada.id}, ${s.ws}, 'read')`))
    await step('the level lifted', () => db.execute(sql`DELETE FROM page_role_access WHERE page_id = ${id}`))
    await step('in the trash', () => ok(s.ada, 'DELETE', `/pages/${id}`))
    await step('back', () => ok(s.ada, 'POST', `/pages/${id}/restore`))
    await step('gone for good', () => db.execute(sql`DELETE FROM pages WHERE id = ${id}`))
    await step('the order everyone sees', () => db.execute(sql`UPDATE workspaces SET root_child_sort = 'title' WHERE id = ${s.ws}`))
    // one's own order is one's own
    await db.execute(sql`UPDATE workspace_members SET private_child_sort = 'title' WHERE workspace_id = ${s.ws} AND user_id = ${s.bob.id}`)
    await until(() => pagesTold(s.inbox.bob).length > 0, 'bob')
    assert.deepEqual([s.inbox.ada, s.inbox.cid].flatMap(pagesTold), [])
  })

  it('a change commits long after it was written, others in between, one in a savepoint', async () => {
    const s = await scene()
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const id = randomUUID()
    const slow = db.transaction(async (tx) => {
      await tx.execute(sql`UPDATE users SET name = name WHERE id = ${s.ada.id}`)
      await tx.transaction((sp) => sp.execute(sql`INSERT INTO comments (id, page_id, block_id, thread_id, author_id, body) VALUES (${id}, ${s.id}, 'b', ${id}, ${s.ada.id}, 'zzwords')`))
      await held
    })
    await sleep(1_500)
    assert.ok(!s.doc.bob.heard().includes('comments'), 'not committed')
    await db.execute(sql`UPDATE pages SET title = 'zz' WHERE id = ${s.id}`)
    await until(() => s.inbox.bob.heard().includes('pages'), 'the other change')
    await sleep(2_500)
    assert.equal(s.inbox.bob.heard().filter((k) => k === 'pages').length, 1, 'told once, although the older transaction is still open')
    release()
    await slow
    await until(() => s.doc.bob.heard().includes('comments'), 'the comment once it is there')
  })

  it('a private page: nobody but its author hears that anything happened', async () => {
    const s = await scene()
    const others = [s.inbox.bob, s.inbox.cid, s.inbox.gus, s.doc.bob, s.doc.gus]
    const id = await s.page(s.ada, 'zztitle', { scope: 'private' })
    await until(() => s.inbox.ada.heard().includes('pages'), 'the author')
    await ok(s.ada, 'PATCH', `/pages/${id}`, { title: 'zzother' })
    await ok(s.ada, 'POST', `/pages/${id}/content`, { mode: 'append', markdown: '## Part\n\nzzwords' })
    const thread = await comment(id, s.ada.id)
    // whatever left these behind: they are about a page the person does not see
    await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, actor_id) VALUES (${s.bob.id}, 'doc_mention', ${id}, ${s.ada.id})`)
    await db.execute(sql`INSERT INTO comment_questions (thread_id, user_id, connection, others) VALUES (${thread}, ${s.ada.id}, 'token:x', ARRAY[${s.bob.id}]::uuid[])`)
    await db.execute(sql`INSERT INTO page_role_access (page_id, role, set_by, workspace_id, level) VALUES (${id}, 'ai', ${s.ada.id}, ${s.ws}, 'none')`)
    await ok(s.ada, 'DELETE', `/pages/${id}`)
    await db.execute(sql`DELETE FROM pages WHERE id = ${id}`)
    await sleep(3_000)
    assert.deepEqual(others.flatMap((t) => t.told), [])
  })

  it('a shared page its author takes to Private leaves the lists of the others: they are told, once', async () => {
    const s = await scene()
    const id = await s.page(s.ada, 'zztitle')
    await s.settle()
    await db.execute(sql`UPDATE pages SET scope = 'private' WHERE id = ${id}`)
    await until(() => s.inbox.bob.heard().includes('pages') && s.inbox.cid.heard().includes('pages'), 'the others')
    await s.settle()
    await ok(s.ada, 'PATCH', `/pages/${id}`, { title: 'zzother' })
    await until(() => s.inbox.ada.heard().includes('pages'), 'the author')
    await sleep(1_500)
    assert.deepEqual([s.inbox.bob, s.inbox.cid].flatMap((t) => t.told), [])
  })

  it('a page only some roles see: those who pass hear of it, the others do not', async () => {
    const s = await scene()
    const role = (await ok(s.ada, 'POST', `/workspaces/${s.ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.bob.id}/roles`, { roleIds: [role] })
    const folder = await s.page(s.ada, 'Folder')
    await ok(s.ada, 'PUT', `/pages/${folder}/limit`, { roleIds: [role] })
    const id = await s.page(s.ada, 'zztitle', { parentId: folder })
    await s.settle()
    const step = async (what: string, run: () => Promise<unknown>) => {
      await run()
      await until(() => s.inbox.bob.heard().includes('pages') && s.inbox.ada.heard().includes('pages'), what)
      await sleep(1_300)
      assert.deepEqual([s.inbox.cid, s.inbox.gus].flatMap((t) => t.told), [], what)
      await s.settle()
    }
    await step('renamed', () => ok(s.ada, 'PATCH', `/pages/${id}`, { title: 'zzother' }))
    await step('a new one', () => s.page(s.ada, 'zznew', { parentId: folder }))
    await step('in the trash', () => ok(s.ada, 'DELETE', `/pages/${id}`))
    await step('back', () => ok(s.ada, 'POST', `/pages/${id}/restore`))
    // its author takes it along: bob saw it, cid never did
    await step('to Private', () => db.execute(sql`UPDATE pages SET scope = 'private', parent_id = NULL WHERE id = ${id}`))
    await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, actor_id) VALUES (${s.cid.id}, 'doc_mention', ${folder}, ${s.ada.id})`)
    await sleep(1_500)
    assert.deepEqual(s.inbox.cid.told, [])
  })

  it('notices about threads, questions, the bell and Later follow the lists they are about, whoever the person is', async () => {
    const s = await scene()
    const other = await s.page(s.ada, 'Other')
    const root = await comment(s.id, s.ada.id)
    const far = await comment(other, s.ada.id)
    for (const u of [s.bob, s.gus]) for (const [t, p] of [[root, s.id], [far, other]]) {
      await db.execute(sql`INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) VALUES (${u.id}, ${t}, ${p}, ${s.ws}, 'auto')`)
    }
    const list = async (u: U, url: string): Promise<string> => {
      const r = await apps.app.inject({ method: 'GET', url: `/api${url}`, headers: { cookie: u.cookie } })
      return r.statusCode === 200 ? r.body : ''
    }
    /** Writes one row of each kind for `u` on `page`; what the person's lists show then is what they have heard of, and nothing else. */
    const same = async (who: string, u: U, inbox: Tab, page: string, thread: string, expected: string[]) => {
      await s.settle()
      const word = `zz${randomUUID().slice(0, 8)}`
      await db.execute(sql`INSERT INTO comments (page_id, block_id, thread_id, author_id, body) VALUES (${page}, 'b', ${thread}, ${s.ada.id}, ${word})`)
      await sleep(1_300)
      const threads = inbox.heard()
      assert.equal(threads.includes('threads'), (await list(u, `/threads?workspaceId=${s.ws}&all=1`)).includes(word), `${who}: a reply`)
      await s.settle()
      const asked = await comment(page, s.ada.id, `${word}q`)
      await db.execute(sql`INSERT INTO comment_questions (thread_id, user_id, connection, others) VALUES (${asked}, ${s.ada.id}, 'token:x', ARRAY[${u.id}]::uuid[])`)
      await sleep(1_300)
      const waiting = inbox.heard()
      assert.equal(waiting.includes('threads'), (await list(u, `/threads?workspaceId=${s.ws}`)).includes(`${word}q`), `${who}: a question`)
      await s.settle()
      await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, actor_id, excerpt) VALUES (${u.id}, 'doc_mention', ${page}, ${s.ada.id}, ${word})`)
      await sleep(1_300)
      const bell = inbox.heard()
      assert.equal(bell.includes('notifications'), (await list(u, '/notifications')).includes(word), `${who}: the bell`)
      assert.deepEqual([threads.includes('threads'), waiting.includes('threads'), bell.includes('notifications')].map((x, i) => (x ? ['reply', 'question', 'bell'][i] : '')).filter(Boolean), expected, who)
    }
    await same('a member', s.bob, s.inbox.bob, s.id, root, ['reply', 'question', 'bell'])
    await same('a guest, on their page', s.gus, s.inbox.gus, s.id, root, ['reply'])
    await same('a guest, on another page', s.gus, s.inbox.gus, other, far, [])
    await db.execute(sql`UPDATE pages SET parent_id = ${s.id} WHERE id = ${other}`)
    await same('a guest, below their page', s.gus, s.inbox.gus, other, far, ['reply'])
    await db.execute(sql`UPDATE pages SET deleted_at = now() WHERE id = ${other}`)
    await same('a page in the trash', s.bob, s.inbox.bob, other, far, [])
    await db.execute(sql`UPDATE pages SET deleted_at = NULL WHERE id = ${other}`)
    await db.execute(sql`UPDATE workspaces SET two_factor_required_at = now() - interval '9 days', two_factor_grace_days = 1 WHERE id = ${s.ws}`)
    await same('closed until two-step verification is on', s.bob, s.inbox.bob, s.id, root, [])
    await same('closed, a guest', s.gus, s.inbox.gus, s.id, root, [])
    await db.execute(sql`UPDATE workspaces SET two_factor_required_at = NULL, deleted_at = now() WHERE id = ${s.ws}`)
    await same('a deleted workspace', s.bob, s.inbox.bob, s.id, root, [])
    await db.execute(sql`UPDATE workspaces SET deleted_at = NULL WHERE id = ${s.ws}`)
    await db.execute(sql`DELETE FROM page_grants WHERE user_id = ${s.gus.id}`)
    await db.execute(sql`DELETE FROM workspace_members WHERE user_id = ${s.bob.id} AND workspace_id = ${s.ws}`)
    await same('a guest whose invitation was taken back', s.gus, s.inbox.gus, s.id, root, [])
    await same('somebody who left', s.bob, s.inbox.bob, s.id, root, [])
    await s.page(s.ada, 'zz')
    await sleep(1_300)
    assert.deepEqual([s.inbox.bob, s.inbox.gus].flatMap((t) => t.told), [])
  })

  it('somebody who left, and a guest whose invitation was taken back, hear nothing of the threads they followed', async () => {
    const s = await scene()
    const root = await comment(s.id, s.ada.id)
    for (const u of [s.bob, s.gus]) await db.execute(sql`INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) VALUES (${u.id}, ${root}, ${s.id}, ${s.ws}, 'auto')`)
    await ok(s.ada, 'DELETE', `/workspaces/${s.ws}/members/${s.bob.id}`)
    await ok(s.ada, 'DELETE', `/pages/${s.id}/access/${s.gus.id}`)
    for (const u of [s.bob, s.gus]) assert.equal((await apps.app.inject({ method: 'GET', url: `/api/pages/${s.id}`, headers: { cookie: u.cookie } })).statusCode, 404)
    await settle(s.inbox.bob, s.inbox.gus)
    await db.execute(sql`INSERT INTO comments (page_id, block_id, thread_id, author_id, body) VALUES (${s.id}, 'b', ${root}, ${s.ada.id}, 'zzwords')`)
    const asked = await comment(s.id, s.ada.id)
    await db.execute(sql`INSERT INTO comment_questions (thread_id, user_id, connection, others) VALUES (${asked}, ${s.ada.id}, 'token:x', ARRAY[${s.bob.id}]::uuid[])`)
    await sleep(2_300)
    assert.deepEqual([s.inbox.bob, s.inbox.gus].map((t) => t.told), [[], []])
  })

  it('what somebody kept of a page that was hidden from them since goes with it unheard', async () => {
    const s = await scene()
    const role = (await ok(s.ada, 'POST', `/workspaces/${s.ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.bob.id}/roles`, { roleIds: [role] })
    const make = async (title: string) => {
      const id = await s.page(s.ada, title)
      const t = await comment(id, s.ada.id)
      for (const u of [s.bob, s.cid]) {
        await ok(u, 'POST', '/later', { kind: 'page', pageId: id })
        await db.execute(sql`INSERT INTO thread_follows (user_id, thread_id, page_id, workspace_id, source) VALUES (${u.id}, ${t}, ${id}, ${s.ws}, 'auto')`)
        await db.execute(sql`INSERT INTO notifications (user_id, type, page_id, actor_id) VALUES (${u.id}, 'doc_mention', ${id}, ${s.ada.id})`)
      }
      return id
    }
    const [limited, priv, kept] = [await make('zzlimited'), await make('zzprivate'), await make('zzkept')]
    await ok(s.ada, 'PUT', `/pages/${limited}/limit`, { roleIds: [role] })
    await db.execute(sql`UPDATE pages SET scope = 'private' WHERE id = ${priv}`)
    await s.settle()
    await db.execute(sql`DELETE FROM pages WHERE id = ${priv}`)
    await db.execute(sql`DELETE FROM pages WHERE id = ${limited}`)
    await until(() => ['later', 'threads', 'notifications'].every((k) => s.inbox.bob.heard().includes(k)), 'bob, who saw the limited one')
    await sleep(1_300)
    assert.deepEqual(s.inbox.cid.told, [])
    await s.settle()
    await db.execute(sql`DELETE FROM pages WHERE id = ${kept}`)
    await until(() => ['later', 'threads', 'notifications'].every((k) => s.inbox.cid.heard().includes(k)), 'cid, of a page they saw')
  })

  it('`access` is for those who lost or gained sight of a page, not for what happens in a folder they never saw', async () => {
    const s = await scene()
    const role = (await ok(s.ada, 'POST', `/workspaces/${s.ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.bob.id}/roles`, { roleIds: [role] })
    const folder = await s.page(s.ada, 'Folder')
    const open = await s.page(s.ada, 'Open')
    await ok(s.ada, 'PUT', `/pages/${folder}/limit`, { roleIds: [role] })
    const access = (t: Tab) => t.told.some((m) => m.t === 'access')
    const { bumpAcl } = await import('./aclVersion')
    const judge = () => db.transaction((tx) => bumpAcl(tx, s.ws))
    const unheard = async (what: string, run: () => Promise<unknown>) => {
      await s.settle()
      await run()
      await judge()
      await sleep(1_300)
      assert.deepEqual([s.inbox.cid, s.inbox.gus].flatMap((t) => t.told), [], what)
    }
    const heard = async (what: string, run: () => Promise<unknown>) => {
      await s.settle()
      await run()
      await until(() => access(s.inbox.cid), what)
    }
    let made = ''
    await unheard('made, thrown away and taken back', async () => {
      made = await s.page(s.ada, 'zznew', { parentId: folder })
      await ok(s.ada, 'DELETE', `/pages/${made}`)
      await ok(s.ada, 'POST', `/pages/${made}/restore`)
    })
    await unheard('the same, with time in between', async () => {
      const id = await s.page(s.ada, 'zznew', { parentId: folder })
      await sleep(1_300)
      await ok(s.ada, 'DELETE', `/pages/${id}`)
      await ok(s.ada, 'POST', `/pages/${id}/restore`)
    })
    await unheard('gone for good', () => db.execute(sql`DELETE FROM pages WHERE id = ${made}`))
    await unheard('from Private into the folder', async () => {
      const id = await s.page(s.ada, 'zzmine', { scope: 'private' })
      await judge()
      await sleep(1_300)
      await db.execute(sql`UPDATE pages SET scope = 'shared', parent_id = ${folder} WHERE id = ${id}`)
    })
    await heard('a page they saw is moved in', () => ok(s.ada, 'PATCH', `/pages/${open}`, { parentId: folder }))
    await heard('a new page they saw for a while is limited', async () => {
      const id = await s.page(s.ada, 'Fresh')
      await sleep(1_300)
      await ok(s.ada, 'PUT', `/pages/${id}/limit`, { roleIds: [role] })
    })
    await heard('a new page is limited in the same moment', async () => {
      const id = await s.page(s.ada, 'Fresher')
      await ok(s.ada, 'PUT', `/pages/${id}/limit`, { roleIds: [role] })
    })
    await heard('they get the role', () => ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.cid.id}/roles`, { roleIds: [role] }))
    await heard('a new page made while they had it, and the role taken', async () => {
      await s.page(s.ada, 'zzours', { parentId: folder })
      await ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.cid.id}/roles`, { roleIds: [] })
    })
  })

  it('a page of some roles that goes to others: those who saw it read their list again, the rest hear nothing', async () => {
    const s = await scene()
    const newRole = async (name: string) => (await ok(s.ada, 'POST', `/workspaces/${s.ws}/roles`, { name })).role.id as string
    const give = (u: U, roleIds: string[]) => ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${u.id}/roles`, { roleIds })
    const [execs, others] = [await newRole('Execs'), await newRole('Others')]
    await give(s.bob, [execs])
    const folder = async (title: string, role: string) => {
      const id = await s.page(s.ada, title)
      await ok(s.ada, 'PUT', `/pages/${id}/limit`, { roleIds: [role] })
      return id
    }
    const from = await folder('From', execs)
    const to = await folder('To', others)
    let bob = s.inbox.bob
    const rest = [s.inbox.cid, s.inbox.gus]
    const again = (t: Tab) => t.told.some((m) => m.t === 'access') || t.heard().includes('pages')
    const make = (title = 'zznew') => s.page(s.ada, title, { parentId: from })
    const listed = async (u: U, id: string) => JSON.stringify(await ok(u, 'GET', `/workspaces/${s.ws}/pages`)).includes(id)
    const failed: string[] = []
    const step = async (what: string, run: () => Promise<string>) => {
      const id = await run()
      await until(() => again(bob), what, 4_000).catch(() => failed.push(`${what}: who saw it is not told`))
      await sleep(1_300)
      if (rest.some((t) => t.told.length)) failed.push(`${what}: told to who never saw it: ${JSON.stringify(rest.map((t) => t.told))}`)
      assert.equal(await listed(s.bob, id), false, what)
      await settle(bob, ...rest)
    }
    const limit = (id: string) => ok(s.ada, 'PUT', `/pages/${id}/limit`, { roleIds: [others] }).then(() => id)
    const move = (id: string) => ok(s.ada, 'PATCH', `/pages/${id}`, { parentId: to }).then(() => id)
    for (const [who, roles] of [['without a role', []], ['with the other role', [others]]] as const) {
      await give(s.cid, [...roles])
      for (const [how, act] of [['limited', limit], ['moved', move]] as const) {
        const id = await make()
        await settle(bob, ...rest)
        assert.ok(await listed(s.bob, id))
        await step(`${how}, cid ${who}`, () => act(id))
        await step(`${how} in the same moment, cid ${who}`, async () => act(await make()))
      }
    }
    // nobody has judged bob since the server began: he comes after the last change of access
    const late = await h.makeUser('Late')
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${s.ws}, ${late.id}, 'member')`)
    await give(late, [execs])
    const old = [await make('zzold'), await make('zzolder')]
    await settle(bob, ...rest)
    bob = openTab(late, `inbox:${late.id}`)
    await settle(bob, ...rest)
    s.bob = late
    await step('moved, and he was not judged before', () => move(old[0]))
    await step('limited', () => limit(old[1]))
    // a copy keeps the limits of the original: nobody else ever saw it
    await ok(s.ada, 'POST', `/pages/${from}/duplicate`, {})
    await sleep(2_600)
    if (rest.some((t) => t.told.length)) failed.push(`copied: told to who never saw it: ${JSON.stringify(rest.map((t) => t.told))}`)
    assert.deepEqual(failed, [])
  })

  it('a page somebody does not see is written, renamed, made and trashed: not a byte reaches them, by message or by list', async () => {
    const s = await scene()
    const role = (await ok(s.ada, 'POST', `/workspaces/${s.ws}/roles`, { name: 'Execs' })).role.id as string
    await ok(s.ada, 'PUT', `/workspaces/${s.ws}/members/${s.bob.id}/roles`, { roleIds: [role] })
    const shut = await s.page(s.ada, 'Shut')
    await ok(s.ada, 'PUT', `/pages/${shut}/limit`, { roleIds: [role] })
    const own = await s.page(s.ada, 'Own', { scope: 'private' })
    await s.settle()
    const { rev } = await ok(s.cid, 'GET', `/workspaces/${s.ws}/pages?since=0`)
    const ask = (tag?: string) => apps.app.inject({ method: 'GET', url: `/api/workspaces/${s.ws}/pages?since=${rev}`, headers: { cookie: s.cid.cookie, ...(tag ? { 'if-none-match': tag } : {}) } })
    const tag = String((await ask()).headers.etag)
    for (const id of [own, shut]) {
      await ok(s.ada, 'POST', `/pages/${id}/content`, { mode: 'append', markdown: 'zz' })
      await ok(s.ada, 'PATCH', `/pages/${id}`, { title: 'zz' })
      await s.page(s.ada, 'zz', { parentId: id })
      await ok(s.ada, 'DELETE', `/pages/${id}`)
    }
    await until(() => s.inbox.bob.heard().includes('pages'), 'who sees the limited one')
    await sleep(2_600)
    assert.deepEqual([s.inbox.cid.told, s.inbox.gus.told], [[], []])
    const r = await ask(tag)
    assert.deepEqual([r.statusCode, r.body], [304, ''])
  })

  it('no message names a page, a person or a word', async () => {
    const s = await scene()
    const id = await s.page(s.ada, 'zztitle')
    await ok(s.ada, 'POST', `/pages/${s.id}/comments`, { blockId: 'b', body: 'zzsaid', mentionUserIds: [s.bob.id] })
    await sleep(2_500)
    const text = JSON.stringify(s.all.flatMap((t) => t.told))
    assert.ok(text.includes('"changed"') && text.includes('"comments"'), text)
    for (const word of ['zz', id, s.id, s.ada.id, s.bob.id, 'Ada']) assert.ok(!text.includes(word), `${word} in ${text}`)
  })

  it('joining and leaving a workspace: the person hears of it, and of it no more', async () => {
    const s = await scene()
    const other = (await h.makeWorkspace(s.ada, [])).id
    await s.settle()
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${other}, ${s.bob.id}, 'member')`)
    await until(() => s.inbox.bob.told.some((m) => m.ws?.includes(other)), 'joined')
    await s.settle()
    await db.execute(sql`DELETE FROM workspace_members WHERE workspace_id = ${other} AND user_id = ${s.bob.id}`)
    await until(() => s.inbox.bob.told.some((m) => m.ws?.includes(other)), 'left')
    await s.settle()
    await ok(s.ada, 'POST', '/pages', { workspaceId: other, title: 'zz' })
    await sleep(1_500)
    assert.deepEqual(s.inbox.bob.told, [])
  })

  it('a stream of small edits is told once in a while, not each time', async () => {
    const s = await scene()
    for (let i = 0; i < 12; i++) {
      await db.execute(sql`UPDATE pages SET updated_at = now() WHERE id = ${s.id}`)
      await sleep(500)
    }
    const times = () => s.inbox.bob.heard().filter((k) => k === 'pages').length
    assert.ok(times() <= 1, String(times()))
    // the last edit is not left out
    await until(() => times() > 0, 'word of the edits', 25_000)
  })

  it('looks that fail for a while: the screens are told to ask by themselves, and later what they missed', async () => {
    const s = await scene()
    const broken = mock.method(db, 'execute', () => Promise.reject(new Error('the database is away')))
    const quiet = mock.method(console, 'error', () => {})
    await until(() => s.all.every((t) => t.live()?.length === 0), 'the promise taken back', 15_000)
    broken.mock.restore()
    quiet.mock.restore()
    await comment(s.id, s.ada.id)
    await until(() => s.all.every((t) => !!t.live()?.length) && s.doc.bob.heard().includes('comments'), 'watched again')
  })

  it('a line that drops is watched again', async () => {
    const s = await scene()
    const t = s.doc.bob
    t.socket.disconnect()
    await sleep(300)
    await comment(s.id, s.ada.id)
    // the client asks for everything when it is told `live` again (liveNotices.test.ts); from there on changes are announced
    t.socket.connect()
    await until(() => !!t.live(), 'watched again')
    t.told.length = 0
    await comment(s.id, s.ada.id)
    await until(() => t.heard().includes('comments'), 'the next one')
  })
})
