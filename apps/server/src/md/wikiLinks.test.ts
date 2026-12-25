// Page links and callouts that go out as Markdown and come back (docs/adr/2741-*, 2742-*;
// KNOWN-ISSUES LINK-7, PASTE-2, NOTION-1). Pure: no database (md/wikiLinks.db.test.ts has the routes).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { blocksToMarkdown, extractPageLinkTexts, markdownToBlocks, resolveWikiLink } from './convert'
import type { AnyBlock, LinkInline, ResolveTitle } from './convert'
import { preprocessNotionMarkdown } from './notionParse'
import { renderSyncMarkdown, wikiTitleResolver } from './syncMd'
import { withPageLinks } from '../context/pageLinks'

const WS = '11111111-1111-4111-8111-111111111111'
const PLAN = '22222222-2222-4222-8222-222222222222'
const NOTES = '33333333-3333-4333-8333-333333333333'
const url = (id: string) => `/w/${WS}/p/${id}`
const titles = (map: Record<string, string>): ResolveTitle => {
  const by = new Map(Object.entries(map).map(([t, id]) => [t.toLowerCase(), url(id)]))
  return (t) => by.get(t.toLowerCase()) ?? null
}
const text = (t: string) => ({ type: 'text' as const, text: t, styles: {} })
const link = (id: string, shown: string): LinkInline => ({ type: 'link', href: url(id), content: [text(shown)] })
const para = (...content: unknown[]): AnyBlock => ({ type: 'paragraph', props: {}, content: content as never, children: [] })
const links = (blocks: AnyBlock[]) =>
  blocks.flatMap((b) => (Array.isArray(b.content) ? b.content : [])).filter((i): i is LinkInline => i.type === 'link').map((l) => [l.href, l.content.map((c) => c.text).join('')])
const md = async (blocks: AnyBlock[], opts: { linkTitles?: Map<string, string>; notation?: 'plain' | 'agent' | 'file' } = {}) =>
  (await blocksToMarkdown(blocks, { assetMode: 'absolute', ...opts })).markdown.trim()

describe('wiki links with an alias', () => {
  it('[[Title|shown]] is a link that shows the alias; an unknown title stays text', async () => {
    const back = await markdownToBlocks('See [[Plan|the plan]], [[Plan]] and [[Gone|that]].', titles({ Plan: PLAN }))
    assert.deepEqual(links(back), [[url(PLAN), 'the plan'], [url(PLAN), 'Plan']])
    assert.match(JSON.stringify(back), /\[\[Gone\|that\]\]/)
  })

  it('titles and aliases may hold `|` and `#`', () => {
    const r = titles({ 'A|B': PLAN, 'C# notes': NOTES, Plan: PLAN })
    assert.deepEqual(resolveWikiLink('A|B', r), { href: url(PLAN), text: 'A|B' })
    assert.deepEqual(resolveWikiLink('A|B|shown', r), { href: url(PLAN), text: 'shown' })
    assert.deepEqual(resolveWikiLink('Plan|x|y', r), { href: url(PLAN), text: 'x|y' })
    assert.deepEqual(resolveWikiLink('C# notes|c sharp', r), { href: url(NOTES), text: 'c sharp' })
    assert.deepEqual(resolveWikiLink('Plan|', r), { href: url(PLAN), text: 'Plan' })
    assert.equal(resolveWikiLink('|Plan', r), null)
    // the importer reads `X#Y` as page X: the alias is not part of the heading
    const loose: ResolveTitle = (t) => r(t) ?? (t.includes('#') ? r(t.slice(0, t.indexOf('#'))) : null)
    assert.deepEqual(resolveWikiLink('Plan#Old part|see there', loose), { href: url(PLAN), text: 'see there' })
  })

  it('a renamed page and an alias are written by the name now and come back to the same page', async () => {
    const doc = [para(text('Go to '), link(PLAN, 'Old plan'), text(' or '), link(NOTES, 'Notes'), text('.'))]
    const now = new Map([[PLAN, 'New plan'], [NOTES, 'Notes']])
    const out = await md(doc, { linkTitles: now, notation: 'file' })
    assert.equal(out, 'Go to [[New plan|Old plan]] or [[Notes]].')
    assert.deepEqual(links(await markdownToBlocks(out, titles({ 'New plan': PLAN, Notes: NOTES }))), links(doc))
    // without the names (agent reads, plain Markdown) the text is what it was
    assert.equal(await md(doc, { notation: 'agent' }), 'Go to [[Old plan]] or [[Notes]].')
  })

  it('an alias in a table cell comes back too', async () => {
    const doc = await markdownToBlocks('| a | b |\n| --- | --- |\n| [[Plan\\|the plan]] | x |', titles({ Plan: PLAN }))
    assert.match(JSON.stringify(doc), /"text":"the plan"/)
    const out = await md(doc, { linkTitles: new Map([[PLAN, 'Plan']]) })
    assert.match(out, /\[\[Plan\\\|the plan\]\]/)
    assert.equal(await md(await markdownToBlocks(out, titles({ Plan: PLAN })), { linkTitles: new Map([[PLAN, 'Plan']]) }), out)
  })

  it('vault sync: same Markdown as before, aliases kept, an ordinary link keeps the `|` of its text', async () => {
    const page = { id: NOTES, properties: [], aliases: [] }
    const doc = [para(link(PLAN, 'the plan'), text(' '), { type: 'link', href: 'https://x.test/', content: [text('A | B')] })]
    const out = await renderSyncMarkdown(page, doc, new Map([[PLAN, 'Plan']]))
    assert.match(out, /\[\[Plan\|the plan\]\] \[A \| B\]\(https:\/\/x\.test\/\)/)
    const back = await markdownToBlocks(out.slice(out.lastIndexOf('---\n') + 4), wikiTitleResolver(titles({ Plan: PLAN })))
    assert.deepEqual(links(back), [[url(PLAN), 'the plan'], ['https://x.test/', 'A | B']])
  })
})

