// Vault sync and `inklingctl pull` when a person hides pages from AI connections (docs/adr/2761-*): the token
// no longer gets those pages, and their files in the vault are neither deleted nor uploaded again as new pages.
// The real CLI runs against a listening test server.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/routes/vaultSyncHidden.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-vsynchidden-${process.pid}`

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] vault sync and pages hidden from AI', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { db, closeDb } = await import('../db/index')
  const schema = await import('../db/schema')
  const { and, eq, isNull } = await import('drizzle-orm')
  const { createApiToken } = await import('../apiTokens')
  const collab = await import('../collab')
  const Fastify = (await import('fastify')).default
  const { AppError } = await import('../errors')
  const { ZodError } = await import('zod')

  const app = Fastify()
  await app.register(import('@fastify/cookie'))
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: { ...(err.details ?? {}), code: err.code, message: err.message } })
    if (err instanceof ZodError) return reply.code(400).send({ error: { code: 'VALIDATION', message: err.issues[0]?.message ?? 'invalid' } })
    console.error(err)
    return reply.code(500).send({ error: { code: 'INTERNAL', message: String(err) } })
  })
  await app.register(
    async (api) => {
      await (await import('./workspaces')).registerWorkspaceRoutes(api)
      await (await import('./context')).registerContextRoutes(api)
      await (await import('./sync')).registerSyncRoutes(api)
      await (await import('./pages')).registerPageRoutes(api)
      await (await import('./exportImport')).registerExportImportRoutes(api)
      await (await import('./aiAccess')).registerAiAccessRoutes(api)
      await (await import('./sidebarOrder')).registerSidebarOrderRoutes(api)
    },
    { prefix: '/api' },
  )
  await app.listen({ port: 0, host: '127.0.0.1' })
  const addr = app.server.address()
  const server = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`

  const require = createRequire(import.meta.url)
  const tsxCli = require.resolve('tsx/cli')
  const here = path.dirname(fileURLToPath(import.meta.url))
  const cliEntry = path.resolve(here, '../../../cli/src/index.ts')

  type U = Awaited<ReturnType<typeof h.makeUser>>
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] })
  const heading = (text: string) => ({ type: 'heading', props: { level: 2 }, content: [{ type: 'text', text, styles: {} }] })
  let alice: U
  let wsId: string
  let home: string
  let token: string
  const scratch: string[] = []

  before(async () => {
    alice = await h.makeUser('Alice')
    wsId = (await h.makeWorkspace(alice)).id
    token = (await createApiToken(alice.id, { name: 'vault', expiresInDays: null, access: 'write', range: { kind: 'all' } })).secret
    home = await mkdtemp(path.join(tmpdir(), 'inkling-vsync-home-'))
    scratch.push(home)
  })

  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await closeDb()
    for (const d of scratch) await rm(d, { recursive: true, force: true })
  })

  /** Runs the real CLI with a personal API token, as people set it up for a vault. */
  function cli(args: string[]): Promise<{ code: number; out: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [tsxCli, cliEntry, ...args, '--server', server, '--workspace', wsId], {
        env: { ...process.env, HOME: home, INKLING_TOKEN: token },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (b) => (out += String(b)))
      child.stderr.on('data', (b) => (out += String(b)))
      child.on('error', reject)
      child.on('close', (code) => resolve({ code: code ?? -1, out }))
    })
  }

  const req = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url: `/api${url}`, headers: { cookie: alice.cookie }, ...(payload !== undefined ? { payload: payload as object } : {}) })

  async function newVault(): Promise<string> {
    const v = await mkdtemp(path.join(tmpdir(), 'inkling-vsync-vault-'))
    scratch.push(v)
    return v
  }

  const files = async (dir: string) => (await readdir(dir, { recursive: true })).map(String).filter((f) => f.endsWith('.md') && !f.startsWith('.inkling')).sort()
  const live = async () =>
    (await db.select({ title: schema.pages.title }).from(schema.pages).where(and(eq(schema.pages.workspaceId, wsId), isNull(schema.pages.deletedAt)))).map((p) => p.title).sort()
  const hide = async (id: string, level: string | null = 'none') => {
    const r = await req('PUT', `/pages/${id}/ai-access`, { level })
    assert.equal(r.statusCode, 200, r.body)
  }

  it('files of pages hidden after a sync stay in the vault, edited or not, and make no new pages', async () => {
    const open = await h.makeDocPage(wsId, alice.id, 'Open', [para('open text')] as never)
    const still = await h.makeDocPage(wsId, alice.id, 'Still', [para('still text')] as never)
    const edited = await h.makeDocPage(wsId, alice.id, 'Edited', [para('edited text')] as never)
    const parent = await h.makeDocPage(wsId, alice.id, 'Parent', [para('parent text')] as never)
    const kid = await h.makeDocPage(wsId, alice.id, 'Kid', [para('kid text')] as never)
    assert.equal((await req('PATCH', `/pages/${kid.id}`, { parentId: parent.id })).statusCode, 200)
    const vault = await newVault()
    const first = await cli(['sync', vault])
    assert.equal(first.code, 0, first.out)
    const before = await files(vault)
    assert.equal(before.length, 5, before.join(', '))
    const kidFile = before.find((f) => f.endsWith('Kid.md'))!
    const pagesBefore = await live()

    for (const p of [still, edited, parent]) await hide(p.id)
    const text = await readFile(path.join(vault, 'Edited.md'), 'utf8')
    await writeFile(path.join(vault, 'Edited.md'), `${text}\nwritten in the vault\n`)
    await writeFile(path.join(vault, path.dirname(kidFile), 'New beside.md'), 'a note beside hidden ones\n')
    // a page anyone sees that takes the title of a hidden one must not land on its file
    await h.makeDocPage(wsId, alice.id, 'Still', [para('another page called still')] as never)

    for (const round of [1, 2]) {
      const r = await cli(['sync', vault])
      assert.equal(r.code, 0, r.out)
      const now = await files(vault)
      for (const f of before) assert.ok(now.includes(f), `round ${round}: ${f} is gone (${r.out})`)
      assert.match(await readFile(path.join(vault, 'Still.md'), 'utf8'), /still text/)
      assert.match(await readFile(path.join(vault, 'Edited.md'), 'utf8'), /written in the vault/)
      assert.deepEqual(await live(), [...pagesBefore, 'Still'].sort(), `round ${round}: ${r.out}`)
      assert.equal(await stat(path.join(vault, '.inkling', 'trash')).catch(() => null), null, 'nothing went to the trash')
    }

    // a hidden page that goes to the trash is not named, and its note stays
    assert.equal((await req('DELETE', `/pages/${still.id}`)).statusCode, 204)
    const feed = await app.inject({ method: 'GET', url: `/api/workspaces/${wsId}/sync/changes?withheld=1&since=${encodeURIComponent(new Date(0).toISOString())}`, headers: { authorization: `Bearer ${token}` } })
    assert.equal(feed.statusCode, 200, feed.body)
    for (const p of [still, edited, parent, kid]) assert.ok(!feed.body.includes(p.id), feed.body.slice(0, 400))
    const quiet = await cli(['sync', vault])
    assert.equal(quiet.code, 0, quiet.out)
    assert.match(await readFile(path.join(vault, 'Still.md'), 'utf8'), /still text/)
    assert.equal((await req('POST', `/pages/${still.id}/restore`, {})).statusCode, 200)

    // a page really deleted is still taken away
    assert.equal((await req('DELETE', `/pages/${open.id}`)).statusCode, 204)
    const gone = await cli(['sync', vault])
    assert.equal(gone.code, 0, gone.out)
    assert.ok(!(await files(vault)).includes('Open.md'), gone.out)

    // opened again: the sync goes on where it was, with the edit made meanwhile
    for (const p of [still, edited, parent]) await hide(p.id, null)
    const back = await cli(['sync', vault])
    assert.equal(back.code, 0, back.out)
    const titles = await live()
    assert.equal(titles.filter((t) => t === 'Edited').length, 1, titles.join(', '))
    assert.equal(titles.filter((t) => t === 'Kid').length, 1, titles.join(', '))
    const md = (await req('POST', `/workspaces/${wsId}/sync/read`, { ids: [edited.id] })).json().pages[0].markdown as string
    assert.match(md, /written in the vault/)
  })

  it('a CLI from before 0.29 is told to update instead of getting a list it would misread', async () => {
    const secret = await h.makeDocPage(wsId, alice.id, 'Secret', [para('x')] as never)
    const ask = (q: string) => app.inject({ method: 'GET', url: `/api/workspaces/${wsId}/sync/changes${q}`, headers: { authorization: `Bearer ${token}` } })
    const plain = await ask('')
    assert.equal(plain.statusCode, 200, plain.body)
    assert.equal(plain.json().complete, true)
    await hide(secret.id)
    const old = await ask('')
    assert.equal(old.statusCode, 409, old.body)
    assert.equal(old.json().error.code, 'SYNC_CLIENT_OUTDATED')
    const now = await ask('?withheld=1')
    assert.equal(now.statusCode, 200)
    assert.equal(now.json().complete, false)
    assert.ok(!now.body.includes(secret.id))
    await hide(secret.id, null)
  })

  it('sync/read gives a read-only token nothing of a hidden page or section, not even that it is hidden', async () => {
    const box = await h.makeDocPage(wsId, alice.id, 'Read box', [para('box')] as never)
    const seen = await h.makeDocPage(wsId, alice.id, 'Read seen', [para('seen text')] as never)
    const secret = await h.makeDocPage(wsId, alice.id, 'Read secret', [para('secret text')] as never)
    const under = await h.makeDocPage(wsId, alice.id, 'Read under line', [para('line text')] as never)
    for (const p of [seen, under]) assert.equal((await req('PATCH', `/pages/${p.id}`, { parentId: box.id })).statusCode, 200)
    const ro = (await createApiToken(alice.id, { name: 'reader', expiresInDays: null, access: 'read', range: { kind: 'all' } })).secret
    const nobody = '00000000-0000-4000-8000-000000000000'
    const read = (ids: string[]) => app.inject({ method: 'POST', url: `/api/workspaces/${wsId}/sync/read`, headers: { authorization: `Bearer ${ro}` }, payload: { ids } })
    const all = await read([seen.id, secret.id, under.id])
    assert.equal(all.statusCode, 200, all.body)
    assert.equal(all.json().pages.length, 3)
    await hide(secret.id)
    assert.equal((await req('PUT', `/pages/${under.id}/divider`, { on: true })).statusCode, 200)
    const line = await req('PUT', `/pages/${under.id}/ai-access`, { target: 'section', level: 'none' })
    assert.equal(line.statusCode, 200, line.body)
    const now = (await read([seen.id, secret.id, under.id, nobody])).json() as { pages: { id: string }[]; missing: string[] }
    assert.deepEqual(now.pages.map((p) => p.id), [seen.id])
    assert.deepEqual(now.missing, [secret.id, under.id, nobody])
    assert.ok(!JSON.stringify(now).includes('secret text') && !JSON.stringify(now).includes('line text'))
  })

  it('pull keeps the local files the export left out', async () => {
    const seen = await h.makeDocPage(wsId, alice.id, 'Pull open', [para('v1')] as never)
    const secret = await h.makeDocPage(wsId, alice.id, 'Pull secret', [para('local copy')] as never)
    const vault = await newVault()
    await writeFile(path.join(home, '.inkling.json'), JSON.stringify({ server }))
    const pull = () => cli(['pull', '--vault', vault, '--subdir', 'copy'])
    const first = await pull()
    assert.equal(first.code, 0, first.out)
    const dir = path.join(vault, 'copy', (await readdir(path.join(vault, 'copy')))[0])
    assert.ok((await files(dir)).includes('Pull secret.md'), first.out)
    await hide(secret.id)
    assert.equal((await req('PATCH', `/pages/${seen.id}`, { title: 'Pull open 2' })).statusCode, 200)
    const again = await pull()
    assert.equal(again.code, 0, again.out)
    const now = await files(dir)
    assert.ok(now.includes('Pull open 2.md') && now.includes('Pull secret.md'), `${now.join(', ')}\n${again.out}`)
    assert.match(await readFile(path.join(dir, 'Pull secret.md'), 'utf8'), /local copy/)
    await hide(secret.id, null)
  })
})
