// Run: node scripts/run-tests.mjs apps/web/src/components/canvas/canvasUndo.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { createCanvasUndo, LOCAL_ORIGIN } from './canvasUndo'

describe('undo on a canvas', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it('words written in pieces without a rest are one step; what came before is another', async () => {
    const doc = new Y.Doc()
    const nodes = doc.getMap('cnodes')
    const undo = createCanvasUndo(nodes, doc.getMap('cedges'))
    const write = (text: string, goesOn: boolean) => {
      if (goesOn) undo.join()
      doc.transact(() => nodes.set('a', { text }), LOCAL_ORIGIN)
    }
    undo.step()
    write('', false)
    await wait(600)
    write('one', false)
    await wait(600)
    write('one two', true)
    await wait(600)
    write('one two three', true)
    undo.um.undo()
    assert.deepEqual(nodes.get('a'), { text: '' })
    undo.um.redo()
    assert.deepEqual(nodes.get('a'), { text: 'one two three' })
    await wait(600)
    write('one two three four', false)
    undo.um.undo()
    assert.deepEqual(nodes.get('a'), { text: 'one two three' })
  })
})
