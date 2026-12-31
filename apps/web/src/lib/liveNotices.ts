import { useSyncExternalStore } from 'react'
import { hashKey } from '@tanstack/react-query'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { createNoticeRefresher, emitPageNotice, noticeNames } from './pageNotices'

// Asking for changes only when the server says there are some (docs/adr/3125-*, 3127-*).
//
// A server that watches for changes tells every connection so: {t:'live', k:[kinds]} on a page's document or on the
// inbox. While that holds, a query of such a kind is asked again when a notice of the kind arrives, and by the clock only
// every SAFETY_MS, for a notice that got lost. Without it (an older server, no connection, a server that cannot promise
// it) every query keeps the interval it always had.
//
// What was written between a query's last answer and the moment the watch began is in no notice. So a query stays on its
// own interval until it was answered once well after that moment, and a connection that comes back asks for everything at once.

/** How often a query is asked again although nothing was announced. */
export const SAFETY_MS = 3 * 60_000
/** Notices closer than this become one question (for the kinds of AT_ONCE: the first, and one for all that followed). */
export const NOTICE_DELAY_MS = 200
/** Everyone on a page hears the same notice: they do not all ask in the same instant. */
const SPREAD_MS = 300
/** Somebody said something: asked for in the instant it is heard. */
const AT_ONCE = ['comments', 'notifications']
/** After a restart of the server all tabs come back together. */
const BACK_SPREAD_MS = 1_500
/** An answer this soon after the watch began may have been read before it. */
const IN_FLIGHT_MS = 5_000

/** The inbox channel of the person in this tab, whoever it is. */
export const INBOX = 'inbox'
/** The list of pages of a workspace, announced on the inbox. */
export const pagesOf = (wsId: string) => `pages:${wsId}`
/** An open database, announced on the inbox (docs/adr/3183-*). */
export const rowsOf = (id: string) => `rows:${id}`
/** What is announced on the inbox by an id of its own: one name for each. */
const NAMED: Record<string, (id: string) => string> = { pages: pagesOf, rows: rowsOf }

type Watch = { kinds: Set<string>; since: number }
// name → connections that are watched. The same page can be open in two panes, each with a connection.
const watched = new Map<string, Map<object, Watch>>()
const listeners = new Set<() => void>()
const changed = () => {
  for (const fn of [...listeners]) fn()
}

/** Since when changes of `kind` on `name` are announced without a gap, or null. */
export function liveSince(name: string, kind: string): number | null {
  let since: number | null = null
  for (const w of watched.get(name)?.values() ?? []) if (w.kinds.has(kind) && (since === null || w.since < since)) since = w.since
  return since
}

/** One connection of a document or the inbox: hand it every stateless payload, and say when the line is down. */
export function watchConnection(name: string): { payload: (payload: string) => void; down: () => void } {
  const me = {}
  /** What it was told before the line dropped. */
  let had: Set<string> | null = null
  const drop = () => {
    const of = watched.get(name)
    const w = of?.get(me)
    if (!of || !w) return
    had = w.kinds
    of.delete(me)
    if (!of.size) watched.delete(name)
    changed()
  }
  return {
    down: drop,
    payload(text) {
      let msg: { t?: unknown; k?: unknown; ws?: unknown; db?: unknown }
      try {
        msg = JSON.parse(text)
      } catch {
        return
      }
      const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      if (msg?.t === 'live') {
        const kinds = strings(msg.k)
        drop()
        if (!kinds.length) return
        let of = watched.get(name)
        if (!of) watched.set(name, (of = new Map()))
        of.set(me, { kinds: new Set(kinds), since: Date.now() })
        changed()
        // back after a gap: ask for all of it once
        if (had) window.setTimeout(() => kinds.forEach((k) => announce(name, k)), Math.random() * BACK_SPREAD_MS)
        had = null
      } else if (msg?.t === 'changed') {
        for (const k of strings(msg.k)) announce(name, k, strings(k === 'rows' ? msg.db : msg.ws))
      }
    },
  }
}

