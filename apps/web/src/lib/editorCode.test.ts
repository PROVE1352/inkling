// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The editor's code blocks: an answer at once for BlockNote's plugin, the right colors when the worker has them.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CodeColors } from './codeColors'
import { editorCode } from './editorCode'

/** Waits for what is asked for, however busy the machine is; the time limit only ends a test that would never pass. */
const until = async (ready, what) => {
  const end = Date.now() + 10_000
  while (!ready()) {
    if (Date.now() > end) assert.fail(`still waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}
/** Every character "a" is red; text with "slow" never comes back. */
function setup(quiet = 60) {
  const asked = []
  const make = () => {
    const w = {
      postMessage({ id, code }) {
        asked.push(code)
        const runs = [...code].flatMap((ch, i) => (ch === 'a' ? [i, i + 1, 0] : []))
        setTimeout(() => w.onmessage({ data: { id, started: true } }))
        if (!code.includes('slow')) setTimeout(() => w.onmessage({ data: { id, colors: { runs: Uint32Array.from(runs), styles: ['RED'] } } }), 5)
      },
      terminate: () => (w.onmessage = () => {}),
    }
    return w
  }
  const e = editorCode(new CodeColors(make, 20), quiet)
  const page = { codes: [], removed: [], redraws: 0, composing: false, after: [] }
  const doc = { descendants: (f) => page.codes.forEach((c, i) => f({ type: { name: 'codeBlock' }, textContent: c, content: { size: c.length }, descendants() {} }, i)) }
  const plugin = { key: 'prosemirror-highlight$', getState: () => ({ cache: { remove: (pos) => page.removed.push(pos) } }) }
  const view = { state: { doc, plugins: [{ key: 'other$' }, plugin], tr: { setMeta: (k, v) => ({ k, v }) } }, isDestroyed: false, get composing() { return page.composing }, dom: { addEventListener: (_t, f) => page.after.push(f) }, dispatch: (tr) => (assert.deepEqual(tr, { k: 'prosemirror-highlight-refresh', v: true }), page.redraws++) }
  e.views.add(() => view)
  // the plugin asks in the middle of the edit: the page has the new text only after that
  const type = (i, code) => {
    const { tokens } = e.highlighter.codeToTokens(code, { lang: 'css' })
    page.codes[i] = code
    return tokens.map((l) => l.filter((t) => t.htmlStyle).map((t) => t.content).join('')).join('\n')
  }
  return { ...e, page, type, asked }
}

describe("the editor's code colors", () => {
  it('nothing at first, then the block alone is drawn again', async () => {
    const e = setup()
    assert.equal(e.type(0, 'abca'), '')
    assert.equal(e.type(1, 'plain'), '')
    await until(() => e.page.removed.length >= 2, 'both blocks to be drawn again')
    assert.deepEqual(e.page.removed.sort(), [0, 1])
    assert.equal(e.type(0, 'abca'), 'aa')
  })

  it('one key while nothing else is going on: the new text gets its own colors', async () => {
    const e = setup()
    e.type(0, 'abca bbbbbbbb')
    await until(() => e.page.redraws === 1, 'the first colors')
    e.type(0, 'abca bbbbbbbbxa')
    await until(() => e.page.redraws === 2, 'the colors of the new text')
    assert.equal(e.type(0, 'abca bbbbbbbbxa'), 'aaa')
  })

  it('typing never takes the colors away, and only the last text is read', async () => {
    const e = setup()
    e.type(0, 'abca bbbbbbbb')
    await until(() => e.page.redraws === 1, 'the first colors')
    e.asked.length = 0
    for (const t of ['abca bbbbbbbbx', 'abca bbbbbbbbxy', 'abca bbbbbbbbxya']) assert.ok(e.type(0, t).startsWith('aa'), t)
    await until(() => e.page.redraws === 2, 'the colors of the last text')
    assert.equal(e.type(0, 'abca bbbbbbbbxya'), 'aaa')
    assert.ok(e.asked.length <= 2, String(e.asked)) // the one under way, and the last
  })

  it('a block that was given up stays plain while someone types in it and is tried again after a pause', async () => {
    const e = setup(200)
    e.type(0, 'slow aaaaaaaaaaaa')
    await until(() => e.page.redraws === 1, 'the block to be given up')
    for (const t of ['slow aaaaaaaaaaaab', 'slow aaaaaaaaaaaabb', 'slo aaaaaaaaaaaabb']) assert.equal(e.type(0, t), '')
    assert.equal(e.asked.length, 1)
    await until(() => e.page.redraws === 2, 'the second try')
    assert.equal(e.asked.length, 2)
    assert.equal(e.type(0, 'slo aaaaaaaaaaaabb'), 'aaaaaaaaaaaa')
  })

  it('no redraw in the middle of a composed syllable', async () => {
    const e = setup()
    e.page.composing = true
    e.type(0, 'abca')
    await until(() => e.page.after.length > 0, 'the answer, held back until the syllable is done')
    assert.equal(e.page.redraws, 0)
    e.page.composing = false
    e.page.after.forEach((f) => f())
    await until(() => e.page.redraws > 0, 'the redraw after the syllable')
    assert.equal(e.page.redraws, 1)
  })

  // editorCode.ts drops an entry of this plugin's cache and sends its refresh message: an upgrade must keep both
  it("with BlockNote's own plugin: the colors change when the answer comes, and only then", async () => {
    const own = createRequire(createRequire(fileURLToPath(import.meta.url)).resolve('@blocknote/core'))
    const { createHighlightPlugin } = own('prosemirror-highlight')
    const { createParser } = own('prosemirror-highlight/shiki')
    const { EditorState } = own('prosemirror-state')
    const { Schema } = own('prosemirror-model')
    const e = setup()
    e.views.clear()
    const parser = createParser(e.highlighter, { lang: 'css' })
    const schema = new Schema({ nodes: { doc: { content: 'codeBlock+' }, text: {}, codeBlock: { content: 'text*', attrs: { language: { default: 'css' } } } } })
    const block = (t) => schema.nodes.codeBlock.create(null, schema.text(t))
    const plugin = createHighlightPlugin({ parser: (o) => parser({ ...o, language: 'css' }), nodeTypes: ['codeBlock'] })
    const view = { state: null, composing: false, isDestroyed: false, dispatch: (tr) => (view.state = view.state.apply(tr)) }
    view.state = EditorState.create({ doc: schema.nodes.doc.create(null, [block('abc'), block('xya')]), plugins: [plugin] })
    e.views.add(() => view)
    const red = () => (plugin.getState(view.state).decorations?.find() ?? []).filter((d) => d.type.attrs.style === 'RED').map((d) => view.state.doc.textBetween(d.from, d.to))
    assert.deepEqual(red(), [])
    await until(() => red().length > 0, 'the first colors')
    assert.deepEqual(red(), ['a', 'a'])
    view.dispatch(view.state.tr.insertText('a', 4))
    assert.deepEqual(red(), ['a', 'a'], 'the old ones stay')
    await until(() => red().length > 2, 'the colors of the new text')
    assert.deepEqual(red(), ['a', 'a', 'a'])
  })
})
