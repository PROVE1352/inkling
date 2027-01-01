// Very long lines of signs and very deep nesting are read and written in moments (patches/@blocknote__core, docs/adr/3231-*), and read as before.
// Without the patch of the package (pnpm install) this file does not come to an end.
// Run: cd apps/server && npx tsx --test src/md/longLines.test.ts
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'
import { blocksToMarkdown, markdownToBlocks } from './convert'
import type { AnyBlock } from './convert'
import { getServerEditor } from './editor'

const SIZE = 100_000
const fill = (unit: string, n: number) => unit.repeat(Math.ceil(n / unit.length))
const parse = (md: string) => markdownToBlocks(md, () => null)
const textOf = (blocks: AnyBlock[]): string =>
  blocks.map((b) => (Array.isArray(b.content) ? b.content.map((c) => ((c as { text?: string }).text ?? textOf([c as AnyBlock]))).join('') : '') + textOf(b.children ?? [])).join('')

/** Processor time of `run`, in ms: what else the machine does in the meantime does not count. */
async function cost<T>(run: () => Promise<T>): Promise<[number, T]> {
  const t = process.cpuUsage()
  const out = await run()
  const { user, system } = process.cpuUsage(t)
  return [(user + system) / 1000, out]
}

/** Runs it for a text half as long and for the whole one. Twice the text may take twice the time, not four times; below a second it does not matter. */
async function soon<T>(name: string, run: (n: number) => Promise<T>, size = SIZE): Promise<T> {
  for (let again = false; ; again = true) {
    const [half] = await cost(() => run(size / 2))
    const [whole, out] = await cost(() => run(size))
    if (whole < 1_000 || whole < 3 * half) return out
    if (again) assert.fail(`${name}: ${Math.round(half)} ms for ${size / 2}, ${Math.round(whole)} ms for ${size}`)
  }
}

describe('long lines', () => {
  before(() => parse('first'))

  it('a line of one sign, 100 KB, is the same text', async () => {
    for (const unit of ['[', '![', '[[', '[a](', '(', '!', '<', '~', '*a ', '**a ', '_a ', '~~a ', 'a`', 'a<!--']) {
      const line = (n: number) => `x ${fill(unit, n)}`.trim()
      const blocks = await soon(unit, (n) => parse(line(n)))
      // the signs of code and of struck text have an end here
      if (unit !== 'a`' && unit !== '~') assert.equal(textOf(blocks), line(SIZE), unit)
      const half = await parse(line(SIZE / 2))
      await soon(`${unit} written`, (n) => blocksToMarkdown(n === SIZE ? blocks : half, { assetMode: 'absolute' }))
    }
  })

  it('a row of a table without its last sign, and long gaps in a line', async () => {
    const cells = `${'|a'.repeat(500)} x`
    assert.deepEqual((await parse(`text\n${cells}`)).map((b) => b.type), ['paragraph'])
    for (const [from, gap, to] of [['# a', ' ', 'b'], ['a', ' ', 'b'], ['a', ' ', '\nb'], ['|a|\n|', ' ', 'x'], ['- a\n', '\n', '  b']]) await soon(JSON.stringify(from + to), (n) => parse(from + gap.repeat(n) + to))
  })

  it('many pieces in one paragraph are written', async () => {
    const pieces = (n: number) => parse('*a* b '.repeat(n / 20))
    const blocks = [await soon('read', pieces), await pieces(SIZE / 2)]
    assert.match((await soon('written', (n) => blocksToMarkdown(blocks[n === SIZE ? 0 : 1], { assetMode: 'absolute' }))).markdown, /^\*a\* b \*a\* b/)
  })

  it('formatting that ends over many open blocks', async () => {
    const mixed = (n: number) => parse(`<section>${'<i>'.repeat(n)}${'<x>'.repeat(690)}<div>${'</i>'.repeat(n)}</section>`)
    await mixed(300)
    const [ms] = await cost(() => mixed(300))
    assert.ok(ms < 1_500, `${Math.round(ms)} ms`)
  })

  it('deeper than any text is written, the rest is text', async () => {
    const nested = (n: number) => `${'['.repeat(n / 5)}end${'](b)'.repeat(n / 5)}`
    for (const unit of ['>', '<div>', '<b>', 'x <b>', '<blockquote>', '<ul><li>']) assert.match(textOf(await soon(unit, (n) => parse(`${fill(unit, n)} end`))), /end/, unit)
    assert.match(textOf(await soon('links', (n) => parse(nested(n)))), /end/)
    const html = (n: number) => getServerEditor().tryParseHTMLToBlocks(`${fill('<section>', n)}end`) as unknown as Promise<AnyBlock[]>
    assert.match(textOf(await soon('HTML', html)), /end/)
  })

  it('a tag without its end, and what a tag hides', async () => {
    for (const [from, unit] of [['<div>\n<', 'a'], ['<div>\n</', 'a'], ['<p>x</p><a', '가'], ['<div>\n<a b="', 'c'], ['<div>\n<a', ' b'], ['<div>\n<a', ' '], ['<div>\n<!--', '-']])
      await soon(from + unit, (n) => parse(from + fill(unit, n)), 200_000)
    // none of these is an end, or a beginning, of an element
    for (const unit of ['<div title="</div>">', '<!--><div>', '<title></title><div>', '<div><script></div></script>', '<span><div></span>', '<table><td>', '<i><button>']) await soon(unit, (n) => parse(fill(unit, n)))
    // many small elements far inside of others
    for (const unit of ['<br>', '<i>x</i>', '<!-- -->', '<p>x</p>']) await soon(`deep ${unit}`, (n) => parse('<div>'.repeat(900) + fill(unit, n)))
  })

  it('more than a thousand tags that are over where the next one begins: nothing after them is read as text', async () => {
    for (const unit of ['<a name=x>', '<p>a', '<p><a name=x>a', '<li>a', '<h2><a name=x>a</h2>', '<option>a', '<br><img src="/x.png">', '<svg><path d="M0 0"/></svg>']) {
      const blocks = await parse(`<div>${unit.repeat(1_200)}</div>\n\n# End <u>it</u>\n\n<b>bold</b>`)
      assert.doesNotMatch(textOf(blocks), /</, unit)
      assert.deepEqual(blocks.slice(-2).map((b) => [b.type, textOf([b])]), [['heading', 'End it'], ['paragraph', 'bold']], unit)
    }
  })

  it('signs that have an end are what they were', async () => {
    const md = 'a [b [c] d](https://x.y/z_(1) "t") **e *f* g** `h ``i`` j` ~~k~~ l_m_n _o_ \\*p\\* **q `r** s` [t\n\n# u ##\n\n> > v\n> w\n\n|a|b|\n|-|-|\n|c|d'
    const [p, h, q, t] = await parse(md)
    assert.deepEqual(
      (p.content as { type: string; text?: string; href?: string; styles?: object }[]).map((c) => c.href ?? `${Object.keys(c.styles ?? {}).join('+')}:${c.text}`),
      [':a ', 'https://x.y/z_(1)', ': ', 'bold:e ', 'bold+italic:f', 'bold: g', ': ', 'code:h ``i`` j', ': ', 'strike:k', ': l_m_n ', 'italic:o', ': *p* ', 'bold:q `r', ': s` [t'],
    )
    assert.deepEqual([h.type, textOf([h]), q.type, textOf([q]).includes('v'), t.type], ['heading', 'u', 'quote', true, 'table'])
  })
})
