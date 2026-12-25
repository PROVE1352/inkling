// Names after an @ in a comment (docs/adr/2912-*): the longest member name that fits, and a cost that does not
// grow with members times @.
// Run: cd apps/server && node --import tsx --test src/mcpTools/commentMentions.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { namesIn } from './commentMentions'

const people = (...names: string[]) => names.map((name, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name }))
const named = (text: string, ...names: string[]) => [...namesIn(text, people(...names)).named.values()]

describe('names in a comment', () => {
  it('the longest name that fits and ends there, in any letter case', () => {
    assert.deepEqual(named('@ann lee and @Ann', 'Ann', 'Ann Lee'), ['@ann lee', '@Ann'])
    assert.deepEqual(named('@Annabel', 'Ann'), [])
    assert.deepEqual(named('@Bob에게 @김철님 @김철수', 'Bob', '김철'), ['@Bob', '@김철'])
    assert.deepEqual(named('@Bob Leeds', 'Bob', 'Bob Lee'), ['@Bob'], 'a longer name that does not end here leaves the shorter one')
    assert.deepEqual(named('hey @İnci!', 'İnci').length, 1)
    assert.deepEqual(named('İ @Bob Lee', 'Bob Lee').length, 1, 'a letter that grows in lower case moves nothing')
  })

  it('looks at the first hundred @ only and says so', () => {
    const r = namesIn(`${'@x '.repeat(100)}@Bob`, people('Bob'))
    assert.equal(r.named.size, 0)
    assert.match([...r.missed].flat().join(' '), /after the first 100 @ not looked at/)
    assert.equal(namesIn(`${'@x '.repeat(99)}@Bob`, people('Bob')).named.size, 1)
  })

  it('1,000 members and the worst comments take less than 10 ms', () => {
    const members = people(...Array.from({ length: 1000 }, (_, i) => `${'a'.repeat(1 + (i % 50))} ${i}`))
    const same = people(...Array.from({ length: 1000 }, () => 'Sam'))
    for (const [text, list] of [
      ['@a '.repeat(1333), members],
      [`@${'a'.repeat(38)} `.repeat(100), members],
      ['@'.repeat(4000), members],
      ['`@a'.repeat(1333), members],
      ['@Sam '.repeat(800), same],
      [`@[a](user:${members[999].id}) `.repeat(80), members],
      [`@${'a'.repeat(3999)}`, members],
    ] as const) {
      let best = Infinity
      for (let i = 0; i < 5; i++) {
        const t = performance.now()
        namesIn(text, list)
        best = Math.min(best, performance.now() - t)
      }
      assert.ok(best < 10, `${best.toFixed(1)} ms for ${text.slice(0, 20)}…`)
    }
  })
})
