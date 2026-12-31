// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// ⌘A in a table of the page text (docs/adr/2954-*), with prosemirror-tables as the editor has it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { wholeCell, wholeTable } from './tableSelectAll'

const own = createRequire(createRequire(fileURLToPath(import.meta.url)).resolve('@blocknote/core'))
const { Schema } = own('prosemirror-model')
const { TextSelection } = own('prosemirror-state')
const { tableNodes, CellSelection } = own('prosemirror-tables')

const schema = new Schema({ nodes: { doc: { content: 'block+' }, text: { group: 'inline' }, paragraph: { group: 'block', content: 'inline*' }, ...tableNodes({ tableGroup: 'block', cellContent: 'paragraph', cellAttributes: {} }) } })
const p = (t) => schema.nodes.paragraph.create(null, t ? schema.text(t) : null)
const cell = (t, attrs) => schema.nodes.table_cell.create(attrs, p(t))
const table = (...rows) => schema.nodes.table.create(null, rows.map((r) => schema.nodes.table_row.create(null, r)))
const at = (doc, text) => {
  let pos = -1
  doc.descendants((n, i) => void (n.isText && n.text === text && (pos = i)))
  return TextSelection.create(doc, pos + 1)
}
const texts = (sel) => {
  const out = []
  sel.forEachCell((c) => out.push(c.textContent))
  return out.sort().join('')
}

describe('select all in a table of the page', () => {
  it('takes the text of the cell first; an empty cell, or one that is chosen whole, leaves it to the table', () => {
    const doc = schema.nodes.doc.create(null, [p('up'), table([cell('first'), cell('')], [cell('c'), cell('d')])])
    const sel = wholeCell(doc, at(doc, 'first'))
    assert.ok(sel instanceof TextSelection)
    assert.equal(doc.textBetween(sel.from, sel.to, '|'), 'first')
    assert.equal(wholeCell(doc, sel), null)
    assert.equal(texts(wholeTable(doc, sel)), 'cdfirst')
    assert.equal(wholeCell(doc, TextSelection.create(doc, sel.to + 3)), null, 'empty')
    assert.equal(wholeCell(doc, TextSelection.create(doc, sel.from, sel.to + 7)), null, 'over two cells')
    assert.equal(wholeCell(doc, wholeTable(doc, sel)), null, 'the table')
    assert.equal(wholeCell(doc, at(doc, 'up')), null)
  })

  it('a cell of several paragraphs is taken whole', () => {
    const { Schema: S } = own('prosemirror-model')
    const s = new S({ nodes: { doc: { content: 'block+' }, text: { group: 'inline' }, paragraph: { group: 'block', content: 'inline*' }, ...tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: {} }) } })
    const q = (t) => s.nodes.paragraph.create(null, s.text(t))
    const doc = s.nodes.doc.create(null, [s.nodes.table.create(null, [s.nodes.table_row.create(null, [s.nodes.table_cell.create(null, [q('one'), q('two')]), s.nodes.table_cell.create(null, [q('x')])])])])
    const sel = wholeCell(doc, at(doc, 'two'))
    assert.equal(doc.textBetween(sel.from, sel.to, '|'), 'one|two')
  })

  it('takes every cell of the table the caret is in, and no other', () => {
    const doc = schema.nodes.doc.create(null, [p('up'), table([cell('a'), cell('b')], [cell('c'), cell('d')]), table([cell('x')]), p('down')])
    for (const t of ['a', 'b', 'd']) assert.equal(texts(wholeTable(doc, at(doc, t))), 'abcd', t)
    assert.equal(texts(wholeTable(doc, at(doc, 'x'))), 'x')
  })

  it('leaves the key alone outside a table, and when the whole table is chosen already', () => {
    const doc = schema.nodes.doc.create(null, [p('up'), table([cell('a'), cell('b')], [cell('c'), cell('d')])])
    assert.equal(wholeTable(doc, at(doc, 'up')), null)
    const all = wholeTable(doc, at(doc, 'c'))
    assert.ok(all instanceof CellSelection)
    assert.equal(wholeTable(doc, all), null)
    const one = CellSelection.create(doc, all.$anchorCell.pos)
    assert.equal(texts(wholeTable(doc, one)), 'abcd', 'one chosen cell grows to the table')
  })

  it('merged cells at the edges are in it', () => {
    const doc = schema.nodes.doc.create(null, [table([cell('a'), cell('b'), cell('c', { rowspan: 2 })], [cell('d', { colspan: 2 })])])
    assert.equal(texts(wholeTable(doc, at(doc, 'a'))), 'abcd')
  })
})
