// Where a file goes when its page is deleted forever and other pages use it (docs/adr/2606-*):
// what counts as a use, and that no placement lets anyone see the file who could not before.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { fileIdsInBytes, filesUsedByState, filesUsedByTemplate, placeFile, type PageAudience } from './fileUses'
import { blocksToStateBuffer } from './md/convert'
import type { AnyBlock } from './md/convert'

const F = randomUUID()
const url = `/files/${F}`
const wanted = new Set([F])
const image = { type: 'image', props: { url, name: 'a.png' } } as unknown as AnyBlock
const text = (t: string) => ({ type: 'paragraph', content: [{ type: 'text', text: t, styles: {} }] }) as unknown as AnyBlock
const link = { type: 'paragraph', content: [{ type: 'link', href: url, content: [{ type: 'text', text: 'the file', styles: {} }] }] } as unknown as AnyBlock
const v2 = (state: Uint8Array) => Y.convertUpdateFormatV1ToV2(state)

describe('what counts as using a file', () => {
  for (const [name, blocks, used] of [
    ['an attachment block', [text('x'), image], true],
    ['a nested attachment block', [{ ...text('x'), children: [image] } as AnyBlock], true],
    ['a link', [link], true],
    ['the address typed as text', [text(`see ${url} there`)], false],
    ['the address as a caption', [{ type: 'image', props: { url: 'https://example.com/a.png', caption: url } } as unknown as AnyBlock], false],
    ['another file', [{ type: 'image', props: { url: `/files/${randomUUID()}` } } as unknown as AnyBlock], false],
  ] as [string, AnyBlock[], boolean][]) {
    it(`${name}: ${used ? 'yes' : 'no'}, in V1 and V2 states`, () => {
      const state = blocksToStateBuffer(blocks)
      assert.equal(filesUsedByState(state, wanted).has(F), used)
      assert.equal(filesUsedByState(v2(state), wanted).has(F), used)
    })
  }

  it('a canvas picture counts, a canvas text node with the address does not', () => {
    const canvas = (node: object) => {
      const doc = new Y.Doc()
      doc.getMap('cnodes').set('n', { id: 'n', ...node })
      return Y.encodeStateAsUpdate(doc)
    }
    for (const enc of [(s: Uint8Array) => s, v2]) {
      assert.ok(filesUsedByState(enc(canvas({ type: 'image', url })), wanted).has(F))
      assert.ok(!filesUsedByState(enc(canvas({ type: 'text', text: url })), wanted).has(F))
    }
  })

  it('a state that names the file and cannot be read counts', () => {
    const broken = Buffer.concat([Buffer.from([1, 200, 7]), Buffer.from(url)])
    assert.ok(fileIdsInBytes(broken, wanted).has(F))
    assert.ok(filesUsedByState(broken, wanted).has(F))
  })

  it('templates: page trees with base64 bodies, and legacy blocks', () => {
    const tree = { v: 2, root: { title: 't', children: [{ title: url, state: blocksToStateBuffer([image]).toString('base64'), children: [] }] } }
    assert.ok(filesUsedByTemplate(tree, wanted).has(F))
    assert.ok(filesUsedByTemplate([image], wanted).has(F))
    assert.ok(!filesUsedByTemplate({ v: 2, root: { title: url, state: blocksToStateBuffer([text(url)]).toString('base64') } }, wanted).has(F))
  })
})

describe('where a used file goes', () => {
  let n = 0
  const page = (p: Partial<PageAudience>): PageAudience => ({ id: `p${++n}`, scope: 'shared', createdBy: 'ann', trashed: false, guests: [], links: [], ...p })
  const to = (from: PageAudience, users: PageAudience[], tpl = false) => {
    const r = placeFile(from, users, tpl)
    return r.to === 'page' ? r.pageId : r.to
  }

  it('from a private page: only to a private page of the same author, live before trashed', () => {
    const from = page({ scope: 'private' })
    const bobs = page({ scope: 'private', createdBy: 'bob' })
    const shared = page({})
    const trashed = page({ scope: 'private', trashed: true })
    const own = page({ scope: 'private' })
    assert.equal(to(from, [bobs, shared]), 'delete')
    assert.equal(to(from, [bobs, shared], true), 'delete')
    assert.equal(to(from, [bobs, trashed, own]), own.id)
    assert.equal(to(from, [trashed, shared]), trashed.id)
    assert.equal(to(page({ scope: 'private', createdBy: null }), [page({ scope: 'private', createdBy: null })]), 'delete')
  })

  it('from a shared page: a shared page first, a further guest or public link disqualifies it', () => {
    const from = page({ guests: ['gil'], links: ['folder'] })
    const same = page({ guests: ['gil'], links: ['folder'] })
    const guest = page({ guests: ['gil', 'hal'] })
    const published = page({ links: ['self'] })
    const priv = page({ scope: 'private', createdBy: 'bob' })
    assert.equal(to(from, [priv, guest, published, same]), same.id)
    assert.equal(to(from, [guest]), 'workspace')
    assert.equal(to(from, [published]), 'delete')
    assert.equal(to(from, [published, priv]), priv.id)
  })

  it('from a shared page, used in several private sections or by a template: every member keeps it', () => {
    const from = page({})
    const bob = page({ scope: 'private', createdBy: 'bob' })
    const cat = page({ scope: 'private', createdBy: 'cat' })
    assert.equal(to(from, [bob]), bob.id)
    assert.equal(to(from, [bob, cat]), 'workspace')
    assert.equal(to(from, [bob], true), 'workspace')
    assert.equal(to(from, [], true), 'workspace')
    const trashed = page({ trashed: true })
    assert.equal(to(from, [trashed]), trashed.id)
    assert.equal(to(from, [trashed, bob]), 'workspace')
    assert.equal(to(from, []), 'delete')
  })
})
