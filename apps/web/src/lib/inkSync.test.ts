// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Ink layer sync rules (docs/adr/0815-*, 0854-*, 1340-*): load merge, 412 merge, when a save may go out,
// and the page-view key that keeps one ink layer per page.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { canSaveInk, inkSaveDelay, mergeConflict, mergeLoaded, mergeNewer, unanswered } from './inkSync'
import { hasInkVersion } from './inkNotices'

const s = (id) => ({ id, color: '#000000', size: 2, points: [1, 2, 0.5] })
const ids = (list) => list.map((x) => x.id)

describe('mergeLoaded (strokes drawn before the server copy arrived)', () => {
  it('keeps the server strokes and adds the local ones on top', () => {
    assert.deepEqual(ids(mergeLoaded([s('a'), s('b')], [s('x')])), ['a', 'b', 'x'])
  })
  it('nothing drawn yet → the server list as is', () => {
    assert.deepEqual(ids(mergeLoaded([s('a')], [])), ['a'])
  })
  it('does not duplicate a stroke both sides have', () => {
    assert.deepEqual(ids(mergeLoaded([s('a'), s('x')], [s('x')])), ['a', 'x'])
  })
})

describe('mergeConflict (412 INK_CONFLICT)', () => {
  it('keeps strokes another device added and strokes added here; drops strokes erased here', () => {
    const base = new Set(['a', 'b'])
    const server = [s('a'), s('b'), s('remote')]
    const local = [s('a'), s('mine')] // b erased here
    assert.deepEqual(ids(mergeConflict(server, local, base)), ['a', 'remote', 'mine'])
  })
  it('a stale local copy never removes strokes the server gained after the base', () => {
    const base = new Set(['a'])
    assert.deepEqual(ids(mergeConflict([s('a'), s('n1'), s('n2')], [s('a')], base)), ['a', 'n1', 'n2'])
  })
})

describe('a save without an answer (docs/adr/3007-*)', () => {
  const base = { updatedAt: '2026-01-01T00:00:00.000Z', ids: new Set(['a', 'b', 'c']) }
  const merged = (b, server, local) => ids(mergeConflict(server.map(s), local.map(s), b.ids, b.unsure))
  it('is unsure of what it added and erased, and several in a row add up', () => {
    const one = unanswered(base, [s('a'), s('b'), s('x')])
    assert.deepEqual([...one.unsure].sort(), ['c', 'x'])
    assert.deepEqual([...unanswered(one, [s('b')]).unsure].sort(), ['a', 'c', 'x'])
    assert.equal(base.unsure, undefined)
  })
  it('for those the screen decides, whether the save was done or not', () => {
    const b = unanswered(base, [s('a'), s('x')]) // b and c erased, x drawn
    assert.deepEqual(merged(b, ['a', 'x'], ['a', 'b', 'c']), ['a', 'b', 'c'], 'done, then all of it undone')
    assert.deepEqual(merged(b, ['a', 'b', 'c', 'theirs'], ['a', 'x']), ['a', 'theirs', 'x'], 'not done, nothing undone')
  })
  it('a stroke somebody else erased still goes', () => {
    assert.deepEqual(merged(unanswered(base, [s('a'), s('b')]), ['b'], ['a', 'b', 'c']), ['b', 'c'])
  })
  it('newer ink brings a base that is sure again', () => {
    const b = unanswered(base, [])
    const got = mergeNewer({ strokes: [], updatedAt: '2026-01-01T00:00:01.000Z' }, ['a', 'b', 'c'].map(s), b)
    assert.deepEqual([ids(got.strokes), [...got.base.ids], got.base.unsure], [['a', 'b', 'c'], [], undefined])
  })
})

describe('canSaveInk', () => {
  it('no save before the server version is known', () => {
    assert.equal(canSaveInk(undefined), false)
  })
  it('saves once a base exists, including the "no ink yet" base', () => {
    assert.equal(canSaveInk({ updatedAt: null, ids: new Set() }), true)
    assert.equal(canSaveInk({ updatedAt: '2026-11-09T04:01:14.000Z', ids: new Set(['a']) }), true)
  })
})

