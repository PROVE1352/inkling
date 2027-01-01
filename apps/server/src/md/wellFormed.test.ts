// Half of an emoji in a text that is parsed (md/editor.ts): it is stored as U+FFFD instead of failing, and whole characters stay.
// Run: cd apps/server && npx tsx --test src/md/wellFormed.test.ts
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { articleBlocks } from '../clip/blocks'
import { markdownToBlocks } from './convert'
import { getServerEditor } from './editor'

const HALF = '\udc00\udc00'
const WHOLE = '한글 가각힣 👩‍👩‍👧 🇰🇷 👍🏽 𠮷 é'
const said = (x: unknown) => JSON.stringify(x)

describe('half of a surrogate pair', () => {
  it('in Markdown: a paragraph, a table, code, a list, a title in brackets, raw HTML', async () => {
    const texts = [HALF, `a ${HALF} b`, `| ${HALF} | b |\n| --- | --- |\n| 1 | ${HALF} |`, `\`\`\`\n${HALF}\n\`\`\``, `- ${HALF}`, `[[${HALF}]]`, `a <b>${HALF}</b>`, '\ud83dx\ud83d\ud83d']
    for (const md of texts) assert.match(said(await markdownToBlocks(md, () => null)), /\ufffd/, said(md))
  })
  it('in HTML that is clipped, and where the page itself is read', async () => {
    assert.match(said((await articleBlocks(`<p>a ${HALF} b</p>`)).blocks), /a \ufffd\ufffd b/)
    const win = (getServerEditor() as unknown as { jsdom: { window: { DOMParser: new () => { parseFromString(s: string, t: string): { body: { textContent: string } } } } } }).jsdom.window
    assert.equal(new win.DOMParser().parseFromString(`<p>${HALF}</p>`, 'text/html').body.textContent, '\ufffd\ufffd')
  })
  it('whole emoji, Hangul and rare characters stay as they are', async () => {
    assert.equal(said(await markdownToBlocks(`${WHOLE}\n\n\`\`\`\n${WHOLE}\n\`\`\``, () => null)).split(WHOLE).length, 3)
    assert.ok(said((await articleBlocks(`<p>${WHOLE}</p>`)).blocks).includes(WHOLE))
    assert.ok(said(await markdownToBlocks(`${WHOLE} ${HALF}`, () => null)).includes(`${WHOLE} \ufffd\ufffd`))
  })
})
