import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

// Limits are kept apart by who set them, and what applies is what all of them allow (docs/adr/2768-*).
const HAS_DB = !!process.env.DATABASE_URL
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `/tmp/inkling-ai-limits-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

describe('[db] AI limits', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const held = (await import('./mcpTools/heldConnections')).watchHeldConnections()
  const { sql } = await import('drizzle-orm')
  const { AI_LEVELS } = await import('@inkling/shared')
  const collab = await import('./collab')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Res = { statusCode: number; body: string; json: () => any }
  let kim: U // owner of the workspace
  let lee: U // member
  let ws: string
  let token: string
  let leeToken: string
  const as = (u: U, method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const api = (method: string, url: string, payload?: unknown, t = token) =>
    app.inject({ method: method as 'GET', url: `/api${url}`, headers: { authorization: `Bearer ${t}` }, ...(payload !== undefined ? { payload: payload as object } : {}) }) as Promise<Res>
  const ok = async (r: Promise<Res>) => {
    const x = await r
    assert.ok(x.statusCode < 300, `${x.statusCode} ${x.body}`)
    return x.body ? x.json() : null
  }
  const page = async (title: string, parentId: string | null = null, u = kim) =>
    (await ok(as(u, 'POST', '/pages', { workspaceId: ws, title, ...(parentId ? { parentId } : {}) }))).page.id as string
  const level = (id: string, body: Record<string, unknown>, u = kim) => ok(as(u, 'PUT', `/pages/${id}/ai-access`, body))
  const access = async (id: string) => (await ok(as(kim, 'GET', `/pages/${id}/ai-access`))).access
  const rule = async (id: string) => (await access(id)).effective.level as string
  const rules = (...ids: string[]) => Promise.all(ids.map(rule))
  const seen = async (id: string) => (await api('GET', `/pages/${id}/outline`)).statusCode === 200
  const divider = (id: string, body: Record<string, unknown> = { on: true }, u = kim) => ok(as(u, 'PUT', `/pages/${id}/divider`, body))
  const patch = (id: string, body: Record<string, unknown>, u = kim) => ok(as(u, 'PATCH', `/pages/${id}`, body))
  const box = async (n: number, title = 'Box') => {
    const root = await page(title)
    const p: string[] = []
    for (let i = 0; i < n; i++) p.push(await page(String.fromCharCode(97 + i), root))
    return { root, p }
  }
  const sortOf = async (id: string) => Number(((await db.execute(sql`SELECT sort_order AS s FROM pages WHERE id = ${id}`)) as unknown as { s: number }[])[0].s)
  const stored = async (id: string) =>
    ((await db.execute(sql`SELECT slot, layer, level, opens FROM page_role_access WHERE page_id = ${id} ORDER BY 1, 2, 3`)) as unknown as { slot: string; layer: string; level: string; opens: boolean }[]).map(
      (r) => `${r.slot}/${r.layer}/${r.level}${r.opens ? '/opens' : ''}`,
    )

  before(async () => {
    kim = await h.makeUser('Kim')
    lee = await h.makeUser('Lee')
    ws = (await h.makeWorkspace(kim, [lee])).id
    const mint = async (u: U) => (await ok(as(u, 'POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range: { kind: 'all' } }))).secret as string
    token = await mint(kim)
    leeToken = await mint(lee)
  })

  describe('what a connection stores never holds a person back', () => {
    it('a level that takes nothing away is not stored, and a limit set above later reaches the page', async () => {
      const top = await page('Top')
      const [pinned, plain] = [await page('Pinned', top), await page('Plain', top)]
      assert.equal((await api('PUT', `/pages/${pinned}/ai-access`, { level: 'edit' })).statusCode, 200)
      assert.deepEqual(await stored(pinned), [])
      await level(top, { level: 'read' })
      assert.deepEqual(await rules(pinned, plain), ['read', 'read'])
      assert.equal((await api('PATCH', `/pages/${pinned}`, { title: 'by the agent' })).statusCode, 403)
    })

    it('one that takes something away stays its own: what a person sets above still counts with it', async () => {
      const top = await page('Top s')
      const kid = await page('Suggest here', top)
      assert.equal((await api('PUT', `/pages/${kid}/ai-access`, { level: 'suggest' })).statusCode, 200)
      assert.deepEqual(await stored(kid), ['page/ai/suggest'])
      await level(top, { level: 'read' })
      assert.equal(await rule(kid), 'read')
      await level(top, { level: null })
      assert.equal(await rule(kid), 'suggest')
    })

    it('a page moved into a limited one is limited, whatever a connection asked for before', async () => {
      const [q, ro] = [await page('Q'), await page('Read only')]
      await level(ro, { level: 'read' })
      await api('PUT', `/pages/${q}/ai-access`, { level: 'edit' })
      await patch(q, { parentId: ro })
      assert.equal(await rule(q), 'read')
    })
  })

  describe('the exception', () => {
    it('a person opens one page further than the one above; it is marked, and ends when the page moves', async () => {
      const top = await page('Read folder')
      const kid = await page('Open here', top)
      const below = await page('Below it', kid)
      await level(top, { level: 'read' })
      const p = (await ok(as(kim, 'GET', `/pages/${kid}/ai-access/preview?level=edit`))).preview
      assert.deepEqual([p.exception, p.widens, p.more], [true, true, 2])
      await level(kid, { level: 'edit', seen: p.stamp })
      assert.deepEqual(await stored(kid), ['page/person/edit/opens'])
      assert.deepEqual([await rules(kid, below), (await access(kid)).own.opens], [['edit', 'edit'], true])
      // the folder gets stricter: the page a person opened stays as they said, until it is hidden above
      await level(top, { level: 'suggest' })
      assert.equal(await rule(kid), 'edit')
      const other = await page('Other read folder')
      await level(other, { level: 'read' })
      await patch(kid, { parentId: other })
      assert.deepEqual([await rules(kid, below), await stored(kid)], [['read', 'read'], []])
    })

    it('a connection makes none: it asks', async () => {
      const top = await page('Read folder 2')
      const kid = await page('Kid', top)
      await level(top, { level: 'read' })
      assert.equal((await api('PUT', `/pages/${kid}/ai-access`, { level: 'edit' })).statusCode, 202)
      assert.deepEqual([await rule(kid), await stored(kid)], ['read', []])
    })

    it('one page of a hidden section can be opened, one under a hidden page cannot', async () => {
      const { p: [a, b, c] } = await box(3)
      await divider(a)
      await level(a, { target: 'section', level: 'none' })
      await level(b, { level: 'read' })
      assert.deepEqual([await rules(a, b, c), await seen(a), await seen(b), await seen(c)], [['none', 'read', 'none'], false, true, false])
      const list = (await ok(api('GET', `/workspaces/${ws}/pages`))).pages.map((x: { id: string }) => x.id) as string[]
      assert.deepEqual([a, b, c].map((x) => list.includes(x)), [false, true, false])
    })
  })

  describe('who may take a limit away', () => {
    it('setting the same again keeps it for both: neither lifts the part of the other', async () => {
      const p = await page('Set by the owner')
      await level(p, { level: 'read' })
      await level(p, { level: 'read' }, lee)
      assert.equal((await as(lee, 'PUT', `/pages/${p}/ai-access`, { level: 'edit' })).statusCode, 403)
      await level(p, { level: null }, lee)
      assert.equal((await as(lee, 'PUT', `/pages/${p}/ai-access`, { level: null })).statusCode, 403, 'nothing of theirs is left')
      const theirs = await page('Set by a member', null, lee)
      await level(theirs, { level: 'read' }, lee)
      assert.equal((await access(theirs)).can.page.take, true, 'the dialog offers it to an admin')
      await level(theirs, { level: 'read' })
      assert.equal((await access(theirs)).can.page.take, false)
      await level(theirs, { level: null }, lee)
      assert.equal(await rule(theirs), 'read', 'the admin set it too')
      const q = await page('Set by the owner 2')
      await level(q, { level: 'suggest' })
      assert.equal((await api('PUT', `/pages/${q}/ai-access`, { level: 'suggest' }, leeToken)).statusCode, 200)
      assert.equal((await api('PUT', `/pages/${q}/ai-access`, { level: 'edit' }, leeToken)).statusCode, 202)
      const r = (await ok(as(lee, 'GET', `/workspaces/${ws}/ai-access/requests`))).requests.find((x: { pageId: string }) => x.pageId === q)
      assert.deepEqual([r.canDecide, r.would], [false, null])
      assert.equal((await as(lee, 'POST', `/ai-access-requests/${r.id}/decide`, { accept: true, seen: 'x' })).statusCode, 403)
      assert.deepEqual(await rules(p, q), ['read', 'suggest'])
    })

    it('someone who narrows it further takes back only their own part', async () => {
      const p = await page('Two limits')
      await level(p, { level: 'read' })
      await level(p, { level: 'none' }, lee)
      assert.equal(await rule(p), 'none')
      await level(p, { level: null }, lee)
      assert.equal(await rule(p), 'read')
      assert.equal((await as(lee, 'PUT', `/pages/${p}/ai-access`, { level: 'edit' })).statusCode, 403)
      await level(p, { level: null })
      assert.equal(await rule(p), 'edit')
    })

    it('sections: the same', async () => {
      const { p: [a, b] } = await box(2)
      await divider(a)
      await level(a, { target: 'section', level: 'read' })
      assert.equal((await as(lee, 'PUT', `/pages/${a}/ai-access`, { target: 'section', level: null })).statusCode, 403)
      await level(a, { target: 'section', level: 'none' }, lee)
      await level(a, { target: 'section', level: null }, lee)
      assert.deepEqual(await rules(a, b), ['read', 'read'])
    })

    it('a page moved between two limits of two people stays under both', async () => {
      const [kims, lees] = [await page('Kim read'), await page('Lee read', null, lee)]
      await level(kims, { level: 'read' })
      await level(lees, { level: 'read' }, lee)
      const x = await page('Moved', kims)
      await patch(x, { parentId: lees })
      await level(lees, { level: null }, lee)
      assert.deepEqual(await rules(lees, x), ['edit', 'read'])
      // and back under the same limit of the same author nothing is left behind
      await patch(x, { parentId: kims })
      await level(kims, { level: null })
      assert.equal(await rule(x), 'read', 'kept from the first move until a person drops it')
      await level(x, { level: null })
      assert.equal(await rule(x), 'edit')
    })
  })

  describe('sections', () => {
    it('hidden and shown again: every page has the limit it had', async () => {
      const { p: [a, b, c, d] } = await box(4)
      await divider(a)
      await level(b, { level: 'read' })
      await level(c, { level: 'append', format: 'dated' })
      await level(d, { level: 'none' })
      const was = await Promise.all([a, b, c, d].map(async (x) => (await access(x)).effective))
      assert.equal((await api('PUT', `/pages/${a}/ai-access`, { target: 'section', level: 'none' })).statusCode, 200)
      assert.deepEqual(await rules(a, b, c, d), ['none', 'none', 'none', 'none'])
      await level(a, { target: 'section', level: null })
      assert.deepEqual(await Promise.all([a, b, c, d].map(async (x) => (await access(x)).effective)), was)
      // the same with a level instead of "nothing set"
      await level(a, { target: 'section', level: 'none' })
      await level(a, { target: 'section', level: 'suggest' })
      assert.deepEqual(await rules(a, b, c, d), ['suggest', 'read', 'read', 'none'])
    })

    it('changing its level writes one row', async () => {
      const { p } = await box(5)
      await divider(p[0])
      await level(p[0], { target: 'section', level: 'read' })
      const count = async () => ((await db.execute(sql`SELECT count(*)::int AS n FROM page_role_access WHERE page_id = ANY(${`{${p.join(',')}}`}::uuid[])`)) as unknown as { n: number }[])[0].n
      assert.equal(await count(), 1)
      await level(p[0], { target: 'section', level: 'none' })
      assert.equal(await count(), 1)
      await divider(p[3])
      await level(p[3], { target: 'section', level: null })
      assert.deepEqual(await rules(...p), ['none', 'none', 'none', 'edit', 'edit'])
    })

    it('a list sorted by title: new, renamed and moved pages, and turning it on', async () => {
      const root = await page('Titles')
      const [a, m, z] = [await page('a', root), await page('m', root), await page('z', root)]
      await ok(as(kim, 'PUT', `/pages/${root}/child-sort`, { childSort: 'title' }))
      await divider(m)
      await level(m, { target: 'section', level: 'none' })
      assert.deepEqual(await rules(a, m, z), ['edit', 'none', 'none'])
      const [b, n] = [await page('b', root), await page('n', root)]
      assert.deepEqual(await rules(b, n), ['edit', 'none'])
      await patch(b, { title: 'y' })
      assert.equal(await rule(b), 'none')
      await patch(b, { title: 'b' })
      assert.equal(await rule(b), 'none', 'a name does not open it')
      const [from, moved] = [await page('Elsewhere'), await page('c')]
      await patch(moved, { parentId: from })
      await patch(moved, { parentId: root })
      assert.equal(await rule(moved), 'edit')
      // the divider's page gets another name: what is after it now is hidden, what was stays so
      await patch(m, { title: 'aa' })
      assert.deepEqual(await rules(a, moved, n), ['edit', 'none', 'none'])
      // from by hand to by title: the order changes under the same dividers
      const { root: r2, p: [x1, x2, x3] } = await box(3)
      await patch(x1, { title: '9' })
      await divider(x2)
      await level(x2, { target: 'section', level: 'read' })
      assert.deepEqual(await rules(x1, x2, x3), ['edit', 'read', 'read'])
      await patch(x1, { title: 'zz' })
      await ok(as(kim, 'PUT', `/pages/${r2}/child-sort`, { childSort: 'title' }))
      assert.deepEqual(await rules(x1, x2, x3), ['read', 'read', 'read'])
    })

    it('a divider goes with its page: moved, trashed, back, and gone for good', async () => {
      const { root, p: [a, b, c, d] } = await box(4)
      const place = await page('Place')
      await divider(b)
      await level(b, { target: 'section', level: 'none' })
      await patch(b, { parentId: place })
      assert.deepEqual(await rules(a, b, c, d), ['edit', 'none', 'none', 'none'])
      assert.equal(await rule(await page('new here', root)), 'edit')
      const { p: [e, f, g] } = await box(3)
      await divider(e)
      await level(e, { target: 'section', level: 'read' })
      await divider(f)
      await level(f, { target: 'section', level: 'none' })
      await ok(as(kim, 'DELETE', `/pages/${f}`))
      assert.equal(await rule(g), 'none')
      await ok(as(kim, 'POST', `/pages/${f}/restore`, {}))
      await level(f, { target: 'section', level: 'read' })
      assert.deepEqual(await rules(e, f, g), ['read', 'read', 'read'], 'nothing is left over from the way there and back')
      await level(f, { target: 'section', level: 'none' })
      await ok(as(kim, 'DELETE', `/pages/${f}`))
      await ok(as(kim, 'DELETE', `/pages/${f}/purge`))
      assert.equal(await rule(g), 'none')
      // a parent with a whole hidden section deleted for good, and its children promoted by the purge
      await ok(as(kim, 'DELETE', `/pages/${root}`))
      await ok(as(kim, 'DELETE', `/pages/${root}/purge`))
    })

    it('two lines on one page: both limits count', async () => {
      const { p: [a, b, c] } = await box(3)
      await divider(a)
      await level(a, { target: 'section', level: 'read' })
      await divider(b)
      await level(b, { target: 'section', level: null })
      await level(b, { target: 'section', level: 'suggest' })
      await divider(b, { on: true, from: a })
      assert.deepEqual(await rules(a, b, c), ['read', 'read', 'read'])
      assert.equal((await access(b)).section.level, 'read')
    })
  })

  // A limit is lifted, or an exception made to it, by who set it and by owners and admins of the workspace.
  describe('a member does not get past a limit somebody else set', () => {
    const put = (id: string, body: object) => as(lee, 'PUT', `/pages/${id}/ai-access`, body)
    const own = (id: string) => ok(as(lee, 'PUT', `/pages/${id}/owner`, { ownerId: lee.id }))
    const no = async (r: Promise<Res>, what: string) => assert.equal((await r).statusCode, 403, what)

    it('by becoming the owner of the page', async () => {
      const p = await page('Limited')
      await level(p, { level: 'none' })
      await own(p)
      await no(put(p, { level: null }), 'the limit of the page')
      const folder = await page('Folder')
      const child = await page('In it', folder)
      await level(folder, { level: 'read' })
      await own(child)
      await no(put(child, { level: 'edit' }), 'an exception to the folder')
      const can = (await as(lee, 'GET', `/pages/${child}/ai-access`)).json().access.can.page
      assert.deepEqual([can.max.level, can.byOthers, can.lift], ['read', true, false], 'the dialog offers no wider level')
      assert.deepEqual(await rules(p, child), ['none', 'read'])
      await level(child, { level: 'edit' })
      assert.equal(await rule(child), 'edit', 'an admin may')
    })

    it('by drawing a divider above the pages of others', async () => {
      const { root, p } = await box(3)
      await level(root, { level: 'read' })
      const mine = await page('Mine', root, lee)
      await patch(mine, { sortOrder: -5 }, lee)
      await divider(mine, { on: true }, lee)
      await own(mine)
      await no(put(mine, { target: 'section', level: 'edit' }), 'an exception for all pages under the line')
      assert.deepEqual(await rules(...p, mine), ['read', 'read', 'read', 'read'])
    })

    it('by an exception, not even to a limit of their own: owners and admins make those', async () => {
      const folder = await page('Lee folder', null, lee)
      const [a, b] = [await page('A', folder, lee), await page('B', folder, lee)]
      await level(folder, { level: 'read' }, lee)
      await divider(b, { on: true }, lee)
      const none = async (what: string) => {
        assert.deepEqual(await rules(folder, a, b), ['read', 'read', 'read'], what)
        assert.equal(((await db.execute(sql`SELECT 1 FROM page_role_access WHERE opens AND page_id IN (${folder}, ${a}, ${b})`)) as unknown as unknown[]).length, 0, what)
      }
      for (const wider of ['edit', 'suggest', 'append']) {
        await no(put(a, { level: wider }), wider)
        await no(put(b, { target: 'section', level: wider }), `section ${wider}`)
        assert.equal((await ok(as(lee, 'GET', `/pages/${a}/ai-access/preview?level=${wider}`))).preview.allowed, false)
      }
      const can = (await ok(as(lee, 'GET', `/pages/${b}/ai-access`))).access.can
      assert.deepEqual([can.page.max.level, can.page.byOthers, can.section.max.level], ['read', false, 'read'], 'what the dialog offers')
      // allowing what the own connection asks for is the same thing
      assert.equal((await api('PUT', `/pages/${a}/ai-access`, { level: 'edit' }, leeToken)).statusCode, 202)
      const asked = async (u: U) => (await ok(as(u, 'GET', `/workspaces/${ws}/ai-access/requests`))).requests.find((x: { pageId: string }) => x.pageId === a)
      const r = await asked(lee)
      assert.equal(r.canDecide, false)
      const { would } = await asked(kim)
      await no(as(lee, 'POST', `/ai-access-requests/${r.id}/decide`, { accept: true, seen: would.stamp }), 'their connection asks')
      await none('refused')
      // nor on a private page of theirs
      await patch(folder, { scope: 'private' }, lee)
      await no(put(a, { level: 'edit' }), 'private')
      await patch(folder, { scope: 'shared' }, lee)
      await none('after all')
      // lifting it there and limiting the rest does it
      await level(b, { level: 'read' }, lee)
      await level(folder, { level: null }, lee)
      assert.deepEqual(await rules(a, b), ['edit', 'read'])
    })

    it('one an admin made holds as it was made, also when they are no admin any more, and stops nobody', async () => {
      const mia = await h.makeUser('Mia')
      const be = (role: string) => db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${mia.id}, ${role}) ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = ${role}`)
      await be('admin')
      const folder = await page('Mia folder')
      const [open, kid] = [await page('Open', folder), await page('Other', folder)]
      await level(folder, { level: 'read' })
      await level(open, { level: 'edit' }, mia)
      for (const how of ['admin', 'member', 'gone']) {
        if (how === 'member') await be('member')
        if (how === 'gone') await db.execute(sql`DELETE FROM workspace_members WHERE workspace_id = ${ws} AND user_id = ${mia.id}`)
        const { p: [x, y, z] } = await box(3)
        for (const [what, r] of [
          ['move', () => api('PATCH', `/pages/${x}`, { parentId: y })],
          ['order', () => api('PATCH', `/pages/${y}`, { sortOrder: 7 })],
          ['line', () => api('PUT', `/pages/${y}/divider`, { on: true })],
          ['narrow', () => api('PUT', `/pages/${x}/ai-access`, { level: 'read' })],
          ['trash', () => api('DELETE', `/pages/${z}`)],
        ] as const) assert.ok((await r()).statusCode < 300, `${how}: ${what}`)
        assert.deepEqual(await rules(open, kid), ['edit', 'read'], how)
      }
      // what it opened it closes when an admin takes it back, limits of members below included
      const below = await page('Below', open, lee)
      await level(below, { level: 'read' }, lee)
      await no(put(await page('In it', below, lee), { level: 'edit' }), 'a member under it')
      await level(open, { level: null })
      assert.deepEqual(await rules(open, below), ['read', 'read'])
    })

    it('an exception of a divider, a page or a copy does not go along to another place', async () => {
      const { root: from, p: [line, next] } = await box(2)
      await level(from, { level: 'read' })
      await divider(line)
      await level(line, { target: 'section', level: 'edit' })
      await level(next, { level: 'append' })
      const { root, p } = await box(3)
      await level(root, { level: 'read' })
      const seenBefore = (await ok(as(lee, 'GET', `/pages/${line}/ai-access/preview?parentId=${root}&sortOrder=-5`))).preview
      assert.deepEqual([seenBefore.widens, seenBefore.there.level], [false, 'read'], 'the dialog knows it')
      await patch(line, { parentId: root, sortOrder: -5 }, lee)
      assert.deepEqual(await rules(...p, line), ['read', 'read', 'read', 'read'])
      assert.ok(!(await stored(line)).some((r) => r.endsWith('/opens')))
      const { root: tree, p: [kid] } = await box(1)
      await level(tree, { level: 'read' })
      await level(kid, { level: 'edit' })
      const copied = (await ok(as(lee, 'POST', `/pages/${tree}/duplicate`, { parentId: root, subpages: true }))).pages as { id: string }[]
      assert.equal(copied.length, 2)
      for (const c of copied) assert.equal(await rule(c.id), 'read')
    })

    it('opening a section opens the pages the dialog counted, and leaves nothing behind', async () => {
      const { root, p: [first, head, b, c] } = await box(4)
      const under = await page('Under b', b)
      const all = [first, head, b, c, under]
      await level(root, { level: 'read' })
      await divider(head)
      const now = await rules(...all)
      const view = (await ok(as(kim, 'GET', `/pages/${head}/ai-access/preview?target=section&level=edit`))).preview
      await level(head, { target: 'section', level: 'edit', seen: view.stamp })
      const then = await rules(...all)
      assert.deepEqual(then, ['read', 'edit', 'edit', 'edit', 'edit'])
      assert.equal(view.more + view.opens.total, then.filter((x, i) => x !== now[i]).length)
      await level(head, { target: 'section', level: null })
      assert.deepEqual(await rules(...all), now)
      await level(root, { level: null })
      assert.deepEqual(await rules(...all), ['edit', 'edit', 'edit', 'edit', 'edit'])
    })

    it('by the divider of an opened section: drawn, moved or cut, it opens no page that was limited, and leaves none open', async () => {
      const opened = async () => {
        const { root, p } = await box(5)
        await level(root, { level: 'read' })
        await divider(p[1])
        await level(p[1], { target: 'section', level: 'edit' })
        assert.deepEqual(await rules(...p), ['read', 'edit', 'edit', 'edit', 'edit'])
        return p
      }
      for (const who of [lee, kim]) {
        const cut = await opened()
        await divider(cut[3], { on: true }, who)
        assert.deepEqual(await rules(...cut), ['read', 'edit', 'edit', 'read', 'read'], 'the part after the new line closes')
        await level(cut[1], { target: 'section', level: null })
        assert.deepEqual(await rules(...cut), ['read', 'read', 'read', 'read', 'read'], 'taken back as a whole')
        const up = await opened()
        await divider(up[0], { on: true, from: up[1] }, who)
        assert.deepEqual(await rules(...up), ['read', 'edit', 'edit', 'edit', 'edit'], 'moved to a page that was limited')
        const down = await opened()
        await divider(down[2], { on: true, from: down[1] }, who)
        assert.deepEqual(await rules(...down), ['read', 'read', 'edit', 'edit', 'edit'])
        const row = (await ok(as(who, 'GET', `/workspaces/${ws}/pages`))).pages.find((x: { id: string }) => x.id === down[2])
        assert.equal(row.aiSection.opens, true, 'the page list says that it is an exception')
      }
    })

    it('who made an exception as an admin and is none now may narrow it, not widen it', async () => {
      const ann = await h.makeUser('Ann')
      await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${ann.id}, 'admin')`)
      const folder = await page('Ann folder')
      const open = await page('Ann open', folder)
      await level(folder, { level: 'read' })
      await level(open, { level: 'edit' }, ann)
      await db.execute(sql`UPDATE workspace_members SET role = 'member' WHERE workspace_id = ${ws} AND user_id = ${ann.id}`)
      const max = async () => (await ok(as(ann, 'GET', `/pages/${open}/ai-access`))).access.can.page.max.level
      assert.equal(await max(), 'edit')
      await level(open, { level: 'suggest' }, ann)
      assert.deepEqual([await rule(open), await max()], ['suggest', 'suggest'])
      await no(as(ann, 'PUT', `/pages/${open}/ai-access`, { level: 'edit' }), 'wider again')
      await no(as(ann, 'PUT', `/pages/${await page('Another', folder)}/ai-access`, { level: 'suggest' }), 'another one')
      // the admin's limit is not lost with the page: neither elsewhere, nor for what is under it, nor in a copy
      const kid = await page('Ann kid', open)
      const free = await page('Free')
      const copy = (await ok(as(ann, 'POST', `/pages/${open}/duplicate`, { parentId: free, subpages: false }))).pages[0].id as string
      await patch(kid, { parentId: free }, ann)
      await patch(open, { parentId: free }, ann)
      for (const id of [open, kid, copy]) {
        await as(ann, 'PUT', `/pages/${id}/ai-access`, { level: null })
        await no(as(ann, 'PUT', `/pages/${id}/ai-access`, { level: 'edit' }), 'the read of the folder came along')
        assert.equal(await rule(id), 'read')
      }
      const back = await page('Ann back', folder)
      await db.execute(sql`UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ${ws} AND user_id = ${ann.id}`)
      await level(back, { level: 'append' }, ann)
      await db.execute(sql`UPDATE workspace_members SET role = 'member' WHERE workspace_id = ${ws} AND user_id = ${ann.id}`)
      await level(back, { level: null }, ann)
      assert.equal(await rule(back), 'read', 'taken back where it is')
    })

    it('by the question after a move: it is asked of who may say yes', async () => {
      const [from, to] = [await page('From'), await page('To')]
      const p = await page('Moved on', from, lee)
      await level(from, { level: 'read' })
      await patch(p, { parentId: to }, lee)
      const ask = async (u: U) => (await ok(as(u, 'GET', `/pages/${p}/ai-access/preview?parentId=${to}`))).preview
      assert.deepEqual([(await ask(lee)).widens, (await ask(lee)).allowed, (await ask(kim)).allowed], [true, false, true])
      await no(as(lee, 'PATCH', `/pages/${p}`, { parentId: to, aiAccess: 'follow' }), 'the answer')
      const own = await page('Own', null, lee)
      const q = await page('Own page', own, lee)
      await level(own, { level: 'read' }, lee)
      await patch(q, { parentId: to }, lee)
      assert.equal((await ok(as(lee, 'GET', `/pages/${q}/ai-access/preview?parentId=${to}`))).preview.allowed, true, 'their own limit')
    })

    it('by moving a page into a section an admin opened', async () => {
      const { root, p: [head, other] } = await box(2)
      const { root: from, p: [x, y] } = await box(2)
      await level(root, { level: 'read' })
      await level(from, { level: 'read' })
      await divider(other)
      await level(other, { target: 'section', level: 'edit' })
      assert.deepEqual(await rules(head, other), ['read', 'edit'])
      await patch(x, { parentId: root }, lee)
      await patch(head, { sortOrder: (await sortOf(other)) + 5 }, lee)
      assert.deepEqual(await rules(x, head), ['read', 'read'], 'they keep what held them')
      await ok(as(lee, 'PUT', `/pages/${root}/child-sort`, { childSort: 'title' }))
      await patch(y, { parentId: root, title: 'zzz' }, lee)
      assert.equal(await rule(y), 'read', 'also in a list by title')
      assert.equal(await rule(await page('zzzz new', root, lee)), 'edit', 'a new page takes the level of the section')
    })

    it('by taking a page out of the trash after its divider is gone', async () => {
      const { p: [head, x] } = await box(2)
      await divider(head)
      await level(head, { target: 'section', level: 'none' })
      await ok(as(lee, 'DELETE', `/pages/${x}`))
      await divider(head, { on: false }, lee)
      await ok(as(lee, 'POST', `/pages/${x}/restore`, {}))
      assert.deepEqual(await rules(head, x), ['none', 'none'])
    })

    it('by making the page private and shared again', async () => {
      const p = await page('Theirs', null, lee)
      const child = await page('Child', p, lee)
      await level(p, { level: 'read' })
      await level(child, { level: 'none' })
      await patch(p, { scope: 'private' }, lee)
      await no(put(p, { level: null }), 'while it is private')
      await no(put(child, { level: 'edit' }), 'nor its sub-page')
      await patch(p, { scope: 'shared' }, lee)
      assert.deepEqual(await rules(p, child), ['read', 'none'])
    })
  })

  // Where the dividers stand decides what AI may do on pages that do not exist yet.
  describe('a connection does not move the dividers of a list with a limited one', () => {
    const refused = async (what: string, r: Promise<Res>) => {
      const x = await r
      assert.equal(x.statusCode, 403, `${what}: ${x.statusCode} ${x.body}`)
      assert.equal(x.json().error.code, 'AI_ACCESS_LIMITED', what)
    }
    it('by order, parent, title, trash and restore', async () => {
      const { root, p: [a, b, c, open] } = await box(4)
      const place = await page('Place 2')
      await divider(b)
      await level(b, { target: 'section', level: 'none' })
      await divider(open)
      await level(open, { target: 'section', level: null })
      await level(open, { level: null })
      assert.equal(await rule(open), 'edit')
      // the reproduced one: the open line goes to the front, and what is made at the end later is visible
      await refused('order', api('PATCH', `/pages/${open}`, { sortOrder: (await sortOf(a)) - 10 }))
      await refused('order to the end', api('PATCH', `/pages/${open}`, { sortOrder: 1e9 }))
      await refused('away', api('PATCH', `/pages/${open}`, { parentId: place }))
      await refused('moving the line', api('PUT', `/pages/${a}/divider`, { on: true, from: open }))
      await refused('a new line', api('PUT', `/pages/${a}/divider`, { on: true }))
      await ok(api('PUT', `/pages/${open}/divider`, { on: true, label: 'its name' }))
      // a page without a line may move
      assert.equal((await api('PATCH', `/pages/${a}`, { sortOrder: (await sortOf(a)) - 10 })).statusCode, 200)
      // a page with a line does not come in either
      const { p: [other] } = await box(1)
      await divider(other)
      await refused('in', api('PATCH', `/pages/${other}`, { parentId: root }))
      assert.equal(await seen(other), true)
      // back from the trash it would cut the section again
      await ok(as(kim, 'DELETE', `/pages/${open}`))
      await refused('restore', api('POST', `/pages/${open}/restore`, {}))
      await ok(as(kim, 'POST', `/pages/${open}/restore`, {}))
      assert.deepEqual(await rules(b, c), ['none', 'none'])
      assert.equal(await rule(open), 'edit')
    })

    it('a line that has a limit it can see: not trashed, not renamed in a list by title', async () => {
      const { root, p: [a, b] } = await box(2)
      await divider(a)
      await level(a, { target: 'section', level: 'append' })
      await level(a, { level: 'edit' })
      assert.equal(await rule(a), 'edit')
      await refused('trash', api('DELETE', `/pages/${a}`))
      assert.equal((await api('PATCH', `/pages/${a}`, { title: 'renamed' })).statusCode, 200, 'by hand a name moves nothing')
      await ok(as(kim, 'PUT', `/pages/${root}/child-sort`, { childSort: 'title' }))
      await refused('rename', api('PATCH', `/pages/${a}`, { title: 'zzz' }))
      assert.equal(await rule(b), 'append')
    })

    it('what a person opened in a hidden section stays open until a person changes it', async () => {
      const { root, p: [head, first, open, last] } = await box(4)
      const place = await page('Place 3')
      await divider(head)
      await level(head, { target: 'section', level: 'none' })
      await level(open, { level: 'edit' })
      const before = await stored(open)
      assert.ok(before.some((r) => r.endsWith('/opens')), before.join())
      const same = async (what: string) => {
        assert.deepEqual(await stored(open), before, what)
        assert.equal(await seen(open), true, what)
        assert.deepEqual(await rules(first, last), ['none', 'none'], what)
      }
      await refused('a line on it', api('PUT', `/pages/${open}/divider`, { on: true, label: 'mine' }))
      await same('a line on it')
      await refused('another parent', api('PATCH', `/pages/${open}`, { parentId: place }))
      await same('another parent')
      await refused('the top level', api('PATCH', `/pages/${open}`, { parentId: null }))
      await same('the top level')
      await refused('by title', api('PUT', `/pages/${root}/child-sort`, { childSort: 'title' }))
      await same('by title')
      // within its section it may move, and its name and text are the connection's to edit
      assert.equal((await api('PATCH', `/pages/${open}`, { sortOrder: (await sortOf(last)) + 10 })).statusCode, 200)
      assert.equal((await api('PATCH', `/pages/${open}`, { title: 'renamed' })).statusCode, 200)
      await same('inside the section')
      // a person ends it by the same move
      await patch(open, { parentId: place })
      assert.ok(!(await stored(open)).some((r) => r.endsWith('/opens')))
    })

    it('nor does it end by order: across a line, by a line above it, by restoring under a parent that is gone', async () => {
      const { p: [h1, a, open, h2, z] } = await box(5)
      await divider(h1)
      await level(h1, { target: 'section', level: 'append' })
      await divider(h2)
      await level(h2, { target: 'section', level: 'read' })
      await level(open, { level: 'edit' })
      const before = await stored(open)
      await refused('across a line', api('PATCH', `/pages/${open}`, { sortOrder: (await sortOf(z)) + 10 }))
      assert.deepEqual(await stored(open), before)
      await refused('a line above it', api('PUT', `/pages/${a}/divider`, { on: true, label: 'mine' }))
      assert.deepEqual(await stored(open), before)
      const up = await page('Goes away')
      const child = await page('Opened', up)
      await level(up, { level: 'append' })
      await level(child, { level: 'edit' })
      const was = await stored(child)
      assert.ok(was.some((r) => r.endsWith('/opens')), was.join())
      await ok(as(kim, 'DELETE', `/pages/${child}`))
      await ok(as(kim, 'DELETE', `/pages/${up}`))
      const back = await api('POST', `/pages/${child}/restore`, {})
      assert.ok(back.statusCode >= 400, `${back.statusCode} ${back.body}`)
      assert.deepEqual(await stored(child), was)
    })
  })

  it('twelve at once: people and connections reading and writing levels and properties do not stop the server', async () => {
    const root = await page('Pool')
    const kid = await page('Kid', root)
    const secret = (await ok(as(kim, 'POST', '/pages', { workspaceId: ws, title: 'Secret', kind: 'collection' }))).page.id as string
    const fields = [{ id: 'f1', name: 'Text', type: 'text' }, { id: 'f2', name: 'Rel', type: 'relation', relation: { targetPageId: secret } }]
    const open = (await ok(as(kim, 'POST', '/pages', { workspaceId: ws, title: 'Open', kind: 'collection', fields }))).page.id as string
    const row = (await ok(as(kim, 'POST', `/pages/${open}/collection/rows`, { title: 'r' }))).row.id as string
    await level(root, { level: 'read' })
    await level(secret, { level: 'none' })
    const shown = (await ok(api('GET', `/pages/${open}/collection`))).collection.fields as { id: string }[]
    const storm = async (what: string, one: (i: number) => Promise<Res>) => {
      const t = Date.now()
      const codes = (await Promise.all(Array.from({ length: 12 }, (_, i) => one(i)))).map((r) => r.statusCode)
      assert.ok(codes.every((c) => c < 500), `${what}: ${codes.join(' ')}`)
      assert.ok(Date.now() - t < 9_000, `${what}: ${Date.now() - t} ms`) // under the pool's lock timeout
    }
    await storm('GET ai-access by a connection', () => api('GET', `/pages/${kid}/ai-access`))
    await storm('GET ai-access by people', () => as(lee, 'GET', `/pages/${kid}/ai-access`))
    await storm('previews', () => as(kim, 'GET', `/pages/${root}/ai-access/preview?level=edit`))
    await storm('PUT ai-access', (i) => (i % 2 ? api('PUT', `/pages/${kid}/ai-access`, { level: 'read' }) : as(kim, 'PUT', `/pages/${kid}/ai-access`, { level: i % 4 ? 'read' : null })))
    await storm('PUT fields by a connection', (i) => api('PUT', `/pages/${open}/collection/fields`, { fields: shown.map((f) => (f.id === 'f1' ? { ...f, name: `Text ${i}` } : f)) }))
    await storm('PUT fields by people', (i) => as(kim, 'PUT', `/pages/${open}/collection/fields`, { fields: fields.map((f) => (f.id === 'f1' ? { ...f, name: `Text ${i}` } : f)) }))
    await storm('cells', (i) => (i % 2 ? api : (m: string, u: string, b: unknown) => as(kim, m, u, b))('PATCH', `/pages/${row}/props`, { props: { f1: String(i) } }))
  })

  it('every rule read by the server equals the pages the database hides', async () => {
    // random trees, limits, dividers and moves; a fixed seed, so a failure repeats
    let x = 7
    const rnd = (n: number) => (x = (x * 1103515245 + 12345) & 0x7fffffff) % n
    const w = (await h.makeWorkspace(kim, [lee])).id
    const ids: string[] = []
    const make = async (parentId: string | null) => (await ok(as(kim, 'POST', '/pages', { workspaceId: w, title: `t${rnd(50)}`, ...(parentId ? { parentId } : {}) }))).page.id as string
    for (let i = 0; i < 24; i++) ids.push(await make(i < 4 ? null : ids[rnd(ids.length)]))
    const { readAiRules } = await import('./aiRules')
    const { aiHiddenIdsSql } = await import('./aiScope')
    const some = () => ids[rnd(ids.length)]
    for (let step = 0; step < 160; step++) {
      const u = rnd(3) ? kim : lee
      const id = some()
      const was = await readAiRules(db, ids)
      const kind = rnd(7)
      if (kind === 0) await as(u, 'PUT', `/pages/${id}/divider`, { on: rnd(3) > 0 })
      else if (kind === 1) await as(u, 'PUT', `/pages/${id}/ai-access`, { target: rnd(2) ? 'page' : 'section', level: [...AI_LEVELS, null][rnd(6)] })
      else if (kind === 2) await as(u, 'PATCH', `/pages/${id}`, { parentId: rnd(4) ? some() : null })
      else if (kind === 3) await as(u, 'PATCH', `/pages/${id}`, { sortOrder: rnd(20000) })
      else if (kind === 4) await as(u, 'PUT', `/pages/${id}/pin`, { pinned: rnd(2) === 1 })
      else if (kind === 5) {
        await as(u, 'DELETE', `/pages/${id}`)
        await as(u, 'POST', `/pages/${id}/restore`, {})
      } else await as(u, 'PUT', `/pages/${id}/child-sort`, { childSort: rnd(2) ? 'title' : 'manual' })
      const now = await readAiRules(db, ids)
      const hidden = new Set(((await db.execute(sql`SELECT h.id FROM ${aiHiddenIdsSql(kim.id)} h`)) as unknown as { id: string }[]).map((r) => r.id))
      const { aiRuleWidens } = await import('@inkling/shared')
      for (const p of ids) {
        assert.equal(now.get(p)!.level === 'none', hidden.has(p), `step ${step} (${kind}): ${p}`)
        // whatever is arranged, nothing opens; only a level a person sets does
        if (kind !== 1) assert.equal(aiRuleWidens(was.get(p)!, now.get(p)!), false, `step ${step} (${kind}) opened ${p}: ${was.get(p)!.level} → ${now.get(p)!.level}`)
      }
    }
  })

  it('no transaction of all this asked the pool for a second connection', () => {
    assert.deepEqual(held.take(), [])
  })
})