describe('links a page already has, sent back by an agent', () => {
  it('[[alias]] finds the page’s own link; a real title wins; a shared text finds none', async () => {
    const blocks = [para(link(PLAN, 'the plan'), link(NOTES, 'Notes'), link(PLAN, 'here'), link(NOTES, 'here'))]
    assert.deepEqual([...extractPageLinkTexts(blocks).keys()], ['the plan', 'Notes'])
    const base = titles({ Notes: PLAN })
    const r = await withPageLinks(base, 'Read [[the plan]] and [[Notes]] and [[here]]', async () => blocks)
    assert.equal(r('the plan'), url(PLAN))
    assert.equal(r('Notes'), url(PLAN))
    assert.equal(r('here'), null)
  })

  it('the page is not read when every link resolves', async () => {
    const base = titles({ Plan: PLAN })
    const never = async (): Promise<AnyBlock[]> => assert.fail('read')
    assert.equal(await withPageLinks(base, 'no links', never), base)
    assert.equal(await withPageLinks(base, '[[Plan]] and [[Plan|that]]', never), base)
  })
})

describe('callouts in Markdown', () => {
  const parse = (s: string) => markdownToBlocks(s, () => null)
  const plain = (b: AnyBlock) => (b.content as { text?: string }[]).map((c) => c.text ?? '').join('')

  it('the marker on its own line leaves no empty first line, and the copy reads back the same', async () => {
    for (const src of ['> [!note]\n> Body line', '> [!note]  \n> Body line', '> [!note] \\\n>  Body line', '> [!note]\n>\n> Body line', '> [!note] Body line']) {
      const [b] = await parse(src)
      assert.equal(b.type, 'callout', src)
      assert.equal(plain(b), 'Body line', src)
      assert.equal(await md([b]), '> [!note] Body line', src)
    }
  })

  it('later lines keep their breaks without a space in front; a title line stays the first line', async () => {
    const [a] = await parse('> [!tip]\n> one\n> two\n>\n> three')
    assert.equal(plain(a), 'one\ntwo\nthree')
    const [b] = await parse('> [!warning] Title\n> **Bold** body')
    assert.equal(plain(b), 'Title\nBold body')
    const once = await md([b])
    assert.equal(await md(await parse(once)), once, 'stable')
    assert.equal(plain((await parse('> [!note]\n> **Bold** x'))[0]), 'Bold x')
    assert.deepEqual((await parse('> [!note]'))[0].content, [])
  })

  it('an ordinary quote is left as it is', async () => {
    const [q] = await parse('> [!unknown]\n> text')
    assert.equal(q.type, 'quote')
  })

  it('a Notion callout becomes a callout with its emoji and lines', async () => {
    const pre = preprocessNotionMarkdown('Before\n\n<aside>\n💡 Read **this** first.\n\nThen that.\n</aside>\n\nAfter\n')
    assert.equal(pre.stats.callouts, 1)
    const blocks = (await parse(pre.md)).filter((b) => plain(b) !== '')
    assert.deepEqual(blocks.map((b) => [b.type, plain(b)]), [
      ['paragraph', 'Before'],
      ['callout', '💡 Read this first.\nThen that.'],
      ['paragraph', 'After'],
    ])
    assert.equal(blocks[1].props?.type, 'note')
  })

  it('a Notion callout with an icon image keeps its text', async () => {
    const pre = preprocessNotionMarkdown('<aside>\n<img src="https://x.test/i.svg" alt="i" width="40px" />\n\nBody\n</aside>\n')
    assert.match(JSON.stringify(await parse(pre.md)), /Body/)
  })
})
