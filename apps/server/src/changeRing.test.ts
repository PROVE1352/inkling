// The ring of the newest changes and the place each connection has in it (docs/adr/3180-*). No database.
import assert from 'node:assert/strict'
import { beforeEach, describe, it, mock } from 'node:test'
import { forgetMarks, markCells, markTable, markTold, markUnsure, markWhole, marksOf, unreadText } from './basisMarks'
import { changesOf, closed, forgetCursors, forgetRings, hold, isHeld, newFor, noteChanges, noteRead, recentEdit, recentEdits, RING_CELLS, ringsSize, takeChanges, usedBefore, wroteFor } from './changeRing'
import type { By, Change } from './changeRing'

const reader = (conn: string) => ({ conn, id: 'ada', via: 'Claude Code' })
const bob: By = { userId: 'bob', via: null }
const by = (conn: string, agent: string | null = null, run: string | null = null): By => ({ userId: 'ada', via: 'Claude Code', conn, agent, run })
const change = (pageId: string, who: By = bob, more: Partial<Change> = {}): Change => ({ workspaceId: 'w', pageId, above: null, what: 'text', places: ['a'], by: who, owner: null, at: Date.now(), ...more })
const stands = (...list: [id: string, anchor: string, v: string][]) => list.map(([id, anchor, v]) => ({ id, anchor, path: anchor, v }))
/** The connection read these pages. */
const read = (conn: string, ...pages: string[]) => {
  const at = Date.now()
  for (const p of pages) markWhole(reader(conn), p, stands(['h', 'a', '1']), '', at)
  noteRead(conn, ['w'], at)
}
const told = (conn: string, agent: string | null = null) => takeChanges(conn, agent)?.cells.map((x) => x.pageId) ?? null

