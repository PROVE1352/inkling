// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// The worker that colors code is ended when a block takes too long (docs/adr/2806-*).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { Budget, CodeColors, PAGE_MS } from './codeColors'

const RED = { runs: Uint32Array.of(0, 1, 0), styles: ['--shiki-light:#ff0000'] }
/** A worker that answers with colors, but never for text with "slow". */
function fakes({ failed = false } = {}) {
  const made = []
  const asked = []
  const make = () => {
    const w = {
      ended: false,
      postMessage({ id, code }) {
        asked.push(code)
        const say = (m) => setTimeout(() => w.ended || w.onmessage({ data: { id, ...m } }))
        if (failed) return say({ failed: true })
        say({ started: true })
        if (!code.includes('slow')) say({ colors: RED })
      },
      terminate: () => (w.ended = true),
    }
    made.push(w)
    return w
  }
  return { make, made, asked }
}
const ask = (budget = new Budget()) => ({ budget })

describe('a worker colors code', () => {
  it('a block that takes too long ends the worker; the others go on with a new one', async () => {
    const f = fakes()
    const c = new CodeColors(f.make, 20)
    const a = ask()
    const got = await Promise.all(['a', 'slow 1', 'b', 'c'].map((t) => c.color(t, 'css', a)))
    assert.deepEqual(got, [RED, 'slow', RED, RED])
    assert.equal(f.made.length, 2)
    assert.deepEqual(f.made.map((w) => w.ended), [true, false])
    assert.equal(await c.color('slow 1', 'css', a), 'slow')
    assert.equal(f.asked.filter((t) => t === 'slow 1').length, 1, 'not tried again')
  })

  it('many bad blocks: one page stops trying after a few seconds of them, another page goes on', async () => {
    const f = fakes()
    let clock = 0
    const c = new CodeColors(f.make, 5, () => (clock += 200))
    const a = ask()
    a.budget.add(PAGE_MS - 12, 0)
    const got = await Promise.all(Array.from({ length: 20 }, (_, i) => c.color(`slow ${i}`, 'css', a)))
    assert.ok(got.filter((o) => o === 'slow').length <= 3)
    assert.equal(got.at(-1), null)
    assert.equal(await c.color('fine', 'css', a), null)
    assert.deepEqual(await c.color('fine', 'css', ask()), RED)
  })

  it('an editor gets its time back after a minute', () => {
    const b = new Budget(60_000)
    b.add(PAGE_MS, 1000)
    assert.equal(b.left(2000), false)
    assert.equal(b.left(61_001), true)
    b.add(10, 61_001)
    assert.equal(b.left(61_002), true)
  })

  it('no worker: the code stays as it is, nothing is read here, and it is not tried for every block', async () => {
    let made = 0
    const none = new CodeColors(() => {
      made++
      throw new Error('blocked by a policy')
    })
    assert.deepEqual(await Promise.all(['a', 'b', 'c'].map((t) => none.color(t, 'css', ask()))), [null, null, null])
    assert.equal(made, 1)
    // the file of the worker does not arrive (offline before the first use)
    const lost = new CodeColors(() => {
      const w = { postMessage: () => setTimeout(() => w.onerror({})), terminate() {} }
      return w
    })
    assert.deepEqual(await Promise.all(['a', 'b'].map((t) => lost.color(t, 'css', ask()))), [null, null])
    // the grammar does not
    const f = fakes({ failed: true })
    const c = new CodeColors(f.make)
    assert.deepEqual(await Promise.all(['a', 'b'].map((t) => c.color(t, 'css', ask()))), [null, null])
    assert.equal(f.asked.length, 1)
    await c.idle()
  })

  it('text nobody looks at any more is not read; the same text twice is read once', async () => {
    const f = fakes()
    const c = new CodeColors(f.make)
    const got = await Promise.all([c.color('a', 'css', ask()), c.color('old', 'css', { ...ask(), wanted: () => false }), c.color('b', 'css', ask()), c.color('b', 'css', ask())])
    assert.deepEqual(got, [RED, null, RED, RED])
    assert.deepEqual(f.asked, ['a', 'b'])
  })

  // The review's inputs, on the real grammars in a real thread: one regular expression that runs for half a minute or more.
  it('text that no time limit inside the highlighter can stop: from sixty characters of CSS on', { timeout: 60_000 }, async () => {
    // a thread does not take over how this process reads TypeScript: hand it plain JavaScript
    const { buildSync } = createRequire(createRequire(new URL('../../../server/package.json', import.meta.url)).resolve('tsx'))('esbuild')
    const js = buildSync({ entryPoints: [fileURLToPath(new URL('./codeWorker.ts', import.meta.url))], bundle: true, format: 'esm', write: false, external: ['@blocknote/code-block'] })
      .outputFiles[0].text.replace(/(['"])@blocknote\/code-block\1/, JSON.stringify(import.meta.resolve('@blocknote/code-block')))
    const threads = []
    const make = () => {
      const boot = `const { parentPort } = require('node:worker_threads'); const wait = []; globalThis.self = { postMessage: (m) => parentPort.postMessage(m) }
        parentPort.on('message', (data) => self.onmessage ? self.onmessage({ data }) : wait.push(data))
        import('data:text/javascript;base64,${Buffer.from(js).toString('base64')}').then(() => wait.forEach((data) => self.onmessage({ data })))`
      const t = new Worker(boot, { eval: true })
      threads.push(t)
      const w = { postMessage: (m) => t.postMessage(m), terminate: () => void t.terminate(), onmessage: null, onerror: null }
      t.on('message', (data) => w.onmessage?.({ data }))
      t.on('error', (e) => w.onerror?.(e))
      return w
    }
    const c = new CodeColors(make, 700)
    const a = ask()
    const bad = [['css', 'a\\'.repeat(30)], ['css', '-\\a'.repeat(333)], ['scss', '.' + '\\a'.repeat(40) + '\\'], ['csharp', ' .a'.repeat(333)], ['less', '@media (' + '\\'.repeat(990)]]
    let gap = 0
    let last = performance.now()
    const beat = setInterval(() => ((gap = Math.max(gap, performance.now() - last)), (last = performance.now())), 5)
    try {
      for (const [lang, code] of bad) assert.equal(await c.color(code, lang, ask()), 'slow', `${lang} ${code}`)
      const fine = await c.color('p { color: red }', 'css', a)
      assert.ok(fine && fine !== 'slow' && fine.runs.length > 6)
      assert.equal(threads.length, bad.length + 1)
      assert.ok(gap < 200, `this thread was held up for ${Math.round(gap)} ms`)
    } finally {
      clearInterval(beat)
      await Promise.all(threads.map((t) => t.terminate()))
    }
  })
})
