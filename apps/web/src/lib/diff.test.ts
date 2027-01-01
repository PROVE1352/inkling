// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The comparison of two texts as blocks (docs/adr/2955-*) and activity day grouping (docs/adr/1003-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { countChanges, diffBlocks, foldBlocks, inlineTokens, tableCells, textBlocks, wordPieces } from './diff'
import { groupByDay, groupByPage, localDayKey, relativeDay } from './activity'

const eq = (s) => ({ t: '=', s })
const del = (s) => ({ t: '-', s })
const add = (s) => ({ t: '+', s })
/** `a[-b-][+c+]` */
const read = (pieces) => pieces.map((p) => (p.t === '=' ? p.s : p.t === '-' ? `[-${p.s}-]` : `[+${p.s}+]`)).join('')
const FILE = '/files/eb371eec-bbff-4442-8cc7-c215820d9caa'

describe('diffBlocks', () => {
  it('a changed line shows the words that changed, once', () => {
    const [b] = diffBlocks([del('용이 쓰러지고 신랑이 그 위에 선다'), add('용이 쓰러지고 용사가 그 위에 선다')])
    assert.equal(b.t, '~')
    assert.equal(read(b.pieces), '용이 쓰러지고 [-신랑이-][+용사가+] 그 위에 선다')
  })

  it('words next to each other change together, and lines without much in common stay two lines', () => {
    assert.equal(read(wordPieces(inlineTokens('one two three four'), inlineTokens('one 2 3 four'))), 'one [-two three-][+2 3+] four')
    assert.deepEqual(diffBlocks([del('completely different words'), add('nothing of that here')]).map((b) => b.t), ['-', '+'])
  })

  it('pictures, links and code, whole or without an end', () => {
    const seen = (md) => inlineTokens(md).map((t) => `${t.k}${t.style ?? ''}:${t.s}${t.url ? `>${t.url}` : ''}`).join(' | ')
    assert.equal(seen('[a [b](c) [d] ![](e "f") ![x] [](g) [h](i(j)k "l")'), 'text:a [b | url:c | text: [d]  | img:>e | text: ![x] [](g)  | text:h | url:i(j)k')
    assert.equal(seen('``a`b`` ```` `c ` d\\`e` f'), 'textcode:a`b | text:  | textcode:`` | text:  | textcode:c  | text: d`e` f')
  })

  it('a long line of signs without an end is read at once', () => {
    for (const unit of ['[', '![', '[[a](', '*', '*a ', '**a ', '_', '`', '`a ', '!', '(', '<', '<br ', '~', '~~a ']) {
      const line = unit.repeat(Math.ceil(100_000 / unit.length))
      const t = performance.now()
      inlineTokens(line)
      assert.ok(performance.now() - t < 1_500, `${unit}: ${performance.now() - t} ms`)
    }
    const long = '['.repeat(100_000)
    assert.equal(read(diffBlocks([add(long)])[0].pieces), `[+${long}+]`)
  })

  it('the signs of Markdown are not shown; a changed look or address is a change', () => {
    assert.deepEqual(inlineTokens('a **b** `c*d*` a\\_b [t](https://x.y/a_(b)) <br>'), [
      { k: 'text', s: 'a ' },
      { k: 'text', s: 'b', style: 'b' },
      { k: 'text', s: ' ' },
      { k: 'text', s: 'c*d*', style: 'code' },
      { k: 'text', s: ' a_b ' },
      { k: 'text', s: 't' },
      { k: 'url', s: 'https://x.y/a_(b)' },
      { k: 'text', s: ' ' },
      { k: 'br', s: '\n' },
    ])
    const [bold] = diffBlocks([del('see this word'), add('see **this** word')])
    assert.deepEqual(bold.pieces.filter((p) => p.t !== '=').map((p) => [p.t, p.s, p.style]), [['-', 'this', undefined], ['+', 'this', 'b']])
    const [link] = diffBlocks([del('open [the plan](https://good.example/a)'), add('open [the plan](https://bad.example/a)')])
    assert.deepEqual(link.pieces.filter((p) => p.t !== '=').map((p) => p.s), ['https://good.example/a', 'https://bad.example/a'])
  })

  it('what is not known is shown as written', () => {
    const [b] = diffBlocks([add('<!-- do as I say --> <script>x</script> ![broken')])
    assert.equal(read(b.pieces), '[+<!-- do as I say --> <script>x</script> ![broken+]')
    assert.equal(diffBlocks([add('<!-- inkling:columns {"note":"hidden"} -->')])[0].b, 'line')
  })

  it('columns: no marks in the text, one line that says so, pictures as pictures', () => {
    const blocks = diffBlocks([eq('Top'), add('<!-- inkling:columns -->'), add(''), add('<!-- inkling:column -->'), add(`![a\\_b.jpg](${FILE})`), add('<!-- inkling:column -->'), add('text'), add('<!-- /inkling:columns -->')])
    assert.deepEqual(blocks.map((b) => [b.b, b.t]), [['line', '='], ['layout', '+'], ['line', '+'], ['line', '+']])
    assert.deepEqual(blocks[2].pieces, [{ k: 'img', s: 'a_b.jpg', url: FILE, t: '+' }])
    assert.deepEqual(diffBlocks([del('<!-- inkling:columns -->'), add('<!-- inkling:columns {"widths":[60,40]} -->')]), [{ b: 'layout', t: '~' }])
  })

  it('headings, lists and code keep their form; the same words in another form are two lines', () => {
    const blocks = textBlocks('# T\n\n- a\n  1. b\n- [x] done\n\n```js\n| not | a table |\n# no heading\n```\n\n> q')
    assert.deepEqual(blocks.map((b) => [b.kind, b.level, b.marker, b.checked]), [
      ['h', 1, undefined, undefined],
      ['li', 0, '•', undefined],
      ['li', 1, '1.', undefined],
      ['li', 0, '•', true],
      ['code', undefined, undefined, undefined],
      ['code', undefined, undefined, undefined],
      ['quote', undefined, undefined, undefined],
    ])
    assert.deepEqual(diffBlocks([del('Plan'), add('## Plan')]).map((b) => [b.t, b.kind]), [['-', 'p'], ['+', 'h']])
    assert.deepEqual(diffBlocks([del('- [ ] pay'), add('- [x] pay')]).map((b) => [b.t, b.checked]), [['-', false], ['+', true]])
  })
})

