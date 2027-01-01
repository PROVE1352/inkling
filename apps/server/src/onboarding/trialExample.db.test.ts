// What a trial account starts with (docs/adr/3260-*) against a real database: four pages at the top, one suggested edit and one question on the first
// screen, in the person's language; both are decided on as real ones are, and nobody is told of it; nothing of it looks like an AI at work (Team
// agents, the activity, the timeline, the person's own lists); an AI of theirs can be connected; a part that fails leaves the rest; an ordinary
// account's first screen and sample page are as before.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-trial-example-${process.pid}`
delete process.env.ONBOARDING

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import type { AgentTimelineDTO, CommentDTO, HomeDTO, OnboardingDTO, SuggestionDTO } from '@inkling/shared'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] the example of a trial account', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const { flushNotifications } = await import('../notify/engine')
  const { drainChangeLog } = await import('../context/changeLog')
  const { readSection } = await import('../context/sectionSource')
  const { readTeamAgents } = await import('../teamAgents')
  const { noteAgentConnected } = await import('./agent')
  const { createSample } = await import('./state')
  const ex = await import('./trialExample')
  const app = await h.buildTestApp()

  after(async () => {
    await (await import('../collab')).destroyCollab()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const call = async <T>(u: U, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object): Promise<T> => {
    const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`)
    return (r.body ? r.json() : null) as T
  }
  const trialPerson = async (locale: 'ko' | 'en' = 'ko') => {
    const u = await h.makeUser('Trial')
    await db.execute(sql`UPDATE users SET trial = true, expires_at = now() + interval '1 day' WHERE id = ${u.id}`)
    await db.execute(sql`INSERT INTO user_onboarding (user_id, state) VALUES (${u.id}, '{"autoSample":"none"}') ON CONFLICT (user_id) DO UPDATE SET state = excluded.state`)
    const ws = (await h.makeWorkspace(u)).id
    const first = await ex.createTrialExample({ userId: u.id, userName: 'Trial', workspaceId: ws, locale })
    return { u, ws, first, home: () => call<HomeDTO>(u, 'GET', `/workspaces/${ws}/home`) }
  }
  const count = async (q: ReturnType<typeof sql>) => Number(((await db.execute(q)) as unknown as { n: number }[])[0].n)
  const notified = (u: U) => count(sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${u.id}`)

  for (const locale of ['ko', 'en'] as const) {
    it(`the first screen (${locale}): one question, one suggestion, the pages in order; marked as an example; no AI at work`, async () => {
      const { ws, first, home } = await trialPerson(locale)
      const e = ex.trialExample(locale)
      const h1 = await home()
      assert.deepEqual(h1.trial, { example: true, connected: false })
      assert.deepEqual([h1.tasks, h1.taskCount, h1.boards], [[], 0, []])
      const [q, s, ...rest] = h1.needs
      assert.equal(rest.length, 0)
      assert.ok(q.kind === 'question' && q.text === e.question.text && q.client === e.question.client && q.pageTitle === e.pages[1].title)
      assert.ok(s.kind === 'suggestions' && s.count === 1 && s.by.join() === e.suggestion.via && s.pageId === first)
      // the rows of the database are one entry with it, in the order of the sidebar, and nobody is said to have edited what was put there
      assert.deepEqual(h1.recent.map((r) => r.key), h1.recent.map((r) => r.key).filter((k, i, all) => all.indexOf(k) === i))
      assert.equal(h1.recent.length, 4)
      assert.equal(h1.recent[0].id, first)
      assert.deepEqual(h1.recent.map((r) => r.by), h1.recent.map(() => undefined))
      const top = (await db.execute(sql`SELECT title, scope, kind FROM pages WHERE workspace_id = ${ws} AND parent_id IS NULL ORDER BY sort_order`)) as unknown as { title: string; scope: string; kind: string }[]
      assert.deepEqual(top.map((p) => p.title), e.pages.map((p) => p.title))
      assert.ok(top.every((p) => p.scope === 'shared'))
      // who suggests and asks says that it is an example
      for (const name of [e.suggestion.via, e.question.client]) assert.match(name, locale === 'ko' ? /예시/ : /example/)
    })
  }

  it('the suggestion is accepted and the question answered as real ones are; both leave the list, and nobody is told', async () => {
    const { u, ws, first, home } = await trialPerson()
    const e = ex.trialExample('ko')
    const [s] = (await call<{ suggestions: SuggestionDTO[] }>(u, 'GET', `/pages/${first}/suggestions?preview=1`)).suggestions
    assert.equal(s.mode, 'replace')
    await call(u, 'POST', `/suggestions/${s.id}/accept`, {})
    const sec = await readSection(first, e.suggestion.heading)
    assert.ok(sec.found && sec.markdown.includes(e.suggestion.markdown) && !sec.markdown.includes('놓치게'))

    const q = (await home()).needs[0]
    assert.ok(q.kind === 'question')
    const [c] = (await call<{ comments: CommentDTO[] }>(u, 'GET', `/pages/${q.pageId}/comments`)).comments
    assert.deepEqual(c.question, { options: e.question.options, client: e.question.client, answer: null, mayAnswer: true })
    await call(u, 'POST', `/pages/${q.pageId}/comments`, { blockId: c.blockId, threadId: c.threadId, choice: 1, body: e.question.options[1] })
    const after1 = (await call<{ comments: CommentDTO[] }>(u, 'GET', `/pages/${q.pageId}/comments`)).comments
    assert.equal(after1.find((x) => x.id === c.id)?.question?.answer?.option, 1)
    assert.equal(after1.at(-1)?.body, e.question.options[1])
    await flushNotifications()
    assert.equal(await notified(u), 0)
    const h1 = await home()
    assert.deepEqual(h1.needs, [])
    assert.equal(h1.trial?.example, true, `still the example in ${ws}`)
    // what the person changed is theirs
    assert.deepEqual(h1.recent.find((r) => r.id === first)?.by, { kind: 'me' })
  })

  it('a rejected suggestion changes nothing and is gone', async () => {
    const { u, first, home } = await trialPerson()
    const [s] = (await call<{ suggestions: SuggestionDTO[] }>(u, 'GET', `/pages/${first}/suggestions`)).suggestions
    await call(u, 'POST', `/suggestions/${s.id}/reject`, {})
    const sec = await readSection(first, '한 문장 소개')
    assert.ok(sec.found && sec.markdown.includes('놓치게'))
    assert.deepEqual((await home()).needs.map((n) => n.kind), ['question'])
    await flushNotifications()
    assert.equal(await notified(u), 0)
  })

  it('no record says that an AI did something: Team agents, the activity, the timeline and the own list are empty of them', async () => {
    const { u, ws } = await trialPerson()
    const e = ex.trialExample('ko')
    await drainChangeLog()
    const board = await readTeamAgents(ws, u.id, Date.now() - 24 * 60 * 60 * 1_000)
    assert.ok(!JSON.stringify(board).includes('예시'), JSON.stringify(board).slice(0, 500))
    // nor that the person wrote what was put there
    assert.equal((await call<{ items: unknown[] }>(u, 'GET', `/workspaces/${ws}/activity`)).items.length, 0)
    for (const client of [e.question.client, e.suggestion.via]) {
      assert.deepEqual((await call<AgentTimelineDTO>(u, 'GET', `/workspaces/${ws}/agent-timeline?userId=${u.id}&client=${encodeURIComponent(client)}`)).items, [])
    }
    assert.deepEqual((await call<{ suggestions: unknown[] }>(u, 'GET', '/suggestions')).suggestions, [])
    for (const t of ['section_leases', 'row_changes']) {
      const col = t === 'section_leases' ? sql`workspace_id = ${ws}` : sql`page_id IN (SELECT id FROM pages WHERE workspace_id = ${ws}) AND conn IS NOT NULL`
      assert.equal(await count(sql`SELECT count(*)::int AS n FROM ${sql.raw(t)} WHERE ${col}`), 0, t)
    }
    // the getting started list does not tick what the example brought
    const dto = await call<OnboardingDTO>(u, 'GET', '/me/onboarding')
    assert.deepEqual(dto.checklist.items.filter((i) => i.done), [])
  })

  it('an AI of the trial account is connected, works on the pages, and the first screen knows', async () => {
    const { u, first, home } = await trialPerson()
    const a = await h.connectMcp(app, u, await h.mintToken(u, 'notes', 'Claude Code'))
    try {
      const seen = await a.tool('read_page', { pageId: first })
      assert.ok(!seen.isError && seen.text.includes('이산수학'), seen.text)
      const wrote = await a.tool('patch_section', { pageId: first, section: '정한 것', mode: 'append', markdown: '- 발표는 5분' })
      assert.equal(wrote.isError, false, wrote.text)
    } finally {
      await a.close()
    }
    await noteAgentConnected(u.id)
    assert.deepEqual((await home()).trial, { example: true, connected: true })
  })

  it('without the pages it is an example no more', async () => {
    const { ws, home } = await trialPerson()
    await db.execute(sql`UPDATE pages SET deleted_at = now() WHERE workspace_id = ${ws}`)
    assert.deepEqual((await home()).trial, { example: false, connected: false })
  })

  it('a part that fails leaves the rest: no suggestion, but the pages and the question', async () => {
    const e = ex.trialExample('en')
    ex.trialExampleHooks.example = () => ({ ...e, suggestion: { ...e.suggestion, heading: 'No such heading' } })
    try {
      const { home } = await trialPerson('en')
      assert.deepEqual((await home()).needs.map((n) => n.kind), ['question'])
    } finally {
      ex.trialExampleHooks.example = null
    }
  })

  it('an ordinary account: nothing about a trial, and the suggestions on its sample page are not listed', async () => {
    const u = await h.makeUser('Plain')
    const ws = (await h.makeWorkspace(u)).id
    await createSample({ userId: u.id, userName: 'Plain', workspaceId: ws, role: 'owner', locale: 'en' })
    const h1 = await call<HomeDTO>(u, 'GET', `/workspaces/${ws}/home`)
    assert.equal('trial' in h1, false)
    assert.deepEqual(h1.needs, [])
    assert.ok(h1.recent.length > 0 && h1.recent.every((r) => r.by?.kind === 'me'))
  })
})
