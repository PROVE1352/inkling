// Six people, five roles, two hundred pages, and thousands of mixed changes by all of them (docs/adr/3012-*, 3014-*). After
// every change the server's two conditions (the list, and one page at a time) and what the database stores are compared with
// limitRules.ts, which works the rules out by itself; every so often so is every reading way there is a list for.
// Run: cd apps/server && DATABASE_URL=postgres://… [LIMIT_STEPS=6000] [LIMIT_SEED=7] npx tsx --test src/pageLimitsRandom.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limits-random-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { World } from './limitRules'

const HAS_DB = !!process.env.DATABASE_URL
const STEPS = Number(process.env.LIMIT_STEPS ?? 600)
const SEED = Number(process.env.LIMIT_SEED ?? 20261225)

describe('[db] random changes of roles, limits and places', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const kit = await import('./sweepKit')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { pages } = await import('./db/schema')
  const { visibleTo } = await import('./pageDto')
  const { peopleScopeFor, runAsGuest } = await import('./pageGrants')
  const apps = await kit.sweepApps()
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps.close()
    await closeDb()
  })

  let state = SEED
  const rnd = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * n)
  }
  const one = <T,>(xs: readonly T[]): T => xs[rnd(xs.length)]

  it(`${STEPS} changes: who sees what is what the rules say`, async () => {
    const w = new World()
    const users = Object.fromEntries(await Promise.all(['Owner', 'Admin', 'Kim', 'Lee', 'Park', 'Guest'].map(async (n) => [n, await h.makeUser(n)] as const)))
    const people = Object.values(users)
    const byId = new Map(people.map((u) => [u.id, u]))
    const ws = (await h.makeWorkspace(users.Owner, [users.Admin, users.Kim, users.Lee, users.Park])).id
    await db.execute(sql`UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ${ws} AND user_id = ${users.Admin.id}`)
    for (const [n, u] of Object.entries(users)) w.part.set(u.id, n === 'Owner' ? 'owner' : n === 'Admin' ? 'admin' : n === 'Guest' ? 'guest' : 'member')
    for (const u of people) w.has.set(u.id, new Set())
    const members = people.filter((u) => u !== users.Guest)

    const call = async (u: (typeof people)[number], method: string, url: string, payload?: unknown) => {
      const a = /\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app
      const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
      assert.ok(r.statusCode < 500, `${method} ${url}: ${r.body}`)
      return { ok: r.statusCode < 300, status: r.statusCode, body: r.body && String(r.headers['content-type']).includes('json') ? r.json() : null }
    }

    const roles: string[] = []
    const makeRole = async () => {
      const r = await call(users.Owner, 'POST', `/workspaces/${ws}/roles`, { name: `R${w.tick()}` })
      roles.push(r.body.role.id)
    }
    for (let i = 0; i < 5; i++) await makeRole()

    // two hundred pages, by all members; a database with rows is among them
    const word = new Map<string, string>()
    const add = async () => {
      const by = one(members)
      const spots = [...w.pages.values()].filter((p) => !p.deleted && !p.priv && w.sees(by.id, p.id) && w.path(p.id).length < 8)
      const parent = spots.length && rnd(5) ? one(spots).id : null
      const n = `qz${w.tick()}w`
      const kind = rnd(12) === 0 ? 'folder' : rnd(20) === 0 ? 'collection' : 'doc'
      const r = await call(by, 'POST', '/pages', { workspaceId: ws, title: n, kind, ...(parent ? { parentId: parent } : {}) })
      if (!r.ok) return assert.equal(r.status, 403, JSON.stringify(r.body)) // a level or a lock, never a surprise
      w.pages.set(r.body.page.id, { id: r.body.page.id, parent, author: by.id, priv: false, deleted: false, limits: [] })
      word.set(r.body.page.id, n)
    }
    while (w.pages.size < 200) await add()
    await db.execute(sql`INSERT INTO page_texts (page_id, text) SELECT id, title || ' body' FROM pages WHERE workspace_id = ${ws} ON CONFLICT (page_id) DO UPDATE SET text = EXCLUDED.text`)

    const history: string[] = []
    const say = (s: string) => {
      history.push(s)
      if (history.length > 25) history.shift()
    }

    /** What the server took and what it refused, by kind: a run in which nothing happens proves nothing. */
    const did: Record<string, [number, number]> = {}
    const count = (what: string, ok: boolean) => void (did[what.split(' ')[0]] ??= [0, 0])[ok ? 0 : 1]++

    /** One random change by a random person; the model follows only what the server took. */
    const change = async (): Promise<void> => {
      const who = one(people)
      const all = [...w.pages.values()]
      const page = one(all)
      const name = `${byId.get(who.id)!.name} ${word.get(page.id)}`
      const seen = w.sees(who.id, page.id)
      const took = (what: string, r: { ok: boolean; status: number }, then: () => void) => {
        say(`${what} by ${name}: ${r.status}`)
        count(what, r.ok)
        if (!r.ok) return
        assert.ok(seen, `${what}: ${name} does it on a page they do not see`)
        then()
      }
      const x = rnd(100)
      if (x < 18) {
        // give or take roles
        const to = one(members)
        const next = roles.filter(() => rnd(3) === 0)
        const r = await call(users.Owner, 'PUT', `/workspaces/${ws}/members/${to.id}/roles`, { roleIds: next })
        assert.ok(r.ok, JSON.stringify(r.body))
        say(`roles of ${to.name}: ${next.length}`)
        count('roles', true)
        w.has.set(to.id, new Set(next))
      } else if (x < 34) {
        const next = rnd(4) === 0 ? null : [one(roles), ...(rnd(2) ? [one(roles)] : [])]
        took(`limit ${next?.length ?? 'none'}`, await call(who, 'PUT', `/pages/${page.id}/limit`, { roleIds: next && [...new Set(next)] }), () => {
          page.limits = page.limits.filter((l) => l.kept)
          if (next) page.limits.push({ key: 'own', kept: false, roles: new Set(next), since: w.tick() })
        })
      } else if (x < 40) {
        const has = all.filter((p) => p.limits.some((l) => l.kept) && !p.deleted && !p.priv)
        if (!has.length) return
        const p = one(has)
        const kept = p.limits.filter((l) => l.kept)
        const shown = (await call(users.Owner, 'GET', `/pages/${p.id}/limit`)).body.limit.kept as { id: string; roleIds: string[] }[]
        assert.equal(shown.length, kept.length, `kept limits of ${word.get(p.id)}`)
        const gone = one(shown)
        assert.ok((await call(users.Owner, 'PUT', `/pages/${p.id}/limit`, { drop: gone.id })).ok)
        say(`drop kept of ${word.get(p.id)}`)
        count('drop', true)
        // several with the same roles: both sides have them oldest first
        const key = (ids: Iterable<string>) => [...ids].sort().join()
        const nth = shown.filter((l) => key(l.roleIds) === key(gone.roleIds)).findIndex((l) => l.id === gone.id)
        const it = kept.filter((l) => key(l.roles) === key(gone.roleIds)).sort((a, b) => a.since - b.since)[nth]
        p.limits.splice(p.limits.indexOf(it), 1)
      } else if (x < 62) {
        const spots = all.filter((p) => !p.deleted && w.sees(who.id, p.id) && p.priv === page.priv)
        const to = rnd(4) === 0 ? null : (one(spots.length ? spots : [page]).id as string | null)
        took(`move to ${to ? word.get(to) : 'top'}`, await call(who, 'PATCH', `/pages/${page.id}`, { parentId: to }), () => w.move(page.id, to))
      } else if (x < 70) {
        took('trash', await call(who, 'DELETE', `/pages/${page.id}`), () => w.trash(page.id))
      } else if (x < 80) {
        const bin = all.filter((p) => p.deleted)
        if (!bin.length) return
        const p = one(bin)
        const could = w.sees(who.id, p.id)
        const r = await call(who, 'POST', `/pages/${p.id}/restore`)
        say(`restore ${word.get(p.id)} by ${who.name}: ${r.status}`)
        count('restore', r.ok)
        if (r.ok) {
          assert.ok(could, 'restored a page one does not see')
          w.restore(p.id)
        }
      } else if (x < 83) {
        const bin = all.filter((p) => p.deleted)
        if (!bin.length || w.pages.size < 150) return
        const p = one(bin)
        const r = await call(who, 'DELETE', `/pages/${p.id}/purge`)
        say(`purge ${word.get(p.id)} by ${who.name}: ${r.status}`)
        count('purge', r.ok)
        if (r.ok) w.purge(p.id)
      } else if (x < 91) {
        const to = one(people)
        const level = one(['view', 'edit'] as const)
        if (rnd(3)) {
          took(`invite ${to.name}`, await call(who, 'PUT', `/pages/${page.id}/access`, { userId: to.id, level }), () => {
            const now = w.invited.get(page.id) ?? new Map<string, number>()
            w.invited.set(page.id, now)
            // the same level again changes nothing, and so does not date the invitation anew
            if (levels.get(`${page.id}${to.id}`) !== level || !now.has(to.id)) now.set(to.id, w.tick())
            levels.set(`${page.id}${to.id}`, level)
          })
        } else {
          // one that is there, taken back by someone who might: at random hardly any hits
          const there = all.filter((p) => !p.deleted).flatMap((p) => [...(w.invited.get(p.id)?.keys() ?? [])].map((u) => ({ p, u })))
          if (!there.length) return
          const { p, u } = one(there)
          const by = rnd(2) ? who : users.Admin
          const could = w.sees(by.id, p.id)
          const r = await call(by, 'DELETE', `/pages/${p.id}/access/${u}`)
          say(`uninvite ${byId.get(u)!.name} from ${word.get(p.id)} by ${by.name}: ${r.status}`)
          count('uninvite', r.ok)
          if (!r.ok) return
          assert.ok(could, 'took back an invitation to a page one does not see')
          w.invited.get(p.id)!.delete(u)
          levels.delete(`${p.id}${u}`)
        }
      } else if (x < 94) {
        const priv = !page.priv
        if (page.parent) return
        took(priv ? 'private' : 'shared', await call(who, 'PATCH', `/pages/${page.id}`, { scope: priv ? 'private' : 'shared' }), () => {
          for (const p of w.under(page.id)) p.priv = priv
        })
      } else if (x < 95) {
        const i = rnd(roles.length)
        assert.ok((await call(users.Owner, 'DELETE', `/roles/${roles[i]}`)).ok)
        say('a role deleted')
        w.dropRole(roles.splice(i, 1)[0])
        await makeRole()
      } else if (w.pages.size < 210) await add()
    }
    const levels = new Map<string, string>()

    /** The two conditions and what is stored, for everybody and every page. */
    const check = async (at: string) => {
      const ids = [...w.pages.keys()]
      const told = `${at} (seed ${SEED})\n${history.join('\n')}`
      const seen = (await db.execute(sql`
        SELECT p.id, u.id AS person FROM pages p, unnest(${`{${people.map((u) => u.id).join(',')}}`}::uuid[]) AS u(id) WHERE p.workspace_id = ${ws} AND inkling_sees(p.id, u.id)
      `)) as unknown as { id: string; person: string }[]
      const up = new Set(seen.map((s) => s.id + s.person))
      for (const u of people) {
        // the walk up does not ask whether a guest was invited anywhere at all: that is the guest's scope, next to it
        // someone invited to nothing is no guest: the routes turn them away before any list
        // (nor is someone whose every invitation is to a page in the trash)
        const nobody = u === users.Guest && ![...w.invited].some(([id, m]) => m.has(u.id) && w.pages.get(id)?.deleted === false)
        const list = new Set(
          nobody ? [] : (await runAsGuest(await peopleScopeFor(u.id, true, false), () => db.select({ id: pages.id }).from(pages).where(sql`${pages.workspaceId} = ${ws} AND ${visibleTo(u.id)}`))).map((r) => r.id),
        )
        const wrong = ids.filter((id) => w.sees(u.id, id) !== list.has(id) || (u !== users.Guest && w.sees(u.id, id) !== up.has(id + u.id)) || (list.has(id) && !up.has(id + u.id)))
        assert.deepEqual(wrong.map((id) => `${u.name} ${word.get(id)}: rules ${w.sees(u.id, id)}, list ${list.has(id)}, page ${up.has(id + u.id)}`), [], told)
      }
      const rows = (await db.execute(sql`SELECT id, scope, parent_id AS parent, deleted_at IS NOT NULL AS deleted, share_token IS NOT NULL AS link FROM pages WHERE workspace_id = ${ws}`)) as unknown as { id: string; scope: string; parent: string | null; deleted: boolean; link: boolean }[]
      assert.equal(rows.length, w.pages.size, told)
      for (const r of rows) {
        const p = w.pages.get(r.id)!
        assert.deepEqual([r.scope, r.parent, r.deleted], [p.priv ? 'private' : w.path(p.id).some((q) => q.limits.length) ? 'limited' : 'shared', p.parent, p.deleted], `${word.get(p.id)} ${told}`)
      }
    }

    /** Every way that lists pages, asked as each person: exactly the pages they may see, no more and no fewer. */
    const { drainChangeLog } = await import('./context/changeLog')
    const read = async (at: string) => {
      await drainChangeLog()
      const live = [...w.pages.values()]
      const text = async (u: (typeof people)[number], a: (typeof apps)['app'], method: string, url: string, payload?: unknown) => {
        const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload: payload as object } : {}) })
        return r.statusCode === 200 ? r.body : ''
      }
      const named = (s: string) => new Set(s.match(/qz\d+w/g) ?? [])
      for (const u of people) {
        const may = new Set(live.filter((p) => !p.deleted && w.sees(u.id, p.id)).map((p) => word.get(p.id)!))
        const bin = new Set(live.filter((p) => p.deleted && w.sees(u.id, p.id)).map((p) => word.get(p.id)!))
        const both = new Set([...may, ...bin])
        const exact: [string, string, unknown?][] = [['GET', `/workspaces/${ws}/pages`]]
        if (u !== users.Guest) exact.push(['GET', `/workspaces/${ws}/graph`], ['POST', `/workspaces/${ws}/query`, { source: 'TABLE WITHOUT ID file.name FROM "" LIMIT 500' }])
        for (const [m, url, body] of exact) {
          const got = named(await text(u, apps.app, m, url, body))
          // graph and queries leave the rows of databases, folders or canvases out: no page too many is what counts there
          for (const n of got) assert.ok(may.has(n), `${u.name} ${url} shows ${n} ${at}\n${history.join('\n')}`)
          if (url.endsWith('/pages')) assert.deepEqual([...may].filter((n) => !got.has(n)), [], `${u.name} misses pages ${at}`)
        }
        for (const [a, m, url, body] of [
          [apps.app, 'GET', `/workspaces/${ws}/search?q=qz`], [apps.app, 'GET', '/search?q=body'], [apps.app, 'GET', '/context?q=body%20qz'], [apps.app, 'GET', `/workspaces/${ws}/trash`],
          [apps.app, 'GET', `/workspaces/${ws}/activity`], [apps.app, 'GET', '/changes?since=2026-01-01T00:00:00Z'], [apps.app, 'GET', '/catch-up?since=2026-01-01T00:00:00Z&advance=0'],
          [apps.more, 'GET', `/workspaces/${ws}/sync/changes?withheld=1`], [apps.app, 'GET', `/workspaces/${ws}/graph/islands`], [apps.app, 'GET', '/notifications'], [apps.app, 'GET', '/inbox'],
          [apps.more, 'GET', `/workspaces/${ws}/roles`], [apps.app, 'GET', `/workspaces/${ws}/usage`],
        ] as [(typeof apps)['app'], string, string, unknown?][]) {
          for (const n of named(await text(u, a, m, url, body))) assert.ok(both.has(n), `${u.name} ${m} ${url} tells of ${n} ${at}\n${history.join('\n')}`)
        }
        // one page at a time, and the socket's question
        for (let i = 0; i < 15; i++) {
          const p = one(live)
          assert.equal((await call(u, 'GET', `/pages/${p.id}/comments`)).ok, may.has(word.get(p.id)!), `${u.name} opens ${word.get(p.id)} ${at}\n${history.join('\n')}`)
        }
      }
    }

    await check('at the start')
    for (let i = 1; i <= STEPS; i++) {
      await change()
      if (i <= 300 || i % 5 === 0) await check(`after ${i}`)
      if (i % 200 === 0) await read(`after ${i}`)
    }
    await check('at the end')
    await read('at the end')
    const n = [...w.pages.values()].filter((p) => p.limits.length).length
    console.log(`taken / refused: ${Object.entries(did).map(([k, [a, b]]) => `${k} ${a}/${b}`).join(', ')}; ${n} pages with a limit of their own, ${w.pages.size} pages`)
    for (const k of ['roles', 'limit', 'drop', 'move', 'trash', 'restore', 'purge', 'invite', 'uninvite']) assert.ok((did[k]?.[0] ?? 0) >= STEPS / 200, `${k} hardly ever happened: ${JSON.stringify(did)}`)
    assert.ok(n > 10, `only ${n} limited pages: the changes do not test much`)
  })
})
