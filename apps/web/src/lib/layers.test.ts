import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isTopLayer, pushLayer } from './layers'

describe('dismiss layers', () => {
  it('only the last one opened is on top, whichever closes first', () => {
    const menu = { close: () => {} }
    const dialog = { close: () => {} }
    const closeMenu = pushLayer(menu)
    const closeDialog = pushLayer(dialog)
    assert.equal(isTopLayer(menu), false)
    assert.equal(isTopLayer(dialog), true)
    closeDialog()
    assert.equal(isTopLayer(menu), true)
    pushLayer(dialog)
    closeMenu()
    assert.equal(isTopLayer(dialog), true)
  })
})
