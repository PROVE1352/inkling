// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Handwriting is stored by its distance from the top of the column (ink/InkLayer.tsx), so the row history may not add a
// line over the text of a row (docs/adr/2823-*).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8')

describe('the head of a row and its change history', () => {
  const view = read('./PageView.tsx')
  it('nothing of the history stands in the column, with properties or without', () => {
    const start = view.indexOf('columnRef={inkColumnRef}')
    const column = view.slice(start, view.indexOf('</EditorDropZone>', start))
    assert.ok(start > 0 && column.includes('<RowProperties') && column.includes('<CollabEditor'))
    assert.doesNotMatch(column, /history/i)
    assert.doesNotMatch(read('../components/collection/RowProperties.tsx'), /history/i)
  })
  it('it is in the ⋯ menu of a row page, on every width, and not for a guest', () => {
    assert.match(view, /const rowOf = !guest && /)
    const first = view.slice(view.indexOf('first={['), view.indexOf('tools={['))
    assert.match(first, /\.\.\.\(rowOf\s*\?\s*\[\{ id: 'row-history'/)
  })
})
