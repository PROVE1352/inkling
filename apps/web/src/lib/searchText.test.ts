// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fromMatch, pagePath, searchTerms } from './searchText'

describe('searchText', () => {
  it('marks the phrase first, then its words', () => {
    assert.deepEqual(searchTerms('  weekly  notes '), ['weekly  notes', 'weekly', 'notes'])
    assert.deepEqual(searchTerms('일정'), ['일정'])
    assert.deepEqual(searchTerms('  '), [])
  })
  it('a line starts shortly before the match, at a word', () => {
    const text = '개요 첫 문단입니다. 긴 글 모음을 참고합니다. 그리고 일정은 수요일입니다'
    const out = fromMatch(text, '일정')
    assert.ok(out.startsWith('…') && out.indexOf('일정') <= 15, out)
    assert.equal(fromMatch('일정은 수요일', '일정'), '일정은 수요일')
    assert.equal(fromMatch(text, '없는 말'), text)
  })
  it('a match in a long run without spaces stays in the line', () => {
    const out = fromMatch('가'.repeat(60) + '일정', '일정')
    assert.ok(out.endsWith('일정') && out.length < 20, out)
  })
  it('the way to a page, also when parents point at each other', () => {
    const p = (id, title, parentId) => [id, { id, title, parentId }]
    const byId = new Map([p('a', 'A', null), p('b', '', 'a'), p('x', 'X', 'y'), p('y', 'Y', 'x')])
    assert.equal(pagePath(byId, 'b', 'Untitled'), 'A › Untitled')
    assert.equal(pagePath(byId, null, 'Untitled'), '')
    assert.equal(pagePath(byId, 'x', 'Untitled'), 'Y › X')
    const deep = new Map([p('1', 'One', null), p('2', 'Two', '1'), p('3', 'Three', '2'), p('4', 'Four', '3')])
    assert.equal(pagePath(deep, '4', 'Untitled'), 'One › … › Four')
  })
})
