// Pictures in table cells (docs/adr/2953-*): the way through Markdown and back, which addresses count, and
// that nothing which looks for the files of a page misses them. Pure, no database.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as Y from 'yjs'
import { inlineImageSrc, inlineImageUrl } from '@inkling/shared'
import { articleBlocks } from '../clip/blocks'
import { blocksToLightMarkdown, findSection, splitSections } from '../context/chunker'
import { applySectionPatch, buildEchoIndex, readBlocks } from '../context/sectionPatch'
import { fileIdsInBytes, filesUsedByDoc } from '../fileUses'
import { blocksToNotion } from '../notion/mapper'
import { blocksToFullHTML, blocksToMarkdown, blocksToStateBuffer, collectAssetFileIds, markdownToBlocks, mapBlockInlines, rewriteAssetUrlsForPublic, stateToBlocks } from './convert'
import type { AnyBlock, Inline } from './convert'
import { getServerEditor } from './editor'
import { publicMarkdownFile } from './publicMarkdown'
import { hoistInlineImages, renderSyncMarkdown } from './syncMd'
import { blocksToPlainText } from './textIndex'

const ID = '0a0a0a0a-0000-4000-8000-000000000001'
const FILE = `/files/${ID}`
const text = (s: string) => ({ type: 'text', text: s, styles: {} })
const image = (url: string, name = '') => ({ type: 'inlineImage', props: { url, name } })
const table = (...cells: unknown[][]) =>
  ({ type: 'table', props: {}, content: { type: 'tableContent', headerRows: 1, rows: [{ cells: cells.map(() => [text('h')]) }, { cells }] }, children: [] }) as unknown as AnyBlock
const parse = (md: string, asset?: (p: string) => string | null) => markdownToBlocks(md, () => null, asset)
const row = (cell: string) => `| h |\n| --- |\n| ${cell} |`

function pictures(blocks: AnyBlock[]): { url: string; name: string }[] {
  const out: { url: string; name: string }[] = []
  mapBlockInlines(blocks, (list) => {
    for (const i of list) if (i.type === 'inlineImage') out.push((i as unknown as { props: { url: string; name: string } }).props)
    return list
  })
  return out
}

describe('Markdown', () => {
  it('a picture in a cell is an ordinary Markdown image and comes back, in every notation', async () => {
    const blocks = [table([text('before '), image(FILE, 'shot.png'), text(' after')], [image(FILE), image('https://e.com/a.png', 'b')])]
    for (const notation of ['plain', 'agent', 'file'] as const) {
      const { markdown } = await blocksToMarkdown(blocks, { assetMode: 'absolute', notation })
      assert.match(markdown, new RegExp(`\\| before !\\[shot\\.png\\]\\(${FILE}\\) after +\\| !\\[\\]\\(${FILE}\\)!\\[b\\]\\(https://e\\.com/a\\.png\\) +\\|`))
      assert.deepEqual(pictures(await parse(markdown)), pictures(blocks))
    }
  })

  it('a name or an address cannot end the image early', async () => {
    const names = ['a [1].png', 'a|b.png', 'x](javascript:alert(1)) ![y.png', 'back\\', '`tick`', '$5 and $6', 'line\nbreak', '@[A](user:u1)']
    for (const name of names) {
      const { markdown } = await blocksToMarkdown([table([image(FILE, name), text(' tail')])], { assetMode: 'absolute', notation: 'agent' })
      const back = await parse(markdown)
      assert.deepEqual(pictures(back).map((p) => p.url), [FILE], `${name}: ${markdown}`)
      assert.match(JSON.stringify(back), / tail/, name)
      // once written it no longer changes
      assert.equal((await blocksToMarkdown(back, { assetMode: 'absolute', notation: 'agent' })).markdown, markdown, name)
    }
    const url = 'https://e.com/a (1)|x.png'
    const { markdown } = await blocksToMarkdown([table([image(url, 'p')])], { assetMode: 'absolute' })
    assert.match(markdown, /!\[p\]\(https:\/\/e\.com\/a%20%281%29%7Cx\.png\)/)
  })

  it('export writes the file next to the page and import finds it again', async () => {
    const { markdown, assetIds } = await blocksToMarkdown([table([image(FILE, 'a.png')])], { assetMode: 'relative', resolveAssetPath: (id) => `assets/${id}.png` })
    assert.deepEqual(assetIds, [ID])
    assert.match(markdown, new RegExp(`!\\[a\\.png\\]\\(assets/${ID}\\.png\\)`))
    const back = await parse(markdown, (p) => (p === `assets/${ID}.png` ? '/files/0a0a0a0a-0000-4000-8000-000000000002' : null))
    assert.deepEqual(pictures(back), [{ url: '/files/0a0a0a0a-0000-4000-8000-000000000002', name: 'a.png' }])
  })

  it('outside a table an image alone is a block as before, and an own file inside a line is not lost', async () => {
    assert.deepEqual((await parse(`![a](${FILE})`)).map((b) => b.type), ['image'])
    const list = await parse(`- item\n\n  ![a](${FILE})`)
    assert.deepEqual([list[0].type, list[0].children?.map((b) => b.type)], ['bulletListItem', ['image']])
    const line = await parse(`see ![a](${FILE}) here`)
    assert.deepEqual([line.length, line[0].type, pictures(line)], [1, 'paragraph', [{ url: FILE, name: 'a' }]])
    assert.deepEqual(pictures(await parse('see ![a](https://e.com/a.png) here')), [])
    assert.deepEqual(pictures(await parse('```\n| ![a](/files/x) |\n```')), [])
  })
})

