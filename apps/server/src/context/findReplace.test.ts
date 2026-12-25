import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { replaceOnce } from './findReplace'

const near = (r: ReturnType<typeof replaceOnce>) => (r.ok ? assert.fail(r.markdown) : r)

describe('replaceOnce', () => {
  it('changes the one place, and only there', () => {
    assert.deepEqual(replaceOnce('a b c', 'b', 'x'), { ok: true, markdown: 'a x c' })
    assert.deepEqual(replaceOnce('keep $1', 'keep', '$& $1'), { ok: true, markdown: '$& $1 $1' }) // no replacement patterns
    assert.deepEqual(replaceOnce('one two', ' two', ''), { ok: true, markdown: 'one' })
  })

  it('two places, overlapping ones too, change nothing and are both shown', () => {
    const r = near(replaceOnce('port 80\n\nport 81', 'port', 'p'))
    assert.deepEqual([r.count, r.near], [2, ['port 80', 'port 81']])
    assert.equal(near(replaceOnce('aaa', 'aa', 'b')).count, 2)
  })

  it('escaping backslashes and hidden characters do not hide a place', () => {
    assert.deepEqual(replaceOnce('set max\\_conn\\_age now', 'max_conn_age', 'ttl'), { ok: true, markdown: 'set ttl now' })
    assert.deepEqual(replaceOnce('| a\\|b |', 'a|b', 'x'), { ok: true, markdown: '| x |' })
    assert.deepEqual(replaceOnce('a max_conn b', 'max\\_conn', 'x'), { ok: true, markdown: 'a x b' })
    assert.deepEqual(replaceOnce('회의\u200B록 초안', '회의록', '기록'), { ok: true, markdown: '기록 초안' })
    assert.deepEqual(replaceOnce('회의\u200B록 초안', '회의\\u200B록', '기록'), { ok: true, markdown: '기록 초안' })
    // written plainly in one place: the escaped one is another text
    assert.deepEqual(replaceOnce('a_b and a\\_b', 'a_b', 'x'), { ok: true, markdown: 'x and a\\_b' })
    assert.equal(near(replaceOnce('a\\_b and a\\_b', 'a_b', 'x')).count, 2)
  })

  it('no place: the closest lines as they are written, few and short', () => {
    const md = '## Plan\n\nThe **rollback** job waits for [health](https://x.test/h).\n\n* Tell the channel\n* Something else'
    const r = near(replaceOnce(md, 'The rollback job waits for health.', 'x'))
    assert.deepEqual([r.count, r.near], [0, ['The **rollback** job waits for [health](https://x.test/h).']])
    assert.deepEqual(near(replaceOnce(md, 'zebra quartz', 'x')).near, [])
    assert.deepEqual(near(replaceOnce(md, '***', 'x')).near, [])
    const long = `${'filler words here '.repeat(100)}the needle is in here${' more filler'.repeat(100)}`
    const [part] = near(replaceOnce(long, 'the needle was in here', 'x')).near
    assert.match(part, /^….*needle.*…$/)
    assert.ok(part.length < 250)
  })
})
