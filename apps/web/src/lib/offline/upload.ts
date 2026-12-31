// Uploads the device copy of a page nobody has open (docs/adr/3044-*): the same copy, the same sync gate
// (gate.ts) and the same socket as the editor, without the editor. Loaded when something waits.
import * as Y from 'yjs'
import { openCollab, reconnectNow } from '../collabSocket'
import { createGate, fetchSyncCheck } from './gate'
import { rebase } from './reviveCanvas'
import { deviceStateWith, forgetCopy, keepRecovery, keepWords, offlineUser, openPageCopy } from './runtime'
import { followStored } from './stored'

/** After this the next page is not kept waiting. The upload stays attached and ends when the server answers. */
const WAIT_MS = 20_000

export async function uploadPage({ pageId, wsId, title }: { pageId: string; wsId: string; title: string }): Promise<'sent' | 'kept' | 'later'> {
  const user = offlineUser()
  if (!user) return 'later'
  const doc = new Y.Doc()
  const copy = await openPageCopy({ pageId, wsId, doc, session: `up${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, title, background: true })
  if (!copy) return 'later'
  const found = await copy.load()
  if (!found || !copy.pending()) {
    copy.dispose()
    doc.destroy()
    return 'sent'
  }
  return new Promise((resolve) => {
    let over = false
    const end = (r: 'sent' | 'kept' | 'later') => {
      if (over) return
      over = true
      clearTimeout(timer)
      handle.release()
      resolve(r)
    }
    const timer = setTimeout(() => end('later'), WAIT_MS)
    let blocked = false
    const token = createGate({
      doc,
      copy,
      check: (state) => fetchSyncCheck(pageId, fetch, copy.schema(), state),
      rebase: (state) => rebase({ doc, copy, state, keep: keepWords({ pageId, wsId, title, user }) }),
      onBlocked: async (d) => {
        if (d.kind !== 'retry') {
          blocked = true
          // signed out since, perhaps somebody else is in: the device's store is theirs now
          if (offlineUser() !== user) {
            copy.dispose()
            setTimeout(() => end('later'), 0)
            return
          }
          await copy.flush()
          if (d.kind === 'recover') await keepRecovery({ pageId, wsId, title, reason: d.reason, state: await deviceStateWith(pageId, doc) })
          copy.dispose()
          await forgetCopy(pageId)
        }
        // after the gate has thrown: the provider then counts as refused and lets go at once
        setTimeout(() => end(d.kind === 'retry' ? 'later' : 'kept'), 0)
      },
    })
    // only what the server has stored is done (docs/adr/3110-*)
    const follow = followStored({ provider: () => handle.provider, copy, alive: () => !blocked, now: true, onStored: () => end('sent') })
    const handle = openCollab({
      name: pageId,
      document: doc,
      userKey: user,
      token,
      copy,
      onStateless: ({ payload }) => {
        try {
          follow.notice(JSON.parse(payload))
        } catch {
          // not ours
        }
      },
      onDestroy: () => {
        follow.stop()
        copy.dispose()
        doc.destroy()
      },
    })
    copy.start((origin) => origin === handle.provider)
    reconnectNow()
    handle.provider.on('unsyncedChanges', (n: number) => n === 0 && follow.acknowledged())
    handle.provider.on('authenticated', () => {
      // the right to edit went between the check and now: the next check says so
      if (handle.provider.authorizedScope === 'readonly') end('later')
    })
  })
}

/** A page of the server, live and writable, for `fn` to change; resolves when the server has stored the change. */
export async function withLivePage<T>(pageId: string, fn: (doc: Y.Doc) => T | Promise<T>): Promise<T> {
  const user = offlineUser()
  if (!user) throw new Error('signed out')
  const doc = new Y.Doc()
  // what the caller deletes from this device after it (a recovery item) must not be lost with a server that dies now
  let stored = false
  const copy = { pending: () => !stored, now: () => Y.encodeStateVector(doc), uploaded: () => ({ live: 1 }), keepSent: () => {}, setGen: () => {}, confirmed: async (mark: object) => void (stored ||= Object.keys(mark).length > 0) }
  const follow = followStored({ provider: () => handle.provider, copy, now: true })
  const handle = openCollab({
    name: pageId,
    document: doc,
    userKey: user,
    onDestroy: () => {
      follow.stop()
      doc.destroy()
    },
    onStateless: ({ payload }) => {
      try {
        follow.notice(JSON.parse(payload))
      } catch {
        // not ours
      }
    },
  })
  const p = handle.provider
  reconnectNow()
  try {
    await answer(p, () => p.isSynced && !!p.authorizedScope)
    if (p.authorizedScope !== 'read-write') throw new NotEditable()
    const out = await fn(doc)
    await answer(p, () => p.unsyncedChanges === 0)
    stored = false // whatever was asked before the change
    follow.acknowledged()
    await answer(p, () => stored)
    return out
  } finally {
    handle.release()
  }
}

export class NotEditable extends Error {}

type Provider = ReturnType<typeof openCollab>['provider']

function answer(p: Provider, ready: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (fn: () => void) => {
      clearInterval(poll)
      clearTimeout(timer)
      p.off('authenticationFailed', denied)
      fn()
    }
    const denied = () => stop(() => reject(new NotEditable()))
    const poll = setInterval(() => ready() && stop(resolve), 30)
    const timer = setTimeout(() => stop(() => reject(new TypeError('no answer'))), WAIT_MS)
    p.on('authenticationFailed', denied)
  })
}
