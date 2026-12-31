// Files of limited pages (docs/adr/3012-*) in the places that came later: cells of a database (2952-*), pictures in table cells (2953-*),
// writes of many rows, the claim shown on a row (3100-*) and undo in the history of rows. A name that somebody wrote on an open page
// stays there, like a word; what the server knows of the file, and the file, are for those who see its page.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/pageLimitFiles.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_URL ||= 'https://notes.example.com'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-limitfiles-${process.pid}`
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, describe, it } from 'node:test'
import JSZip from 'jszip'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] files, cells and claims of limited pages', { skip: !HAS_DB, timeout: 600_000 }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const kit = await import('./sweepKit')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  type Json = Record<string, any>
  type User = Awaited<ReturnType<typeof h.makeUser>>
  type Who = User | string | null
  let apps: Awaited<ReturnType<typeof kit.sweepApps>>
  let owner: User
  let member: User
  let exec: User
  let ws: string
  let role: string
  let token: string

  const raw = (who: Who, method: string, url: string, payload?: unknown, more: Json = {}) => {
    const at = url.replace(/\?.*/, '').split('/')
    const hit = apps.routes.find((r) => r.method === method && r.url.split('/').length === at.length && r.url.split('/').every((x, i) => x.startsWith(':') || x === at[i]))
    assert.ok(hit, `no route ${method} ${url}`)
    const headers = { ...(!who ? {} : typeof who === 'string' ? { authorization: `Bearer ${who}` } : { cookie: who.cookie }), ...more }
    return hit.app.inject({ method: method as 'GET', url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) })
  }
  const ask = async (who: Who, method: string, url: string, payload?: unknown) => {
    const r = await raw(who, method, `/api${url}`, payload)
    return { status: r.statusCode, text: r.body, etag: r.headers.etag, body: (String(r.headers['content-type']).includes('json') ? r.json() : {}) as Json }
  }
  const ok = async (who: Who, method: string, url: string, payload?: unknown): Promise<Json> => {
    const r = await ask(who, method, url, payload)
    assert.ok(r.status < 300, `${method} ${url}: ${r.status} ${r.text}`)
    return r.body
  }
  const limit = (id: string) => ok(owner, 'PUT', `/pages/${id}/limit`, { roleIds: [role] })
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const upload = async (pageId: string, name: string, who: Who = owner): Promise<string> => {
    const b = 'x-inkling-limit'
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: image/png\r\n\r\n`), PNG, Buffer.from(`\r\n--${b}--\r\n`)])
    const r = await raw(who, 'POST', `/api/files?workspaceId=${ws}&pageId=${pageId}`, body, { 'content-type': `multipart/form-data; boundary=${b}` })
    assert.equal(r.statusCode, 200, r.body)
    return r.json().file.id
  }
  const table = async (title: string, rows: string[], fields: Json[] = [{ id: 'f', name: 'Photos', type: 'files' }]) => {
    const { page } = await ok(owner, 'POST', '/pages', { workspaceId: ws, kind: 'collection', title, fields })
    const ids: string[] = []
    for (const t of rows) ids.push((await ok(owner, 'POST', `/pages/${page.id}/collection/rows`, { title: t })).row.id)
    return { id: page.id as string, rows: ids }
  }
  const put = (who: Who, row: string, ids: string[]) => ask(who, 'PATCH', `/pages/${row}/props`, { props: { f: ids } })
  const opens = async (who: Who, file: string) => (await raw(who, 'GET', `/files/${file}`)).statusCode
  const zipOf = async (who: Who) => {
    const zip = await JSZip.loadAsync((await raw(who, 'GET', `/api/workspaces/${ws}/export`)).rawPayload)
    const files = Object.keys(zip.files)
    const text = (await Promise.all(files.filter((n) => n.endsWith('.md')).map((n) => zip.files[n].async('string')))).join('\n')
    return { files, text }
  }
  const same = (a: { status: number; text: string }, b: { status: number; text: string }, what: string) => assert.deepEqual([a.status, a.text], [b.status, b.text], what)

  before(async () => {
    apps = await kit.sweepApps()
    owner = await h.makeUser('Owner')
    member = await h.makeUser('Member')
    exec = await h.makeUser('Exec')
    ws = (await h.makeWorkspace(owner, [member, exec])).id
    role = (await ok(owner, 'POST', `/workspaces/${ws}/roles`, { name: 'Execs' })).role.id
    await ok(owner, 'PUT', `/workspaces/${ws}/members/${exec.id}/roles`, { roleIds: [role] })
    token = (await ok(member, 'POST', '/tokens', { name: 'Bot', expiresInDays: 30, access: 'write', range: { kind: 'all' } })).secret
  })
  after(async () => {
    await (await import('./collab')).destroyCollab()
    await apps?.close()
    await closeDb()
  })

  it('a file of a limited row: opened, put in a cell and exported only by those who see the row', async () => {
    const t = await table('Shown', ['open', 'SECRET-ROW'])
    const [open, hidden] = t.rows
    const file = await upload(hidden, 'SECRET-PHOTO.png')
    const own = await upload(open, 'open.png')
    assert.equal((await put(owner, hidden, [file])).status, 200)
    assert.equal(await opens(member, file), 200, 'while it is open')
    await limit(hidden)

    for (const who of [member, token]) {
      const gone = randomUUID()
      const body = async (f: string) => [await raw(who, 'GET', `/files/${f}`), await raw(who, 'GET', `/api/files/${f}/meta`)].map((r) => [r.statusCode, r.body])
      assert.deepEqual(await body(file), await body(gone), 'like a file that never was')
      same(await put(who, open, [file]), await put(who, open, [gone]), 'one cell')
      const batch = (f: string) => ask(who, 'PATCH', `/pages/${t.id}/collection/rows/batch`, { rows: [{ id: open, props: { f: [f] } }] })
      same(await batch(file), await batch(gone), 'many cells')
      assert.equal((await batch(file)).body.error.code, 'FILE_NOT_FOUND')
      const r = await ask(who, 'GET', `/pages/${t.id}/collection`)
      assert.doesNotMatch(r.text, /SECRET/)
      assert.equal(r.body.rows.length, 1)
    }
    const bot = await h.connectMcp(apps.app, member, await h.mintToken(member, 'notes', 'Reader'))
    const told = async (tool: string, args: Json) => (await bot.tool(tool, args)).text
    for (const id of [file, `/files/${file}`]) assert.doesNotMatch(await told('update_row', { rowId: open, props: { Photos: [id] } }), /SECRET/)
    const none = randomUUID()
    assert.equal((await told('read_file', { fileId: file })).replaceAll(file, 'x'), (await told('read_file', { fileId: none })).replaceAll(none, 'x'))
    await bot.close()

    // somebody who sees both names it on the open row: a word on a page everyone reads, and still no way to the file
    assert.equal((await put(exec, open, [own, file])).status, 200)
    assert.equal(await opens(member, file), 404)
    assert.equal((await put(member, open, [file, own])).status, 200, 'what is in the cell may stay')
    const theirs = await zipOf(member)
    assert.ok(theirs.files.some((n) => n.includes(own)) && !theirs.files.some((n) => n.includes(file)), theirs.files.join())
    assert.ok(!theirs.text.includes(file) && !/SECRET-ROW/.test(theirs.text), theirs.text)
    assert.ok((await zipOf(exec)).files.some((n) => n.includes(file)))

    // the limited row is deleted for good: the open one does not inherit its file
    await ok(owner, 'DELETE', `/pages/${hidden}`)
    await ok(owner, 'DELETE', `/pages/${hidden}/purge`)
    assert.equal(await opens(member, file), 404)
    assert.equal(((await db.execute(sql`SELECT count(*)::int AS n FROM files WHERE id = ${file}`)) as unknown as { n: number }[])[0].n, 0)
  })

  it('a copy of a limited row keeps its files to the same people, also after the original is gone', async () => {
    const t = await table('Copied', ['SECRET-ONE'])
    const file = await upload(t.rows[0], 'SECRET-COPY.png')
    assert.equal((await put(owner, t.rows[0], [file])).status, 200)
    await limit(t.rows[0])
    const copy = (await ok(owner, 'POST', `/pages/${t.rows[0]}/duplicate`, {})).pages[0].id
    assert.equal((await ask(member, 'GET', `/pages/${t.id}/collection`)).body.rows.length, 0)
    await ok(owner, 'DELETE', `/pages/${t.rows[0]}`)
    await ok(owner, 'DELETE', `/pages/${t.rows[0]}/purge`)
    assert.equal(await opens(member, file), 404)
    const [f] = (await db.execute(sql`SELECT page_id AS page FROM files WHERE id = ${file}`)) as unknown as { page: string | null }[]
    assert.equal(f?.page, copy, 'the copy has a limit of its own with the same role')
    assert.equal(await opens(exec, file), 200)
  })

  it('a picture in a table cell: not on the page of others, in a search, an export or a public page', async () => {
    const secret = (await ok(owner, 'POST', '/pages', { workspaceId: ws, title: 'SECRET-DOC' })).page.id
    const open = (await ok(owner, 'POST', '/pages', { workspaceId: ws, title: 'Open doc' })).page.id
    const file = await upload(secret, 'SECRETPIC.png')
    const bot = await h.connectMcp(apps.app, owner, await h.mintToken(owner, 'notes', 'Writer'))
    const write = async (id: string, name: string) => {
      const r = await bot.tool('update_page', { pageId: id, mode: 'append', markdown: `| a | b |\n| --- | --- |\n| ![${name}](/files/${file}) | cell |\n` })
      assert.ok(!r.isError, r.text)
    }
    await write(secret, 'SECRETPIC')
    await write(open, 'a view')
    await bot.close()
    const md = (who: Who, id: string) => ask(who, 'GET', `/pages/${id}/export?format=md`)
    assert.match((await md(owner, secret)).text, /!\[SECRETPIC\]\(/, 'a picture in the cell')
    const find = () => ask(member, 'GET', `/search?workspaceId=${ws}&q=SECRETPIC`)
    assert.match((await find()).text, /SECRET-DOC/, 'found while it is open')
    await limit(secret)
    assert.doesNotMatch((await find()).text, /SECRET-DOC/)
    assert.equal((await md(member, secret)).status, 404)
    assert.equal(await opens(member, file), 404)
    const zip = await zipOf(member)
    assert.ok(!zip.files.some((n) => n.includes(file)) && !/SECRETPIC|SECRET-DOC/.test(zip.text + zip.files.join()), zip.files.join())
    assert.match(zip.text, /!\[a view\]/, 'what was written on the open page is there')
    const share = await ok(owner, 'POST', `/pages/${open}/share`, {})
    const link = String(share.shareToken ?? share.token ?? /\/s\/([\w-]+)/.exec(JSON.stringify(share))?.[1])
    const page = await ask(null, 'GET', `/public/${link}`)
    assert.equal(page.status, 200)
    assert.doesNotMatch(page.text, /SECRET/)
    assert.equal((await ask(null, 'GET', `/public/${link}/f/${file}`)).status, 404)
  })

  it('many rows at once: a hidden one is passed over like one that never was, and a link to one is not made', async () => {
    const people = await table('SECRET-PEOPLE', ['SECRET-KIM'])
    const t = await table('Batch', ['a', 'SECRET-B'], [{ id: 'n', name: 'N', type: 'text' }, { id: 'rel', name: 'Rel', type: 'relation', relation: { targetPageId: people.id } }])
    const [a, hidden] = t.rows
    await limit(people.id)
    await limit(hidden)
    const never = randomUUID()
    for (const who of [member, token]) {
      const batch = (id: string, more: Json = {}) => ask(who, 'PATCH', `/pages/${t.id}/collection/rows/batch`, { rows: [{ id: a, props: { n: 'x' } }, { id, title: 'taken', props: { n: 'x' }, ...more }] })
      same(await batch(hidden), await batch(never), 'plain')
      same(await batch(hidden, { was: { props: { n: null } } }), await batch(never, { was: { props: { n: null } } }), 'with what it was')
      const add = async (id: string) => {
        const r = await ask(who, 'POST', `/pages/${t.id}/collection/rows/batch`, { rows: [{ title: 'new', props: { n: 'y', rel: [id] } }] })
        assert.doesNotMatch(r.text, /SECRET/)
        return [r.status, r.body.error ?? Object.keys(r.body.rows[0].props)]
      }
      assert.deepEqual(await add(people.rows[0]), await add(never))
    }
    const [r] = (await db.execute(sql`SELECT title, props->>'n' AS n FROM pages WHERE id = ${hidden}`)) as unknown as { title: string; n: string | null }[]
    assert.deepEqual([r.title, r.n], ['SECRET-B', null])
    const bot = await h.connectMcp(apps.app, member, await h.mintToken(member, 'notes', 'Adder'))
    const made = async (to: string) => (await bot.tool('create_rows', { collectionId: t.id, rows: [{ title: 'by bot', Rel: to }] })).text.replaceAll(to, 'x').replace(/[0-9a-f]{8}(-[0-9a-f-]{27})?/g, 'id')
    assert.equal(await made('SECRET-KIM'), await made('NO-SUCH-KIM'), 'by name')
    assert.equal(await made(people.rows[0]), await made(never), 'by id')
    await bot.close()
  })

  it('claims: shown on the rows one sees; one on a hidden row is in no answer and changes no ETag', async () => {
    const t = await table('Worked on', ['open', 'SECRET-WORK'])
    const [open, hidden] = t.rows
    // a connection that is there: claims of others count for nothing
    const secret = await h.mintToken(exec, 'notes', 'Worker')
    const [g] = (await db.execute(sql`SELECT id, client_id AS client FROM oauth_grants WHERE user_id = ${exec.id} ORDER BY created_at DESC LIMIT 1`)) as unknown as { id: string; client: string }[]
    const theirs = await h.connectMcp(apps.app, exec, secret, { user: { ...exec, via: 'Worker', grantId: g.id, clientId: g.client } })
    const claim = async (id: string) => assert.ok(!(await theirs.tool('claim_section', { pageId: id })).isError)
    await claim(open)
    const list = (who: Who = member) => ask(who, 'GET', `/pages/${t.id}/collection`)
    assert.equal((await list()).body.rows.find((r: Json) => r.id === open).claim.person, 'Exec')
    assert.equal((await ok(member, 'GET', `/pages/${open}/row?raw=1`)).row.claim.person, 'Exec')
    await limit(hidden)
    const [mine, seen] = [await list(), await list(exec)]
    await claim(hidden)
    const [now, then] = [await list(), await list(exec)]
    assert.equal(now.etag, mine.etag, 'nothing changed for the member')
    assert.equal(now.text, mine.text)
    assert.notEqual(then.etag, seen.etag, 'it did for those who see the row')
    assert.ok(then.body.rows.find((r: Json) => r.id === hidden).claim)
    for (const how of ['', '?raw=1']) same(await ask(member, 'GET', `/pages/${hidden}/row${how}`), await ask(member, 'GET', `/pages/${randomUUID()}/row${how}`), 'the row alone')
    same(await ask(member, 'DELETE', `/pages/${hidden}/claims`), await ask(member, 'DELETE', `/pages/${randomUUID()}/claims`), 'giving it back')
    const board = await ask(member, 'GET', `/workspaces/${ws}/team-agents`)
    assert.ok(board.text.includes(open) && !board.text.includes(hidden) && !board.text.includes('SECRET'), board.text)
    const boardOf = (body: Json) => (body.people as Json[]).flatMap((p) => p.claims).length
    assert.equal(boardOf((await ask(exec, 'GET', `/workspaces/${ws}/team-agents`)).body), boardOf(board.body) + 1)
    await theirs.close()
  })

  it('undo of a files cell brings back no file of a page one does not see', async () => {
    const t = await table('Undone', ['open', 'SECRET-UNDO'])
    const [open, hidden] = t.rows
    const file = await upload(hidden, 'SECRET-OLD.png')
    const own = await upload(open, 'own.png')
    assert.equal((await put(owner, open, [file])).status, 200)
    assert.equal((await put(owner, open, [own])).status, 200)
    await limit(hidden)
    const r = await ask(member, 'POST', `/pages/${open}/row-history/undo`, { call: 'last' })
    assert.ok(r.status < 500, r.text)
    // the name was on this open row before, and may be again; the file stays closed
    assert.equal(await opens(member, file), 404)
    assert.ok(!r.text.includes(hidden))
    assert.equal((await ask(member, 'GET', `/pages/${hidden}/row-history`)).status, 404)
    assert.doesNotMatch((await ask(member, 'GET', `/pages/${t.id}/row-history`)).text, /SECRET-UNDO/)
  })
})
