// [db] GET /workspaces/:id/pages?since=… (docs/adr/3155-*, 3156-*): the last list and what changed since make up the whole list, for
// every viewer, whatever happened in between; and nothing of it moves with a page the viewer does not see. SEED repeats a run.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageListDelta.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-listdelta-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'

import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { applyListDelta } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL
/* eslint-disable @typescript-eslint/no-explicit-any */

describe('[db] what changed in the list of pages since the last answer', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { pageLists } = await import('./collectionDelta')
  const apps = await (await import('./sweepKit')).sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  const send = (u: U, method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    (/\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app).inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie, ...headers }, payload: payload as object })
  const ok = async (u: U, method: string, url: string, payload?: unknown): Promise<any> => {
    const r = await send(u, method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : null
  }
  /** ann owns it and has the role; bob gets and loses it; cid never has it; gil is a guest of one folder. */
  let ann: U
  let bob: U
  let cid: U
  let gil: U
  let ws: string
  let role: string
  let folder: string
  let shut: string
  let own: string
  let ids: string[]
  const page = async (title: string, extra: object = {}): Promise<string> => (await ok(ann, 'POST', '/pages', { workspaceId: ws, kind: 'doc', title, ...extra })).page.id
  const write = (id: string) => ok(ann, 'POST', `/pages/${id}/content`, { mode: 'append', markdown: 'one more line' })
  const list = (u: U, since?: string) => ok(u, 'GET', `/workspaces/${ws}/pages${since === undefined ? '' : `?since=${since}`}`)
  const give = (u: U, roleIds: string[]) => ok(ann, 'PUT', `/workspaces/${ws}/members/${u.id}/roles`, { roleIds })

  before(async () => {
    ;[ann, bob, cid, gil] = await Promise.all(['Ann', 'Bob', 'Cid', 'Gil'].map((n) => h.makeUser(n)))
    ws = (await h.makeWorkspace(ann, [bob, cid], 'Acme')).id
    role = (await ok(ann, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id
    folder = await page('Folder', { kind: 'folder' })
    shut = await page('Execs only', { kind: 'folder' })
    await ok(ann, 'PUT', `/pages/${shut}/limit`, { roleIds: [role] })
    own = await page('Own', { scope: 'private' })
    ids = []
    for (let i = 0; i < 24; i++) ids.push(await page(`Page ${i}`, { parentId: [null, folder, shut][i % 3] }))
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${folder}, ${gil.id}, 'view')`)
  })
  beforeEach(() => give(bob, [role]))

  /** A tab: asks with what it has, and counts what came whole. */
  function tab(u: U) {
    const t = {
      u,
      rev: '0',
      pages: [] as any[],
      whole: 0,
      bytes: 0,
      async ask() {
        const r = await send(u, 'GET', `/workspaces/${ws}/pages?since=${t.rev}`)
        assert.equal(r.statusCode, 200, r.body)
        t.bytes += r.body.length
        const a = r.json()
        const now = a.delta ? applyListDelta(t.pages, t.rev, a.delta) : a.pages
        if (!a.delta) t.whole++
        assert.ok(now, `${u.name}: the parts fit`)
        t.pages = now
        t.rev = a.rev
        return a
      },
      has: (id: string) => t.pages.find((p) => p.id === id),
    }
    return t
  }

  it('without `since` the answer is the one of before', async () => {
    const r = await list(ann)
    assert.deepEqual(Object.keys(r), ['pages'])
    const { rev, ...whole } = await list(ann, '0')
    assert.match(rev, /^[\w-]{20,40}$/)
    assert.deepEqual(whole, r)
    assert.equal((await send(ann, 'GET', `/workspaces/${ws}/pages?since=${'x'.repeat(65)}`)).statusCode, 400)
  })

  it('while somebody writes, the list never comes whole again: the one page with its new time', async () => {
    const tabs = [ann, bob, cid, gil].map(tab)
    for (const t of tabs) await t.ask()
    const doc = ids[1] // in the folder all of them see
    for (let i = 0; i < 4; i++) {
      const had = tabs[0].has(doc).updatedAt
      await write(doc)
      for (const t of tabs) {
        const a = await t.ask()
        assert.deepEqual([a.delta.rows.map((p: any) => p.id), a.delta.at, a.delta.gone, a.delta.order], [[doc], {}, [], undefined])
        assert.ok(t.has(doc).updatedAt > had, 'the time of the edit')
      }
    }
    assert.deepEqual(tabs.map((t) => t.whole), [1, 1, 1, 1])
  })

  it('made, renamed, moved, limited, taken to Private, trashed: who sees it gets it, and who does not any more loses it at once', async () => {
    const [b, c] = [tab(bob), tab(cid)]
    await b.ask()
    await c.ask()
    const id = await page('Fresh')
    const step = async (what: string, run: () => Promise<unknown>, bobSees: ((p: any) => unknown) | null, cidSees: ((p: any) => unknown) | null) => {
      await run()
      for (const [t, sees] of [[b, bobSees], [c, cidSees]] as const) {
        await t.ask()
        assert.ok(sees ? sees(t.has(id) ?? {}) : !t.has(id), `${what}: ${t.u.name}`)
        assert.deepEqual(t.pages, (await list(t.u)).pages, `${what}: ${t.u.name}, all of it`)
      }
    }
    const there = (p: any) => p.id === id
    await step('made', async () => {}, there, there)
    await step('renamed', () => ok(ann, 'PATCH', `/pages/${id}`, { title: 'Other name' }), (p) => p.title === 'Other name', (p) => p.title === 'Other name')
    await step('icon', () => ok(ann, 'PATCH', `/pages/${id}`, { icon: '📌' }), (p) => p.icon === '📌', (p) => p.icon === '📌')
    await step('moved', () => ok(ann, 'PATCH', `/pages/${id}`, { parentId: folder }), (p) => p.parentId === folder, (p) => p.parentId === folder)
    await step('limited', () => ok(ann, 'PUT', `/pages/${id}/limit`, { roleIds: [role] }), (p) => p.limited && p.limitedTo?.[0] === 'Execs', null)
    await step('written while limited', () => write(id), there, null)
    await step('the role taken', () => give(bob, []), null, null)
    await step('the role given', () => give(bob, [role]), there, null)
    await step('open again', () => ok(ann, 'PUT', `/pages/${id}/limit`, { roleIds: null }), (p) => p.id === id && !p.limited, there)
    await step('moved into the limited folder', () => ok(ann, 'PATCH', `/pages/${id}`, { parentId: shut }), there, null)
    await step('and out: it keeps the limit', () => ok(ann, 'PATCH', `/pages/${id}`, { parentId: null }), there, null)
    const [kept] = (await ok(ann, 'GET', `/pages/${id}/limit`)).limit.kept
    await step('the kept limit dropped', () => ok(ann, 'PUT', `/pages/${id}/limit`, { drop: kept.id }), there, there)
    await step('taken to Private', () => ok(ann, 'PATCH', `/pages/${id}`, { scope: 'private' }), null, null)
    await step('shared again', () => ok(ann, 'PATCH', `/pages/${id}`, { scope: 'shared' }), there, there)
    await step('trashed', () => ok(ann, 'DELETE', `/pages/${id}`), null, null)
    assert.equal(c.whole, 1, 'all of that in parts')
  })

  it('what happens to pages somebody does not see changes no byte of their answer, nor its tag', async () => {
    const all = async (u: U, tags?: string[]) => {
      const urls = [`/workspaces/${ws}/pages`, `/workspaces/${ws}/pages?since=0`, `/workspaces/${ws}/pages?since=${(await list(u, '0')).rev}`]
      return Promise.all(urls.map(async (url, i) => {
        const r = await send(u, 'GET', url, undefined, tags ? { 'if-none-match': tags[i] } : {})
        return { status: r.statusCode, body: r.body, etag: String(r.headers.etag) }
      }))
    }
    const people = [cid, gil]
    const had = await Promise.all(people.map((u) => all(u)))
    const hidden = ids[2]
    const steps: [string, () => Promise<unknown>][] = [
      ['a private page written', () => write(own)],
      ['a private page renamed', () => ok(ann, 'PATCH', `/pages/${own}`, { title: 'zz' })],
      ['a private page made', () => page('zz', { scope: 'private' })],
      ['a limited page written', () => write(hidden)],
      ['a limited page renamed', () => ok(ann, 'PATCH', `/pages/${hidden}`, { title: 'zz' })],
      ['a page made in the limited folder', () => page('zz', { parentId: shut })],
      ['a limited page trashed', () => ok(ann, 'DELETE', `/pages/${hidden}`)],
      ['a role taken from someone else', () => give(bob, [])],
    ]
    for (const [what, run] of steps) {
      await run()
      for (const [i, u] of people.entries()) {
        assert.deepEqual(await all(u), had[i], `${what}: ${u.name}`)
        for (const r of await all(u, had[i].map((x) => x.etag))) assert.deepEqual([r.status, r.body], [304, ''], `${what}: ${u.name}`)
      }
    }
  })

  it('a connection is not told that something it cannot see was hidden from AI', async () => {
    const { secret } = await ok(bob, 'POST', '/tokens', { name: 'list', expiresInDays: 30, access: 'write', range: { kind: 'all' } })
    const ask = async (since: string): Promise<any> => {
      const r = await apps.app.inject({ method: 'GET', url: `/api/workspaces/${ws}/pages?since=${since}`, headers: { authorization: `Bearer ${secret}` } })
      assert.equal(r.statusCode, 200, r.body)
      return r.json()
    }
    const first = await ask('0')
    const same = await ask(first.rev)
    assert.ok(same.delta)
    // somebody else's private page, the first one anywhere with a rule
    await ok(ann, 'PUT', `/pages/${own}/ai-access`, { level: 'none' })
    assert.deepEqual(await ask(first.rev), same, 'the same part as before, not all of it once')
    // one it does see goes, by name
    await ok(ann, 'PUT', `/pages/${ids[0]}/ai-access`, { level: 'none' })
    const less = await ask(first.rev)
    assert.deepEqual([less.delta?.gone, less.delta?.rows], [[ids[0]], []])
    await ok(ann, 'PUT', `/pages/${ids[0]}/ai-access`, { level: null })
    await ok(ann, 'PUT', `/pages/${own}/ai-access`, { level: null })
    assert.deepEqual(await ask(less.rev).then((a) => a.delta?.rows.map((p: any) => p.id)), [ids[0]])
  })

  it('what is remembered stays within its limit, also with many short lists', async () => {
    const { pagesSince } = await import('./collectionDelta')
    pageLists.clear()
    const row = { id: ids[0] } as never
    ;(await import('node:v8')).setFlagsFromString('--expose_gc')
    const gc = (await import('node:vm')).runInNewContext('gc') as () => void
    const held = async () => {
      for (let i = 0; i < 3; i++) {
        gc()
        await new Promise((r) => setTimeout(r, 20))
      }
      return process.memoryUsage().arrayBuffers
    }
    const before = await held()
    // something else takes from the shared pool in between, as everywhere in a server
    const other: Buffer[] = []
    for (let i = 0; i < 40_000; i++) {
      pagesSince(`viewer ${i}`, '0', { pages: [row] })
      other[i % 100] = Buffer.allocUnsafe(1500)
    }
    const kept = (await held()) - before
    assert.ok(kept < 16 * 1024 * 1024, `${Math.round(kept / 1024 / 1024)} MB of buffers`)
    pageLists.clear()
  })

  it('missed something, came back late, restarted: all of it, and right', async () => {
    const t = tab(bob)
    await t.ask()
    const first = { rev: t.rev, pages: t.pages }
    await write(ids[1])
    await t.ask()
    const later = { rev: t.rev, pages: t.pages }
    // an older answer comes to be what the tab has: the changes are counted from that one
    Object.assign(t, first)
    await t.ask()
    assert.deepEqual(t.pages, later.pages)
    // changes counted from another answer than the tab has are refused
    const d = (await list(bob, first.rev)).delta
    assert.equal(applyListDelta(later.pages, later.rev, d), null)
    // what somebody else was sent says nothing
    assert.ok((await list(cid, t.rev)).pages, 'whole for another person')
    await page('While it was away')
    pageLists.clear()
    const n = t.whole
    await t.ask()
    assert.equal(t.whole, n + 1)
    assert.deepEqual(t.pages, (await list(bob)).pages)
    // no member any more: no answer at all
    await db.execute(sql`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${bob.id}`)
    assert.equal((await send(bob, 'GET', `/workspaces/${ws}/pages?since=${t.rev}`)).statusCode, 403)
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${bob.id}, 'member')`)
  })

  const SEED = Number(process.env.SEED ?? 7)
  it(`random changes, four viewers (seed ${SEED})`, async () => {
    let x = SEED
    // the upper bits: the lower ones of this kind of generator only take turns
    const rnd = (n: number) => Math.floor(((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648) * n)
    const live = [...ids.filter((id) => id !== ids[2])]
    const any = () => live[rnd(live.length)]
    const steps: Record<string, () => Promise<unknown>> = {
      write: () => write(any()),
      title: () => ok(ann, 'PATCH', `/pages/${any()}`, { title: `T${rnd(1000)}` }),
      add: async () => live.push(await page(`New ${rnd(1000)}`, { parentId: [null, folder, shut][rnd(3)] })),
      trash: async () => live.length > 15 && ok(ann, 'DELETE', `/pages/${live.splice(rnd(live.length), 1)[0]}`),
      drag: () => ok(ann, 'PATCH', `/pages/${any()}`, { sortOrder: rnd(20_000) }),
      move: () => ok(ann, 'PATCH', `/pages/${any()}`, { parentId: [null, folder, shut][rnd(3)] }),
      limit: () => ok(ann, 'PUT', `/pages/${any()}/limit`, { roleIds: rnd(2) ? [role] : null }),
      role: () => give(bob, rnd(2) ? [role] : []),
      byTitle: () => ok(ann, 'PUT', `/workspaces/${ws}/root-sort`, { section: 'shared', childSort: rnd(2) ? 'title' : 'manual' }),
      pin: () => db.execute(sql`UPDATE pages SET pinned = NOT pinned WHERE id = ${any()}`),
      hidden: () => write(own),
    }
    const names = Object.keys(steps)
    const tabs = [ann, bob, cid, gil].map(tab)
    for (const t of tabs) await t.ask()
    for (let k = 0; k < 100; k++) {
      const what: string[] = []
      for (let i = rnd(3); i >= 0; i--) {
        what.push(names[rnd(names.length)])
        // a move or a limit may be refused where the page stands now: nothing changed then
        await steps[what.at(-1)!]().catch((e) => assert.match(String(e), /40[0-9]/))
      }
      for (const t of tabs) {
        if (rnd(3) === 0) continue // looks again later
        await t.ask()
        assert.deepEqual(t.pages, (await list(t.u)).pages, `step ${k} (${what}), ${t.u.name}`)
      }
    }
    const whole = tabs.reduce((s, t) => s + t.whole, 0)
    assert.ok(whole < 60, `${whole} of about 270 came whole`)
  })
})
