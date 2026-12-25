// Which comment threads count as read because they were on the screen (docs/adr/2653-*).
//
// The end of a thread (a mark after its last comment) has to be in sight for DWELL_MS in a tab that is in
// front. Everything read in the meantime goes out as one request, and only threads that have something
// unread are sent at all. The DOM side is components/comments/useSeenThreads.ts.

/** Long enough that scrolling past a thread does not read it. */
export const DWELL_MS = 800
/** The same thread up to the same comment is sent at most this often (a bell item may arrive after the first time). */
const MAX_SENDS = 3

export interface SeenThread {
  threadId: string
  lastCommentId: string
}

interface Env {
  /** Is the tab in front? */
  visible: () => boolean
  send: (threads: SeenThread[]) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (timer: unknown) => void
}

export class SeenThreads {
  private readonly since = new Map<string, number>()
  private readonly sends = new Map<string, number>()
  private unread: ReadonlySet<string> = new Set()
  private last: ReadonlyMap<string, string> = new Map()
  private timer: unknown = null
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly clearTimer: (timer: unknown) => void

  constructor(private readonly env: Env) {
    this.now = env.now ?? (() => Date.now())
    this.setTimer = env.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = env.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  }

  /** The end of a thread came into sight or left it. */
  inSight(threadId: string, yes: boolean): void {
    if (!yes) this.since.delete(threadId)
    else if (!this.since.has(threadId)) this.since.set(threadId, this.now())
    this.plan()
  }

  /** What is unread now, and the last comment drawn of each thread. A new last comment starts its time anew. */
  update(unread: ReadonlySet<string>, last: ReadonlyMap<string, string>): void {
    for (const id of this.since.keys()) if (last.get(id) !== this.last.get(id)) this.since.set(id, this.now())
    this.unread = unread
    this.last = last
    this.plan()
  }

  /** The tab went to the back or came to the front: time in the back does not count. */
  visibilityChanged(): void {
    for (const id of this.since.keys()) this.since.set(id, this.now())
    this.plan()
  }

  stop(): void {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    this.since.clear()
  }

  private waiting(): SeenThread[] {
    const out: SeenThread[] = []
    for (const threadId of this.since.keys()) {
      const lastCommentId = this.last.get(threadId)
      if (!lastCommentId || !this.unread.has(threadId)) continue
      if ((this.sends.get(`${threadId}:${lastCommentId}`) ?? 0) < MAX_SENDS) out.push({ threadId, lastCommentId })
    }
    return out
  }

  private plan(): void {
    if (this.timer !== null) this.clearTimer(this.timer)
    this.timer = null
    if (!this.env.visible()) return
    const waiting = this.waiting()
    if (waiting.length === 0) return
    // the last one to come into sight decides, so that a screenful is one request
    const latest = Math.max(...waiting.map((w) => this.since.get(w.threadId)!))
    this.timer = this.setTimer(() => {
      this.timer = null
      this.flush()
    }, Math.max(0, latest + DWELL_MS - this.now()))
  }

  private flush(): void {
    if (!this.env.visible()) return
    const ready = this.waiting().filter((w) => this.now() - this.since.get(w.threadId)! >= DWELL_MS)
    if (ready.length === 0) return
    for (const w of ready) {
      const key = `${w.threadId}:${w.lastCommentId}`
      this.sends.set(key, (this.sends.get(key) ?? 0) + 1)
    }
    // until the answer changes `unread`, these are done
    this.unread = new Set([...this.unread].filter((id) => !ready.some((w) => w.threadId === id)))
    this.env.send(ready)
  }
}
