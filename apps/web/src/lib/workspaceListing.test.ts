// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/workspaceListing.test.ts
// The workspace switcher's order with groups and archived workspaces (docs/adr/2300-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { groupTree, placeGroups } from '@inkling/shared'
import { dropAtPointer, groupHome, stepDrop } from './groupDrag'
import { arrangeWorkspaces, dropInList, groupOfHeading, groupPath, groupsIn, groupsWithin, hasArrangement, headingId, landingWorkspace, moveId, switcherOrder, switcherParts } from './workspaceListing'

const ws = (id, name, listing) => ({ id, name, icon: null, inviteCode: '', role: 'owner', ...(listing ? { listing } : {}) })
const g = (id, name, parentId, collapsed = false) => ({ id, name, collapsed, ...(parentId ? { parentId } : {}) })

describe('arrangeWorkspaces', () => {
  it('nothing arranged: the server order, one part, no shape change', () => {
    const list = [ws('a', 'A'), ws('b', 'B'), ws('c', 'C')]
    const r = arrangeWorkspaces(list, [])
    assert.deepEqual(r.ungrouped.map((w) => w.id), ['a', 'b', 'c'])
    assert.deepEqual(r.groups, [])
    assert.deepEqual(r.archived, [])
    assert.equal(hasArrangement(list, []), false)
    assert.deepEqual(switcherOrder(list, []).map((w) => w.id), ['a', 'b', 'c'])
  })

  it('ungrouped first, groups in order with positions, archived last by name', () => {
    const list = [
      ws('a', 'Alpha'),
      ws('b', 'Beta', { groupId: 'g2', group: 'Contests', position: 1 }),
      ws('c', 'Gamma', { groupId: 'g2', group: 'Contests', position: 0 }),
      ws('d', 'Delta', { groupId: 'g1', group: 'Classes' }),
      ws('e', 'Zulu old', { archived: true, groupId: 'g2', group: 'Contests', position: 2 }),
      ws('f', 'Echo old', { archived: true }),
      ws('h', 'Hotel', { position: 0 }),
    ]
    const groups = [g('g1', 'Classes'), g('g2', 'Contests')]
    const r = arrangeWorkspaces(list, groups)
    assert.deepEqual(r.ungrouped.map((w) => w.id), ['h', 'a'], 'positioned first, then server order')
    assert.deepEqual(r.groups.map((x) => [x.group.id, x.items.map((w) => w.id)]), [['g1', ['d']], ['g2', ['c', 'b']]])
    assert.deepEqual(r.archived.map((w) => w.id), ['f', 'e'])
    assert.deepEqual(switcherOrder(list, groups).map((w) => w.id), ['h', 'a', 'd', 'c', 'b', 'f', 'e'])
    assert.equal(hasArrangement(list, groups), true)
  })

  it('a group id the list no longer has counts as no group; an empty group still shows', () => {
    const r = arrangeWorkspaces([ws('a', 'A', { groupId: 'gone', group: 'Gone' })], [g('g1', 'Empty')])
    assert.deepEqual(r.ungrouped.map((w) => w.id), ['a'])
    assert.deepEqual(r.groups.map((x) => [x.group.id, x.items.length]), [['g1', 0]])
  })

  it('archived only: the shape changes even without groups', () => {
    assert.equal(hasArrangement([ws('a', 'A', { archived: true })], []), true)
  })
})

describe('dropInList: a workspace dragged through the headings and rows', () => {
  const list = ['heading:', 'a', 'b', 'heading:g1', 'c', 'heading:g2']
  const drop = (id, over) => dropInList(list, list.indexOf(id), list.indexOf(over))
  it('inside its group, into another one, into an empty one, and out again', () => {
    assert.deepEqual(drop('a', 'b'), { groupId: null, ids: ['b', 'a'] })
    assert.deepEqual(drop('a', 'c'), { groupId: 'g1', ids: ['c', 'a'] })
    assert.deepEqual(drop('a', 'heading:g1'), { groupId: 'g1', ids: ['a', 'c'] }, 'down past a heading: first there')
    assert.deepEqual(drop('a', 'heading:g2'), { groupId: 'g2', ids: ['a'] })
    assert.deepEqual(drop('c', 'heading:g1'), { groupId: null, ids: ['a', 'b', 'c'] }, 'up past a heading: last in the one above')
    assert.deepEqual(drop('c', 'a'), { groupId: null, ids: ['c', 'a', 'b'] })
    assert.deepEqual(drop('c', 'heading:'), { groupId: null, ids: ['c', 'a', 'b'] }, 'above everything: first of the first part')
  })
  it('nothing to do: dropped where it was, a heading, not in the list', () => {
    assert.equal(drop('a', 'a'), null)
    assert.equal(drop('a', 'heading:'), null)
    assert.equal(drop('heading:g1', 'a'), null)
    assert.equal(drop('x', 'a'), null)
    assert.equal(drop('a', 'x'), null)
  })
})

