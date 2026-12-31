// Files & photos in a database (docs/adr/2952-*): a cell takes only files its writer can see, opens none by itself, keeps
// what is in it, and the files of a cell live as long as a page that uses them.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/filesField.db.test.ts
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import JSZip from 'jszip'
import { fileItems, FILES_MAX } from '@inkling/shared'
import type { CollectionField, FileItem } from '@inkling/shared'

process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'inkling-files-field-'))
mkdirSync(path.join(process.env.DATA_DIR, 'uploads'), { recursive: true })
const HAS_DB = !!process.env.DATABASE_URL

describe('[db] files in a database cell', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq } = await import('drizzle-orm')
  const { collectionTableMdShared } = await import('./md/exporter')
  const { keepOwnFiles } = await import('./filesField')
  const app = await h.buildTestApp()
  const access = (await import('fastify')).default()
  await access.register(import('@fastify/cookie'))
  await access.register(async (api) => (await import('./routes/pageAccess')).registerPageAccessRoutes(api), { prefix: '/api' })
  await access.ready()
  after(async () => {
    await app.close()
    await access.close()
    await closeDb()
  })

  type U = Awaited<ReturnType<typeof h.makeUser>>
  type Row = { id: string; title: string; props: Record<string, unknown> }
  const ada = await h.makeUser('Ada')
  const bob = await h.makeUser('Bob')
  const gil = await h.makeUser('Gil') // a guest
  const eve = await h.makeUser('Eve') // nobody
  const ws = await h.makeWorkspace(ada, [bob])
  const other = await h.makeWorkspace(ada)

  const raw = (u: U | string, method: string, url: string, payload?: unknown) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: typeof u === 'string' ? { authorization: `Bearer ${u}` } : { cookie: u.cookie },
      ...(payload !== undefined ? { payload: payload as object } : {}),
    })
  const req = async (u: U | string, method: string, url: string, payload?: unknown) => {
    const r = await raw(u, method, `/api${url}`, payload)
    assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body.slice(0, 300)}`)
    return r.body ? r.json() : {}
  }
  const refused = (r: { statusCode: number; body: string; json: () => { error: { code: string } } }, status: number, code?: string) => {
    assert.equal(r.statusCode, status, r.body)
    if (code) assert.equal(r.json().error.code, code)
  }
  const grant = async (pageId: string, userId: string, level: string) => {
    const r = await access.inject({ method: 'PUT', url: `/api/pages/${pageId}/access`, headers: { cookie: ada.cookie }, payload: { userId, level } })
    assert.equal(r.statusCode, 200, r.body)
  }
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const send = (u: U, url: string, name: string, bytes: Buffer, mime: string) => {
    const b = 'x-inkling-files'
    const payload = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${mime}\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)])
    return app.inject({ method: 'POST', url, headers: { cookie: u.cookie, 'content-type': `multipart/form-data; boundary=${b}` }, payload })
  }
  /** What the web cell does: the file goes to the row's page. */
  const upload = async (u: U, pageId: string, name = 'photo.png', wsId = ws.id): Promise<FileItem> => {
    const r = await send(u, `/api/files?workspaceId=${wsId}&pageId=${pageId}`, name, PNG, 'image/png')
    assert.equal(r.statusCode, 200, r.body)
    const f = r.json().file as { url: string; mime: string; name: string }
    return { url: f.url, mime: f.mime, name: f.name }
  }
  const F: CollectionField = { id: 'f', name: 'Photos', type: 'files' }
  const table = async (fields: CollectionField[] = [F], u = ada, scope = 'shared', wsId = ws.id, n = 2) => {
    const { page } = await req(u, 'POST', '/pages', { workspaceId: wsId, kind: 'collection', title: 'Table', scope, fields })
    const made = await req(u, 'POST', `/pages/${page.id}/collection/rows/batch`, { rows: Array.from({ length: n }, (_, i) => ({ title: `Row ${i + 1}` })) })
    return { id: page.id as string, rows: (made.rows as Row[]).map((r) => r.id) }
  }
  const put = (u: U | string, row: string, value: unknown, key = 'f') => raw(u, 'PATCH', `/api/pages/${row}/props`, { props: { [key]: value } })
  const ok = async (u: U | string, row: string, value: unknown) => {
    const r = await put(u, row, value)
    assert.equal(r.statusCode, 200, r.body)
    return r.json().row.props.f
  }
  const cell = async (row: string, key = 'f') => ((await db.select({ p: schema.pages.props }).from(schema.pages).where(eq(schema.pages.id, row)))[0].p as Record<string, unknown>)[key]
  const opens = async (u: U, f: FileItem) => (await raw(u, 'GET', f.url)).statusCode
  const fileOf = async (f: FileItem) => (await db.select().from(schema.files).where(eq(schema.files.id, f.url.slice(7))))[0]
  const purge = async (id: string) => {
    await req(ada, 'DELETE', `/pages/${id}`)
    await req(ada, 'DELETE', `/pages/${id}/purge`)
  }

  it('stores the files in the order given, once each, under the name and type of the server', async () => {
    const t = await table()
    const [a, b] = [await upload(ada, t.rows[0], 'a.png'), await upload(ada, t.rows[0], 'b.png')]
    assert.deepEqual(await ok(ada, t.rows[0], [{ ...b, name: 'lies.exe', mime: 'text/html' }, a, b]), [b, a])
    // the key order of jsonb, so the web compares the value it wrote with the one it reads as text
    assert.equal(JSON.stringify(await cell(t.rows[0])), JSON.stringify([b, a]))
    // an id or an address alone will do (API, agents)
    assert.deepEqual(await ok(ada, t.rows[0], [a.url.slice(7), b.url]), [a, b])
    const one = await req(bob, 'GET', `/pages/${t.id}/collection`)
    assert.deepEqual((one.rows as Row[])[0].props.f, [a, b])
    await ok(ada, t.rows[0], [])
    assert.equal(await cell(t.rows[0]), undefined, 'an empty list is an empty cell')
    await ok(ada, t.rows[0], [a])
    await ok(ada, t.rows[0], null)
    assert.equal(await cell(t.rows[0]), undefined)
  })

  it('refuses everything else and leaves the cell as it was', async () => {
    const t = await table()
    const mine = await upload(ada, t.rows[0])
    await ok(ada, t.rows[0], [mine])
    const secret = await table([F], bob, 'private')
    const hidden = await upload(bob, secret.rows[0], 'salaries.png')
    const far = await table([F], ada, 'shared', other.id)
    const foreign = await upload(ada, far.rows[0], 'far.png', other.id)
    const gone = '00000000-0000-4000-8000-000000000000'
    const trashed = await upload(ada, t.rows[1], 'trashed.png')
    await req(ada, 'DELETE', `/pages/${t.rows[1]}`)
    // hidden, of another workspace, in the trash, missing: one answer
    const said = new Set<string>()
    for (const v of [hidden, foreign, trashed, gone]) {
      const r = await put(ada, t.rows[0], [mine, v])
      refused(r, 400, 'FILE_NOT_FOUND')
      said.add(r.body)
      refused(await raw(ada, 'PATCH', `/api/pages/${t.id}/collection/rows/batch`, { rows: [{ id: t.rows[0], props: { f: [v] } }] }), 400, 'FILE_NOT_FOUND')
    }
    assert.equal(said.size, 1)
    for (const v of ['[object Object]', 'photo.png', 3, true, { url: mine.url }, ['https://evil.example/a.png'], [`https://notes.example.com${mine.url}`], [`${mine.url}/../x`], [null]]) refused(await put(ada, t.rows[0], v), 400)
    refused(await put(ada, t.rows[0], Array.from({ length: FILES_MAX + 1 }, (_, i) => gone.replace(/.$/, (i % 16).toString(16)).replace('4000', `40${String(i).padStart(2, '0')}`))), 400, 'FILES_LIMIT')
    // text pasted over it by an app from before this type: left out, the rest of the paste is written
    await req(ada, 'PATCH', `/pages/${t.id}/collection/rows/batch`, { rows: [{ id: t.rows[0], title: 'Pasted', props: { f: 'photo.png' } }] })
    assert.deepEqual(await cell(t.rows[0]), [mine])
  })

  it('who sees the row sees the files, nobody else; a file already there stays when somebody who cannot see it adds one', async () => {
    const t = await table()
    const a = await upload(ada, t.rows[0])
    await ok(ada, t.rows[0], [a])
    assert.deepEqual([await opens(ada, a), await opens(bob, a), await opens(gil, a), await opens(eve, a)], [200, 200, 404, 404])
    const own = await table([F], ada, 'private')
    const p = await upload(ada, own.rows[0], 'private.png')
    await ok(ada, own.rows[0], [p])
    assert.equal(await opens(bob, p), 404)
    refused(await raw(bob, 'GET', `/api/pages/${own.rows[0]}/row?raw=1`), 404)
    // put on a shared row by someone who sees it: the name is there, the file still asks for its own page
    await ok(ada, t.rows[0], [a, p])
    assert.equal(await opens(bob, p), 404)
    const b = await upload(bob, t.rows[0], 'bob.png')
    assert.deepEqual(await ok(bob, t.rows[0], [a, p, b]), [a, p, b])
    // taken out, it does not come back through somebody who cannot see it
    await ok(bob, t.rows[0], [a, b])
    refused(await put(bob, t.rows[0], [a, b, p]), 400, 'FILE_NOT_FOUND')
  })

  it('a guest sees the files of the rows shared with them and changes none', async () => {
    const t = await table()
    const [a, b] = [await upload(ada, t.rows[0]), await upload(ada, t.rows[1], 'second.png')]
    await ok(ada, t.rows[0], [a])
    await ok(ada, t.rows[1], [b])
    await grant(t.rows[0], gil.id, 'edit')
    assert.deepEqual([await opens(gil, a), await opens(gil, b)], [200, 404])
    for (const v of [null, [], [a]]) refused(await put(gil, t.rows[0], v), 403, 'GUEST_FILES')
    assert.deepEqual(await cell(t.rows[0]), [a])
    const all = await table()
    const c = await upload(ada, all.rows[0], 'third.png')
    await ok(ada, all.rows[0], [c])
    await grant(all.id, gil.id, 'edit')
    const seen = await req(gil, 'GET', `/pages/${all.id}/collection`)
    assert.deepEqual((seen.rows as Row[])[0].props, { f: [c] })
    assert.equal(await opens(gil, c), 200)
  })

  it('a file taken out of a cell is not deleted: undo puts it back, also through the rows/batch the web undoes with', async () => {
    const t = await table()
    const [a, b] = [await upload(ada, t.rows[0], 'a.png'), await upload(ada, t.rows[0], 'b.png')]
    await ok(ada, t.rows[0], [a, b])
    await ok(ada, t.rows[0], [b])
    const undo = (props: unknown, was: unknown) => req(ada, 'PATCH', `/pages/${t.id}/collection/rows/batch`, { rows: [{ id: t.rows[0], props: { f: props }, was: { props: { f: was } } }] })
    await (await import('./housekeeping')).purgeOldTrash(new Date(), () => {})
    await undo([a, b], [b])
    assert.deepEqual(await cell(t.rows[0]), [a, b])
    assert.equal(await opens(bob, a), 200)
    await undo(null, [a, b])
    assert.equal(await cell(t.rows[0]), undefined)
    await undo([a, b], null)
    assert.deepEqual(await cell(t.rows[0]), [a, b])
    // somebody else's newer value stays
    await ok(bob, t.rows[0], [b])
    await undo(null, [a, b])
    assert.deepEqual(await cell(t.rows[0]), [b])
  })

  it('trash, restore, copy, delete for good: a file lives as long as a cell that has it', async () => {
    const t = await table()
    const a = await upload(ada, t.rows[0])
    await ok(ada, t.rows[0], [a])
    await req(ada, 'DELETE', `/pages/${t.rows[0]}`)
    assert.equal(await opens(bob, a), 404)
    await req(ada, 'POST', `/pages/${t.rows[0]}/restore`)
    assert.equal(await opens(bob, a), 200)
    assert.deepEqual(await cell(t.rows[0]), [a])

    const copyRow = (await req(ada, 'POST', `/pages/${t.rows[0]}/duplicate`)).pages[0].id as string
    assert.deepEqual(await cell(copyRow), [a])
    const copy = (await req(ada, 'POST', `/pages/${t.id}/duplicate`)).pages as { id: string; parentId: string | null }[]
    await purge(t.id)
    // only the cell of the copied database has it now
    assert.equal(await opens(bob, a), 200)
    const home = (await fileOf(a)).pageId!
    assert.ok(copy.some((p) => p.id === home))
    assert.deepEqual(await cell(home), [a])
    assert.ok(existsSync(path.join(process.env.DATA_DIR!, 'uploads', a.url.slice(7))))
    await purge(copy[0].id)
    assert.equal(await fileOf(a), undefined, 'the last one is gone')
    assert.ok(!existsSync(path.join(process.env.DATA_DIR!, 'uploads', a.url.slice(7))))
  })

  it('a private copy does not open the file to others, and a cell that merely names it neither', async () => {
    const own = await table([F], ada, 'private')
    const p = await upload(ada, own.rows[0], 'private.png')
    await ok(ada, own.rows[0], [p])
    const shared = await table()
    await ok(ada, shared.rows[0], [p])
    await purge(own.id)
    assert.equal(await opens(bob, p), 404, 'a shared cell does not take over a private file')
    assert.equal(await fileOf(p), undefined)
  })

  it('another type and back: the names as text, then the same files; nothing else becomes a file', async () => {
    const t = await table([F, { id: 'x', name: 'X', type: 'text' }])
    const a = await upload(ada, t.rows[0], 'a.png')
    await ok(ada, t.rows[0], [a])
    await req(ada, 'PATCH', `/pages/${t.rows[0]}/props`, { props: { x: 'a.png' } })
    const types = (f: CollectionField['type'], x: CollectionField['type']) =>
      req(ada, 'PUT', `/pages/${t.id}/collection/fields`, { fields: [{ ...F, type: f, ...(f === 'select' ? { options: [] } : {}) }, { id: 'x', name: 'X', type: x }] })
    await types('text', 'files')
    assert.equal(await cell(t.rows[0]), 'a.png')
    assert.equal(await cell(t.rows[0], 'x'), undefined)
    await types('files', 'text')
    assert.deepEqual(await cell(t.rows[0]), [a])
    assert.equal(await cell(t.rows[0], 'x'), 'a.png')
    await types('select', 'text')
    assert.equal(await cell(t.rows[0]), undefined, 'a name is no option')
    // while the cell says something else the file is still in use
    const copy = (await req(ada, 'POST', `/pages/${t.id}/duplicate`)).pages as { id: string }[]
    await purge(t.id)
    assert.equal(await opens(bob, a), 200)
    await req(ada, 'PUT', `/pages/${copy[0].id}/collection/fields`, { fields: [F, { id: 'x', name: 'X', type: 'text' }] })
    assert.deepEqual(await cell((await fileOf(a)).pageId!), [a])
  })

  it('a new row has no files: not from an import, a batch or a template, and a strict write says what to do', async () => {
    const t = await table()
    const a = await upload(ada, t.rows[0])
    await ok(ada, t.rows[0], [a])
    const made = await req(ada, 'POST', `/pages/${t.id}/collection/rows/batch`, { rows: [{ title: 'New', props: { f: [a] } }] })
    assert.deepEqual((made.rows as Row[])[0].props, {})
    const many = await raw(ada, 'POST', `/api/pages/${t.id}/collection/rows/many`, { rows: [{ title: 'New', props: { f: [a] } }] })
    refused(many, 400)
    assert.match(many.body, /add the row first/)
    const tpl = await req(ada, 'POST', `/pages/${t.id}/collection/row-templates`, { name: 'From row', fromRowId: t.rows[0] })
    assert.deepEqual(tpl.template.props, {})
  })

  it('a workspace zip has the files and links them; imported elsewhere the links open', async () => {
    const w = await h.makeWorkspace(ada, [bob])
    const t = await table([F], ada, 'shared', w.id)
    const a = await upload(ada, t.rows[0], 'a [1] | b.png', w.id)
    await ok(ada, t.rows[0], [a])
    const own = await table([F], bob, 'private', w.id)
    const hidden = await upload(bob, own.rows[0], 'hidden.png', w.id)
    await ok(bob, t.rows[1], [hidden])
    const zip = (await raw(ada, 'GET', `/api/workspaces/${w.id}/export`)).rawPayload
    const files = await JSZip.loadAsync(zip)
    const id = a.url.slice(7)
    assert.deepEqual(Object.keys(files.files).filter((n) => n.startsWith('assets/') && !n.endsWith('/')), [`assets/${id}.png`])
    const md = await files.file('Table.md')!.async('string')
    assert.ok(md.includes(`[a \\[1\\] \\| b.png](assets/${id}.png)`), md)
    assert.match(md, /\| Row 2 \| hidden\.png \|/)
    const back = await h.makeWorkspace(ada)
    const r = await send(ada, `/api/workspaces/${back.id}/import`, 'export.zip', zip, 'application/zip')
    assert.ok(r.statusCode < 300, r.body)
    const [copy] = await db.select().from(schema.files).where(eq(schema.files.workspaceId, back.id))
    const page = (await db.select().from(schema.pages).where(eq(schema.pages.id, copy.pageId!)))[0]
    assert.equal(page.title, 'Table')
    const text = (await raw(ada, 'GET', `/api/pages/${page.id}/export?format=md`)).body
    assert.ok(text.includes(`(/files/${copy.id})`), text)
    // the web page of a database says the names
    const open = await collectionTableMdShared(t.id)
    assert.ok(open.includes('a [1] \\| b.png') && !open.includes('/files/'), open)
  })

  it('a template used in another workspace leaves the files behind', async () => {
    const t = await table()
    const a = await upload(ada, t.rows[0])
    const rows = [{ props: { f: [a], x: 'stays' } as Record<string, unknown>, fields: [F] }]
    await keepOwnFiles(db, ws.id, rows)
    assert.deepEqual(rows[0].props, { f: [a], x: 'stays' })
    await keepOwnFiles(db, other.id, rows)
    assert.deepEqual(rows[0].props, { x: 'stays' })
  })

  it('agents read names and addresses, filter by empty, and set files uploaded to the row', async () => {
    const t = await table()
    const a = await upload(ada, t.rows[0], 'a.png')
    await ok(ada, t.rows[0], [a])
    const mcp = await h.connectMcp(app, ada, await h.mintToken(ada, 'notes', 'Claude'), { user: { ...ada, via: 'Claude' } })
    const said = await mcp.tool('query_rows', { collectionId: t.id })
    assert.ok(said.text.includes(`a.png (${a.url})`), said.text)
    assert.match((await mcp.tool('query_rows', { collectionId: t.id, describe: true })).text, /Photos \(files: upload_file with the row's id as pageId/)
    const none = await mcp.tool('query_rows', { collectionId: t.id, filter: 'Photos is empty' })
    assert.ok(none.text.includes('Row 2') && !none.text.includes('Row 1 '), none.text)
    const some = await mcp.tool('query_rows', { collectionId: t.id, filter: 'Photos is not empty' })
    assert.ok(some.text.includes('Row 1') && !some.text.includes('Row 2'), some.text)
    const b = await upload(ada, t.rows[1], 'b.png')
    const version = async () => (await req(ada, 'GET', `/pages/${t.rows[1]}/row?raw=1`)).row.version as string
    const set = await mcp.tool('update_row', { rowId: t.rows[1], properties: { Photos: [b.url.slice(7)] }, baseVersion: await version() })
    assert.ok(!set.isError, set.text)
    assert.deepEqual(await cell(t.rows[1]), [b])
    const bad = await mcp.tool('update_row', { rowId: t.rows[1], properties: { Photos: ['https://evil.example/x.png'] }, baseVersion: await version() })
    assert.ok(bad.isError && /expects file ids/.test(bad.text), bad.text)
    const add = await mcp.tool('create_rows', { collectionId: t.id, rows: [{ Title: 'New', Photos: [b.url] }] })
    assert.ok(add.isError && /add the row without them/.test(add.text), add.text)
    await mcp.close()
  })

  it('a rollup over files counts rows; it lists no names', async () => {
    const t = await table()
    const rel: CollectionField = { id: 'r', name: 'Rel', type: 'relation', relation: { targetPageId: t.id } }
    const roll = (fn: 'count' | 'showUnique'): CollectionField => ({ id: 'u', name: 'U', type: 'rollup', rollup: { relationFieldId: 'r', targetFieldId: 'f', fn } })
    const from = await table([rel])
    refused(await raw(ada, 'PUT', `/api/pages/${from.id}/collection/fields`, { fields: [rel, roll('showUnique')] }), 400)
    await req(ada, 'PUT', `/pages/${from.id}/collection/fields`, { fields: [rel, roll('count')] })
  })

  it('what is no file item is not read as one', () => {
    const f = { url: '/files/11111111-1111-4111-8111-111111111111', mime: 'image/png', name: 'a' }
    assert.deepEqual(fileItems([f, f, null, 'x', { url: 'javascript:alert(1)' }, { url: 'https://a.example/files/11111111-1111-4111-8111-111111111111' }, { ...f, url: `${f.url}?x` }]), [f])
    assert.deepEqual([fileItems('a'), fileItems(undefined), fileItems({ ...f })], [[], [], []])
  })
})
