// Titles of limited pages that a security review got out as somebody without the role (docs/adr/3017-*), asked the way it did: limit the
// page, give it a new title, ask again. And what was decided with it: what a connection may not move, whom the dialog names.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/pageLimitReview.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limitreview-${process.pid}`
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'
process.env.EXPERIMENTAL_FEATURES = 'plugins,sheets-sync,vault-sync'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import type { FastifyInstance } from 'fastify'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] limited pages: what the review found', { skip: !HAS_DB, timeout: 600_000 }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const kit = await import('./sweepKit')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { drainChangeLog } = await import('./context/changeLog')
  const { drainOutbox } = await import('./outbox')
  const { setAutomationApp } = await import('./automations/runner')
  type Json = Record<string, any>
  type Who = { cookie: string } | { bearer: string } | null
  let apps: Awaited<ReturnType<typeof kit.sweepApps>>
  let w: Awaited<ReturnType<typeof kit.makeWorld>>
  let execs: string
  let api: string // a token of `other`, who has the role

  const appOf = (method: string, url: string): FastifyInstance => {
    const at = `/api${url.replace(/\?.*/, '')}`.split('/')
    const hit = apps.routes.find((r) => r.method === method && r.url.split('/').length === at.length && r.url.split('/').every((x, i) => x.startsWith(':') || x === at[i]))
    assert.ok(hit, `no route ${method} ${url}`)
    return hit.app
  }
  const ask = async (who: Who, method: string, url: string, payload?: unknown) => {
    const headers: Record<string, string> = !who ? {} : 'cookie' in who ? { cookie: who.cookie } : { authorization: `Bearer ${who.bearer}` }
    const r = await appOf(method, url).inject({ method: method as 'GET', url: `/api${url}`, headers, ...(payload !== undefined ? { payload: payload as object } : {}) })
    return { status: r.statusCode, text: r.body, body: (String(r.headers['content-type']).includes('json') ? r.json() : {}) as Json }
  }
  const ok = async (who: Who, method: string, url: string, payload?: unknown): Promise<Json> => {
    const r = await ask(who, method, url, payload)
    assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${r.text}`)
    return r.body
  }
  const make = async (title: string, more: Json = {}, who: Who = w.people.owner): Promise<string> => (await ok(who, 'POST', '/pages', { workspaceId: w.ws, title, ...more })).page.id
  const limit = (id: string, roleIds: string[] | null = [execs]) => ok(w.people.owner, 'PUT', `/pages/${id}/limit`, { roleIds })
  const rename = (id: string, title: string) => ok(w.people.owner, 'PATCH', `/pages/${id}`, { title })
  const sees = async (who: Who, id: string) => (await ask(who, 'GET', `/pages/${id}/comments`)).status === 200
  const quiet = (r: { text: string }, what: string, ...ids: string[]) => {
    assert.doesNotMatch(r.text, /SECRET/, what)
    for (const x of ids) assert.ok(!r.text.includes(x), `${what}: names ${x}`)
  }

  before(async () => {
    apps = await kit.sweepApps()
    w = await kit.makeWorld(apps)
    const { owner, other } = w.people
    execs = (await ok(owner, 'POST', `/workspaces/${w.ws}/roles`, { name: 'Execs' })).role.id
    await ok(owner, 'PUT', `/workspaces/${w.ws}/members/${other.id}/roles`, { roleIds: [execs] })
    // the world has a section where AI may only suggest: not what this is about
    await ok(owner, 'PUT', `/pages/${w.id.vault}/divider`, { on: false })
    api = (await ok(other, 'POST', '/tokens', { name: 'Bot', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret
  })
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps?.close()
    await closeDb()
  })

  it('1. runs of automations: a row one does not see leaves no run, also after it is gone', async () => {
    const { owner, member, other } = w.people
    const note = (await ok(owner, 'GET', `/pages/${w.id.board}/collection`)).collection.fields.find((f: Json) => f.name === 'Note').id
    await ok(owner, 'POST', `/collections/${w.id.board}/automations`, { name: 'Tell', trigger: { type: 'fieldChanged', fieldId: note }, actions: [{ type: 'notify', creator: true, message: 'hi' }] })
    const row = (await ok(owner, 'POST', `/pages/${w.id.board}/collection/rows`, { title: 'Row' })).row.id
    await limit(row)
    await rename(row, 'SECRET-ROW')
    await ok(owner, 'PATCH', `/pages/${row}/props`, { props: { [note]: 'v' } })
    for (let i = 0; i < 5; i++) {
      await drainChangeLog()
      await drainOutbox('automation')
    }
    const runs = (who: Who) => ask(who, 'GET', `/collections/${w.id.board}/automations/runs`)
    const mine = await runs(other)
    assert.ok(mine.text.includes('SECRET-ROW'), `there is a run: ${mine.text}`)
    quiet(await runs(member), 'runs', row)
    const n = (await runs(member)).body.runs.length
    await ok(owner, 'DELETE', `/pages/${row}`)
    quiet(await runs(member), 'runs of a trashed row', row)
    await ok(owner, 'DELETE', `/pages/${row}/purge`)
    const left = await runs(member)
    quiet(left, 'runs of a purged row', row)
    assert.equal(left.body.runs.length, n)
  })

  const settled = async () => {
    for (let i = 0; i < 5; i++) {
      await drainChangeLog()
      await drainOutbox('automation')
    }
  }
  const runsOf = (who: Who, id: string) => ask(who, 'GET', `/collections/${id}/automations/runs`)

  it('1a. a run that failed says why, in full, only to the person it ran as', async () => {
    const { owner, member, other } = w.people
    setAutomationApp(apps.app)
    const top = await make('Top', { kind: 'folder' })
    const to = await make('Target', { kind: 'collection', parentId: top })
    const from = await make('Open source', { kind: 'collection' })
    const rule = (await ok(other, 'POST', `/collections/${from}/automations`, { name: 'Copy', trigger: { type: 'rowAdded' }, actions: [{ type: 'addRow', collectionId: to, title: 'x' }] })).automation.id
    await limit(top)
    await rename(to, 'SECRET-DB')
    await ok(owner, 'PUT', `/pages/${to}/lock`, { locked: true })
    for (let i = 0; i < 5; i++) await ok(owner, 'POST', `/pages/${from}/collection/rows`, { title: `Row ${i}` })
    await settled()
    const mine = (await runsOf(other, from)).body.runs as Json[]
    assert.equal(mine.length, 5)
    assert.match(mine[0].error, /SECRET-DB.*PAGE_LOCKED/)
    for (const who of [member, owner, { bearer: api }]) {
      const r = await runsOf(who, from)
      quiet(r, 'runs', to)
      assert.equal(r.body.runs[0].error, 'this action was refused (PAGE_LOCKED)')
    }
    const told = (await db.execute(sql`SELECT user_id AS id, excerpt FROM notifications WHERE page_id = ${from} AND excerpt LIKE '%turned off%'`)) as unknown as { id: string; excerpt: string }[]
    assert.deepEqual(told.map((n) => n.id), [other.id])
    assert.doesNotMatch(told[0].excerpt, /SECRET/)
    // somebody else takes the rule over: what the one before was told stays theirs
    await ok(owner, 'PATCH', `/collections/${from}/automations/${rule}`, { name: 'Copy 2' })
    quiet(await runsOf(owner, from), 'the next author', to)
    // from before there were two texts
    await db.execute(sql`UPDATE automation_runs SET ran_as = NULL, error_shown = NULL WHERE automation_id = ${rule}`)
    assert.equal((await runsOf(other, from)).body.runs[0].error, 'this action was refused')
    // the database it wrote to is deleted for good: its name goes from the runs of its author too
    await db.execute(sql`UPDATE automation_runs SET ran_as = ${other.id}, error_shown = 'this action was refused (PAGE_LOCKED)' WHERE automation_id = ${rule}`)
    assert.match((await runsOf(other, from)).text, /SECRET-DB/)
    await ok(owner, 'PUT', `/pages/${to}/lock`, { locked: false })
    await ok(owner, 'DELETE', `/pages/${to}`)
    await ok(owner, 'DELETE', `/pages/${to}/purge`)
    const last = await runsOf(other, from)
    quiet(last, 'runs that wrote to what is gone', to)
    assert.equal(last.body.runs[0].error, 'this action was refused (PAGE_LOCKED)')
  })

  it('1a. a limited row that was taken to Private and deleted for good leaves no run', async () => {
    const { owner, member, other } = w.people
    const c = await make('With a rule', { kind: 'collection' })
    await ok(owner, 'PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'n', name: 'N', type: 'text' }, { id: 'm', name: 'M', type: 'text' }] })
    await ok(other, 'POST', `/collections/${c}/automations`, { name: 'Fill', trigger: { type: 'fieldChanged', fieldId: 'n' }, actions: [{ type: 'setFields', props: { m: 'x' } }] })
    const row = (await ok(other, 'POST', `/pages/${c}/collection/rows`, { title: 'Row' })).row.id
    await limit(row)
    await rename(row, 'SECRET-ROW')
    await ok(owner, 'PUT', `/pages/${row}/lock`, { locked: true })
    await ok(owner, 'PATCH', `/pages/${row}/props`, { props: { n: 'v' } })
    await settled()
    await ok(owner, 'PUT', `/pages/${row}/lock`, { locked: false })
    assert.match((await runsOf(other, c)).text, /SECRET-ROW/)
    assert.equal((await runsOf(member, c)).body.runs.length, 0)
    await ok(other, 'PATCH', `/pages/${row}`, { parentId: null, scope: 'private' })
    assert.equal((await runsOf(member, c)).body.runs.length, 0)
    await ok(other, 'DELETE', `/pages/${row}`)
    await ok(other, 'DELETE', `/pages/${row}/purge`)
    for (const who of [member, owner, other]) assert.equal((await runsOf(who, c)).body.runs.length, 0)
  })

  it('1b. a rule does nothing on rows its author does not see, is not turned off by them, and runs on the others', async () => {
    const { owner, member } = w.people
    setAutomationApp(apps.app)
    const c = await make('Open board', { kind: 'collection' })
    const log = await make('Open log', { kind: 'collection' })
    await ok(owner, 'PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'n', name: 'N', type: 'text' }, { id: 'm', name: 'M', type: 'text' }] })
    const on = { trigger: { type: 'fieldChanged', fieldId: 'n' } }
    await ok(member, 'POST', `/collections/${c}/automations`, { name: 'Tell', ...on, actions: [{ type: 'addRow', collectionId: log, title: 'changed by {{me}}' }] })
    await ok(member, 'POST', `/collections/${c}/automations`, { name: 'Fill', ...on, actions: [{ type: 'setFields', props: { m: 'x' } }] })
    const open = (await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: 'Open' })).row.id
    const row = (await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: 'Hidden' })).row.id
    await limit(row)
    for (let i = 0; i < 6; i++) await ok(owner, 'PATCH', `/pages/${row}/props`, { props: { n: `v${i}` } })
    await settled()
    const logged = async () => (await ok(owner, 'GET', `/pages/${log}/collection`)).rows.length
    assert.equal(await logged(), 0)
    assert.equal((await runsOf(owner, c)).body.runs.length, 0)
    const told = (await db.execute(sql`SELECT count(*)::int AS n FROM notifications WHERE page_id = ${c} AND excerpt LIKE '%turned off%'`)) as unknown as { n: number }[]
    assert.equal(told[0].n, 0)
    await ok(owner, 'PATCH', `/pages/${open}/props`, { props: { n: 'v' } })
    await settled()
    assert.equal(await logged(), 1)
    assert.equal((await ok(member, 'GET', `/pages/${c}/collection`)).rows.find((x: Json) => x.id === open).props.m, 'x')
  })

  it('1c. a sync of somebody who does not see every row stops without telling why', async () => {
    const { owner, member } = w.people
    const c = await make('From a sheet 2', { kind: 'collection' })
    const row = (await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: 'SECRET-ROW' })).row.id
    await limit(row)
    await db.execute(sql`INSERT INTO collection_sheet_syncs (page_id, workspace_id, url, key_column, created_by) VALUES (${c}, ${w.ws}, 'https://docs.google.com/spreadsheets/d/x/edit', 'A', ${member.id})`)
    const { runSheetSync } = await import('./routes/sheetSync')
    await runSheetSync(c).catch(() => undefined)
    const [s] = (await db.execute(sql`SELECT last_error AS e FROM collection_sheet_syncs WHERE page_id = ${c}`)) as unknown as { e: string }[]
    assert.match(s.e, /cannot change this whole database/)
  })

  it('a connection does not take a limited page to Private by a page above it, nor back', async () => {
    const { owner, other } = w.people
    const top = await make('Mine', {}, other)
    const mid = await make('Mine below', { parentId: top }, other)
    const low = await make('Mine limited', { parentId: mid }, other)
    await limit(low)
    const scope = (who: Who, s: string) => ask(who, 'PATCH', `/pages/${top}`, { scope: s, parentId: null })
    const no = await scope({ bearer: api }, 'private')
    assert.deepEqual([no.status, no.body.error?.code], [403, 'AUDIENCE_CHANGES'], no.text)
    assert.ok(await sees(owner, low))
    // the person may, and then the way back is theirs too
    await ok(other, 'PATCH', `/pages/${top}`, { scope: 'private', parentId: null })
    assert.equal((await scope({ bearer: api }, 'shared')).body.error?.code, 'AUDIENCE_CHANGES')
    await ok(other, 'PATCH', `/pages/${top}`, { scope: 'shared', parentId: null })
    assert.ok(await sees(owner, low))
    await limit(low, null)
    await ok({ bearer: api }, 'PATCH', `/pages/${top}`, { scope: 'private', parentId: null })
  })

  it('1a. the last error of a sheet sync names no page', async () => {
    const { owner, member, other } = w.people
    const c = await make('From a sheet', { kind: 'collection' })
    const row = (await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: 'Row' })).row.id
    await limit(row)
    await rename(row, 'SECRET-ROW')
    await ok(owner, 'PUT', `/pages/${row}/lock`, { locked: true })
    await db.execute(sql`INSERT INTO collection_sheet_syncs (page_id, workspace_id, url, key_column, created_by) VALUES (${c}, ${w.ws}, 'https://docs.google.com/spreadsheets/d/x/edit', 'A', ${other.id})`)
    const { runSheetSync } = await import('./routes/sheetSync')
    await assert.rejects(runSheetSync(c), /PAGE_LOCKED/)
    const r = await ask(member, 'GET', `/pages/${c}/collection/sheet-sync`)
    assert.match(r.text, /PAGE_LOCKED/)
    quiet(r, 'sync', row)
  })

  it('1b. an automation does not write the title of a limited row where others read it', async () => {
    const { owner } = w.people
    setAutomationApp(apps.app) // the one with the rows of databases
    const from = await make('From', { kind: 'collection' })
    const to = await make('To', { kind: 'collection' })
    await ok(owner, 'POST', `/collections/${from}/automations`, { name: 'Copy', trigger: { type: 'rowAdded' }, actions: [{ type: 'addRow', collectionId: to, title: 'New: {{page}}' }] })
    const add = async (title: string) => {
      await ok(owner, 'POST', `/pages/${from}/collection/rows`, { title })
      for (let i = 0; i < 5; i++) {
        await drainChangeLog()
        await drainOutbox('automation')
      }
      return ((await ok(owner, 'GET', `/pages/${to}/collection`)).rows as Json[]).map((r) => r.title)
    }
    assert.deepEqual(await add('open'), ['New: open'])
    await limit(from)
    assert.deepEqual(await add('SECRET'), ['New: open'])
    await limit(to)
    assert.deepEqual((await add('SECRET2')).length, 1, 'two limits of their own are not the same people')
  })

  it('2. the default place for pages of agents: neither named nor used by those who do not see it', async () => {
    const { owner, member } = w.people
    const f = await make('AI inbox', { kind: 'folder' })
    await ok(owner, 'PUT', `/workspaces/${w.ws}/settings/agent-default-parent`, { pageId: f })
    assert.ok((await ask(member, 'GET', '/workspaces')).text.includes(f), 'told while it is open')
    await limit(f)
    await rename(f, 'SECRET-FOLDER')
    for (const who of [member, { bearer: w.token }]) {
      quiet(await ask(who, 'GET', '/workspaces'), 'workspaces', f)
      quiet(await ask(who, 'GET', `/workspaces/${w.ws}/settings`), 'settings', f)
    }
    const placed = await ok({ bearer: api }, 'POST', '/pages', { workspaceId: w.ws, title: 'By a bot' })
    assert.equal(placed.page.parentId, f, 'whoever sees the folder: in there')
    assert.equal(await sees(member, placed.page.id), false)
    const top = await ask({ bearer: w.token }, 'POST', '/pages', { workspaceId: w.ws, title: 'By another bot' })
    assert.equal(top.body.page?.parentId, null, top.text)
    quiet(top, 'the new page', f)
  })

  it('3. a rotation: a current subpage one does not see is none, and stays the one of those who do', async () => {
    const { owner, member } = w.people
    const log = await make('Log')
    await ok(owner, 'PUT', `/pages/${log}/rotation`, { mode: 'month' })
    const sub = (await ok(owner, 'POST', `/pages/${log}/rotation/target`, {})).pageId
    await limit(sub)
    await rename(sub, 'SECRET-SUB')
    quiet(await ask(member, 'GET', `/pages/${log}/rotation`), 'rotation', sub)
    quiet(await ask(member, 'PUT', `/pages/${log}/rotation`, { mode: 'month' }), 'rotation set', sub)
    const a = await ask(member, 'POST', `/pages/${log}/rotation/target`, {})
    quiet(a, 'target', sub)
    assert.notEqual(a.body.pageId, log)
    assert.equal((await ok(member, 'POST', `/pages/${log}/rotation/target`, {})).pageId, a.body.pageId, 'one of their own, once')
    assert.equal((await ok(owner, 'POST', `/pages/${log}/rotation/target`, {})).pageId, sub, 'the others keep theirs')
    // by size: the same, without a new subpage for every line
    await db.execute(sql`UPDATE page_rotations SET mode = 'size', max_bytes = 1 WHERE page_id = ${log}`)
    await db.execute(sql`INSERT INTO page_docs (page_id, state) SELECT ${log}, d.state FROM page_docs d WHERE d.page_id = ${w.id.plan} ON CONFLICT DO NOTHING`)
    await db.execute(sql`UPDATE page_rotations SET max_bytes = (SELECT octet_length(state) * 3 / 4 FROM page_docs WHERE page_id = ${log}) WHERE page_id = ${log}`)
    const one = (await ok(member, 'POST', `/pages/${log}/rotation/target`, {})).pageId
    assert.equal((await ok(member, 'POST', `/pages/${log}/rotation/target`, {})).pageId, one)
    const [cur] = (await db.execute(sql`SELECT current_page_id AS id FROM page_rotations WHERE page_id = ${log}`)) as unknown as { id: string }[]
    assert.equal(cur.id, sub)
  })

  const invite = async (page: string) => {
    const guest = await h.makeUser('Invited')
    const email = `x${randomBytes(4).toString('hex')}@example.com`
    await db.execute(sql`UPDATE users SET email = ${email}, email_verified_at = now() WHERE id = ${guest.id}`)
    // the address was unknown when it was invited
    await db.execute(sql`UPDATE users SET email = 'gone@example.com' WHERE id = ${guest.id}`)
    const r = await ok(w.people.owner, 'PUT', `/pages/${page}/access`, { email, level: 'view' })
    await db.execute(sql`UPDATE users SET email = ${email} WHERE id = ${guest.id}`)
    return { guest, email, token: String(r.invite.link).split('/').pop()! }
  }

  it('4. an invitation to a page that was limited since', async () => {
    const { owner, member } = w.people
    const folder = await make('Open folder', { kind: 'folder' })
    const id = await make('Invited to', { parentId: folder })
    const { guest, email, token } = await invite(id)
    assert.equal((await ok(guest, 'GET', `/page-invites/${token}`)).invite.pageTitle, 'Invited to')
    await limit(folder)
    await rename(id, 'SECRET-INVITE')
    for (const u of [guest, member]) {
      const r = await ask(u, 'GET', `/page-invites/${token}`)
      assert.equal(r.status, 404)
      assert.equal(r.body.error?.code, 'INVALID_INVITE')
      assert.equal((await ask(u, 'POST', `/page-invites/${token}/accept`, {})).status, 404)
    }
    await limit(folder, null)
    // a limit of the page's own lets the invited pass, and only them; the dialog names them
    const change = (await ok(owner, 'POST', `/pages/${id}/limit/preview`, { roleIds: [execs] })).change
    assert.deepEqual(change.invited, [email])
    await limit(id)
    assert.deepEqual((await ok(owner, 'GET', `/pages/${id}/limit`)).limit.invited, [email])
    assert.equal((await ok(w.people.other, 'GET', `/pages/${id}/limit`)).limit.invited, undefined, 'addresses are for those who manage it')
    assert.equal((await ask(member, 'GET', `/page-invites/${token}`)).status, 404, 'another address')
    assert.equal((await ok(guest, 'GET', `/page-invites/${token}`)).invite.pageTitle, 'SECRET-INVITE')
    await ok(guest, 'POST', `/page-invites/${token}/accept`, {})
    assert.equal(await sees(guest, id), true)
  })

  it('4b. a limit withdraws the invitations of those who do not decide about the page', async () => {
    const { owner, member, other } = w.people
    await db.execute(sql`UPDATE workspaces SET guest_invite_policy = 'members' WHERE id = ${w.ws}`)
    const folder = await make('Of a member', { kind: 'folder' })
    const id = await make('Three invitations', { parentId: folder })
    const send = async (who: Who, name: string) => {
      const email = `${name}${randomBytes(4).toString('hex')}@example.com`
      await ok(who, 'PUT', `/pages/${id}/access`, { email, level: 'view' })
      return email
    }
    const byOwner = await send(owner, 'a')
    const byEditor = await send(member, 'b')
    const byFull = await send(other, 'c')
    const former = await send(w.people.other, 'd')
    await db.execute(sql`UPDATE page_invites SET invited_by = NULL WHERE email = ${former}`)
    await ok(owner, 'PUT', `/pages/${folder}/access`, { userId: other.id, level: 'full' })
    const change = (await ok(owner, 'POST', `/pages/${id}/limit/preview`, { roleIds: [execs] })).change
    assert.deepEqual(change.invited, [byOwner, byFull])
    assert.deepEqual(change.withdrawn, [byEditor, former])
    const left = async () => ((await db.execute(sql`SELECT email FROM page_invites WHERE page_id = ${id} ORDER BY email`)) as unknown as { email: string }[]).map((r) => r.email)
    assert.equal((await left()).length, 4, 'asking changes nothing')
    await limit(id)
    assert.deepEqual(await left(), [byOwner, byFull])
    // the rights of the moment the limit is set
    await ok(owner, 'PUT', `/pages/${folder}/access`, { userId: other.id, level: 'edit' })
    await limit(id)
    assert.deepEqual(await left(), [byOwner])
    assert.deepEqual((await ok(owner, 'POST', `/pages/${id}/limit/preview`, { roleIds: null })).change.withdrawn, [])
    await db.execute(sql`UPDATE workspaces SET guest_invite_policy = 'admins' WHERE id = ${w.ws}`)
  })

  it('5. charts on published pages: from what every member sees, whoever turned them on', async () => {
    const { owner, member } = w.people
    await ok(owner, 'PATCH', `/pages/${w.id.home}/share`, { includeCharts: true })
    const show = () => ask(null, 'GET', `/public/${w.share.doc}`)
    const staff = (await ok(owner, 'GET', `/pages/${w.id.staff}/collection`)).collection.fields as Json[]
    const note = staff.find((f) => f.name === 'Note')!.id
    const open = (await ok(owner, 'POST', `/pages/${w.id.staff}/collection/rows`, { title: 'Open', props: { [note]: 'openvalue' } })).row.id
    assert.match((await show()).text, /openvalue/, 'there is a chart')
    const change = async (id: string) => (await ok(owner, 'POST', `/pages/${id}/limit/preview`, { roleIds: [execs] })).change.charts
    assert.equal(await change(w.id.staff), 1)
    assert.equal(await change(w.id.staffRow), 1)
    assert.equal(await change(w.id.plan), 0)
    // one row: out of the numbers, also of a kept render
    await limit(w.id.staffRow)
    await ok(owner, 'PATCH', `/pages/${w.id.staffRow}/props`, { props: { [note]: 'SECRET-SALARY' } })
    const part = await show()
    quiet(part, 'a limited row')
    assert.match(part.text, /openvalue/)
    assert.equal((await ok(owner, 'GET', `/pages/${w.id.home}/share`)).charts.hidden, 0)
    // the whole database
    await show()
    await limit(w.id.staff)
    await ok(owner, 'PATCH', `/pages/${open}/props`, { props: { [note]: 'SECRET-OPEN' } })
    const none = await show()
    quiet(none, 'a limited database')
    assert.doesNotMatch(none.text, /openvalue/)
    assert.equal((await ok(owner, 'GET', `/pages/${w.id.home}/share`)).charts.hidden, 1)
    assert.equal(await sees(member, w.id.staff), false)
    await limit(w.id.staff, null)
  })

  it('5b. a rollup on a published page reads nothing out of a limited database', async () => {
    const { owner } = w.people
    const pay = await make('Pay', { kind: 'collection' })
    const people = await make('People', { kind: 'collection' })
    await ok(owner, 'PUT', `/pages/${pay}/collection/fields`, { fields: [{ id: 'sum', name: 'Sum', type: 'text' }] })
    await ok(owner, 'PUT', `/pages/${people}/collection/fields`, {
      fields: [{ id: 'rel', name: 'Pay', type: 'relation', relation: { targetPageId: pay } }, { id: 'roll', name: 'Rolled', type: 'rollup', rollup: { relationFieldId: 'rel', targetFieldId: 'sum', fn: 'showUnique' } }],
    })
    const p = (await ok(owner, 'POST', `/pages/${pay}/collection/rows`, { title: 'P', props: { sum: 'rolledvalue' } })).row.id
    await ok(owner, 'POST', `/pages/${people}/collection/rows`, { title: 'Kim', props: { rel: [p] } })
    const { exportForAll } = await import('./charts/render')
    const cfg = { type: 'bar', source: { type: 'collection', collectionId: people }, groupBy: { field: 'rel' }, measure: { fn: 'count' } } as never
    const data = async () => JSON.stringify(await exportForAll(owner.id, w.ws)(cfg))
    await rename(p, 'SECRET-P')
    assert.match(await data(), /SECRET-P/, 'while it is open')
    await limit(pay)
    assert.doesNotMatch(await data(), /SECRET/)
  })

  it("5c. a manager's own private database may still be published, but not what it takes from elsewhere", async () => {
    const { owner, member } = w.people
    const pay = await make('Pay 2', { kind: 'collection' })
    const p = (await ok(owner, 'POST', `/pages/${pay}/collection/rows`, { title: 'SECRET-P2' })).row.id
    await limit(pay)
    const mine = await make('Mine', { kind: 'collection', scope: 'private' })
    await ok(owner, 'PUT', `/pages/${mine}/collection/fields`, { fields: [{ id: 'k', name: 'Kind', type: 'text' }] })
    const row = (await ok(owner, 'POST', `/pages/${mine}/collection/rows`, { title: 'Row', props: { k: 'minevalue' } })).row.id
    const { exportForAll } = await import('./charts/render')
    const data = async (who: { id: string }, field: string) =>
      JSON.stringify(await exportForAll(who.id, w.ws)({ type: 'bar', source: { type: 'collection', collectionId: mine }, groupBy: { field }, measure: { fn: 'count' } } as never))
    assert.match(await data(owner, 'k'), /minevalue/)
    assert.equal(await data(member, 'k'), 'null')
    await ok(owner, 'PUT', `/pages/${mine}/collection/fields`, { fields: [{ id: 'k', name: 'Kind', type: 'text' }, { id: 'rel', name: 'Pay', type: 'relation', relation: { targetPageId: pay } }] })
    await ok(owner, 'PATCH', `/pages/${row}/props`, { props: { rel: [p] } })
    assert.equal(await data(owner, 'rel'), 'null')
  })

  it('6. a page that was limited, then private, then deleted for good: its lines stay closed', async () => {
    const { other, member } = w.people
    const f = await make('F6', { kind: 'folder' })
    await limit(f)
    const id = await make('Six', { parentId: f }, other)
    await ok(other, 'POST', `/pages/${id}/append`, { markdown: '## SECRET-HEADING\n\nSECRET-BODY\n' }).catch(async () => {
      await db.execute(sql`INSERT INTO page_changes (workspace_id, page_id, anchor, heading_path, kind, after_text, scope, owner_id, actor_id) VALUES (${w.ws}, ${id}, 'a1', 'SECRET-HEADING', 'section_added', 'SECRET-BODY', 'limited', ${other.id}, ${other.id})`)
    })
    await drainChangeLog()
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM page_changes WHERE page_id = ${id} AND scope = 'limited'`)) as unknown as { n: number }[]
    assert.ok(n > 0, 'there are lines')
    const look = async (when: string) => {
      quiet(await ask(member, 'GET', `/workspaces/${w.ws}/activity?limit=100`), `activity, ${when}`, id)
      quiet(await ask({ bearer: w.token }, 'GET', `/changes?since=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}`), `changes, ${when}`, id)
    }
    await look('limited')
    await ok(other, 'PATCH', `/pages/${id}`, { parentId: null, scope: 'private' })
    await drainChangeLog()
    await look('private')
    await ok(other, 'DELETE', `/pages/${id}`)
    await drainChangeLog()
    await look('trashed')
    await ok(other, 'DELETE', `/pages/${id}/purge`)
    await look('purged')
    assert.equal(((await db.execute(sql`SELECT count(*)::int AS n FROM page_changes WHERE page_id = ${id} AND scope NOT IN ('closed', 'private')`)) as unknown as { n: number }[])[0].n, 0)
  })

  it('7. a limit and an invitation at the same moment: whoever may not invite any more does not', async () => {
    const { owner, member, guest } = w.people
    await db.execute(sql`UPDATE workspaces SET guest_invite_policy = 'members' WHERE id = ${w.ws}`)
    const answers = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const id = await make(`Race ${i}`)
      const known = i % 2 === 0
      const [a, b] = await Promise.all([
        ask(owner, 'PUT', `/pages/${id}/limit`, { roleIds: [execs] }),
        ask(member, 'PUT', `/pages/${id}/access`, known ? { userId: guest.id, level: 'view' } : { email: `r${i}${randomBytes(3).toString('hex')}@example.com`, level: 'view' }),
      ])
      assert.equal(a.status, 200)
      const [r] = (await db.execute(sql`
        SELECT EXISTS (SELECT 1 FROM page_grants g JOIN page_limits l ON l.page_id = g.page_id WHERE g.page_id = ${id} AND g.updated_at > l.set_at)
            OR EXISTS (SELECT 1 FROM page_invites g JOIN page_limits l ON l.page_id = g.page_id WHERE g.page_id = ${id} AND g.created_at > l.set_at) AS late
      `)) as unknown as { late: boolean }[]
      assert.equal(r.late, false, `round ${i}: ${b.status} ${b.text}`)
      answers.add(String(b.status))
      // taking somebody off is a change by the same right
      if (known && b.status === 200) assert.equal((await ask(member, 'DELETE', `/pages/${id}/access/${guest.id}`)).status, 404)
    }
    assert.ok(answers.has('404') || answers.has('403'), `the limit came first at least once: ${[...answers]}`)
    await db.execute(sql`UPDATE workspaces SET guest_invite_policy = 'admins' WHERE id = ${w.ws}`)
  })

  it('the history of a database: a call is as large as the rows one sees, and links to rows one does not see are no change', async () => {
    const { owner, member } = w.people
    const secret = await make('Hidden rows', { kind: 'collection' })
    const target = (await ok(owner, 'POST', `/pages/${secret}/collection/rows`, { title: 'SECRET-TARGET' })).row.id
    await limit(secret)
    const c = await make('With history', { kind: 'collection' })
    await ok(owner, 'PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'n', name: 'N', type: 'text' }, { id: 'rel', name: 'Rel', type: 'relation', relation: { targetPageId: secret } }] })
    const rows: string[] = []
    for (let i = 0; i < 9; i++) rows.push((await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: `R${i}` })).row.id)
    await limit(rows[8])
    await rename(rows[8], 'SECRET-ROW')
    const batch = (list: { id: string; props: Json }[]) => ok(owner, 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: list })
    // the two hidden kinds of change are past the five rows a list shows
    await batch(rows.map((id) => ({ id, props: { n: 'v' } })))
    // links of many rows in one change
    const linked = async (list: string[], cells: (i: number) => Json) => {
      const call = randomUUID()
      for (const [i, id] of list.entries()) {
        await db.execute(sql`INSERT INTO row_changes (page_id, collection_id, call_id, kind, cells, actor_id, source) VALUES (${id}, ${c}, ${call}, 'cells', ${JSON.stringify(cells(i))}::jsonb, ${owner.id}, 'web')`)
      }
    }
    await ask(owner, 'GET', `/pages/${c}/row-history`) // what waits is stored
    await linked(rows.slice(0, 8), (i) => ({ rel: [[], [target], 'relation'], ...(i < 6 ? { n: ['v', 'w', 'text'] } : {}) }))
    await linked(rows.slice(0, 2), () => ({ rel: [[target], [], 'relation'] }))
    const history = async (who: Who, more = '') => {
      const r = await ask(who, 'GET', `/pages/${c}/row-history${more}`)
      assert.equal(r.status, 200, r.text)
      return { ...r, calls: (r.body.calls as Json[]).filter((x) => x.rows.some((y: Json) => y.event === 'changed')) }
    }
    const all = await history(owner)
    assert.deepEqual(all.calls.slice(0, 3).map((x) => x.rowCount), [2, 8, 9])
    for (const who of [member, { bearer: w.token }]) {
      const r = await history(who)
      quiet(r, 'history', rows[8], target)
      assert.deepEqual(r.calls.slice(0, 2).map((x) => x.rowCount), [6, 8])
    }
    // taking back a call: only the rows one sees, and nothing of the others is said
    const call = all.calls[2].call
    const none = await ask(member, 'POST', `/pages/${c}/row-history/undo`, { call: all.calls[0].call })
    quiet(none, 'undo of links', target)
    assert.equal(none.body.cells ?? 0, 0)
    quiet(none, 'undo', rows[8])
    const undone = await ask(member, 'POST', `/pages/${c}/row-history/undo`, { call })
    quiet(undone, 'undo', rows[8], target)
    const [kept] = (await db.execute(sql`SELECT props->>'n' AS n FROM pages WHERE id = ${rows[8]}`)) as unknown as { n: string }[]
    assert.equal(kept.n, 'v')
    for (const url of [`/pages/${rows[8]}/row-history`, `/pages/${rows[8]}/row-history?call=${call}`]) assert.equal((await ask(member, 'GET', url)).status, 404)
    assert.equal((await ask(member, 'POST', `/pages/${rows[8]}/row-history/undo`, { call })).status, 404)
  })

  it('undoing a new row does not take along a page under it that one does not see', async () => {
    const { owner, member } = w.people
    const c = await make('New rows', { kind: 'collection' })
    const row = (await ok(member, 'POST', `/pages/${c}/collection/rows`, { title: 'Mine' })).row.id
    const under = await make('SECRET-UNDER', { parentId: row })
    await limit(under)
    const r = await ask(member, 'POST', `/pages/${c}/row-history/undo`, { call: 'last' })
    quiet(r, 'undo', under)
    const [p] = (await db.execute(sql`SELECT count(*) FILTER (WHERE deleted_at IS NOT NULL)::int AS n FROM pages WHERE id IN (${row}, ${under})`)) as unknown as { n: number }[]
    assert.equal(p.n, 0, r.text)
    assert.equal((await ok(owner, 'GET', `/pages/${c}/row-history`)).calls.length > 0, true)
  })

  it('questions of agents and claims on rows one does not see: no count, no name, no mark in an ETag, no refusal', async () => {
    const { owner, member, other } = w.people
    const c = await make('Asked about', { kind: 'collection' })
    const rows: string[] = []
    for (let i = 0; i < 2; i++) rows.push((await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title: `Q${i}` })).row.id)
    const [open, hidden] = rows
    const etag = async () => (await appOf('GET', `/pages/${c}/collection`).inject({ method: 'GET', url: `/api/pages/${c}/collection`, headers: { cookie: member.cookie } })).headers.etag
    const bot = await h.connectMcp(apps.app, member, await h.mintToken(member, 'notes', 'Asker'))
    const theirsToken = await h.mintToken(other as never, 'notes', 'Worker')
    // a connection that is there: a claim of any other counts for nothing
    const [g] = (await db.execute(sql`SELECT id, client_id AS client FROM oauth_grants WHERE user_id = ${other.id} ORDER BY created_at DESC LIMIT 1`)) as unknown as { id: string; client: string }[]
    const theirs = await h.connectMcp(apps.app, other as never, theirsToken, { user: { ...other, via: 'Worker', grantId: g.id, clientId: g.client } as never })
    for (const id of rows) assert.ok((await ok({ bearer: w.token }, 'POST', `/pages/${id}/comments`, { blockId: 'b', body: `About ${id === hidden ? 'SECRET-Q' : 'it'}?`, options: ['yes', 'no'] })).comment.question)
    const [q] = (await db.execute(sql`SELECT x.thread_id AS id FROM comment_questions x JOIN comments k ON k.id = x.thread_id WHERE k.page_id = ${hidden}`)) as unknown as { id: string }[]
    const list = () => ask(member, 'GET', `/threads?workspaceId=${w.ws}`)
    const before = (await list()).body
    assert.ok(before.questions.some((x: Json) => x.pageId === hidden), 'told while it is open')
    await limit(hidden)
    await rename(hidden, 'SECRET-ROW')
    const after = await list()
    quiet(after, 'threads', hidden, q.id)
    assert.equal(after.body.questions.length, before.questions.length - 1)
    assert.equal(after.body.unread, before.unread - 1)
    const rowsNow = (await ok(member, 'GET', `/pages/${c}/collection`)).rows as Json[]
    assert.deepEqual(rowsNow.map((r) => [r.id, r.openQuestions]), [[open, 1]])
    // somebody else asks, claims and stops there
    const mark = await etag()
    assert.ok(!(await theirs.tool('claim_section', { pageId: hidden })).isError)
    await db.execute(sql`UPDATE comment_questions SET answer_id = thread_id WHERE thread_id = ${q.id}`)
    assert.equal(await etag(), mark, 'the rows one sees did not change')
    for (const [tool, args] of [['query_rows', { collectionId: c }], ['list_comments', { pageId: hidden }], ['claim_section', { pageId: hidden }], ['release_section', { pageId: hidden }], ['update_row', { rowId: hidden, props: { x: 'y' } }], ['list_versions', { pageId: hidden }], ['restore_version', { pageId: hidden, version: 'last' }]] as const) {
      const r = await bot.tool(tool, args as Json)
      assert.doesNotMatch(r.text, /SECRET|claimed|Worker/, `${tool}: ${r.text}`)
      if (tool !== 'query_rows') assert.ok(r.isError, tool)
    }
    const board = await ask(member, 'GET', `/workspaces/${w.ws}/team-agents`)
    assert.equal(board.status, 200)
    quiet(board, 'the board of agents', hidden)
    assert.ok((await ask(other, 'GET', `/workspaces/${w.ws}/team-agents`)).text.includes(hidden), 'told to who sees the row')
    assert.equal((await ask(member, 'POST', `/pages/${hidden}/comments`, { blockId: 'b', body: 'x', threadId: q.id, choice: 0 })).status, 404)
    await bot.close()
    await theirs.close()
  })

  it('a connection does not move a page to where other people see it', async () => {
    const { other, member } = w.people
    const closed = await make('Closed', { kind: 'folder' })
    await limit(closed)
    const a = await make('A', { parentId: closed, kind: 'folder' })
    const b = await make('B', { parentId: closed })
    const open = await make('Open one')
    const move = (who: Who, id: string, parentId: string | null) => ask(who, 'PATCH', `/pages/${id}`, { parentId })
    for (const [id, to] of [[open, closed], [b, null], [b, w.id.folder]] as const) {
      const r = await move({ bearer: api }, id, to)
      assert.equal(r.status, 403)
      assert.equal(r.body.error?.code, 'AUDIENCE_CHANGES')
    }
    const bot = await h.connectMcp(apps.app, other as never, await h.mintToken(other as never, 'notes', 'Mover'))
    assert.match((await bot.tool('move_page', { pageId: open, parentId: closed })).text, /web app/)
    await bot.close()
    assert.equal(await sees(member, open), true)
    assert.equal((await move({ bearer: api }, b, a)).status, 200, 'under the same limits')
    assert.equal((await move({ bearer: api }, open, w.id.folder)).status, 200, 'no limits at all')
    assert.equal((await move(other, open, closed)).status, 200, 'a person may')
    // to Private and back: the same
    const own = await make('Mine', {}, other)
    const scope = (who: Who, to: string) => ask(who, 'PATCH', `/pages/${own}`, { parentId: null, scope: to })
    for (const to of ['private', 'shared']) assert.equal((await scope({ bearer: api }, to)).status, 200, 'without a limit as before')
    await limit(own)
    const r = await scope({ bearer: api }, 'private')
    assert.equal(r.status, 403)
    assert.equal(r.body.error?.code, 'AUDIENCE_CHANGES')
    assert.equal((await ask({ bearer: api }, 'PATCH', `/pages/${own}`, { scope: 'private' })).body.error?.code, 'AUDIENCE_CHANGES')
    assert.equal((await scope(other, 'private')).status, 200, 'a person may')
  })

  it('a lock on a hidden page is not told by what is refused above it; cells of a database with a hidden row can be filled', async () => {
    const { owner, member } = w.people
    const top = await make('Top')
    const under = await make('Under', { parentId: top })
    await ok(owner, 'PUT', `/pages/${under}/lock`, { locked: true })
    await limit(under)
    await rename(under, 'SECRET-LOCKED')
    for (const [m, url, body] of [['DELETE', `/pages/${top}`], ['PATCH', `/pages/${top}`, { parentId: w.id.folder }]] as [string, string, Json?][]) {
      const r = await ask(member, m, url, body)
      quiet(r, `${m} of the page above`, under)
      assert.equal(r.body.error?.code, 'PARTIAL_TREE', r.text)
    }
    const c = await make('Cells', { kind: 'collection' })
    await ok(owner, 'PUT', `/pages/${c}/collection/fields`, { fields: [{ id: 'n', name: 'N', type: 'text' }] })
    const [a, hidden, locked] = await Promise.all(['a', 'SECRET-B', 'c'].map(async (title) => (await ok(owner, 'POST', `/pages/${c}/collection/rows`, { title })).row.id as string))
    await limit(hidden)
    await ok(owner, 'PUT', `/pages/${locked}/lock`, { locked: true })
    const fill = (...ids: string[]) => ask(member, 'PATCH', `/pages/${c}/collection/rows/batch`, { rows: ids.map((id) => ({ id, props: { n: 'x' }, was: { props: { n: null } } })) })
    const r = await fill(a, hidden)
    assert.equal(r.body.updated, 1, r.text)
    quiet(r, 'filled cells', hidden)
    const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM pages WHERE parent_id = ${c} AND props ->> 'n' = 'x'`)) as unknown as { n: number }[]
    assert.equal(n, 1)
    assert.equal((await fill(locked)).body.error?.code, 'PAGE_LOCKED')
  })
})
