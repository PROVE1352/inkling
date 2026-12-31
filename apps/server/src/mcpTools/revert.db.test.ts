// Reverting logged changes (docs/adr/1620-* .. 1624-*) against a real database: one agent edit is
// reverted while a person's later edit and the agent's other edit stay; the revert is a change of
// the person (audit-linked) and can itself be reverted; overlapping edits are conflicts and nothing
// is written; removed text comes back with its formatting from the "Before AI edit" version (as
// plain text when no version has it); added/removed sections; one agent's run on a page and in the
// workspace (owners/admins only); agents may not revert; changes_since shows the revert.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
// run-tests: db-exclusive
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] reverting changes', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, eq } = await import('drizzle-orm')
  const collab = await import('../collab')
  const { reindexPageChunks } = await import('../context/chunkIndex')
  const { drainChangeLog } = await import('../context/changeLog')
  const { currentBlocks } = await import('../context/sectionSource')
  const { MCP_INTERNAL_HEADER, MCP_INTERNAL_SECRET } = await import('../oauth')
  const app = await h.buildTestApp()

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const req = (u: U, method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const para = (text: string, styles: Record<string, unknown> = {}) => ({ type: 'paragraph', content: [{ type: 'text', text, styles }] })
  const heading = (text: string) => ({ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] })

  let alice: U, bob: U
  let wsId: string
  let tokenA: string
  let A: Awaited<ReturnType<typeof h.connectMcp>> // alice's agent "Claude"

  async function newPage(title: string, blocks: unknown[]) {
    const pg = await h.makeDocPage(wsId, alice.id, title, blocks as never)
    await reindexPageChunks(pg.id, blocks as never)
    await drainChangeLog()
    return pg.id
  }
  const sectionText = async (pageId: string, anchor: string) => (await req(alice, 'GET', `/pages/${pageId}/section?ref=${anchor}`)).json().markdown as string
  const versionOf = async (pageId: string, anchor: string) =>
    ((await req(alice, 'GET', `/pages/${pageId}/outline`)).json().sections as { anchor: string; version: string }[]).find((s) => s.anchor === anchor)!.version
  const agentPatch = async (pageId: string, section: string, mode: string, markdown: string, agent = A) => {
    const baseVersion = mode === 'replace' || mode === 'delete' ? await versionOf(pageId, section) : undefined
    const r = await agent.tool('patch_section', { pageId, section, mode, markdown, ...(baseVersion ? { baseVersion } : {}) })
    assert.equal(r.isError, false, r.text)
    await drainChangeLog()
  }
  const personPatch = async (pageId: string, ref: string, mode: string, markdown: string) => {
    const r = await req(alice, 'POST', `/pages/${pageId}/section`, { ref, mode, markdown })
    assert.equal(r.statusCode, 200, r.body)
    await drainChangeLog()
  }
  type Item = { seq: string; kind: string; anchor: string | null; via: string | null; actor: { name: string } | null; revert?: { revertable: boolean; revertedBy: { name: string } | null; isRevert: boolean } }
  const changes = async (pageId: string) => (await req(alice, 'GET', `/pages/${pageId}/changes`)).json().items as Item[]

  before(async () => {
    alice = await h.makeUser('Alice')
    bob = await h.makeUser('Bob')
    wsId = (await h.makeWorkspace(alice, [bob])).id
    tokenA = await h.mintToken(alice, 'notes', 'Claude')
    A = await h.connectMcp(app, alice, tokenA)
  })
  after(async () => {
    await A.close()
    await collab.destroyCollab()
    await app.close()
    await closeDb()
  })

  it('reverts one agent edit; the person\'s later edit and the agent\'s other edit stay; the revert is revertable', async () => {
    const P = await newPage('Revert one', [heading('Notes'), para('one'), para('two'), para('three'), heading('Other'), para('x')])
    await agentPatch(P, 'notes', 'replace', 'one\n\nTWO by agent\n\nthree')
    await agentPatch(P, 'other', 'append', 'agent line')
    await personPatch(P, 'notes', 'replace', '## Notes\n\none\n\nTWO by agent\n\nthree by person')
    const list = await changes(P)
    const agentNotes = list.find((c) => c.anchor === 'notes' && c.via === 'Claude')!
    assert.ok(agentNotes, JSON.stringify(list))
    assert.equal(agentNotes.revert?.revertable, true)
    const human = list.find((c) => c.anchor === 'notes' && c.via === null)!
    assert.equal(human.actor?.name, 'Alice')

    const dry = await req(alice, 'POST', `/changes/${agentNotes.seq}/revert`, { dryRun: true })
    assert.equal(dry.statusCode, 200, dry.body)
    assert.equal(dry.json().dryRun, true)
    assert.equal(dry.json().pages[0].changes[0].outcome, 'applied')
    assert.equal(dry.json().pages[0].written, false)
    assert.match(await sectionText(P, 'notes'), /TWO by agent/)

    const run = await req(alice, 'POST', `/changes/${agentNotes.seq}/revert`, {})
    assert.equal(run.statusCode, 200, run.body)
    assert.equal(run.json().pages[0].written, true)
    assert.equal(run.json().pages[0].changes[0].plainText, 0, 'two came back from the page versions')
    assert.equal(await sectionText(P, 'notes'), '## Notes\n\none\n\ntwo\n\nthree by person')
    assert.match(await sectionText(P, 'other'), /agent line/)

    // the revert is the person's change, linked in the audit log, and marked in the history
    const after1 = await changes(P)
    const own = after1.find((c) => c.revert?.isRevert)!
    assert.ok(own, JSON.stringify(after1))
    assert.equal(own.via, null)
    assert.equal(own.actor?.name, 'Alice')
    assert.equal(after1.find((c) => c.seq === agentNotes.seq)!.revert?.revertedBy?.name, 'Alice')
    const audit = await db
      .select()
      .from(schema.workspaceAuditEvents)
      .where(and(eq(schema.workspaceAuditEvents.workspaceId, wsId), eq(schema.workspaceAuditEvents.action, 'page.changes_reverted')))
    assert.ok(audit.some((e) => (e.before as { seqs: string[] }).seqs.includes(agentNotes.seq)))

    // revert the revert: the agent's text is back, the person's edit still stays
    const again = await req(alice, 'POST', `/changes/${own.seq}/revert`, {})
    assert.equal(again.statusCode, 200, again.body)
    assert.equal(await sectionText(P, 'notes'), '## Notes\n\none\n\nTWO by agent\n\nthree by person')
  })

  it('an edit that overlaps a later edit is a conflict and nothing is written', async () => {
    const P = await newPage('Revert clash', [heading('S'), para('a'), para('b')])
    await agentPatch(P, 's', 'replace', 'a\n\nB agent')
    await personPatch(P, 's', 'replace', '## S\n\na\n\nB person')
    const seq = (await changes(P)).find((c) => c.via === 'Claude')!.seq
    const r = await req(alice, 'POST', `/changes/${seq}/revert`, {})
    assert.equal(r.statusCode, 200, r.body)
    const c = r.json().pages[0].changes[0]
    assert.equal(c.outcome, 'conflict')
    assert.deepEqual(c.conflicts, [{ wanted: 'b', now: 'B person', reason: 'overlap' }])
    assert.equal(r.json().pages[0].written, false)
    assert.equal(await sectionText(P, 's'), '## S\n\na\n\nB person')
  })

  it('removed text comes back with its marks from the "Before AI edit" version, else as plain text', async () => {
    const P = await newPage('Revert format', [heading('F'), para('keep'), para('important', { bold: true })])
    await agentPatch(P, 'f', 'replace', 'keep\n\nreplaced')
    const seq = (await changes(P)).find((c) => c.via === 'Claude')!.seq
    const dry = (await req(alice, 'POST', `/changes/${seq}/revert`, { dryRun: true })).json()
    assert.equal(dry.pages[0].changes[0].plainText, 0)
    // without any stored version the same text comes back as plain text (and says so)
    await db.delete(schema.pageSnapshots).where(eq(schema.pageSnapshots.pageId, P))
    const plain = (await req(alice, 'POST', `/changes/${seq}/revert`, { dryRun: true })).json()
    assert.equal(plain.pages[0].changes[0].plainText, 1)

    const P2 = await newPage('Revert format 2', [heading('F'), para('keep'), para('important', { bold: true })])
    await agentPatch(P2, 'f', 'replace', 'keep\n\nreplaced')
    const seq2 = (await changes(P2)).find((c) => c.via === 'Claude')!.seq
    const keepId = (await currentBlocks(P2))[1].id
    const run = await req(alice, 'POST', `/changes/${seq2}/revert`, {})
    assert.equal(run.statusCode, 200, run.body)
    const blocks = await currentBlocks(P2)
    assert.equal(blocks[1].id, keepId, 'untouched block keeps its id')
    const restored = blocks[2].content as { text: string; styles: Record<string, unknown> }[]
    assert.equal(restored[0].text, 'important')
    assert.equal(restored[0].styles.bold, true)
  })

  it('a run of AI steps right after the change does not push its formatting source out (docs/adr/2180-*)', async () => {
    const P = await newPage('Revert long run', [heading('F'), para('keep'), para('important', { bold: true }), heading('G'), para('g')])
    await agentPatch(P, 'f', 'replace', 'keep\n\nreplaced')
    // ten more agent writes within seconds: ten AI step rows newer than the change
    for (let i = 0; i < 10; i++) await agentPatch(P, 'g', 'append', `g line ${i}`)
    const seq = (await changes(P)).find((c) => c.via === 'Claude' && c.anchor === 'f')!.seq
    const dry = (await req(alice, 'POST', `/changes/${seq}/revert`, { dryRun: true })).json()
    assert.equal(dry.pages[0].changes[0].plainText, 0, JSON.stringify(dry))
  })

  it('an added section is removed again; a removed section comes back after its old neighbour', async () => {
    const P = await newPage('Revert sections', [heading('One'), para('1'), heading('Two'), para('2'), heading('Three'), para('3')])
    await agentPatch(P, 'one', 'insert_after', '## Added\n\nnew text')
    const added = (await changes(P)).find((c) => c.via === 'Claude' && c.kind === 'added')!
    assert.ok(added)
    const r1 = await req(alice, 'POST', `/changes/${added.seq}/revert`, {})
    assert.equal(r1.json().pages[0].changes[0].outcome, 'applied', r1.body)
    const outline = async () => ((await req(alice, 'GET', `/pages/${P}/outline`)).json().sections as { anchor: string }[]).map((s) => s.anchor)
    assert.deepEqual(await outline(), ['one', 'two', 'three'])

    const v = await versionOf(P, 'two')
    const del = await A.tool('patch_section', { pageId: P, section: 'two', mode: 'delete', markdown: '', baseVersion: v })
    assert.equal(del.isError, false, del.text)
    await drainChangeLog()
    assert.deepEqual(await outline(), ['one', 'three'])
    const removed = (await changes(P)).find((c) => c.via === 'Claude' && c.kind === 'removed')!
    const r2 = await req(alice, 'POST', `/changes/${removed.seq}/revert`, {})
    assert.equal(r2.json().pages[0].changes[0].outcome, 'applied', r2.body)
    assert.deepEqual(await outline(), ['one', 'two', 'three'])
    assert.equal(await sectionText(P, 'two'), '## Two\n\n2')
  })

  it("one agent's run on a page and in the workspace: preview, owners/admins only, per-page results", async () => {
    const since = new Date(Date.now() - 60_000).toISOString()
    const tokenW = await h.mintToken(alice, 'notes', 'Writer')
    const W = await h.connectMcp(app, alice, tokenW)
    const P1 = await newPage('Run one', [heading('A'), para('a1'), para('a2')])
    const P2 = await newPage('Run two', [heading('B'), para('b1')])
    await agentPatch(P1, 'a', 'replace', 'a1 agent\n\na2', W)
    await agentPatch(P2, 'b', 'append', 'b2 agent', W)
    await personPatch(P1, 'a', 'append', 'a3 person')
    const cursor = /cursor: (\S+)$/m.exec((await A.tool('changes_since', { workspaceId: wsId })).text)![1]

    const pagePreview = await req(alice, 'POST', `/pages/${P1}/revert`, { via: 'Writer', since, dryRun: true })
    assert.equal(pagePreview.statusCode, 200, pagePreview.body)
    assert.equal(pagePreview.json().pages.length, 1)

    // only owners and admins revert workspace-wide
    const byMember = await req(bob, 'POST', `/workspaces/${wsId}/revert`, { via: 'Writer', since, dryRun: true })
    assert.equal(byMember.statusCode, 403, byMember.body)
    // an agent connection may never revert (people decide)
    const byAgent = await app.inject({
      method: 'POST',
      url: `/api/pages/${P1}/revert`,
      headers: { authorization: `Bearer ${tokenA}`, [MCP_INTERNAL_HEADER]: MCP_INTERNAL_SECRET },
      payload: { via: 'Writer', since },
    })
    assert.equal(byAgent.statusCode, 403, byAgent.body)

    const preview = (await req(alice, 'POST', `/workspaces/${wsId}/revert`, { via: 'Writer', since, dryRun: true })).json()
    const titles = preview.pages.map((p: { title: string }) => p.title).sort()
    assert.deepEqual(titles, ['Run one', 'Run two'])
    assert.equal(preview.totals.applied, 2)
    assert.equal(await sectionText(P2, 'b'), '## B\n\nb1\n\nb2 agent', 'preview writes nothing')

    const run = (await req(alice, 'POST', `/workspaces/${wsId}/revert`, { via: 'Writer', since })).json()
    assert.equal(run.totals.applied, 2)
    assert.ok(run.pages.every((p: { written: boolean }) => p.written))
    assert.equal(await sectionText(P1, 'a'), '## A\n\na1\n\na2\n\na3 person')
    assert.equal(await sectionText(P2, 'b'), '## B\n\nb1')

    // the agent reading the feed sees the revert as Alice's edits
    await W.close()
    const feed = await A.tool('changes_since', { workspaceId: wsId, cursor })
    assert.equal(feed.isError, false, feed.text)
    // a plain modification by the person who reverted, with the inverse diff (no agent tool, ADR 1624)
    assert.match(feed.text, /page "Run two" \S+ \(by Alice\)\n  modified b \(B\)\n      b1\n    - b2 agent/)
    assert.match(feed.text, /page "Run one" \S+ \(by Alice\)\n  modified a \(A\)\n    - a1 agent\n    \+ a1/)
  })

  type Change = { seq: string; outcome: string; caution?: string; texts: { now: string; then: string }[]; conflicts: { now: string; reason: string }[] }
  const run = async (pageId: string, payload: object) => {
    const r = await req(alice, 'POST', `/pages/${pageId}/revert`, payload)
    assert.equal(r.statusCode, 200, r.body)
    return r.json() as { pages: { written: boolean; changes: Change[] }[]; totals: { applied: number; leftOut: number } }
  }
  /** As if a version before 0.29.2 had written the row: it does not say that all of it is its author's. */
  const asOld = (seq: string) => db.update(schema.pageChanges).set({ singleAuthor: false }).where(eq(schema.pageChanges.seq, Number(seq)))

  it('the preview has the texts that go and that come back (docs/adr/2936-*)', async () => {
    const P = await newPage('Texts', [heading('T'), para('one'), para('two'), para('three')])
    await agentPatch(P, 't', 'replace', 'one\n\ntwo by agent\n\nfour')
    await agentPatch(P, 't', 'insert_after', '## New\n\nnew text')
    const { changes: list } = (await run(P, { via: 'Claude', dryRun: true })).pages[0]
    const texts = (kind: string, seqs = list) => seqs.find((c) => (c as unknown as { kind: string }).kind === kind)!.texts
    assert.deepEqual(texts('modified'), [
      { now: 'two by agent', then: 'two' },
      { now: 'four', then: 'three' },
    ])
    assert.deepEqual(texts('added'), [
      { now: '## New', then: '' },
      { now: 'new text', then: '' },
    ])
    assert.ok(list.every((c) => !c.caution))
  })

  it("a change that the log does not vouch for is left out of many, until a person chooses it (docs/adr/2936-*)", async () => {
    const P = await newPage('Old rows', [heading('A'), para('a'), heading('B'), para('b')])
    await agentPatch(P, 'a', 'append', 'agent a')
    await agentPatch(P, 'b', 'append', 'agent b and what Tim typed')
    const seqOf = async (anchor: string) => (await changes(P)).find((c) => c.anchor === anchor && c.via === 'Claude')!.seq
    await asOld(await seqOf('b'))
    // what the agent adds to such a row does not make it better
    await agentPatch(P, 'b', 'append', 'more')
    const old = await seqOf('b')

    const many = await run(P, { via: 'Claude', dryRun: true })
    const left = many.pages[0].changes.find((c) => c.seq === old)!
    assert.equal(left.outcome, 'left_out')
    assert.equal(left.caution, 'authors')
    assert.deepEqual(left.texts, [{ now: 'agent b and what Tim typed\nmore', then: '' }])
    assert.deepEqual([many.totals.applied, many.totals.leftOut], [1, 1])

    const done = await run(P, { via: 'Claude' })
    assert.deepEqual([done.totals.applied, done.totals.leftOut], [1, 1])
    assert.equal(await sectionText(P, 'a'), '## A\n\na')
    assert.match(await sectionText(P, 'b'), /what Tim typed/)

    // alone it is what the person asked for: with the text and the warning
    const one = (await req(alice, 'POST', `/changes/${old}/revert`, { dryRun: true })).json().pages[0].changes[0] as Change
    assert.deepEqual([one.outcome, one.caution], ['applied', 'authors'])

    const chosen = await run(P, { via: 'Claude', include: [old] })
    assert.equal(chosen.pages[0].changes.find((c) => c.seq === old)!.outcome, 'applied')
    assert.equal(await sectionText(P, 'b'), '## B\n\nb')
  })

  it('one side of a move is left out too: reverting it alone would take the text out of the page (docs/adr/2936-*)', async () => {
    const P = await newPage('Moved', [heading('From'), para('start'), heading('To'), para('end')])
    await personPatch(P, 'from', 'append', 'a line that Alice wrote')
    await agentPatch(P, 'from', 'replace', 'start')
    await agentPatch(P, 'to', 'append', 'a line that Alice wrote')
    // both sides: it goes back, nothing to warn of
    const both = await run(P, { via: 'Claude', dryRun: true })
    assert.equal(both.totals.applied, 2)
    assert.ok(both.pages[0].changes.every((c) => !c.caution), JSON.stringify(both.pages[0].changes))

    // someone writes where it was: that side stays as it is now
    await personPatch(P, 'from', 'append', 'and something else')
    const many = await run(P, { via: 'Claude' })
    assert.deepEqual([many.totals.applied, many.totals.leftOut], [0, 1], JSON.stringify(many.pages[0].changes))
    assert.equal(many.pages[0].changes.find((c) => c.outcome === 'left_out')!.caution, 'moved')
    assert.match(await sectionText(P, 'to'), /a line that Alice wrote/)

    const seq = (await changes(P)).find((c) => c.anchor === 'to' && c.via === 'Claude')!.seq
    const one = (await req(alice, 'POST', `/changes/${seq}/revert`, { dryRun: true })).json().pages[0].changes[0] as Change
    assert.deepEqual([one.outcome, one.caution], ['applied', 'moved'])
    assert.deepEqual(one.texts, [{ now: 'a line that Alice wrote', then: '' }])
  })

  it('when a section that changed too is too large for the log, text that can have come from it is left out (docs/adr/2936-*)', async () => {
    const big = Array.from({ length: 30 }, (_, i) => para(`${i} ${'가나다 '.repeat(100)}`.trim())) // about 27 KB
    const P = await newPage('Moved out of a large section', [heading('From'), ...big, para('a line that Alice wrote'), heading('To'), para('end'), heading('Own'), para('own')])
    const v = await versionOf(P, 'from')
    const md = big.map((b) => (b.content[0] as { text: string }).text).join('\n\n')
    const r = await A.tool('patch_section', { pageId: P, section: 'from', mode: 'replace', markdown: md, baseVersion: v })
    assert.equal(r.isError, false, r.text)
    await agentPatch(P, 'to', 'append', 'a line that Alice wrote')
    const many = await run(P, { via: 'Claude' })
    const to = many.pages[0].changes.find((c) => (c as unknown as { anchor: string }).anchor === 'to')!
    assert.deepEqual([to.outcome, to.caution], ['left_out', 'maybe_moved'], JSON.stringify(many.totals))
    assert.match(await sectionText(P, 'to'), /a line that Alice wrote/)
  })

  // ---------------------------------------------------------------------------------------------
  // moved inside one section, and the mark of the preview (docs/adr/2936-*)

  it('a paragraph that the agent moved inside a section stays when the place it came from was edited since', async () => {
    const P = await newPage('Moved inside', [heading('M'), para('first line'), para('Tim wrote this'), para('second line'), para('third line'), para('fourth line')])
    await agentPatch(P, 'm', 'replace', 'first line bot\n\nsecond line\n\nthird line\n\nTim wrote this\n\nfourth line')
    await personPatch(P, 'm', 'replace', '## M\n\nfirst line bot typed\n\nsecond line\n\nthird line\n\nTim wrote this\n\nfourth line')
    const c = (await run(P, { via: 'Claude' })).pages[0].changes[0]
    assert.deepEqual([c.outcome, c.conflicts.map((x) => [x.now, x.reason])], ['conflict', [['first line bot typed', 'overlap'], ['Tim wrote this', 'other_half']]])
    assert.match(await sectionText(P, 'm'), /Tim wrote this/)
  })

  it('and it does not come back a second time when the place it went to was edited', async () => {
    const P = await newPage('Moved inside twice', [heading('M'), para('Tim wrote this'), para('first line'), para('second line'), para('last line')])
    await agentPatch(P, 'm', 'replace', 'first line\n\nsecond line\n\nTim wrote this\n\nlast line of the bot')
    await personPatch(P, 'm', 'replace', '## M\n\nfirst line\n\nsecond line\n\nTim wrote this today\n\nlast line of the bot')
    const r = await run(P, { via: 'Claude' })
    assert.equal((await sectionText(P, 'm')).split('Tim wrote this').length, 2, JSON.stringify(r.pages[0].changes))
  })

  type Marked = Awaited<ReturnType<typeof run>> & { dryRun: boolean; plan?: string; changed?: boolean }
  const press = async (pageId: string, body: object) => {
    const r = await req(alice, 'POST', `/pages/${pageId}/revert`, { via: 'Claude', ...body })
    assert.equal(r.statusCode, 200, r.body)
    return r.json() as unknown as Marked
  }

  it('a run with the mark of its preview writes nothing when the text changed since, and answers with the new preview', async () => {
    const P = await newPage('Seen first', [heading('S'), para('one'), para('two'), heading('T'), para('three')])
    await agentPatch(P, 's', 'replace', 'one\n\ntwo bot')
    const first = await press(P, { dryRun: true })
    assert.match(first.plan!, /^[0-9a-f]{32}$/)
    // the agent wrote on: that is not what the person agreed to undo
    await agentPatch(P, 't', 'append', 'more of the bot')
    const second = await press(P, { expect: first.plan })
    assert.deepEqual([second.dryRun, second.changed, second.pages[0].written, second.pages[0].changes.length], [true, true, false, 2])
    assert.match(await sectionText(P, 's'), /two bot/)
    // a person edited the same line: it stays, and the preview said something else
    await personPatch(P, 's', 'replace', '## S\n\none\n\ntwo bot, says Alice')
    const third = await press(P, { expect: second.plan })
    assert.deepEqual([third.changed, third.pages[0].written], [true, false])
    // an edit that changes nothing about the revert does not stop it
    await personPatch(P, 's', 'replace', '## S\n\none by Alice\n\ntwo bot, says Alice')
    const last = await press(P, { expect: third.plan })
    assert.deepEqual([last.dryRun, last.changed, last.pages[0].written], [false, undefined, true])
    assert.equal(await sectionText(P, 's'), '## S\n\none by Alice\n\ntwo bot, says Alice')
    assert.doesNotMatch(await sectionText(P, 't'), /more of the bot/)
  })

  it('without a mark it is written at once, as before', async () => {
    const P = await newPage('No mark', [heading('S'), para('one')])
    await agentPatch(P, 's', 'append', 'bot line')
    await press(P, { dryRun: true })
    await agentPatch(P, 's', 'append', 'another bot line')
    const r = await press(P, {})
    assert.deepEqual([r.dryRun, r.pages[0].written], [false, true])
    assert.equal((await sectionText(P, 's')).trim(), '## S\n\none')
  })

  // ---------------------------------------------------------------------------------------------
  // long paragraphs (docs/adr/2938-*): one line of the text, several parts of the index
  // ---------------------------------------------------------------------------------------------

  const long = (word: string) => Array.from({ length: 220 }, (_, i) => `${word}${i}번째`).join(' ') // about 1,500 characters
  const one = async (seq: string, dryRun = false) => (await req(alice, 'POST', `/changes/${seq}/revert`, { dryRun })).json().pages[0].changes[0] as Change & { plainText: number }
  const lastOf = async (pageId: string, anchor: string) => (await changes(pageId)).find((c) => c.via === 'Claude' && c.anchor === anchor)!.seq
  /** As a version before 0.29.2 wrote it: a line break at each cut. */
  const inPieces = async (seq: string) => {
    const { asLoggedInPieces } = await import('../context/chunker')
    const [row] = await db.select().from(schema.pageChanges).where(eq(schema.pageChanges.seq, Number(seq)))
    const old = (t: string | null) => (t === null ? null : (asLoggedInPieces(t) ?? t))
    assert.ok(old(row.beforeText) !== row.beforeText || old(row.afterText) !== row.afterText)
    await db.update(schema.pageChanges).set({ singleAuthor: false, beforeText: old(row.beforeText), afterText: old(row.afterText) }).where(eq(schema.pageChanges.seq, Number(seq)))
  }

  for (const older of [false, true]) {
    const as = older ? ', from a row of an older version' : ''
    it(`a long paragraph that an agent added is taken away again${as}`, async () => {
      const P = await newPage('Long added', [heading('L'), para('start')])
      await agentPatch(P, 'l', 'append', long('추가'))
      const seq = await lastOf(P, 'l')
      if (older) await inPieces(seq)
      const c = await one(seq)
      assert.equal(c.outcome, 'applied', JSON.stringify(c.conflicts.map((x) => x.reason)))
      assert.deepEqual(c.texts, [{ now: long('추가'), then: '' }])
      assert.equal(await sectionText(P, 'l'), '## L\n\nstart')
    })

    it(`a long paragraph that an agent took away comes back whole${as}`, async () => {
      const P = await newPage('Long removed', [heading('L'), para('start'), para(long('사람'), { bold: true })])
      await agentPatch(P, 'l', 'replace', 'start')
      const seq = await lastOf(P, 'l')
      if (older) await inPieces(seq)
      const c = await one(seq)
      assert.deepEqual([c.outcome, c.plainText], ['applied', 0])
      const back = (await currentBlocks(P))[2].content as { text: string; styles: { bold?: boolean } }[]
      assert.deepEqual(back.map((x) => [x.text, x.styles.bold]), [[long('사람'), true]])
      assert.equal((await currentBlocks(P)).filter((b) => JSON.stringify(b.content ?? '').includes('사람')).length, 1)
    })

    it(`a long paragraph that a person edited after the agent stays${as}`, async () => {
      const P = await newPage('Long edited', [heading('L'), para('start')])
      await agentPatch(P, 'l', 'append', long('추가'))
      const seq = await lastOf(P, 'l')
      await personPatch(P, 'l', 'replace', `## L\n\nstart\n\n${long('추가')} 그리고 사람이 덧붙인 말`)
      if (older) await inPieces(seq)
      const c = await one(seq)
      assert.deepEqual([c.outcome, c.conflicts[0].reason], ['conflict', 'overlap'])
      assert.match(await sectionText(P, 'l'), /사람이 덧붙인 말/)
    })
  }

  it('without a version, a long paragraph comes back from a new row, and an older row says that it cannot', async () => {
    const make = async () => {
      const P = await newPage('Long, no version', [heading('L'), para('start'), para(long('사람'))])
      await agentPatch(P, 'l', 'replace', 'start\n\nshort one\n\nshort two\n\nshort three')
      await db.delete(schema.pageSnapshots).where(eq(schema.pageSnapshots.pageId, P))
      return { P, seq: await lastOf(P, 'l') }
    }
    const fresh = await make()
    const c = await one(fresh.seq)
    assert.deepEqual([c.outcome, c.plainText], ['applied', 1])
    assert.equal(await sectionText(fresh.P, 'l'), `## L\n\nstart\n\n${long('사람')}`)

    const old = await make()
    await inPieces(old.seq)
    const text = await sectionText(old.P, 'l')
    const d = await one(old.seq)
    assert.equal(d.outcome, 'conflict')
    assert.ok(d.conflicts.length && d.conflicts.every((x) => x.reason === 'in_pieces'), JSON.stringify(d.conflicts.map((x) => x.reason)))
    assert.equal(await sectionText(old.P, 'l'), text, 'no piece is written as a paragraph')
  })

  it('a space at the end of a paragraph is not an edit', async () => {
    const P = await newPage('Trailing space', [heading('L'), para('start '), para('middle '), para('end')])
    await agentPatch(P, 'l', 'replace', 'start\n\nnew\n\nend')
    const c = await one(await lastOf(P, 'l'))
    assert.deepEqual([c.outcome, c.conflicts], ['applied', []])
    assert.equal(await sectionText(P, 'l').then((t) => t.replace(/ +$/gm, '')), '## L\n\nstart\n\nmiddle\n\nend')
  })

  it('a page with a character on a cut is indexed and logged', async () => {
    const P = await newPage('Emoji on a cut', [heading('L'), para('start')])
    const text = `${'가'.repeat(599)}😀${'나'.repeat(50)}`
    await agentPatch(P, 'l', 'append', text)
    const c = await one(await lastOf(P, 'l'))
    assert.deepEqual([c.outcome, c.texts], ['applied', [{ now: text, then: '' }]])
  })
})
