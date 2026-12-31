// When an edit is in the server's database (docs/adr/3110-*).
//
// An acknowledged edit (lib/ackCount.ts) is in the server's memory; it is written within ten seconds, and a server that is
// killed before that loses it. So the device copy keeps an edit until the server says that it has stored it. The
// question goes over the page's own connection, after the acknowledgement: whoever answers there is the process that
// took the edit, not one started since. At most one is on its way; what was typed meanwhile goes into the next.
//
// The answer names what the database holds, and it is checked against what the document held when the question went out.
// An edit that rests on words the server never got (another tab of this browser had them first) is acknowledged but only
// put aside there, and the server itself sees no change: such an answer does not count.
import * as Y from 'yjs'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { isAcknowledged } from '../ackCount'
import { serverHasHistory } from './decide'
import { fromBase64 } from './gate'
import type { PageCopy } from './pageCopy'
import type { PendingClients } from './store'

/** How long a page that was left keeps its connection for the answer. After that the copy waits on the device. */
export const LEAVE_WAIT_MS = 3_000
/** Pause before the question is asked again after an answer that did not cover it. */
const AGAIN_MS = [1_000, 3_000, 10_000, 30_000]
/**
 * A page that is only read learns this often what is stored of what others wrote. Without it the copy would remember the state
 * of the moment it was opened, and a database restored from a backup would look like a crash (docs/adr/3110-*).
 */
export const REFRESH_MS = 15_000

type Provider = Pick<HocuspocusProvider, 'isSynced' | 'unsyncedChanges' | 'sendStateless'>

export type StoredFollow = {
  /** the provider has nothing unacknowledged */
  acknowledged: () => void
  /** a notice of the page's channel; those of others are ignored */
  notice: (msg: { t?: unknown; gen?: unknown; stored?: unknown; bump?: unknown; n?: unknown } | null) => void
  /** the page is left: asks the server to store now. Null when there is nothing to wait for. */
  leave: () => Promise<void> | null
  /** the document is let go */
  stop: () => void
}

export function followStored(opts: {
  provider: () => Provider | undefined
  copy: Pick<PageCopy, 'pending' | 'uploaded' | 'keepSent' | 'confirmed' | 'setGen' | 'now'> & Partial<Pick<PageCopy, 'received' | 'idle'>>
  /** false once the document was given up: nothing it holds is on the server */
  alive?: () => boolean
  /** ask for a store now instead of waiting for the server's own time */
  now?: boolean
  /** where the copy stays when nothing is pending: keep what it knows of the database fresh, this often */
  refreshMs?: number
  onStored?: () => void
}): StoredFollow {
  const { copy } = opts
  // null: not known yet. false: a server of 0.36 or older, which never says; there an acknowledgement has to do.
  let says: boolean | null = null
  let asked: { n: number; mark: PendingClients; held: Uint8Array; received: number } | null = null
  let again: ReturnType<typeof setTimeout> | undefined
  let missed = 0
  let fresh = 0 // of copy.received()
  let n = 0
  const waiting = new Set<() => void>()
  const settled = () => {
    if (copy.pending()) return
    for (const w of waiting) w()
    waiting.clear()
    opts.onStored?.()
  }
  const alive = () => opts.alive?.() !== false
  const received = () => copy.received?.() ?? 0
  const ask = (now = !!opts.now, refresh = false) => {
    const p = opts.provider()
    if (!p || !alive() || !isAcknowledged(p) || !(refresh || copy.pending())) return
    const mark = copy.uploaded()
    if (says === null || (asked && !now)) return
    if (!says) {
      void copy.confirmed(mark).then(settled)
      return
    }
    copy.keepSent(mark)
    asked = { n: ++n, mark, held: copy.now(), received: received() }
    p.sendStateless(JSON.stringify({ t: 'stored?', n, ...(now ? { now: true } : {}) }))
  }
  const refresh = opts.refreshMs && setInterval(() => says && !copy.pending() && !copy.idle?.() && received() !== fresh && ask(false, true), opts.refreshMs)
  return {
    acknowledged: () => ask(),
    notice(msg) {
      if (!alive()) return
      if (msg?.t === 'gen' && typeof msg.gen === 'number') {
        const stored = typeof msg.stored === 'string' ? fromBase64(msg.stored) : undefined
        copy.setGen(msg.gen, stored)
        // sent to everybody when the generation changes; the one without `bump` opens a connection
        if (msg.bump) return
        says = !!stored
        asked = null
        ask()
      } else if (msg?.t === 'stored' && asked && msg.n === asked.n) {
        const { mark, held, received: seen } = asked
        asked = null
        const stored = typeof msg.stored === 'string' ? fromBase64(msg.stored) : undefined
        if (!stored || !serverHasHistory(Y.decodeStateVector(stored), Y.decodeStateVector(held), new Set())) {
          void copy.confirmed({}, stored)
          clearTimeout(again)
          again = setTimeout(() => ask(), AGAIN_MS[Math.min(missed++, AGAIN_MS.length - 1)])
          return
        }
        missed = 0
        fresh = seen
        void copy.confirmed(mark, stored).then(() => {
          settled()
          ask()
        })
      }
    },
    leave() {
      const p = opts.provider()
      if (!p || !alive() || !isAcknowledged(p) || !copy.pending()) return null
      ask(true)
      return new Promise((resolve) => {
        waiting.add(resolve)
        setTimeout(resolve, LEAVE_WAIT_MS)
      })
    },
    stop() {
      clearTimeout(again)
      if (refresh) clearInterval(refresh)
    },
  }
}
