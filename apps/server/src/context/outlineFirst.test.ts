// Outline-first reads (docs/adr/2640-*), section lists (2641-*) and the shares of read_pages. No database.
process.env.DATABASE_URL ||= 'postgres://nobody:nobody@127.0.0.1:1/none'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { expandSectionList, parseSectionList } from './sectionList'
import { planShares } from './readShare'

const { foldOutline, outlineFirst } = await import('./outlineFirst')
const secs = (tokens: number[]) => tokens.map((t, i) => ({ anchor: `part-${i}`, tokens: t }))

describe('outlineFirst: only where it is cheaper than the body', () => {
  it('short pages, pages without headings and pages with one dominant section come whole', () => {
    assert.equal(outlineFirst(secs([5_999])), false)
    assert.equal(outlineFirst(secs(Array(20).fill(299))), false, '5,980 tokens: under the limit')
    assert.equal(outlineFirst(secs([9_000])), false, 'nothing to choose from')
    assert.equal(outlineFirst(secs([200, 200, 9_000])), false, 'the outline would not narrow anything')
    assert.equal(outlineFirst(secs([5_000, 5_000])), false, 'half of the page plus an outline is no saving')
  })
  it('a page of many sections answers with its outline; a huge one always does', () => {
    assert.equal(outlineFirst(secs(Array(20).fill(400))), true)
    assert.equal(outlineFirst(secs([30_000])), true)
  })
})

describe('foldOutline', () => {
  const outline = (tops: number, subs: number) => {
    const s = Array.from({ length: tops }, (_, i) => [
      { anchor: `top-${i}`, headingPath: '', level: 1, tokens: 10, version: 'aaaaaaaaaaaa' },
      ...Array.from({ length: subs }, (_x, j) => ({ anchor: `top-${i}/sub-${j}`, headingPath: '', level: 2, tokens: 100, version: 'bbbbbbbbbbbb' })),
    ]).flat()
    return { s, lines: s.map((x) => `- §${x.anchor} ~${x.tokens} tok v=${x.version}`) }
  }
  it('keeps every line that fits; folds the deepest level otherwise and says what is under a line', () => {
    const small = outline(3, 3)
    assert.deepEqual(foldOutline(small.s, small.lines), { lines: small.lines, folded: 0 })
    const { s, lines } = outline(20, 10)
    const f = foldOutline(s, lines)
    assert.equal(f.lines.length, 20)
    assert.equal(f.folded, 200)
    assert.equal(f.lines[0], '- §top-0 ~10 tok v=aaaaaaaaaaaa (+10 under it, ~1000 tok)')
  })
  it('a flat log keeps both ends', () => {
    const { s, lines } = outline(500, 0)
    const f = foldOutline(s, lines)
    assert.equal(f.lines[0], lines[0])
    assert.equal(f.lines.at(-1), lines.at(-1))
    assert.equal(f.lines.length - 1 + f.folded, 500)
    assert.match(f.lines.join('\n'), /… \d+ more lines …/)
  })
})

describe('section lists', () => {
  const page = [
    { anchor: '_intro', blockId: null, headingPath: [], level: 0 },
    { anchor: 'setup', blockId: 'a', headingPath: ['Setup'], level: 1 },
    { anchor: 'setup/keys', blockId: 'b', headingPath: ['Setup', 'Keys'], level: 2 },
    { anchor: 'setup/keys/rotate', blockId: 'c', headingPath: ['Setup', 'Keys', 'Rotate'], level: 3 },
    { anchor: 'backups', blockId: 'd', headingPath: ['Backups'], level: 1 },
  ]
  const names = (ref: string) => {
    const r = expandSectionList(page, parseSectionList(ref)!)
    return [r.picked.map((s) => s.anchor).join(' '), r.missing.join(' ')]
  }
  it('one name, a heading text or a path is not a list', () => {
    for (const one of ['setup', '§setup', 'Daily backups', 'A › B', 'setup/keys', 'cost, §setup']) assert.equal(parseSectionList(one), null, one)
  })
  it('names several once each in page order, with /* for what is under a heading, and says what is missing', () => {
    assert.deepEqual(names('§backups §setup'), ['setup backups', ''])
    assert.deepEqual(names('§setup/*'), ['setup setup/keys setup/keys/rotate', ''])
    assert.deepEqual(names('setup/keys/*'), ['setup/keys setup/keys/rotate', ''])
    assert.deepEqual(names('§keys/*, §setup, §nope'), ['setup setup/keys setup/keys/rotate', '§nope'])
    assert.deepEqual(names('§_intro/*'), ['_intro', ''], 'the text before the first heading is not the whole page')
  })
})

describe('planShares: no page takes the whole budget', () => {
  const plan = (pages: [number, number | null][], budget: number) =>
    Object.fromEntries(planShares(pages.map(([tokens, outline], i) => ({ id: `p${i}`, tokens, outline })), budget))
  it('a long first page gives way to the short ones after it', () => {
    assert.deepEqual(plan([[20_000, 400], [900, 100], [900, 100]], 8_000), { p1: { how: 'whole' }, p2: { how: 'whole' }, p0: { how: 'outline' } })
  })
  it('everything that fits is whole; of two long pages the first that fits beside an outline is whole', () => {
    assert.deepEqual(plan([[5_000, 300], [2_000, 200]], 8_000), { p1: { how: 'whole' }, p0: { how: 'whole' } })
    assert.deepEqual(plan([[7_000, 300], [5_000, 300]], 8_000), { p0: { how: 'whole' }, p1: { how: 'outline' } })
  })
  it('pages without sections are cut at their share, or left out when nothing useful fits', () => {
    assert.deepEqual(plan([[9_000, null], [9_000, null]], 8_000), { p0: { how: 'cut', max: 4_000 }, p1: { how: 'cut', max: 4_000 } })
    assert.deepEqual(plan([[9_000, null], [9_000, null]], 200), { p0: { how: 'cut', max: 200 } })
  })
})