// A ( A1 ( A1x ), A2 ), B, C
const nested = [g('A', 'Contests'), g('A1', 'Done', 'A'), g('A1x', '2025', 'A1'), g('A2', 'Open', 'A'), g('B', 'Classes'), g('C', 'Misc')]
const shape = (groups) => groupTree(groups).map((x) => '-'.repeat(x.depth) + x.group.id).join(' ')

describe('groups inside groups', () => {
  it('each before the ones inside it, whatever order they come in; nothing is lost to a missing parent or a loop', () => {
    assert.equal(shape(nested), 'A -A1 --A1x -A2 B C')
    assert.equal(shape([g('A1x', 'x', 'A1'), g('B', 'B'), g('A1', 'x', 'A'), g('A', 'A')]), 'B A -A1 --A1x')
    assert.equal(shape([g('A', 'A', 'gone'), g('B', 'B')]), 'A B')
    assert.equal(shape([g('A', 'A', 'B'), g('B', 'B', 'A'), g('C', 'C')]), 'C A -B')
  })
  it('placeGroups: in, out, order, what is inside goes along; not into itself, not a fourth level', () => {
    const put = (parentId, ids) => { const r = placeGroups(nested, parentId, ids); return typeof r === 'string' ? r : shape(r) }
    assert.equal(put('A', ['A1', 'B', 'A2']), 'A -A1 --A1x -B -A2 C')
    assert.equal(put(null, ['A', 'A1', 'B', 'C']), 'A -A2 A1 -A1x B C')
    assert.equal(put('B', ['A1']), 'A -A2 B -A1 --A1x C')
    assert.equal(put('A1', ['A2']), 'A -A1 --A2 --A1x B C', 'those not listed keep their order after the listed ones')
    assert.equal(put(undefined, ['C', 'A2', 'A1']), 'C A -A2 -A1 --A1x B', 'a tab without parents only changes the order')
    assert.equal(put('A', ['A']), 'loop')
    assert.equal(put('A1x', ['A']), 'loop')
    assert.equal(put('A1x', ['B']), 'depth')
    assert.equal(put('B', ['A']), 'depth')
    assert.equal(put('x', ['A']), 'missing')
    assert.equal(put(null, ['x']), 'missing')
    assert.equal(placeGroups(nested, null, ['A1']).find((x) => x.id === 'A1').parentId, undefined)
  })
  it('paths, what is within, what is directly inside', () => {
    assert.equal(groupPath(nested, 'A1x'), 'Contests / Done / 2025')
    assert.equal(groupPath(nested, 'B'), 'Classes')
    assert.equal(groupPath(nested, 'gone'), '')
    assert.deepEqual([...groupsWithin(nested, 'A')], ['A', 'A1', 'A1x', 'A2'])
    assert.deepEqual(groupsIn(nested, 'A'), ['A1', 'A2'])
    assert.deepEqual(groupsIn(nested, null), ['A', 'B', 'C'])
    assert.equal(groupOfHeading(headingId('A')), 'A')
    assert.equal(groupOfHeading(headingId(null)), null)
    assert.equal(groupOfHeading('A'), null)
  })
  const list = [ws('a', 'a', { groupId: 'A' }), ws('x', 'x', { groupId: 'A1x' }), ws('y', 'y', { groupId: 'A1x' }), ws('o', 'o', { groupId: 'A2' }), ws('n', 'n')]
  it('the switcher: order, counts with what is inside, folded with what is inside, the open workspace stays', () => {
    assert.deepEqual(switcherOrder(list, nested).map((w) => w.id), ['n', 'a', 'x', 'y', 'o'])
    const say = (groups, open) => switcherParts(arrangeWorkspaces(list, groups).groups, open).map((p) => `${'-'.repeat(p.depth)}${p.group.id}${p.open ? '' : '+'}${p.count}[${p.shown.map((w) => w.id)}]${p.empty ? '0' : ''}`).join(' ')
    assert.equal(say(nested, 'n'), 'A4[a] -A12[] --A1x2[x,y] -A21[o] B0[]0 C0[]0', 'a group with only groups in it is not called empty')
    const fold = (...ids) => nested.map((x) => ({ ...x, collapsed: ids.includes(x.id) }))
    assert.equal(say(fold('A'), 'n'), 'A+4[] B0[]0 C0[]0')
    assert.equal(say(fold('A'), 'y'), 'A+4[y] B0[]0 C0[]0')
    assert.equal(say(fold('A', 'A1x'), 'a'), 'A+4[a] B0[]0 C0[]0')
    assert.equal(say(fold('A1'), 'x'), 'A4[a] -A1+2[x] -A21[o] B0[]0 C0[]0')
  })
  it('a workspace dropped under the heading of a group inside another one is in that one', () => {
    const l = ['heading:', 'n', 'heading:A', 'a', 'heading:A1', 'heading:A1x', 'x']
    assert.deepEqual(dropInList(l, 1, 4), { groupId: 'A1', ids: ['n'] })
    assert.deepEqual(dropInList(l, 1, 3), { groupId: 'A', ids: ['a', 'n'] })
  })
})

