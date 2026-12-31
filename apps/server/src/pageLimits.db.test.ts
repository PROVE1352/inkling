// Roles and the pages only some of them see (docs/adr/3012-*, 3014-*): the rules through the API, who may change them,
// what is said beforehand, moves, copies, the trash, and that nothing opens a page by accident.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimits.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limits-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] roles and limited pages', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const kit = await import('./sweepKit')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  type User = Awaited<ReturnType<typeof h.makeUser>>
  type Json = Record<string, any>
  let apps: Awaited<ReturnType<typeof kit.sweepApps>>
  let owner: User, admin: User, kim: User, lee: User, guest: User
  let ws: string

  before(async () => {
    apps = await kit.sweepApps()
  })
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps?.close()
    await closeDb()
  })

  const req = async (u: User, method: string, url: string, payload?: unknown): Promise<{ status: number; body: Json }> => {
    const a = apps.more.hasRoute({ method: method as 'GET', url: `/api${url.replace(/\?.*/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}` }) || /\/(limit|roles|access)\b/.test(url) ? apps.more : apps.app
    const r = await a.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
    return { status: r.statusCode, body: r.body && String(r.headers['content-type']).includes('json') ? (r.json() as Json) : {} }
  }
  const ok = async (u: User, method: string, url: string, payload?: unknown): Promise<Json> => {
    const r = await req(u, method, url, payload)
    assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`)
    return r.body
  }
  const page = async (u: User, title: string, more: Json = {}): Promise<string> => (await ok(u, 'POST', '/pages', { workspaceId: ws, title, ...more })).page.id
  const role = async (name: string, ...who: User[]): Promise<string> => {
    const id = (await ok(owner, 'POST', `/workspaces/${ws}/roles`, { name })).role.id as string
    for (const u of who) await give(u, id)
    return id
  }
  const rolesOf = async (u: User) => ((await db.execute(sql`SELECT role_id AS id FROM workspace_role_members WHERE user_id = ${u.id} AND workspace_id = ${ws}`)) as unknown as { id: string }[]).map((r) => r.id)
  const give = async (u: User, id: string) => ok(owner, 'PUT', `/workspaces/${ws}/members/${u.id}/roles`, { roleIds: [...(await rolesOf(u)), id] })
  const take = async (u: User, id: string) => ok(owner, 'PUT', `/workspaces/${ws}/members/${u.id}/roles`, { roleIds: (await rolesOf(u)).filter((x) => x !== id) })
  const limit = (id: string, roleIds: string[] | null, by = owner) => ok(by, 'PUT', `/pages/${id}/limit`, { roleIds })
  const sees = async (u: User, id: string) => (await req(u, 'GET', `/pages/${id}/comments`)).status === 200
  const list = async (u: User) => new Set(((await ok(u, 'GET', `/workspaces/${ws}/pages`)).pages as { id: string }[]).map((p) => p.id))
  const who = async (id: string) => {
    const out: string[] = []
    for (const [n, u] of Object.entries({ owner, admin, kim, lee, guest })) {
      const one = await sees(u, id)
      if (u !== guest) assert.equal((await list(u)).has(id), one, `${n}: the list and the page disagree`)
      if (one) out.push(n)
    }
    return out.join(' ')
  }
  const scope = async (id: string) => ((await db.execute(sql`SELECT scope FROM pages WHERE id = ${id}`)) as unknown as { scope: string }[])[0]?.scope

  beforeEach(async () => {
    ;[owner, admin, kim, lee, guest] = await Promise.all(['Owner', 'Admin', 'Kim', 'Lee', 'Guest'].map((n) => h.makeUser(n)))
    ws = (await h.makeWorkspace(owner, [admin, kim, lee])).id
    await db.execute(sql`UPDATE workspace_members SET role = 'admin' WHERE workspace_id = ${ws} AND user_id = ${admin.id}`)
  })

  it('one of the roles, or an invitation to the page itself; owners and admins always', async () => {
    const execs = await role('Execs', kim)
    const hr = await role('HR')
    const folder = await page(owner, 'Board')
    const under = await page(kim, 'Minutes', { parentId: folder })
    assert.equal(await who(under), 'owner admin kim lee')
    await limit(folder, [execs, hr])
    assert.equal(await who(folder), 'owner admin kim')
    assert.equal(await who(under), 'owner admin kim')
    await give(lee, hr)
    assert.equal(await who(under), 'owner admin kim lee')
    // both have to let them pass; the author is no exception
    await limit(under, [hr])
    assert.equal(await who(under), 'owner admin lee')
    await ok(owner, 'PUT', `/pages/${under}/access`, { userId: kim.id, level: 'view' })
    assert.equal(await who(under), 'owner admin kim lee')
    // an invitation below does not open what is above
    await take(kim, execs)
    assert.equal(await who(under), 'owner admin lee')
    assert.equal((await ok(owner, 'GET', `/pages/${under}/access`)).access.people.find((p: Json) => p.userId === kim.id).blocked, true)
    await ok(owner, 'PUT', `/pages/${folder}/access`, { userId: kim.id, level: 'view' })
    assert.equal(await who(under), 'owner admin kim lee')
    // a guest: only by an invitation to the limited page
    await ok(owner, 'PATCH', `/workspaces/${ws}/settings`, { guestInvitePolicy: 'admins' }).catch(() => ({}))
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${folder}, ${guest.id}, 'view')`)
    assert.equal(await who(folder), 'owner admin kim lee guest')
    assert.equal(await who(under), 'owner admin kim lee')
    await limit(under, null)
    assert.equal(await who(under), 'owner admin kim lee guest')
    await limit(folder, null)
    assert.equal(await scope(under), 'shared')
  })

  it('a page one may not see answers like a page that is not there', async () => {
    const execs = await role('Execs')
    const id = await page(kim, 'Secret')
    await limit(id, [execs])
    const gone = '00000000-0000-4000-8000-00000000dead'
    for (const [m, url, body] of [
      ['GET', '/pages/X/limit'], ['PUT', '/pages/X/limit', { roleIds: null }], ['PATCH', '/pages/X', { title: 'x' }], ['DELETE', '/pages/X'], ['GET', '/pages/X/comments'], ['GET', '/pages/X/export?format=md'],
      ['POST', '/pages/X/duplicate', {}], ['GET', '/pages/X/access'], ['GET', '/pages/X/backlinks'], ['POST', '/pages/X/limit/preview', { roleIds: null }],
    ] as [string, string, Json?][]) {
      const a = await req(kim, m, url.replace('X', id), body)
      const b = await req(kim, m, url.replace('X', gone), body)
      assert.equal(a.status, 404, `${m} ${url}`)
      assert.ok(!String(a.body.message ?? '').startsWith('Route '), `no such route: ${m} ${url}`)
      assert.deepEqual(a, b, `${m} ${url}`)
    }
  })

  it('who may change what: roles owners and admins, a limit also people with full access; browser only', async () => {
    const execs = await role('Execs', kim)
    const id = await page(owner, 'Plan')
    assert.equal((await req(kim, 'POST', `/workspaces/${ws}/roles`, { name: 'Mine' })).status, 403)
    assert.equal((await req(kim, 'PUT', `/workspaces/${ws}/members/${kim.id}/roles`, { roleIds: [execs] })).status, 403)
    assert.equal((await req(kim, 'PATCH', `/roles/${execs}`, { name: 'x' })).status, 403)
    assert.equal((await req(kim, 'DELETE', `/roles/${execs}`)).status, 403)
    assert.equal((await req(kim, 'PUT', `/pages/${id}/limit`, { roleIds: [execs] })).status, 403)
    assert.equal((await req(kim, 'POST', `/pages/${id}/limit/preview`, { roleIds: [execs] })).status, 403)
    assert.equal((await req(guest, 'GET', `/workspaces/${ws}/roles`)).status, (await req(guest, 'GET', `/workspaces/00000000-0000-4000-8000-00000000dead/roles`)).status)
    await ok(admin, 'POST', `/workspaces/${ws}/roles`, { name: 'Sales' })
    assert.equal((await req(owner, 'POST', `/workspaces/${ws}/roles`, { name: 'sales' })).body.error.code, 'ROLE_NAME_TAKEN')
    // full access on the page: may limit it, but not shut themselves out
    await ok(owner, 'PUT', `/pages/${id}/access`, { userId: lee.id, level: 'full' })
    await limit(id, [execs], lee)
    assert.equal(await who(id), 'owner admin kim lee')
    const top = await page(owner, 'Top')
    const sub = await page(owner, 'Sub', { parentId: top })
    await ok(owner, 'PUT', `/pages/${top}/access`, { userId: lee.id, level: 'full' })
    const r = await req(lee, 'PUT', `/pages/${sub}/limit`, { roleIds: [execs] })
    assert.equal(r.body.error?.code, 'WOULD_HIDE')
    assert.equal(await scope(sub), 'shared')
    // a role of another workspace is none
    const other = (await h.makeWorkspace(owner)).id
    const foreign = (await ok(owner, 'POST', `/workspaces/${other}/roles`, { name: 'Far' })).role.id
    assert.equal((await req(owner, 'PUT', `/pages/${id}/limit`, { roleIds: [foreign] })).status, 400)
    assert.equal((await req(owner, 'PUT', `/workspaces/${ws}/members/${kim.id}/roles`, { roleIds: [foreign] })).status, 400)
    // connections change none of it
    const pat = (await ok(owner, 'POST', '/tokens', { name: 't', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret
    for (const [m, url] of [['GET', `/workspaces/${ws}/roles`], ['PUT', `/pages/${id}/limit`], ['PUT', `/workspaces/${ws}/members/${kim.id}/roles`], ['DELETE', `/roles/${execs}`]] as const) {
      assert.equal((await apps.more.inject({ method: m, url: `/api${url}`, headers: { authorization: `Bearer ${pat}` }, payload: m === 'PUT' ? { roleIds: null } : undefined })).statusCode, 403, `${m} ${url}`)
    }
  })

  it('says beforehand whom it takes the page from and which links go off; a link does not come back', async () => {
    const execs = await role('Execs', kim)
    const folder = await page(owner, 'Site', { kind: 'folder' })
    const doc = await page(owner, 'Page', { parentId: folder })
    const token = (await ok(owner, 'POST', `/pages/${doc}/share`, {})).shareToken ?? 'x'
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${doc}, ${guest.id}, 'view')`)
    const c = (await ok(owner, 'POST', `/pages/${folder}/limit/preview`, { roleIds: [execs] })).change
    assert.deepEqual(c.lose.map((p: Json) => p.name).sort(), ['Guest', 'Lee'])
    assert.equal(c.links, 1)
    assert.equal(c.first, true)
    assert.equal(c.losesYou, false)
    assert.deepEqual(c.people.map((p: Json) => p.name), ['Admin', 'Owner', 'Kim'])
    assert.equal(await scope(folder), 'shared', 'looking changes nothing')
    await limit(folder, [execs])
    assert.equal((await ok(owner, 'POST', `/pages/${doc}/limit/preview`, { roleIds: [execs] })).change.first, false)
    const shared = async () => ((await db.execute(sql`SELECT share_token AS t FROM pages WHERE id = ${doc}`)) as unknown as { t: string | null }[])[0].t
    assert.equal(await shared(), null)
    assert.equal((await apps.more.inject({ url: `/api/public/${token}` })).statusCode, 404)
    assert.equal((await req(owner, 'POST', `/pages/${doc}/share`, {})).body.error.code, 'PAGE_LIMITED')
    const back = (await ok(owner, 'POST', `/pages/${folder}/limit/preview`, { roleIds: null })).change
    assert.deepEqual(back.gain.map((p: Json) => p.name).sort(), ['Guest', 'Lee'])
    await limit(folder, null)
    assert.equal(await shared(), null, 'the link stays off')
  })

  it('moving never opens: the page takes its limits along, and comes under those of the new place', async () => {
    const execs = await role('Execs', kim)
    const hr = await role('HR', kim, lee)
    const a = await page(owner, 'A')
    const b = await page(owner, 'B')
    const id = await page(owner, 'Moved', { parentId: a })
    const deep = await page(owner, 'Deep', { parentId: id })
    await limit(a, [execs])
    await limit(b, [hr])
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: null })
    assert.equal(await who(deep), 'owner admin kim')
    assert.deepEqual((await ok(owner, 'GET', `/pages/${id}/limit`)).limit.kept.map((k: Json) => k.roleIds), [[execs]])
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: b })
    assert.equal(await who(deep), 'owner admin kim')
    await take(kim, hr)
    assert.equal(await who(deep), 'owner admin')
    // there and back: one kept limit of a kind, not one for each trip
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: null })
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: b })
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: null })
    const now = (await ok(owner, 'GET', `/pages/${id}/limit`)).limit
    assert.deepEqual(now.people.map((p: Json) => p.name), ['Admin', 'Owner'], 'who sees it now')
    // both kept limits count in what a change would do: a role more lets nobody in
    const more = (await ok(owner, 'POST', `/pages/${id}/limit/preview`, { roleIds: [execs, hr] })).change
    assert.deepEqual([more.gain, more.lose, more.people.map((p: Json) => p.name)], [[], [], ['Admin', 'Owner']])
    const kept = now.kept
    assert.equal(kept.length, 2)
    for (const k of kept) await ok(owner, 'PUT', `/pages/${id}/limit`, { drop: k.id })
    assert.equal(await who(deep), 'owner admin kim lee')
    // an open page moved in is limited with everything under it
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: a })
    assert.equal(await scope(deep), 'limited')
    assert.equal(await who(deep), 'owner admin kim')
  })

  it('an invitation from before a move does not open what the page brought along', async () => {
    const execs = await role('Execs')
    const a = await page(owner, 'A')
    const id = await page(owner, 'Moved', { parentId: a })
    await ok(owner, 'PUT', `/pages/${id}/access`, { userId: lee.id, level: 'edit' })
    await limit(a, [execs])
    assert.equal(await sees(lee, id), false)
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: null })
    assert.equal(await sees(lee, id), false, 'the move opened it')
    await ok(owner, 'PUT', `/pages/${id}/access`, { userId: lee.id, level: 'view' })
    assert.equal(await sees(lee, id), true, 'invited since')
  })

  it('someone who would lose the page themselves cannot move or copy it', async () => {
    const execs = await role('Execs')
    const a = await page(owner, 'A')
    await limit(a, [execs])
    await ok(owner, 'PUT', `/pages/${a}/access`, { userId: kim.id, level: 'edit' })
    const id = await page(kim, 'Mine', { parentId: a })
    assert.equal(await sees(kim, id), true)
    assert.equal((await req(kim, 'PATCH', `/pages/${id}`, { parentId: null })).body.error?.code, 'WOULD_HIDE')
    assert.equal((await req(kim, 'POST', `/pages/${id}/duplicate`, { parentId: null })).body.error?.code, 'WOULD_HIDE')
    assert.equal((await ok(kim, 'POST', `/pages/${id}/duplicate`, {})).pages[0].limited, true, 'next to it, fine')
  })

  it('a copy, a map and a template are seen by no more people than the original', async () => {
    const execs = await role('Execs', kim)
    const hr = await role('HR', lee, kim)
    const a = await page(owner, 'A')
    const id = await page(owner, 'Original', { parentId: a })
    const deep = await page(owner, 'Deep', { parentId: id })
    await limit(a, [execs])
    await limit(deep, [hr])
    const copy = (await ok(owner, 'POST', `/pages/${id}/duplicate`, { parentId: null })).pages as Json[]
    assert.deepEqual(copy.map((p) => p.limited), [true, true])
    assert.equal(await who(copy[0].id), 'owner admin kim')
    assert.equal(await who(copy[1].id), 'owner admin kim')
    await take(kim, hr)
    assert.equal(await who(copy[1].id), 'owner admin')
    const map = (await ok(kim, 'POST', `/pages/${id}/expand-canvas`, {})).page
    assert.equal(await who(map.id), 'owner admin kim')
    const t = (await ok(kim, 'POST', `/workspaces/${ws}/templates`, { name: 'T', fromPageId: id })).template
    assert.ok(!JSON.stringify(await ok(lee, 'GET', `/workspaces/${ws}/templates`)).includes(t.id))
    // with its subpages: one of them is hidden from kim by now
    assert.equal((await req(kim, 'POST', `/workspaces/${ws}/templates`, { name: 'T2', fromPageId: id, includeSubpages: true })).body.error.code, 'PARTIAL_TREE')
  })

  it('what is under it and hidden from the person stops a change of the whole', async () => {
    const execs = await role('Execs')
    const top = await page(kim, 'Top')
    const mid = await page(kim, 'Mid', { parentId: top })
    const deep = await page(kim, 'Deep', { parentId: mid })
    await limit(deep, [execs])
    const refused = async (m: string, url: string, body?: Json) => {
      const r = await req(kim, m, url, body)
      assert.equal(r.body.error?.code, 'PARTIAL_TREE', `${m} ${url} ${r.status}`)
      assert.ok(!r.body.error.message.includes('Deep') && !/\d/.test(r.body.error.message))
    }
    await refused('DELETE', `/pages/${top}`)
    await refused('POST', `/pages/${top}/duplicate`, {})
    const elsewhere = await page(kim, 'Elsewhere')
    await refused('PATCH', `/pages/${mid}`, { parentId: elsewhere })
    await refused('GET', `/pages/${top}/export?format=zip`)
    await refused('POST', `/workspaces/${ws}/templates`, { name: 'T', fromPageId: top, includeSubpages: true })
    await ok(owner, 'DELETE', `/pages/${top}`)
  })

  it('trash and back, a parent deleted for good, and private and back', async () => {
    const execs = await role('Execs', kim)
    const a = await page(owner, 'A')
    const id = await page(owner, 'P', { parentId: a })
    const deep = await page(owner, 'D', { parentId: id })
    await limit(a, [execs])
    await ok(owner, 'DELETE', `/pages/${id}`)
    const bin = async (u: User) => JSON.stringify(await ok(u, 'GET', `/workspaces/${ws}/trash`)).includes(id)
    assert.equal(await bin(kim), true)
    assert.equal(await bin(lee), false)
    assert.equal((await req(lee, 'POST', `/pages/${id}/restore`)).status, 404)
    await ok(owner, 'DELETE', `/pages/${a}`)
    await ok(owner, 'POST', `/pages/${id}/restore`)
    assert.equal(await who(deep), 'owner admin kim', 'restored to the top, still limited')
    await ok(owner, 'DELETE', `/pages/${a}/purge`)
    assert.equal(await who(deep), 'owner admin kim')
    await ok(owner, 'PATCH', `/pages/${id}`, { scope: 'private' })
    assert.equal(await who(deep), 'owner')
    await ok(owner, 'PATCH', `/pages/${id}`, { scope: 'shared' })
    assert.equal(await who(deep), 'owner admin kim')
  })

  it('deleting a role opens nothing, and says how much used it', async () => {
    const execs = await role('Execs', kim)
    const id = await page(owner, 'P')
    await limit(id, [execs])
    const shown = (await ok(kim, 'GET', `/workspaces/${ws}/roles`)).roles[0]
    assert.deepEqual([shown.name, shown.memberIds, shown.pages.map((p: Json) => p.title)], ['Execs', [kim.id], ['P']])
    assert.deepEqual((await ok(lee, 'GET', `/workspaces/${ws}/roles`)).roles[0].pages, [], 'the name of a page is for those who see it')
    await ok(owner, 'DELETE', `/roles/${execs}`)
    assert.equal(await who(id), 'owner admin')
    assert.deepEqual((await ok(owner, 'GET', `/pages/${id}/limit`)).limit.own, { roleIds: [] })
  })

  it('leaving the workspace takes the roles along; coming back does not bring them back', async () => {
    const execs = await role('Execs', kim)
    const id = await page(owner, 'P')
    await limit(id, [execs])
    await ok(owner, 'DELETE', `/workspaces/${ws}/members/${kim.id}`)
    await db.execute(sql`INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (${ws}, ${kim.id}, 'member')`)
    assert.equal(await sees(kim, id), false)
  })

  it('instruction pages are for everyone', async () => {
    const execs = await role('Execs', kim)
    const a = await page(owner, 'A')
    const id = await page(owner, 'Rules', { parentId: a })
    await ok(owner, 'PUT', `/pages/${id}/agent-instructions`, { mode: 'always' })
    assert.equal((await req(owner, 'PUT', `/pages/${id}/limit`, { roleIds: [execs] })).body.error.code, 'LIMIT_INSTRUCTIONS')
    assert.equal((await req(owner, 'PUT', `/pages/${a}/limit`, { roleIds: [execs] })).body.error.code, 'LIMIT_INSTRUCTIONS')
    const b = await page(owner, 'B')
    await limit(b, [execs])
    assert.equal((await req(owner, 'PATCH', `/pages/${a}`, { parentId: b })).body.error.code, 'LIMIT_INSTRUCTIONS')
    assert.ok((await req(owner, 'PUT', `/pages/${b}/agent-instructions`, { mode: 'always' })).status === 400)
  })

  it('a file outlives its page only where the same people may read it', async () => {
    const { placeFile } = await import('./fileUses')
    const p = (id: string, limits: string[], more: Json = {}) =>
      ({ id, scope: limits.length ? 'limited' : 'shared', createdBy: null, trashed: false, guests: [], links: [], limits: limits.map((l) => ({ id: l, roles: [l], people: [] })), ...more }) as never
    const own = (id: string, roles: string[], people: string[] = []) => ({ id, roles, people })
    const from = p('x', ['l1'], { limits: [own('l1', ['execs', 'hr'], ['kim'])] })
    for (const [limit, fits] of [[own('l2', ['execs']), true], [own('l2', ['hr', 'execs'], ['kim']), true], [own('l2', []), true], [own('l2', ['execs', 'sales']), false], [own('l2', ['execs'], ['lee']), false]] as const) {
      assert.deepEqual(placeFile(from, [p('copy', ['l2'], { limits: [limit] })], false), fits ? { to: 'page', pageId: 'copy' } : { to: 'delete' }, JSON.stringify(limit))
    }
    assert.deepEqual(placeFile(p('x', ['l1']), [p('open', [])], false), { to: 'delete' })
    assert.deepEqual(placeFile(p('x', ['l1']), [], true), { to: 'delete' })
    assert.deepEqual(placeFile(p('x', ['l1']), [p('open', []), p('same', ['l1', 'l2'])], false), { to: 'page', pageId: 'same' })
    assert.deepEqual(placeFile(p('x', []), [p('lim', ['l1'])], false), { to: 'page', pageId: 'lim' })
    assert.deepEqual(placeFile(p('x', []), [p('lim', ['l1']), p('open', [])], false), { to: 'page', pageId: 'open' })
    assert.deepEqual(placeFile(p('x', []), [p('lim', ['l1']), p('lim2', ['l2'])], false), { to: 'workspace' })
  })

  it('who sees what is in the audit log, by name', async () => {
    const execs = await role('Execs', kim)
    const id = await page(owner, 'P')
    const a = await page(owner, 'A')
    await limit(id, [execs])
    await limit(id, null)
    await limit(a, [execs])
    await ok(owner, 'PATCH', `/pages/${id}`, { parentId: a })
    await take(kim, execs)
    const said = (await db.execute(sql`SELECT action, before, after FROM workspace_audit_events WHERE workspace_id = ${ws} AND (action LIKE 'role.%' OR action LIKE 'page.limit%') ORDER BY created_at, id`)) as unknown as { action: string; before: Json; after: Json }[]
    assert.deepEqual(said.map((s) => s.action).sort(), ['page.limit_removed', 'page.limited', 'page.limited', 'page.limited', 'role.created', 'role.given', 'role.taken'])
    assert.ok(said.some((s) => s.action === 'page.limited' && s.after.by === 'move'))
    assert.deepEqual(said.find((s) => s.action === 'page.limit_removed')!.before.roles, ['Execs'])
  })
})
