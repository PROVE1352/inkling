// Pen strokes the server has not answered for, kept on this device (docs/adr/3112-*).
//
// The ink of a page is one list that a save replaces as a whole. What is kept is therefore not the list but what this layer
// did to it: strokes added, strokes erased. After a crash, a reload or a closed tab they are put on top of the list the
// server has by then, so what others drew or erased since stays as they left it.
//
// Each open layer has a record of its own among the store's snapshots (gone with a sign-out like all of them, docs/adr/2203-*),
// written shortly after a stroke and deleted when the server has answered for it. A record whose tab is gone is sent by the
// next one that starts.
import type { InkDTO, InkStroke } from '@inkling/shared'
import type { InkBase } from '../inkSync'
import { keepingStore, offlineUser, onAdopt } from './runtime'
import { KEEP_UNSENT_MS } from './store'

export type KeptInk = {
  pageId: string
  added: InkStroke[]
  /** ids of strokes erased here */
  gone: string[]
  /**
   * For saves that got no answer: stroke id → the first save that carried it as it is now, positive where it was on the list,
   * negative where it was erased from it. A stroke erased and taken back has the number of the last change that went out.
   */
  tried: Record<string, number>
  /** strokes drawn here → the save they first went out with, 0 for none yet. If the page has one, that save was done. */
  born: Record<string, number>
  at: number
}

const PREFIX = 'ink:'
/** Strokes closer together than this are written once. */
const WRITE_MS = 100
const RETRY_MS = [3_000, 6_000, 12_000, 30_000, 60_000]
/** Where the browser cannot say which tabs are open (no Web Locks without https), a record this old is nobody's. */
const NOBODYS_MS = 15_000

type Changes = { added: InkStroke[]; gone: string[] }

/** What was done here to the list `base` describes. */
export function inkChanges(strokes: InkStroke[], base: InkBase | undefined): Changes {
  if (!base) return { added: strokes, gone: [] } // drawn before the page's ink had loaded
  const here = new Set(strokes.map((s) => s.id))
  return {
    added: strokes.filter((s) => !base.ids.has(s.id) || base.unsure?.has(s.id)),
    gone: [...new Set([...base.ids, ...(base.unsure ?? [])])].filter((id) => !here.has(id)),
  }
}

/**
 * The changes of a record on the list the server has now; null when there is nothing to save. A save replaces the whole list,
 * so if one stroke of it is there the save was done, and whatever else went with it and is not as we left it was
 * changed by somebody since: that stands.
 */
export function replayInk(server: InkStroke[], kept: Pick<KeptInk, 'added' | 'gone' | 'tried' | 'born'>): InkStroke[] | null {
  const there = new Set(server.map((s) => s.id))
  const done = Object.entries(kept.born).reduce((max, [id, no]) => (there.has(id) ? Math.max(max, no) : max), 0)
  /** the page has not had this change: `sign` 1 for a stroke that is wanted, -1 for one that is not */
  const open = (id: string, sign: 1 | -1) => {
    const no = (kept.tried[id] ?? 0) * sign
    return no <= 0 || no > done
  }
  const gone = new Set(kept.gone.filter((id) => open(id, -1)))
  const rest = server.filter((s) => !gone.has(s.id))
  const added = kept.added.filter((s) => !there.has(s.id) && open(s.id, 1))
  return added.length || rest.length < server.length ? [...rest, ...added] : null
}

/** The marks after save `no` goes out with these changes. */
function sentWith(no: number, { added, gone }: Changes, { tried, born }: Pick<KeptInk, 'tried' | 'born'>): Pick<KeptInk, 'tried' | 'born'> {
  const next = { tried: { ...tried }, born: { ...born } }
  for (const { id } of added) {
    if (!(tried[id] > 0)) next.tried[id] = no
    if (born[id] === 0) next.born[id] = no
  }
  for (const id of gone) if (!(tried[id] < 0)) next.tried[id] = -no
  return next
}

