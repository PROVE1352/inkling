// The files cell without a screen (docs/adr/2952-*): which paste is a file and for which cell, what the next change starts
// from, and what a files property is to filters, sorting, export and pasted text.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { coerceCellValue, FILES_MAX, matchesFilter, type CollectionField, type FileItem, type RowDTO } from '@inkling/shared'
import { applyView, formatValue, isShownOnlyToGuests } from './collection'
import { changeOf } from './cellUndo'
import { opsForType } from './filterTree'
import { cellValue, changeCell, changedCell, createLatest, pastedFiles, placeOfPaste, withFileAt, withFiles } from './filesCell'

const file = (n: number, name = `${n}.png`, mime = 'image/png'): FileItem => ({ url: `/files/00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, mime, name })
const [A, B, C] = [file(1), file(2), file(3)]

describe('files cell', () => {
  it('a photo or a file from the desktop is pasted as a file, a piece of a spreadsheet is not', () => {
    const png = { name: 'image.png' } as File
    const dt = (files: File[], data: Record<string, string> = {}) => ({ files: files as unknown as FileList, getData: (t: string) => data[t] ?? '' })
    assert.deepEqual(pastedFiles(dt([png])), [png])
    assert.deepEqual(pastedFiles(dt([png], { 'text/html': '<img src="https://a.example/x.png">' })), [png])
    assert.deepEqual(pastedFiles(dt([png], { 'text/plain': 'image.png' })), [png])
    assert.deepEqual(pastedFiles(dt([png], { 'text/html': '<table><tr><td>1</td></tr></table>', 'text/plain': '1' })), [])
    assert.deepEqual(pastedFiles(dt([png], { 'text/plain': '1\t2' })), [])
    assert.deepEqual(pastedFiles(dt([], { 'text/plain': 'words' })), [])
    assert.deepEqual(pastedFiles(null), [])
  })

  it('a paste goes to the cell it happens in, or to the one chosen cell of the table, never into a text field', () => {
    type El = { name: string; tagName?: string; isContentEditable?: boolean; contains: (x: unknown) => boolean; closest?: (s: string) => El | null }
    const el = (name: string, inside: El[] = [], more: Partial<El> = {}): El => {
      const self: El = { name, tagName: 'DIV', contains: (x) => x === self || inside.some((i) => i.contains(x)), ...more }
      return self
    }
    const inner = el('button')
    const [root1, root2, listItem, body, input] = [el('root1', [inner]), el('root2'), el('item'), el('body'), el('input', [], { tagName: 'INPUT' })]
    const popup = el('popup', [listItem])
    const others = el('elsewhere')
    const gridCells: El[] = []
    const grid = el('grid', [root1, root2])
    const cell = (root: El) => el('cell', [root], { closest: () => grid })
    const doc = { body, querySelectorAll: () => gridCells } as never
    const p1 = { root: root1, popup: () => null, take: () => {} }
    const p2 = { root: root2, popup: () => popup, take: () => {} }
    const at = (t: El, places: unknown[] = [p1, p2]) => placeOfPaste(t as never, places as never, doc)
    assert.equal(at(inner), p1)
    assert.equal(at(listItem), p2, 'in the open list')
    assert.equal(at(input), null)
    assert.equal(at(others), null)
    gridCells.push(cell(root1))
    assert.equal(at(body, [p1]), p1, 'the chosen cell, wherever the browser left the focus')
    assert.equal(at(grid, [p1]), p1)
    assert.equal(at(others, [p1]), null, 'a paste elsewhere on the page is not for the table')
    gridCells.push(cell(root2))
    assert.equal(at(body, [p1]), null, 'a range is not one cell')
  })

  it('a change starts from what was just sent, until the cell shows something else', () => {
    const l = createLatest()
    l.show([A])
    l.send([A, B])
    l.show([A]) // drawn again before the change is in
    assert.deepEqual(l.now(), [A, B])
    l.show([A, B])
    assert.deepEqual(l.now(), [A, B])
    l.show([A]) // refused and put back
    assert.deepEqual(l.now(), [A])
    l.send([])
    l.show([C]) // somebody else's
    assert.deepEqual(l.now(), [C])
  })

  it('an upload that ends after the cell was scrolled away and back starts from what the cell has by then', () => {
    assert.equal(changedCell('row:f'), undefined, 'cells nobody changed keep nothing')
    const uploading = changeCell('row:f', [A])
    changedCell('row:f')!.latest.show([A, C]) // drawn anew, with a change made meanwhile
    assert.equal(changeCell('row:f', []), uploading)
    assert.deepEqual(withFiles(uploading.latest.now(), [B]), [A, C, B])
  })

  it('adds each file once and no more than fit, and puts one back where it was', () => {
    assert.deepEqual(withFiles([A], [B, A, B]), [A, B])
    assert.equal(withFiles(Array.from({ length: FILES_MAX }, (_, i) => file(i + 10)), [A]).length, FILES_MAX)
    assert.deepEqual(withFileAt([A, C], B, 1), [A, B, C])
    assert.deepEqual(withFileAt([B, A], B, 1), [B, A])
    assert.equal(cellValue([]), null)
  })

  it('undo finds the value it wrote in what the server answers', () => {
    // jsonb gives the keys back by length, then by letter
    const answer = JSON.parse(`[{"url":"${A.url}","mime":"image/png","name":"1.png"}]`)
    assert.equal(JSON.stringify([A]), JSON.stringify(answer))
    assert.equal(changeOf({ id: 'r', title: '', props: { f: answer } }, { f: [A] }), null)
  })

  it('names in text, sorting and filters; pasted text neither makes nor removes files', () => {
    const f: CollectionField = { id: 'f', name: 'Photos', type: 'files' }
    const row = (id: string, v?: unknown): RowDTO => ({ id, title: id, props: v === undefined ? {} : { f: v } }) as unknown as RowDTO
    assert.equal(formatValue(f, [A, file(4, 'b.pdf', 'application/pdf')]), '1.png, b.pdf')
    assert.equal(formatValue(f, '[object Object]'), '')
    assert.deepEqual(opsForType('files'), ['empty', 'notEmpty'])
    assert.equal(matchesFilter(f, [A], 'notEmpty', undefined), true)
    assert.equal(matchesFilter(f, [], 'empty', undefined), true)
    const rows = [row('none'), row('z', [file(5, 'Z.png')]), row('a', [file(6, 'a.png')])]
    assert.deepEqual(applyView(rows, [f], { sorts: [{ fieldId: 'f', dir: 'asc' }] }).map((r) => r.id), ['none', 'a', 'z'])
    for (const text of ['1.png', '']) assert.equal(coerceCellValue(f, text), undefined)
    assert.equal(isShownOnlyToGuests(f), true)
  })
})