describe('PageView ink layer key', () => {
  // InkLayer and HeadingFolds used to share key={page.id} as siblings. With pen mode on, a page change
  // made React lose the old InkLayer: its SVG and toolbar stayed on screen over the next page,
  // Done no longer closed them, and they kept window listeners and a frozen stroke list.
  const src = readFileSync(new URL('../pages/PageView.tsx', import.meta.url), 'utf8')
  // `key={…}` expressions with balanced braces (template literals contain `${…}`)
  const keyAt = (i) => {
    let depth = 1
    let j = i
    while (depth > 0 && j < src.length) {
      if (src[j] === '{') depth++
      else if (src[j] === '}') depth--
      j++
    }
    return src.slice(i, j - 1).trim()
  }
  const keys = [...src.matchAll(/\bkey=\{/g)].map((m) => keyAt(m.index + m[0].length))
  const inkAt = src.search(/<InkLayer\s+key=\{/)
  it('InkLayer has a key no other element in PageView uses', () => {
    assert.ok(inkAt >= 0, 'InkLayer must be keyed')
    const mine = keyAt(src.indexOf('key={', inkAt) + 'key={'.length)
    assert.equal(keys.filter((k) => k === mine).length, 1, `key {${mine}} is shared with a sibling`)
  })
})

describe('newer ink while the layer is open (docs/adr/2813-*)', () => {
  const at = (n) => new Date(Date.UTC(2026, 11, 25, 0, 0, n)).toISOString()
  const base = { updatedAt: at(1), ids: new Set(['a', 'b']) }
  it('adds their strokes, drops what they erased, keeps what is not saved here yet', () => {
    const local = [s('a'), s('b'), s('mine')]
    const out = mergeNewer({ strokes: [s('a'), s('theirs')], updatedAt: at(2) }, local, base)
    assert.deepEqual(ids(out.strokes), ['a', 'theirs', 'mine'])
    assert.equal(out.base.updatedAt, at(2))
    assert.deepEqual([...out.base.ids], ['a', 'theirs'])
  })
  it('a stroke erased here and not saved yet does not come back', () => {
    assert.deepEqual(ids(mergeNewer({ strokes: [s('a'), s('b'), s('theirs')], updatedAt: at(2) }, [s('b')], base).strokes), ['b', 'theirs'])
  })
  it('our own save, or a read older than it, changes nothing', () => {
    assert.equal(mergeNewer({ strokes: [], updatedAt: at(1) }, [s('a')], base), null)
    assert.equal(mergeNewer({ strokes: [], updatedAt: at(0) }, [s('a')], base), null)
    assert.equal(mergeNewer({ strokes: [], updatedAt: null }, [s('a')], base), null)
  })
  it('the first ink of a page is newer than none', () => {
    assert.deepEqual(ids(mergeNewer({ strokes: [s('x')], updatedAt: at(1) }, [], { updatedAt: null, ids: new Set() }).strokes), ['x'])
  })
  it('a tab reads again only when the announced version is not the one it has', () => {
    const notice = (v) => JSON.stringify({ t: 'ink', v })
    assert.equal(hasInkVersion({ updatedAt: at(2) }, notice(at(2))), true)
    assert.equal(hasInkVersion({ updatedAt: at(3) }, notice(at(2))), true)
    assert.equal(hasInkVersion({ updatedAt: at(1) }, notice(at(2))), false)
    assert.equal(hasInkVersion({ updatedAt: null }, notice(at(2))), false)
    for (const odd of ['', '{"t":"ink"}', '{"t":"ink","v":5}']) assert.equal(hasInkVersion({ updatedAt: at(2) }, odd), false)
    assert.equal(hasInkVersion(undefined, notice(at(2))), false)
  })
  it('a long list waits longer before it is sent', () => {
    assert.deepEqual([inkSaveDelay(0), inkSaveDelay(1000), inkSaveDelay(1001)], [500, 500, 1200])
  })
})
