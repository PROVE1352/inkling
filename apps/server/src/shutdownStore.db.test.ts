// The server stops while other writes hold every place for transactions: what was typed last reaches the
// database (docs/adr/2933-*). The copy of the version before it needs such a place and is left out then, and an index
// pass that waits for one does not keep the next body out.
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db shutdownStore
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.APP_SECRET_KEY ||= 'test-app-secret-key-0123456789-abcdefghij'

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] stopping while every place for a transaction is taken', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('./mcpTools/testHarness')
  const { db, closeDb } = await import('./db/index')
  const { sql } = await import('drizzle-orm')
  const Y = await import('yjs')
  const collab = await import('./collab')
  const { docFromStoredState } = await import('./yState')
  const { createSnapshot, currentSnapshotSource } = await import('./snapshotStore')
  after(() => closeDb())

  /** Ten transactions that end when the returned function is called. */
  async function takeEveryPlace(): Promise<() => Promise<unknown>> {
    let end!: () => void
    const ended = new Promise<void>((r) => (end = r))
    let begun = 0
    const all = Promise.all(
      Array.from({ length: 10 }, () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`SELECT 1`)
          begun++
          await ended
        }),
      ),
    )
    while (begun < 10) await new Promise((r) => setTimeout(r, 5))
    return () => (end(), all)
  }

  for (const [name, leave] of [
    ['a document whose last reader leaves then', false],
    ['one whose last reader left just before: its copy waits already', true],
  ] as const) {
    it(name, { timeout: 30_000 }, async () => {
      const owner = await h.makeUser('Olivia')
      const ws = await h.makeWorkspace(owner)
      const page = await h.makeDocPage(ws.id, owner.id, 'Doc', [{ type: 'paragraph', content: [{ type: 'text', text: 'before', styles: {} }] }] as never)
      const conn = await collab.hocuspocus.openDirectConnection(page.id, {})
      const doc = (conn as unknown as { document: InstanceType<typeof Y.Doc> }).document
      const end = await takeEveryPlace()
      doc.transact(() => doc.getMap('test').set('typed', name))
      let left: Promise<unknown> = Promise.resolve()
      if (leave) {
        left = conn.disconnect()
        await new Promise((r) => setTimeout(r, 300))
      }
      const stopped = collab.destroyCollab()
      if (!leave) left = conn.disconnect()
      const typed = async () => {
        const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${page.id}`)) as unknown as { state: Buffer }[]
        return docFromStoredState(row.state).getMap('test').get('typed')
      }
      // the server gives this step 10 s (index.ts)
      const until = Date.now() + 6_000
      while ((await typed()) !== name && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
      const stored = await typed()
      await end()
      await Promise.all([left, stopped])
      assert.equal(stored, name)
    })
  }

  /** Puts `words` at the start of the text of the page. */
  const type = (doc: InstanceType<typeof Y.Doc>, words: string) => {
    const find = (el: { toArray?: () => unknown[] }): InstanceType<typeof Y.XmlText> | null => {
      if (el instanceof Y.XmlText) return el
      for (const c of el.toArray?.() ?? []) {
        const t = find(c as never)
        if (t) return t
      }
      return null
    }
    find(doc.getXmlFragment('document'))!.insert(0, words)
  }

  it('the index of one edit waits for a place: the next edit is stored, each write answers after its index, the newest text stays', { timeout: 30_000 }, async () => {
    const owner = await h.makeUser('Olivia')
    const ws = await h.makeWorkspace(owner)
    const page = await h.makeDocPage(ws.id, owner.id, 'Doc', [{ type: 'paragraph', content: [{ type: 'text', text: 'v1', styles: {} }] }] as never)
    const conn = await collab.hocuspocus.openDirectConnection(page.id, {})
    await createSnapshot(page.id, (await currentSnapshotSource(page.id))!, null, owner.id) // no copy of the version before is due
    const end = await takeEveryPlace()
    const answered: string[] = []
    const write = (words: string) => conn.transact((doc) => type(doc, words)).then(() => answered.push(words))
    const stored = async (words: string) => {
      const until = Date.now() + 6_000
      for (;;) {
        const [row] = (await db.execute(sql`SELECT state FROM page_docs WHERE page_id = ${page.id}`)) as unknown as { state: Buffer }[]
        if (docFromStoredState(row.state).getXmlFragment('document').toString().includes(words)) return true
        if (Date.now() > until) return false
        await new Promise((r) => setTimeout(r, 50))
      }
    }
    const first = write('first ')
    assert.ok(await stored('first '))
    const second = write('second ')
    const secondStored = await stored('second ')
    const early = [...answered]
    await end()
    await Promise.all([first, second])
    assert.ok(secondStored, 'the second edit is in the database while the index of the first one waits')
    assert.deepEqual(early, [], 'no answer before the index')
    const [{ text }] = (await db.execute(sql`SELECT text FROM page_texts WHERE page_id = ${page.id}`)) as unknown as { text: string }[]
    assert.match(text, /^second first v1/)
    await conn.disconnect()
  })
})
