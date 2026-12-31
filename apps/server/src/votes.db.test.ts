// Votes (docs/adr/2900-* .. 2904-*): only the person votes, limits and closing hold for requests at the same
// time, hidden names leave through no answer, and a vote is no edit of the row.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { CollectionField, VoteDTO, VotesConfig } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] votes', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { deleteAccount } = await import('./account/deletion')
  const { votesWatchedBy, watchVotes } = await import('./votes')
  const { call } = await import('./mcpTools/core')
  const app = await h.buildTestApp()
  // the people list of a page is not among the routes the tools use
  const access = (await import('fastify')).default()
  await access.register(import('@fastify/cookie'))
  await access.register(async (api) => (await import('./routes/pageAccess')).registerPageAccessRoutes(api), { prefix: '/api' })
  await access.ready()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Row = { id: string; title: string; props: Record<string, unknown> }
  let ada: U // owner
  let bob: U
  let cho: U
  let eve: U // no member
  let ws: { id: string }
  let mcp: Awaited<ReturnType<typeof h.connectMcp>>
  after(async () => {
    await mcp?.close()
    await app.close()
    await access.close()
    await closeDb()
  })
  before(async () => {
    ada = await h.makeUser('Ada')
    bob = await h.makeUser('Bob')
    cho = await h.makeUser('Cho')
    eve = await h.makeUser('Eve')
    ws = await h.makeWorkspace(ada, [bob, cho])
    mcp = await h.connectMcp(app, ada, await h.mintToken(ada, 'notes', 'Claude'), { user: { ...ada, via: 'Claude' } })
  })

  const raw = (u: U | string, method: string, url: string, payload?: unknown) =>
    app.inject({
      method: method as 'GET',
      url: `/api${url}`,
      headers: typeof u === 'string' ? { authorization: `Bearer ${u}` } : { cookie: u.cookie },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    })
  const req = async (u: U | string, method: string, url: string, payload?: unknown) => {
    const r = await raw(u, method, url, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const grant = async (pageId: string, userId: string, level: string) => {
    const r = await access.inject({ method: 'PUT', url: `/api/pages/${pageId}/access`, headers: { cookie: ada.cookie }, payload: { userId, level } })
    assert.equal(r.statusCode, 200, r.body)
  }
  const apiToken = async (u: U) => (await req(u, 'POST', '/tokens', { name: 'full', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret as string
  const V = (votes: VotesConfig = {}, more: Partial<CollectionField> = {}): CollectionField => ({ id: 'v', name: 'Votes', type: 'votes', votes, ...more })
  const poll = async (votes: VotesConfig = {}, n = 3, extra: CollectionField[] = [], u = ada, scope = 'shared') => {
    const { page } = await req(u, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'Poll', scope, fields: [V(votes), ...extra] })
    const made = await req(u, 'POST', `/pages/${page.id}/collection/rows/batch`, { rows: Array.from({ length: n }, (_, i) => ({ title: `Topic ${i + 1}` })) })
    return { id: page.id as string, rows: (made.rows as Row[]).map((r) => r.id) }
  }
  const vote = (u: U | string, row: string, voted = true, field = 'v', anonymous = false) => raw(u, 'PUT', `/pages/${row}/votes/${field}`, { voted, anonymous })
  const ok = async (u: U, row: string, voted = true) => {
    const r = await vote(u, row, voted)
    assert.equal(r.statusCode, 200, r.body)
    return r.json() as VoteDTO
  }
  const refused = async (r: Awaited<ReturnType<typeof raw>>, status: number, code?: string) => {
    assert.equal(r.statusCode, status, r.body)
    if (code) assert.equal(r.json().error.code, code)
  }
  const load = async (id: string, u: U | string = ada) => (await req(u, 'GET', `/pages/${id}/collection`)) as { collection: { fields: CollectionField[] }; rows: Row[] }
  const counts = async (id: string, u: U | string = ada) => (await load(id, u)).rows.map((r) => r.props.v)
  const settings = (id: string, votes: VotesConfig, u: U | string = ada) => raw(u, 'PUT', `/pages/${id}/collection/fields`, { fields: [V(votes)] })
  const stored = async (row: string) => db.select().from(schema.rowVotes).where(eq(schema.rowVotes.pageId, row))

  describe('one\'s own vote', () => {
    it('goes in and out, shows who voted in order, and says how many votes are used', async () => {
      const p = await poll({ max: 3 })
      assert.deepEqual(await ok(bob, p.rows[0]), { count: 1, voted: true, used: 1, max: 3 })
      assert.deepEqual(await ok(ada, p.rows[0]), { count: 2, voted: true, used: 1, max: 3 })
      assert.deepEqual(await ok(ada, p.rows[1]), { count: 1, voted: true, used: 2, max: 3 })
      const mine = (await load(p.id)).rows
      assert.deepEqual(mine[0].props, { v: 2, 'voted:v': true, 'voters:v': [bob.id, ada.id] })
      assert.deepEqual(mine[2].props, { v: 0 })
      assert.equal((await load(p.id, bob)).rows[1].props['voted:v'], undefined)
      // the state wanted, not a toggle: said twice it changes nothing
      assert.deepEqual(await ok(ada, p.rows[0]), { count: 2, voted: true, used: 2, max: 3 })
      assert.deepEqual(await ok(ada, p.rows[0], false), { count: 1, voted: false, used: 1, max: 3 })
      assert.deepEqual(await ok(ada, p.rows[0], false), { count: 1, voted: false, used: 1, max: 3 })
      // the row's own answer agrees (row page)
      const one = await req(bob, 'GET', `/pages/${p.rows[0]}/row?raw=1`)
      assert.deepEqual(one.row.props, { v: 1, 'voted:v': true, 'voters:v': [bob.id] })
    })

    it('nobody votes for someone else: the request has no place for a person', async () => {
      const p = await poll()
      await ok(bob, p.rows[0])
      for (const body of [{ voted: true, anonymous: false, userId: bob.id }, { voted: false, anonymous: false, user: bob.id }, { voted: 'yes', anonymous: false }, { voted: true }, {}]) {
        await refused(await raw(ada, 'PUT', `/pages/${p.rows[0]}/votes/v`, body), 400)
      }
      // the owner takes back a vote that is not theirs: nothing happens to it
      assert.equal((await ok(ada, p.rows[0], false)).count, 1)
      assert.deepEqual((await stored(p.rows[0])).map((v) => v.userId), [bob.id])
    })

    it('tokens do not vote: API token, OAuth connection, MCP tools', async () => {
      const p = await poll()
      const secret = await apiToken(ada)
      await refused(await vote(secret, p.rows[0]), 403)
      await refused(await vote(secret, p.rows[0], false), 403)
      // the way the MCP tools call the routes
      await assert.rejects(call(mcp.ctx, 'PUT', `/api/pages/${p.rows[0]}/votes/v`, { json: { voted: true, anonymous: false } }), /signed in, not with a token/)
      const { version } = (await req(ada, 'GET', `/pages/${p.id}/collection/query`)).rows[0] as { version: string }
      const w = await mcp.tool('update_row', { rowId: p.rows[0], baseVersion: version, properties: { Votes: 1 } })
      assert.ok(w.isError && /people vote for themselves/.test(w.text), w.text)
      const c = await mcp.tool('create_rows', { collectionId: p.id, rows: [{ title: 'x', properties: { Votes: 'me' } }] })
      assert.ok(c.isError || !/Votes: [1-9]/.test(c.text), c.text)
      assert.deepEqual((await counts(p.id)).filter(Boolean), [])
    })

    it('no write of the row\'s values makes or changes a vote', async () => {
      const p = await poll({}, 2)
      await ok(bob, p.rows[0])
      const forged = { v: 9, 'voted:v': true, 'voters:v': [ada.id, cho.id] }
      const patched = await req(ada, 'PATCH', `/pages/${p.rows[0]}/props`, { props: forged })
      assert.deepEqual(patched.row.props, { v: 1, 'voters:v': [bob.id] })
      await req(ada, 'PATCH', `/pages/${p.id}/collection/rows/batch`, { rows: [{ id: p.rows[1], props: forged }] })
      const batch = await req(ada, 'POST', `/pages/${p.id}/collection/rows/batch`, { rows: [{ title: 'b', props: forged }] })
      const many = await req(ada, 'POST', `/pages/${p.id}/collection/rows/many`, { rows: [{ title: 'm', props: forged }], template: null }).catch(() => ({ rows: [] }))
      const single = await raw(ada, 'POST', `/pages/${p.id}/collection/rows`, { title: 's', props: forged, template: null })
      for (const r of [...batch.rows, ...many.rows, ...(single.statusCode < 300 ? [single.json().row] : [])] as Row[]) assert.equal(r.props.v, 0)
      const seen = (await load(p.id)).rows
      assert.deepEqual(seen.map((r) => r.props.v), [1, ...seen.slice(1).map(() => 0)])
      assert.ok(seen.slice(1).every((r) => !('voted:v' in r.props) && !('voters:v' in r.props)))
      const props = await db.select({ props: schema.pages.props }).from(schema.pages).where(eq(schema.pages.parentId, p.id))
      assert.ok(props.every((r) => !Object.keys(r.props as object).length), JSON.stringify(props))
    })

    it('copies have no votes, and a closed vote is open in the copy', async () => {
      const p = await poll({ max: 2 })
      await ok(bob, p.rows[0])
      await req(ada, 'PUT', `/pages/${p.id}/collection/fields`, { fields: [V({ max: 2, closed: true })] })
      const row = await req(ada, 'POST', `/pages/${p.rows[0]}/duplicate`, {})
      assert.deepEqual((await load(p.id)).rows.map((r) => r.props.v).sort(), [0, 0, 0, 1])
      assert.equal((await stored(row.pages[0].id)).length, 0)
      const copy = await req(ada, 'POST', `/pages/${p.id}/duplicate`, {})
      const c = await load(copy.pages[0].id)
      assert.deepEqual(c.collection.fields[0].votes, { max: 2 })
      assert.ok(c.rows.every((r) => r.props.v === 0))
    })
  })

  describe('who may vote', () => {
    it('a member who may comment: in a locked database yes, with "view" no', async () => {
      const p = await poll()
      await req(ada, 'PUT', `/pages/${p.id}/lock`, { locked: true })
      await refused(await raw(bob, 'PATCH', `/pages/${p.rows[0]}/props`, { props: { x: 1 } }), 403)
      assert.equal((await ok(bob, p.rows[0])).count, 1)
      await grant(p.id, cho.id, 'view')
      await refused(await vote(cho, p.rows[0]), 403, 'PAGE_ACCESS')
      await grant(p.id, cho.id, 'comment')
      assert.equal((await ok(cho, p.rows[0])).count, 2)
      // reduced to "view" later: the vote stays and is not theirs to change any more
      await grant(p.id, cho.id, 'view')
      await refused(await vote(cho, p.rows[0], false), 403, 'PAGE_ACCESS')
      assert.deepEqual(await counts(p.id), [2, 0, 0])
    })

    it('not a stranger, not on a private database of someone else, not in the trash, not outside a votes property', async () => {
      const p = await poll({}, 2, [{ id: 'n', name: 'N', type: 'number' }])
      await refused(await vote(eve, p.rows[0]), 404)
      const own = await poll({}, 1, [], ada, 'private')
      await refused(await vote(bob, own.rows[0]), 404)
      assert.equal((await ok(ada, own.rows[0])).count, 1)
      await refused(await vote(ada, p.rows[0], true, 'n'), 404)
      await refused(await vote(ada, p.rows[0], true, 'nope'), 404)
      await refused(await vote(ada, p.id), 400)
      await req(ada, 'DELETE', `/pages/${p.rows[0]}`)
      await refused(await vote(ada, p.rows[0]), 404)
    })

    it('not a guest, who sees counts and no names', async () => {
      const p = await poll({}, 1)
      await ok(bob, p.rows[0])
      const gus = await h.makeUser('Gus')
      await grant(p.id, gus.id, 'edit')
      await refused(await vote(gus, p.rows[0]), 403)
      const body = (await raw(gus, 'GET', `/pages/${p.id}/collection`)).body
      const rows = JSON.parse(body).rows as Row[]
      assert.deepEqual(rows[0].props, { v: 1 })
      assert.ok(!body.includes(bob.id), body)
    })
  })

  describe('limits', () => {
    it('one vote a person: the vote moves', async () => {
      const p = await poll({ single: true, max: 5 })
      assert.deepEqual((await load(p.id)).collection.fields[0].votes, { single: true })
      assert.deepEqual(await ok(bob, p.rows[0]), { count: 1, voted: true, used: 1, max: 1 })
      assert.deepEqual(await ok(bob, p.rows[2]), { count: 1, voted: true, used: 1, max: 1, movedFrom: [p.rows[0]] })
      assert.deepEqual(await counts(p.id), [0, 0, 1])
      // six presses at once leave one vote
      await Promise.all([0, 1, 2, 0, 1, 2].map((i) => vote(bob, p.rows[i])))
      assert.equal((await counts(p.id)).reduce((a, b) => (a as number) + (b as number), 0), 1)
      // a vote on a row in the trash does not come back as a second one
      const at = (await load(p.id, bob)).rows.find((r) => r.props['voted:v'])!
      await req(ada, 'DELETE', `/pages/${at.id}`)
      const other = p.rows.find((r) => r !== at.id)!
      assert.equal((await ok(bob, other)).movedFrom, undefined)
      await req(ada, 'POST', `/pages/${at.id}/restore`, {})
      assert.equal((await counts(p.id)).reduce((a, b) => (a as number) + (b as number), 0), 1)
    })

    it('max votes a person, for requests at the same time too', async () => {
      const p = await poll({ max: 3 }, 12)
      const answers = await Promise.all(p.rows.map((r) => vote(bob, r)))
      assert.equal(answers.filter((a) => a.statusCode === 200).length, 3)
      const no = answers.filter((a) => a.statusCode !== 200)
      for (const a of no) await refused(a, 409, 'VOTES_LIMIT')
      assert.equal(no[0].json().error.max, 3)
      assert.equal((await counts(p.id)).filter(Boolean).length, 3)
      // a vote taken back is free again; other people have their own
      const at = p.rows[answers.findIndex((a) => a.statusCode === 200)]
      assert.equal((await ok(bob, at, false)).used, 2)
      const free = p.rows[answers.findIndex((a) => a.statusCode !== 200)]
      assert.equal((await ok(bob, free)).used, 3)
      assert.equal((await ok(cho, free)).count, 2)
      // a lower limit takes no vote away, and leaves only taking back
      await refused(await settings(p.id, { max: 0 }), 400)
      assert.equal((await settings(p.id, { max: 1 })).statusCode, 200)
      assert.equal((await counts(p.id)).reduce((a, b) => (a as number) + (b as number), 0), 4)
      await refused(await vote(bob, at), 409, 'VOTES_LIMIT')
      assert.equal((await ok(bob, free, false)).used, 2)
    })

    it('a row that comes back, from the trash or from elsewhere, brings no vote over the limit', async () => {
      const elsewhere = (await req(ada, 'POST', '/pages', { workspaceId: ws.id, title: 'Elsewhere' })).page.id as string
      const away: [(row: string) => Promise<unknown>, (row: string, db: string) => Promise<unknown>][] = [
        [(row) => req(ada, 'DELETE', `/pages/${row}`), (row) => req(ada, 'POST', `/pages/${row}/restore`, {})],
        [(row) => req(ada, 'PATCH', `/pages/${row}`, { parentId: elsewhere }), (row, db) => req(ada, 'PATCH', `/pages/${row}`, { parentId: db })],
      ]
      const votesOf = async (id: string, u: U) => (await load(id, u)).rows.filter((r) => r.props['voted:v']).length
      for (const [go, back] of away) {
        for (const cfg of [{ single: true }, { max: 1 }]) {
          const p = await poll(cfg, 2)
          await ok(bob, p.rows[0])
          await ok(cho, p.rows[0])
          await go(p.rows[0])
          assert.equal((await ok(bob, p.rows[1])).used, 1)
          await back(p.rows[0], p.id)
          assert.equal(await votesOf(p.id, bob), 1)
          assert.equal(await votesOf(p.id, cho), 1) // cho did not vote again: the vote is back with the row
          assert.deepEqual((await counts(p.id)).sort(), [1, 1])
        }
        // room for both: nothing is taken away
        const p = await poll({ max: 2 }, 2)
        await ok(bob, p.rows[0])
        await go(p.rows[0])
        await ok(bob, p.rows[1])
        await back(p.rows[0], p.id)
        assert.equal(await votesOf(p.id, bob), 2)
      }
    })

    it('a row in the trash uses no vote', async () => {
      const p = await poll({ max: 1 })
      await ok(bob, p.rows[0])
      await req(ada, 'DELETE', `/pages/${p.rows[0]}`)
      assert.deepEqual(await ok(bob, p.rows[1]), { count: 1, voted: true, used: 1, max: 1 })
    })

    it('many people at once on one row: no vote is lost, nobody votes twice', async () => {
      const p = await poll({}, 1)
      const people = await Promise.all(Array.from({ length: 12 }, (_, i) => h.makeUser(`P${i}`)))
      await db.insert(schema.workspaceMembers).values(people.map((u) => ({ workspaceId: ws.id, userId: u.id, role: 'member' as const })))
      const all = await Promise.all(people.flatMap((u) => [vote(u, p.rows[0]), vote(u, p.rows[0])]))
      assert.ok(all.every((a) => a.statusCode === 200), all.map((a) => a.body).join())
      const [row] = (await load(p.id)).rows
      assert.equal(row.props.v, 12)
      assert.deepEqual(new Set(row.props['voters:v'] as string[]), new Set(people.map((u) => u.id)))
      // an edit of the row at the same time loses no vote either
      await Promise.all([...people.slice(0, 6).map((u) => vote(u, p.rows[0], false)), req(ada, 'PATCH', `/pages/${p.rows[0]}/props`, { props: { note: 'x' } })])
      assert.equal((await counts(p.id))[0], 6)
    })

    it('closed: no vote in and none out, until it is open again', async () => {
      const p = await poll()
      await ok(bob, p.rows[0])
      assert.equal((await settings(p.id, { closed: true })).statusCode, 200)
      await refused(await vote(cho, p.rows[0]), 409, 'VOTES_CLOSED')
      await refused(await vote(bob, p.rows[0], false), 409, 'VOTES_CLOSED')
      assert.deepEqual(await counts(p.id), [1, 0, 0])
      assert.equal((await settings(p.id, {})).statusCode, 200)
      assert.equal((await ok(cho, p.rows[0])).count, 2)
      // closing while people press: what was answered with 200 is counted, the rest is not
      const answers = await Promise.all([...p.rows.map((r) => vote(ada, r)), settings(p.id, { closed: true }), ...p.rows.slice(1).map((r) => vote(bob, r))])
      const yes = answers.filter((a) => a.statusCode === 200 && 'voted' in a.json()).length
      assert.equal((await counts(p.id)).reduce((a, b) => (a as number) + (b as number), 0), 2 + yes)
    })
  })

  describe('hidden names (docs/adr/2902-*)', () => {
    it('no answer names a voter, for anybody; the count and my own vote stay', async () => {
      const p = await poll({ anonymous: true }, 2, [{ id: 'd', name: 'Doubled', type: 'formula', formula: { expression: 'prop("Votes") * 2' } }])
      for (const [u, r] of [[bob, 0], [cho, 0], [cho, 1]] as const) await ok(u, p.rows[r])
      const token = await apiToken(ada)
      const urls = [
        `/pages/${p.id}/collection`,
        `/pages/${p.rows[0]}/row?raw=1`,
        `/pages/${p.rows[0]}/row`,
        `/pages/${p.id}/collection/query?fields=*`,
        `/pages/${p.id}/collection/query?groupBy=Votes`,
        `/pages/${p.id}/export?format=md`,
        `/pages/${p.rows[0]}/changes`,
        `/workspaces/${ws.id}/changes`,
        '/notifications',
      ]
      for (const who of [ada, token] as const) {
        for (const url of urls) {
          const r = await raw(who, 'GET', url)
          for (const secret of [bob.id, cho.id]) assert.ok(!r.body.includes(secret), `${url} names a voter: ${r.body.slice(0, 400)}`)
          assert.ok(!r.body.includes('voters:'), url)
        }
      }
      const patched = await raw(ada, 'PATCH', `/pages/${p.rows[0]}/props`, { props: { d: null } })
      assert.ok(patched.statusCode === 200 && !patched.body.includes(bob.id), patched.body)
      assert.deepEqual((await load(p.id, bob)).rows.map((r) => r.props), [{ v: 2, d: 4, 'voted:v': true }, { v: 1, d: 2 }])
      // a connection is not told how its person voted
      assert.deepEqual((await load(p.id, await apiToken(bob))).rows[0].props, { v: 2, d: 4 })
      assert.equal((await stored(p.rows[0])).every((v) => v.hidden), true)
      const chart = await raw(ada, 'POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: p.id }, groupBy: { field: 'title' }, measure: { fn: 'sum', field: 'v' } })
      assert.equal(chart.statusCode, 200, chart.body)
      assert.ok(!chart.body.includes(cho.id) && chart.json().groups.length === 2, chart.body)
    })

    it('a public page and a download show counts, also of a vote with names', async () => {
      const { collectionTableMdShared, collectionViewTableMd, collectionViewTableMdPublic } = await import('./md/exporter')
      for (const votes of [{}, { anonymous: true }]) {
        const p = await poll(votes, 2)
        await ok(bob, p.rows[0])
        const { views } = (await req(ada, 'GET', `/pages/${p.id}/collection`)).collection as { views: { config: object; type: string }[] }
        assert.ok(views.length)
        for (const md of [await collectionTableMdShared(p.id), await collectionViewTableMdPublic(p.id, {}), await collectionViewTableMd(p.id, ada.id, {})]) {
          assert.match(md, /\| Topic 1 \| 1 \|/)
          assert.ok(!md.includes('Bob') && !md.includes(bob.id), md)
        }
      }
    })

    it('cannot be undone: not by the setting, another type and back, a deleted property, or a copy', async () => {
      const p = await poll({}, 2)
      await ok(bob, p.rows[0])
      assert.equal((await settings(p.id, { anonymous: true })).statusCode, 200)
      assert.ok(!('voters:v' in (await load(p.id)).rows[0].props))
      await refused(await settings(p.id, {}), 409, 'VOTES_HIDDEN')
      // others settings change freely
      assert.equal((await settings(p.id, { anonymous: true, max: 4 })).statusCode, 200)
      // another type, then votes without the setting
      const put = (fields: CollectionField[]) => raw(ada, 'PUT', `/pages/${p.id}/collection/fields`, { fields })
      assert.equal((await put([{ id: 'v', name: 'Votes', type: 'number' }])).statusCode, 200)
      await refused(await put([V({})]), 409, 'VOTES_HIDDEN')
      // deleted, then a new one with its id
      assert.equal((await put([])).statusCode, 200)
      await refused(await put([V({})]), 409, 'VOTES_HIDDEN')
      assert.equal((await put([V({ anonymous: true })])).statusCode, 200)
      assert.deepEqual(await counts(p.id), [1, 0])
      // the row moves into a copy of the database whose property shows names: its votes stay behind, and are back with it
      const copy = (await req(ada, 'POST', `/pages/${p.id}/duplicate`, {})).pages[0].id as string
      assert.equal((await settings(copy, {})).statusCode, 200)
      await req(ada, 'PATCH', `/pages/${p.rows[0]}`, { parentId: copy })
      const body = (await raw(ada, 'GET', `/pages/${copy}/collection`)).body
      assert.ok(!body.includes(bob.id), body)
      const moved = (JSON.parse(body).rows as Row[]).find((r) => r.id === p.rows[0])!
      assert.deepEqual(moved.props, { v: 0 })
      await req(ada, 'PATCH', `/pages/${p.rows[0]}`, { parentId: p.id })
      assert.deepEqual((await counts(p.id)).sort(), [0, 1])
    })

    it('a chart or file made as a member and read by others knows nobody\'s own vote', async () => {
      const { exportFor } = await import('./charts/render')
      const { publicChartData, chartSourceKey } = await import('./charts/publicCharts')
      const { collectionViewTableMd } = await import('./md/exporter')
      const { viewTableMarkdown } = await import('./md/customTables')
      const p = await poll({ anonymous: true }, 3)
      await ok(ada, p.rows[1])
      await ok(bob, p.rows[0])
      const config = { filters: [{ fieldId: 'v', op: 'contains', value: 'me' }] }
      const { view } = await req(ada, 'POST', `/pages/${p.id}/collection/views`, { name: 'mine', type: 'table', config })
      const cfg = { source: { type: 'collection', collectionId: p.id, viewId: view.id }, kind: 'bar', groupBy: { field: 'title' } } as never
      const labels = (d: { groups: { label: string }[] } | null) => d!.groups.map((g) => g.label)
      // the person's own screen, and nobody else's
      const mine = (u: U) => req(u, 'POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: p.id, viewId: view.id }, groupBy: { field: 'title' } })
      assert.deepEqual(labels(await mine(ada)), ['Topic 2'])
      assert.deepEqual(labels(await mine(bob)), ['Topic 1'])
      // asked right after ada's own chart was kept: another answer, not the kept one
      assert.deepEqual(labels(await publicChartData({ workspaceId: ws.id, enablerId: ada.id, approved: new Set([chartSourceKey(cfg)]) })(cfg)), [])
      assert.deepEqual(labels(await exportFor(ada.id, ws.id)(cfg)), [])
      const file = [
        await collectionViewTableMd(p.id, ada.id, { view: config as never }),
        await viewTableMarkdown({ id: p.id, title: 'Poll' }, { id: view.id, name: 'mine', type: 'table', config } as never, { kind: 'user', userId: ada.id, workspaceId: ws.id }),
        await viewTableMarkdown({ id: p.id, title: 'Poll' }, { id: view.id, name: 'mine', type: 'chart', config: { ...config, chart: { kind: 'bar', groupBy: { field: 'title' } } } } as never, { kind: 'user', userId: ada.id, workspaceId: ws.id }),
      ]
      for (const md of file) assert.ok(!md.includes('Topic'), md)
    })

    it('a press on a screen that hid the names is not cast with a name', async () => {
      const p = await poll({ anonymous: true }, 2)
      assert.equal((await settings(p.id, {})).statusCode, 200) // nobody has voted: names may be shown
      await refused(await vote(bob, p.rows[0], true, 'v', true), 409, 'VOTES_SHOWN')
      assert.equal((await stored(p.rows[0])).length, 0)
      assert.equal((await vote(bob, p.rows[0])).statusCode, 200)
      // taking back needs no such question; hiding names meanwhile hides the vote
      assert.equal((await vote(bob, p.rows[0], false, 'v', true)).statusCode, 200)
      assert.equal((await settings(p.id, { anonymous: true })).statusCode, 200)
      assert.equal((await vote(bob, p.rows[0])).statusCode, 200)
      assert.deepEqual((await stored(p.rows[0])).map((v) => v.hidden), [true])
      // both at once: whatever wins, no vote pressed as hidden has a name
      for (let i = 0; i < 6; i++) {
        const q = await poll({ anonymous: true }, 1)
        await Promise.all([settings(q.id, {}), vote(bob, q.rows[0], true, 'v', true), vote(cho, q.rows[0], true, 'v', true)])
        assert.ok(!(await raw(ada, 'GET', `/pages/${q.id}/collection`)).body.includes(bob.id))
      }
    })

    it('without votes it can be turned off again', async () => {
      const p = await poll({ anonymous: true })
      await ok(bob, p.rows[0])
      await ok(bob, p.rows[0], false)
      assert.equal((await settings(p.id, {})).statusCode, 200)
    })
  })

  describe('people who go', () => {
    it('a former member\'s vote counts without a name; a deleted account\'s too', async () => {
      const dan = await h.makeUser('Dan')
      const fay = await h.makeUser('Fay')
      await db.insert(schema.workspaceMembers).values([dan, fay].map((u) => ({ workspaceId: ws.id, userId: u.id, role: 'member' as const })))
      const p = await poll({}, 1)
      for (const u of [bob, dan, fay]) await ok(u, p.rows[0])
      await req(ada, 'DELETE', `/workspaces/${ws.id}/members/${dan.id}`)
      await refused(await vote(dan, p.rows[0], false), 404)
      await deleteAccount(fay.id, { by: 'self' })
      const [row] = (await load(p.id)).rows
      assert.deepEqual(row.props, { v: 3, 'voters:v': [bob.id] })
      assert.equal((await stored(p.rows[0])).filter((v) => v.userId === null).length, 1)
    })
  })

  describe('a vote is not an edit', () => {
    it('no edit time, row version, change feed or notification; the conditional GET still sees it', async () => {
      const p = await poll({}, 1, [{ id: 'who', name: 'Who', type: 'person' }])
      const page = async () => (await db.select().from(schema.pages).where(eq(schema.pages.id, p.rows[0])))[0]
      const events = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM page_changes WHERE page_id = ${p.rows[0]}`)) as unknown as { n: number }[])[0].n
      const outbox = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM outbox`)) as unknown as { n: number }[])[0].n
      await raw(ada, 'PATCH', `/pages/${p.rows[0]}/props`, { props: { who: ada.id } })
      const { drainChangeLog } = await import('./context/changeLog')
      await drainChangeLog()
      const [was, seen, queued] = [await page(), await events(), await outbox()]
      const first = await raw(ada, 'GET', `/pages/${p.id}/collection`)
      const again = (etag: unknown) => app.inject({ method: 'GET', url: `/api/pages/${p.id}/collection`, headers: { cookie: ada.cookie, 'if-none-match': String(etag) } })
      assert.equal((await again(first.headers.etag)).statusCode, 304)
      await ok(bob, p.rows[0])
      const next = await again(first.headers.etag)
      assert.equal(next.statusCode, 200)
      assert.equal((next.json().rows as Row[])[0].props.v, 1)
      await drainChangeLog()
      assert.deepEqual(await page(), was)
      assert.equal(await events(), seen)
      assert.ok((await outbox()) <= queued)
      const v = async () => (await req(ada, 'GET', `/pages/${p.id}/collection/query`)).rows[0].version
      const before1 = await v()
      await ok(cho, p.rows[0])
      assert.equal(await v(), before1)
    })

    it('changes the answers of its own database and no other', async () => {
      const [p, other] = [await poll({}, 1), await poll({}, 1)]
      const tag = async (url: string) => (await raw(ada, 'GET', url)).headers.etag
      const urls = [`/pages/${p.id}/collection`, `/pages/${p.rows[0]}/row?raw=1`, `/pages/${other.id}/collection`, `/workspaces/${ws.id}/pages`]
      const was = await Promise.all(urls.map(tag))
      await ok(bob, p.rows[0])
      const now = await Promise.all(urls.map(tag))
      assert.deepEqual(now.map((t, i) => t === was[i]), [false, false, true, true])
      // kept answers that hold votes: a chart and a query block
      const chart = async () => (await req(ada, 'POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: p.id }, groupBy: { field: 'title' }, measure: { fn: 'sum', field: 'v' } })).values
      const query = async () => (await req(ada, 'POST', `/workspaces/${ws.id}/query`, { source: 'TABLE Votes WHERE Votes > 0' })).rows.filter((r: { pageId: string }) => r.pageId === p.rows[0]).map((r: { cells: unknown[] }) => r.cells)
      const [c1, q1] = [await chart(), await query()]
      await ok(cho, p.rows[0])
      assert.notDeepEqual(await chart(), c1)
      assert.deepEqual([q1, await query()], [[[1]], [[2]]])
    })

    it('whoever has the database open hears of it: nobody else, and only for a while', async () => {
      const p = await poll({}, 1)
      const plain = await req(ada, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'No votes', fields: [{ id: 'a', name: 'A', type: 'text' }] })
      await load(plain.page.id)
      assert.deepEqual(votesWatchedBy(plain.page.id), [])
      await load(p.id, bob)
      await raw(eve, 'GET', `/pages/${p.id}/collection`)
      assert.deepEqual(votesWatchedBy(p.id), [bob.id])
      await req(cho, 'GET', `/pages/${p.rows[0]}/row?raw=1`)
      assert.deepEqual(votesWatchedBy(p.id).sort(), [bob.id, cho.id].sort())
      // a screen that is told of changes asks every three minutes (docs/adr/3183-*)
      const min = 60_000
      assert.deepEqual(votesWatchedBy(p.id, Date.now() + 6 * min).sort(), [bob.id, cho.id].sort())
      watchVotes(p.id, bob.id, null, Date.now() + 5 * min)
      assert.deepEqual(votesWatchedBy(p.id, Date.now() + 8 * min), [bob.id])
      assert.deepEqual(votesWatchedBy(p.id, Date.now() + 13 * min), [])
    })
  })

  describe('reading', () => {
    it('a database without a votes property asks for no votes; one with it asks once for all its rows', async () => {
      const { fillVotes } = await import('./voteRead')
      let asked = 0
      const exec = { execute: () => (asked++, Promise.resolve([])) } as never
      const rows = [1, 2, 3].map((i) => ({ id: ada.id.slice(0, -1) + i, props: {} }))
      await fillVotes([{ id: 'n', name: 'N', type: 'number' }], rows, { in: ws.id, viewer: ada.id, membersOf: ws.id }, exec)
      assert.equal(asked, 0)
      await fillVotes([V({}), V({ anonymous: true }, { id: 'w' })], rows, { in: ws.id, viewer: ada.id, membersOf: ws.id }, exec)
      assert.equal(asked, 1)
    })
  })

  describe('the count is a number everywhere', () => {
    it('filter, sort and group over the query route, charts, export, formulas', async () => {
      const p = await poll({}, 4)
      for (const [u, list] of [[ada, [0, 1]], [bob, [1]], [cho, [1, 2]]] as const) for (const i of list) await ok(u, p.rows[i])
      const q = async (qs: string) => (await req(bob, 'GET', `/pages/${p.id}/collection/query?${qs}`)) as { rows: { cells: string[] }[]; groups?: { groups: { label: string; rows: number }[] } }
      const cells = async (qs: string) => (await q(qs)).rows.map((r) => r.cells.join(':'))
      assert.deepEqual(await cells('sort=Votes desc'), ['Topic 2:3', 'Topic 1:1', 'Topic 3:1', 'Topic 4:0'])
      assert.deepEqual(await cells(`filter=${encodeURIComponent('Votes >= 2')}`), ['Topic 2:3'])
      assert.deepEqual(await cells(`filter=${encodeURIComponent('Votes = 0')}`), ['Topic 4:0'])
      assert.deepEqual(await cells(`filter=${encodeURIComponent('Votes is empty')}`), ['Topic 4:0'])
      assert.deepEqual(await cells(`filter=${encodeURIComponent('Votes is not empty')}&limit=2`), ['Topic 1:1', 'Topic 2:3'])
      assert.deepEqual((await q('groupBy=Votes')).groups!.groups.map((g) => [g.label, g.rows]), [['0', 1], ['1', 2], ['3', 1]])
      const md = (await raw(bob, 'GET', `/pages/${p.id}/export?format=md`)).body
      assert.match(md, /\| Topic 2 \| 3 \|/)
      const block = await req(bob, 'POST', `/workspaces/${ws.id}/query`, { source: 'TABLE Votes WHERE Votes > 2' }).catch((e: Error) => e)
      assert.ok(!(block instanceof Error), String(block))
      assert.deepEqual((block.rows as { pageId: string; cells: unknown[] }[]).filter((r) => p.rows.includes(r.pageId)).map((r) => [r.pageId, r.cells]), [[p.rows[1], [3]]])
      // "my vote" is each viewer's own, in a chart as on the screen
      const view = async (filters: unknown) => {
        const v = await req(ada, 'POST', `/pages/${p.id}/collection/views`, { name: 'f', type: 'table', config: filters })
        return v.view.id as string
      }
      const notMine = await view({ filter: { mode: 'and', items: [{ fieldId: 'v', op: 'contains', value: 'me', not: true }] } })
      const chart = async (u: U) =>
        ((await req(u, 'POST', `/workspaces/${ws.id}/charts/aggregate`, { source: { type: 'collection', collectionId: p.id, viewId: notMine }, groupBy: { field: 'title' } })).groups as { label: string }[]).map((g) => g.label).sort()
      assert.deepEqual(await chart(ada), ['Topic 3', 'Topic 4'])
      assert.deepEqual(await chart(bob), ['Topic 1', 'Topic 3', 'Topic 4'])
    })

    it('another type takes the count along where it is a number or text; back again the votes are there', async () => {
      const p = await poll({}, 3)
      await ok(bob, p.rows[0])
      await ok(ada, p.rows[0])
      const put = async (f: CollectionField) => (await req(ada, 'PUT', `/pages/${p.id}/collection/fields`, { fields: [f] })) as { changes?: { misfits: number; values: number }[] }
      await put({ id: 'v', name: 'Votes', type: 'number' })
      assert.deepEqual(await counts(p.id), [2, 0, 0])
      assert.ok(!('voters:v' in (await load(p.id)).rows[0].props))
      await refused(await vote(cho, p.rows[0]), 404)
      const back = await put(V({}))
      assert.equal(back.changes?.[0].misfits, 0) // the votes say what the numbers said
      assert.deepEqual((await load(p.id)).rows[0].props, { v: 2, 'voters:v': [bob.id, ada.id], 'voted:v': true })
      await put({ id: 'v', name: 'Votes', type: 'text' })
      assert.deepEqual(await counts(p.id), ['2', '0', '0'])
      await put(V({}))
      const c = await put({ id: 'v', name: 'Votes', type: 'select', options: [] })
      assert.equal(c.changes?.[0].misfits, 3)
      assert.deepEqual((await load(p.id)).collection.fields[0].options, [])
      await put(V({}))
      assert.deepEqual(await counts(p.id), [2, 0, 0])
    })

    it('a number property turned into votes makes no votes, and its numbers come back', async () => {
      const { page } = await req(ada, 'POST', '/pages', { workspaceId: ws.id, kind: 'collection', title: 'N', fields: [{ id: 'v', name: 'N', type: 'number' }] })
      await req(ada, 'POST', `/pages/${page.id}/collection/rows/batch`, { rows: [{ title: 'a', props: { v: 5 } }, { title: 'b' }, { title: 'c', props: { v: 7 } }] })
      const put = (f: CollectionField) => req(ada, 'PUT', `/pages/${page.id}/collection/fields`, { fields: [f] })
      await put(V({}))
      assert.deepEqual(await counts(page.id), [0, 0, 0])
      await ok(bob, (await load(page.id)).rows[2].id)
      await put({ id: 'v', name: 'N', type: 'number' })
      assert.deepEqual(await counts(page.id), [5, 0, 1])
    })
  })

  describe('agents (MCP)', () => {
    it('make a vote with its rows, read the counts, close it; the settings are named', async () => {
      const made = await mcp.tool('create_collection', { workspaceId: ws.id, title: 'Topics', fields: [{ name: 'Pick', type: 'votes', votes: { max: 2 } }, { name: 'Note', type: 'text' }] })
      assert.equal(made.isError, false, made.text)
      const id = /collection ([0-9a-f-]{36})/.exec(made.text)![1]
      const rows = await mcp.tool('create_rows', { collectionId: id, rows: [{ title: 'One' }, { title: 'Two' }] })
      assert.equal(rows.isError, false, rows.text)
      const list = (await load(id)).rows
      const field = (await load(id)).collection.fields[0]
      assert.deepEqual(field.votes, { max: 2 })
      await refused(await vote(bob, list[1].id, true, 'nope'), 404)
      assert.equal((await vote(bob, list[1].id, true, field.id)).statusCode, 200)
      const q = await mcp.tool('query_rows', { collectionId: id, sort: 'Pick desc', describe: false })
      assert.match(q.text, /Two[^\n]*1/)
      const d = await mcp.tool('query_rows', { collectionId: id, describe: true })
      assert.match(d.text, /Pick \(votes: up to 2 votes each; people vote in the web app, read-only\)/)
      const bad = await mcp.tool('update_fields', { collectionId: id, change: [{ field: 'Pick', votes: { maximum: 3 } }] })
      assert.ok(bad.isError && /single \(one vote each\)/.test(bad.text), bad.text)
      const word = await mcp.tool('update_fields', { collectionId: id, change: [{ field: 'Pick', votes: 'closed' }] })
      assert.ok(word.isError && /single \(one vote each\)/.test(word.text), word.text)
      const closed = await mcp.tool('update_fields', { collectionId: id, change: [{ field: 'Pick', votes: { closed: true } }] })
      assert.equal(closed.isError, false, closed.text)
      assert.deepEqual((await load(id)).collection.fields[0].votes, { max: 2, closed: true })
      await refused(await vote(cho, list[1].id, true, field.id), 409, 'VOTES_CLOSED')
    })
  })
})
