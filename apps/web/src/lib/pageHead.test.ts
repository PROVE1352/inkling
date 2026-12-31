// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Handwriting is stored by its distance from the top of the column: with the pen on, what stands over the text has the
// heights it had when the first strokes were written. Changing one of these moves every stroke stored so far.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { askPageHead, onPageHeadAsk, PEN_COLUMN, PEN_LEAD, PEN_ROW, READ_COLUMN } from './pageHead'

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')

describe('the head of a page and its handwriting', () => {
  it('the pen has the column of the first strokes: 24/40px over it, 28px, 24 + 4px for each missing part', () => {
    assert.equal(PEN_COLUMN, 'py-6 sm:py-10')
    assert.equal(PEN_LEAD, 'mt-7')
    assert.equal(PEN_ROW, 'mb-1 h-6')
    assert.notEqual(READ_COLUMN, PEN_COLUMN)
  })
  it('the page gives the pen that column, and only one layer draws the ink: while the pen is on', () => {
    const view = read('../pages/PageView.tsx')
    assert.match(view, /pen \? `\$\{PEN_COLUMN\} \$\{PEN_SCROLL\}` : READ_COLUMN/)
    assert.equal(view.match(/pen=\{penMode\}/g).length, 2)
    assert.match(view, /penMode && \([\s\S]{0,400}<InkLayer/)
  })
  it('the lines over the text keep their box of 26px and 8px of air', () => {
    const css = read('../pages/pageView.css')
    const note = css.slice(css.indexOf('.nd-head-note {'), css.indexOf('}', css.indexOf('.nd-head-note {')))
    for (const rule of ['margin-bottom: 0.5rem', 'padding: 0.25rem 0.625rem', 'border: 1px solid transparent', 'line-height: 1rem']) assert.ok(note.includes(rule), rule)
  })
  it('asks from the page menu reach the open page, until it is gone', () => {
    globalThis.window ??= new EventTarget()
    const got = []
    const off = onPageHeadAsk((w) => got.push(w))
    askPageHead('cover')
    off()
    askPageHead('icon')
    assert.deepEqual(got, ['cover'])
  })
})
