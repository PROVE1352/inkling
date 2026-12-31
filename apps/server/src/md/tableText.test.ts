// Plain tables written without the DOM are what BlockNote writes, to the character (docs/adr/3120-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AnyBlock, Inline } from './convert'

process.env.DATABASE_URL ||= 'postgres://unused@127.0.0.1:1/unused'
const { blocksToMarkdown, blocksToStateBuffer, stateToBlocks } = await import('./convert')
const { getServerEditor } = await import('./editor')
const { tableText } = await import('./tableText')

let seed = 3
const rnd = (n: number) => (seed = (seed * 1664525 + 1013904223) >>> 0) % n
const pick = <T>(xs: T[]): T => xs[rnd(xs.length)]

const TEXTS = ['', ' ', 'a', '일정 확인', 'a | b', '\\', '\\|', '`', '`` x', '**not bold**', '  two  spaces  ', '<b>&amp; & "q"</b>', '\u00a0nbsp\u00a0', '\t', '1. x', '# h', '- [ ] t', '~~', 'x_y*z', '이모지 🙂', '\u2028sep', 'e\u0301', '\u200b', '[[Page]]', '$5', '$$x$$']
const STYLES: Record<string, unknown>[] = [{}, {}, {}, {}, { bold: true }, { bold: true }, { italic: true }, { strike: true }, { code: true }, { underline: true }, { textColor: 'red' }, { backgroundColor: 'blue' }, { bold: false }, { bold: true, italic: true }, { bold: true, textColor: 'red' }, { code: true, bold: true }]
const HREFS = ['https://a.example/x', 'https://a.example/x_(y)?q=1&b=2#h', 'http://b.example/\\p', '/files/0b0e0000-0000-4000-8000-000000000001', 'mailto:a@b.example', 'javascript:alert(1)', 'https://한글.example/경로', '']
const text = (styles = pick(STYLES)): Inline => ({ type: 'text', text: pick(TEXTS), styles }) as Inline
const inline = (): Inline => {
  if (rnd(8)) return text()
  const href = pick(HREFS)
  return { type: 'link', href, content: rnd(5) ? [{ type: 'text', text: rnd(4) ? 'see' : href || 'x', styles: {} }] : [text(), text()] } as Inline
}
const cell = () => ({ type: 'tableCell', content: Array.from({ length: rnd(4) }, inline), props: { colspan: 1, rowspan: 1, backgroundColor: 'default', textColor: 'default', textAlignment: 'left' } })
const table = (): AnyBlock => {
  const cols = 1 + rnd(4)
  const rows = Array.from({ length: 1 + rnd(4) }, () => ({ cells: Array.from({ length: cols }, () => (rnd(6) ? cell() : cell().content)) }))
  return { type: 'table', props: {}, content: { type: 'tableContent', columnWidths: Array(cols).fill(null), ...(rnd(3) ? { headerRows: 1 } : {}), ...(rnd(5) ? {} : { headerCols: 1 }), rows }, children: [] } as unknown as AnyBlock
}
const blocknote = async (blocks: AnyBlock[]) => getServerEditor().blocksToMarkdownLossy(structuredClone(blocks) as never)

describe('plain tables without the DOM', () => {
  it('random tables: the same characters as BlockNote', async () => {
    let own = 0
    for (let i = 0; i < 1500; i++) {
      const b = table()
      const mine = tableText(b.content)
      if (mine === null) continue
      own++
      assert.equal(`${mine}\n`, await blocknote([b]), JSON.stringify(b.content))
    }
    assert.ok(own > 300, `only ${own} tables were written here`)
  })

  it('after a trip through Yjs, as pages are stored', async () => {
    for (let i = 0; i < 60; i++) {
      const [b] = stateToBlocks(blocksToStateBuffer([table()]))
      const mine = tableText(b.content)
      if (mine !== null) assert.equal(`${mine}\n`, await blocknote([b]))
    }
  })

  it('among other blocks: lists, headings, empty lines, first and last', async () => {
    const simple = (s: string): AnyBlock => ({ type: 'table', content: { type: 'tableContent', headerRows: 1, rows: [{ cells: [[{ type: 'text', text: s, styles: {} }]] }, { cells: [[{ type: 'text', text: 'x', styles: { bold: true } }]] }] } }) as unknown as AnyBlock
    const line = (type: string, s: string, children: AnyBlock[] = []): AnyBlock => ({ type, content: [{ type: 'text', text: s, styles: {} }], children }) as AnyBlock
    const blocks = [simple('a'), simple('b'), line('bulletListItem', 'one', [line('bulletListItem', 'in'), simple('nested')]), simple('c'), line('numberedListItem', '1'), line('paragraph', ''), simple('d'), line('heading', 'H'), line('paragraph', 'p', [simple('under a paragraph')]), simple('$1 Tq')]
    assert.equal((await blocksToMarkdown(blocks, { assetMode: 'absolute' })).markdown, await blocknote(blocks))
  })

  it('merged cells, two styles at once, pictures and odd characters are left to BlockNote', () => {
    const one = (c: unknown) => tableText({ type: 'tableContent', rows: [{ cells: [c] }] } as never)
    const t = (s: string, styles = {}) => [{ type: 'text', text: s, styles }]
    assert.equal(one({ type: 'tableCell', content: t('x'), props: { colspan: 2, rowspan: 1 } }), null)
    assert.equal(one({ type: 'tableCell', content: t('x'), props: { colspan: 1, rowspan: 2 } }), null)
    assert.equal(one(t('x', { bold: true, italic: true })), null)
    assert.equal(one(t('a\nb')), null)
    assert.equal(one(t('\ud800')), null)
    assert.equal(one([{ type: 'inlineImage', props: { url: '/files/x' } }]), null)
    assert.equal(one([{ type: 'link', href: 'javascript:alert(1)', content: t('x') }]), null)
    assert.notEqual(one(t('x')), null)
  })
})
