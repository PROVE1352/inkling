// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Ink saves whose answer, or request, gets lost (docs/adr/3007-*): the real layer in jsdom, two devices on one page,
// against a server with the version rule of routes/ink.ts.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const RUNS = Number(process.env.INK_RUNS ?? 60)
const here = path.dirname(fileURLToPath(import.meta.url))
const serverRequire = createRequire(path.resolve(here, '../../../../server/package.json'))
const { JSDOM } = createRequire(serverRequire.resolve('@blocknote/server-util'))('jsdom')
const { window } = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost/' })
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'localStorage', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  Object.defineProperty(globalThis, k, { value: k === 'window' ? window : window[k], configurable: true, writable: true })
}
globalThis.ResizeObserver = window.ResizeObserver = class {
  observe() {}
  disconnect() {}
}
window.Element.prototype.setPointerCapture = () => {}
window.Element.prototype.hasPointerCapture = () => false
// the pause before a save is not what is tested
const later = window.setTimeout.bind(window)
window.setTimeout = (fn, ms = 0) => later(fn, ms === 500 ? 4 : ms === 3000 || ms === 6000 ? 40 : ms)

// React renders right after a change, so that what a step reads from the screen is what the layer has in hand
const immediate = globalThis.setImmediate
globalThis.setImmediate = (fn) => {
  queueMicrotask(fn)
  return immediate(() => {}) // tsx wants something to unref
}
const { createElement } = await import('react')
const { createRoot } = await import('react-dom/client')
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query')
const { InkLayer } = await import('./InkLayer')
globalThis.setImmediate = immediate
const { sendKeptInk } = await import('../../lib/offline/inkJournal')
const offline = await import('../../lib/offline/runtime')
const { createMemoryStore } = await import('../../lib/offline/store')
const { setLocaleChoice } = await import('../../i18n')
const { emitPageNotice } = await import('../../lib/pageNotices')
setLocaleChoice('en')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// ── the server: one page each ──
const servers = new Map()
let who = 'u'
class Page {
  strokes = []
  at = 1
  lost = 0
  late = []
  log = []
  /** who was signed in when each save was sent: the browser's cookie, one for all tabs of the test */
  by = []
  constructor(id, rnd) {
    this.id = id
    this.rnd = rnd
    servers.set(id, this)
  }
  dto = () => ({ pageId: this.id, strokes: this.strokes, updatedAt: new Date(1e12 + this.at).toISOString() })
  put(b) {
    if (b.expectedUpdatedAt !== this.dto().updatedAt) return false
    this.strokes = b.strokes
    this.at++
    return true
  }
  /** what happens to the next save: done and answered, or lost before the server, after it, or delivered much later */
  next = () => (this.rnd() < this.lost ? ['request lost', 'answer lost', 'late'][Math.floor(this.rnd() * 3)] : 'ok')
}
const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init) => {
  const page = servers.get(/pages\/([^/]+)\/ink/.exec(String(url))[1])
  const how = page.next()
  await sleep(0)
  if (init?.method !== 'PUT') {
    if (how !== 'ok') throw new TypeError('fetch failed')
    return answer(200, { ink: page.dto() })
  }
  const b = JSON.parse(init.body)
  page.by.push(who)
  page.log.push(`PUT ${b.strokes.map(rowOf)} on ${Date.parse(b.expectedUpdatedAt) - 1e12}: ${how}`)
  if (how === 'late') page.late.push(b)
  if (page.hold) await page.hold
  if (how === 'too many') return answer(429, { error: { code: 'RATE_LIMITED', message: 'slower' } })
  if (how === 'request lost' || how === 'late') throw new TypeError('fetch failed')
  const done = page.put(b)
  if (how === 'answer lost') throw new TypeError('fetch failed')
  if (!done) return answer(412, { error: { code: 'INK_CONFLICT', message: 'newer', ink: page.dto() } })
  if (page.rnd() < 0.7) emitPageNotice(page.id, JSON.stringify({ t: 'ink', v: page.dto().updatedAt }))
  return answer(200, { ink: page.dto() })
}

