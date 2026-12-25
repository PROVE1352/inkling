// list_pages/search format 'compact' (docs/adr/1541-*): sibling folding, brace values, short ids.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PageMetaDTO } from '@inkling/shared'
import { braceValues, foldSiblings, renderCompactTree, treeLegend, shortIdsFor } from './compactList'
import type { FoldItem } from './compactList'

const item = (title: string, i: number, extra: Partial<FoldItem> = {}): FoldItem => ({
  id: `${String(i).padStart(8, '0')}-0000-4000-8000-000000000000`,
  title,
  marks: '',
  foldable: true,
  ...extra,
})

describe('compact list output', () => {
  it('braceValues: ranges for consecutive numbers of one width, lists otherwise', () => {
    assert.equal(braceValues(['1', '2', '3', '4', '5', '6', '7', '8']), '1..8')
    assert.equal(braceValues(['03', '10', '17']), '03,10,17')
    assert.equal(braceValues(['01', '02', '03', '05', '07', '08', '09']), '01..03,05,07..09')
    assert.equal(braceValues(['17', '16', '15']), '17..15')
    assert.equal(braceValues(['1', '2']), '1,2')
    // 09 → 10 keeps the width, so it is consecutive; 9 → 010 is not
    assert.equal(braceValues(['08', '09', '10']), '08..10')
    assert.equal(braceValues(['8', '9', '010']), '8,9,010')
  })

  it('foldSiblings: one varying number folds; months that change split the run', () => {
    const items = [
      item('Weekly sync 2026-10-27', 1),
      item('Weekly sync 2026-11-03', 2),
      item('Weekly sync 2026-11-10', 3),
      item('Weekly sync 2026-11-17', 4),
      item('Roadmap', 5),
      item('실험 일지 10-1', 6),
      item('실험 일지 10-2', 7),
      item('실험 일지 10-3', 8),
      item('실험 일지 10-4', 9),
    ]
    const f = foldSiblings(items)
    assert.deepEqual(
      f.map((x) => (x.kind === 'run' ? `${x.label} (${x.items.length})` : x.item.title)),
      ['Weekly sync 2026-10-27', 'Weekly sync 2026-11-{03,10,17} (3)', 'Roadmap', '실험 일지 10-{1..4} (4)'],
    )
  })

  it('foldSiblings: pages with children, other marks, braces or fewer than three never fold', () => {
    const f = foldSiblings([
      item('Log 1', 1),
      item('Log 2', 2, { foldable: false }),
      item('Log 3', 3),
      item('Log 4', 4, { marks: ' [collection]' }),
      item('Sprint {1}', 5),
      item('Sprint {2}', 6),
      item('Sprint {3}', 7),
      item('Day 1', 8),
      item('Day 2', 9),
    ])
    assert.equal(f.filter((x) => x.kind === 'run').length, 0)
    assert.equal(f.length, 9)
  })

  it('shortIdsFor: 8 characters, the full id only where two share the prefix', () => {
    const a = 'abcdef01-1111-4000-8000-000000000001'
    const b = 'abcdef01-2222-4000-8000-000000000002'
    const c = '12345678-0000-4000-8000-000000000003'
    const m = shortIdsFor([a, b, c])
    assert.equal(m.get(a), a)
    assert.equal(m.get(b), b)
    assert.equal(m.get(c), '12345678')
  })

  it('renderCompactTree: folded runs keep every id in order; depth and hidden children as in lines', () => {
    const page = (id: string, title: string, parentId: string | null, sortOrder: number, extra: Partial<PageMetaDTO> = {}) =>
      ({ id, title, parentId, sortOrder, kind: 'doc', scope: 'shared', ...extra }) as PageMetaDTO
    const id = (n: number) => `${String(n).padStart(8, 'a')}-0000-4000-8000-000000000000`
    const all = [
      page(id(1), 'Meetings', null, 0),
      ...[3, 10, 17, 24].map((d, i) => page(id(10 + i), `Weekly sync 2026-11-${String(d).padStart(2, '0')}`, id(1), i)),
      page(id(2), 'Private notes', null, 1, { scope: 'private' }),
      page(id(3), 'Child', id(2), 0),
    ]
    const out = renderCompactTree(all, {})
    assert.equal(
      out,
      [
        `- Meetings ${id(1).slice(0, 8)}`,
        ` - Weekly sync 2026-11-{03,10,17,24} ids: ${[10, 11, 12, 13].map((n) => id(n).slice(0, 8)).join(',')}`,
        `- Private notes 🔒 ${id(2).slice(0, 8)}`,
        ` - Child ${id(3).slice(0, 8)}`,
      ].join('\n'),
    )
    assert.equal(renderCompactTree(all, { depth: 1 }), [`- Meetings ${id(1).slice(0, 8)} (+4)`, `- Private notes 🔒 ${id(2).slice(0, 8)} (+1)`].join('\n'))
    assert.equal(renderCompactTree(all, { parentId: id(2) }), `- Child ${id(3).slice(0, 8)}`)
    assert.equal(renderCompactTree([], {}), 'No pages here.')
  })
  it('renderCompactTree without depth: the levels that fit 100 lines, how many pages are not shown and how to open them (docs/adr/2644-*)', () => {
    const page = (id: string, title: string, parentId: string | null, sortOrder: number) => ({ id, title, parentId, sortOrder, kind: 'doc', scope: 'shared' }) as PageMetaDTO
    let n = 0
    const next = () => `${(++n).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`
    const name = (i: number) => String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26))
    const tree = (a: number, b: number, c: number) => {
      const all: PageMetaDTO[] = []
      for (let i = 0; i < a; i++) {
        const x = next()
        all.push(page(x, `Area ${name(i)}`, null, i))
        for (let j = 0; j < b; j++) {
          const y = next()
          all.push(page(y, `Topic ${name(j)}`, x, j))
          for (let k = 0; k < c; k++) all.push(page(next(), `Note ${name(k)}`, y, k))
        }
      }
      return all
    }
    // 5 + 5×10 lines fit; the 500 notes do not
    const big = tree(5, 10, 10)
    const lines = renderCompactTree(big, {}).split('\n')
    assert.equal(lines.length, 56)
    assert.match(lines[1], /^ - Topic aa [0-9a-f]{8} \(\+10\)$/)
    assert.equal(lines.at(-1), '… 500 more pages under the lines with (+N); parentId=<id> opens one, depth=3 the next level.')
    // an asked depth is what it was: up to 500 lines
    assert.equal(renderCompactTree(big, { depth: 64 }).split('\n').length, 501)
    assert.equal(renderCompactTree(big, { parentId: big[1].id }).split('\n').length, 10, 'a subtree that fits is whole')
    const small = tree(2, 3, 4)
    assert.equal(renderCompactTree(small, {}).split('\n').length, small.length, 'a small workspace is whole, without a note')
    // one level alone is too long
    const flat = renderCompactTree(tree(300, 1, 0), {}).split('\n')
    assert.equal(flat.length, 101)
    assert.equal(flat.at(-1), "… 500 more pages; depth=1 lists up to 500 lines of this level, parentId=<id> one page's subtree.")
  })

  it('the fold is explained only where a line is folded', () => {
    assert.doesNotMatch(treeLegend('- Set {a} 0a1b2c3d'), /Log/)
    assert.match(treeLegend('- Log {1..3} ids: 0a1b2c3d,0a1b2c3e'), /Log \{1\.\.3\}/)
  })
})