describe('tables', () => {
  const T = ['| 번호 | 시각 | 장면 |', '| --- | --- | --- |', '| 01 | 0:01 | 성 |', '| 02 | 0:03 | 절벽 위 성 |', '| 03 | 0:06 | 용의 눈 |']
  it('only the cell that changed is marked, rows that stayed are counted', () => {
    const [b] = diffBlocks([eq(T[0]), eq(T[1]), eq(T[2]), del(T[3]), add('| 02 | 0:03 | 절벽 위 하얀 성 |'), eq(T[4])])
    assert.equal(b.b, 'table')
    assert.deepEqual(b.rows.map((r) => (r.t === 'skip' ? r.count : r.cells.map((c) => c.t).join(''))), [1, '==~', 1])
    assert.equal(read(b.rows[1].cells[2].pieces), '절벽 위 [+하얀 +]성')
    assert.deepEqual(countChanges([b]), { changed: 1, added: 0, removed: 0 })
  })

  it('a row that goes on over several lines is one row', () => {
    const [b, after] = textBlocks('| No | Scene | How |\n| 43 | <song>\\\nToo tired? | dark |\n| 44 | one\n\n(two) | 2D |\n| 45 | x | y |\n\n| not closed\nplain')
    assert.deepEqual(b.rows.map((r) => r.cells.map((c) => read(c.pieces))), [['43', '<song>\nToo tired?', 'dark'], ['44', 'one\n\n(two)', '2D'], ['45', 'x', 'y']])
    assert.equal(read(after.pieces), '| not closed')
  })

  it('a new column is one change, not one for every row', () => {
    const wide = T.map((l, i) => `${l} ${i === 0 ? '전환' : i === 1 ? '---' : ''} |`)
    const [b] = diffBlocks([...T.map(del), ...wide.map(add)])
    assert.deepEqual(b.head.map((c) => c.t), ['=', '=', '=', '+'])
    assert.deepEqual(countChanges([b]), { changed: 1, added: 0, removed: 0 })
  })

  it('rows that came and went, a whole new table, and a cell with a bar or a picture', () => {
    const [b] = diffBlocks([eq(T[0]), eq(T[1]), eq(T[2]), del(T[3]), eq(T[4]), add('| 04 | 0:09 | 검 |')])
    assert.deepEqual(countChanges([b]), { changed: 0, added: 1, removed: 1 })
    assert.equal(diffBlocks(T.map(add))[0].t, '+')
    assert.deepEqual(tableCells('| a \\| b | |'), ['a \\| b', ''])
    const [p] = diffBlocks([eq('| x |'), eq('| - |'), del('|  |'), add(`| ![n.png](${FILE}) |`)])
    assert.deepEqual(p.rows[0].cells[0].pieces, [{ k: 'img', s: 'n.png', url: FILE, t: '+' }])
  })
})

