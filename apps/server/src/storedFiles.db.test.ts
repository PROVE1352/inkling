// A file is in its place before its row is made (docs/adr/3190-*): whatever breaks on the way (a killed server, a rename
// that fails, a COMMIT without an answer, a full workspace), no row is left whose file is missing. The database is
// reached through a small proxy that can cut a connection at its COMMIT.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db storedFiles
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'inkling-stored-'))

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fsp from 'node:fs/promises'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { connect, createServer, type Socket } from 'node:net'
import { pathToFileURL } from 'node:url'
import { after, before, describe, it, mock } from 'node:test'
import postgres from 'postgres'

const DIRECT = process.env.DATABASE_URL
const uploads = path.join(process.env.DATA_DIR, 'uploads')
mkdirSync(uploads, { recursive: true })
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** What happens at the next COMMIT that passes. `hold`: ms the COMMIT still takes after the client was cut. */
type AtCommit = { reaches: boolean; hold?: number; then?: () => void }

class Proxy {
  atCommit: AtCommit | null = null
  port = 0
  private sockets = new Set<Socket>()
  private server = createServer((client) => {
    const url = new URL(DIRECT!)
    const up = connect(Number(url.port || 5432), url.hostname)
    for (const s of [client, up]) {
      this.sockets.add(s)
      s.on('error', () => {})
      s.on('close', () => this.sockets.delete(s))
    }
    let cut = false
    let prepared = '' // the name under which this connection knows its COMMIT, once it has sent one
    const isCommit = (d: Buffer) => {
      const s = d.toString('latin1')
      const first = /P[^]{4}([^\0]*)\0commit\0/i.exec(s)
      if (first) prepared = first[1]
      return !!first || /Q[^]{4}commit\0/i.test(s) || (prepared !== '' && s.includes(`\0${prepared}\0`))
    }
    up.on('data', (d) => cut || client.write(d))
    up.on('close', () => client.destroy())
    client.on('close', () => cut || up.destroy())
    client.on('data', (d) => {
      const at = this.atCommit
      if (!isCommit(d) || !at) return void up.write(d)
      this.atCommit = null
      cut = true
      const cutOff = () => (at.then?.(), client.destroy())
      if (!at.reaches) up.destroy()
      if (!at.reaches || at.hold) cutOff()
      if (at.reaches)
        setTimeout(() => {
          up.once('data', () => (at.hold || cutOff(), up.end())) // the answer of the database: it is done
          up.write(d)
        }, at.hold ?? 0)
    })
  })
  /**
   * The port is given up in `refuse` and taken again here. One the system picks for everybody who asks for any (from 32768 on Linux, 49152 on
   * Windows and macOS) was taken by another test meanwhile now and then, and every test from there on failed. So it is one from below those.
   */
  async up() {
    for (let left = this.port ? 1 : 50; ; left--) {
      const port = this.port || 20_000 + Math.floor(Math.random() * 12_000)
      const err = await new Promise<Error | null>((r) => {
        this.server.once('error', r)
        this.server.listen(port, '127.0.0.1', () => (this.server.off('error', r), r(null)))
      })
      if (!err) return void (this.port = port)
      if (left <= 1) throw err
    }
  }
  /** Nobody gets through any more; what was sent on `keep` connections still arrives. */
  refuse() {
    this.server.close()
  }
  down() {
    this.refuse()
    for (const s of this.sockets) s.destroy()
  }
}

