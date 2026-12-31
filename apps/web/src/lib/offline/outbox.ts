// Sends what only this device has to the server (docs/adr/3041-*, 3044-*): makes the pages that were
// written without a connection, parents first, then uploads the texts nobody has open.
//
// Nothing is lost on the way. A record goes only when the server has acknowledged the text, a request
// whose answer was lost is sent again with the same key (docs/adr/3040-*), and a page that has no place any
// more goes to the top of the private section or, without a workspace, to the recovery items.
//
// Storage, the signed-in user and the server come from outside (runtime.ts, api.ts), so node tests drive it.
import * as Y from 'yjs'
import { clientPageId, DOC_SCHEMA_VERSION, newClientKey, workspaceKey } from '@inkling/shared'
import type { CreatePageInput, PageMetaDTO, PageScope, UpdatePageInput } from '@inkling/shared'
import { clean, differences, inOrder, isBlank, readRefusal, seedDoc, withNewPages, type NewPage } from './newPages'
import { hasPending, type OfflineStore } from './store'

/** The key of the quick notes' folder in a workspace; `no` counts up when one was trashed (docs/adr/3043-*). */
export const quickFolderKey = (wsId: string, no = 0) => workspaceKey('quick-notes', wsId, no)

export type Server = {
  create: (input: CreatePageInput) => Promise<PageMetaDTO>
  update: (id: string, input: UpdatePageInput) => Promise<unknown>
  trash: (id: string) => Promise<unknown>
  /** the text of a page nobody has open: 'kept' = it became a recovery item */
  upload: (page: { pageId: string; wsId: string; title: string }) => Promise<'sent' | 'kept' | 'later'>
}

export type OutboxEvent =
  /** the pages that exist only here changed (made, renamed, moved, taken away) */
  | { type: 'changed'; wsId: string; without?: string }
  /** the server has the page now */
  | { type: 'made'; page: PageMetaDTO }
  /** it could not stand where it was written: now at the top of the private section */
  | { type: 'moved'; page: PageMetaDTO }
  /** no workspace to put it in: now a recovery item */
  | { type: 'unplaced'; title: string }

export type NewPageInput = {
  wsId: string
  kind: NewPage['kind']
  /** the key a request without an answer was sent with */
  key?: string
  parentId?: string | null
  scope?: PageScope
  title?: string
  lines?: string[]
  /** a whole document instead of lines (a recovery item becoming a page) */
  state?: Uint8Array
  folderNo?: number
  /** a snapshot of the store that this page was written from: it goes in the same step */
  dropSnapshot?: string
}

type Made = 'made' | 'later' | 'refused' | 'out' | 'failing'

/** An error of the server's own over one request. A proxy without a server behind it says 502 to 504: that is all of them. */
const failsAlone = (err: { status?: number }) => (err?.status ?? 0) >= 500 && ![502, 503, 504].includes(err.status!)

const RETRY_MS = [3_000, 6_000, 12_000, 30_000, 60_000]