describe('the ring of changes', () => {
  beforeEach(() => {
    forgetCursors()
    forgetMarks()
  })

  it('a change to what was read is told once; one to anything else, or to somebody who read nothing, never', () => {
    read('c1', 'p')
    noteRead('c3', ['w'], Date.now())
    noteChanges([change('p'), change('q')])
    assert.deepEqual(told('c1'), ['p'])
    assert.equal(told('c1'), null)
    assert.equal(told('c3'), null)
    assert.equal(told('nobody'), null)
    // told, and still not read
    assert.deepEqual(changesOf('c1', null, (id) => id === 'p').map((x) => x.pageId), ['p'])
  })

  it('a workspace that no connection reads has no ring, and what happened before the first read is not told', () => {
    noteChanges([change('p')])
    assert.equal(ringsSize().rings, 0)
    read('c1', 'p')
    assert.equal(told('c1'), null)
    assert.equal(ringsSize().rings, 1)
  })

  it('each connection has its own place, also two of one person with the same name', () => {
    read('c1', 'p')
    read('c2', 'p')
    noteChanges([change('p', by('c1'))])
    assert.equal(told('c1'), null, 'its own edit')
    assert.deepEqual(told('c2'), ['p'])
  })

  it('two workers of a connection hear of each other, a call without a name of neither', () => {
    read('c1', 'p')
    noteChanges([change('p', by('c1', 'A'))])
    assert.equal(told('c1', 'A'), null)
    assert.equal(told('c1'), null)
    assert.deepEqual(told('c1', 'B'), ['p'])
    assert.equal(told('c1', 'B'), null)
    noteChanges([change('p', by('c1'))])
    assert.equal(told('c1', 'B'), null, 'perhaps its own')
    noteChanges([change('p')])
    for (const name of [null, 'A', 'B']) assert.deepEqual(told('c1', name), ['p'], String(name))
  })

  it('a row counts when it was read itself or in its table', () => {
    markCells(reader('c1'), 'r1', 'db', 'x', Date.now())
    markTable(reader('c2'), 'db', new Map([['r1', 'x']]), Date.now())
    for (const c of ['c1', 'c2']) noteRead(c, ['w'], Date.now())
    noteChanges([change('r1', bob, { what: 'cells', above: 'db', places: ['f'] }), change('r2', bob, { what: 'cells', above: 'db', places: ['f'] })])
    assert.deepEqual(told('c1'), ['r1'])
    assert.deepEqual(told('c2'), ['r1', 'r2'])
  })

  it('round more than once: who lost a change of something it read is told that not all is known, others are not', () => {
    read('c1', 'p')
    read('c2', 'q')
    noteChanges([change('p')])
    noteChanges(Array.from({ length: RING_CELLS }, (_, i) => change(`other ${i}`)))
    const look = takeChanges('c1', null)!
    assert.deepEqual([look.cells.length, look.gap, look.lost.map((x) => x.pageId)], [0, false, ['p']])
    assert.equal(takeChanges('c1', null), null, 'said once')
    assert.equal(takeChanges('c2', null), null, 'how much goes on elsewhere is nothing it hears')
    noteChanges([change('p'), change('q')])
    assert.deepEqual(told('c1'), ['p'])
    assert.deepEqual(told('c2'), ['q'])
    assert.ok(ringsSize().bytes < 1024 * 1024, `${ringsSize().bytes}`)
  })

  it('looked at before it was overwritten: nothing is lost', () => {
    read('c1', 'p')
    noteChanges([change('p')])
    assert.deepEqual(told('c1'), ['p'])
    noteChanges(Array.from({ length: 2 * RING_CELLS }, (_, i) => change(`other ${i}`)))
    assert.equal(told('c1'), null)
  })

  it('after a restart, or when the memory was given back, that is said once; not to a connection that is new', () => {
    usedBefore('c1')
    usedBefore('c1')
    const look = takeChanges('c1', null)!
    assert.deepEqual([look.gap, look.cells], [true, []])
    assert.equal(takeChanges('c1', null), null)
    assert.equal(takeChanges('new', null), null)

    read('c2', 'p')
    forgetRings()
    assert.equal(takeChanges('c2', null)?.gap, true)
    assert.equal(takeChanges('c2', null), null)
    noteChanges([change('p')])
    assert.deepEqual(told('c2'), ['p'], 'and it goes on from there')
  })

  it('each worker is told that not all is known, once', () => {
    read('c1', 'p')
    for (const lose of [() => usedBefore('c9'), forgetRings]) {
      lose()
      const conn = lose === forgetRings ? 'c1' : 'c9'
      for (const name of [null, 'A', 'B']) {
        assert.equal(takeChanges(conn, name)?.gap, true, String(name))
        assert.equal(takeChanges(conn, name), null, String(name))
      }
    }
  })

  it('what was read went out of the memory: that is said, to the connection it was of', () => {
    read('c1', 'p')
    read('c2', 'q 0')
    for (let i = 1; i <= 20_100; i++) markWhole(reader('c2'), `q ${i}`, stands(['h', 'a', '1']), '', Date.now())
    assert.equal(marksOf(reader('c1'), 'p'), undefined)
    assert.equal(takeChanges('c1', null)?.gap, true)
    assert.equal(takeChanges('c1', null), null)
  })

  it('the connection itself went out of the memory: that is said when it is back', () => {
    read('c1', 'p')
    for (let i = 0; i < 5_100; i++) read(`other ${i}`, 'q')
    assert.equal(takeChanges('c1', null)?.gap, true)
    assert.equal(takeChanges('c1', null), null)
    assert.equal(takeChanges('never here', null), null)
  })

  it('a connection that writes and closes a lot keeps no more than its share', () => {
    read('c1', 'p')
    for (let i = 0; i < 3_000; i++) noteChanges([change(`w ${i}`, by('c1', `T-${i}/1`, `w/${i}`))])
    for (let i = 0; i < 500; i++) {
      noteChanges(Array.from({ length: 20 }, () => change('p')))
      hold('c1', `w${i}`, `row ${i}`, changesOf('c1', null, () => true))
    }
    read('c1', 'p')
    // as many rows open as are kept: the next one is let through, for it would push another one out, to be held again and again
    assert.ok(isHeld('c1', 'w0', 'another row'))
    closed('c1', 'row 499')
    assert.ok(!isHeld('c1', 'w0', 'another row'))
    const { connectionBytes } = ringsSize() as unknown as { connectionBytes: number }
    assert.ok(connectionBytes < 1024 * 1024, `${connectionBytes}`)
  })

  it('what could not be told after all comes again', () => {
    read('c1', 'p')
    noteChanges([change('p')])
    takeChanges('c1', null)!.undo()
    assert.deepEqual(told('c1'), ['p'])
    usedBefore('c2')
    takeChanges('c2', null)!.undo()
    assert.equal(takeChanges('c2', null)?.gap, true)
  })

  it('two calls at once, and the first cannot tell: what it had taken is not gone with it', () => {
    read('c1', 'p')
    noteChanges([change('p')])
    const first = takeChanges('c1', null)!
    assert.equal(takeChanges('c1', null), null)
    noteChanges([change('p', bob, { places: ['b'] })])
    assert.deepEqual(takeChanges('c1', null)?.cells.map((x) => x.places), [['b']])
    first.undo()
    assert.deepEqual(takeChanges('c1', null)?.cells.map((x) => x.places), [['a']])
    assert.equal(takeChanges('c1', null), null)
    // more of them than are kept: said instead
    noteChanges(Array.from({ length: 300 }, () => change('p')))
    const many = takeChanges('c1', null)!
    takeChanges('c1', null)
    many.undo()
    assert.equal(takeChanges('c1', null)?.gap, true)
    assert.equal(takeChanges('c1', null), null)
  })

  it('told of more places than are kept: the first of them count as changed, and it is said', () => {
    markWhole(reader('c1'), 'p', stands(...Array.from({ length: 300 }, (_, i): [string, string, string] => [`h${i}`, `a${i}`, '1'])), '', Date.now())
    noteRead('c1', ['w'], Date.now())
    for (let i = 0; i < 300; i++) markTold(reader('c1'), 'p', null, [[`a${i}`, '2']])
    // all of them are again as they were read
    const now = stands(...Array.from({ length: 300 }, (_, i): [string, string, string] => [`h${i}`, `a${i}`, '1']))
    assert.ok(unreadText(marksOf(reader('c1'), 'p')!, now, null).some((u) => u.anchor === 'a0'))
    assert.equal(takeChanges('c1', null)?.gap, true)
  })

  it('a task that nobody came back to close is not held for ever', () => {
    mock.timers.enable({ apis: ['Date'], now: Date.now() })
    try {
      read('c1', 'p')
      for (let i = 0; i < 200; i++) hold('c1', null, `row ${i}`, [])
      assert.ok(isHeld('c1', null, 'row 0') && isHeld('c1', null, 'another'))
      mock.timers.tick(20 * 3_600_000)
      read('c1', 'p')
      assert.ok(isHeld('c1', null, 'another'))
      mock.timers.tick(5 * 3_600_000)
      assert.ok(!isHeld('c1', null, 'row 0') && !isHeld('c1', null, 'another'))
    } finally {
      mock.timers.reset()
    }
  })

  it('a row is held once for a change; when it was closed, a new one may hold it again', () => {
    read('c1', 'p')
    noteChanges([change('p')])
    const about = (id: string) => id === 'p'
    noteChanges([change('p', bob, { places: ['not named to it'] })])
    const [named] = newFor('c1', null, 'row', changesOf('c1', null, about))
    hold('c1', null, 'row', [named])
    assert.ok(isHeld('c1', null, 'row'))
    assert.ok(!isHeld('c1', 'w2', 'row'))
    assert.deepEqual(takeChanges('c1', null)?.cells.map((x) => x.places), [['not named to it']], 'the other one it was told of then')
    assert.equal(takeChanges('c1', 'w2')?.cells.length, 2)
    hold('c1', null, 'row', newFor('c1', null, 'row', changesOf('c1', null, about)))
    closed('c1', 'row')
    assert.ok(!isHeld('c1', null, 'row'))
    assert.equal(newFor('c1', null, 'row', changesOf('c1', null, about)).length, 0)
    noteChanges([change('p')])
    assert.equal(newFor('c1', null, 'row', changesOf('c1', null, about)).length, 1)
  })

  it('which pages a worker wrote for a task', () => {
    read('c1', 'p')
    const t = Date.now()
    noteChanges([change('before', by('c1'), { at: t - 9_000 }), change('row', by('c1'), { at: t - 5_000, what: 'cells' }), change('mine', by('c1'), { at: t }), change('named', by('c1', 'T-1/2', 'w/row'), { at: t }), change('elsewhere', by('c1', 'T-2/1', 'w/other'), { at: t }), change('p', bob, { at: t })])
    assert.deepEqual(wroteFor('c1', null, 'w/row', 'row', null).sort(), ['mine', 'named', 'row'])
    assert.deepEqual(wroteFor('c1', null, 'w/row', 'row', t - 60_000).sort(), ['before', 'mine', 'named', 'row'])
  })

  it('rows an agent changed a moment ago, for the screen; not those of people', () => {
    const cells = { what: 'cells' as const, above: 'db' }
    noteChanges([change('r1', by('c1'), cells), change('r2', bob, cells), change('p', by('c1'))])
    assert.equal(recentEdit('r1')?.via, 'Claude Code')
    assert.deepEqual([recentEdit('r2'), recentEdit('p')], [undefined, undefined])
    assert.deepEqual([...recentEdits('db').keys()], ['r1'])
    assert.equal(recentEdits('another').size, 0)
  })

  it('a look with nothing new takes next to no time', () => {
    read('c1', 'p')
    noteChanges(Array.from({ length: 2 * RING_CELLS }, (_, i) => change(`other ${i}`)))
    const time = (n: number, f: () => void) => {
      const t = performance.now()
      for (let i = 0; i < n; i++) f()
      return ((performance.now() - t) / n) * 1_000
    }
    takeChanges('c1', null)
    const quiet = time(20_000, () => takeChanges('c1', null))
    const list = [change('x')]
    const note = time(20_000, () => noteChanges(list))
    const full = time(200, () => {
      noteChanges(Array.from({ length: RING_CELLS }, () => change('x')))
      takeChanges('c1', null)
    })
    console.log(`[changeRing] a look with nothing new ${quiet.toFixed(2)} µs, a change ${note.toFixed(2)} µs, 1,024 changes noted and looked at ${(full / 1_000).toFixed(2)} ms`)
    assert.ok(quiet < 200, `${quiet} µs`)
  })
})

