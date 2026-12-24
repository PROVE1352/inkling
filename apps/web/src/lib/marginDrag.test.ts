import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pointInText, textPosNear } from './marginDrag'

const box = { left: 500, right: 1200, top: 240, bottom: 430 }

describe('a drag that starts outside the text', () => {
  it('under the text: its end, whatever the column', () => {
    assert.deepEqual(pointInText(520, 700, box), { left: 1199, top: 429 })
    assert.deepEqual(pointInText(100, 431, box), { left: 1199, top: 429 })
  })
  it('above the text: its start', () => {
    assert.deepEqual(pointInText(900, 100, box), { left: 501, top: 241 })
  })
  it('in a side margin: the start or the end of the line at that height', () => {
    assert.deepEqual(pointInText(300, 320, box), { left: 501, top: 320 })
    assert.deepEqual(pointInText(1400, 320, box), { left: 1199, top: 320 })
  })
  it('over the text: the pointer itself', () => {
    assert.deepEqual(pointInText(640, 320, box), { left: 640, top: 320 })
  })
  it('a position between blocks goes to the nearest text, backwards first', () => {
    // text at 3..8 and 12..15
    const doc = { content: { size: 17 }, resolve: (p: number) => ({ parent: { inlineContent: (p >= 3 && p <= 8) || (p >= 12 && p <= 15) } }) }
    assert.equal(textPosNear(doc, 5), 5)
    assert.equal(textPosNear(doc, 10), 8)
    assert.equal(textPosNear(doc, 17), 15)
    assert.equal(textPosNear(doc, 0), 3)
    assert.equal(textPosNear(doc, 17, 1), null)
  })
})