const session = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
const lockName = (s: string) => `inkling-ink:${s}`
let holding = false
/** A lock for as long as this tab lives: other tabs leave its records alone. */
function holdLock(): void {
  if (holding) return
  holding = true
  void globalThis.navigator?.locks?.request(lockName(session), () => new Promise<never>(() => {})).catch(() => {})
}
async function openSessions(): Promise<Set<string> | null> {
  try {
    const q = await navigator.locks.query()
    return new Set((q.held ?? []).map((l) => l.name ?? ''))
  } catch {
    return null
  }
}

/** What a layer has in hand: its strokes and the version they are based on. */
type Hand = { strokes: InkStroke[]; base: InkBase | undefined }

export type InkJournal = {
  /** something changed: writes what is in hand a moment later */
  keep: (hand: () => Hand) => void
  /** a save of this goes out; returns what to call when it is certain that it was not done */
  trying: (hand: Hand) => () => void
  /** the version in hand is what the server has now: no save from before can still be done or in doubt */
  settled: () => void
  /** the server has everything */
  drop: () => void
  /** writes now (the tab is going) */
  flush: () => void
}

let layers = 0
const waiting = new Set<InkJournal>()

export function openInkJournal(user: string | undefined, pageId: string): InkJournal {
  const key = `${PREFIX}${pageId}:${session}:${++layers}`
  let marks: Pick<KeptInk, 'tried' | 'born'> = { tried: {}, born: {} }
  /** strokes the server had in a version this layer was based on: finding one there says nothing about a save */
  const known = new Set<string>()
  let saves = 0
  let next: (() => Hand) | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let written = false
  let chain: Promise<void> = Promise.resolve()
  // without a store (turned off, blocked, full, somebody else signed in) nothing is kept, and nothing is said
  const run = (fn: (store: NonNullable<Awaited<ReturnType<typeof keepingStore>>>, user: string) => Promise<void>) => {
    chain = chain
      .then(async () => {
        const store = user ? await keepingStore(user) : null
        if (store) await fn(store, user!)
      })
      .catch(() => {})
  }
  const changesOf = ({ strokes, base }: Hand): Changes => {
    for (const id of base?.ids ?? []) known.add(id)
    // a save may be on its way or done without an answer: what it carried is in doubt, whatever the base says
    const c = inkChanges(strokes, base && { ...base, unsure: new Set([...(base.unsure ?? []), ...Object.keys(marks.tried)]) })
    for (const { id } of c.added) if (!known.has(id)) marks.born[id] ??= 0
    return c
  }
  const write = () => {
    clearTimeout(timer)
    timer = undefined
    const hand = next?.()
    next = null
    waiting.delete(journal)
    if (!hand) return
    const changes = changesOf(hand)
    if (!changes.added.length && !changes.gone.length) return remove()
    written = true
    holdLock()
    const value: KeptInk = { pageId, ...changes, tried: { ...marks.tried }, born: { ...marks.born }, at: Date.now() }
    run((store, u) => store.putSnapshot(u, key, value))
  }
  const remove = () => {
    if (!written) return
    written = false
    run((store, u) => store.deleteSnapshot(u, key))
  }
  const journal: InkJournal = {
    keep(hand) {
      next = hand
      waiting.add(journal)
      timer ??= setTimeout(write, WRITE_MS)
    },
    trying(hand) {
      const before = marks
      const no = ++saves
      marks = sentWith(no, changesOf(hand), before)
      next = () => hand
      write()
      return () => {
        const undo = (now: Record<string, number>, was: Record<string, number>) =>
          Object.fromEntries(Object.entries(now).flatMap(([id, x]) => (Math.abs(x) !== no ? [[id, x]] : was[id] === undefined ? [] : [[id, was[id]]])))
        marks = { tried: undo(marks.tried, before.tried), born: undo(marks.born, before.born) }
      }
    },
    settled() {
      marks = { tried: {}, born: {} }
    },
    drop() {
      clearTimeout(timer)
      timer = undefined
      next = null
      waiting.delete(journal)
      journal.settled()
      remove()
    },
    flush: write,
  }
  return journal
}

