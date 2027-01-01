// Halves of surrogate pairs in the JSON of a request (wellFormed.ts): the same as replacing them in every string and name after parsing, and quick.
// Run: cd apps/server && npx tsx --test src/wellFormed.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { wellFormed, wellFormedJson } from './wellFormed'

const deep = (v: unknown): unknown =>
  typeof v === 'string' ? wellFormed(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [wellFormed(k), deep(x)])) : v

describe('wellFormedJson', () => {
  it('values and names, at any depth; pairs, escaped backslashes and everything else stay', () => {
    const parts = ['\\ud83d\\ude00', '\\ud83d', '\\ude00', '\\UD83D', '\\\\ud83d', '\\\\\\ud83d', '\\uD83D\\uDE00', '😀', '가', '\\n', '\\"', '\\\\', 'u', '\\ud83d\\ud83d\\ude00', '\\udc00\\udc00', '\\ufffd', '\\u0041', 'd83d']
    let seed = 7
    const pick = () => parts[(seed = (seed * 1103515245 + 12345) % 2147483648) % parts.length]
    let checked = 0
    for (let i = 0; i < 3_000; i++) {
      const s = () => Array.from({ length: 1 + (i % 7) }, pick).join('')
      const text = `{"${s()}":["${s()}",{"k${s()}":"${s()}"}],"n":1}`
      let plain: unknown
      try {
        plain = JSON.parse(text)
      } catch {
        continue // \U is no JSON
      }
      checked++
      assert.deepEqual(JSON.parse(wellFormedJson(text)), deep(plain), text)
    }
    assert.ok(checked > 1_000)
  })
  it('a text without a half is the same string', () => {
    for (const s of ['', '{}', JSON.stringify({ a: '😀 가각 \\ud83d' }), '{"a":"\\ud83d\\ude00"}']) assert.equal(wellFormedJson(s), s)
  })
  it('large bodies: milliseconds, whatever they hold', () => {
    const n = 4 * 1024 * 1024
    for (const unit of ['가나다 abc ', '\\ud83d\\ude00', '\\udc00', '\\\\', '\\n\\"']) {
      const body = `"${unit.repeat(Math.floor(n / unit.length))}"`
      const t = performance.now()
      wellFormedJson(body)
      assert.ok(performance.now() - t < 1_500, `${unit}: ${performance.now() - t} ms`)
    }
  })
})