// ── a device: strokes are lines, each on a row of its own, so a stroke is known by its row ──
const ROW = 40
const rowOf = (s) => Math.round(s.points[1] / ROW)
const stroke = (row) => ({ id: `old${row}`, tool: 'pen', color: '#ef4444', size: 2, points: [10, row * ROW, 0.5, 60, row * ROW, 0.5] })
/** One layer at a time comes up: the bar that is new is its own. */
let turn = Promise.resolve()
const bars = () => [...window.document.querySelectorAll('[data-testid="ink-toolbar"]')]
class Device {
  history = []
  constructor(page) {
    this.page = page
    this.host = window.document.createElement('div')
    this.column = window.document.createElement('div')
    this.host.append(this.column)
    window.document.body.append(this.host)
    this.client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } })
    this.client.setQueryData(['me'], { id: who })
    this.ready = this.pen(true)
  }
  pen(on) {
    if (!on) return this.root.unmount()
    return (turn = turn.then(() => this.show()))
  }
  async show() {
    const before = new Set(bars())
    this.history = []
    const at = window.document.createElement('div')
    window.document.body.append(at)
    this.root = createRoot(at)
    this.root.render(
      createElement(QueryClientProvider, { client: this.client }, createElement(InkLayer, { pageId: this.page.id, columnRef: { current: this.column }, containerRef: { current: this.host }, onClose() {} })),
    )
    while (!(this.bar = bars().find((b) => !before.has(b)))) await sleep(1)
  }
  rows = () => [...this.host.querySelectorAll('svg path')].map((p) => Math.round(Number(/^M\s*[-\d.]+[ ,]([-\d.]+)/.exec(p.getAttribute('d'))[1]) / ROW)).sort((a, b) => a - b)
  touch(row, eraser) {
    const svg = this.host.querySelector('svg')
    for (const [type, x] of [['pointerdown', 10], ['pointermove', 60], ['pointerup', 60]]) {
      const e = new window.MouseEvent(type, { bubbles: true, clientX: x, clientY: row * ROW, buttons: eraser ? 32 : 1 })
      for (const [k, value] of Object.entries({ pointerId: 1, pointerType: 'pen', pressure: 0.5 })) Object.defineProperty(e, k, { value })
      svg.dispatchEvent(e)
    }
  }
  /** Undo and Clear of the tools */
  press(re) {
    ;[...this.bar.querySelectorAll('button')].find((b) => re.test(`${b.getAttribute('aria-label')} ${b.title} ${b.textContent}`)).click()
  }
  close() {
    this.root.unmount()
    this.client.clear()
    setTimeout(() => this.host.remove(), 20)
  }
}
const online = () => window.dispatchEvent(new window.Event('online'))
const settle = async (page, devices) => {
  page.lost = 0
  let same = 0
  for (let i = 0; i < 300 && same < 4; i++) {
    if (i % 8 === 0) {
      online()
      emitPageNotice(page.id, JSON.stringify({ t: 'ink', v: page.dto().updatedAt })) // read 150 ms after the last one
    }
    await sleep(60)
    const want = JSON.stringify(page.strokes.map(rowOf).sort((a, b) => a - b))
    same = devices.every((d) => JSON.stringify(d.rows()) === want) ? same + 1 : 0
  }
}
const loaded = async (d) => {
  await d.ready
  for (let i = 0; i < 500 && !(d.host.querySelector('svg') && d.client.getQueryData(['ink', d.page.id])); i++) await sleep(5)
  await sleep(10)
}

let left = []
after(async () => {
  for (const d of left) d.close()
  await sleep(50)
  window.close()
})

