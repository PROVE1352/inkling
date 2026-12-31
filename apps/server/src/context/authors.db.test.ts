// Who made a change when a person types while agents and REST calls write to the same page (docs/adr/2935-*): every row of
// the change log holds one author's changes, or names nobody. So undoing an agent's change never takes typing with it.
// run-tests: db-exclusive (locks tables)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db authors
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import postgres from 'postgres'
import type * as YT from 'yjs'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] whose change it is', { skip: !HAS_DB, timeout: 120_000 }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const { sql } = await import('drizzle-orm')
  const Y = await import('yjs')
  const collab = await import('../collab')
  const { hocuspocus } = collab
  const { drainChangeLog } = await import('./changeLog')
  const { withEditActor } = await import('./attribution')
  const { flushDocIndexes } = await import('../docIndexer')
  const { docFromStoredState } = await import('../yState')
  const admin = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} })
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await admin.end()
    await app.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  let owner: U, typist: U, other: U
  let ws: string
  let agent: Awaited<ReturnType<typeof h.connectMcp>>
  let robot: Awaited<ReturnType<typeof h.connectMcp>>
  before(async () => {
    owner = await h.makeUser('Olivia')
    typist = await h.makeUser('Tim')
    other = await h.makeUser('Theo')
    ws = (await h.makeWorkspace(owner, [typist, other])).id
    agent = await h.connectMcp(app, owner, await h.mintToken(owner, 'notes', 'Claude'))
    robot = await h.connectMcp(app, other, await h.mintToken(other, 'notes', 'Robot'))
  })
  after(async () => {
    await agent.close()
    await robot.close()
  })

  const block = (type: string, text: string, props = {}) => ({ type, props, content: [{ type: 'text', text, styles: {} }] })
  const newPage = async (...sections: string[]) => {
    const blocks = sections.flatMap((s) => [block('heading', s, { level: 2 }), block('paragraph', `${s} one`), block('paragraph', `${s} two`)])
    const { id } = await h.makeDocPage(ws, owner.id, 'Page', blocks as never)
    const c = await hocuspocus.openDirectConnection(id, {}) // indexes it
    await c.disconnect()
    await flushDocIndexes()
    await drainChangeLog()
    return id
  }
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  /** A browser with the page open; `type` puts text at the start of the paragraph that has `at` in it. */
  const browser = async (pageId: string, u: U) => {
    const doc = await hocuspocus.createDocument(pageId, {}, 'socket', { isAuthenticated: true, readOnly: false, requiresAuthentication: true })
    doc.addDirectConnection()
    const texts = () => {
      const out: YT.XmlText[] = []
      const walk = (x: YT.XmlFragment | YT.XmlElement) => {
        for (const c of x.toArray()) c instanceof Y.XmlText ? out.push(c) : walk(c as YT.XmlElement)
      }
      walk(doc.getXmlFragment('document'))
      return out
    }
    const origin = { context: { userId: u.id }, socketId: `socket-${u.id}` }
    return {
      doc,
      type: (at: string, text: string) =>
        doc.transact(() => {
          const t = texts().find((x) => x.toString().includes(at))
          assert.ok(t, `no paragraph with ${at}`)
          t.insert(0, `${text} `)
        }, origin),
      remove: (at: string) =>
        doc.transact(() => {
          const el = texts().find((x) => x.toString().includes(at))!.parent!.parent as YT.XmlElement
          const group = el.parent as YT.XmlElement
          group.delete(group.toArray().indexOf(el), 1)
        }, origin),
      close: () => {
        doc.removeDirectConnection()
        if (doc.getConnectionsCount() === 0) void hocuspocus.unloadDocument(doc)
      },
    }
  }
  /** Keeps writes waiting until the returned function is called. */
  const hold = async (what: (tx: postgres.TransactionSql) => Promise<unknown>) => {
    let go!: () => void
    const held = new Promise<void>((r) => (go = r))
    let done!: Promise<unknown>
    await new Promise<void>((on) => {
      done = admin.begin(async (tx) => {
        await what(tx)
        on()
        await held
      })
    })
    return () => (go(), done)
  }
  const waitsForLock = async () => {
    for (let i = 0; i < 300; i++) {
      const [{ n }] = await admin`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`
      if (n > 0) return
      await sleep(10)
    }
    throw new Error('nothing waits')
  }
  const log = async (pageId: string) => {
    await flushDocIndexes()
    await drainChangeLog()
    return (await db.execute(sql`SELECT seq::text AS seq, anchor, kind, actor_id AS actor, via_client AS via, coalesce(before_text, '') AS b, coalesce(after_text, '') AS a FROM page_changes WHERE page_id = ${pageId} AND kind <> 'page_added' ORDER BY seq`)) as unknown as {
      seq: string
      anchor: string
      kind: string
      actor: string | null
      via: string | null
      b: string
      a: string
    }[]
  }
  /** The rows in which `word` came, as "who/via". */
  const came = (rows: Awaited<ReturnType<typeof log>>, word: string) =>
    rows.filter((r) => r.a.includes(word) && !r.b.includes(word)).map((r) => `${{ [owner.id]: 'Olivia', [typist.id]: 'Tim', [other.id]: 'Theo' }[r.actor ?? ''] ?? 'nobody'}/${r.via ?? ''}`)
  const body = async (pageId: string) => {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${pageId}`)) as unknown as { state: Buffer }[]
    return docFromStoredState(row.state).getXmlFragment('document').toString()
  }
  const append = async (who: typeof agent, pageId: string, section: string, markdown: string) => {
    const r = await who.tool('patch_section', { pageId, section, mode: 'append', markdown })
    assert.equal(r.isError, false, r.text)
  }

  it("undoing an agent's change keeps what a person typed while it was written", async () => {
    const id = await newPage('Plan')
    const tim = await browser(id, typist)
    const release = await hold((tx) => tx`LOCK TABLE page_docs IN EXCLUSIVE MODE`)
    const write = append(agent, id, 'plan', 'agentword')
    await waitsForLock()
    tim.type('Plan two', 'timword')
    await release()
    await write
    tim.type('Plan one', 'lateword')
    const rows = await log(id)
    assert.deepEqual(came(rows, 'timword'), ['Tim/'])
    assert.deepEqual(came(rows, 'agentword'), ['Olivia/Claude'])

    const res = await app.inject({ method: 'POST', url: `/api/pages/${id}/revert`, headers: { cookie: owner.cookie }, payload: { via: 'Claude', actorId: owner.id } })
    assert.equal(res.statusCode, 200, res.body)
    tim.close()
    await sleep(300)
    const text = await body(id)
    assert.doesNotMatch(text, /agentword/)
    assert.match(text, /timword/)
    assert.match(text, /lateword/)
  })

  it('a person and two agents in the same section: each change is its author\'s', async () => {
    const id = await newPage('Plan')
    const tim = await browser(id, typist)
    const release = await hold((tx) => tx`LOCK TABLE page_docs IN EXCLUSIVE MODE`)
    const writes = [append(agent, id, 'plan', 'claudeone')]
    await waitsForLock()
    tim.type('Plan one', 'timone')
    writes.push(append(robot, id, 'plan', 'robotone'))
    for (let i = 0; i < 300 && !tim.doc.getXmlFragment('document').toString().includes('robotone'); i++) await sleep(10)
    tim.type('Plan two', 'timtwo')
    tim.type('robotone', 'timthree')
    await release()
    await Promise.all(writes)
    tim.close()
    await sleep(300)
    const rows = await log(id)
    assert.deepEqual(came(rows, 'claudeone'), ['Olivia/Claude'])
    assert.deepEqual(came(rows, 'robotone'), ['Theo/Robot'])
    for (const w of ['timone', 'timtwo', 'timthree']) assert.deepEqual(came(rows, w), ['Tim/'], w)
  })

  it('two people type at once: a section one of them changed is theirs, one that both changed is nobody\'s', async () => {
    const id = await newPage('Alpha', 'Beta', 'Gamma')
    const tim = await browser(id, typist)
    const theo = await browser(id, other)
    tim.type('Alpha one', 'timalpha')
    theo.type('Beta one', 'theobeta')
    tim.type('Gamma one', 'timgamma')
    theo.type('Gamma two', 'theogamma')
    tim.close()
    theo.close()
    await sleep(300)
    let rows = await log(id)
    assert.deepEqual(came(rows, 'timalpha'), ['Tim/'])
    assert.deepEqual(came(rows, 'theobeta'), ['Theo/'])
    assert.deepEqual(came(rows, 'timgamma'), ['nobody/'])

    // a paragraph that is taken away counts too
    const t2 = await browser(id, typist)
    const o2 = await browser(id, other)
    t2.type('Alpha one', 'timagain')
    o2.remove('Alpha two')
    o2.remove('Beta two')
    t2.close()
    o2.close()
    await sleep(300)
    rows = await log(id)
    assert.deepEqual(came(rows, 'timagain'), ['nobody/'])
    const beta = rows.filter((r) => r.anchor === 'beta').at(-1)!
    assert.equal(beta.actor, other.id)
    assert.doesNotMatch(beta.a, /Beta two/)
  })

  it('a store that fails loses no author', async () => {
    const id = await newPage('Plan')
    const tim = await browser(id, typist)
    tim.type('Plan one', 'timone')
    await admin.unsafe(`CREATE OR REPLACE FUNCTION authors_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER authors_refuse BEFORE INSERT OR UPDATE ON page_docs FOR EACH ROW WHEN (NEW.page_id = '${id}') EXECUTE FUNCTION authors_refuse()`)
    try {
      const r = await agent.tool('patch_section', { pageId: id, section: 'plan', mode: 'append', markdown: 'claudeone' })
      assert.equal(r.isError, true)
    } finally {
      await admin.unsafe('DROP TRIGGER authors_refuse ON page_docs; DROP FUNCTION authors_refuse()')
    }
    tim.type('Plan two', 'timtwo')
    tim.close()
    for (let i = 0; i < 100 && hocuspocus.documents.has(id); i++) await sleep(100) // stored and handed to the index
    assert.match(await body(id), /timtwo/)
    const rows = await log(id)
    assert.deepEqual(came(rows, 'timone'), ['Tim/'])
    assert.deepEqual(came(rows, 'claudeone'), ['Olivia/Claude'])
    assert.deepEqual(came(rows, 'timtwo'), ['Tim/'])
  })

  it('an index pass that fails leaves its author to the next one (docs/adr/2937-*)', async () => {
    const id = await newPage('Plan', 'Other')
    const tim = await browser(id, typist)
    await admin.unsafe(`CREATE OR REPLACE FUNCTION authors_no_index() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
      CREATE TRIGGER authors_no_index BEFORE INSERT OR UPDATE ON page_chunks FOR EACH ROW WHEN (NEW.page_id = '${id}') EXECUTE FUNCTION authors_no_index()`)
    tim.type('Plan one', 'timone')
    tim.close()
    for (let i = 0; i < 100 && hocuspocus.documents.has(id); i++) await sleep(50)
    await flushDocIndexes()
    await admin.unsafe('DROP TRIGGER authors_no_index ON page_chunks; DROP FUNCTION authors_no_index()')
    await append(agent, id, 'other', 'claudeone')
    let rows = await log(id)
    assert.deepEqual(came(rows, 'timone'), ['Tim/'])
    assert.deepEqual(came(rows, 'claudeone'), ['Olivia/Claude'])

    // once logged, it is not named again
    await append(agent, id, 'plan', 'claudetwo')
    rows = await log(id)
    assert.deepEqual(came(rows, 'claudetwo'), ['Olivia/Claude'])
  })

  it('what a page had before an agent opened it is not the agent\'s (docs/adr/2937-*)', async () => {
    const { id } = await h.makeDocPage(ws, typist.id, 'Never indexed', [block('paragraph', 'timone')] as never)
    const c = await withEditActor([id], { userId: owner.id, via: 'Claude' }, () => hocuspocus.openDirectConnection(id, {}))
    await c.disconnect()
    await log(id)
    const rows = (await db.execute(sql`SELECT kind, actor_id AS actor, via_client AS via FROM page_changes WHERE page_id = ${id} ORDER BY seq`)) as unknown as { kind: string; actor: string; via: string | null }[]
    assert.deepEqual({ ...rows[0] }, { kind: 'page_added', actor: typist.id, via: null })

    // and the index of what was typed last was lost with the process
    const p2 = await newPage('Plan')
    const state = (await import('../md/convert')).blocksToStateBuffer([block('heading', 'Plan', { level: 2 }), block('paragraph', 'timtwo')] as never)
    await db.execute(sql`UPDATE page_docs SET state = ${state}, updated_at = now() WHERE page_id = ${p2}`)
    await append(agent, p2, 'plan', 'claudetwo')
    const log2 = await log(p2)
    assert.deepEqual(came(log2, 'timtwo'), ['nobody/'])
    assert.deepEqual(came(log2, 'claudetwo'), ['Olivia/Claude'])
  })

  it('the last editor and the person who mentions are who did it, not who writes at the same time', async () => {
    const id = await newPage('Plan')
    const tim = await browser(id, typist)
    const release = await hold((tx) => tx`LOCK TABLE page_docs IN EXCLUSIVE MODE`)
    const write = append(agent, id, 'plan', 'claudeone')
    await waitsForLock()
    tim.doc.transact(
      () => {
        const chip = new Y.XmlElement('mention')
        for (const [k, v] of Object.entries({ kind: 'user', id: other.id, label: 'Theo' })) chip.setAttribute(k, v)
        const group = tim.doc.getXmlFragment('document').get(0) as YT.XmlElement
        ;((group.get(1) as YT.XmlElement).get(0) as YT.XmlElement).push([chip])
      },
      { context: { userId: typist.id }, socketId: 'socket-chip' },
    )
    await release()
    await write
    tim.close()
    await sleep(300)
    await log(id)
    await (await import('../outbox')).drainOutbox('notify')
    const rows = (await db.execute(sql`SELECT actor_id AS actor, via_client AS via FROM notifications WHERE page_id = ${id} AND user_id = ${other.id} AND type = 'doc_mention'`)) as unknown as { actor: string; via: string | null }[]
    assert.deepEqual([...rows].map((r) => ({ ...r })), [{ actor: typist.id, via: null }])
    const [p] = (await db.execute(sql`SELECT edited_by AS by, edited_via AS via FROM pages WHERE id = ${id}`)) as unknown as { by: string; via: string | null }[]
    assert.deepEqual({ ...p }, { by: typist.id, via: null })
  })

  it('typing alone never copies the page', async () => {
    const { attributionStats } = await import('./attribution')
    const id = await newPage('Plan')
    const tim = await browser(id, typist)
    const theo = await browser(id, other)
    // as over the network, and into text with a format: Yjs tidies up after each of these in a transaction of its own
    const far = new Y.Doc()
    const texts = (d: YT.Doc) => (d.getXmlFragment('document').get(0) as YT.XmlElement).toArray().slice(1).map((b) => ((b as YT.XmlElement).get(0) as YT.XmlElement).get(0) as YT.XmlText)
    tim.doc.transact(() => texts(tim.doc).forEach((t) => t.format(0, 4, { bold: {} })), { context: { userId: typist.id } })
    Y.applyUpdate(far, Y.encodeStateAsUpdate(tim.doc))
    let by = typist
    far.on('update', (u: Uint8Array) => Y.applyUpdate(tim.doc, u, { context: { userId: by.id } }))
    const before = attributionStats.kept
    for (let i = 0; i < 20; i++) {
      by = i % 2 ? typist : other
      texts(far)[i % 2].insert(0, `t${i} `)
    }
    assert.match(tim.doc.getXmlFragment('document').toString(), /t19/)
    assert.equal(attributionStats.kept, before)
    await append(agent, id, 'plan', 'claudeone')
    assert.equal(attributionStats.kept, before + 1, 'once, before the write')
    tim.close()
    theo.close()
  })
})
