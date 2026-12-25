// The bytes of a previewed PDF, asked for in parts (docs/adr/2801-*). pdf.js decides which parts it needs;
// this fetches them. It is not left to pdf.js because a part whose request failed once stays "on its way"
// there for good: after a moment without a connection the page would stay blank. Here:
// - at most MAX_REQUESTS at a time, and neighbouring parts in one request: a PDF whose page objects lie far
//   apart makes pdf.js ask for close to 200 parts in one go;
// - a file that takes many parts only to open is read in pieces of 1 MB from then on: such a file can make
//   pdf.js go through all of it, one part after the other;
// - a part that got no answer is asked for again; while it waits, the whole document waits, for as long as
//   the server said (Retry-After) when it said so. A request without a byte for SILENCE_MS is cut off;
// - an answer that says no (the file is gone, or no longer yours), or a part that does not come within
//   GIVE_UP_MS, ends the document: the preview says so and offers to try again.
// No DOM, no pdf.js: tested in Node.

/**
 * pdf.js's unit. Small on purpose: opening a file reads a few hundred bytes for each page of a flat page tree,
 * and what is large (a scanned page) is asked for in one request of many units anyway.
 */
export const RANGE_CHUNK_BYTES = 64 * 1024
/** The first request: the start of the file, and all of a small one. */
export const FIRST_BYTES = 4 * RANGE_CHUNK_BYTES

/** Fewer than the six connections a browser keeps to one HTTP/1.1 server: the app needs some too. */
export const MAX_REQUESTS = 4
/** Neighbouring parts are put together up to this size. */
const MAX_JOINED = 1024 * 1024
/** Opening a document that asked for more parts than this reads the rest in whole pieces of MAX_JOINED… */
export const MANY_PARTS = 32
/** …and keeps this many until it is open: pdf.js comes back for what lies between the parts it had. */
const KEPT_PIECES = 128
/** A request that brings nothing for this long is cut off and sent again. */
export const SILENCE_MS = 15_000
/** Time a part may lose to requests that brought nothing and the pauses after them. */
export const GIVE_UP_MS = 60_000
/** Times in a row that a part may be told to wait, and the longest wait that is worth it. */
const MAX_WAITS = 3
const LONGEST_WAIT_MS = 90_000

/** A request that was answered with something else than the bytes; status 0 when there was no answer. */
export class PdfResponseError extends Error {
  // as pdf.js names its own (pdfDocument.ts errorKind)
  override name = 'ResponseException'
  constructor(readonly status: number) {
    super(status ? `The file answered ${status}` : 'The file did not answer')
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>
type Deps = {
  fetch?: Fetch
  wait?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
  online?: () => boolean
  silenceMs?: number
}

const RETRY_MS = [500, 1_000, 2_000, 4_000, 8_000, 15_000]

/** Until `ms` have passed, the connection is back, or the document is closed. */
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      globalThis.removeEventListener?.('online', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done)
    globalThis.addEventListener?.('online', done)
  })

/** Another try may work: the server is busy, restarting, or asked for patience. */
const transient = (status: number) => status === 408 || status === 429 || status >= 500

/** How long a 429 or 503 asks to wait, in ms; null when it does not say. */
function toldToWait(res: Response): number | null {
  const s = res.status === 429 || res.status === 503 ? res.headers.get('retry-after') : null
  return s && /^\d{1,6}$/.test(s.trim()) ? Math.max(1, Number(s)) * 1000 : null
}

interface Part {
  begin: number
  end: number
  tries: number
  lostMs: number
  waits: number
  resolve: (data: Uint8Array | null) => void
  reject: (e: unknown) => void
}

/** What a request came to: the bytes, a refusal for good, or a reason to try again. */
type Answer = { data: Uint8Array } | { no: PdfResponseError } | { again: number; told: number | null }

export class PdfRanges {
  private readonly stopped = new AbortController()
  private readonly fetch: Fetch
  private readonly wait: NonNullable<Deps['wait']>
  private readonly now: () => number
  private readonly online: () => boolean
  private readonly silenceMs: number
  private queue: Part[] = []
  private active = 0
  /** Nothing is asked for before this time. */
  private until = 0
  /** Size of the file, once known. */
  private total = 0
  private opening = true
  private asked = 0
  private pieces: { begin: number; data: Uint8Array }[] = []
  /** Set once the document is over: every part ends with it. */
  private over: PdfResponseError | null = null
  /** Bytes received so far, over all requests. */
  loaded = 0

