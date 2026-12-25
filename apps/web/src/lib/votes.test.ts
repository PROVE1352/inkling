import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { matchesViewFilter, type CollectionField } from '@inkling/shared'
import { VOTE_FILTERS, outOfVotes, tallyVotes, voteCondition, voteFilterOf, votePatches, votesOf, withMyVote } from './votes'

const F = (votes: CollectionField['votes'] = {}): CollectionField => ({ id: 'v', name: 'Votes', type: 'votes', votes })
const row = (id: string, n: number, voters?: string[], mine = false) => ({
  id,
  title: id,
  props: { v: n, ...(voters ? { 'voters:v': voters } : {}), ...(mine ? { 'voted:v': true } : {}) } as Record<string, unknown>,
})

describe('votes on the screen', () => {
  it('reads count, my vote and voters; hidden names are null, not an empty list', () => {
    assert.deepEqual(votesOf(row('a', 2, ['x', 'me'], true).props, F()), { count: 2, mine: true, voters: ['x', 'me'] })
    assert.deepEqual(votesOf({}, F()), { count: 0, mine: false, voters: [] })
    assert.deepEqual(votesOf(row('a', 2, ['x']).props, F({ anonymous: true })), { count: 2, mine: false, voters: null })
  })

  it('puts my vote in and takes it out, and leaves the others where they are', () => {
    const voted = withMyVote(row('a', 1, ['x']).props, F(), true, 'me')
    assert.deepEqual(voted, { v: 2, 'voted:v': true, 'voters:v': ['x', 'me'] })
    assert.deepEqual(withMyVote({ ...voted }, F(), false, 'me'), { v: 1, 'voted:v': null, 'voters:v': ['x'] })
    assert.equal(withMyVote(row('a', 1, ['me'], true).props, F(), true, 'me'), null)
    assert.deepEqual(withMyVote(row('a', 3).props, F({ anonymous: true }), true, 'me'), { v: 4, 'voted:v': true })
  })

  it('one vote each: the row it leaves changes too', () => {
    const rows = [row('a', 2, ['x', 'me'], true), row('b', 0, []), row('c', 1, ['x'])]
    const p = votePatches(rows, F({ single: true }), 'b', true, 'me')
    assert.deepEqual([...p.keys()], ['a', 'b'])
    assert.equal(p.get('a')!.v, 1)
    assert.deepEqual([...votePatches(rows, F(), 'b', true, 'me').keys()], ['b'])
  })

  it('counts what each person has used, and when I have none left', () => {
    const rows = [row('a', 2, ['x', 'me'], true), row('b', 1, ['x']), row('c', 1, [])]
    const s = tallyVotes(rows, F())
    assert.deepEqual([s.mine, s.total, [...s.people]], [1, 4, [['x', 2], ['me', 1]]])
    assert.equal(outOfVotes(F({ max: 1 }), 1), true)
    assert.equal(outOfVotes(F({ max: 2 }), 1), false)
    assert.equal(outOfVotes(F(), 500), false)
    assert.equal(outOfVotes(F({ single: true }), 1), false) // it moves
  })

  it('the filter\'s words mean what they say, and survive being stored', () => {
    const rows = [row('none', 0, []), row('one', 1, ['me'], true), row('two', 2, ['x', 'y']), row('three', 3, ['x', 'y', 'me'], true)]
    const left = (kind: (typeof VOTE_FILTERS)[number], n: number) => rows.filter((r) => matchesViewFilter(r.props, [F()], { mode: 'and', items: [voteCondition('v', kind, n)] })).map((r) => r.id)
    assert.deepEqual(left('atLeast', 2), ['two', 'three'])
    assert.deepEqual(left('atLeast', 0), ['none', 'one', 'two', 'three'])
    assert.deepEqual(left('atMost', 1), ['none', 'one'])
    assert.deepEqual(left('none', 1), ['none'])
    assert.deepEqual(left('mine', 1), ['one', 'three'])
    assert.deepEqual(left('notMine', 1), ['none', 'two'])
    for (const kind of VOTE_FILTERS) assert.equal(voteFilterOf(voteCondition('v', kind, 4))?.kind, kind)
    assert.equal(voteFilterOf(voteCondition('v', 'atLeast', 4))?.n, 4)
    assert.equal(voteFilterOf({ fieldId: 'v', op: 'eq', value: 3 }), null)
  })
})
