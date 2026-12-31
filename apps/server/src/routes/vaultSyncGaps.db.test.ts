// Gaps of the vault sync (docs/adr/2850–2853): what two readers with different views share, two writers
// of the same note, read-only tokens, images in tables, and vault files whose page this connection can
// no longer see. Real CLI (spawned through tsx) in temporary folders with made-up notes.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-vgaps-${process.pid}`

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] vault sync gaps', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const kit = await import('./vaultSyncTestKit')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, eq, inArray, isNull } = await import('drizzle-orm')
  const collab = await import('../collab')
  const { reindexPageLinks } = await import('../md/linkIndex')
  const { currentBlocks } = await import('../context/sectionSource')

  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Runs once, after the server answered a request that matches and before the CLI sees the answer. */
  let onAnswer: { match: (method: string, url: string) => boolean; run: () => Promise<void> } | null = null
  const s = await kit.buildSyncApp({
    extra: async (api) => {
      api.addHook('onSend', async (req, _reply, payload) => {
        const f = onAnswer
        if (f && f.match(req.method, req.url.split('?')[0])) {
          onAnswer = null
          await f.run()
        }
        return payload
      })
    },
  })
  type U = Awaited<ReturnType<typeof h.makeUser>>
  let O: U // owner
  let M: U // member
  let home: string
  const scratch: string[] = []

  before(async () => {
    O = await h.makeUser('Owner')
    M = await h.makeUser('Member')
    home = await mkdtemp(path.join(tmpdir(), 'inkling-vgaps-home-'))
    await mkdir(path.join(process.env.DATA_DIR!, 'uploads'), { recursive: true })
    scratch.push(home)
  })
  after(async () => {
    await collab.destroyCollab()
    await s.close()
    await closeDb()
    for (const d of scratch) await rm(d, { recursive: true, force: true })
  })

  const text = (t: string) => ({ type: 'text', text: t, styles: {} })
  const para = (...content: unknown[]) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? text(c) : c)) })
  const link = (ws: string, id: string, shown: string) => ({ type: 'link', href: `/w/${ws}/p/${id}`, content: [text(shown)] })
  const as = (u: U, method: Method, url: string, payload?: unknown) =>
    s.app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  const bearer = (secret: string, method: Method, url: string, payload?: unknown) =>
    s.app.inject({ method, url: `/api${url}`, headers: { authorization: `Bearer ${secret}` }, ...(payload !== undefined ? { payload: payload as object } : {}) })
  async function makePat(u: U, opts: Record<string, unknown>): Promise<string> {
    const r = await as(u, 'POST', '/tokens', { name: 'sync test', expiresInDays: 30, access: 'write', range: { kind: 'all' }, ...opts })
    assert.equal(r.statusCode, 201, r.body)
    return (r.json() as { secret: string }).secret
  }
  async function page(ws: string, u: U, title: string, blocks: unknown[], extra: Record<string, unknown> = {}): Promise<string> {
    const p = await h.makeDocPage(ws, u.id, title, blocks as never, extra as never)
    await reindexPageLinks(p.id, blocks as never)
    return p.id
  }
  interface Read {
    revision: string
    contentHash: string
    markdown: string
  }
  async function readAs(u: U, ws: string, id: string): Promise<Read> {
    const r = await as(u, 'POST', `/workspaces/${ws}/sync/read`, { ids: [id] })
    assert.equal(r.statusCode, 200, r.body)
    return r.json().pages[0]
  }
  async function feedAs(u: U, ws: string, id: string, since?: string): Promise<{ revision: string | null; contentHash: string | null }> {
    const r = await as(u, 'GET', `/workspaces/${ws}/sync/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`)
    assert.equal(r.statusCode, 200, r.body)
    return (r.json().pages as { id: string; revision: string | null; contentHash: string | null }[]).find((p) => p.id === id)!
  }
  const live = (ws: string) =>
    db
      .select({ id: schema.pages.id, title: schema.pages.title, parentId: schema.pages.parentId, kind: schema.pages.kind })
      .from(schema.pages)
      .where(and(eq(schema.pages.workspaceId, ws), isNull(schema.pages.deletedAt)))
  const titles = async (ws: string) => (await live(ws)).map((p) => p.title).sort()
  const idOf = async (ws: string, title: string) => {
    const l = (await live(ws)).filter((p) => p.title === title)
    assert.equal(l.length, 1, `one live page "${title}" (${l.length})`)
    return l[0].id
  }
  async function newVault(): Promise<string> {
    const v = await mkdtemp(path.join(tmpdir(), 'inkling-vgaps-vault-'))
    scratch.push(v)
    return v
  }
  const sync = (vault: string, ws: string, auth: string, args: string[] = []) => kit.runSync(s, vault, { workspaceId: ws, auth, home, args })
  async function syncOk(vault: string, ws: string, auth: string, args: string[] = []): Promise<string> {
    const r = await sync(vault, ws, auth, args)
    assert.equal(r.code, 0, r.out)
    return r.out
  }
  /** vault files (posix, sorted); `.inkling/trash` only with `trash` */
  async function files(vault: string, dir = ''): Promise<string[]> {
    const out: string[] = []
    for (const e of await readdir(path.join(vault, dir), { withFileTypes: true }).catch(() => [])) {
      if (!dir && e.name === '.inkling') continue
      const rel = dir ? `${dir}/${e.name}` : e.name
      if (e.isDirectory()) out.push(...(await files(vault, rel)))
      else out.push(rel)
    }
    return out.sort()
  }
  const read = (vault: string, rel: string) => readFile(path.join(vault, ...rel.split('/')), 'utf8')
  async function put(vault: string, rel: string, body: string) {
    await mkdir(path.dirname(path.join(vault, ...rel.split('/'))), { recursive: true })
    await writeFile(path.join(vault, ...rel.split('/')), body)
  }
  async function edit(vault: string, rel: string, from: string, to: string) {
    const t = await read(vault, rel)
    assert.ok(t.includes(from), `${rel} contains ${from}: ${t}`)
    await writeFile(path.join(vault, ...rel.split('/')), t.replace(from, to))
  }
  const exists = async (vault: string, rel: string) => !!(await stat(path.join(vault, ...rel.split('/'))).catch(() => null))

  // -------------------------------------------------------------------------
  // two readers who see different pages (C-L11, docs/adr/2850-*)
  // -------------------------------------------------------------------------

  it('a shared page that links to a private one: the other reader learns neither its title nor that it was renamed or trashed', async () => {
    const ws = (await h.makeWorkspace(O, [M])).id
    const priv = await page(ws, O, 'Merger with Acme', [para('x')], { scope: 'private' })
    const shared = await page(ws, O, 'Agenda', [para('see ', link(ws, priv, 'the plan'), ' first')])
    const mine = await readAs(M, ws, shared)
    assert.match(mine.markdown, /\[\[the plan\]\]/)
    assert.doesNotMatch(mine.markdown, /Acme/)
    // the owner reads the same page: another text, so another hash
    const theirs = await readAs(O, ws, shared)
    assert.match(theirs.markdown, /\[\[Merger with Acme\|the plan\]\]/)
    assert.notEqual(theirs.contentHash, mine.contentHash)
    assert.notEqual(theirs.revision, mine.revision, 'the reader who sees the title has another revision')
    const feed = await feedAs(M, ws, shared)
    assert.equal(feed.revision, mine.revision)
    assert.ok(feed.contentHash === null || feed.contentHash === mine.contentHash, 'never the hash of a text this reader may not see')
    // renamed, then trashed: nothing about the shared page changed for the member
    const since = new Date(Date.now() - 1000).toISOString()
    await db.update(schema.pages).set({ title: 'Merger with Globex', updatedAt: new Date() }).where(eq(schema.pages.id, priv))
    assert.equal((await feedAs(M, ws, shared)).revision, mine.revision)
    assert.notEqual((await feedAs(O, ws, shared)).revision, theirs.revision, 'the owner sees the rename')
    await db.update(schema.pages).set({ updatedAt: new Date(Date.now() - 60_000) }).where(eq(schema.pages.id, shared))
    await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, priv))
    assert.equal((await feedAs(M, ws, shared, since)).revision, null, 'unchanged since the cursor, for the member')
  })

  it("one reader's stored hash is not taken for another reader's: a changed page is not called unchanged", async () => {
    const ws = (await h.makeWorkspace(O, [M])).id
    const open = await page(ws, O, 'Budget', [para('open')])
    const priv = await page(ws, O, 'Budget', [para('private')], { scope: 'private' })
    const before_ = [para('numbers: ', link(ws, open, 'sheet'))]
    const shared = await page(ws, O, 'Report', before_)
    const old = await readAs(M, ws, shared)
    assert.match(old.markdown, /\[\[Budget\|sheet\]\]/)
    // the owner points the link at the private page of the same name
    const { blocksToStateBuffer } = await import('../md/convert')
    const next = [para('numbers: ', link(ws, priv, 'sheet'))]
    await db.update(schema.pageDocs).set({ state: blocksToStateBuffer(next as never) }).where(eq(schema.pageDocs.pageId, shared))
    await reindexPageLinks(shared, next as never)
    const owners = await readAs(O, ws, shared) // fills the stored hash
    assert.equal(owners.contentHash, old.contentHash, 'the owner now reads what the member read before')
    const feed = await feedAs(M, ws, shared)
    assert.notEqual(feed.contentHash, old.contentHash, 'the member must fetch it: their text changed')
    assert.match((await readAs(M, ws, shared)).markdown, /\[\[sheet\]\]/)
  })

  // -------------------------------------------------------------------------
  // two writers (A-M6, docs/adr/2851-*)
  // -------------------------------------------------------------------------

  it('two notes that change different properties at the same moment: neither change is dropped without a word', async () => {
    const ws = (await h.makeWorkspace(O, [M])).id
    for (let i = 0; i < 8; i++) {
      const id = await page(ws, O, `Race ${i}`, [para('body')])
      const cur = await readAs(O, ws, id)
      const note = (line: string) => cur.markdown.replace(`inkling-id: ${id}\n`, `inkling-id: ${id}\n${line}\n`)
      const [a, b] = await Promise.all([
        as(O, 'PUT', `/pages/${id}/sync/md`, { markdown: note('owner: one'), expectedRevision: cur.revision }),
        as(M, 'PUT', `/pages/${id}/sync/md`, { markdown: note('status: two'), expectedRevision: cur.revision }),
      ])
      const end = (await readAs(O, ws, id)).markdown
      for (const [r, line] of [[a, 'owner: one'], [b, 'status: two']] as const) {
        assert.ok(r.statusCode === 200 || r.statusCode === 412, r.body)
        if (r.statusCode === 200) assert.ok(end.includes(line), `round ${i}: answered 200, but "${line}" is gone:\n${end}`)
        else assert.ok(r.json().current.revision, 'a refusal carries the current version to merge with')
      }
      assert.ok(a.statusCode === 200 || b.statusCode === 200, 'one of them goes through')
    }
  })

  it('a property changed in the app while a note is being written is kept', async () => {
    const ws = (await h.makeWorkspace(O)).id
    for (let i = 0; i < 8; i++) {
      const id = await page(ws, O, `App race ${i}`, [para('body')])
      const cur = await readAs(O, ws, id)
      const [w] = await Promise.all([
        as(O, 'PUT', `/pages/${id}/sync/md`, { markdown: `${cur.markdown}\nmore\n`, expectedRevision: cur.revision }),
        (async () => {
          await new Promise((r) => setTimeout(r, i * 3))
          await db.update(schema.pages).set({ properties: [{ id: 'p1', name: 'stage', type: 'text', value: 'review' }] }).where(eq(schema.pages.id, id))
        })(),
      ])
      assert.ok(w.statusCode === 200 || w.statusCode === 412, w.body)
      assert.match((await readAs(O, ws, id)).markdown, /stage: review/, `round ${i} (${w.statusCode})`)
    }
    // and with nobody else writing, the same write goes through
    const id = await idOf(ws, 'App race 0')
    const cur = await readAs(O, ws, id)
    const quiet = await as(O, 'PUT', `/pages/${id}/sync/md`, { markdown: cur.markdown.replace('review', 'done'), expectedRevision: cur.revision })
    assert.equal(quiet.statusCode, 200, quiet.body)
    assert.match(quiet.json().markdown, /stage: done/)
  })

  // -------------------------------------------------------------------------
  // read-only tokens (VSYNC-1)
  // -------------------------------------------------------------------------

  it('a read-only token keeps a vault up to date and changes nothing on the server', async () => {
    const ws = (await h.makeWorkspace(O)).id
    const folder = (await as(O, 'POST', `/workspaces/${ws}/sync/pages`, { parentId: null, title: 'Dir', kind: 'folder' })).json().page.id as string
    await page(ws, O, 'One', [para('one body')])
    const two = await page(ws, O, 'Two', [para('two body')], { parentId: folder })
    const token = await makePat(O, { access: 'read' })
    const vault = await newVault()
    await syncOk(vault, ws, token)
    assert.deepEqual(await files(vault), ['Dir/Two.md', 'One.md'])
    const cur = await readAs(O, ws, two)
    assert.equal((await as(O, 'PUT', `/pages/${two}/sync/md`, { markdown: cur.markdown.replace('two body', 'two body, newer'), expectedRevision: cur.revision })).statusCode, 200)
    // an edit, a new note, a moved directory and a deleted note in the vault: all refused, none lost
    await edit(vault, 'One.md', 'one body', 'one body, mine')
    await put(vault, 'Mine/New.md', 'only here\n')
    const before_ = await titles(ws)
    const out = await syncOk(vault, ws, token)
    assert.match(out, /refused by the server/)
    assert.match(await read(vault, 'Dir/Two.md'), /two body, newer/)
    assert.match(await read(vault, 'One.md'), /one body, mine/)
    assert.equal(await read(vault, 'Mine/New.md'), 'only here\n')
    assert.deepEqual(await titles(ws), before_)
    const { rename } = await import('node:fs/promises')
    await mkdir(path.join(vault, 'Outer'))
    await rename(path.join(vault, 'Dir'), path.join(vault, 'Outer', 'Dir'))
    await rm(path.join(vault, 'One.md'))
    await syncOk(vault, ws, token)
    assert.ok((await files(vault)).some((f) => f.endsWith('Two.md')))
    assert.deepEqual(await titles(ws), before_)
    // still no way to write
    assert.equal((await bearer(token, 'PUT', `/pages/${two}/sync/md`, { markdown: 'x', expectedRevision: 'x' })).statusCode, 403)
  })

  // -------------------------------------------------------------------------
  // images in tables (VSYNC-3, docs/adr/2852-*)
  // -------------------------------------------------------------------------

  it('an image in a table cell survives the upload, in the page and in the note', async () => {
    const ws = (await h.makeWorkspace(O)).id
    const vault = await newVault()
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
    await writeFile(path.join(vault, 'pic.png'), png)
    await put(
      vault,
      'Table.md',
      ['intro', '', '| name | shot |', '| --- | --- |', '| first | ![front view](pic.png) |', '| second | before ![](https://example.com/a.png) after |', '| third | [plain link](https://example.com/b.png) |', '', 'end', ''].join('\n'),
    )
    await syncOk(vault, ws, O.cookie)
    const check = async (when: string) => {
      const t = await read(vault, 'Table.md')
      assert.match(t, /\|\s*first\s*\|\s*!\[front view\]\(assets\/[0-9a-f-]{36}\.png\)\s*\|/, `${when}: ${t}`)
      assert.match(t, /before !\[[^\]]*\]\(https:\/\/example\.com\/a\.png\) after/, `${when}: ${t}`)
      assert.match(t, /(?<!!)\[plain link\]\(https:\/\/example\.com\/b\.png\)/, `${when}: ${t}`)
    }
    await check('first upload')
    const id = await idOf(ws, 'Table')
    // in the page the cell holds the picture itself (docs/adr/2953-*), and no link stands in for it
    const cells = JSON.stringify(await currentBlocks(id))
    assert.match(cells, /"type":"inlineImage","props":\{[^}]*"url":"\/files\/[0-9a-f-]{36}"/, cells)
    assert.doesNotMatch(cells, /inkling-image/)
    await edit(vault, 'Table.md', 'end', 'end, edited')
    await syncOk(vault, ws, O.cookie)
    await check('after another edit')
    assert.match(await syncOk(vault, ws, O.cookie), /nothing to do/)
  })

  // -------------------------------------------------------------------------
  // the vault keeps what this connection no longer sees (docs/adr/2853-*)
  // -------------------------------------------------------------------------

  async function threeNotes() {
    const ws = (await h.makeWorkspace(O, [M])).id
    const root = await page(ws, O, 'Root', [para('root body')])
    const inside = await page(ws, O, 'Inside', [para('inside body')], { parentId: root })
    const outside = await page(ws, O, 'Outside', [para('outside body'), para('middle'), para('last')])
    const edited = await page(ws, O, 'Edited', [para('edited body')])
    return { ws, root, inside, outside, edited }
  }

  it('a token whose range became smaller: notes outside it stay where they are and are not made again', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, await makePat(O, {}))
    const all = ['Edited.md', 'Outside.md', 'Root.md', 'Root/Inside.md']
    assert.deepEqual(await files(vault), all)
    await edit(vault, 'Edited.md', 'edited body', 'edited body, in the vault')
    const narrow = await makePat(O, { range: { kind: 'subtree', pageId: t.root } })
    const before_ = await titles(t.ws)
    for (let run = 0; run < 2; run++) {
      const out = await syncOk(vault, t.ws, narrow)
      assert.deepEqual(await files(vault), all, out)
      assert.match(await read(vault, 'Edited.md'), /in the vault/)
      assert.match(out, /Outside\.md/, 'the run names the note it left alone')
      assert.deepEqual(await titles(t.ws), before_)
    }
    // back with the wide token: the edit made meanwhile arrives, nothing is doubled
    await syncOk(vault, t.ws, await makePat(O, {}))
    assert.match((await readAs(O, t.ws, t.edited)).markdown, /in the vault/)
    assert.deepEqual(await titles(t.ws), before_)
    assert.deepEqual(await files(vault), all)
  })

  it('a page that became private to someone else: the note stays; a page put in the trash still takes its note along', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, M.cookie)
    await db.update(schema.pages).set({ scope: 'private', updatedAt: new Date() }).where(eq(schema.pages.id, t.outside))
    await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, t.inside))
    const out = await syncOk(vault, t.ws, M.cookie)
    assert.deepEqual(await files(vault), ['Edited.md', 'Outside.md', 'Root.md'], out)
    // changed while out of sight: fetched when it can be seen again, though older than the cursor
    const cur = await readAs(O, t.ws, t.outside)
    assert.equal((await as(O, 'PUT', `/pages/${t.outside}/sync/md`, { markdown: cur.markdown.replace('outside body', 'outside body, newer'), expectedRevision: cur.revision })).statusCode, 200)
    await db.update(schema.pages).set({ updatedAt: new Date(Date.now() - 3_600_000) }).where(eq(schema.pages.id, t.outside))
    await syncOk(vault, t.ws, M.cookie)
    assert.doesNotMatch(await read(vault, 'Outside.md'), /newer/)
    await db.update(schema.pages).set({ scope: 'shared' }).where(eq(schema.pages.id, t.outside))
    await syncOk(vault, t.ws, M.cookie)
    assert.match(await read(vault, 'Outside.md'), /newer/)
  })

  it('a note deleted in the vault while its page is out of sight deletes nothing on the server', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, M.cookie)
    await db.update(schema.pages).set({ scope: 'private' }).where(eq(schema.pages.id, t.outside))
    await syncOk(vault, t.ws, M.cookie)
    await rm(path.join(vault, 'Outside.md'))
    await syncOk(vault, t.ws, M.cookie)
    await db.update(schema.pages).set({ scope: 'shared' }).where(eq(schema.pages.id, t.outside))
    await syncOk(vault, t.ws, M.cookie)
    assert.ok((await titles(t.ws)).includes('Outside'))
    assert.ok(await exists(vault, 'Outside.md'))
  })

  it('beside a note whose page is out of sight nothing new is made; without its inkling-id line the note is synced as a new page', async () => {
    const ws = (await h.makeWorkspace(O, [M])).id
    const folder = (await as(O, 'POST', `/workspaces/${ws}/sync/pages`, { parentId: null, title: 'Dir', kind: 'folder' })).json().page.id as string
    const a = await page(ws, O, 'A', [para('a body')], { parentId: folder })
    const vault = await newVault()
    await syncOk(vault, ws, M.cookie)
    await db.update(schema.pages).set({ scope: 'private' }).where(eq(schema.pages.id, folder))
    await db.update(schema.pages).set({ scope: 'private' }).where(eq(schema.pages.id, a))
    await put(vault, 'Dir/New.md', 'new here\n')
    await put(vault, 'Dir/A/Sub.md', 'new below\n')
    const out = await syncOk(vault, ws, M.cookie)
    assert.match(out, /skip\s+Dir\/New\.md/)
    assert.deepEqual(await titles(ws), ['A', 'Dir'], out)
    assert.deepEqual(await files(vault), ['Dir/A.md', 'Dir/A/Sub.md', 'Dir/New.md'])
    await rm(path.join(vault, 'Dir', 'A'), { recursive: true })
    await writeFile(path.join(vault, 'Dir', 'A.md'), 'a body, mine now\n')
    await syncOk(vault, ws, M.cookie)
    assert.deepEqual(await titles(ws), ['A', 'A', 'Dir', 'Dir', 'New'])
    assert.match(await read(vault, 'Dir/A.md'), /mine now/)
    assert.match((await readAs(O, ws, a)).markdown, /a body\n/, 'the hidden page is as it was')
    assert.match(await syncOk(vault, ws, M.cookie), /nothing to do/)
  })

  it('a token for a page below a folder keeps the notes in the directory they had', async () => {
    const ws = (await h.makeWorkspace(O)).id
    const folder = (await as(O, 'POST', `/workspaces/${ws}/sync/pages`, { parentId: null, title: 'Dir', kind: 'folder' })).json().page.id as string
    const top = await page(ws, O, 'Top', [para('top body')], { parentId: folder })
    await page(ws, O, 'Below', [para('below body')], { parentId: top })
    await page(ws, O, 'Next', [para('next body')], { parentId: folder })
    const vault = await newVault()
    await syncOk(vault, ws, O.cookie)
    const all = ['Dir/Next.md', 'Dir/Top.md', 'Dir/Top/Below.md']
    assert.deepEqual(await files(vault), all)
    const narrow = await makePat(O, { range: { kind: 'subtree', pageId: top } })
    await edit(vault, 'Dir/Top/Below.md', 'below body', 'below body, edited')
    await put(vault, 'Dir/Top/Added.md', 'added\n')
    for (let i = 0; i < 2; i++) await syncOk(vault, ws, narrow)
    assert.deepEqual(await files(vault), [...all, 'Dir/Top/Added.md'].sort())
    assert.deepEqual(await titles(ws), ['Added', 'Below', 'Dir', 'Next', 'Top'])
    // trashed inside the range: the note goes along; outside it: this login is not told, the note stays
    await db.update(schema.pages).set({ deletedAt: new Date() }).where(and(eq(schema.pages.workspaceId, ws), inArray(schema.pages.title, ['Below', 'Next'])))
    await syncOk(vault, ws, narrow)
    assert.deepEqual(await files(vault), ['Dir/Next.md', 'Dir/Top.md', 'Dir/Top/Added.md'])
  })

  it('a copied note with links becomes one page of its own, once', async () => {
    const ws = (await h.makeWorkspace(O)).id
    await page(ws, O, 'Target', [para('t')])
    const vault = await newVault()
    await put(vault, 'Note.md', 'see [[Target]]\n')
    await syncOk(vault, ws, O.cookie)
    await put(vault, 'Note copy.md', (await read(vault, 'Note.md')).replace('see', 'see also'))
    await syncOk(vault, ws, O.cookie)
    const id = await idOf(ws, 'Note copy')
    await syncOk(vault, ws, O.cookie)
    assert.equal(await idOf(ws, 'Note copy'), id)
    assert.match(await syncOk(vault, ws, O.cookie), /nothing to do/)
    assert.match(await read(vault, 'Note copy.md'), new RegExp(`inkling-id: ${id}`))
  })

  it('a vault pointed at another server address changes nothing until the move is confirmed', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, O.cookie)
    const other = await kit.buildSyncApp()
    try {
      await edit(vault, 'Edited.md', 'edited body', 'edited body, in the vault')
      const kept = await Promise.all((await files(vault)).map((f) => read(vault, f)))
      const r = await kit.runSync(other, vault, { workspaceId: t.ws, auth: O.cookie, home })
      assert.notEqual(r.code, 0, r.out)
      assert.ok(r.out.includes(s.url) && r.out.includes(other.url) && r.out.includes('--server-moved'), r.out)
      assert.deepEqual(await Promise.all((await files(vault)).map((f) => read(vault, f))), kept)
      assert.doesNotMatch((await readAs(O, t.ws, t.edited)).markdown, /in the vault/)
      const moved = await kit.runSync(other, vault, { workspaceId: t.ws, auth: O.cookie, home, args: ['--server-moved'] })
      assert.equal(moved.code, 0, moved.out)
      assert.match((await readAs(O, t.ws, t.edited)).markdown, /in the vault/)
      const again = await kit.runSync(other, vault, { workspaceId: t.ws, auth: O.cookie, home })
      assert.equal(again.code, 0, again.out)
    } finally {
      await other.close()
    }
  })

  // -------------------------------------------------------------------------
  // files that change while a run is going (docs/adr/2853-*)
  // -------------------------------------------------------------------------

  it('a note edited while a run is fetching its page is not written over', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, O.cookie)
    const cur = await readAs(O, t.ws, t.outside)
    assert.equal((await as(O, 'PUT', `/pages/${t.outside}/sync/md`, { markdown: cur.markdown.replace('last', 'last\n\nfrom the server'), expectedRevision: cur.revision })).statusCode, 200)
    onAnswer = {
      match: (m, u) => m === 'POST' && u.endsWith('/sync/read'),
      run: () => edit(vault, 'Outside.md', 'outside body', 'outside body, typed during the run'),
    }
    const out = await syncOk(vault, t.ws, O.cookie)
    assert.equal(onAnswer, null, 'the edit was made during the run')
    assert.match(await read(vault, 'Outside.md'), /typed during the run/, out)
    await syncOk(vault, t.ws, O.cookie)
    const end = (await readAs(O, t.ws, t.outside)).markdown
    assert.match(end, /typed during the run/)
    assert.match(end, /from the server/)
  })

  it('a note edited while a run decides to move it to the trash stays', async () => {
    const t = await threeNotes()
    const vault = await newVault()
    await syncOk(vault, t.ws, O.cookie)
    await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, t.outside))
    const p = await page(t.ws, O, 'Another', [para('makes the run read')])
    assert.ok(p)
    onAnswer = {
      match: (m, u) => m === 'POST' && u.endsWith('/sync/read'),
      run: () => edit(vault, 'Outside.md', 'outside body', 'outside body, typed during the run'),
    }
    await syncOk(vault, t.ws, O.cookie)
    assert.equal(onAnswer, null)
    assert.match(await read(vault, 'Outside.md'), /typed during the run/)
    await syncOk(vault, t.ws, O.cookie)
    assert.match((await readAs(O, t.ws, await idOf(t.ws, 'Outside'))).markdown, /typed during the run/)
  })

  it('two notes of the same name deleted on the same day both stay in .inkling/trash', async () => {
    const ws = (await h.makeWorkspace(O)).id
    const vault = await newVault()
    for (const body of ['first text', 'second text']) {
      const id = await page(ws, O, 'Same', [para(body)])
      await syncOk(vault, ws, O.cookie)
      await db.update(schema.pages).set({ deletedAt: new Date() }).where(eq(schema.pages.id, id))
      await syncOk(vault, ws, O.cookie)
      assert.deepEqual(await files(vault), [])
    }
    const kept = await Promise.all((await files(vault, '.inkling/trash')).map((f) => read(vault, f)))
    assert.equal(kept.length, 2)
    assert.ok(kept.some((k) => k.includes('first text')) && kept.some((k) => k.includes('second text')))
  })

  it('a new page whose name differs from a local note only in letter case gets a file of its own', async () => {
    const ws = (await h.makeWorkspace(O)).id
    const vault = await newVault()
    await syncOk(vault, ws, O.cookie)
    await page(ws, O, 'Todo', [para('from the server')])
    await put(vault, 'todo.md', 'from the vault\n')
    await syncOk(vault, ws, O.cookie)
    const list = await files(vault)
    assert.equal(new Set(list.map((f) => f.toLowerCase())).size, 2, list.join(', '))
    const all = (await Promise.all(list.map((f) => read(vault, f)))).join('\n')
    assert.ok(all.includes('from the server') && all.includes('from the vault'), all)
    assert.deepEqual(await titles(ws), ['Todo', 'todo'])
  })
})
