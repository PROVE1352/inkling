// "Which AI do you use?" after an invite link (docs/adr/3270-*): who is asked, once; when the screen learns that the AI signed in; and the
// board the first task is taken from, never one that the reader or their AI may not see.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/onboarding/connectAi.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-connect-ai-${process.pid}`
delete process.env.ONBOARDING

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { CollectionField, FirstTaskDTO, OnboardingDTO } from '@inkling/shared'
import { hasFreeTask } from './firstTask'

describe('a task nobody has taken', () => {
  const fields = [
    { id: 'status', name: 'Status', type: 'select', options: [{ id: 'todo', name: 'To do' }, { id: 'doing', name: 'Doing' }, { id: 'done', name: 'Done' }] },
    { id: 'assignee', name: 'Assignee', type: 'person' },
    { id: 'parent', name: 'Parent', type: 'relation', relation: { targetPageId: 'b', subItems: true } },
    { id: 'after', name: 'After', type: 'relation', relation: { targetPageId: 'b', comesAfter: true } },
    { id: 'decision', name: 'Decision', type: 'text' },
    { id: 'taskId', name: 'ID', type: 'uniqueId', uniqueId: { prefix: 'TASK' } },
  ] as unknown as CollectionField[]
  const row = (id: string, props: Record<string, unknown>, claimed = false) => ({ id, props, claimed })
  const free = (...rows: ReturnType<typeof row>[]) => hasFreeTask(fields, 'b', rows)

  it('to do, or without a status yet', () => {
    assert.equal(free(row('a', { status: 'todo' })), true)
    assert.equal(free(row('a', {})), true)
  })
  it('not one that is taken, somebody’s, under way or done, and not a decision', () => {
    assert.equal(free(row('a', { status: 'todo' }, true)), false)
    assert.equal(free(row('a', { status: 'todo', assignee: ['u1'] })), false)
    assert.equal(free(row('a', { status: 'doing' }), row('b', { status: 'done' })), false)
    assert.equal(free(row('a', { decision: 'We use Postgres' })), false)
    assert.equal(free(), false)
  })
  it('not one that waits for another', () => {
    assert.equal(free(row('a', { status: 'doing' }), row('b', { status: 'todo', after: ['a'] })), false)
    assert.equal(free(row('a', { status: 'done' }), row('b', { status: 'todo', after: ['a'] })), true)
  })
  it('a database that is no board has none', () => {
    assert.equal(hasFreeTask(fields.filter((f) => f.id !== 'parent'), 'b', [row('a', { status: 'todo' })]), false)
  })
})

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] after an invite link', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { eq, sql } = await import('drizzle-orm')
  const schema = await import('../db/schema')
  const { revealInviteCode } = await import('../helpers')
  const { noteAgentConnected } = await import('./agent')
  const app = await h.buildTestApp()
  after(async () => {
    await (await import('../rowTemplates')).rowIndexingIdle()
    await (await import('../collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const web = async (u: U, method: string, url: string, payload?: object, status = 200) => {
    const r = await app.inject({ method: method as 'GET', url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
    assert.equal(r.statusCode, status, `${method} ${url} ${r.body}`)
    return r.body ? r.json() : null
  }
  const owner = await h.makeUser('Owner')
  const team = async () => {
    const ws = await h.makeWorkspace(owner)
    return { id: ws.id, code: revealInviteCode(ws) }
  }
  const asked = async (u: U, ws: { code: string }) => {
    const r = (await web(u, 'POST', '/workspaces/join', { inviteCode: ws.code })) as { workspace: { id: string }; askAi?: boolean }
    assert.ok(r.workspace.id)
    return r.askAi === true
  }
  const state = async (u: U) => (await db.select().from(schema.userOnboarding).where(eq(schema.userOnboarding.userId, u.id)))[0]?.state as { aiAskedAt?: string } | undefined
  const onboarding = (u: U): Promise<OnboardingDTO> => web(u, 'GET', '/me/onboarding')

  it('somebody new is asked once: not on a second press, not in the next workspace, not after the app wrote its state', async () => {
    const u = await h.makeUser('New')
    const a = await team()
    assert.equal(await asked(u, a), true)
    assert.equal(await asked(u, a), false, 'a member already')
    await web(u, 'PATCH', '/me/onboarding', { introSeen: true })
    assert.ok((await state(u))?.aiAskedAt, 'kept when the rest of the state is written')
    assert.equal(await asked(u, await team()), false)
  })

  it('two invitations at the same moment: one asks', async () => {
    const u = await h.makeUser('Two')
    const [a, b] = [await team(), await team()]
    assert.deepEqual((await Promise.all([asked(u, a), asked(u, b)])).sort(), [false, true])
  })

  it('an account from before onboarding is asked too', async () => {
    const u = await h.makeUser('Old')
    await db.insert(schema.userOnboarding).values({ userId: u.id, state: { legacy: true } })
    assert.equal(await asked(u, await team()), true)
    assert.equal((await onboarding(u)).intro, false, 'and nothing else changes for it')
  })

  it('somebody whose AI connected or signed in before is not', async () => {
    const used = await h.makeUser('Used')
    await onboarding(used)
    await noteAgentConnected(used.id)
    assert.equal(await asked(used, await team()), false)
    const signedIn = await h.makeUser('SignedIn')
    await h.mintToken(signedIn)
    assert.equal(await asked(signedIn, await team()), false)
    assert.equal((await state(signedIn))?.aiAskedAt, undefined, 'not recorded as asked')
  })

  it('nor a trial account, nor with onboarding off, nor where their AIs are blocked; a later workspace may ask', async () => {
    const trial = await h.makeUser('Trial')
    await db.execute(sql`UPDATE users SET trial = true WHERE id = ${trial.id}`)
    const { askAboutAi } = await import('./askAi')
    const a = await team()
    assert.equal(await askAboutAi(trial.id, a.id), false, 'joining is refused anyway')

    const off = await h.makeUser('Off')
    process.env.ONBOARDING = 'off'
    try {
      assert.equal(await asked(off, a), false)
    } finally {
      delete process.env.ONBOARDING
    }

    const blocked = await h.makeUser('Blocked')
    await db.execute(sql`INSERT INTO workspace_agent_blocks (workspace_id, user_id, client_id, created_by) VALUES (${a.id}, ${blocked.id}, NULL, ${owner.id})`)
    assert.equal(await asked(blocked, a), false)
    assert.equal(await asked(blocked, await team()), true)
  })

  it('a guest of a page is not: an invitation to a page is not this link', async () => {
    const g = await h.makeUser('Guest')
    const ws = await team()
    const p = await h.makeDocPage(ws.id, owner.id, 'Shared', [])
    await db.insert(schema.pageGrants).values({ pageId: p.id, userId: g.id, level: 'view', createdBy: owner.id })
    await web(g, 'GET', `/workspaces/${ws.id}/first-task`, undefined, 403)
    assert.equal((await state(g))?.aiAskedAt, undefined)
  })

  it('the screen learns of the sign-in before the first request; a token made by hand is no sign-in', async () => {
    const u = await h.makeUser('Waits')
    await web(u, 'POST', '/agent-tokens', { expiresInDays: 90, access: 'write', range: { kind: 'all' }, name: 'By hand' }, 201)
    const d0 = await onboarding(u)
    assert.deepEqual([d0.agentConnected, d0.agentSignedIn], [false, undefined])
    await h.mintToken(u, 'notes', 'Claude Code')
    const d1 = await onboarding(u)
    assert.deepEqual([d1.agentConnected, d1.agentSignedIn], [false, true])
    assert.equal(d1.checklist.items.find((i) => i.id === 'ai')?.done, false, 'the list waits for the first request, as before')
    await noteAgentConnected(u.id)
    const d2 = await onboarding(u)
    assert.deepEqual([d2.agentConnected, d2.agentSignedIn], [true, undefined])
  })

  it('the board of the first task: with a free task, seen by the reader and by their AI', async () => {
    const u = await h.makeUser('Reader')
    const ws = await team()
    await asked(u, ws)
    const first = async (who = u): Promise<FirstTaskDTO['board']> => ((await web(who, 'GET', `/workspaces/${ws.id}/first-task`)) as FirstTaskDTO).board
    assert.equal(await first(), null)
    const board = (await web(owner, 'POST', '/pages/from-template', { workspaceId: ws.id, builtinKey: 'agentBoard' })).page as { id: string; title: string }
    assert.equal(await first(), null, 'a board without tasks')
    const rowId = (await web(owner, 'POST', `/pages/${board.id}/collection/rows`, { title: 'Write the plan', props: { status: 'todo' } })).row.id as string
    assert.deepEqual(await first(), { id: board.id, title: board.title })
    await db.execute(sql`INSERT INTO section_leases (page_id, workspace_id, anchor, user_id, connection, expires_at) VALUES (${rowId}, ${ws.id}, '(row)', ${owner.id}, 'grant:x', now() + interval '5 minutes')`)
    assert.equal(await first(), null, 'an AI has it')
    await db.execute(sql`DELETE FROM section_leases WHERE page_id = ${rowId}`)
    assert.ok(await first())
    await web(owner, 'PUT', `/pages/${board.id}/ai-access`, { target: 'page', level: 'none' })
    assert.equal(await first(), null, 'hidden from AI')
    await web(owner, 'PUT', `/pages/${board.id}/ai-access`, { target: 'page', level: null })
    assert.ok(await first())
    await db.execute(sql`UPDATE pages SET scope = 'private' WHERE id = ${board.id} OR parent_id = ${board.id}`)
    assert.equal(await first(), null, 'the owner’s own page')
    assert.ok(await first(owner))
    await web(await h.makeUser('Outsider'), 'GET', `/workspaces/${ws.id}/first-task`, undefined, 403)
    const token = await h.mintToken(u)
    const r = await app.inject({ url: `/api/workspaces/${ws.id}/first-task`, headers: { authorization: `Bearer ${token}` } })
    assert.ok([401, 403].includes(r.statusCode), 'people only')
  })
})
