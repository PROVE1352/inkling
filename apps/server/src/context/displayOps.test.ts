// The edit script a person sees (docs/adr/2955-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { displayOps } from './diff'

const changed = (a: string, b: string) => displayOps(a, b)!.filter((o) => o.t !== '=')

describe('displayOps', () => {
  it('a longer cell does not change the rows around it', () => {
    const a = '| No | Scene     |\n| -- | --------- |\n| 1  | a         |\n| 2  | b \\|  c   |'
    const b = '| No | Scene                 |\n| -- | --------------------- |\n| 1  | a                     |\n| 2  | b \\|  c, and much more |'
    assert.deepEqual(changed(a, b), [
      { t: '-', s: '| 2 | b \\|  c |' },
      { t: '+', s: '| 2 | b \\|  c, and much more |' },
    ])
  })

  it('a line break in a cell does not break the row', () => {
    assert.deepEqual(changed('| 1 | a\nb | c |\n| 2 | x |', '| 1 | a\nB | c |\n| 2 | x |'), [
      { t: '-', s: '| 1 | a<br>b | c |' },
      { t: '+', s: '| 1 | a<br>B | c |' },
    ])
  })

  it('code keeps its spaces, and a long line stays one line', () => {
    const code = (s: string) => `\`\`\`\n${s}\n\`\`\``
    assert.equal(changed(code('| a  | b |'), code('| a | b |')).length, 2)
    const long = 'One sentence here. '.repeat(30)
    assert.deepEqual(changed(`${long}end`, `${long}END`).map((o) => o.s.length), [long.length + 3, long.length + 3])
  })
})
