// A page written in pieces is the page (docs/adr/3121-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AnyBlock } from './convert'

process.env.DATABASE_URL ||= 'postgres://unused@127.0.0.1:1/unused'
const { blocksToMarkdown } = await import('./convert')

let seed = 11
const rnd = (n: number) => (seed = (seed * 1664525 + 1013904223) >>> 0) % n
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]
const TEXTS = ['', ' ', 'a', '문장 하나', 'ends with a space ', ' starts with one', 'two\nlines', '\nbreak first', '\u200b', '1. x', '$x$', '$$y$$', '\u00a0']
const text = () => ({ type: 'text', text: pick(TEXTS), styles: rnd(4) ? {} : pick([{ bold: true }, { italic: true }, { code: true }, { underline: true }]) })
const block = (deep = 0): AnyBlock => {
  const type = pick(['paragraph', 'paragraph', 'paragraph', 'heading', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem', 'quote', 'codeBlock', 'toggleListItem', 'divider', 'table', 'image', 'callout', 'mathBlock'])
  if (type === 'divider') return { type }
  if (type === 'image') return { type, props: { url: rnd(3) ? '/files/0b0e0000-0000-4000-8000-000000000001' : '', name: 'a' } }
  if (type === 'mathBlock') return { type: 'math', props: { latex: 'x\ny' } }
  if (type === 'table') return { type, content: { type: 'tableContent', rows: [{ cells: [[text()], [text()]] }] } } as unknown as AnyBlock
  const inline = Array.from({ length: 1 + rnd(2) }, text)
  if (rnd(6) === 0) inline.push({ type: 'mention', props: { kind: 'user', id: 'u', label: 'Kim' } } as never)
  return { type, props: type === 'heading' ? { level: 1 + rnd(3), ...(rnd(4) ? {} : { isToggleable: true }) } : {}, content: inline as never, children: deep < 2 && !rnd(5) ? Array.from({ length: 1 + rnd(2) }, () => block(deep + 1)) : [] }
}

describe('a page written in pieces', () => {
  it('random pages: the same characters, and other work runs in between', async () => {
    let turns = 0
    for (let i = 0; i < 60; i++) {
      const page = Array.from({ length: 30 + rnd(220) }, () => block())
      for (const notation of ['plain', 'agent'] as const) {
        const whole = await blocksToMarkdown(page, { assetMode: 'absolute', notation })
        let done = false
        const beside = (async () => {
          while (!done) await new Promise<void>((r) => setImmediate(() => (turns++, r())))
        })()
        const pieces = await blocksToMarkdown(page, { assetMode: 'absolute', notation, inPieces: true })
        done = true
        await beside
        assert.equal(pieces.markdown, whole.markdown)
      }
    }
    assert.ok(turns > 200, `only ${turns} turns`)
  })
})
