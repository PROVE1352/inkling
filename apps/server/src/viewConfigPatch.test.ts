// The changed settings of a view and what they do to the stored ones (docs/adr/2722-*).
// Run: cd apps/server && node ../../scripts/run-tests.mjs --test-name-pattern=viewConfigChanges
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ViewConfig } from '@inkling/shared'
import { patchViewConfig, updateViewSchema, viewConfigChanges } from '@inkling/shared'

const CONFIGS: ViewConfig[] = [
  {},
  { sorts: [{ fieldId: 'a', dir: 'asc' }], columnWidths: { a: 200, b: 300 }, titleWidth: 400 },
  { sorts: [], columnWidths: { b: 320, c: 200 }, zoom: 'week' },
  { hiddenFields: ['a'], filters: [{ fieldId: 'a', op: 'empty' }], cardCover: 'none' },
]

describe('viewConfigChanges', () => {
  it('names only what differs, and applied it gives the other config', () => {
    for (const a of CONFIGS) {
      for (const b of CONFIGS) {
        const patch = viewConfigChanges(a, b)
        assert.deepEqual(patchViewConfig(a, patch), b)
        // through the request schema and JSON as well
        assert.deepEqual(patchViewConfig(a, updateViewSchema.parse(JSON.parse(JSON.stringify({ configPatch: patch }))).configPatch!), b)
      }
    }
    assert.deepEqual(viewConfigChanges(CONFIGS[1], CONFIGS[1]), {})
    assert.deepEqual(viewConfigChanges(CONFIGS[1], CONFIGS[2]), { sorts: [], columnWidths: { a: null, b: 320, c: 200 }, titleWidth: null, zoom: 'week' })
    assert.deepEqual(viewConfigChanges({ zoom: 'day' }, { zoom: undefined }), { zoom: null })
  })

  it('two sets of changes to one config do not undo each other', () => {
    const base = CONFIGS[1]
    const mine = viewConfigChanges(base, { ...base, columnWidths: { a: 250, b: 300 } })
    const theirs = viewConfigChanges(base, { ...base, columnWidths: { b: 300 }, sorts: [] })
    assert.deepEqual(mine, { columnWidths: { a: 250 } })
    assert.deepEqual(patchViewConfig(patchViewConfig(base, viewConfigChanges(base, { ...base, titleWidth: 500 })), theirs), { sorts: [], columnWidths: { b: 300 }, titleWidth: 500 })
  })
})
