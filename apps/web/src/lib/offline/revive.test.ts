// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Bringing kept edits back (docs/adr/3044-*): own paragraphs return, deleted ones stay deleted, twice is once.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { paragraph, seedDoc } from './newPages'
import { append, missingBlocks, revive } from './revive'

const lines = (doc) => doc.getXmlFragment('document').toString().replace(/<\/paragraph>/g, '\n').replace(/<[^>]*>/g, '').split('\n').slice(0, -1)
const group = (doc) => doc.getXmlFragment('document').get(0)
const textAt = (doc, i) => group(doc).get(i).get(0).get(0)

/** the page as both sides knew it, the server's side and this device's copy */
function split(...base) {
  let n = 0
  const page = seedDoc(base, () => `b${n++}`)
  const kept = new Y.Doc()
  Y.applyUpdate(kept, Y.encodeStateAsUpdate(page))
  return { page, kept, mine: new Set([kept.clientID]) }
}
const add = (doc, at, id, text) => group(doc).insert(at, [paragraph(text, id)])

describe('revive', () => {
  it('a new paragraph goes back beside its neighbour, although the page was rewritten around it', () => {
    const { page, kept, mine } = split('one', 'two', 'three')
    add(kept, 2, 'new', 'mine')
    textAt(page, 0).insert(3, ' (theirs)')
    group(page).delete(2, 1)
    assert.deepEqual(revive(page, kept, mine), { added: 1, clashes: [] })
    assert.deepEqual(lines(page), ['one (theirs)', 'two', 'mine'], 'and "three" stays deleted')
  })

  it('a new line that holds only a picture moved out of a table is worth a place (2953)', () => {
    const { page, kept, mine } = split('one')
    add(kept, 1, 'pic', '')
    const image = new Y.XmlElement('inlineImage')
    image.setAttribute('url', '/files/00000000-0000-4000-8000-000000000000')
    group(kept).get(1).get(0).push([image])
    assert.deepEqual(revive(page, kept, mine), { added: 1, clashes: [] })
    assert.match(page.getXmlFragment('document').toString(), /<inlineimage/i)
  })

  it('done twice, or with the edits already there, it adds nothing', () => {
    const { page, kept, mine } = split('one')
    add(kept, 1, 'n1', 'first')
    add(kept, 2, 'n2', 'second')
    revive(page, kept, mine)
    assert.deepEqual(revive(page, kept, mine), { added: 0, clashes: [] })
    assert.deepEqual(lines(page), ['one', 'first', 'second'])
  })

  it('words added to a paragraph nobody else touched just go in', () => {
    const { page, kept, mine } = split('one', 'two')
    textAt(kept, 1).insert(3, ' and a half')
    textAt(page, 0).insert(0, 'number ')
    assert.deepEqual(revive(page, kept, mine).clashes, [])
    assert.deepEqual(lines(page), ['number one', 'two and a half'])
  })

  it('only a paragraph both sides changed is asked about, and the answer is kept to', () => {
    for (const [pick, want] of [
      ['mine', ['one', 'two mine']],
      ['current', ['one', 'two theirs']],
      ['both', ['one', 'two theirs', 'two mine']],
    ]) {
      const { page, kept, mine } = split('one', 'two')
      textAt(kept, 1).insert(3, ' mine')
      textAt(page, 1).insert(3, ' theirs')
      const { clashes } = revive(page, kept, mine)
      assert.deepEqual(clashes, [{ id: 'b1', mine: 'two mine', current: 'two theirs' }])
      assert.deepEqual(lines(page), ['one', 'two theirs'], 'nothing changes before the choice')
      const choice = new Map([['b1', pick]])
      revive(page, kept, mine, choice)
      if (pick === 'both') revive(page, kept, mine, choice)
      assert.deepEqual(lines(page), want, pick)
    }
  })

  it('a paragraph I changed that the page has not any more is asked about, not brought back by itself', () => {
    const { page, kept, mine } = split('one', 'two')
    textAt(kept, 1).insert(3, ' mine')
    group(page).delete(1, 1)
    assert.deepEqual(revive(page, kept, mine).clashes, [{ id: 'b1', mine: 'two mine', current: null }])
    assert.deepEqual(lines(page), ['one'])
    revive(page, kept, mine, new Map([['b1', 'both']]))
    assert.deepEqual(lines(page), ['one', 'two mine'])
  })

  it('what I deleted without a connection is not deleted now', () => {
    const { page, kept, mine } = split('one', 'two')
    group(kept).delete(0, 1)
    assert.deepEqual(revive(page, kept, mine), { added: 0, clashes: [] })
    assert.deepEqual(lines(page), ['one', 'two'])
  })

  it('a nested new paragraph comes back under its parent, one inside a new block with it', () => {
    const { page, kept, mine } = split('one', 'two')
    const sub = new Y.XmlElement('blockGroup')
    group(kept).get(0).insert(1, [sub])
    sub.insert(0, [paragraph('under one', 'u')])
    add(kept, 2, 'n', 'new')
    const sub2 = new Y.XmlElement('blockGroup')
    group(kept).get(2).insert(1, [sub2])
    sub2.insert(0, [paragraph('under new', 'v')])
    revive(page, kept, mine)
    assert.deepEqual(lines(page), ['one', 'under one', 'two', 'new', 'under new'])
    assert.equal(group(page).get(0).get(1).nodeName, 'blockGroup')
  })
})

