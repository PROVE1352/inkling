// @ts-nocheck — Node test file (node:test types are not part of the web tsconfig); not bundled.
// Run: cd apps/server && npx tsx --test ../web/src/lib/rowsNotices.test.ts
// An open database that changed is read again, but not under somebody's hands (docs/adr/3183-*).
import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

globalThis.document = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} }
globalThis.window = globalThis
window.addEventListener ??= () => {}
window.removeEventListener ??= () => {}
const { MutationObserver, QueryClient, QueryObserver } = await import('@tanstack/react-query')
const { askForRows, HOLD_MS, holdRows } = await import('./rowsNotices')

const KEY = ['collection', 'd1']
let ends = []
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 }))
afterEach(() => {
  for (const f of ends) f()
  ends = []
  mock.timers.reset()
})
const pass = async (ms) => {
  for (let left = ms; left > 0; left -= 50) {
    mock.timers.tick(Math.min(50, left))
    for (let i = 0; i < 20; i++) await Promise.resolve()
  }
}
/** A table on the screen: what it shows, and answers that come when the test lets them. */
async function table() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { gcTime: 0 } } })
  const s = { qc, server: 'old', asked: 0, slow: null }
  const o = new QueryObserver(qc, {
    queryKey: KEY,
    queryFn: async () => {
      s.asked++
      const answer = s.server
      if (s.slow) await s.slow
      return answer
    },
  })
  const seen = []
  ends.push(o.subscribe((r) => r.data !== seen.at(-1) && seen.push(r.data)), () => qc.clear())
  await pass(50)
  s.seen = seen
  return s
}

describe('an open database that changed', () => {
  it('is read at once when nothing speaks against it', async () => {
    const s = await table()
    s.server = 'new'
    askForRows(s.qc, 'd1', KEY)
    await pass(50)
    assert.deepEqual([s.asked, s.qc.getQueryData(KEY)], [2, 'new'])
  })

  it('stays as it is while a cell is open or a card is dragged, and is read once afterwards', async () => {
    const s = await table()
    const [cell, card] = [holdRows(), holdRows()]
    s.server = 'new'
    for (let i = 0; i < 5; i++) {
      askForRows(s.qc, 'd1', KEY)
      await pass(500)
    }
    cell()
    await pass(500)
    assert.equal(s.asked, 1)
    card()
    await pass(200)
    assert.deepEqual([s.asked, s.qc.getQueryData(KEY)], [2, 'new'])
    await pass(5_000)
    assert.equal(s.asked, 2)
  })

  it('a cell left open keeps the rest away no longer than the old pause', async () => {
    const s = await table()
    const free = holdRows()
    askForRows(s.qc, 'd1', KEY)
    await pass(HOLD_MS - 200)
    assert.equal(s.asked, 1)
    await pass(400)
    assert.equal(s.asked, 2)
    free()
  })

  it('a value just written does not go back for a moment to an answer from before the write', async () => {
    const s = await table()
    let arrive
    const write = new MutationObserver(s.qc, {
      mutationFn: () => new Promise((r) => (arrive = () => ((s.server = 'mine'), r()))),
      onMutate: async () => {
        await s.qc.cancelQueries({ queryKey: KEY })
        s.qc.setQueryData(KEY, 'mine')
      },
      onSettled: () => s.qc.invalidateQueries({ queryKey: KEY }),
    })
    const done = write.mutate()
    await pass(50)
    askForRows(s.qc, 'd1', KEY)
    await pass(1_000)
    assert.equal(s.asked, 1, 'not while the write is on its way')
    arrive()
    await done
    await pass(500)
    assert.deepEqual(s.seen, ['old', 'mine'])
    assert.equal(s.asked, 3)
  })

  it('told ten times while an answer is slow: one more question when it is there', async () => {
    const s = await table()
    let answer
    s.slow = new Promise((r) => (answer = r))
    askForRows(s.qc, 'd1', KEY)
    for (let i = 0; i < 10; i++) {
      await pass(100)
      askForRows(s.qc, 'd1', KEY)
    }
    assert.equal(s.asked, 2)
    s.slow = null
    s.server = 'last'
    answer()
    await pass(500)
    assert.deepEqual([s.asked, s.qc.getQueryData(KEY)], [3, 'last'])
  })
})
