// A text with half of an emoji in it is saved (jsonBody.ts, md/editor.ts), where it used to be answered with 500: in a page, a section, a suggestion, a
// comment, in cells, names of properties and options, filters of views, and the name of a workspace.
// Run: cd apps/server && DATABASE_URL=postgres://… npx tsx --test src/md/wellFormed.db.test.ts
process.env.PUBLIC_URL ||= 'https://notes.example.com/'
process.env.DATA_DIR ||= `${process.env.TMPDIR || '/tmp'}/inkling-wellformed-${process.pid}`

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'

const HAS_DB = !!process.env.DATABASE_URL

describe('[db] a text with half of an emoji is saved', { skip: !HAS_DB }, async () => {
  if (!HAS_DB) return
  const h = await import('../mcpTools/testHarness')
  const { closeDb } = await import('../db/index')
  const app = await h.buildTestApp()
  after(async () => {
    await (await import('../collab')).destroyCollab()
    await app.close()
    await closeDb()
  })
  const setup = async () => {
    const u = await h.makeUser('half')
    const ws = (await h.makeWorkspace(u)).id
    const agent = await h.connectMcp(app, u, await h.mintToken(u, 'notes', 'Agent'))
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object) => {
      const r = await app.inject({ method, url: `/api${url}`, headers: { cookie: u.cookie }, ...(payload ? { payload } : {}) })
      assert.ok(r.statusCode < 300, `${url} ${r.statusCode} ${r.body}`)
      return r.json()
    }
    const ok = async (name: string, args: Record<string, unknown>) => {
      const r = await agent.tool(name, args)
      assert.equal(r.isError, false, `${name}: ${r.text}`)
      return r.text
    }
    return { ws, agent, call, ok }
  }
  it('a database: cells, names, options, views, by a person and by an agent; a version read before still fits', async () => {
    const { ws, agent, call, ok } = await setup()
    const made = await ok('create_collection', { workspaceId: ws, title: 'T \ud83d', fields: [{ name: 'Name \udc00', type: 'text' }, { name: 'State', type: 'select', options: ['a \ud83d', 'b'] }] })
    const id = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/.exec(made)![0]
    const read = async () => call('GET', `/pages/${id}/collection`)
    const fields = (await read()).collection.fields as { id: string; name: string; type: string; options?: { id: string; name: string }[] }[]
    const [text, state] = [fields.find((f) => f.type === 'text')!, fields.find((f) => f.type === 'select')!]
    assert.deepEqual([text.name, state.options!.map((o) => o.name)], ['Name \ufffd', ['a \ufffd', 'b']])

    await ok('create_rows', { collectionId: id, rows: [{ Title: 'one \udc00', [text.name]: 'x \udc00' }] })
    const row = (await read()).rows.find((r: { title: string }) => r.title === 'one \ufffd')
    assert.equal(row.props[text.id], 'x \ufffd')
    await call('PATCH', `/pages/${row.id}/props`, { props: { [text.id]: 'by hand \ud83d' } })
    const version = async () => (await call('GET', `/pages/${row.id}/row?raw=1`)).row.version as string
    const v = await version()
    await ok('update_row', { rowId: row.id, baseVersion: v, properties: { [text.name]: 'by agent \udc00' } })
    const late = await agent.tool('update_row', { rowId: row.id, baseVersion: v, properties: { [text.name]: 'late' } })
    assert.equal(late.isError, true, 'a version that is not the last one is still refused')
    // the same value again: what is compared is what is stored
    await ok('update_row', { rowId: row.id, baseVersion: await version(), properties: { [text.name]: 'by agent \udc00' } })
    assert.equal((await read()).rows.find((r: { id: string }) => r.id === row.id).props[text.id], 'by agent \ufffd')

    await call('PUT', `/pages/${id}/collection/fields`, { fields: fields.map((f) => (f.id === state.id ? { ...f, name: 'State \udc00', options: [...f.options!, { id: 'c', name: 'c \udc00', color: 'red' }] } : f)) })
    const { view } = await call('POST', `/pages/${id}/collection/views`, { name: 'V \udc00', type: 'table', config: { search: 'q \udc00', filters: [{ fieldId: text.id, op: 'contains', value: 'w \ud83d' }] } })
    assert.match(JSON.stringify(view), /V \ufffd/)
    await call('PATCH', `/collection-views/${view.id}`, { config: { filters: [{ fieldId: text.id, op: 'contains', value: 'z \udc00' }] } })
    await call('PATCH', `/workspaces/${ws}`, { name: 'W \ud83d' })
    await agent.close()
  })
  it('the whole page, and a section by an agent, written and suggested; find and a version read before still fit', async () => {
    const { ws, agent, call, ok } = await setup()
    const id = (await call('POST', '/pages', { workspaceId: ws, kind: 'doc', title: 'Half' })).page.id as string
    await call('POST', `/pages/${id}/content`, { mode: 'replace', markdown: '## One\n\n한글 \udc00\udc00 👩‍👩‍👧\n\n## Two\n\nx' })
    assert.match((await agent.tool('read_page', { pageId: id })).text, /한글 \ufffd\ufffd 👩‍👩‍👧/)
    for (const suggest of [false, true]) {
      const r = await agent.tool('patch_section', { pageId: id, section: 'Two', mode: 'append', markdown: `cut \udc00\udc00 ${suggest}`, suggest })
      assert.equal(r.isError, false, r.text)
    }
    await ok('patch_section', { pageId: id, section: 'Two', mode: 'replace', find: 'cut \udc00\udc00 false', markdown: 'found \udc00' })
    const seen = /v=([0-9a-f]+)/.exec(await ok('read_page', { pageId: id, section: 'One' }))![1]
    await ok('patch_section', { pageId: id, section: 'One', mode: 'replace', baseVersion: seen, markdown: '## One\n\nnew \ud83d' })
    assert.match(await ok('read_page', { pageId: id }), /new \ufffd[\s\S]*found \ufffd/)
    const [s] = (await call('GET', `/pages/${id}/suggestions?preview=1`)).suggestions
    assert.match(s.preview.after, /cut \ufffd\ufffd true/)
    await call('POST', `/pages/${id}/comments`, { blockId: 'b1', body: 'half \udc00 of it' })
    await agent.close()
  })
})
