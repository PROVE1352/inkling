import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { comesUnderLimit, holdsLimited, limitSource } from './pageLimit'

const p = (id: string, parentId: string | null, more: object = {}) => ({ id, parentId, title: id, kind: 'doc' as const, ...more })
const pages = [
  p('board', null, { limited: true, limitedTo: ['Execs'], kind: 'folder' }),
  p('minutes', 'board', { limited: true }),
  p('pay', 'board', { limited: true, limitedTo: ['HR'] }),
  p('open', null),
  p('db', null, { kind: 'collection' }),
  p('row', 'db', { limited: true, limitedTo: ['HR'] }),
  p('plain', null, { kind: 'collection' }),
]

describe('pages only some roles see, in words', () => {
  it('names the nearest page with a limit of its own', () => {
    assert.equal(limitSource(pages, 'minutes')?.id, 'board')
    assert.equal(limitSource(pages, 'pay')?.id, 'pay')
    assert.equal(limitSource(pages, 'open'), null)
    assert.equal(limitSource(pages, null), null)
  })
  it('an open database with limited rows, never a limited one', () => {
    assert.equal(holdsLimited(pages, pages[4]), true)
    assert.equal(holdsLimited(pages, pages[6]), false)
    assert.equal(holdsLimited(pages, pages[0]), false)
  })
  it('asks before a page everyone sees comes under a limit, not when it is limited already', () => {
    assert.equal(comesUnderLimit(pages, ['open'], 'minutes')?.id, 'board')
    assert.equal(comesUnderLimit(pages, ['pay'], 'board'), null)
    assert.equal(comesUnderLimit(pages, ['open'], null), null)
  })
})