describe('what became of the sections that were given', () => {
  beforeEach(forgetMarks)
  const unread = (now: ReturnType<typeof stands>, agent: string | null = null) => unreadText(marksOf(reader('c1'), 'p')!, now, agent).map((u) => `${u.kind} ${u.anchor}${u.was && u.was !== u.anchor ? ` was ${u.was}` : ''}`)
  it('changed, renamed, removed, new; the same under another heading block is nothing', () => {
    markWhole(reader('c1'), 'p', stands(['h1', 'a', '1'], ['h2', 'b', '2'], ['h3', 'c', '3']), '', Date.now())
    assert.deepEqual(unread(stands(['h1', 'a', '1'], ['h2', 'b', '2'], ['h3', 'c', '3'])), [])
    assert.deepEqual(unread(stands(['h1', 'a', '9'], ['h2', 'bb', '8'], ['h4', 'd', '4'])), ['changed a', 'changed bb was b', 'removed c', 'added d'])
    assert.deepEqual(unread(stands(['x1', 'a', '1'], ['x2', 'moved', '2'], ['h3', 'c', '3'])), [])
    // what it had is not known any more: nothing is called new
    markUnsure(reader('c1'), 'p', Date.now())
    assert.deepEqual(unread(stands(['h1', 'a', '1'])), ['changed a'])
  })
})
