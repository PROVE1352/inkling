// File downloads in parts and the cache of file answers (docs/adr/2800-*; KNOWN-ISSUES C-Info, PDFVIEW-2).
// The point of the suite: a byte range and a 304 pass the same checks as the whole file, on every request.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
import fs, { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'inkling-file-dl-'))
mkdirSync(path.join(process.env.DATA_DIR, 'uploads'), { recursive: true })

import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] file downloads: parts, 304 and permission on every request', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const { bumpAcl } = await import('./aclVersion')
  const app = await h.buildTestApp()
  after(async () => {
    await app.close()
    await closeDb()
  })
  const pub = (await import('fastify')).default()
  await pub.register(import('@fastify/cookie'))
  const { AppError } = await import('./errors')
  pub.setErrorHandler((err, _req, reply) =>
    err instanceof AppError
      ? reply.code(err.status).send({ error: { code: err.code, message: err.message } })
      : reply.code(500).send({ error: { message: String(err) } }),
  )
  await pub.register(async (api) => (await import('./routes/public')).registerPublicRoutes(api), { prefix: '/api' })
  await pub.ready()
  after(() => pub.close())

  const owner = await h.makeUser('fd-owner')
  const member = await h.makeUser('fd-member')
  const stranger = await h.makeUser('fd-stranger')
  const ws = await h.makeWorkspace(owner, [member])
  const BYTES = randomBytes(5000)

  async function pageWithFile(title: string, body: Buffer = BYTES, mime = 'application/pdf') {
    const page = await h.makeDocPage(ws.id, owner.id, title, [] as never)
    const [row] = await db
      .insert(schema.files)
      .values({ workspaceId: ws.id, pageId: page.id, name: '보고서 1.pdf', mime, size: body.length, createdBy: owner.id })
      .returning({ id: schema.files.id })
    writeFileSync(path.join(process.env.DATA_DIR!, 'uploads', row.id), body)
    return { pageId: page.id, fileId: row.id }
  }
  const get = (user: { cookie: string } | null, id: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET') =>
    app.inject({ method, url: `/files/${id}`, headers: { ...(user ? { cookie: user.cookie } : {}), ...headers } })

  it('answers the first, a middle and the last part with 206, and the whole with its length', async () => {
    const { fileId } = await pageWithFile('Parts')
    const whole = await get(member, fileId)
    assert.equal(whole.statusCode, 200)
    assert.equal(whole.headers['accept-ranges'], 'bytes')
    assert.equal(whole.headers['content-length'], '5000')
    assert.ok(whole.rawPayload.equals(BYTES))
    for (const [range, from, to] of [
      ['bytes=0-999', 0, 999],
      ['bytes=2000-2999', 2000, 2999],
      ['bytes=4500-', 4500, 4999],
      ['bytes=-100', 4900, 4999],
      ['bytes=4990-9000', 4990, 4999],
    ] as const) {
      const r = await get(member, fileId, { range })
      assert.equal(r.statusCode, 206, range)
      assert.equal(r.headers['content-range'], `bytes ${from}-${to}/5000`, range)
      assert.equal(r.headers['content-length'], String(to - from + 1), range)
      assert.ok(r.rawPayload.equals(BYTES.subarray(from, to + 1)), range)
      // a part is as inert as the whole
      assert.equal(r.headers['x-content-type-options'], 'nosniff')
      assert.equal(r.headers['content-security-policy'], "default-src 'none'; sandbox")
      assert.match(String(r.headers['content-disposition']), /^attachment; /)
      assert.equal(r.headers['cache-control'], 'private, no-cache')
    }
  })

  it('refuses a part past the end with 416 and sends the whole for what is not one range', async () => {
    const { fileId } = await pageWithFile('Bad parts')
    const past = await get(member, fileId, { range: 'bytes=5000-' })
    assert.equal(past.statusCode, 416)
    assert.equal(past.headers['content-range'], 'bytes */5000')
    assert.equal(past.rawPayload.length, 0)
    for (const range of ['bytes=9-3', 'bytes=0-1,5-6', 'lines=0-3']) {
      const r = await get(member, fileId, { range })
      assert.equal(r.statusCode, 200, range)
      assert.equal(r.rawPayload.length, 5000, range)
    }
    // a part of another version of the file is not mixed with this one
    assert.equal((await get(member, fileId, { range: 'bytes=0-9', 'if-range': '"other"' })).statusCode, 200)
    assert.equal((await get(member, fileId, { range: 'bytes=0-9', 'if-range': `"${fileId}"` })).statusCode, 206)
    const head = await get(member, fileId, { range: 'bytes=0-9' }, 'HEAD')
    assert.equal(head.statusCode, 200)
    assert.equal(head.headers['content-length'], '5000')
    assert.equal(head.rawPayload.length, 0)
  })

  it('HEAD answers without opening the file', async () => {
    const { fileId } = await pageWithFile('Head', Buffer.alloc(5000, 1))
    const real = fs.createReadStream
    let opened = 0
    fs.createReadStream = ((file: Parameters<typeof real>[0], o: Parameters<typeof real>[1]) => (opened++, real(file, o))) as typeof real
    syncBuiltinESMExports()
    try {
      assert.equal((await get(member, fileId, {}, 'HEAD')).headers['content-length'], '5000')
      assert.equal(opened, 0)
      assert.equal((await get(member, fileId)).rawPayload.length, 5000)
      assert.equal(opened, 1)
    } finally {
      fs.createReadStream = real
      syncBuiltinESMExports()
    }
  })

  it('an empty file', async () => {
    const { fileId } = await pageWithFile('Empty', Buffer.alloc(0))
    assert.equal((await get(member, fileId)).statusCode, 200)
    assert.equal((await get(member, fileId, { range: 'bytes=0-' })).statusCode, 416)
  })

  it('the browser asks before it shows its copy: 304 while allowed, 404 once the page is private', async () => {
    const { pageId, fileId } = await pageWithFile('Revoked')
    const first = await get(member, fileId)
    assert.equal(first.headers['cache-control'], 'private, no-cache')
    const etag = String(first.headers.etag)
    assert.equal(etag, `"${fileId}"`)
    const again = await get(member, fileId, { 'if-none-match': etag })
    assert.equal(again.statusCode, 304)
    assert.equal(again.rawPayload.length, 0)
    assert.equal(again.headers['cache-control'], 'private, no-cache')

    await db.transaction(async (tx) => {
      await bumpAcl(tx, ws.id)
      await tx.update(schema.pages).set({ scope: 'private', ownerId: owner.id }).where(eq(schema.pages.id, pageId))
    })
    for (const [what, headers] of [
      ['whole', {}],
      ['304', { 'if-none-match': etag }],
      ['any copy', { 'if-none-match': '*' }],
      ['part', { range: 'bytes=0-9' }],
      ['part with the validator', { range: 'bytes=0-9', 'if-range': etag }],
      ['past the end', { range: 'bytes=9999-' }],
    ] as [string, Record<string, string>][]) {
      const r = await get(member, fileId, headers)
      assert.equal(r.statusCode, 404, what)
      assert.equal(r.headers.etag, undefined, what)
      assert.equal(r.headers['content-range'], undefined, `${what}: not even the size`)
    }
    assert.equal((await get(owner, fileId, { 'if-none-match': etag })).statusCode, 304, 'the author still may')
  })

  it('a stranger and nobody get the same answer with and without these headers', async () => {
    const { fileId } = await pageWithFile('Strangers')
    const asks: Record<string, string>[] = [{}, { range: 'bytes=0-9' }, { range: 'bytes=9999-' }, { 'if-none-match': `"${fileId}"` }, { 'if-none-match': '*' }]
    for (const headers of asks) {
      const s = await get(stranger, fileId, headers)
      assert.equal(s.statusCode, 404)
      assert.equal(s.headers['content-range'], undefined)
      assert.equal((await get(null, fileId, headers)).statusCode, 401)
    }
  })

  it('public links: parts through the same gate, nothing after the link is gone', async () => {
    const { pageId, fileId } = await pageWithFile('Shared', BYTES, 'image/png')
    const other = await pageWithFile('Not shared')
    const { hashShareToken } = await import('./secretsAtRest')
    const token = randomBytes(24).toString('base64url')
    await db
      .update(schema.pages)
      .set({ shareToken: hashShareToken(token), coverUrl: `/files/${fileId}` })
      .where(eq(schema.pages.id, pageId))
    const getPub = (id: string, headers: Record<string, string> = {}) => pub.inject({ method: 'GET', url: `/api/public/${token}/f/${id}`, headers })
    const part = await getPub(fileId, { range: 'bytes=10-19' })
    assert.equal(part.statusCode, 206)
    assert.equal(part.headers['content-range'], 'bytes 10-19/5000')
    assert.ok(part.rawPayload.equals(BYTES.subarray(10, 20)))
    const etag = `"${fileId}"`
    assert.equal((await getPub(fileId, { 'if-none-match': etag })).statusCode, 304)
    // a file of another page of the workspace: 404 whatever is asked
    for (const headers of [{}, { range: 'bytes=0-9' }, { 'if-none-match': `"${other.fileId}"` }] as Record<string, string>[]) {
      assert.equal((await getPub(other.fileId, headers)).statusCode, 404)
    }
    await db.update(schema.pages).set({ shareToken: null }).where(eq(schema.pages.id, pageId))
    for (const headers of [{}, { range: 'bytes=0-9' }, { 'if-none-match': etag }] as Record<string, string>[]) {
      assert.equal((await getPub(fileId, headers)).statusCode, 404)
    }
  })

  it('public pages link the files they serve, and only those (docs/adr/2804-*)', async () => {
    const { hashShareToken } = await import('./secretsAtRest')
    const mine = await pageWithFile('Host')
    const theirs = await pageWithFile('Elsewhere')
    const fileBlock = (id: string, name: string) => ({ type: 'file', props: { url: `/files/${id}`, name }, children: [] })
    const { blocksToStateBuffer } = await import('./md/convert')
    await db
      .update(schema.pageDocs)
      .set({ state: blocksToStateBuffer([fileBlock(mine.fileId, 'mine.pdf'), fileBlock(theirs.fileId, 'theirs.pdf'), fileBlock('6f9619ff-8b86-4d01-b42d-00cf4fc964ff', 'gone.pdf')] as never) })
      .where(eq(schema.pageDocs.pageId, mine.pageId))
    const token = randomBytes(24).toString('base64url')
    await db.update(schema.pages).set({ shareToken: hashShareToken(token), updatedAt: new Date() }).where(eq(schema.pages.id, mine.pageId))
    const res = await pub.inject({ method: 'GET', url: `/api/public/${token}` })
    assert.equal(res.statusCode, 200, res.body)
    const { html } = res.json() as { html: string }
    assert.ok(html.includes(`data-url="/api/public/${token}/f/${mine.fileId}"`), html)
    assert.ok(html.includes('theirs.pdf') && html.includes('gone.pdf'), 'the names stay')
    assert.ok(!html.includes(theirs.fileId) && !html.includes('6f9619ff'), 'an address that would answer 404 is not given out')
    const status = async (id: string) => (await pub.inject({ method: 'GET', url: `/api/public/${token}/f/${id}` })).statusCode
    assert.equal(await status(mine.fileId), 200)
    assert.equal(await status(theirs.fileId), 404)
    assert.equal(await status('6f9619ff-8b86-4d01-b42d-00cf4fc964ff'), 404)
    // a password goes for the files as well
    const { hashPassword } = await import('./auth')
    await db.update(schema.pages).set({ sharePasswordHash: await hashPassword('pw') }).where(eq(schema.pages.id, mine.pageId))
    for (const headers of [{}, { range: 'bytes=0-9' }, { 'if-none-match': `"${mine.fileId}"` }] as Record<string, string>[]) {
      const r = await pub.inject({ method: 'GET', url: `/api/public/${token}/f/${mine.fileId}`, headers })
      assert.equal(r.statusCode, 401)
      assert.equal(r.headers['content-range'], undefined)
    }
    const unlock = await pub.inject({ method: 'POST', url: `/api/public/${token}/unlock`, payload: { password: 'pw' } })
    const cookie = String(unlock.headers['set-cookie']).split(';')[0]
    const ok = await pub.inject({ method: 'GET', url: `/api/public/${token}/f/${mine.fileId}`, headers: { cookie, range: 'bytes=0-9' } })
    assert.equal(ok.statusCode, 206)
  })

  /** A public page with these blocks. */
  async function shared(title: string, blocks: unknown[]) {
    const { hashShareToken } = await import('./secretsAtRest')
    const page = await h.makeDocPage(ws.id, owner.id, title, blocks as never)
    const token = randomBytes(24).toString('base64url')
    await db.update(schema.pages).set({ shareToken: hashShareToken(token) }).where(eq(schema.pages.id, page.id))
    return { page, token, open: () => pub.inject({ method: 'GET', url: `/api/public/${token}` }) }
  }

  it('thousands of attachments that cannot be opened cost no more than as many that can', async () => {
    const blocks = (url: () => string) => Array.from({ length: 5000 }, () => ({ type: 'file', props: { url: url(), name: 'n' }, children: [] }))
    const time = async (title: string, url: () => string) => {
      const s = await shared(title, blocks(url))
      const t = performance.now()
      const r = await s.open()
      return { ms: performance.now() - t, html: (r.json() as { html: string }).html }
    }
    const plain = await time('External', () => `https://example.com/${randomUUID()}`)
    const dead = await time('Dead', () => `/files/${randomUUID()}`)
    console.log(`5000 attachments: ${Math.round(plain.ms)} ms elsewhere, ${Math.round(dead.ms)} ms not served`)
    assert.equal(dead.html.split('data-content-type="file"').length - 1, 5000)
    assert.ok(!dead.html.includes('data-url='))
    assert.ok(dead.ms < plain.ms * 2 + 2000, 'one pass, not one for every address')
  })

  it('visitors at the same moment share one render', async () => {
    const { publicRenderStats } = await import('./routes/public')
    const s = await shared('At once', Array.from({ length: 300 }, () => ({ type: 'paragraph', content: 'hello', children: [] })))
    await Promise.all(Array.from({ length: 8 }, () => db.execute(sql`select pg_sleep(0.1)`))) // open the pool, so they do arrive together
    const before = publicRenderStats.htmlMisses
    const all = await Promise.all(Array.from({ length: 8 }, s.open))
    assert.deepEqual([...new Set(all.map((r) => r.statusCode))], [200])
    assert.equal(new Set(all.map((r) => (r.json() as { html: string }).html)).size, 1)
    assert.equal(publicRenderStats.htmlMisses - before, 1)
  })

  it('a file id of another workspace looks like one that does not exist', async () => {
    const other = await h.makeWorkspace(stranger)
    const [legacy] = await db.insert(schema.files).values({ workspaceId: other.id, pageId: null, name: 'x', mime: 'text/plain', size: 1, createdBy: stranger.id }).returning({ id: schema.files.id })
    const [ours] = await db.insert(schema.files).values({ workspaceId: ws.id, pageId: null, name: 'y', mime: 'text/plain', size: 1, createdBy: owner.id }).returning({ id: schema.files.id })
    const s = await shared('Guess', [legacy.id, ours.id.toUpperCase(), randomUUID()].map((id) => ({ type: 'file', props: { url: `/files/${id}`, name: 'n' }, children: [] })))
    const { html } = (await s.open()).json() as { html: string }
    assert.equal(html.split('data-url=').length - 1, 1, 'only the file of this workspace keeps its address')
    assert.ok(!html.includes(legacy.id))
  })

  it('parts put together are the file', async () => {
    const big = randomBytes(1_000_003)
    const { fileId } = await pageWithFile('Whole again', big)
    const parts: Buffer[] = []
    for (let at = 0; at < big.length; at += 262_144) parts.push((await get(member, fileId, { range: `bytes=${at}-${at + 262_143}` })).rawPayload)
    const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex')
    assert.equal(sum(Buffer.concat(parts)), sum(big))
  })
})