/** How api.ts reaches the server. Errors carry `status` and `code`; one without a status got no answer. */
export type InkServer = {
  get: (pageId: string) => Promise<InkDTO>
  put: (pageId: string, strokes: InkStroke[], expectedUpdatedAt: string | null) => Promise<unknown>
}
type Refusal = { status?: number; code?: string; details?: { ink?: InkDTO } }

let server: InkServer | null = null
const sentListeners = new Set<(pageId: string) => void>()
/** A record was put into its page: what shows that page's ink reads it again. */
export function onKeptInkSent(fn: (pageId: string) => void): () => void {
  sentListeners.add(fn)
  return () => {
    sentListeners.delete(fn)
  }
}

export function connectInk(s: InkServer | null): void {
  server = s
}
onAdopt(() => void sendKeptInk())
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void sendKeptInk())
  window.addEventListener('pagehide', () => {
    for (const j of [...waiting]) j.flush()
  })
}

/** 'done': the record can go. 'kept': the server says no for now, ask again at the next start. Throws without an answer. */
async function sendOne(s: InkServer, kept: KeptInk, note: (k: KeptInk) => Promise<void>): Promise<'done' | 'kept'> {
  let ink: InkDTO
  try {
    ink = await s.get(kept.pageId)
  } catch (err) {
    const { status, code } = err as Refusal
    // deleted, or not theirs to see any more: the copy goes too (docs/adr/2203-*)
    if (status === 404 || (status === 403 && code === 'FORBIDDEN')) return 'done'
    throw err
  }
  for (let i = 0; i < 5; i++) {
    const strokes = replayInk(ink.strokes, kept)
    if (!strokes) return 'done'
    // this save may be done without an answer as well
    const no = Object.values(kept.tried).reduce((max, x) => Math.max(max, Math.abs(x)), 0) + 1
    await note({ ...kept, ...sentWith(no, kept, kept) })
    try {
      await s.put(kept.pageId, strokes, ink.updatedAt)
      for (const l of sentListeners) l(kept.pageId)
      return 'done'
    } catch (err) {
      const { status, details } = err as Refusal
      if (status === 412 && details?.ink) ink = details.ink
      else if (status && status >= 400 && status < 500 && status !== 429 && status !== 401) {
        await note(kept)
        return 'kept'
      } else throw err
    }
  }
  await note(kept)
  throw new Error('somebody else is drawing')
}

/** records the server said no to since this tab started */
const refused = new Set<string>()
let running: Promise<void> | null = null
let retry: ReturnType<typeof setTimeout> | undefined
let tries = 0

/** Sends the records of tabs that are gone. */
export function sendKeptInk(): Promise<void> {
  running ??= round().finally(() => {
    running = null
  })
  return running
}

async function round(): Promise<void> {
  clearTimeout(retry)
  const user = offlineUser()
  const store = user && server ? await keepingStore(user) : null
  if (!user || !store || !server) return
  let again = 0
  try {
    const rows = await store.listSnapshots<KeptInk>(user, PREFIX)
    if (!rows.length) return
    const open = await openSessions()
    for (const { key, value } of rows) {
      const of = key.split(':')[2]
      if (of === session || open?.has(lockName(of)) || refused.has(key)) continue
      const age = Date.now() - value.at
      if (!open && age < NOBODYS_MS) {
        again = NOBODYS_MS
        continue
      }
      if (age <= KEEP_UNSENT_MS && (await sendOne(server, value, (k) => store.putSnapshot(user, key, k))) === 'kept') refused.add(key)
      else await store.deleteSnapshot(user, key)
    }
    tries = 0
  } catch {
    again = RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]
  }
  if (again) retry = setTimeout(() => void sendKeptInk(), again)
}
