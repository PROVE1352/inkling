// Vault sync import: an image inside a line of text moves onto its own line so it imports as an image
// block instead of being dropped (docs/adr/2168-*). Run: cd apps/server && npx tsx --test src/md/syncMdHoist.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { markdownToBlocks } from './convert'
import { hoistInlineImages, renderSyncMarkdown, unescapeLinkTargets } from './syncMd'

describe('hoistInlineImages', () => {
  it('moves an inline image after its line, keeping list and quote structure', () => {
    assert.equal(hoistInlineImages('see ![x](img/a.png) here'), 'see here\n\n![x](img/a.png)')
    assert.equal(hoistInlineImages('- item ![x](a.png) tail'), '- item tail\n\n  ![x](a.png)')
    assert.equal(hoistInlineImages('1. [ ] task ![x](a.png)'), '1. [ ] task\n\n       ![x](a.png)')
    assert.equal(hoistInlineImages('> quote ![x](a.png)'), '> quote\n>\n> ![x](a.png)')
    assert.equal(hoistInlineImages('two ![a](a.png) and ![b](b.png)'), 'two and\n\n![a](a.png)\n\n![b](b.png)')
  })

  it('leaves images alone on their line and code fences', () => {
    for (const md of ['![a](b.png)', '- ![a](b.png)', '```\ncode ![x](a.png)\n```', '~~~md\n![x](a.png) text\n~~~', 'no image here']) {
      assert.equal(hoistInlineImages(md), md)
    }
  })

  it('leaves an image in its table cell; one the cell cannot take becomes a marked link (docs/adr/2852-*, 2953-*)', () => {
    const table = (row: string, pre = '') => [`${pre}| a | b |`, `${pre}| --- | :-: |`, `${pre}${row}`].join('\n')
    const one = (row: string, want: string, pre = '') => assert.equal(hoistInlineImages(table(row, pre)), table(want, pre))
    one('| x | ![pic](a.png) |', '| x | ![pic](a.png) |')
    one('| x | ![pic](a.png) |', '| x | ![pic](a.png) |', '> ')
    one('| x | see ![](<my pic.png>) and ![p](https://e.com/a_(1).png "t") |', '| x | see ![](<my pic.png>) and ![p](https://e.com/a_(1).png) |')
    one('| x | ![](<data:image/png;a b>) and ![p](https://e.com/a.mp4 "t") |', '| x | [image](data:image/png;a%20b#inkling-image) and [p](https://e.com/a.mp4#inkling-image) |')
    one('| x | `![no](data:a)` ![a\\|b](data:a) |', '| x | `![no](data:a)` [a\\|b](data:a#inkling-image) |')
    one('| x | [![ci](b.svg)](https://ci) |', '| x | ![ci](b.svg) [ci](https://ci) |')
    // no outer pipes; the text after the table is ordinary again
    assert.equal(hoistInlineImages('a | b\n- | -\nx | ![p](a.png)\n\nsee ![q](b.png)'), 'a | b\n- | -\nx | ![p](a.png)\n\nsee\n\n![q](b.png)')
    // a line with a pipe that is no table is a paragraph
    assert.equal(hoistInlineImages('| a | ![x](a.png)'), '| a |\n\n![x](a.png)')
  })

  it('stays fast on long lines made to be slow', () => {
    const t = Date.now()
    const n = 100_000
    for (const row of ['![a]('.repeat(n), '`'.repeat(n), '`a``b```c'.repeat(n / 8), '![' .repeat(n), `[a](${'('.repeat(n)}`]) hoistInlineImages(`| a |\n| - |\n${row}`)
    hoistInlineImages(`a |\n${' '.repeat(n)}x`)
    assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`)
  })

  it('a table with images comes back as it was written', async () => {
    const md = '| a | b |\n| - | - |\n| x | ![pic](/files/00000000-0000-4000-8000-000000000000) |\n| y | ![p](https://e.com/a_\\(1\\).png) and [link](https://e.com/c.png) |\n'
    const page = { id: '00000000-0000-4000-8000-000000000001', properties: [], aliases: [] }
    const trip = async (text: string) => {
      const blocks = await markdownToBlocks(hoistInlineImages(text), () => null)
      unescapeLinkTargets(blocks)
      return renderSyncMarkdown(page, blocks)
    }
    const once = await trip(md)
    assert.match(once, /!\[pic\]\(\/files\/00000000-0000-4000-8000-000000000000\)/)
    assert.match(once, /!\[p\]\(<?https:\/\/e\.com\/a_.*1.*\.png>?\) and \[link\]\(https:\/\/e\.com\/c\.png\)/)
    assert.doesNotMatch(once, /inkling-image/)
    const body = once.slice(once.indexOf('\n---\n') + 5)
    assert.equal(await trip(body), once)
  })

  it('an address with parentheses does not collect backslashes', async () => {
    const page = { id: '00000000-0000-4000-8000-000000000001', properties: [], aliases: [] }
    let body = '[wiki](https://en.wikipedia.org/wiki/Note_(music)) and [win](https://e.com/a%5Cb)\n'
    for (let i = 0; i < 3; i++) {
      const blocks = await markdownToBlocks(body, () => null)
      unescapeLinkTargets(blocks)
      assert.match(JSON.stringify(blocks), /"href":"https:\/\/en\.wikipedia\.org\/wiki\/Note_\(music\)"/)
      const md = await renderSyncMarkdown(page, blocks)
      body = md.slice(md.indexOf('\n---\n') + 5)
    }
  })

  it('the hoisted form imports as an image block; the inline form did not', async () => {
    const resolve = () => null
    const types = async (md: string) => {
      const out: string[] = []
      const walk = (bs: { type?: string; children?: unknown[] }[]) => bs.forEach((b) => (out.push(b.type ?? ''), walk((b.children ?? []) as never)))
      walk((await markdownToBlocks(md, resolve)) as never)
      return out
    }
    assert.ok(!(await types('text ![x](/files/00000000-0000-4000-8000-000000000000)')).includes('image'))
    assert.ok((await types(hoistInlineImages('text ![x](/files/00000000-0000-4000-8000-000000000000)'))).includes('image'))
    assert.ok((await types(hoistInlineImages('- item ![x](/files/00000000-0000-4000-8000-000000000000)'))).includes('image'))
  })
})