describe('a group dragged', () => {
  // headings 20 high, one row of 30 under A, A2 and B; 10 between the parts
  const boxes = [
    { id: null, top: 0, head: 20, bottom: 50 },
    { id: 'A', top: 60, head: 80, bottom: 110 },
    { id: 'A1', top: 120, head: 140, bottom: 140 },
    { id: 'A1x', top: 150, head: 170, bottom: 170 },
    { id: 'A2', top: 180, head: 200, bottom: 230 },
    { id: 'B', top: 240, head: 260, bottom: 290 },
    { id: 'C', top: 300, head: 320, bottom: 320 },
  ]
  const at = (id, y, steps = 0) => {
    const d = dropAtPointer(nested, id, boxes, y, steps)
    return d && `${d.into ? `in ${d.into}` : `after ${d.after}`} ${d.parentId}:${d.ids}${d.stays ? ' =' : ''}`
  }
  it('the middle of a heading: inside, after the ones there; too deep there: the space beside it', () => {
    assert.equal(at('C', 70), 'in A A:A1,A2,C')
    assert.equal(at('C', 252), 'in B B:C')
    assert.equal(at('C', 130), 'in A1 A1:A1x,C')
    assert.equal(at('C', 160), 'after A1 A1:C,A1x', 'the third level holds no groups')
    assert.equal(at('A', 252), 'after null null:A,B,C =', 'three levels do not go inside anything')
    assert.equal(at('A', 275), 'after B null:B,A,C')
    assert.equal(at('A2', 70), 'in A A:A1,A2 =', 'already the last one there')
  })
  it('between the parts: its own level where that is possible, sideways for another one', () => {
    assert.equal(at('C', 235), 'after A2 null:A,C,B')
    assert.equal(at('C', 235, 1), 'after A2 A:A1,A2,C')
    assert.equal(at('C', 235, 5), 'after A2 A2:C')
    assert.equal(at('C', 145), 'after A1 A1:C,A1x', 'before a third-level group there is only the third level')
    assert.equal(at('B', 0), 'after null null:B,A,C')
    assert.equal(at('B', 900), 'after C null:A,C,B')
  })
  it('out of its group, and nothing where it already is', () => {
    assert.equal(at('A2', 235), 'after A1x A:A1,A2 =')
    assert.equal(at('A2', 215, -1), 'after A1x null:A,A2,B,C')
    assert.equal(at('A1', 295, -1), 'after B null:A,B,A1,C')
    assert.equal(at('A1', 130), 'after A A:A1,A2 =', 'over itself')
    assert.equal(at('gone', 0), null)
  })
  it('the keys walk the same places', () => {
    let d = groupHome(nested, 'C')
    assert.ok(d.stays)
    const go = (...keys) => { for (const k of keys) d = stepDrop(nested, 'C', d, k); return `${d.parentId}:${d.ids}` }
    assert.equal(go('down'), 'null:A,B,C', 'the end stays the end')
    assert.equal(go('in'), 'B:C')
    assert.equal(go('in'), 'B:C')
    assert.equal(go('out', 'up'), 'null:A,C,B')
    assert.equal(go('in'), 'A:A1,A2,C')
    assert.equal(go('up'), 'A:A1,C,A2')
    assert.equal(go('up'), 'A1:C,A1x')
    assert.equal(go('up', 'up'), 'null:C,A,B')
    assert.equal(go('up', 'out'), 'null:C,A,B')
    let a = groupHome(nested, 'A')
    a = stepDrop(nested, 'A', a, 'in')
    assert.ok(a.stays, 'nothing before it to go into')
    assert.equal(`${stepDrop(nested, 'A', a, 'down').ids}`, 'B,A,C')
  })
})

describe('landingWorkspace', () => {
  const list = [ws('a', 'A', { archived: true }), ws('b', 'B', { groupId: 'g', group: 'G' }), ws('c', 'C')]
  it('the last one used wins, archived or not', () => {
    assert.equal(landingWorkspace(list, [g('g', 'G')], 'a').id, 'a')
  })
  it('otherwise the first not archived in switcher order', () => {
    assert.equal(landingWorkspace(list, [g('g', 'G')], null).id, 'c')
    assert.equal(landingWorkspace(list, [g('g', 'G')], 'missing').id, 'c')
  })
  it('everything archived: the first one', () => {
    assert.equal(landingWorkspace([ws('x', 'X', { archived: true })], [], null).id, 'x')
  })
})

describe('moveId', () => {
  it('moves inside the list and ignores out-of-range moves', () => {
    assert.deepEqual(moveId(['a', 'b', 'c'], 0, 2), ['b', 'c', 'a'])
    assert.deepEqual(moveId(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b'])
    assert.deepEqual(moveId(['a', 'b'], 0, 5), ['a', 'b'])
  })
})
