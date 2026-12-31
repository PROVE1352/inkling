// Line breaks inside table cells, there and back (docs/adr/2956-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AnyBlock, Inline } from './convert'

process.env.DATABASE_URL ||= 'postgres://unused@127.0.0.1:1/unused'
const { blocksToMarkdown, markdownToBlocks } = await import('./convert')

const t = (text: string, styles: Record<string, unknown> = {}): Inline => ({ type: 'text', text, styles }) as Inline
const cell = (...content: Inline[]) => ({ type: 'tableCell' as const, content, props: { colspan: 1, rowspan: 1, backgroundColor: 'default', textColor: 'default', textAlignment: 'left' } })
const table = (...rows: ReturnType<typeof cell>[][]): AnyBlock => ({ type: 'table', content: { type: 'tableContent', columnWidths: rows[0].map(() => null), headerRows: 1, rows: rows.map((cells) => ({ cells })) } }) as unknown as AnyBlock
/** Text of every cell, with the style of each piece. */
const read = (b: AnyBlock) =>
  (b.content as unknown as { rows: { cells: { content: { type: string; text?: string; styles?: object; content?: { text: string }[] }[] }[] }[] }).rows.map((r) =>
    r.cells.map((c) => {
      let out = ''
      let last = ''
      for (const i of c.content) {
        // the break itself may take the style of its neighbour: only what is seen is compared
        const style = Object.keys(i.styles ?? {}).join() || (i.type === 'link' ? 'link' : '')
        for (const part of (i.text ?? i.content?.map((x) => x.text).join('') ?? '').split(/(\n)/)) {
          if (!part) continue
          if (part === '\n') out += part
          else out += style && style !== last ? `<${style}>${part}` : part
          last = part === '\n' ? '' : style
        }
      }
      return out
    }),
  )
const there = async (b: AnyBlock) => (await blocksToMarkdown([b], { assetMode: 'absolute' })).markdown

describe('line breaks in table cells', () => {
  const HEAD = [cell(t('No')), cell(t('Scene'))]
  it('a row stays one line, and comes back as it was', async () => {
    const b = table(HEAD, [cell(t('43')), cell(t('<여자 노래>\nToo tired | for love?\n\n(효과음)'))], [cell(t('44')), cell(t('plain'))])
    const md = await there(b)
    assert.equal(md.trim().split('\n').length, 4)
    assert.match(md, /<여자 노래><br>Too tired \\\| for love\?<br><br>\(효과음\)/)
    const back = await markdownToBlocks(md, () => null)
    assert.equal(back.length, 1)
    assert.deepEqual(read(back[0]), read(b))
    assert.equal(await there(back[0]), md)
  })

  it('beside bold text, code and links', async () => {
    const link = { type: 'link', href: 'https://a.example/x', content: [{ type: 'text', text: 'one\ntwo', styles: {} }] } as Inline
    const rows: Inline[][] = [[t('(a)', { bold: true }), t('\nb')], [t('a\nb', { bold: true })], [t('p\nq', { code: true })], [t('see '), link], [t('end\n', { italic: true }), t('x')]]
    const b = table(HEAD, ...rows.map((c, i) => [cell(t(String(i))), cell(...c)]))
    const back = await markdownToBlocks(await there(b), () => null)
    assert.equal(back.length, 1)
    assert.deepEqual(read(back[0]), read(b))
  })

  it('a text that has the mark itself keeps it, and other blocks are written as before', async () => {
    const b = table(HEAD, [cell(t('⸙')), cell(t('a\nb ⸎'))])
    const md = await there(b)
    assert.match(md, /⸙/)
    assert.match(md, /a<br>b ⸎/)
    const { markdown } = await blocksToMarkdown([{ type: 'paragraph', content: [t('a\nb')] } as AnyBlock], { assetMode: 'absolute' })
    assert.doesNotMatch(markdown, /<br>/)
  })
})
