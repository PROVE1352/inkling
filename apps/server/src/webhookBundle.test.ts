import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { computeSectionChanges } from './context/sectionChanges'
import { changeWheres } from './context/sectionLineage'
import { BUNDLE_MAX_SECTIONS, changedSections, inSection, mergeBundle } from './webhookBundle'
import type { UpdateBundle } from './webhookBundle'

// Sections of a page, and what a webhook batch makes of the changes between two states (docs/adr/2601-*).

type Sec = [blockId: string | null, level: number, path: string, body: string]
const secs = (list: Sec[]) =>
  list.map(([blockId, level, headingPath, text], order) => ({
    anchor: headingPath.toLowerCase().replaceAll(' › ', '/') || '_intro',
    headingPath,
    blockId,
    level,
    text,
    version: `${headingPath}|${text}`,
    order,
  }))

function step(prev: UpdateBundle | null, before: Sec[], after: Sec[], block: string | null = null): UpdateBundle | null {
  const b = secs(before)
  const a = secs(after)
  const changes = computeSectionChanges(b, a)
  const wheres = changeWheres(b, a, changes)
  const mine = changes.flatMap((c, i) => {
    const where = wheres[i]
    return where && (!block || inSection(where, block)) ? [{ anchor: c.anchor, where }] : []
  })
  return mine.length ? mergeBundle(prev, block, mine, []) : prev
}
const report = (b: UpdateBundle | null) => (b ? changedSections(b).map((s) => `${s.change} ${s.t || '_'}`) : [])

const BASE: Sec[] = [
  [null, 0, '', 'intro'],
  ['s', 1, 'Setup', 'one'],
  ['b', 2, 'Setup › Backups', 'daily'],
  ['r', 3, 'Setup › Backups › Restore', 'slow'],
  ['u', 1, 'Usage', 'two'],
]
const withBody = (list: Sec[], block: string | null, body: string): Sec[] => list.map((s) => (s[0] === block ? [s[0], s[1], s[2], body] : s))

describe('sections a change is about', () => {
  it('a section covers the headings under it, at any depth, and nothing beside it', () => {
    assert.deepEqual(report(step(null, BASE, withBody(BASE, 'r', 'fast'), 's')), ['modified Restore'])
    assert.deepEqual(report(step(null, BASE, withBody(BASE, 'r', 'fast'), 'b')), ['modified Restore'])
    assert.deepEqual(report(step(null, BASE, withBody(BASE, 's', 'x'), 'b')), [], 'the parent is not part of it')
    assert.deepEqual(report(step(null, BASE, withBody(BASE, 'u', 'x'), 's')), [])
    assert.deepEqual(report(step(null, BASE, withBody(BASE, null, 'x'))), ['modified _'])
  })

  it('renaming a heading is one change of that section, not of the ones under it', () => {
    const renamed: Sec[] = [BASE[0], ['s', 1, 'Install', 'one'], ['b', 2, 'Install › Backups', 'daily'], ['r', 3, 'Install › Backups › Restore', 'slow'], BASE[4]]
    assert.deepEqual(report(step(null, BASE, renamed)), ['modified Install'])
    // the section is still found by its block afterwards
    assert.deepEqual(report(step(null, renamed, withBody(renamed, 'b', 'hourly'), 's')), ['modified Backups'])
  })

  it('removing a subsection counts for the section it was in; pure moves count for nothing', () => {
    assert.deepEqual(report(step(null, BASE, BASE.filter((s) => s[0] !== 'r'), 's')), ['removed Restore'])
    assert.deepEqual(report(step(null, BASE, [BASE[0], BASE[4], BASE[1], BASE[2], BASE[3]])), [])
  })
})

describe('a batch holds the net change', () => {
  it('several edits of one section are one entry; edited back is none', () => {
    const e1 = withBody(BASE, 'u', 'three')
    const e2 = withBody(BASE, 'u', 'four')
    let b = step(null, BASE, e1)
    b = step(b, e1, e2)
    assert.deepEqual(report(b), ['modified Usage'])
    assert.deepEqual(report(step(b, e2, BASE)), [])
  })

  it('added then edited is added; added then removed is nothing; removed then restored is nothing', () => {
    const more: Sec[] = [...BASE, ['n', 1, 'New', 'a']]
    const more2 = withBody(more, 'n', 'b')
    const added = step(null, BASE, more)
    assert.deepEqual(report(step(added, more, more2)), ['added New'])
    assert.deepEqual(report(step(added, more, BASE)), [])
    const less = BASE.filter((s) => s[0] !== 'u')
    assert.deepEqual(report(step(step(null, BASE, less), less, BASE)), [])
  })

  it('stays bounded', () => {
    const many: Sec[] = Array.from({ length: BUNDLE_MAX_SECTIONS + 50 }, (_, i) => [`k${i}`, 1, `H${i}`, 'x'])
    assert.equal(changedSections(step(null, [], many)!).length, BUNDLE_MAX_SECTIONS)
    const people = Array.from({ length: 50 }, (_, i) => ({ id: `u${i % 30}`, via: null }))
    assert.equal(mergeBundle(null, null, [], people).editors.length, 20)
  })
})
