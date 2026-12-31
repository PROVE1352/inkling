// While a page is being read into memory its document is listed and still empty, and after a read that failed it
// stays so. Nobody may take that for the page: no reader, no version kept before a write, no folder in
// sync, no claim check (liveConnections.ts liveDoc, docs/adr/3061-*).
// run-tests: db-exclusive (locks tables)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db docLoading
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-docloading-${process.pid}`

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import postgres from 'postgres'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] a page that is just being opened is not an empty page', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const kit = await import('./routes/vaultSyncTestKit')
  const { closeDb, db } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const Y = await import('yjs')
  const { destroyCollab, hocuspocus } = await import('./collab')
  const { liveDoc, liveDocState } = await import('./liveConnections')
  const { blocksToMarkdown } = await import('./md/convert')
  const { instructionBody } = await import('./agentInstructions')
  const { snapshotBlocks } = await import('./snapshotStore')
  const { docFromStoredState } = await import('./yState')
  const { scheduleDocIndex } = await import('./docIndexer')

  const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  const app = await h.buildTestApp()
  const sync = await kit.buildSyncApp()
  const persistence = hocuspocus.configuration.extensions.find((e) => e.onLoadDocument && e.beforeUnloadDocument)!
  const load = persistence.onLoadDocument!
  const text = (s: string) => [{ type: 'text', text: s, styles: {} }]
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const until = async (what: string, ok: () => unknown) => {
    for (const end = Date.now() + 15_000; !(await ok()); await sleep(5)) assert.ok(Date.now() < end, what)
  }

  let owner: Awaited<ReturnType<typeof h.makeUser>>
  let mcp: Awaited<ReturnType<typeof h.connectMcp>>
  let other: Awaited<ReturnType<typeof h.connectMcp>>
  let ws: string
  let page: string
  let release: ((outcome?: Error) => void) | null = null

  before(async () => {
    owner = await h.makeUser('Olivia')
    ws = (await h.makeWorkspace(owner)).id
    mcp = await h.connectMcp(app, owner, await h.mintToken(owner))
    other = await h.connectMcp(app, owner, await h.mintToken(owner, 'notes', 'Other Agent'))
  })
  after(async () => {
    await mcp.close()
    await other.close()
    await destroyCollab()
    await app.close()
    await sync.close()
    await admin.end()
    await closeDb()
  })
  beforeEach(async () => {
    page = (await h.makeDocPage(ws, owner.id, 'Log', [
      { type: 'heading', props: { level: 2 }, content: text('Worker 1') },
      { type: 'paragraph', content: [...text('kept text by '), { type: 'mention', props: { kind: 'user', id: owner.id, label: 'Olivia' } }] },
      { type: 'heading', props: { level: 2 }, content: text('Worker 2') },
      { type: 'paragraph', content: text('second part') },
    ] as never)).id
    const [row] = (await db.execute(sql`SELECT state, updated_at::text AS stamp FROM page_docs WHERE page_id = ${page}`)) as unknown as { state: Buffer; stamp: string }[]
    await scheduleDocIndex(page, row.state, true, row.stamp)
  })
  afterEach(async () => {
    release?.()
    release = null
    persistence.onLoadDocument = load
    await until('nothing is left in memory', async () => {
      const d = hocuspocus.documents.get(page)
      if (d && d.getConnectionsCount() === 0 && !hocuspocus.loadingDocuments.has(page)) await hocuspocus.unloadDocument(d)
      return !hocuspocus.documents.has(page)
    })
  })

  /** Someone opens the page; reading it into memory waits for `release`. Resolves while it waits, with the open. */
  const opening = async (): Promise<{ done: Promise<unknown> }> => {
    const gate = new Promise<Error | undefined>((r) => (release = r))
    persistence.onLoadDocument = async (data) => {
      persistence.onLoadDocument = load
      const err = await gate
      if (err) throw err
      return load.call(persistence, data)
    }
    const done = hocuspocus.createDocument(page, {}, 'socket', { isAuthenticated: true, readOnly: false, requiresAuthentication: true }).catch((e: unknown) => e)
    await until('the document is listed', () => hocuspocus.documents.has(page))
    return { done }
  }
  /** Runs `write` while the page is being opened, and lets the page open once `write` waits for it. */
  const whileOpening = async <T>(write: () => Promise<T>): Promise<T> => {
    await opening()
    const p = write()
    await Promise.race([p.catch(() => {}), sleep(700)])
    release!()
    return p
  }
  const stored = async () => {
    const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${page}`)) as unknown as { state: Buffer }[]
    return docFromStoredState(row.state).getXmlFragment('document').toString()
  }
  const versions = async () => {
    const rows = (await db.execute(sql`SELECT id, label FROM page_snapshots WHERE page_id = ${page} ORDER BY created_at, id`)) as unknown as { id: string; label: string }[]
    return Promise.all(rows.map(async (r) => ({ label: r.label, md: (await blocksToMarkdown((await snapshotBlocks(page, r.id)) ?? [], { assetMode: 'absolute', notation: 'agent' })).markdown })))
  }
  /** The version kept before a write has the text of the page. */
  const keptBefore = async (label: RegExp) => {
    const v = (await versions()).find((x) => label.test(x.label))
    assert.ok(v, 'a version was kept')
    assert.match(v.md, /kept text[\s\S]*second part/, `"${v.label}" has the page's text`)
  }
  const versionOf = async (section: string) => /v=(\w+)/.exec((await mcp.tool('read_page', { pageId: page, section })).text)![1]
  /** The whole body replaced, or a version brought back, by an agent (its tools) or a person (the web app's routes). */
  const WHO = ['an agent', 'a person'] as const
  type Who = (typeof WHO)[number]
  const wholeVersion = async () =>
    /^- version: (\w+)/m.exec((await mcp.tool('read_page', { pageId: page, full: true })).text)?.[1]
  const asPerson = async (url: string, payload: object) => {
    const r = await app.inject({ method: 'POST', url: `/api/pages/${page}/${url}`, headers: { cookie: owner.cookie }, payload })
    return { ok: r.statusCode === 200, text: r.body }
  }
  const asAgent = async (name: string, args: object) => {
    const r = await mcp.tool(name, { pageId: page, ...args })
    return { ok: !r.isError, text: r.text }
  }
  const replaceAll = (who: Who, markdown: string, baseVersion?: string) =>
    who === 'a person' ? asPerson('content', { mode: 'replace', markdown }) : asAgent('update_page', { mode: 'replace', markdown, baseVersion })
  const restore = (who: Who, id: string) => (who === 'a person' ? asPerson(`snapshots/${id}/restore`, {}) : asAgent('restore_version', { version: id }))
  const pull = () =>
    sync.app.inject({ method: 'POST', url: `/api/workspaces/${ws}/sync/read`, headers: { cookie: owner.cookie }, payload: { ids: [page] } }).then((r) => r.body)
  const BEFORE_EDIT = /^(Before AI edit|AI 편집 전)$/

  const readersSeeTheText = async () => {
    assert.match((await mcp.tool('read_page', { pageId: page, section: 'Worker 1' })).text, /kept text/)
    assert.match((await mcp.tool('read_page', { pageId: page, outline: true })).text, /worker-1/)
    assert.match((await mcp.tool('read_page', { pageId: page })).text, /kept text/)
    assert.match((await mcp.tool('read_pages', { pageIds: [page] })).text, /kept text/)
    assert.match((await instructionBody(page)).markdown, /kept text/)
    assert.match(await pull(), /kept text/, 'a folder in sync would be told that the page is empty')
    const check = (await app.inject({ url: `/api/pages/${page}/sync-check`, headers: { cookie: owner.cookie } })).json() as { sv: string }
    assert.ok(Y.decodeStateVector(Buffer.from(check.sv, 'base64')).size > 0, 'a device copy would take the server for one that lost its text')
  }

  it('readers get the stored text while it is read into memory, and the document once it is there', async () => {
    const { done } = await opening()
    assert.equal(liveDoc(page), null)
    assert.equal(liveDocState(page), null)
    await readersSeeTheText()
    release!()
    await done
    assert.equal(liveDoc(page), hocuspocus.documents.get(page))
    await readersSeeTheText()
  })

  it('after a read that failed: the stored text, and an error when that cannot be read either', async () => {
    const { done } = await opening()
    release!(new Error('injected: load failed'))
    await done
    await readersSeeTheText()

    await db.execute(sql`UPDATE page_docs SET state = '\\xdeadbeef'::bytea, state_vector = NULL, updated_at = now() WHERE page_id = ${page}`)
    for (const args of [{ section: 'Worker 1' }, { outline: true }, {}]) {
      const r = await mcp.tool('read_page', { pageId: page, ...args })
      assert.equal(r.isError, true, `${JSON.stringify(args)}: ${r.text}`)
    }
    // a write that cannot keep the version before it does not happen
    for (const who of WHO) assert.equal((await replaceAll(who, 'new', 'abcdef123456')).ok, false, who)
    const [row] = (await db.execute(sql`SELECT encode(state, 'hex') AS s, (SELECT count(*)::int FROM page_snapshots WHERE page_id = ${page}) AS n FROM page_docs WHERE page_id = ${page}`)) as unknown as { s: string; n: number }[]
    assert.deepEqual(row, { s: 'deadbeef', n: 0 })
  })

  it('a version that cannot be stored stops the write that needs it', async () => {
    await db.execute(sql.raw(`CREATE OR REPLACE FUNCTION doc_loading_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected: no version'; END $$`))
    const [snap] = (await db.execute(sql`INSERT INTO page_snapshots (page_id, state, label, state_format) SELECT page_id, state, 'Manual', state_format FROM page_docs WHERE page_id = ${page} RETURNING id`)) as unknown as { id: string }[]
    await db.execute(sql.raw(`CREATE TRIGGER doc_loading_refuse BEFORE INSERT ON page_snapshots FOR EACH ROW WHEN (NEW.page_id = '${page}') EXECUTE FUNCTION doc_loading_refuse()`))
    try {
      const old = await stored()
      const v = await wholeVersion()
      for (const who of WHO) {
        for (const w of [await replaceAll(who, 'new', v), await restore(who, snap.id)]) {
          assert.equal(w.ok, false, who)
          assert.doesNotMatch(w.text, /baseVersion|NOT_FOUND|validation/, 'it failed at the version to keep, not at what was sent')
        }
      }
      assert.equal(await stored(), old)
    } finally {
      await db.execute(sql.raw('DROP TRIGGER doc_loading_refuse ON page_snapshots; DROP FUNCTION doc_loading_refuse()'))
    }
  })

  it('a page that really is empty reads as empty', async () => {
    page = (await h.makeDocPage(ws, owner.id, 'Empty', [])).id
    const { done } = await opening()
    const one = await mcp.tool('read_page', { pageId: page, outline: true })
    assert.equal(one.isError, false, one.text)
    release!()
    await done
    assert.equal((await mcp.tool('read_page', { pageId: page, outline: true })).text, one.text)
  })

  it('an agent replaces a section: the version before it has the text, a mention stays a mention', async () => {
    const v = await versionOf('Worker 1')
    const r = await whileOpening(() =>
      mcp.tool('patch_section', { pageId: page, section: 'Worker 1', mode: 'replace', baseVersion: v, markdown: `new text by @[Olivia](user:${owner.id})` }),
    )
    assert.equal(r.isError, false, r.text)
    await keptBefore(BEFORE_EDIT)
    await until('stored', async () => /new text/.test(await stored()))
    assert.match(await stored(), /<mention/)
  })

  it('an agent replaces two sections in one call: the same', async () => {
    const [a, b] = [await versionOf('Worker 1'), await versionOf('Worker 2')]
    const r = await whileOpening(() =>
      mcp.tool('patch_sections', { pageId: page, edits: [{ section: 'Worker 1', mode: 'replace', baseVersion: a, markdown: 'one' }, { section: 'Worker 2', mode: 'replace', baseVersion: b, markdown: 'two' }] }),
    )
    assert.equal(r.isError, false, r.text)
    await keptBefore(BEFORE_EDIT)
  })

  for (const who of WHO) {
    it(`${who} replaces the whole body: the same`, async () => {
      const v = await wholeVersion()
      const markdown = `## Worker 1\n\nkept text by @[Olivia](user:${owner.id})\n\n## Worker 2\n\nsecond part\n\nmore`
      const w = await whileOpening(() => replaceAll(who, markdown, v))
      assert.equal(w.ok, true, w.text)
      await keptBefore(BEFORE_EDIT)
      assert.match(await stored(), /<mention/)
    })

    it(`${who} restores a version: the page as it was is kept`, async () => {
      const old = await h.makeDocPage(ws, owner.id, 'Old', [{ type: 'paragraph', content: text('an old version') }] as never)
      const [snap] = (await db.execute(sql`INSERT INTO page_snapshots (page_id, state, label, state_format) SELECT ${page}, state, 'Manual', state_format FROM page_docs WHERE page_id = ${old.id} RETURNING id`)) as unknown as { id: string }[]
      const r = await whileOpening(() => restore(who, snap.id))
      assert.equal(r.ok, true, r.text)
      await keptBefore(/^(Before restore|복원 전)$/)
      assert.match(await stored(), /an old version/)
    })
  }

  it('a section another agent has claimed is not written; a suggestion for it is made', async () => {
    assert.match((await other.tool('claim_section', { pageId: page, section: 'Worker 1' })).text, /^Claimed/)
    const v = await versionOf('Worker 1')
    const add = (p: object) => whileOpening(() => mcp.tool('patch_section', { pageId: page, section: 'Worker 1', mode: 'append', markdown: 'not mine', ...p }))
    const closed = () => until('closed', async () => {
      const d = hocuspocus.documents.get(page)
      if (d && d.getConnectionsCount() === 0 && !hocuspocus.loadingDocuments.has(page)) await hocuspocus.unloadDocument(d)
      return !hocuspocus.documents.has(page)
    })
    for (const p of [{}, { mode: 'replace', baseVersion: v }]) {
      assert.match((await add(p)).text, /claimed by/)
      await closed()
      assert.doesNotMatch(await stored(), /not mine/)
    }
    const suggested = await add({ suggest: true })
    assert.doesNotMatch(suggested.text, /SECTION_NOT_FOUND/)
    const [n] = (await db.execute(sql`SELECT count(*)::int AS n FROM section_suggestions WHERE page_id = ${page}`)) as unknown as { n: number }[]
    assert.equal(n.n, 1, suggested.text)
  })

  it('a page closed and opened again while its last edit is being stored: that edit is never missing', async () => {
    const come = async () => {
      const d = await hocuspocus.createDocument(page, {}, 'socket', { isAuthenticated: true, readOnly: false, requiresAuthentication: true })
      d.addDirectConnection()
      return d
    }
    /** What Hocuspocus does when a socket closes. */
    const leave = (d: Awaited<ReturnType<typeof come>>) => {
      d.removeDirectConnection()
      if (d.getConnectionsCount() > 0) return
      const store = `onStoreDocument-${d.name}`
      if (hocuspocus.debouncer.isDebounced(store)) hocuspocus.debouncer.executeNow(store)
      else void hocuspocus.unloadDocument(d)
    }
    const first = await come()
    first.transact(
      () => {
        let el: unknown = first.getXmlFragment('document')
        while (!(el instanceof Y.XmlText)) el = (el as { get: (i: number) => unknown }).get(0)
        el.insert(0, 'LAST ')
      },
      { context: {}, socketId: 'socket' },
    )
    let locked!: () => void
    let unlock!: () => void
    const isLocked = new Promise<void>((r) => (locked = r))
    const done = new Promise<void>((r) => (unlock = r))
    const lock = admin.begin(async (tx) => {
      await tx`LOCK TABLE page_docs IN EXCLUSIVE MODE` // reads go on, stores wait
      locked()
      await done
    })
    await isLocked
    leave(first)
    await sleep(100)
    assert.match(await pull(), /LAST Worker 1/, 'closed, its store waits')
    assert.equal(await come(), first, 'opened again: the same document, not one read from the old row')
    leave(first)
    assert.match(await pull(), /LAST Worker 1/, 'closed again')
    unlock()
    await lock
    await until('unloaded', () => !hocuspocus.documents.has(page))
    // the next load starts only now, after the store: the stored text is the newest
    const opened = await opening()
    assert.match(await pull(), /LAST Worker 1/, 'while it is read into memory again')
    release!()
    await opened.done
    assert.match(await pull(), /LAST Worker 1/, 'and after')
  })

  for (const [what, edit, edited] of [
    ['a line', (s: string) => s.replace('first line', 'first line, edited in the folder'), /edited in the folder[\s\S]*kept text/],
    ['its properties', (s: string) => s.replace(/^---\n/, '---\ntopic: from the folder\n'), /kept text/],
  ] as const)
    it(`a note edited on both sides (in the folder: ${what}) does not lose its text to a folder in sync`, async () => {
      const [vault, home] = [await mkdtemp(path.join(tmpdir(), 'inkling-load-v-')), await mkdtemp(path.join(tmpdir(), 'inkling-load-h-'))]
      try {
        const mine = await h.makeWorkspace(owner)
        const lines = ['first line', 'kept text', 'third line', 'last line']
        page = (await h.makeDocPage(mine.id, owner.id, 'Note', lines.map((l) => ({ type: 'paragraph', content: text(l) })) as never)).id
        const run = () => kit.runSync(sync, vault, { workspaceId: mine.id, auth: owner.cookie, home })
        const file = path.join(vault, 'Note.md')
        const one = await run()
        assert.equal(one.code, 0, one.out)
        const synced = await readFile(file, 'utf8')
        assert.match(synced, /kept text/)
        assert.notEqual(edit(synced), synced)
        await writeFile(file, edit(synced))
        await db.execute(sql`UPDATE pages SET properties = '[{"key":"status","value":"done"}]'::jsonb, updated_at = now() WHERE id = ${page}`)
        // the page is being opened while the folder syncs; the folder's second write lets it open
        await opening()
        sync.seen.length = 0
        const go = setInterval(() => sync.seen.filter((r) => r.method === 'PUT').length >= 2 && release?.(), 5)
        const giveUp = setTimeout(() => release?.(), 8_000)
        const two = await run()
        clearInterval(go)
        clearTimeout(giveUp)
        release?.()
        const three = await run()
        await until('unloaded, so stored', () => !hocuspocus.documents.has(page) || hocuspocus.unloadDocument(hocuspocus.documents.get(page)!).then(() => false))
        const [note, body] = [await readFile(file, 'utf8'), await stored()]
        const log = `${two.out}\n---\n${three.out}\n--- the file\n${note}\n--- the page\n${body}`
        assert.match(body, edited, log)
        assert.match(note, edited, log)
      } finally {
        await rm(vault, { recursive: true, force: true })
        await rm(home, { recursive: true, force: true })
      }
    })
})