  constructor(
    private readonly url: string,
    private readonly onBytes: (loaded: number) => void = () => {},
    deps: Deps = {},
  ) {
    this.fetch = deps.fetch ?? ((u, init) => fetch(u, init))
    this.wait = deps.wait ?? wait
    this.now = deps.now ?? (() => Date.now())
    this.online = deps.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false)
    this.silenceMs = deps.silenceMs ?? SILENCE_MS
  }

  /** How long the document still waits because the server asked for it, in ms. */
  get waiting(): number {
    return Math.max(0, this.until - this.now())
  }

  /**
   * The start of the file and its size. `data` is the whole file when it is small, or when the server (or a
   * proxy before it) does not answer parts. Waits when told to; any other failure is the caller's, whose
   * reader sees a message and a button.
   */
  async first(): Promise<{ data: Uint8Array; total: number }> {
    for (let n = 0; ; n++) {
      const asked = await this.send<{ data: Uint8Array; total: number } | { no: PdfResponseError; told: number | null }>(0, FIRST_BYTES, async (res, heard) => {
        if (res.status === 416) return { data: new Uint8Array(0), total: 0 } // an empty file has no first part
        if (res.status !== 206 && res.status !== 200) return { no: new PdfResponseError(res.status), told: toldToWait(res) }
        const data = await this.read(res, heard)
        if (res.status === 200) return { data, total: data.length }
        const total = Number(/^bytes 0-\d+\/(\d+)$/.exec(res.headers.get('content-range') ?? '')?.[1] ?? NaN)
        return total >= data.length ? { data, total } : { no: new PdfResponseError(res.status), told: null }
      })
      if (!('no' in asked)) {
        this.total = asked.total
        return asked
      }
      if (asked.told === null || asked.told > LONGEST_WAIT_MS || n >= MAX_WAITS || this.stopped.signal.aborted) throw asked.no
      this.until = this.now() + asked.told
      await this.wait(asked.told, this.stopped.signal)
      this.until = 0
    }
  }

  /** The bytes from `begin` up to `end` (not included), or null once the document was closed. */
  part(begin: number, end: number): Promise<Uint8Array | null> {
    if (this.over) return Promise.reject(this.over)
    if (this.stopped.signal.aborted) return Promise.resolve(null)
    const kept = this.pieces.find((p) => p.begin <= begin && end <= p.begin + p.data.length)
    if (kept) return Promise.resolve(kept.data.slice(begin - kept.begin, end - kept.begin))
    this.asked++
    return new Promise((resolve, reject) => {
      this.queue.push({ begin, end, tries: 0, lostMs: 0, waits: 0, resolve, reject })
      // after the caller: pdf.js asks for its parts one by one in the same moment
      queueMicrotask(() => this.pump())
    })
  }

  /** The document is open: from now on only the parts of the pages looked at. */
  opened(): void {
    this.opening = false
    this.pieces = []
  }

  stop(): void {
    this.stopped.abort()
    this.pieces = []
    for (const p of this.queue.splice(0)) p.resolve(null)
  }

  private pump(): void {
    while (this.active < MAX_REQUESTS && this.queue.length && !this.waiting && !this.over && !this.stopped.signal.aborted) {
      void this.run(...this.take())
    }
  }

  /** The next part, with the waiting ones that lie right before or after it. */
  private take(): [parts: Part[], begin: number, end: number] {
    const parts = [this.queue.shift()!]
    let { begin, end } = parts[0]
    if (this.opening && this.asked > MANY_PARTS && this.total && !parts[0].tries) {
      begin = Math.floor(begin / MAX_JOINED) * MAX_JOINED
      end = Math.min(this.total, Math.ceil(end / MAX_JOINED) * MAX_JOINED)
      const inside = (p: Part) => !p.tries && begin <= p.begin && p.end <= end
      parts.push(...this.queue.filter(inside))
      this.queue = this.queue.filter((p) => !inside(p))
      return [parts, begin, end]
    }
    // one that failed goes alone: it must not take others down with it
    while (!parts[0].tries) {
      const i = this.queue.findIndex((p) => !p.tries && (p.begin === end || p.end === begin) && end - begin + p.end - p.begin <= MAX_JOINED)
      if (i < 0) break
      const [p] = this.queue.splice(i, 1)
      if (p.begin === end) {
        end = p.end
        parts.push(p)
      } else {
        begin = p.begin
        parts.unshift(p)
      }
    }
    return [parts, begin, end]
  }

  private async run(parts: Part[], begin: number, end: number): Promise<void> {
    this.active++
    const from = this.now()
    const a = await this.ask(begin, end)
    this.active--
    if (this.stopped.signal.aborted) return parts.forEach((p) => p.resolve(null))
    if (this.over) return parts.forEach((p) => p.reject(this.over))
    if ('data' in a) {
      if (this.opening && this.asked > MANY_PARTS) this.pieces = [...this.pieces.slice(1 - KEPT_PIECES), { begin, data: a.data }]
      const late = (p: Part) => begin <= p.begin && p.end <= end // asked for while this one was on its way
      parts.push(...this.queue.filter(late))
      this.queue = this.queue.filter((p) => !late(p))
      const whole = parts.length === 1 && parts[0].begin === begin && parts[0].end === end && !this.pieces.length
      for (const p of parts) p.resolve(whole ? a.data : a.data.slice(p.begin - begin, p.end - begin))
      return this.pump()
    }
    if ('no' in a) return this.end(a.no, parts)
    const told = a.told
    const offline = told === null && !this.online() // not a try: it cannot work, and will when the connection is back
    const ms = told ?? RETRY_MS[Math.min(parts[0].tries, RETRY_MS.length - 1)]
    for (const p of parts) {
      if (told !== null) p.waits++
      else if (!offline) {
        p.tries++
        p.lostMs += this.now() - from + ms
      }
    }
    const { lostMs, waits } = parts[0]
    if (lostMs > GIVE_UP_MS || waits > MAX_WAITS || (told !== null && told > LONGEST_WAIT_MS)) return this.end(new PdfResponseError(a.again), parts)
    this.queue.unshift(...parts)
    const until = this.now() + ms
    if (until <= this.until) return // the document waits longer already
    this.until = until
    await this.wait(ms, this.stopped.signal)
    if (this.until !== until) return // told to wait longer meanwhile
    this.until = 0
    this.pump()
  }

  /** The document is over: whoever waits for a part hears it. */
  private end(e: PdfResponseError, parts: Part[]): void {
    this.over = e
    for (const p of [...parts, ...this.queue.splice(0)]) p.reject(e)
  }

  private async ask(begin: number, end: number): Promise<Answer> {
    return this.send<Answer>(begin, end, async (res, heard) => {
      if (res.status !== 206) return transient(res.status) ? { again: res.status, told: toldToWait(res) } : { no: new PdfResponseError(res.status) }
      const data = await this.read(res, heard)
      return data.length === end - begin ? { data } : { again: 0, told: null } // cut off on the way
    }).catch((): Answer => ({ again: 0, told: null }))
  }

  /** One request, cut off when it brings nothing for a while. */
  private async send<T>(begin: number, end: number, use: (res: Response, heard: () => void) => Promise<T>): Promise<T> {
    const cut = new AbortController()
    const abort = () => cut.abort()
    this.stopped.signal.addEventListener('abort', abort)
    let timer = setTimeout(abort, this.silenceMs)
    const heard = () => {
      clearTimeout(timer)
      timer = setTimeout(abort, this.silenceMs)
    }
    try {
      if (this.stopped.signal.aborted) throw new PdfResponseError(0)
      const res = await this.fetch(this.url, {
        credentials: 'same-origin',
        headers: { Range: `bytes=${begin}-${end - 1}` },
        signal: cut.signal,
      })
      heard()
      const out = await use(res, heard)
      if (!res.bodyUsed) void res.body?.cancel().catch(() => {})
      return out
    } finally {
      clearTimeout(timer)
      this.stopped.signal.removeEventListener('abort', abort)
    }
  }
  private async read(res: Response, heard: () => void): Promise<Uint8Array> {
    const reader = res.body?.getReader()
    if (!reader) return new Uint8Array(await res.arrayBuffer())
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      heard()
      chunks.push(value)
      size += value.length
      this.loaded += value.length
      this.onBytes(this.loaded)
    }
    const all = new Uint8Array(size)
    let at = 0
    for (const c of chunks) {
      all.set(c, at)
      at += c.length
    }
    return all
  }
}