export function createOutbox(env: {
  store: () => Promise<OfflineStore | null>
  user: () => string | null
  server: () => Server | null
  /** the browser says there is a network */
  online: () => boolean
  isOpen: (pageId: string) => boolean
  /** unsent texts of pages the server has and nobody is uploading */
  waiting: () => readonly { pageId: string; wsId: string; title: string }[]
  storageFailed: (err: unknown) => void
  recount: () => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}) {
  const now = env.now ?? (() => Date.now())
  const sleep = env.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  let news: NewPage[] = []
  const making = new Map<string, Promise<Made>>()
  const listeners = new Set<(e: OutboxEvent) => void>()
  const emit = (e: OutboxEvent) => {
    for (const l of listeners) l(e)
  }
  const find = (id: string | null | undefined) => (id ? news.find((n) => n.id === id) : undefined)
  const unmade = (id: string | null | undefined) => {
    const n = find(id)
    return !!n && !n.made
  }

  /** Changes a record on the device and here; null when it is gone (another tab finished it). */
  async function change(id: string, fn: (cur: NewPage) => NewPage | null): Promise<NewPage | null> {
    const store = await env.store()
    const user = env.user()
    if (!store || !user) return null
    const was = find(id)
    const next = await store.changeNew(user, id, fn)
    news = next ? news.map((n) => (n.id === id ? next : n)) : news.filter((n) => n.id !== id)
    // a page the server has stays in the tree when its record is done
    const hide = next ? !!next.trashed : !was?.made || !!was.trashed
    if (was) emit({ type: 'changed', wsId: was.wsId, ...(hide ? { without: id } : {}) })
    return next
  }

  async function load(): Promise<void> {
    const store = await env.store()
    const user = env.user()
    const before = news
    news = store && user ? await store.listNew(user).catch(() => []) : []
    // finished by another tab: its row here is still the placeholder
    for (const n of before) if (!n.made && !find(n.id)) emit({ type: 'changed', wsId: n.wsId, without: n.id })
    for (const wsId of new Set(news.map((n) => n.wsId))) emit({ type: 'changed', wsId })
  }

  /** Stores a new page here. Null when this device keeps nothing (setting off, no user, storage blocked). */
  async function create(input: NewPageInput): Promise<NewPage | null> {
    const store = await env.store()
    const user = env.user()
    if (!store || !user) return null
    const key = input.key ?? newClientKey()
    const page: NewPage = {
      id: clientPageId(user, key),
      key,
      wsId: input.wsId,
      kind: input.kind,
      parentId: input.parentId ?? null,
      scope: input.scope ?? find(input.parentId)?.scope ?? 'shared',
      title: clean(input.title ?? ''),
      createdAt: now(),
      ...(input.folderNo !== undefined ? { folderNo: input.folderNo } : {}),
    }
    const body = () => {
      const doc = input.state ? new Y.Doc() : seedDoc(input.lines ?? [])
      const update = input.state ?? Y.encodeStateAsUpdate(doc)
      // the new page has none of the text yet, whoever wrote it: the gate must not miss it there as lost history
      const others = input.state && [...Y.decodeStateVector(Y.encodeStateVectorFromUpdate(input.state)).keys()]
      return { update, meta: { wsId: page.wsId, title: page.title, local: { session: 'new', count: 1, client: doc.clientID, schema: DOC_SCHEMA_VERSION, ...(others ? { others } : {}) } } }
    }
    try {
      await store.addNew(user, page, page.kind !== 'folder' ? body() : null, input.dropSnapshot)
    } catch (err) {
      env.storageFailed(err)
      throw err
    }
    if (!find(page.id)) news = [...news, page]
    emit({ type: 'changed', wsId: page.wsId })
    env.recount()
    return page
  }

  /**
   * The folder of the quick notes, found or made here (docs/adr/3043-*). Its key comes from the workspace, so
   * two devices without a connection mean the same folder.
   */
  async function quickFolder(wsId: string, pages: readonly PageMetaDTO[], title: string): Promise<string | null> {
    const user = env.user()
    if (!user) return null
    const ids = Array.from({ length: 10 }, (_, no) => clientPageId(user, quickFolderKey(wsId, no)))
    // one that somebody moved to the shared section is not it any more
    const shared = (id: string) => pages.some((p) => p.id === id && p.scope !== 'private')
    const known = ids.find((id) => !shared(id) && (find(id) || pages.some((p) => p.id === id && !p.deletedAt)))
    if (known) return known
    const no = ids.findIndex((id) => !shared(id))
    if (no < 0) return null
    return (await create({ wsId, kind: 'folder', key: quickFolderKey(wsId, no), scope: 'private', title, folderNo: no }))?.id ?? null
  }

  /** Rename, move … of a page the server does not have yet. False: it has, send the change there. */
  async function edit(id: string, input: UpdatePageInput): Promise<boolean> {
    if (!unmade(id)) return false
    const { title, parentId, scope, ...rest } = input
    const next = await change(id, (cur) =>
      cur.made
        ? cur
        : {
            ...cur,
            ...(title !== undefined ? { title: clean(title) } : {}),
            ...(parentId !== undefined ? { parentId } : {}),
            ...(scope !== undefined ? { scope } : find(parentId) ? { scope: find(parentId)!.scope } : {}),
            ...(Object.keys(rest).length ? { later: { ...cur.later, ...rest } } : {}),
          },
    )
    return !!next && !next.made
  }

  const below = (id: string): NewPage[] => {
    const kids = news.filter((n) => n.parentId === id && !n.made)
    return kids.flatMap((k) => [k, ...below(k.id)])
  }

  /** Delete before the server has the page: nothing written → gone at once, else it goes to the trash there. */
  async function discard(id: string): Promise<boolean> {
    if (!unmade(id)) return false
    const store = await env.store()
    const user = env.user()
    if (!store || !user) return false
    for (const n of [find(id)!, ...below(id)]) {
      const stored = n.kind !== 'folder' ? await store.getDoc(user, n.id) : null
      const doc = new Y.Doc()
      for (const u of stored?.updates ?? []) Y.applyUpdate(doc, u)
      if (!n.title && isBlank(doc)) {
        await change(n.id, () => null)
        if (!env.isOpen(n.id)) await store.deleteDoc(user, n.id)
      } else {
        await change(n.id, (cur) => ({ ...cur, parentId: null, scope: 'private', trashed: { at: now(), parentId: cur.parentId, scope: cur.scope } }))
      }
    }
    env.recount()
    return true
  }

  /** Undo of discard(), as long as the page has not gone up. */
  async function undiscard(id: string): Promise<boolean> {
    if (!find(id)?.trashed) return false
    const next = await change(id, ({ trashed, ...cur }) => (cur.made || !trashed ? { ...cur, trashed } : { ...cur, parentId: trashed.parentId, scope: trashed.scope }))
    return !!next && !next.trashed
  }

  /** Asks the server for the page, once at a time however many want it. */
  function make(id: string): Promise<Made> {
    let p = making.get(id)
    if (!p) {
      p = makeNow(id).finally(() => making.delete(id))
      making.set(id, p)
    }
    return p
  }

  async function makeNow(id: string): Promise<Made> {
    const server = env.server()
    for (let moved = false; ; ) {
      const cur = find(id)
      if (!cur || cur.made) return 'made'
      if (!server || !env.online()) return 'later'
      if (unmade(cur.parentId)) {
        const parent = await make(cur.parentId!)
        if (parent !== 'made' && parent !== 'out') return 'later'
        if (parent === 'out') await change(id, (n) => ({ ...n, parentId: null, scope: 'private' }))
        continue // the parent may be another folder now
      }
      let page: PageMetaDTO
      try {
        page = await server.create({
          workspaceId: cur.wsId,
          kind: cur.kind,
          title: cur.title,
          clientKey: cur.key,
          ...(cur.parentId ? { parentId: cur.parentId } : {}),
          scope: cur.scope,
        })
        if (cur.folderNo !== undefined && (page.deletedAt || page.scope !== 'private')) {
          await nextFolder(cur, cur.folderNo + 1)
          return 'made'
        }
        // The page may have been made by an earlier request whose answer was lost, or been changed here while this one was
        // on its way. It counts as made, and its text goes up, only where the device says it stands.
        for (;;) {
          const n = find(id)
          if (!n || unmade(n.parentId)) break
          const due = n.folderNo === undefined && differences(n, page)
          if (!due) break
          await server.update(id, due)
          page = { ...page, ...due } as PageMetaDTO
        }
      } catch (err) {
        const why = readRefusal(err as { status?: number; code?: string }, !!cur.parentId || cur.scope !== 'private')
        if (failsAlone(err as { status?: number })) {
          await change(id, (n) => ({ ...n, refused: (err as Error).message || 'error', failing: true }))
          return 'failing'
        }
        if (why === 'later') return 'later'
        if (why === 'place') {
          moved = true
          await change(id, (n) => ({ ...n, parentId: null, scope: 'private' }))
          continue
        }
        if (why === 'refused') await change(id, ({ failing: _f, ...n }) => ({ ...n, refused: (err as Error).message || 'refused' }))
        return why
      }
      const next = await change(id, (n) => {
        // once more: in another tab, or to a folder that is not made yet
        if (n.folderNo === undefined && (unmade(n.parentId) || differences(n, page))) return n
        const { refused: _r, failing: _f, ...rest } = n
        return { ...rest, made: true }
      })
      if (next && !next.made) continue
      if (!next?.trashed) {
        const shown = { ...page, ...(next?.later as Partial<PageMetaDTO> | undefined) }
        emit({ type: 'made', page: shown })
        if (moved) emit({ type: 'moved', page: shown })
      }
      return 'made'
    }
  }

  /** The folder of the quick notes is in the trash: the notes that wait go to a new one. */
  async function nextFolder(old: NewPage, no: number): Promise<void> {
    const next = await create({ wsId: old.wsId, kind: 'folder', key: quickFolderKey(old.wsId, no), scope: 'private', title: old.title, folderNo: no })
    if (!next) return
    for (const n of news.filter((x) => x.parentId === old.id && !x.made)) await change(n.id, (cur) => ({ ...cur, parentId: next.id }))
    await change(old.id, () => null)
  }

  /** What is left of a page the server has: later changes, then the record itself once the text is there too. */
  async function finish(id: string): Promise<boolean> {
    const n = find(id)
    if (!n?.made) return !n
    const server = env.server()
    const store = await env.store()
    const user = env.user()
    if (!server || !store || !user) return false
    try {
      if (n.later) {
        const { later } = n
        await server.update(id, later).catch((err: { status?: number; code?: string }) => {
          if (readRefusal(err, false) === 'later') throw err // else: refused for good, the page itself stands
        })
        const left = await change(id, (cur) => {
          const { later: l, ...rest } = cur
          return JSON.stringify(l) === JSON.stringify(later) ? rest : cur
        })
        if (left?.later) return false
      }
      if (n.kind !== 'folder' && hasPending((await store.getDoc(user, id))?.record)) return false
      if (n.trashed) await server.trash(id)
      await change(id, () => null)
      return true
    } catch {
      return false
    }
  }

  /** The page has no workspace any more: what was written becomes a recovery item. */
  async function takeOut(id: string): Promise<boolean> {
    const n = find(id)
    const store = await env.store()
    const user = env.user()
    if (!n || !store || !user) return false
    const stored = n.kind !== 'folder' ? await store.getDoc(user, id) : null
    if (stored?.updates.length && !n.trashed) {
      const state = Y.mergeUpdates(stored.updates)
      const doc = new Y.Doc()
      Y.applyUpdate(doc, state)
      if (n.title || !isBlank(doc)) {
        await store.addRecovery({ userId: user, pageId: id, wsId: n.wsId, title: n.title, reason: 'unplaced', state, createdAt: now(), localClients: stored.record.localClients })
        emit({ type: 'unplaced', title: n.title })
      }
    }
    await store.deleteDoc(user, id)
    await change(id, () => null)
    env.recount()
    return true
  }

  /**
   * For the sync gate (gate.ts): resolves when the server has the page, so an editor that is open on it
   * waits before it sends anything. 'gone': no workspace to put it in.
   */
  async function untilMade(id: string): Promise<'made' | 'gone'> {
    for (let i = 0; ; i++) {
      if (!unmade(id)) return 'made'
      const r = await make(id)
      if (r === 'made') {
        void run()
        return 'made'
      }
      if (r === 'out') return 'gone'
      await Promise.race([sleep(RETRY_MS[Math.min(i, RETRY_MS.length - 1)]), new Promise<void>((wake) => sleeping.add(wake))])
    }
  }

  /** gates waiting for their page: a new round (the network is back) wakes them before their pause is over */
  const sleeping = new Set<() => void>()
  const wake = () => {
    for (const w of sleeping) w()
    sleeping.clear()
  }

  let running: Promise<void> | null = null
  let again = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let tries = 0

  /** One round over everything that waits. Asking while one runs starts another after it. */
  function run(): Promise<void> {
    if (running) {
      again = true
      return running
    }
    clearTimeout(timer)
    wake()
    running = round()
      .catch(env.storageFailed)
      .finally(() => {
        running = null
        const left = news.some((n) => !n.refused || n.failing) || env.waiting().length > 0
        if (again) {
          again = false
          void run()
        } else if (left && env.server()) {
          timer = setTimeout(() => void run(), RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)])
        } else tries = 0
      })
    return running
  }

  async function round(): Promise<void> {
    const server = env.server()
    if (!server || !env.user() || !env.online()) return
    for (const n of inOrder(news)) {
      if (n.made) continue
      const r = await make(n.id)
      if (r === 'later' && !unmade(find(n.id)?.parentId)) return // no answer: the rest would not get one either
      if (r === 'out' && !env.isOpen(n.id)) await takeOut(n.id)
    }
    const texts = new Map(env.waiting().map((w) => [w.pageId, w]))
    for (const n of news) if (n.made && n.kind !== 'folder') texts.set(n.id, { pageId: n.id, wsId: n.wsId, title: n.title })
    const queue = [...texts.values()].filter((w) => !env.isOpen(w.pageId) && !unmade(w.pageId))
    let stop = false
    const lane = async () => {
      while (!stop && queue.length) {
        const r = await server.upload(queue.shift()!).catch(() => 'later' as const)
        if (r === 'later') stop = !env.online()
        else tries = 0
      }
    }
    await Promise.all([lane(), lane()])
    for (const n of news.filter((x) => x.made)) await finish(n.id)
    env.recount()
  }

  return {
    load,
    create,
    quickFolder,
    edit,
    discard,
    undiscard,
    untilMade,
    finish,
    takeOut,
    run,
    list: () => news as readonly NewPage[],
    has: (id: string) => !!find(id),
    unmade,
    mergeInto: (wsId: string, pages: PageMetaDTO[]) => withNewPages(wsId, pages, news),
    subscribe(fn: (e: OutboxEvent) => void) {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    /** another person, or nobody: forget what this tab knows (the device keeps it, docs/adr/3042-*) */
    reset() {
      clearTimeout(timer)
      tries = 0
      news = []
    },
  }
}
