// Which reverts take a line out of the page that was only moved there (docs/adr/2936-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { RevertChangeDTO } from '@inkling/shared'
import { bringsBack, loneHalves, takesOut } from './revertMoves'

const change = (...now: string[]) => ({ seq: '1', texts: now.map((n) => ({ now: n, then: '' })) }) as unknown as RevertChangeDTO
const flagged = (now: string, removal: { before: string; after: string }, left: string[] = []) => bringsBack([change(now)], [removal], left).length === 1

describe('text that a change brought from elsewhere', () => {
  it('a line that another change took away, also as another kind of block', () => {
    assert.ok(flagged('a paragraph of Tim', { before: 'x\na paragraph of Tim', after: 'x' }))
    assert.ok(flagged('- short', { before: 'short', after: '' }))
    assert.ok(flagged('회의는 금요일에 합니다', { before: '회의는 금요일에 합니다', after: '' }))
  })
  it('a line that was edited on its way', () => {
    assert.ok(flagged('the agenda for Monday at noon', { before: 'the agenda for Monday', after: '' }))
  })
  it('not one that the page still has elsewhere', () => {
    assert.ok(!flagged('a paragraph of Tim', { before: 'a paragraph of Tim', after: '' }, ['* a paragraph of Tim']))
  })
  it('not new text, or a line that was edited in its place', () => {
    assert.ok(!flagged('something new here', { before: 'a paragraph of Tim', after: '' }))
    assert.ok(!flagged('hello huge world foo bar', { before: 'hello world foo bar', after: 'hello big world foo bar' }, ['hello big world foo bar']))
  })
  it('a part of a line, however short, and a short line that is now part of a longer one', () => {
    assert.ok(flagged('- Tim', { before: '- Tim Three item', after: 'Three item' }, ['Three item']))
    assert.ok(flagged('the agent wrote this and call Tim', { before: 'call Tim', after: '' }, ['the agent']))
    assert.ok(flagged('one two three four five six and then the long rest of the agent', { before: 'one two three of something quite different that is long', after: '' }))
  })
  it('not because of one common word', () => {
    assert.ok(!flagged('we buy apples and pears tomorrow', { before: 'apples are cheap now', after: '' }))
  })
  it('which changes take a line out at all', () => {
    assert.equal(takesOut([change('a line')], ['a line']).length, 0)
    assert.equal(takesOut([change('a line')], ['another']).length, 1)
  })
})

describe('text that one change moved inside its section', () => {
  const out = { now: 'a paragraph of Tim', then: '' }
  const back = { now: '', then: 'a paragraph of Tim' }
  const line = { now: 'the top line of the bot', then: 'the top line' }
  it('is not taken out when the place it goes back to stays, nor put back when the place it leaves stays', () => {
    const top = { now: 'top bot', then: 'top\na paragraph of Tim', there: 'top bot typed' }
    assert.deepEqual(loneHalves([out, line], [top], ['top bot typed', 'the top line'], []), [out])
    assert.deepEqual(loneHalves([back, line], [{ ...out, there: 'a paragraph of Tim today' }], ['a paragraph of Tim', 'a paragraph of Tim today'], []), [back])
  })
  it('also when a word was added to it on its way', () => {
    assert.deepEqual(loneHalves([{ now: 'a paragraph of Tim edited', then: '' }], [{ now: 'x', then: 'y\na paragraph of Tim', there: 'z' }], ['z'], []).length, 1)
    assert.deepEqual(loneHalves([back], [{ now: 'a paragraph of Tim edited', then: '', there: 'other' }], ['other'], []).length, 1)
  })
  it('also when it is one word of a longer line, joined to another line', () => {
    const joined = { now: 'Two alpha beta gamma Tim', then: 'Two alpha beta gamma' }
    const stays = [{ now: '', then: '- Tim wrote entry', there: '' }, { now: 'wrote entry', then: '', there: 'wrote entry' }]
    assert.deepEqual(loneHalves([joined], stays, ['Two alpha beta gamma', 'wrote entry'], []), [joined])
    // a word that is still on the page is not lost
    assert.deepEqual(loneHalves([joined], stays, ['Two alpha beta gamma', 'wrote entry', 'Tim'], []), [])
  })
  it('lines that only look alike are undone on their own', () => {
    const two = { now: 'Two alpha beta gamma bot', then: 'Two alpha beta gamma' }
    assert.deepEqual(loneHalves([two], [{ now: 'One alpha beta gamma bot', then: 'One alpha beta gamma', there: 'One alpha beta gamma bot typed' }], ['Two alpha beta gamma', 'One alpha beta gamma bot typed'], []), [])
  })
})