/** Passes a notice to whoever listens; the list of pages has a name for each workspace, and a database its own (`ids`: only these). */
export function announce(name: string, kind: string, ids?: string[]): void {
  const named = NAMED[kind]
  const names = named ? (ids ? ids.map(named) : noticeNames(named(''))) : [name]
  for (const n of names) emitPageNotice(n, JSON.stringify({ t: kind }))
}

/**
 * The pause until a query asks by itself: `usual`, or SAFETY_MS while its changes are announced and it has been answered since that
 * began. An answer that failed after a notice is asked for again as usual. `expires`: when what it shows runs out by itself.
 */
export function pollEvery<T>(usual: number, since: number | null, expires?: (data: T) => number | null) {
  return (q: { state: { data?: T; dataUpdatedAt: number; isInvalidated: boolean; status: string } }): number => {
    const s = q.state
    if (since === null || s.dataUpdatedAt <= since + IN_FLIGHT_MS || s.isInvalidated || s.status === 'error') return usual
    const end = s.data !== undefined ? expires?.(s.data) : null
    return end ? Math.min(SAFETY_MS, Math.max(usual, end - Date.now() + 1_000)) : SAFETY_MS
  }
}

/** Queries whose notice arrived while the tab was hidden. */
const held = new WeakMap<QueryClient, Map<string, QueryKey>>()

/** Asks again for what is on the screen; a hidden tab does it when it is looked at. */
export function refresh(qc: QueryClient, key: QueryKey, hidden = document.visibilityState === 'hidden'): void {
  if (!hidden) {
    // An answer on its way may be from before the change, and is shown all the same: it is not thrown away for the next one.
    const onItsWay = qc.isFetching({ queryKey: key, type: 'active' }) > 0
    const first = onItsWay ? qc.invalidateQueries({ queryKey: key }, { cancelRefetch: false }) : Promise.resolve()
    return void first.then(() => qc.invalidateQueries({ queryKey: key }))
  }
  void qc.invalidateQueries({ queryKey: key, refetchType: 'none' })
  let keys = held.get(qc)
  if (!keys) {
    const mine = (keys = new Map<string, QueryKey>())
    held.set(qc, mine)
    const look = () => {
      if (document.visibilityState === 'hidden') return
      document.removeEventListener('visibilitychange', look)
      held.delete(qc)
      // a query the focus already asked for is on its way: not twice
      for (const k of mine.values()) void qc.invalidateQueries({ queryKey: k }, { cancelRefetch: false })
    }
    document.addEventListener('visibilitychange', look)
  }
  keys.set(hashKey(key), key)
}

type Watcher = { refs: number; watch: (name: string) => () => void }
const watchers = new WeakMap<QueryClient, Map<string, Watcher>>()

/**
 * Listens for `kind` on `name` while a component is there. However many do, a notice is one question, `ask` of the first of them:
 * all callers with one kind and name ask for the same.
 */
export function watchNotices(qc: QueryClient, name: string, kind: string, ask: () => void): () => void {
  let of = watchers.get(qc)
  if (!of) watchers.set(qc, (of = new Map()))
  const all = of
  const key = `${kind} ${name}`
  let w = all.get(key)
  if (!w) {
    const atOnce = AT_ONCE.includes(kind)
    const later = () => void setTimeout(ask, Math.random() * SPREAD_MS)
    all.set(key, (w = { refs: 0, watch: createNoticeRefresher(kind, atOnce ? ask : later, NOTICE_DELAY_MS, undefined, atOnce) }))
  }
  const mine = w
  mine.refs++
  const off = mine.watch(name)
  let done = false
  return () => {
    if (done) return
    done = true
    off()
    if (--mine.refs === 0) all.delete(key)
  }
}

/** `liveSince` for a component. `name` undefined: null. */
export function useLiveSince(name: string | undefined, kind: string): number | null {
  return useSyncExternalStore(
    subscribe,
    () => (name ? liveSince(name, kind) : null),
    () => null,
  )
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => void listeners.delete(fn)
}
