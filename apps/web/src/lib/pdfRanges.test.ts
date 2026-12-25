import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FIRST_BYTES, MAX_REQUESTS, PdfRanges, PdfResponseError, RANGE_CHUNK_BYTES } from './pdfRanges'

const FILE = new Uint8Array(FIRST_BYTES * 3 + 77).map((_, i) => (i * 31) % 251)

/** A server that answers ranges like routes/files.ts; `script` answers first, one entry a request. */
function server(file = FILE, script: (Response | Error)[] = []) {
  const asked: string[] = []
  const fetch = async (_url: string, init: RequestInit) => {
    const range = (init.headers as Record<string, string>).Range
    asked.push(range)
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError')
    const next = script.shift()
    if (next instanceof Error) throw next
    if (next) return next
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec(range)!
    const end = Math.min(Number(b), file.length - 1)
    if (Number(a) >= file.length) return new Response(null, { status: 416 })
    return new Response(file.slice(Number(a), end + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${end}/${file.length}` } })
  }
  return { fetch, asked }
}
const waits: number[] = []
const wait = async (ms: number) => void waits.push(ms)

describe('PdfRanges (docs/adr/2801-*)', () => {
  it('starts with the beginning of the file and its size', async () => {
    const s = server()
    const seen: number[] = []
    const r = new PdfRanges('/files/x', (n) => seen.push(n), { fetch: s.fetch, wait })
    const { data, total } = await r.first()
    assert.equal(total, FILE.length)
    assert.deepEqual(data, FILE.slice(0, FIRST_BYTES))
    assert.equal(seen.at(-1), FIRST_BYTES)
    assert.deepEqual(await r.part(100, 300), FILE.slice(100, 300))
    assert.deepEqual(s.asked, [`bytes=0-${FIRST_BYTES - 1}`, 'bytes=100-299'])
  })

  it('a small file, an empty one, and a server without ranges', async () => {
    const small = FILE.slice(0, 900)
    assert.deepEqual(await new PdfRanges('/f', undefined, { fetch: server(small).fetch }).first(), { data: small, total: 900 })
    assert.equal((await new PdfRanges('/f', undefined, { fetch: server(new Uint8Array(0)).fetch }).first()).total, 0)
    const whole = await new PdfRanges('/f', undefined, { fetch: server(FILE, [new Response(FILE, { status: 200 })]).fetch }).first()
    assert.equal(whole.total, FILE.length)
    assert.equal(whole.data.length, FILE.length)
  })

  it('asks again for a part that got no answer, a busy one or half of one', async () => {
    waits.length = 0
    const s = server(FILE, [
      new TypeError('Failed to fetch'),
      new Response(null, { status: 503 }),
      new Response(null, { status: 429 }),
      new Response(FILE.slice(0, 10), { status: 206 }),
    ])
    const got = await new PdfRanges('/f', undefined, { fetch: s.fetch, wait }).part(0, 200)
    assert.deepEqual(got, FILE.slice(0, 200))
    assert.equal(s.asked.length, 5)
    assert.deepEqual(waits, [500, 1000, 2000, 4000])
  })

  it('a PDF with its pages far apart: 183 parts, a few requests at a time', async () => {
    const big = new Uint8Array(183 * 2 * 1000)
    const s = server(big)
    let now = 0
    let most = 0
    const fetch = async (u: string, init: RequestInit) => {
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 1))
      return s.fetch(u, init).finally(() => now--)
    }
    const r = new PdfRanges('/f', undefined, { fetch, wait })
    const got = await Promise.all(Array.from({ length: 183 }, (_, i) => r.part(i * 2000, i * 2000 + 1000)))
    assert.ok(got.every((d) => d?.length === 1000))
    assert.equal(most, MAX_REQUESTS)
    assert.equal(s.asked.length, 183)
  })

  it('neighbouring parts come in one request, each with its own bytes', async () => {
    const s = server()
    const r = new PdfRanges('/f', undefined, { fetch: s.fetch, wait })
    const at = [4, 0, 1, 2, 9, 5, 3]
    const u = RANGE_CHUNK_BYTES
    const got = await Promise.all(at.map((i) => r.part(i * u, (i + 1) * u)))
    at.forEach((i, n) => assert.deepEqual(got[n], FILE.slice(i * u, (i + 1) * u)))
    assert.deepEqual(s.asked, [`bytes=0-${6 * u - 1}`, `bytes=${9 * u}-${10 * u - 1}`])
  })

  it('a file that is read through only to open it comes in large pieces', async () => {
    const u = RANGE_CHUNK_BYTES
    const big = new Uint8Array(320 * u + 5).map((_, i) => (i * 7) % 253)
    const s = server(big)
    const r = new PdfRanges('/f', undefined, { fetch: s.fetch, wait })
    await r.first()
    for (let i = 4; i < 320; i++) assert.deepEqual(await r.part(i * u, (i + 1) * u), big.slice(i * u, (i + 1) * u))
    assert.deepEqual(await r.part(320 * u, 320 * u + 5), big.slice(320 * u))
    assert.ok(s.asked.length < 60, `${s.asked.length} requests`)
    r.opened()
    const n = s.asked.length
    await r.part(2 * u, 3 * u)
    assert.deepEqual(s.asked.slice(n), [`bytes=${2 * u}-${3 * u - 1}`], 'once it is open, only what is looked at')
  })

  it('a file of more than 32 MB is not read twice when its pages lie far apart', async () => {
    const u = RANGE_CHUNK_BYTES
    const s = server(new Uint8Array(60 * 1024 * 1024))
    const r = new PdfRanges('/f', undefined, { fetch: s.fetch, wait })
    await r.first()
    const all = Array.from({ length: 960 - 4 }, (_, i) => i + 4)
    await Promise.all(all.filter((i) => i % 2).map((i) => r.part(i * u, (i + 1) * u)))
    for (const i of all.filter((i) => !(i % 2))) await r.part(i * u, (i + 1) * u)
    assert.ok(r.loaded < 64 * 1024 * 1024, `${Math.round(r.loaded / 2 ** 20)} MB for 60`)
  })

  it('told to wait (429 with Retry-After): the whole document waits that long, once', async () => {
    const busy = () => new Response(null, { status: 429, headers: { 'retry-after': '57' } })
    const s = server(FILE, Array.from({ length: MAX_REQUESTS }, busy))
    let clock = 0
    const told: number[] = []
    let go = () => {}
    const slow = (ms: number) => new Promise<void>((r) => {
      told.push(ms)
      go = () => ((clock += ms), r())
    })
    const r = new PdfRanges('/f', undefined, { fetch: s.fetch, wait: slow, now: () => clock })
    const all = Promise.all(Array.from({ length: 20 }, (_, i) => r.part(i * 2000, i * 2000 + 100)))
    await new Promise((x) => setTimeout(x, 10))
    assert.equal(s.asked.length, MAX_REQUESTS, 'nothing more is asked for meanwhile')
    assert.deepEqual(told, [57_000])
    assert.equal(r.waiting, 57_000)
    go()
    assert.ok((await all).every((d) => d?.length === 100))
    assert.equal(s.asked.length, MAX_REQUESTS + 20)
  })

  it('the first part waits too when told to', async () => {
    waits.length = 0
    const s = server(FILE, [new Response(null, { status: 429, headers: { 'retry-after': '3' } })])
    const r = new PdfRanges('/f', undefined, { fetch: s.fetch, wait })
    assert.equal((await r.first()).total, FILE.length)
    assert.deepEqual(waits, [3000])
    assert.equal((await r.part(0, 9))?.length, 9)
  })

  it('a request that brings nothing is cut off and sent again', async () => {
    const s = server()
    let n = 0
    const fetch = (u: string, init: RequestInit) =>
      n++ ? s.fetch(u, init) : new Promise<Response>((_, no) => init.signal!.addEventListener('abort', () => no(new DOMException('x', 'AbortError'))))
    const r = new PdfRanges('/f', undefined, { fetch, wait, silenceMs: 20 })
    assert.deepEqual(await r.part(0, 50), FILE.slice(0, 50))
    assert.equal(n, 2)
  })

  it('a part that never comes ends the document, for every part that waits', async () => {
    for (const answer of [() => new Response(null, { status: 500 }), () => new Response(null, { status: 429, headers: { 'retry-after': '60' } }), () => new Response(FILE.slice(0, 9), { status: 206 })]) {
      let n = 0
      const r = new PdfRanges('/f', undefined, { fetch: async () => (n++, answer()), wait })
      const all = await Promise.allSettled([r.part(0, 100), r.part(5000, 5100), r.part(9000, 9100)])
      assert.ok(all.every((x) => x.status === 'rejected' && x.reason instanceof PdfResponseError))
      assert.ok(n <= 30, `${n} requests`)
      await assert.rejects(r.part(0, 1), PdfResponseError)
    }
  })

  it('without a connection it keeps waiting, and goes on when the connection is back', async () => {
    let online = false
    let n = 0
    const s = server()
    const fetch = async (u: string, init: RequestInit) => {
      if (++n === 40) online = true
      if (!online) throw new TypeError('Failed to fetch')
      return s.fetch(u, init)
    }
    const r = new PdfRanges('/f', undefined, { fetch, wait, online: () => online })
    assert.equal((await r.part(0, 50))?.length, 50)
  })

  it('stops at a no: the file is gone, or no longer yours', async () => {
    for (const status of [401, 403, 404, 416]) {
      const s = server(FILE, [new Response(null, { status })])
      await assert.rejects(new PdfRanges('/f', undefined, { fetch: s.fetch, wait }).part(0, 200), (e: unknown) => e instanceof PdfResponseError && e.status === status)
      assert.equal(s.asked.length, 1)
    }
    await assert.rejects(new PdfRanges('/f', undefined, { fetch: server(FILE, [new Response(null, { status: 404 })]).fetch }).first(), PdfResponseError)
  })

  it('a closed document asks for nothing more', async () => {
    const s = server(FILE, [new TypeError('x')])
    const r: PdfRanges = new PdfRanges('/f', undefined, { fetch: s.fetch, wait: async (): Promise<void> => r.stop() })
    assert.equal(await r.part(0, 10), null)
    assert.equal(s.asked.length, 1)
  })
})
