import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { outOfSight, placeAtAnchor, placeBeside } from './anchorPlace'

const view = { top: 0, bottom: 900, left: 0, right: 1440 }
const at = (top: number, left = 400, w = 80, h = 30) => ({ top, bottom: top + h, left, right: left + w })

describe('popups anchored to a button or cell', () => {
  it('opens below, aligned to the start or the end of the anchor', () => {
    const p = placeAtAnchor({ anchor: at(100), width: 224, height: 200, view })
    assert.deepEqual([p.side, p.left, p.top], ['bottom', 400, 134])
    const e = placeAtAnchor({ anchor: at(100), width: 224, height: 200, view, align: 'end' })
    assert.equal(e.left, 480 - 224)
  })

  it('the last row of a list: opens above, touching the anchor', () => {
    const p = placeAtAnchor({ anchor: at(840), width: 224, height: 120, view })
    assert.deepEqual([p.side, p.top], ['top', 840 - 4 - 120])
  })

  it('stays inside the window at the left and right edges', () => {
    assert.equal(placeAtAnchor({ anchor: at(100, 1400), width: 256, height: 100, view }).left, 1440 - 8 - 256)
    assert.equal(placeAtAnchor({ anchor: at(100, 2), width: 224, height: 100, view, align: 'end' }).left, 8)
  })

  it('no room on either side: the larger side, capped, and it scrolls inside', () => {
    const p = placeAtAnchor({ anchor: at(200), width: 224, height: 900, view: { ...view, bottom: 400 } })
    assert.deepEqual([p.side, p.maxHeight, p.top], ['top', 188, 8])
  })

  it('an open popup keeps its side while it fits there (a filtered list does not jump)', () => {
    const anchor = at(700)
    assert.equal(placeAtAnchor({ anchor, width: 256, height: 300, view }).side, 'top')
    assert.equal(placeAtAnchor({ anchor, width: 256, height: 60, view, current: 'top' }).side, 'top')
    assert.equal(placeAtAnchor({ anchor, width: 256, height: 60, view }).side, 'bottom')
  })

  it('an anchor half out of the window still gets a popup in the window', () => {
    const p = placeAtAnchor({ anchor: at(890), width: 224, height: 100, view })
    assert.ok(p.top >= 8 && p.top + 100 <= 892)
  })

  it('out of sight: only when nothing of the anchor is left in one of its scrollers', () => {
    const scroller = { top: 100, bottom: 500, left: 0, right: 600 }
    assert.equal(outOfSight(at(480), [scroller]), false)
    assert.equal(outOfSight(at(500), [scroller]), true)
    assert.equal(outOfSight(at(60), [view, scroller]), true)
    assert.equal(outOfSight(at(200, 600), [scroller]), true)
  })

  it('a title hint: beside its row, or under it when the window ends there', () => {
    const row = { top: 300, bottom: 328, left: 8, right: 252 }
    assert.deepEqual(placeBeside({ anchor: row, width: 300, height: 24, view, gap: 12 }), { left: 264, top: 302 })
    assert.deepEqual(placeBeside({ anchor: row, width: 300, height: 24, view: { ...view, right: 390 } }), { left: 8, top: 332 })
  })
})
