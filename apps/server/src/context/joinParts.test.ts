// The body of a section from its index parts: a long line is cut between them, and must come back whole (docs/adr/2938-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { asLoggedInPieces, chunkBlocks, joinParts, mayBePiece, splitSections } from './chunker'
import type { AnyBlock } from '../md/convert'

const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text, styles: {} }] }) as unknown as AnyBlock
const ko = (n: number) => Array.from({ length: n }, (_, i) => String.fromCharCode(0xac00 + ((i * 37) % 9000))).join('')
/** Joined again, and the body it was made from. */
const both = (...blocks: AnyBlock[]) => {
  const [s] = splitSections(blocks)
  const chunks = chunkBlocks(blocks)
  return { parts: chunks.map((c) => c.text), joined: joinParts(chunks.map((c) => c.text), chunks[0].headingPath, s.version), text: s.text }
}

describe('index parts of a long line', () => {
  it('are one line again, whatever its length and what stands around it', () => {
    for (const n of [599, 600, 601, 1199, 1200, 1201, 1800, 5000]) {
      const b = both(para('before'), para(ko(n)), para('after'), para(ko(n)))
      assert.equal(b.joined, b.text, String(n))
      if (n > 600) assert.notEqual(b.parts.join('\n'), b.text, 'they were cut')
    }
    const en = both(para('word and '.repeat(900).trim()), para('x'))
    assert.equal(en.joined, en.text)
  })

  it('a line that only has the length of a piece keeps its line break', () => {
    // 600 letters are 150 tokens: not cut, but alone in its part before a line that is
    for (const list of [[para('a'.repeat(600)), para(ko(700))], [para(ko(1200)), para('b')], [para('a'.repeat(600)), para(ko(1200)), para('c'.repeat(600)), para(ko(900))]]) {
      const b = both(...list)
      assert.equal(b.joined, b.text)
    }
  })

  it('no character is cut in two', () => {
    const b = both(para(`${ko(599)}😀${ko(599)}😀${ko(40)}`))
    assert.ok(b.parts.length > 1 && b.parts.every((p) => p === Buffer.from(p).toString()))
    assert.equal(b.joined, b.text)
  })

  it('parts that are not the body any more are lines of their own', () => {
    assert.equal(joinParts([ko(600), 'rest'], 'A', 'another'), `${ko(600)}\nrest`)
  })

  it('the text as an older row has it', () => {
    assert.equal(asLoggedInPieces('short\nlines'), null)
    assert.equal(asLoggedInPieces(`x\n${ko(1300)}`), `x\n${ko(1300).slice(0, 600)}\n${ko(1300).slice(600, 1200)}\n${ko(1300).slice(1200)}`)
    assert.equal(asLoggedInPieces(`${ko(599)}😀${ko(9)}`), `${ko(599)}\ufffd\n\ufffd${ko(9)}`)
    assert.ok(mayBePiece(ko(600)) && !mayBePiece(ko(599)))
  })
})