describe('ink saves without an answer', () => {
  const one = async (name, n = 6) => {
    const page = new Page(name, () => 1)
    page.strokes = Array.from({ length: n }, (_, i) => stroke(i + 1))
    const d = new Device(page)
    left.push(d)
    await d.ready
    for (let i = 0; i < 200 && d.rows().length !== n; i++) await sleep(5)
    return { page, d }
  }
  const saves = async (page, n) => {
    for (let i = 0; i < 400 && page.log.length < n; i++) await sleep(5)
    await sleep(10)
  }

  it('cleared, answer lost, undone: every stroke is there again, here and on the server', async () => {
    const { page, d } = await one('a')
    const plan = ['answer lost']
    page.next = () => plan.shift() ?? 'ok'
    d.press(/Clear/)
    await sleep(10)
    d.press(/Clear/)
    await saves(page, 1)
    assert.equal(page.strokes.length, 0)
    d.press(/Undo/)
    await sleep(20)
    assert.equal(d.rows().length, 6)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]], page.log.join('\n'))
  })

  it('two strokes rubbed out, two answers lost in a row, one step undone', async () => {
    const { page, d } = await one('b')
    const plan = ['answer lost', 'answer lost', 'request lost']
    page.next = () => plan.shift() ?? 'ok'
    d.touch(2, true)
    await saves(page, 1)
    d.touch(4, true)
    await saves(page, 2)
    d.press(/Undo/)
    await saves(page, 3)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 3, 4, 5, 6], [1, 3, 4, 5, 6]], page.log.join('\n'))
  })

  it('what somebody else erased stays erased, also while an answer of ours is missing', async () => {
    const { page, d } = await one('c')
    const plan = ['answer lost']
    page.next = () => plan.shift() ?? 'ok'
    d.touch(2, true)
    await saves(page, 1)
    // the other device: 5 goes
    page.put({ expectedUpdatedAt: page.dto().updatedAt, strokes: page.strokes.filter((s) => rowOf(s) !== 5) })
    d.press(/Undo/)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 2, 3, 4, 6], [1, 2, 3, 4, 6]], page.log.join('\n'))
  })

  it('erased on both, undone on one: it is there again', async () => {
    const { page, d } = await one('d')
    const plan = ['request lost']
    page.next = () => plan.shift() ?? 'ok'
    d.touch(3, true)
    await saves(page, 1)
    page.put({ expectedUpdatedAt: page.dto().updatedAt, strokes: page.strokes.filter((s) => rowOf(s) !== 3) })
    d.press(/Undo/)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]], page.log.join('\n'))
  })

  it('a stroke drawn, answer lost, undone: it does not come back', async () => {
    const { page, d } = await one('e', 2)
    const plan = ['answer lost']
    page.next = () => plan.shift() ?? 'ok'
    d.touch(9)
    await saves(page, 1)
    assert.equal(page.strokes.length, 3)
    d.press(/Undo/)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 2], [1, 2]], page.log.join('\n'))
  })

  it('the pen put away before an answer came: taken out again, the page goes on from there', async () => {
    const { page, d } = await one('f')
    page.next = () => 'request lost'
    d.touch(8)
    await saves(page, 1)
    page.next = () => 'answer lost'
    d.press(/Clear/)
    await sleep(10)
    d.press(/Clear/)
    await saves(page, 2)
    page.next = () => 'request lost'
    d.press(/Undo/)
    await sleep(2)
    d.pen(false)
    await saves(page, 3)
    page.next = () => 'ok'
    await d.pen(true)
    await loaded(d)
    await settle(page, [d])
    assert.deepEqual([d.rows(), page.strokes.map(rowOf).sort()], [[1, 2, 3, 4, 5, 6, 8], [1, 2, 3, 4, 5, 6, 8]], page.log.join('\n'))
  })

  it('the page left while the server is away: the strokes arrive by themselves, and nothing asked for it', async () => {
    const { page, d } = await one('g', 2)
    page.next = () => 'request lost'
    d.touch(5)
    await sleep(1)
    d.pen(false)
    await saves(page, 1)
    page.next = () => 'ok'
    await sleep(150)
    assert.deepEqual(page.strokes.map(rowOf), [1, 2, 5], page.log.join('\n'))
  })

  it('signed out while a save is on its way: nothing of it is sent in the name of the next person in this tab', async () => {
    for (const how of ['request lost', 'answer lost', 'too many', 'ok', 'conflict']) {
      const { page, d } = await one(`out-${how}`, 2)
      let answerNow
      page.hold = new Promise((r) => (answerNow = r))
      page.next = () => how
      d.touch(5)
      await saves(page, 1)
      d.touch(6) // not sent yet
      if (how === 'conflict') page.at++
      const before = page.strokes
      // what signing out does (api.ts useLogout), then somebody else signs in in the same tab
      d.client.clear()
      d.pen(false)
      who = 'next'
      d.client.setQueryData(['me'], { id: 'next' })
      page.next = () => 'ok'
      answerNow()
      page.hold = null
      await sleep(200) // the short pauses are 40 ms here
      online()
      await sleep(60)
      assert.deepEqual(page.by, ['u'], `${how}: ${page.log.join(', ')}`)
      if (how !== 'ok' && how !== 'answer lost') assert.deepEqual(page.strokes, before, how)
      assert.equal(d.client.getQueryData(['inkUnsent', page.id]), undefined, `${how}: nothing is kept`)
      assert.equal(d.client.getQueryData(['ink', page.id]), undefined, `${how}: nor the ink`)
      who = 'u'
    }
  })

  it('too many requests: sent again after a pause, without another stroke', async () => {
    const { page, d } = await one('many', 2)
    const plan = ['too many', 'too many']
    page.next = () => plan.shift() ?? 'ok'
    d.touch(5)
    await saves(page, 3)
    await sleep(150)
    assert.deepEqual([page.log.length, page.strokes.map(rowOf)], [3, [1, 2, 5]], page.log.join('\n'))
  })

  describe('the tab is closed (docs/adr/3112-*)', () => {
    let store
    const start = async () => {
      store = createMemoryStore()
      offline._setStoreFactoryForTests(async () => store, false, true, true)
      await offline.adoptUser({ id: 'u' })
    }
    const kept = () => store.listSnapshots('u', 'ink:')
    /** the tab is gone: its records are those of another one, written a while ago */
    const die = async (d) => {
      d.close()
      await sleep(130)
      for (const { key, value } of await kept()) {
        await store.deleteSnapshot('u', key)
        await store.putSnapshot('u', key.replace(/:[^:]+(:\d+)$/, ':dead$1'), { ...value, at: Date.now() - 60_000 })
      }
    }
    after(() => offline.wipeOffline())

    it('before the server got the stroke: the next start draws it on what the page is by then', async () => {
      await start()
      const { page, d } = await one('k1', 3)
      page.next = () => 'request lost'
      d.touch(5)
      d.touch(2, true)
      await sleep(130)
      assert.equal((await kept()).length, 1)
      await die(d)
      // somebody else, meanwhile: 1 erased, 7 drawn
      page.put({ expectedUpdatedAt: page.dto().updatedAt, strokes: [stroke(2), stroke(3), stroke(7)] })
      page.next = () => 'ok'
      await sendKeptInk()
      assert.deepEqual([page.strokes.map(rowOf), await kept()], [[3, 7, 5], []], page.log.join('\n'))
    })

    it('after the save was done but not answered, and a stroke of it erased by somebody: it stays erased', async () => {
      await start()
      const { page, d } = await one('k2', 1)
      page.next = () => 'answer lost'
      d.touch(5)
      d.touch(6)
      await saves(page, 1)
      await sleep(10)
      await die(d)
      page.next = () => 'ok'
      page.put({ expectedUpdatedAt: page.dto().updatedAt, strokes: page.strokes.filter((s) => rowOf(s) !== 5) })
      await sendKeptInk()
      assert.deepEqual([page.strokes.map(rowOf), await kept()], [[1, 6], []], page.log.join('\n'))
    })

    /** the tab dies with what is on the device now; the server hears no more of it */
    const kill = async (page, d) => {
      const lost = page.next
      window.dispatchEvent(new window.Event('pagehide'))
      page.next = () => 'request lost'
      await sleep(15)
      const records = await kept()
      const rows = d.rows()
      d.close()
      await sleep(130)
      for (const { key } of await kept()) await store.deleteSnapshot('u', key)
      for (const { key, value } of records) await store.putSnapshot('u', key.replace(/:[^:]+(:\d+)$/, ':dead$1'), { ...value, at: Date.now() - 60_000 })
      page.next = lost
      return rows
    }

    for (const wait of ['the answer lost', 'the answer still to come']) {
      it(`${wait}: a stroke of that save rubbed out since stays out`, async () => {
        await start()
        const { page, d } = await one(`r1-${wait}`, 1)
        page.next = () => 'answer lost'
        d.touch(5)
        d.touch(6)
        if (wait === 'the answer still to come') {
          const put = page.put.bind(page)
          page.put = (b) => {
            const done = put(b)
            page.hold = new Promise(() => {})
            return done
          }
        }
        await saves(page, 1)
        assert.deepEqual(page.strokes.map(rowOf), [1, 5, 6])
        page.next = () => 'request lost'
        d.touch(5, true)
        await sleep(2)
        assert.deepEqual(await kill(page, d), [1, 6])
        page.hold = null
        page.next = () => 'ok'
        await sendKeptInk()
        assert.deepEqual([page.strokes.map(rowOf), await kept()], [[1, 6], []], page.log.join('\n'))
      })

      it(`${wait}: a stroke rubbed out by that save and taken back since is there`, async () => {
        await start()
        const { page, d } = await one(`r2-${wait}`, 3)
        page.next = () => 'answer lost'
        d.touch(5)
        d.touch(2, true)
        if (wait === 'the answer still to come') {
          const put = page.put.bind(page)
          page.put = (b) => {
            const done = put(b)
            page.hold = new Promise(() => {})
            return done
          }
        }
        await saves(page, 1)
        assert.deepEqual(page.strokes.map(rowOf), [1, 3, 5])
        page.next = () => 'request lost'
        d.press(/Undo/)
        await sleep(2)
        assert.deepEqual(await kill(page, d), [1, 2, 3, 5])
        page.hold = null
        page.next = () => 'ok'
        await sendKeptInk()
        assert.deepEqual([page.strokes.map(rowOf).sort(), await kept()], [[1, 2, 3, 5], []], page.log.join('\n'))
      })
    }

    it(`${RUNS} random tabs that die: the page ends as the screen was, and what others did since stands`, async () => {
      await start()
      for (let seed = 1; seed <= RUNS; seed++) {
        const rnd = random(seed * 31)
        const { page, d } = await one(`d${seed}`, 4)
        page.rnd = rnd
        page.lost = 0.75
        page.next = () => (rnd() < page.lost ? ['request lost', 'answer lost'][Math.floor(rnd() * 2)] : 'ok')
        let row = 5
        let steps = 0
        for (let i = 0; i < 10; i++) {
          const r = rnd()
          const shown = d.rows()
          if (r < 0.45) d.touch(row++, false, steps++)
          else if (r < 0.75 && shown.length) d.touch(shown[Math.floor(rnd() * shown.length)], true, steps++)
          else if (steps) {
            steps--
            d.press(/Undo/)
          }
          await sleep(rnd() < 0.5 ? 0 : 12)
        }
        const screen = await kill(page, d)
        // somebody else, on every other page: a stroke there goes, one is drawn
        const theirs = seed % 2 === 0 && page.strokes.length ? rowOf(page.strokes[Math.floor(rnd() * page.strokes.length)]) : null
        if (theirs !== null) page.put({ expectedUpdatedAt: page.dto().updatedAt, strokes: [...page.strokes.filter((s) => rowOf(s) !== theirs), stroke(90)] })
        page.next = () => 'ok'
        await sendKeptInk()
        const end = page.strokes.map(rowOf).sort((a, b) => a - b)
        const say = `seed ${seed}, screen ${screen}, they erased ${theirs}\n${page.log.join('\n')}`
        if (theirs === null) assert.deepEqual(end, screen, say)
        else {
          for (const x of screen) if (x !== theirs) assert.ok(end.includes(x), `${x} is lost, ${say}`)
          for (const x of end) assert.ok(x === 90 || screen.includes(x), `${x} is back, ${say}`)
          assert.ok(end.includes(90), say)
        }
        assert.deepEqual(await kept(), [], say)
      }
    })

    it('answered: nothing is left, also when it took more than one try', async () => {
      await start()
      const { page, d } = await one('k3', 1)
      const plan = ['request lost', 'answer lost']
      page.next = () => plan.shift() ?? 'ok'
      d.touch(5)
      await settle(page, [d])
      d.touch(6)
      await settle(page, [d])
      await sleep(130)
      assert.deepEqual([page.strokes.map(rowOf), await kept()], [[1, 5, 6], []], page.log.join('\n'))
    })
  })

  it(`${RUNS} random runs of two devices`, async () => {
    const run = async (seed) => {
      const rnd = random(seed)
      const page = new Page(`r${seed}`, rnd)
      page.strokes = [1, 2, 3, 4].map(stroke)
      const devices = [new Device(page), new Device(page)]
      for (const d of devices) await loaded(d)
      page.lost = 0.2 + rnd() * 0.5
      const erased = new Map() // row → how many erasures of it were not undone
      const ever = new Set()
      const drawn = new Set([1, 2, 3, 4])
      let next = 5
      for (let i = 0; i < 24; i++) {
        const d = devices[rnd() < 0.5 ? 0 : 1]
        const r = rnd()
        const shown = d.rows()
        const gone = (rows) => rows.forEach((x) => (ever.add(x), erased.set(x, (erased.get(x) ?? 0) + 1)))
        if (r < 0.4) {
          d.touch(next)
          drawn.add(next)
          d.history.push({ add: next++ })
        } else if (r < 0.6 && shown.length) {
          const row = shown[Math.floor(rnd() * shown.length)]
          d.touch(row, true)
          gone([row])
          d.history.push({ erase: [row] })
        } else if (r < 0.66 && shown.length) {
          d.press(/Clear/)
          await sleep(3)
          const all = d.rows()
          d.press(/Clear/)
          gone(all)
          d.history.push({ erase: all })
        } else if (r < 0.86 && d.history.length) {
          const h = d.history.pop()
          d.press(/Undo/)
          if (h.add) gone([h.add])
          else h.erase.forEach((x) => erased.set(x, erased.get(x) - 1))
        } else if (r < 0.92 && page.late.length) page.put(page.late.shift())
        else online()
        page.log.push(`${devices.indexOf(d)} ${JSON.stringify(d.history.at(-1))} ${r.toFixed(2)}`)
        await sleep(rnd() < 0.5 ? 1 : 12)
      }
      await settle(page, devices)
      for (const b of page.late) page.put(b)
      const say = `seed ${seed}\n${page.log.join('\n')}`
      const end = page.strokes.map(rowOf).sort((a, b) => a - b)
      for (const d of devices) assert.deepEqual(d.rows(), end, `the screens and the server are the same, ${say}`)
      for (const x of drawn) if (!ever.has(x)) assert.ok(end.includes(x), `nobody erased ${x}, ${say}`)
      for (const x of [1, 2, 3, 4]) if (ever.has(x) && !erased.get(x)) assert.ok(end.includes(x), `every erasure of ${x} was undone, ${say}`)
      for (const d of devices) d.close()
    }
    for (let seed = 1; seed <= RUNS; seed += 12) await Promise.all(Array.from({ length: Math.min(12, RUNS - seed + 1) }, (_, i) => run(seed + i)))
  })
})
