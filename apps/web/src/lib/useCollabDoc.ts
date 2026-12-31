// A page's document in an editor: its device copy, the sync gate and the connection (docs/adr/0702-*, 2200-*, 2201-*).
// The page editor and the canvas use it alike (docs/adr/3144-*).
import { useEffect, useState } from 'react'
import * as Y from 'yjs'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import type { ConnStatus } from '../components/CollabEditor'
import type { CollabUser } from '../components/OnlineUsers'
import { t } from '../i18n'
import { openCollab, readStatus, readUsers, sameUsers } from './collabSocket'
import { createGate, fetchSyncCheck } from './offline/gate'
import type { PageCopy } from './offline/pageCopy'
import { rebase } from './offline/reviveCanvas'
import { deviceStateWith, forgetCopy, keepRecovery, keepWords, offlineUser, openPageCopy } from './offline/runtime'
import { followStored, REFRESH_MS } from './offline/stored'
import { toast } from './toast'

/** Why the device copy was not merged (docs/adr/2201-*): shown above the editor that reopened from the server. */
export type BlockedReason = 'restored' | 'replaced' | 'readonly' | 'trashed' | 'outdated' | 'gone'

export type CollabDoc = {
  doc: Y.Doc
  /** null until the device copy is in the document: nothing may be written before */
  provider: HocuspocusProvider | null
  /** undefined while it loads, null when there is none to keep */
  copy: PageCopy | null | undefined
  /** the document came from this device */
  hadCopy: boolean
  /** the server's document has been here since it opened */
  loaded: boolean
  status: ConnStatus
  synced: boolean
  users: CollabUser[]
  scope: string | undefined
}

