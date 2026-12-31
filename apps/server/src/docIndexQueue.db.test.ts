// Many quick writes to one page: one index pass runs and at most one waits, for the newest text, and each
// write is answered after a pass that covers it (docs/adr/2933-*).
// run-tests: db-exclusive (locks a table)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db docIndexQueue
process.env.PUBLIC_URL ||= 'https://notes.example.com/'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import postgres from 'postgres'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] index passes of one page', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const { docIndexStats, flushDocIndex, indexedStamp, scheduleDocIndex } = await import('./docIndexer')
  const { editsTypedBy, editsBy, stepLimit, waitingStepBytes } = await import('./context/attribution')
  const { blocksToStateBuffer } = await import('./md/convert')
  const admin = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
  after(async () => {
    await admin.end()
    await closeDb()
  })

  /** Keeps every pass waiting until the returned function is called. */
  const hold = async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    let lock!: Promise<unknown>
    await new Promise<void>((on) => {
      lock = admin.begin(async (tx) => {
        await tx`LOCK TABLE page_texts IN EXCLUSIVE MODE`
        on()
        await held
      })
    })
    return () => (release(), lock)
  }

  it('twenty writes while the first is indexed make one more pass', async () => {
    const owner = await h.makeUser('Olivia')
    const page = await h.makeDocPage((await h.makeWorkspace(owner)).id, owner.id, 'Doc', [])
    const write = async (i: number) => {
      const state = blocksToStateBuffer([{ type: 'paragraph', content: [{ type: 'text', text: `text ${i}`, styles: {} }] }] as never)
      const [{ s }] = (await db.execute(sql`UPDATE page_docs SET state = ${state}, updated_at = now() WHERE page_id = ${page.id} RETURNING updated_at::text AS s`)) as unknown as { s: string }[]
      return () => scheduleDocIndex(page.id, state, true, s).then(() => answered.push(i))
    }
    const answered: number[] = []
    const writes = []
    for (let i = 0; i <= 20; i++) writes.push(await write(i))

    const release = await hold()
    const before = docIndexStats.runs
    const first = writes[0]()
    await new Promise((r) => setTimeout(r, 200))
    const rest = writes.slice(1).map((w) => w())
    await new Promise((r) => setTimeout(r, 200))
    assert.deepEqual(answered, [], 'nobody is answered before the index')
    await release()
    await first
    const text = async () => ((await db.execute(sql`SELECT text FROM page_texts WHERE page_id = ${page.id}`)) as unknown as { text: string }[])[0].text
    await Promise.all(rest)
    assert.equal(await text(), 'text 20')
    assert.equal(answered.length, 21)
    assert.equal(docIndexStats.runs - before, 2)
    const [{ ok }] = (await db.execute(sql`SELECT i.doc_updated_at = d.updated_at AS ok FROM page_docs d JOIN page_chunk_index i USING (page_id) WHERE page_id = ${page.id}`)) as unknown as { ok: boolean }[]
    assert.ok(ok, 'the index knows which text it has')
  })

  it('typing that is indexed before it is stored does not make the index forget which body it covers', async () => {
    const owner = await h.makeUser('Olivia')
    const page = await h.makeDocPage((await h.makeWorkspace(owner)).id, owner.id, 'Doc', [])
    const body = (text: string) => blocksToStateBuffer([{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }] as never)
    const [{ s }] = (await db.execute(sql`SELECT updated_at::text AS s FROM page_docs WHERE page_id = ${page.id}`)) as unknown as { s: string }[]
    const release = await hold()
    const passes = [scheduleDocIndex(page.id, body('one'), true, null), scheduleDocIndex(page.id, body('two'), true, s), scheduleDocIndex(page.id, body('two, typing'), true, null)]
    await release()
    await Promise.all(passes)
    const [row] = (await db.execute(sql`SELECT t.text, i.doc_updated_at::text AS s FROM page_texts t JOIN page_chunk_index i USING (page_id) WHERE page_id = ${page.id}`)) as unknown as { text: string; s: string }[]
    assert.deepEqual({ ...row }, { text: 'two, typing', s })
    assert.equal(indexedStamp(page.id), null, 'but the text is not that of the body')
  })

  const body = (text: string) => blocksToStateBuffer([{ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }] as never)
  const textOf = async (id: string) => ((await db.execute(sql`SELECT text FROM page_texts WHERE page_id = ${id}`)) as unknown as { text: string }[])[0].text
  const by = (userId: string, via: string) => ({ before: [], now: editsBy({ userId, via }) })

  it('a flush waits for what was stored when it was called, not for what comes after (docs/adr/2937-*)', async () => {
    const owner = await h.makeUser('Olivia')
    const page = await h.makeDocPage((await h.makeWorkspace(owner)).id, owner.id, 'Doc', [])
    const release = await hold()
    const order: string[] = []
    void scheduleDocIndex(page.id, body('one'), true, null, by(owner.id, 'A')).then(() => order.push('one'))
    void scheduleDocIndex(page.id, body('two'), true, null, by(owner.id, 'B')).then(() => order.push('two'))
    let seen = ''
    const flushed = flushDocIndex(page.id).then(async () => {
      order.push('flush')
      seen = await textOf(page.id)
    })
    const last = scheduleDocIndex(page.id, body('three'), true, null, by(owner.id, 'A')).then(() => order.push('three'))
    await release()
    await Promise.all([flushed, last])
    assert.deepEqual(order, ['one', 'two', 'flush', 'three'])
    assert.match(seen, /two|three/)

    // of a pass that runs already
    const again = await hold()
    void scheduleDocIndex(page.id, body('four'), true, null, by(owner.id, 'A'))
    await new Promise((r) => setTimeout(r, 100))
    const four = flushDocIndex(page.id).then(() => textOf(page.id))
    await again()
    assert.equal(await four, 'four')
    await flushDocIndex(page.id)
  })

  it('the bodies that wait on all pages have one limit; the newest of each stays (docs/adr/2937-*)', async () => {
    const owner = await h.makeUser('Olivia')
    const ws = (await h.makeWorkspace(owner)).id
    const pages = await Promise.all([1, 2, 3, 4].map(() => h.makeDocPage(ws, owner.id, 'Doc', [])))
    const was = stepLimit.totalBytes
    const words = Array.from({ length: 4_000 }, () => Math.random().toString(36).slice(2)).join(' ')
    const size = body(words).byteLength
    stepLimit.totalBytes = size * 7
    const release = await hold()
    try {
      const all: Promise<void>[] = []
      for (let i = 0; i < 6; i++) {
        for (const p of pages) all.push(scheduleDocIndex(p.id, body(`${i} ${words}`), true, null, i % 2 ? by(owner.id, 'A') : { before: [], now: editsTypedBy(owner.id) }))
        await new Promise((r) => setTimeout(r, 20))
        assert.ok(waitingStepBytes() <= size * 7.1, `${waitingStepBytes()} of ${size * 7}`)
      }
      assert.ok(waitingStepBytes() > size * 4)
      await release()
      await Promise.all(all)
      for (const p of pages) assert.match(await textOf(p.id), /^5 /)
      assert.equal(waitingStepBytes(), 0)
    } finally {
      stepLimit.totalBytes = was
    }
  })
})
