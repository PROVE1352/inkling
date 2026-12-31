// Attachments of a page deleted forever, when other pages use them (docs/adr/2606-*). Duplicating or
// pasting copies the /files/<id> URL, not the files row, so deleting the original used to delete the
// pictures of every copy.
// The hourly trash purge is global, so this file has a database of its own.
// Run: cd apps/server && DATABASE_URL=postgres://… node --import tsx --test src/fileUses.db.test.ts
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import type { AnyBlock } from './md/convert'
import type { TestUser } from './mcpTools/testHarness'

process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'inkling-file-uses-'))
mkdirSync(path.join(process.env.DATA_DIR, 'uploads'), { recursive: true })
const HAS_DB = !!process.env.DATABASE_URL

describe('[db] files that other pages use outlive their page', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const drop = await (await import('./restrictedMode/restrictedTestKit')).scratchDatabase('fileuses')
  const h = await import('./mcpTools/testHarness')
  const { db } = await import('./db/index')
  const schema = await import('./db/schema')
  const { eq, sql } = await import('drizzle-orm')
  const Y = await import('yjs')
  const collab = await import('./collab')
  const { purgeOldTrash } = await import('./housekeeping')
  const { blocksToStateBuffer } = await import('./md/convert')
  const { createSnapshot } = await import('./snapshotStore')
  const { countWorkspaceStorage } = await import('./quota/storage')
  const { deleteAccount } = await import('./account/deletion')
  const app = await h.buildTestApp()
  after(async () => {
    await collab.destroyCollab()
    await app.close()
    await drop()
  })

  const ann = await h.makeUser('fu-ann')
  const bob = await h.makeUser('fu-bob')
  const cat = await h.makeUser('fu-cat')
  const gil = await h.makeUser('fu-gil') // no member of anything
  const ws = await h.makeWorkspace(ann, [bob, cat])

  const PNG = Buffer.from('89504e470d0a1a0a0000', 'hex')
  const blob = (id: string) => path.join(process.env.DATA_DIR!, 'uploads', id)
  async function addFile(pageId: string, by: TestUser = ann, workspaceId = ws.id): Promise<string> {
    const [row] = await db
      .insert(schema.files)
      .values({ workspaceId, pageId, name: 'a.png', mime: 'image/png', size: PNG.length, createdBy: by.id })
      .returning({ id: schema.files.id })
    writeFileSync(blob(row.id), PNG)
    return row.id
  }
  const image = (id: string) => ({ type: 'image', props: { url: `/files/${id}`, name: 'a.png' } }) as unknown as AnyBlock
  const para = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] }) as unknown as AnyBlock
  type Extra = Parameters<typeof h.makeDocPage>[4]
  const PRIVATE: Extra = { scope: 'private' }
  const page = (blocks: AnyBlock[], by: TestUser = ann, extra: Extra = {}, workspaceId = ws.id) =>
    h.makeDocPage(workspaceId, by.id, 'P', blocks, extra)
  const setBody = (pageId: string, state: Uint8Array) =>
    db.update(schema.pageDocs).set({ state: Buffer.from(state) }).where(eq(schema.pageDocs.pageId, pageId))
  /** A page with one picture of its own. */
  async function original(by: TestUser = ann, extra: Extra = {}) {
    const p = await page([], by, extra)
    const file = await addFile(p.id, by)
    await setBody(p.id, blocksToStateBuffer([para('hello'), image(file)]))
    return { id: p.id, file }
  }
  const call = (u: TestUser, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    app.inject({ method, url, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
  const get = async (u: TestUser, file: string) => (await call(u, 'GET', `/files/${file}`)).statusCode
  async function trash(id: string, by: TestUser = ann) {
    const r = await call(by, 'DELETE', `/api/pages/${id}`)
    assert.ok(r.statusCode < 300, r.body)
  }
  async function purge(id: string, by: TestUser = ann) {
    await trash(id, by)
    const r = await call(by, 'DELETE', `/api/pages/${id}/purge`)
    assert.equal(r.statusCode, 204, r.body)
  }
  const row = async (file: string) => (await db.select().from(schema.files).where(eq(schema.files.id, file)))[0]
  async function assertKept(file: string, pageId: string | null, why: string) {
    const f = await row(file)
    assert.ok(f, `${why}: the row is kept`)
    assert.ok(existsSync(blob(file)), `${why}: the bytes are kept`)
    assert.equal(f.pageId, pageId, `${why}: its page`)
  }
  async function assertGone(file: string, why: string) {
    assert.equal(await row(file), undefined, `${why}: the row is gone`)
    assert.ok(!existsSync(blob(file)), `${why}: the bytes are gone`)
  }

  it('a duplicated page keeps its pictures when the original is deleted forever', async () => {
    const a = await original()
    const r = await call(ann, 'POST', `/api/pages/${a.id}/duplicate`)
    assert.equal(r.statusCode, 200, r.body)
    const copy = (r.json() as { pages: { id: string }[] }).pages[0].id
    await purge(a.id)
    assert.equal(await get(ann, a.file), 200, 'the picture of the copy opens')
    assert.equal(await get(bob, a.file), 200, 'for the other members too')
    await assertKept(a.file, copy, 'copy')
    await purge(copy)
    await assertGone(a.file, 'after the last page that uses it')
  })

  it('a picture in a table cell is a use like an image block (2953)', async () => {
    const cell = (id: string) =>
      ({ type: 'table', content: { type: 'tableContent', rows: [{ cells: [[{ type: 'inlineImage', props: { url: `/files/${id}`, name: 'a.png' } }]] }] } }) as unknown as AnyBlock
    const a = await original()
    const user = await page([para('table'), cell(a.file)])
    await purge(a.id)
    await assertKept(a.file, user.id, 'cell')
    assert.equal(await get(bob, a.file), 200)
    await purge(user.id)
    await assertGone(a.file, 'after the last page that uses it')
  })

  it('the hourly trash purge keeps them too', async () => {
    const a = await original()
    const r = await call(ann, 'POST', `/api/pages/${a.id}/duplicate`)
    const copy = (r.json() as { pages: { id: string }[] }).pages[0].id
    const alone = await original()
    for (const id of [a.id, alone.id]) await trash(id)
    await db.execute(sql`UPDATE pages SET deleted_at = now() - interval '400 days' WHERE id IN (${a.id}, ${alone.id})`)
    assert.equal(await purgeOldTrash(new Date(), () => {}), 2)
    await assertKept(a.file, copy, 'copy')
    await assertGone(alone.file, 'a picture nothing else uses')
  })

  it('every way a page can use a file: V2 body, link, cover, property, canvas, row template, version history, trash', async () => {
    const link = (f: string) => ({ type: 'paragraph', content: [{ type: 'link', href: `/files/${f}`, content: [{ type: 'text', text: 'file', styles: {} }] }] }) as unknown as AnyBlock
    const users: Record<string, (file: string) => Promise<string>> = {
      'V2 body': async (f) => {
        const p = await page([])
        await setBody(p.id, Y.convertUpdateFormatV1ToV2(blocksToStateBuffer([image(f)])))
        return p.id
      },
      link: async (f) => (await page([link(f)])).id,
      cover: async (f) => (await page([], ann, { coverUrl: `/files/${f}` })).id,
      property: async (f) => (await page([], ann, { props: { field: `/files/${f}` } })).id,
      canvas: async (f) => {
        const p = await page([], ann, { kind: 'canvas' })
        const doc = new Y.Doc()
        doc.getMap('cnodes').set('n', { id: 'n', type: 'image', x: 0, y: 0, width: 1, height: 1, url: `/files/${f}` })
        await setBody(p.id, Y.encodeStateAsUpdate(doc))
        return p.id
      },
      'row template': async (f) => {
        const p = await page([], ann, { kind: 'collection' })
        await db.insert(schema.collections).values({ pageId: p.id })
        await db.insert(schema.collectionRowTemplates).values({ collectionId: p.id, name: 'T', state: blocksToStateBuffer([image(f)]) })
        return p.id
      },
      'version history': async (f) => {
        const p = await page([])
        const before = blocksToStateBuffer([image(f)])
        await createSnapshot(p.id, before, 'v', ann.id)
        await setBody(p.id, blocksToStateBuffer([para('no picture any more')]))
        return p.id
      },
      'page in the trash': async (f) => {
        const p = await page([image(f)])
        await trash(p.id)
        return p.id
      },
    }
    for (const [name, use] of Object.entries(users)) {
      const a = await original()
      const p = await use(a.file)
      await purge(a.id)
      await assertKept(a.file, p, name)
    }
  })

  it('deleting a tree whose pages use each other’s files deletes them all', async () => {
    const a = await original()
    const child = await page([image(a.file)], ann, { parentId: a.id })
    await purge(a.id)
    assert.equal((await db.select().from(schema.pages).where(eq(schema.pages.id, child.id))).length, 0)
    await assertGone(a.file, 'only pages of the deleted tree used it')
  })

  it('a page template and copies in two private sections: the file stays with the workspace', async () => {
    const a = await original()
    const r = await call(ann, 'POST', `/api/workspaces/${ws.id}/templates`, { fromPageId: a.id, name: 'Tpl' })
    assert.ok(r.statusCode < 300, r.body)
    await purge(a.id)
    await assertKept(a.file, null, 'template')
    const b = await original()
    await page([image(b.file)], bob, PRIVATE)
    await page([image(b.file)], cat, PRIVATE)
    await purge(b.id)
    await assertKept(b.file, null, 'two private copies')
    assert.equal(await get(cat, b.file), 200)
    assert.equal(await get(gil, b.file), 404, 'nobody outside the workspace')
  })

  it('a private page: its author’s copy keeps the file; a page that names it does not open it to anyone', async () => {
    const a = await original(ann, PRIVATE)
    const copy = await page([image(a.file)], ann, PRIVATE)
    const bobs = await page([image(a.file)], bob, PRIVATE)
    const shared = await page([image(a.file)], bob)
    assert.equal(await get(bob, a.file), 404, 'precondition: bob cannot see it')
    await purge(a.id)
    await assertKept(a.file, copy.id, 'own private copy')
    assert.equal(await get(ann, a.file), 200)
    assert.equal(await get(bob, a.file), 404, 'bob still cannot')
    await purge(copy.id)
    await assertGone(a.file, `only pages of others name it (${bobs.id}, ${shared.id})`)
  })

  it('typing the address, or using it in another workspace, keeps nothing', async () => {
    const a = await original()
    await page([para(`/files/${a.file}`)], bob)
    const other = await h.makeWorkspace(bob)
    await page([image(a.file)], bob, {}, other.id)
    await purge(a.id)
    await assertGone(a.file, 'text and another workspace')
  })

  it('a guest or a public link on the page that uses it gains nothing', async () => {
    const a = await original()
    const p = await page([image(a.file)])
    await db.execute(sql`INSERT INTO page_grants (page_id, user_id, level) VALUES (${p.id}, ${gil.id}, 'edit')`)
    assert.equal(await get(gil, a.file), 404, 'precondition: the guest cannot see it')
    await purge(a.id)
    await assertKept(a.file, null, 'the members keep it')
    assert.equal(await get(bob, a.file), 200)
    assert.equal(await get(gil, a.file), 404, 'the guest still cannot')

    const b = await original()
    await page([image(b.file)], ann, { shareToken: randomUUID() })
    await purge(b.id)
    await assertGone(b.file, 'a page published on its own')

    const folder = await page([], ann, { kind: 'folder', shareToken: randomUUID() })
    const c = await original(ann, { parentId: folder.id })
    const sibling = await page([image(c.file)], ann, { parentId: folder.id })
    await purge(c.id)
    await assertKept(c.file, sibling.id, 'both inside the same published folder')
  })

  it('a use written between the first look and the lock is found, stored or still only in an open document', async () => {
    const { planFiles, purgeWithPlan } = await import('./fileUses')
    const { withTreeLock } = await import('./pageTree')
    const late = await page([para('later')])
    const a = await original()
    await trash(a.id)
    const plan = await planFiles(ws.id, [a.id])
    assert.equal(plan.uses.pages.size, 0)
    await setBody(late.id, blocksToStateBuffer([image(a.file)]))
    await withTreeLock(ws.id, (tx) => purgeWithPlan(tx, [a.id], plan))
    await assertKept(a.file, late.id, 'stored after the first look')

    const b = await original()
    const open = await page([para('open')])
    const conn = await collab.hocuspocus.openDirectConnection(open.id)
    try {
      const live = collab.hocuspocus.documents.get(open.id)!
      const pasted = new Y.Doc()
      Y.applyUpdate(pasted, Y.encodeStateAsUpdate(live))
      const group = pasted.getXmlFragment('document').get(0) as InstanceType<typeof Y.XmlElement>
      const container = new Y.XmlElement('blockContainer')
      container.setAttribute('id', 'pasted-1')
      const img = new Y.XmlElement('image')
      img.setAttribute('url', `/files/${b.file}`)
      container.insert(0, [img])
      group.insert(group.length, [container])
      Y.applyUpdate(live, Y.encodeStateAsUpdate(pasted, Y.encodeStateVector(live)))
      await purge(b.id)
      await assertKept(b.file, open.id, 'only in the open document')
    } finally {
      await conn.disconnect()
    }
  })

  it('a page restored or a file added since the first look: looked at again, not deleted by the old plan', async () => {
    const { planFiles, purgeWithPlan } = await import('./fileUses')
    const { withTreeLock } = await import('./pageTree')
    const a = await original()
    const child = await page([image(a.file)], ann, { parentId: a.id })
    await trash(a.id)
    const plan = await planFiles(ws.id, [a.id])
    await db.update(schema.pages).set({ deletedAt: null, parentId: null }).where(eq(schema.pages.id, child.id))
    await assert.rejects(withTreeLock(ws.id, (tx) => purgeWithPlan(tx, [a.id], plan)))
    assert.ok(await row(a.file), 'rolled back')
    assert.equal((await call(ann, 'DELETE', `/api/pages/${a.id}/purge`)).statusCode, 204)
    await assertKept(a.file, child.id, 'the restored page')
  })

  it('storage: a kept file still counts once, a deleted one no longer', async () => {
    const w = await h.makeWorkspace(ann)
    const make = async () => {
      const p = await page([], ann, {}, w.id)
      const file = await addFile(p.id, ann, w.id)
      await setBody(p.id, blocksToStateBuffer([image(file)]))
      return { id: p.id, file }
    }
    const a = await make()
    const b = await make()
    const copy = await page([image(a.file)], ann, {}, w.id)
    const bytes = async () => (await countWorkspaceStorage(db, w.id)).fileBytes
    const both = await bytes()
    await purge(a.id)
    assert.equal(await bytes(), both)
    await purge(b.id)
    assert.equal(await bytes(), both / 2)
    await purge(copy.id)
    assert.equal(await bytes(), 0)
  })

  it('account deletion: private files go even when a page of someone else names them; shared ones stay', async () => {
    const dan = await h.makeUser('fu-dan')
    await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId: dan.id, role: 'member' })
    const priv = await original(dan, PRIVATE)
    const shared = await original(dan)
    await page([image(priv.file)], bob)
    const r = await deleteAccount(dan.id, { by: 'self' })
    assert.ok(r.deleted)
    await assertGone(priv.file, 'private page of the deleted account')
    await assertKept(shared.file, shared.id, 'shared page of the deleted account')
  })
})
