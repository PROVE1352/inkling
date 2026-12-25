// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
import assert from 'node:assert/strict'
import { it } from 'node:test'
import { isDarkInk, strokeBox, touches } from './inkColor'

it('only black and nearly black ink changes on a dark page', () => {
  for (const c of ['#111827', '#000', '#000000', '#1f2937']) assert.equal(isDarkInk(c), true, c)
  // the other pens, and what is not a colour we know
  for (const c of ['#ef4444', '#2563eb', '#16a34a', '#eab308', '#ffffff', 'red', '']) assert.equal(isDarkInk(c), false, c)
})

it('the box of a stroke holds its width; it touches a picture only where it lies on it', () => {
  const s = { points: [10, 20, 0.5, 40, 30, 0.5], size: 4 }
  assert.deepEqual(strokeBox(s), { x: 6, y: 16, w: 38, h: 18 })
  assert.equal(touches(strokeBox(s), { x: 40, y: 0, w: 100, h: 100 }), true)
  assert.equal(touches(strokeBox(s), { x: 60, y: 0, w: 100, h: 100 }), false)
})