describe('addresses', () => {
  it('only http(s) and paths are stored, only http(s) and files are loaded', async () => {
    for (const bad of ['javascript:alert(1)', 'java\nscript:alert(1)', ' JAVASCRIPT:x', 'data:image/png;base64,AA', 'blob:https://e.com/x', 'file:///etc/passwd', '//evil.example/a.png', '/\\evil.example/a.png', 'https://u:p@e.com/a.png', '', null, 5]) {
      assert.equal(inlineImageUrl(bad), null, String(bad))
      assert.equal(inlineImageSrc(bad), null, String(bad))
    }
    for (const good of [FILE, 'https://e.com/a.png', `/api/public/tok_en-1/f/${ID}`, `/api/public/tok/p/ab12/f/${ID}`]) assert.equal(inlineImageSrc(good), good)
    // stored for an import that still has to look it up, never asked for
    for (const path of ['assets/a.png', '/api/auth/logout', '/files/../api/x', `/api/public/../auth/f/${ID}`]) assert.equal(inlineImageSrc(path), null, path)
    assert.equal(inlineImageUrl('assets/a.png'), 'assets/a.png')
    for (const bad of ['javascript:alert(1)', 'data:image/png;base64,AA']) assert.deepEqual(pictures(await parse(row(`![x](${bad})`))), [], bad)
  })

  it('the HTML of a page never holds such an address as a source', async () => {
    const html = await blocksToFullHTML([table([image('javascript:alert(1)', 'n'), image(FILE, 'ok')])])
    assert.deepEqual([...html.matchAll(/<img[^>]* src="([^"]*)"/g)].map((m) => m[1]), [FILE])
  })

  it('a clipped article keeps https pictures of its tables', async () => {
    const { blocks } = await articleBlocks('<table><tr><td><img src="https://e.com/a.png" alt="A"></td><td><img src="http://e.com/b.png">t</td></tr></table>')
    assert.deepEqual(pictures(blocks), [{ url: 'https://e.com/a.png', name: 'A' }])
  })
})

describe('the files of a page', () => {
  it('a file that is only in a cell counts as used, in the stored state and in the open document', () => {
    const state = blocksToStateBuffer([table([image(FILE)])])
    const wanted = new Set([ID])
    assert.deepEqual([...fileIdsInBytes(state, wanted)], [ID])
    const doc = new Y.Doc()
    Y.applyUpdate(doc, new Uint8Array(state))
    assert.deepEqual([...filesUsedByDoc(doc, wanted)], [ID])
  })

  it('a public page serves it under its own address, as an image block', async () => {
    const blocks = [table([image(FILE, 'a.png')])]
    assert.deepEqual([...collectAssetFileIds(blocks)], [ID])
    assert.deepEqual([...rewriteAssetUrlsForPublic(blocks, (id) => `/api/public/tok/f/${id}`)], [ID])
    const html = await blocksToFullHTML(blocks)
    assert.match(html, new RegExp(`<span class="nd-inline-image"[^>]*><img [^>]*src="/api/public/tok/f/${ID}" alt="a\\.png">`))
    assert.doesNotMatch(html, new RegExp(`"${FILE}`))
    assert.match((await publicMarkdownFile('T', blocks, 'https://ink.example')).body, new RegExp(`!\\[a\\.png\\]\\(https://ink\\.example/api/public/tok/f/${ID}\\)`))
  })
})

describe('edits and readers', () => {
  it('a section written back by an agent keeps the picture, and text next to it can change', async () => {
    const md = `# S\n\n${row(`old ![shot](${FILE}) words`)}\n`
    const doc = getServerEditor().blocksToYDoc((await parse(md)) as never, 'document')
    const patch = async (from: string, to: string) => {
      const blocks = readBlocks(doc)
      const shown = (await blocksToMarkdown(blocks, { assetMode: 'absolute', notation: 'agent' })).markdown
      const s = findSection(splitSections(blocks), 's')!
      const out = applySectionPatch(doc, 's', await parse(shown.replace(from, to)), 'replace', undefined, await buildEchoIndex(blocks.slice(s.start, s.end), () => null))
      assert.equal(out.status, 'ok')
      return out.status === 'ok' ? out.stats : null
    }
    assert.equal((await patch('', ''))?.edited, 0)
    await patch('words', 'new words')
    const after = readBlocks(doc)
    assert.deepEqual(pictures(after), [{ url: FILE, name: 'shot' }])
    assert.match(JSON.stringify(after), /new words/)
    await patch(`![shot](${FILE})`, '')
    assert.deepEqual(pictures(readBlocks(doc)), [])
  })

  it('the stored state, search text, section text and Notion', async () => {
    const blocks = [table([text('a'), image(FILE, 'plan.png'), text('b')])]
    assert.deepEqual(pictures(stateToBlocks(blocksToStateBuffer(blocks))), [{ url: FILE, name: 'plan.png' }])
    assert.match(blocksToPlainText(blocks), /a plan\.png b/)
    assert.match(blocksToLightMarkdown(blocks), /\| a\[image: plan\.png\]b \|/)
    const notion = await blocksToNotion(blocks, {})
    assert.match(JSON.stringify(notion.blocks), /\[Image: plan\.png\]/)
    assert.equal(notion.warnings.length, 1)
  })

  it('copied HTML of a cell reads back, picture alone included', async () => {
    const html = await blocksToFullHTML([table([image(FILE, 'a [1].png')])])
    const back = (await getServerEditor().tryParseHTMLToBlocks(html)) as unknown as AnyBlock[]
    assert.deepEqual(pictures(back), [{ url: FILE, name: 'a [1].png' }])
  })
})

describe('vault sync', () => {
  const page = { id: ID, properties: [], aliases: [] }
  const trip = async (md: string) => renderSyncMarkdown(page, await parse(hoistInlineImages(md)))

  it('a note keeps its table images; a page from before still writes its marked links as images', async () => {
    const note = await trip(row(`x ![p](${FILE})`))
    assert.match(note, new RegExp(`\\| x !\\[p\\]\\(${FILE}\\)`))
    const marked = [table([{ type: 'link', href: `${FILE}#inkling-image`, content: [text('p')] } as unknown as Inline])]
    assert.match(await renderSyncMarkdown(page, marked), new RegExp(`\\| !\\[p\\]\\(${FILE}\\)`))
    assert.match(await trip(row('![v](https://e.com/a.mp4) t')), /!\[v\]\(https:\/\/e\.com\/a\.mp4\) t/)
  })
})
