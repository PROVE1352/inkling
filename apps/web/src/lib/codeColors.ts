// Asks the worker (codeWorker.ts) for the colors of code, one block after the other, and ends it when a block takes
// too long (docs/adr/2806-*). Used by the editor (codeBlockOptions.ts) and by public pages (publicBody.ts). Where
// there is no worker, code stays in one color: it is never read on the page's own thread.
import { MAX_CODE, type Colors } from './codeTokens'
import type { CodeAnswer, CodeRequest } from './codeWorker'

/** A block may take this long, once its grammar is loaded. */
export const RUN_MS = 1_500
/** Time all the blocks of one page may take, in the worker. */
export const PAGE_MS = 6_000
/** The worker and its grammar may take this long to arrive. */
const LOAD_MS = 20_000
/** A page that was busy hears an answer late: it is looked for once more before the worker is ended. */
const GRACE_MS = 100
/** After a worker that could not be started, none is tried for this long. */
const BROKEN_MS = 30_000
const IDLE_MS = 120_000
const KEPT = 300
const KEPT_CHARS = 3_000_000

export interface WorkerLike {
  postMessage(m: CodeRequest): void
  terminate(): void
  onmessage: ((e: { data: CodeAnswer }) => void) | null
  onerror: ((e: unknown) => void) | null
}

/** What one page has spent; `renew` gives an editor, which stays open, its time back after a while. */
export class Budget {
  private spent = 0
  private since = 0
  constructor(private readonly renewMs = Infinity) {}
  add(ms: number, now: number): void {
    if (now - this.since > this.renewMs) this.spent = 0
    if (!this.spent) this.since = now
    this.spent += ms
  }
  left(now: number): boolean {
    return this.spent < PAGE_MS || now - this.since > this.renewMs
  }
}

export interface Ask {
  budget: Budget
  /** Asked just before the block is sent: false when nobody looks at this text any more. */
  wanted?: () => boolean
  /** The same block after a keystroke: counts towards the budget only when it has to be ended. */
  again?: boolean
}

/** The colors; `slow` for code that had to be given up; null when it was not tried. */
export type Outcome = Colors | 'slow' | null
type Job = { key: string; code: string; lang: string; asks: (Ask & { done: (o: Outcome) => void })[] }
export interface Known {
  code: string
  lang: string
  colors: Colors | 'slow'
}

const create = () => new Worker(new URL('./codeWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike

export class CodeColors {
  private readonly known = new Map<string, Known>()
  private chars = 0
  private queue: Job[] = []
  private job: Job | null = null
  private waiting: (() => void)[] = []
  private worker: WorkerLike | null = null
  private brokenUntil = 0
  private id = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly make: () => WorkerLike = create,
    private readonly runMs = RUN_MS,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The answer for this very text, when there was one in this tab. */
  get(code: string, lang: string): Colors | 'slow' | undefined {
    const key = `${lang}\0${code}`
    const hit = this.known.get(key)
    if (hit) {
      this.known.delete(key) // most recently used last
      this.known.set(key, hit)
    }
    return hit?.colors
  }

  /** What was answered lately, latest first. */
  recent(): Known[] {
    return [...this.known.values()].reverse()
  }

  color(code: string, lang: string, ask: Ask): Promise<Outcome> {
    const hit = this.get(code, lang)
    if (hit) return Promise.resolve(hit)
    if (!code.trim() || code.length > MAX_CODE || this.now() < this.brokenUntil) return Promise.resolve(null)
    return new Promise((done) => {
      const key = `${lang}\0${code}`
      const same = this.job?.key === key ? this.job : this.queue.find((j) => j.key === key)
      if (same) return void same.asks.push({ ...ask, done })
      this.queue.push({ key, code, lang, asks: [{ ...ask, done }] })
      this.next()
    })
  }

  /** Resolves when nothing is waiting for colors (PDF export waits for it). */
  idle(): Promise<void> {
    return this.job ? new Promise((r) => this.waiting.push(r)) : Promise.resolve()
  }

  private next(): void {
    while (!this.job) {
      const job = this.queue.shift()
      if (!job) {
        this.waiting.splice(0).forEach((f) => f())
        this.arm(IDLE_MS, () => this.end())
        ;(this.timer as { unref?: () => void }).unref?.() // Node tests end
        return
      }
      // the time first: `wanted` looks through the document, and there may be thousands of blocks
      const asks = job.asks.filter((a) => a.budget.left(this.now()) && (a.wanted?.() ?? true))
      for (const a of job.asks) if (!asks.includes(a)) a.done(null)
      if (!asks.length) continue
      job.asks = asks
      this.start(job)
    }
  }

  private start(job: Job): void {
    this.job = job
    const id = ++this.id
    let from: number | null = null
    let w: WorkerLike
    try {
      w = this.worker ??= this.make()
    } catch {
      return this.broken()
    }
    w.onmessage = ({ data }) => {
      if (data.id !== id || this.job !== job) return
      if ('started' in data) {
        from = this.now()
        this.arm(this.runMs, () => this.arm(GRACE_MS, () => this.giveUp(job)))
        return
      }
      if ('failed' in data) return this.broken()
      const ms = from === null ? 0 : this.now() - from
      for (const a of job.asks) if (!a.again) a.budget.add(ms, this.now())
      const o = data.colors ?? 'slow'
      this.keep(job, o)
      this.finish(job, o)
    }
    // before the first answer the worker itself did not come up; after it, this block brought it down
    w.onerror = () => (this.job !== job ? this.end() : from === null ? this.broken() : this.giveUp(job))
    this.arm(LOAD_MS, () => this.broken())
    w.postMessage({ id, code: job.code, lang: job.lang })
  }

  /** The block goes on without colors, the others with a new worker. */
  private giveUp(job: Job): void {
    this.end()
    for (const a of job.asks) a.budget.add(this.runMs, this.now())
    this.keep(job, 'slow')
    this.finish(job, 'slow')
  }

  /** No worker here (offline before the first use, an old browser, a policy): code stays as it is. */
  private broken(): void {
    this.end()
    this.brokenUntil = this.now() + BROKEN_MS
    const all = this.job ? [this.job, ...this.queue] : this.queue
    this.job = null
    this.queue = []
    for (const j of all) for (const a of j.asks) a.done(null)
    this.waiting.splice(0).forEach((f) => f())
  }

  private finish(job: Job, o: Outcome): void {
    this.job = null
    for (const a of job.asks) a.done(o)
    this.next()
  }

  private keep({ key, code, lang }: Job, colors: Colors | 'slow'): void {
    this.known.set(key, { code, lang, colors })
    this.chars += code.length
    for (const [k, v] of this.known) {
      if (this.known.size <= KEPT && this.chars <= KEPT_CHARS) break
      this.known.delete(k)
      this.chars -= v.code.length
    }
  }

  private arm(ms: number, then: () => void): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(then, ms)
  }

  private end(): void {
    clearTimeout(this.timer)
    this.worker?.terminate()
    this.worker = null
  }
}

/** One for the tab. */
export const codeColors = new CodeColors()
