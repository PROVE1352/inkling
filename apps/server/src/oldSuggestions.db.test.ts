// Suggestions that have waited too long and public links without an end (docs/adr/3140-*, 3141-*): the list holds only what
// the person sees, says what they may decide on and what no longer fits the text, and rejecting asks for the right each time;
// a public link is ended by the owners and admins of its own workspace only.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { OldSuggestionDTO, TeamAgentsDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] old suggestions and links without an end', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const collab = await import('./collab')
  const { reindexPageChunks } = await import('./context/chunkIndex')
  const { drainChangeLog } = await import('./context/changeLog')
  const { seedExampleSuggestions } = await import('./suggestions')
  const { findVisiblePage } = await import('./pageDto')
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type M = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  const req = (u: U, method: M, url: string, payload?: unknown) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const blocks = ['Plan', 'Steps'].flatMap((text) => [
    { type: 'heading', props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] },
    { type: 'paragraph', content: [{ type: 'text', text: `about ${text}`, styles: {} }] },
  ]) as never[]

  let owner: U, member: U, stranger: U, guest: U
  let ws: string, elsewhere: string
  let agent: Awaited<ReturnType<typeof h.connectMcp>>
  let token: string
  const id: Record<string, string> = {}
  const made: Record<string, string> = {}

  async function page(name: string, by: U, extra: object = {}) {
    const p = await h.makeDocPage(ws, by.id, name, blocks, extra)
    await reindexPageChunks(p.id, blocks)
    await drainChangeLog()
    id[name] = p.id
  }
  async function suggest(name: string, section = 'plan') {
    const r = await agent.tool('patch_section', { pageId: id[name], section, mode: 'append', markdown: `more for ${name}`, suggest: true })
    assert.equal(r.isError, false, r.text)
    made[name] = /suggestion ([0-9a-f-]{36})/.exec(r.text)![1]
  }
  const age = (suggestion: string, days: number) => db.execute(sql`UPDATE section_suggestions SET created_at = now() - make_interval(days => ${days}) WHERE id = ${suggestion}`)
  const old = async (u: U) => ((await req(u, 'GET', `/workspaces/${ws}/old-suggestions`)).json() as { suggestions: OldSuggestionDTO[] }).suggestions
  const names = (list: OldSuggestionDTO[]) => list.map((s) => s.pageTitle).sort()
  const statusOf = async (name: string) => ((await db.execute(sql`SELECT status FROM section_suggestions WHERE id = ${made[name]}`)) as unknown as { status: string }[])[0].status

  before(async () => {
    owner = await h.makeUser('Olivia')
    member = await h.makeUser('Mark')
    stranger = await h.makeUser('Sam')
    guest = await h.makeUser('Gwen')
    ws = (await h.makeWorkspace(owner, [member])).id
    elsewhere = (await h.makeWorkspace(stranger, [])).id
    token = await h.mintToken(owner, 'notes', 'Claude Code')
    agent = await h.connectMcp(app, { ...owner, via: 'Claude Code' }, token)
    for (const n of ['Same', 'Changed', 'Gone', 'Locked', 'Trashed', 'Fresh', 'Shared']) await page(n, owner)
    await page('Secret', owner, { scope: 'private' })
    for (const n of ['Same', 'Changed', 'Gone', 'Locked', 'Trashed', 'Fresh', 'Secret']) await suggest(n)
    for (const n of ['Same', 'Changed', 'Gone', 'Locked', 'Trashed', 'Secret']) await age(made[n], 20)
    await age(made.Fresh, 13)
    assert.equal((await req(owner, 'POST', `/pages/${id.Changed}/section`, { ref: 'plan', mode: 'append', markdown: 'a line of a person' })).statusCode, 200)
    assert.equal((await req(owner, 'POST', `/pages/${id.Gone}/section`, { ref: 'plan', mode: 'delete', markdown: '' })).statusCode, 200)
    assert.equal((await req(owner, 'PUT', `/pages/${id.Locked}/lock`, { locked: true, people: 'editors', agents: 'same', editorIds: [] })).statusCode, 200)
    assert.ok((await req(owner, 'DELETE', `/pages/${id.Trashed}`)).statusCode < 300)
    assert.ok((await req(owner, 'PUT', `/pages/${id.Same}/access`, { userId: guest.id, level: 'edit' })).statusCode < 500)
    // an example on a sample page is nobody's work and never waits
    const [example] = await seedExampleSuggestions({ userId: owner.id, page: (await findVisiblePage(id.Shared, owner.id))!, via: 'Example', items: [{ ref: 'plan', markdown: 'x', mode: 'append' }] })
    await age(example, 20)
  })
  after(async () => {
    await agent.close()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  it('lists what has waited two weeks on pages the person sees, and says what they may decide on', async () => {
    const mine = await old(owner)
    assert.deepEqual(names(mine), ['Changed', 'Gone', 'Locked', 'Same', 'Secret'])
    assert.ok(mine.every((s) => s.canDecide))
    assert.deepEqual(Object.fromEntries(mine.map((s) => [s.pageTitle, s.text])), { Same: 'same', Changed: 'changed', Gone: 'gone', Locked: 'same', Secret: 'same' })
    const theirs = await old(member)
    assert.deepEqual(names(theirs), ['Changed', 'Gone', 'Locked', 'Same'])
    assert.deepEqual(theirs.filter((s) => !s.canDecide).map((s) => s.pageTitle), ['Locked'])
    assert.ok(!JSON.stringify(theirs).includes('Secret') && !JSON.stringify(theirs).includes(id.Secret))
  })

  it('is for the people of the workspace, in the web app', async () => {
    for (const u of [stranger, guest]) assert.ok([403, 404].includes((await req(u, 'GET', `/workspaces/${ws}/old-suggestions`)).statusCode))
    const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } = await import('./oauth')
    const r = await app.inject({ method: 'GET', url: `/api/workspaces/${ws}/old-suggestions`, headers: { authorization: `Bearer ${token}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET } })
    assert.equal(r.statusCode, 403)
  })

  it('the board counts them as the list does, and nothing on a page in the trash', async () => {
    const board = async (u: U) => (await req(u, 'GET', `/workspaces/${ws}/team-agents`)).json() as TeamAgentsDTO
    const [o, m] = [await board(owner), await board(member)]
    assert.equal(o.totals.oldSuggestions, 5)
    assert.equal(m.totals.oldSuggestions, 4)
    assert.equal(o.totals.openSuggestions, 6)
    assert.ok(!o.people.flatMap((p) => p.suggestions).some((s) => s.pageId === id.Trashed))
    // the member still hears that something waits on a page they cannot open, as before, without its name
    assert.equal(m.people.flatMap((p) => p.suggestions).filter((s) => s.hidden && s.pageTitle === null).length, 1)
    // and not when its owner throws that page away or takes it back
    assert.ok((await req(owner, 'DELETE', `/pages/${id.Secret}`)).statusCode < 300)
    const [o2, m2] = [await board(owner), await board(member)]
    assert.equal(o2.totals.openSuggestions, 5)
    assert.deepEqual([m2.totals, m2.people.map((p) => p.suggestions)], [m.totals, m.people.map((p) => p.suggestions)])
    assert.ok((await req(owner, 'POST', `/pages/${id.Secret}/restore`, {})).statusCode < 300)
  })

  it('rejecting several: what the person may not see or decide on stays open', async () => {
    const codes: Record<string, number> = {}
    for (const n of ['Same', 'Gone', 'Locked', 'Secret', 'Trashed']) codes[n] = (await req(member, 'POST', `/suggestions/${made[n]}/reject`, {})).statusCode
    assert.deepEqual(codes, { Same: 200, Gone: 200, Locked: 403, Secret: 404, Trashed: 404 })
    for (const n of ['Locked', 'Secret', 'Trashed']) assert.equal(await statusOf(n), 'open', n)
    for (const n of ['Same', 'Gone']) assert.equal(await statusOf(n), 'rejected', n)
    assert.equal((await req(stranger, 'POST', `/suggestions/${made.Changed}/reject`, {})).statusCode, 404)
    assert.equal((await req(member, 'POST', `/suggestions/${made.Same}/reject`, {})).statusCode, 409)
    assert.deepEqual(names(await old(owner)), ['Changed', 'Locked', 'Secret'])
    // back from the trash it waits again
    assert.ok((await req(owner, 'POST', `/pages/${id.Trashed}/restore`, {})).statusCode < 300)
    assert.deepEqual(names(await old(owner)), ['Changed', 'Locked', 'Secret', 'Trashed'])
  })

  it('a public link is given an end or stopped by the owners and admins of its workspace only', async () => {
    assert.equal((await req(owner, 'POST', `/pages/${id.Shared}/share`, {})).statusCode, 200)
    const link = async () => ((await req(owner, 'GET', `/workspaces/${ws}/shared`)).json() as { canManage: boolean; items: { id: string; expiresAt: string | null }[] }).items.find((i) => i.id === id.Shared)
    assert.equal((await link())!.expiresAt, null, 'a new link still has no end unless asked')
    assert.equal(((await req(member, 'GET', `/workspaces/${ws}/shared`)).json() as { canManage: boolean }).canManage, false)
    assert.equal((await req(member, 'PATCH', `/pages/${id.Shared}/share`, { expiresInDays: 7 })).statusCode, 403)
    assert.equal((await req(member, 'DELETE', `/pages/${id.Shared}/share`)).statusCode, 403)
    assert.equal((await req(stranger, 'PATCH', `/pages/${id.Shared}/share`, { expiresInDays: 7 })).statusCode, 404)
    assert.equal((await req(stranger, 'DELETE', `/pages/${id.Shared}/share`)).statusCode, 404)
    // an owner elsewhere names the page of this workspace
    const r = await req(stranger, 'POST', `/workspaces/${elsewhere}/shared/unpublish`, { pageIds: [id.Shared] })
    assert.deepEqual([r.statusCode, (r.json() as { unpublished: number }).unpublished], [200, 0])
    assert.equal((await link())!.expiresAt, null)
    assert.equal((await req(owner, 'PATCH', `/pages/${id.Shared}/share`, { expiresInDays: 7 })).statusCode, 200)
    const days = (Date.parse((await link())!.expiresAt!) - Date.now()) / 86_400_000
    assert.ok(days > 6.9 && days < 7.1)
    assert.equal((await req(owner, 'DELETE', `/pages/${id.Shared}/share`)).statusCode, 200)
    assert.equal(await link(), undefined)
  })
})