/** One document per mount: the caller remounts (key) for another page and when `onReopen` is called. */
export function useCollabDoc({
  pageId,
  wsId,
  userId,
  title,
  onReopen,
  onSchema,
}: {
  pageId: string
  wsId: string
  userId: string
  title?: string
  /** the gate gave this document up: open the page anew from the server (null: nothing was lost, no notice) */
  onReopen: (why: BlockedReason | null) => void
  /** the server took this connection as read-only because the page needs this document schema */
  onSchema?: (needs: number) => void
}): CollabDoc {
  // The component is fully remounted per pageId (key), so there is one doc per mount.
  const [doc] = useState(() => new Y.Doc())
  // The provider is created in an effect on the tab-wide socket (lib/collabSocket.ts,
  // docs/adr/0702-*): never during render, so a discarded render cannot leak a live provider.
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null)
  const [status, setStatus] = useState<ConnStatus>('connecting')
  const [synced, setSynced] = useState(false)
  const [users, setUsers] = useState<CollabUser[]>([])
  const [scope, setScope] = useState<string | undefined>(undefined)
  // The device copy (docs/adr/2200-*): undefined while it loads, null when there is none to keep
  // (setting off, storage unusable). Loaded into `doc` before the provider exists.
  const [copy, setCopy] = useState<PageCopy | null | undefined>(undefined)
  const [hadCopy, setHadCopy] = useState(false)
  // The server's document has been in this editor since it opened (stays true when the line drops).
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    let alive = true
    let c: PageCopy | null = null
    void (async () => {
      try {
        c = await openPageCopy({ pageId, wsId, doc, session: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`, title })
        if (c && (await c.load())) setHadCopy(true)
      } catch {
        c = null
      }
      if (!alive) {
        c?.dispose()
        return
      }
      setCopy(c)
    })()
    return () => {
      alive = false
      // a copy handed to a provider lives until that provider is destroyed (onDestroy below)
      if (c && !c.started()) c.dispose()
    }
    // the title only labels the copy; a rename must not reopen it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, pageId, wsId])
  useEffect(() => {
    if (copy && title) copy.setTitle(title)
  }, [copy, title])

  useEffect(() => {
    if (copy === undefined) return
    let blocked = false
    let destroyed = false
    let unanswered = false
    // The sync gate runs before every Auth (docs/adr/2201-*). Without a device copy (setting off,
    // storage unusable) there is nowhere to keep a recovery item, so the page syncs as in 0.17.
    const token = copy && createGate({
      doc,
      copy,
      check: (state) => fetchSyncCheck(pageId, fetch, copy.schema(), state),
      rebase: (state) => rebase({ doc, copy, state, keep: keepWords({ pageId, wsId, title: title ?? '', user: userId }) }),
      // the setting is off (docs/adr/3111-*): asked only about edits the device holds
      skip: copy.idle,
      // no answer: the page stays open on its copy and says "not uploaded yet" until there is one (docs/adr/3046-*)
      waits: () => !destroyed && offlineUser() === userId,
      onUnanswered: (v) => {
        unanswered = v
        onStatus()
      },
      onBlocked: async (d) => {
        if (d.kind === 'retry') return // not with `waits`
        blocked = true
        // signed out since, perhaps somebody else is in: the device's store is theirs now
        if (offlineUser() !== userId) return copy?.dispose()
        try {
          if (d.kind === 'recover') {
            await copy?.flush()
            await keepRecovery({ pageId, wsId, title: title ?? '', reason: d.reason, state: await deviceStateWith(pageId, doc) })
          }
          copy?.dispose()
          await forgetCopy(pageId)
        } finally {
          // a reset lost nothing (no unsent edits): reopen without a notice
          onReopen(d.kind === 'forget' ? 'gone' : d.kind === 'recover' ? d.reason : null)
        }
      },
    })
    let uploadedAfterOutage = !!copy?.unsent()
    // an edit stays on this device until the server has it in its database (docs/adr/3110-*)
    const follow = copy && followStored({ provider: () => handle?.provider, copy, alive: () => !blocked && !destroyed, refreshMs: REFRESH_MS })
    // eslint-disable-next-line prefer-const
    let handle: ReturnType<typeof openCollab> | undefined
    handle = openCollab({
      name: pageId,
      document: doc,
      userKey: userId,
      token: token || undefined,
      copy: copy ?? undefined,
      // The provider outlives this editor while it holds unacknowledged edits (ADR 1926), and a moment
      // longer for the server's word that they are stored: the copy keeps clearing its marks until then.
      beforeDestroy: () => follow?.leave() ?? null,
      onDestroy: () => {
        destroyed = true
        follow?.stop()
        handle?.provider.off('unsyncedChanges', onUnsynced)
        copy?.dispose()
      },
      // Stateless notices the server sends on this page's channel: the document generation goes to the
      // device copy (docs/adr/2201-*). "Something changed" (comments, suggestions, sections) is heard by the
      // queries themselves (lib/liveNotices.ts). Unknown and malformed payloads are ignored.
      onStateless: ({ payload }) => {
        try {
          const msg = JSON.parse(payload)
          if (msg?.t === 'gen' || msg?.t === 'stored') {
            follow?.notice(msg)
          } else if (msg?.t === 'schema' && typeof msg.needs === 'number') {
            // sent only to a connection the server took as read-only for this reason
            onSchema?.(msg.needs)
          }
        } catch {
          // ignore malformed payloads
        }
      },
    })
    const p = handle.provider
    copy?.start((origin) => origin === p)
    // Everything sent so far is acknowledged.
    function onUnsynced(n: number) {
      if (n !== 0 || !copy || blocked || destroyed || !copy.pending()) return
      if (uploadedAfterOutage && copy.unsent()) toast({ message: t('offline.uploaded') })
      uploadedAfterOutage = false
      follow?.acknowledged()
    }
    p.on('unsyncedChanges', onUnsynced)
    const onDown = () => {
      if (copy?.unsent()) uploadedAfterOutage = true
    }
    p.on('disconnect', onDown)
    // Subscribe in the same tick as construction (network events are async, so nothing is
    // missed), then read the current state defensively.
    // On the shared socket the socket status says nothing about *this* document: a denied
    // (or revoked) document must still show as disconnected.
    let denied = false
    // hoisted: the gate above calls it
    function onStatus() {
      setStatus(denied || unanswered ? 'disconnected' : readStatus(p))
    }
    const onDenied = () => {
      denied = true
      setStatus('disconnected')
    }
    p.on('authenticationFailed', onDenied)
    // Every (re)authentication carries the granted scope: the server closes live sockets when a
    // lock changes, so the reconnect brings the new scope. Not reset on disconnect.
    const onAuthenticated = () => setScope(p.authorizedScope)
    p.on('authenticated', onAuthenticated)
    // In 2.15 the 'synced' payload is onSyncedParameters = { state: boolean }
    const onSynced = (e: { state: boolean }) => {
      setSynced(e.state)
      if (e.state) setLoaded(true)
    }
    p.on('status', onStatus)
    p.on('synced', onSynced)
    // Awareness 'change' fires on every remote cursor move; only push a new users array when
    // the list really changed (docs/adr/0700-*) — otherwise PageView re-renders per keystroke.
    let last: CollabUser[] = []
    const onAwareness = () => {
      const next = readUsers(p)
      if (!sameUsers(last, next)) {
        last = next
        setUsers(next)
      }
    }
    p.awareness?.on('change', onAwareness)
    onAwareness()
    onSynced({ state: p.isSynced })
    onStatus()
    if (p.isAuthenticated) onAuthenticated()
    setProvider(p)
    return () => {
      p.off('disconnect', onDown)
      p.off('status', onStatus)
      p.off('authenticationFailed', onDenied)
      p.off('authenticated', onAuthenticated)
      p.off('synced', onSynced)
      p.awareness?.off('change', onAwareness)
      handle.release()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, pageId, userId, copy])

  useEffect(() => () => doc.destroy(), [doc])

  return { doc, provider, copy, hadCopy, loaded, status, synced, users, scope }
}