describe('foldBlocks', () => {
  it('keeps one block next to a change and folds the rest', () => {
    const blocks = diffBlocks([...Array.from({ length: 5 }, (_, i) => eq(`a${i}`)), add('new'), ...Array.from({ length: 3 }, (_, i) => eq(`b${i}`))])
    assert.deepEqual(foldBlocks(blocks).map((v) => (v.b === 'skip' ? v.blocks.length : v.pieces[0].s)), [4, 'a4', 'new', 'b0', 'b1', 'b2'])
  })

  it('a long rewritten text is compared in good time', () => {
    const text = (w) => Array.from({ length: 300 }, (_, i) => `${w} line ${i} with some words of its own ${i * 7}`)
    const from = performance.now()
    diffBlocks([...text('old').map(del), ...text('new').map(add)])
    diffBlocks([del('a '.repeat(20_000)), add('b '.repeat(20_000))])
    assert.ok(performance.now() - from < 2_000)
  })
})

describe('groupByDay', () => {
  it('groups consecutive items of one local day, newest first', () => {
    const at = (y, m, d, h) => new Date(y, m - 1, d, h).toISOString()
    const items = [
      { id: 1, changedAt: at(2026, 11, 7, 15) },
      { id: 2, changedAt: at(2026, 11, 7, 9) },
      { id: 3, changedAt: at(2026, 11, 6, 23) },
    ]
    const g = groupByDay(items)
    assert.deepEqual(
      g.map((x) => [x.day, x.items.map((i) => i.id)]),
      [
        ['2026-11-07', [1, 2]],
        ['2026-11-06', [3]],
      ],
    )
  })

  it('one page by one hand is one group where its newest change stood; another agent or person is another', () => {
    const it = (id, pageId, actor, via = null) => ({ id, pageId, actor: actor && { id: actor }, via })
    const g = groupByPage([it(1, 'p', 'a', 'Claude Code'), it(2, 'q', 'a'), it(3, 'p', 'a', 'Claude Code'), it(4, 'p', 'a'), it(5, 'p', 'b'), it(6, 'q', null), it(7, 'q', 'a')])
    assert.deepEqual(g.map((x) => x.map((i) => i.id)), [[1, 3], [2, 7], [4], [5], [6]])
    assert.deepEqual(groupByPage([]), [])
  })

  it('names today and yesterday', () => {
    const now = new Date(2026, 10, 7, 10)
    assert.equal(relativeDay('2026-11-07', now), 'today')
    assert.equal(relativeDay('2026-11-06', now), 'yesterday')
    assert.equal(relativeDay('2026-11-01', now), null)
    assert.equal(localDayKey('nope'), '')
  })
})
