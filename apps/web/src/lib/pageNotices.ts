// Stateless notices a collab document receives, for code that does not own its provider
// (docs/adr/2557-*). openCollab (collabSocket.ts) hands a provider's stateless payloads here (when its
// opener passed an `onStateless`), keyed by document name, after that handler; anyone may listen by name
// without touching the editor that opened the provider. No DOM: tested in plain node.

type Listener = (payload: string) => void

const listeners = new Map<string, Set<Listener>>()

/** Listen to the stateless payloads of document `name`. Returns the unsubscribe. */
export function onPageNotice(name: string, fn: Listener): () => void {
  let set = listeners.get(name)
  if (!set) listeners.set(name, (set = new Set()))
  set.add(fn)
  return () => {
    set.delete(fn)
    if (!set.size && listeners.get(name) === set) listeners.delete(name)
  }
}

/** The names that begin with `prefix` and somebody listens to. */
export const noticeNames = (prefix: string): string[] => [...listeners.keys()].filter((n) => n.startsWith(prefix))

/** Called by openCollab for each stateless payload of `name`. A listener that throws is skipped. */
export function emitPageNotice(name: string, payload: string): void {
  const set = listeners.get(name)
  if (!set) return
  for (const fn of [...set]) {
    try {
      fn(payload)
    } catch {
      // a broken listener must not stop the others (or the provider)
    }
  }
}

/** The notice's kind (`t`), or null for anything else (malformed or not an object). */
export function noticeKind(payload: string): string | null {
  try {
    const msg: unknown = JSON.parse(payload)
    return msg && typeof msg === 'object' && typeof (msg as { t?: unknown }).t === 'string' ? (msg as { t: string }).t : null
  } catch {
    return null
  }
}

type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (h: unknown) => void }
const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) }

/**
 * Runs `refresh(name, payload of the last one)` once, `delayMs` after the last notice of kind `kind` on that document
 * (trailing), however many arrive and however many callers watch the same name: one shared watch
 * per name, reference counted. Returns the unwatch. `atOnce`: the first notice refreshes in that instant, and those that
 * follow within `delayMs` do once more at its end.
 */
export function createNoticeRefresher(kind: string, refresh: (name: string, payload: string) => void, delayMs: number, timers: Timers = realTimers, atOnce = false) {
  const watches = new Map<string, { refs: number; off: () => void; timer: unknown }>()
  return function watch(name: string): () => void {
    let w = watches.get(name)
    if (!w) {
      const entry = { refs: 0, timer: null as unknown, more: null as string | null, off: () => {} }
      entry.off = onPageNotice(name, (payload) => {
        if (noticeKind(payload) !== kind) return
        if (atOnce) {
          if (entry.timer !== null) return void (entry.more = payload)
          entry.more = null
          entry.timer = timers.set(() => {
            entry.timer = null
            if (entry.more !== null) refresh(name, entry.more)
          }, delayMs)
          return refresh(name, payload)
        }
        if (entry.timer !== null) timers.clear(entry.timer)
        entry.timer = timers.set(() => {
          entry.timer = null
          refresh(name, payload)
        }, delayMs)
      })
      watches.set(name, (w = entry))
    }
    w.refs++
    let done = false
    const mine = w
    return () => {
      if (done) return
      done = true
      if (--mine.refs > 0) return
      mine.off()
      if (mine.timer !== null) timers.clear(mine.timer)
      if (watches.get(name) === mine) watches.delete(name)
    }
  }
}