describe('adding a note to a page', () => {
  it('goes in front of the empty last line, once', () => {
    const note = seedDoc(['a', '', 'b'])
    const page = seedDoc(['text', ''])
    append(page, missingBlocks(note, page))
    append(page, missingBlocks(note, page))
    assert.deepEqual(lines(page), ['text', 'a', 'b', ''])
  })
})

describe('what somebody else changed is never taken away without asking', () => {
  const box = (doc, i = 0) => doc.getXmlFragment('document').get(0).get(i)
  const words = (doc, i = 0) => box(doc, i).get(0).get(0)
  const asks = (page, kept, mine) => {
    const was = page.getXmlFragment('document').toString()
    const r = revive(page, kept, mine)
    assert.deepEqual([r.added, r.clashes.length], [0, 1])
    assert.equal(page.getXmlFragment('document').toString(), was)
  }

  it('a word made bold, a link', () => {
    for (const f of [{ bold: true }, { link: { href: 'https://example.com' } }]) {
      const { page, kept, mine } = split('see the plan')
      words(page).format(8, 4, f)
      words(kept).insert(12, ' today')
      asks(page, kept, mine)
    }
  })

  it('a mention', () => {
    const { page, kept, mine } = split('ask ')
    const m = new Y.XmlElement('mention')
    m.setAttribute('user', 'kim')
    box(page).get(0).insert(1, [m])
    words(kept).insert(4, 'about it')
    asks(page, kept, mine)
  })

  it('an empty row of a table', () => {
    const { page } = split('x')
    const cell = (t) => {
      const c = new Y.XmlElement('tableCell'), p = new Y.XmlElement('tableParagraph')
      p.insert(0, [new Y.XmlText(t)])
      c.insert(0, [p])
      return c
    }
    const row = (...t) => {
      const r = new Y.XmlElement('tableRow')
      r.insert(0, t.map(cell))
      return r
    }
    const table = new Y.XmlElement('table')
    table.insert(0, [row('a', 'b')])
    box(page).delete(0, 1)
    box(page).insert(0, [table])
    const kept = new Y.Doc()
    Y.applyUpdate(kept, Y.encodeStateAsUpdate(page))
    box(page).get(0).insert(1, [row('', '')])
    box(kept).get(0).get(0).get(0).get(0).get(0).insert(1, 'pple')
    asks(page, kept, new Set([kept.clientID]))
  })

  it('my own bold on a paragraph nobody touched just goes in', () => {
    const { page, kept, mine } = split('see the plan')
    words(kept).format(0, 3, { bold: true })
    assert.deepEqual(revive(page, kept, mine), { added: 1, clashes: [] })
    assert.match(page.getXmlFragment('document').toString(), /<bold>see<\/bold>/)
  })

  it('a paragraph of mine that was on the page and that somebody took out stays out; written on since, it is asked about', () => {
    for (const more of [false, true]) {
      const { page, kept, mine } = split('one')
      box(kept).parent.insert(1, [paragraph('mine', 'm')])
      Y.applyUpdate(page, Y.encodeStateAsUpdate(kept)) // it arrived
      box(page).parent.delete(1, 1)
      if (more) words(kept, 1).insert(4, ' and more')
      const r = revive(page, kept, mine)
      assert.equal(r.added, 0)
      assert.deepEqual(r.clashes.map((c) => [c.mine, c.current]), more ? [['mine and more', null]] : [])
      assert.equal(box(page).parent.length, 1)
    }
  })
})