describe('[db] a file is in place before its row', { skip: !DIRECT }, async () => {
  if (!DIRECT) return
  const proxy = new Proxy()
  await proxy.up()
  const url = new URL(DIRECT)
  url.host = `127.0.0.1:${proxy.port}`
  process.env.DATABASE_URL = url.href

  const h = await import('./mcpTools/testHarness')
  const { closeDb } = await import('./db/index')
  const { storeFile, strayFiles } = await import('./storedFiles')
  const { importEntries } = await import('./md/importer')
  const { setLimitsForTests } = await import('./limits')
  const admin = postgres(DIRECT, { max: 1, onnotice: () => {} })
  const app = await h.buildTestApp()
  let u: Awaited<ReturnType<typeof h.makeUser>>
  let ws = ''

  before(async () => {
    u = await h.makeUser('files')
    ws = (await h.makeWorkspace(u)).id
  })
  after(async () => {
    await app.close()
    await closeDb()
    await admin.end()
    proxy.down()
    rmSync(process.env.DATA_DIR!, { recursive: true, force: true })
    setTimeout(() => process.exit(), 500).unref()
  })

  /** Rows and files of this test, and which of them have no counterpart. */
  async function state() {
    const rows = (await admin`SELECT f.id FROM files f WHERE workspace_id = ${ws}`).map((r) => r.id as string)
    const disk = readdirSync(uploads)
    const kept = disk.filter((n) => !n.startsWith('.'))
    return {
      rows: rows.length,
      rowsWithoutFile: rows.filter((id) => !kept.includes(id)),
      filesWithoutRow: kept.filter((id) => !rows.includes(id)),
      temps: disk.filter((n) => n.startsWith('.')),
    }
  }
  /** Runs `fn` and says how many rows it added; there is never a row without its file. */
  async function adds(fn: () => Promise<unknown>) {
    const a = await state()
    await fn()
    const b = await state()
    assert.deepEqual(b.rowsWithoutFile, [], 'no row without its file')
    return { rows: b.rows - a.rows, files: b.filesWithoutRow.length - a.filesWithoutRow.length, temps: b.temps.length - a.temps.length }
  }
  const NOTHING = { rows: 0, files: 0, temps: 0 }
  const row = (name = 'a.txt') => ({ workspaceId: ws, name, mime: 'text/plain', size: 3, createdBy: u.id })
  const store = () => storeFile((tmp) => fsp.writeFile(tmp, 'abc'), row())
  const upload = (text: string) =>
    app.inject({
      method: 'POST',
      url: `/api/files?workspaceId=${ws}`,
      headers: { cookie: u.cookie, 'content-type': 'multipart/form-data; boundary=xBx' },
      payload: `--xBx\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n${text}\r\n--xBx--\r\n`,
    })
  /** The renames that `fails` picks fail with `code`, for the whole process. */
  async function withBrokenRename<T>(code: string, fails: (from: string, to: string) => boolean, fn: () => Promise<T>): Promise<T> {
    const real = fsp.rename
    const m = mock.method(fsp, 'rename', async (from: string, to: string) => {
      if (fails(from, to)) throw Object.assign(new Error(`${code}: rename`), { code, syscall: 'rename' })
      return real(from, to)
    })
    syncBuiltinESMExports()
    try {
      return await fn()
    } finally {
      m.mock.restore()
      syncBuiltinESMExports()
    }
  }

  it('an upload has its row and its bytes; twelve at once too', async () => {
    const texts = Array.from({ length: 12 }, (_, i) => `text ${i} `.repeat(i + 1))
    const got = await adds(async () => {
      const all = await Promise.all(texts.map(upload))
      for (const [i, r] of all.entries()) {
        assert.equal(r.statusCode, 200, r.body)
        assert.equal(readFileSync(path.join(uploads, r.json().file.id), 'utf8'), texts[i])
      }
    })
    assert.deepEqual(got, { rows: 12, files: 0, temps: 0 })
  })

  it('a rename that fails, onto a full disk or another drive, leaves neither a row nor a file', async () => {
    for (const code of ['EIO', 'ENOSPC', 'EXDEV']) {
      const got = await adds(() =>
        withBrokenRename(code, () => true, async () => assert.equal((await upload('x')).statusCode, 500)),
      )
      assert.deepEqual(got, NOTHING, code)
    }
  })

  it('a full workspace and a row the database refuses leave nothing', async () => {
    const restore = setLimitsForTests({ workspaceStorageMb: 1 })
    try {
      const got = await adds(async () => {
        const r = await upload('y'.repeat(1024 * 1024 + 1))
        assert.equal(r.statusCode, 413, r.body)
        // the limit is found inside the transaction only, when others filled the workspace meanwhile
        const { keepFile, tempUploadPath } = await import('./storedFiles')
        const tmp = tempUploadPath()
        writeFileSync(tmp, 'abc')
        await assert.rejects(keepFile(tmp, row(), async () => Promise.reject(new Error('full'))), /full/)
      })
      assert.deepEqual(got, NOTHING)
    } finally {
      restore()
    }
    const gone = await adds(() => assert.rejects(storeFile((tmp) => fsp.writeFile(tmp, 'abc'), { ...row(), pageId: randomUUID() })))
    assert.deepEqual(gone, NOTHING)
  })

  it('bytes that cannot be written leave nothing', async () => {
    const got = await adds(() =>
      assert.rejects(storeFile(async (tmp) => (await fsp.writeFile(tmp, 'ab'), Promise.reject(new Error('disk full'))), row()), /disk full/),
    )
    assert.deepEqual(got, NOTHING)
  })

  it('a COMMIT that never arrived: an error, no row, no file', async () => {
    const got = await adds(async () => {
      proxy.atCommit = { reaches: false }
      await assert.rejects(store())
      assert.equal(proxy.atCommit, null, 'the COMMIT was cut')
    })
    assert.deepEqual(got, NOTHING)
  })

  it('a COMMIT that was done but not answered: the upload is done', async () => {
    const got = await adds(async () => {
      proxy.atCommit = { reaches: true }
      const id = await store()
      assert.equal(proxy.atCommit, null, 'the answer was cut')
      assert.equal(readFileSync(path.join(uploads, id), 'utf8'), 'abc')
    })
    assert.deepEqual(got, { rows: 1, files: 0, temps: 0 })
  })

  it('a COMMIT that is still on its way when the connection is gone is waited for', async () => {
    const got = await adds(async () => {
      proxy.atCommit = { reaches: true, hold: 1200 }
      const t0 = Date.now()
      await store()
      assert.ok(Date.now() - t0 >= 1000, 'waited for the transaction that was ending')
    })
    assert.deepEqual(got, { rows: 1, files: 0, temps: 0 })
  })

  it('a database that cannot be asked: an error, and the file stays because its row may be there', async () => {
    const got = await adds(async () => {
      let done = false
      proxy.atCommit = { reaches: true, then: () => (proxy.refuse(), (done = true)) }
      const failed = assert.rejects(store())
      for (const end = Date.now() + 5000; !done && Date.now() < end; ) await sleep(5)
      proxy.down()
      await failed
      await proxy.up()
    })
    assert.deepEqual(got, { rows: 1, files: 0, temps: 0 }, 'the row is there and so is its file')
  })

  it('a server killed on the way leaves at most a file nobody names', async () => {
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
    const at = (rel: string) => JSON.stringify(pathToFileURL(path.resolve(process.cwd(), rel)).href)
    const code = `
      import fsp from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      const real = fsp.rename, die = async () => { process.kill(process.pid, 'SIGKILL'); await new Promise(() => {}) }
      const stage = process.env.STAGE
      if (stage === 'written') fsp.rename = die
      if (stage === 'placed') fsp.rename = async (a, b) => { await real(a, b); await die() }
      syncBuiltinESMExports()
      const { storeFile } = await import(${at('src/storedFiles.ts')})
      await storeFile((tmp) => fsp.writeFile(tmp, 'abc'), JSON.parse(process.env.ROW))
      process.exit(0)`
    const run = async (stage: string, arm?: (kill: () => void) => void) => {
      const c = spawn(process.execPath, ['--import', tsx, '--input-type=module', '-e', code], {
        cwd: process.cwd(),
        env: { ...process.env, STAGE: stage, ROW: JSON.stringify(row()) },
        stdio: ['ignore', 'ignore', 'pipe'],
      })
      let said = ''
      c.stderr!.on('data', (d) => (said += d))
      arm?.(() => c.kill('SIGKILL'))
      const [exit, signal] = await new Promise<[number | null, string | null]>((r) => c.once('exit', (...a) => r(a)))
      assert.ok(signal === 'SIGKILL' || (process.platform === 'win32' && exit === 1 && !said.includes('Error')), `${stage}: ${exit} ${signal} ${said}`)
      await sleep(200) // the end of the connection reaches the database
    }
    assert.deepEqual(await adds(() => run('written')), { rows: 0, files: 0, temps: 1 })
    assert.deepEqual(await adds(() => run('placed')), { rows: 0, files: 1, temps: 0 })
    assert.deepEqual(await adds(() => run('committing', (then) => (proxy.atCommit = { reaches: false, then }))), { rows: 0, files: 1, temps: 0 })
    assert.deepEqual(await adds(() => run('committed', (then) => (proxy.atCommit = { reaches: true, then }))), { rows: 1, files: 0, temps: 0 })
  })

  it('the admin status counts files without a row once they are an hour old, and leaves them', async () => {
    const was = await strayFiles()
    const id = randomUUID()
    writeFileSync(path.join(uploads, id), '12345')
    assert.deepEqual(await strayFiles(), was, 'a new one may be waiting for its row')
    const old = new Date(Date.now() - 2 * 3_600_000)
    utimesSync(path.join(uploads, id), old, old)
    assert.deepEqual(await strayFiles(), { files: was.files + 1, bytes: was.bytes + 5 })
    assert.ok(readdirSync(uploads).includes(id))
  })

  describe('an import', () => {
    const src = path.join(process.env.DATA_DIR!, 'src')
    const entry = (name: string, text: string, over: object = {}) => {
      const file = path.join(src, randomUUID())
      mkdirSync(src, { recursive: true })
      writeFileSync(file, text)
      return { name, dir: false, size: text.length, readBuffer: () => fsp.readFile(file), readText: () => fsp.readFile(file, 'utf8'), ...over }
    }
    const moved = (name: string, text: string) => {
      const file = path.join(src, randomUUID())
      return entry(name, text, { moveTo: (dest: string) => fsp.rename(file, dest), readBuffer: () => assert.fail('moved, not read'), sha256: async () => (writeFileSync(file, text), text) })
    }
    const run = (entries: ReturnType<typeof entry>[]) => importEntries({ workspaceId: ws, parentId: null, scope: 'shared', userId: u.id, role: 'owner', entries } as never)
    const md = () => entry('Note.md', '![](assets/1.png) ![](assets/2.png)')

    it('stores what is copied and what is moved', async () => {
      const got = await adds(() => run([entry('assets/1.png', 'one'), moved('assets/2.png', 'two'), md()]))
      assert.deepEqual(got, { rows: 2, files: 0, temps: 0 })
    })

    it('from another drive (EXDEV), or a file that cannot be read: an error, and the attachments before it are gone too', async () => {
      const other = await adds(() =>
        withBrokenRename('EXDEV', (from) => from.startsWith(src), () => assert.rejects(run([entry('assets/1.png', 'one'), moved('assets/2.png', 'two'), md()]), { code: 'EXDEV' })),
      )
      assert.deepEqual(other, NOTHING)
      const unread = await adds(() => assert.rejects(run([entry('assets/1.png', 'one'), entry('assets/2.png', 'two', { readBuffer: () => Promise.reject(new Error('unread')) }), md()]), /unread/))
      assert.deepEqual(unread, NOTHING)
    })

    it('that cannot take its rows back leaves their files as well', async () => {
      const got = await adds(async () => {
        const last = entry('assets/2.png', 'two', { readBuffer: async () => (proxy.down(), Promise.reject(new Error('database gone'))) })
        await assert.rejects(run([entry('assets/1.png', 'one'), last, md()]), /database gone/)
        await proxy.up()
      })
      assert.deepEqual(got, { rows: 1, files: 0, temps: 0 })
    })
  })
})
