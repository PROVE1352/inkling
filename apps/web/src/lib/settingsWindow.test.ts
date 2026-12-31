// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/settingsWindow.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readKept, stepsBack } from './settingsWindow'

const kept = (o) => readKept(JSON.stringify(o), 'ws1')

describe('what stands behind the settings window', () => {
  it('is the kept place of the same workspace', () => {
    const b = kept({ pathname: '/w/ws1/p/x', search: '?a=1', hash: '#h', at: 4 })
    assert.deepEqual([b.location.pathname, b.location.search, b.location.hash, b.at], ['/w/ws1/p/x', '?a=1', '#h', 4])
  })
  it('is the home without one: nothing kept, another workspace, a settings screen, not an address', () => {
    for (const raw of [null, '', '{', 'null', '1', JSON.stringify({ pathname: 3 })]) assert.equal(readKept(raw, 'ws1').location.pathname, '/w/ws1')
    for (const pathname of ['/w/ws2/p/x', '/w/ws1/settings', '/w/ws1/admin/', '/w/ws1/workspace-settings', '/w/ws10', 'https://example.com/w/ws1']) {
      const b = kept({ pathname, at: 1 })
      assert.deepEqual([b.location.pathname, b.at], ['/w/ws1', null], pathname)
    }
  })
  it('is reached by going back over every step made in the settings, or by its address', () => {
    assert.equal(stepsBack(2, 5), -3)
    for (const [at, now] of [[null, 5], [2, null], [5, 5], [6, 5]]) assert.equal(stepsBack(at, now), null)
  })
})
