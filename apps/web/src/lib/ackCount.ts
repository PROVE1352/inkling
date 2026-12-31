import type { HocuspocusProvider } from '@hocuspocus/provider'
import * as Y from 'yjs'
import { MAX_UPDATE, splitUpdate } from './splitUpdate'

// Makes the provider's count of unacknowledged changes mean what it says (docs/adr/3045-*).
//
// `unsyncedChanges` at 0 is what clears the "unsent" mark of a device copy, lets a page that was left go and
// takes the "not saved" sign away. Hocuspocus 2.15 reaches 0 too early after a time without a connection. Edits
// typed meanwhile are queued one by one and sent as soon as the socket opens, before the document has
// signed in; then the sync starts and sets the count back to 1, for the one answer it expects. The answers to the
// queued edits come first, so the first of them made it 0 although the document itself had not been
// sent, and what those edits were typed into was missing on the server.
//
// Here an edit goes out by itself only after the server has asked for our state and got it, on this connection.
// Before that it is part of that state, which is sent whole. So each answer belongs to one thing counted.
//
// Which connection that was is read from the socket itself, not from its events. A line that dies without a word
// (a laptop that slept, another wifi) is given up by Hocuspocus with 'disconnect' and no 'close'; one that breaks
// before the first message has 'close' and no 'disconnect'. Counting on, on a new connection, for answers to what
// the old one lost left a page "not saved" for good. A socket on its way down (up to a minute on a dead line) still
// counts as connected and queues what it is given, for the next connection: that is the first case over again.

/** lib0's: what it holds is in `bufs` and the first `cpos` bytes of the current one. */
type Encoder = { cpos: number; bufs: Uint8Array[] }
const lengthOf = (e: Encoder) => e.bufs.reduce((n, b) => n + b.byteLength, e.cpos)

/** What of the provider this needs; its own types keep some of it private. */
type Inside = {
  unsyncedChanges: number
  document: Y.Doc
  isConnected: boolean
  /** `identifier` is another one for every `webSocket` it opens. */
  configuration: { websocketProvider: { identifier: number; webSocket: { readyState: number } | null } }
  mux: (fn: () => void) => void
  broadcast: (message: unknown, args: unknown) => void
  send: (message: unknown, args: { update?: Uint8Array; encoder?: Encoder }, broadcast?: boolean) => void
  startSync: () => void
  onMessage: (event: { data: ArrayBuffer }) => void
  documentUpdateHandler: (update: Uint8Array, origin: unknown) => void
  incrementUnsyncedChanges: () => void
  decrementUnsyncedChanges: () => void
  resetUnsyncedChanges: () => void
}

/**
 * Whether the server has everything this document holds. A count of 0 alone does not say so: it is 0 as well before the
 * first sync, on a page whose text was never sent.
 */
export function isAcknowledged(provider: Pick<HocuspocusProvider, 'isSynced' | 'unsyncedChanges'>): boolean {
  return provider.isSynced && provider.unsyncedChanges === 0
}

/** A number and where it ends (lib0's variable length). */
function uintAt(b: Uint8Array, i: number): [value: number, next: number] {
  let n = 0
  for (let unit = 1; ; unit *= 128) {
    n += (b[i] & 127) * unit
    if (!(b[i++] & 128)) return [n, i]
  }
}

/** After the document's name: [message type, sync message type, …]. */
const kindAt = (b: Uint8Array) => {
  const [length, start] = uintAt(b, 0)
  return start + length
}

/** Whether a message from the server asks for our state (Yjs sync step 1). */
export function asksForState(data: ArrayBuffer): boolean {
  const b = new Uint8Array(data)
  const at = kindAt(b)
  return b[at] === 0 && b[at + 1] === 0
}

/** What the server has, as it says in that question. */
function stateVectorIn(data: ArrayBuffer): Uint8Array {
  const b = new Uint8Array(data)
  const [length, start] = uintAt(b, kindAt(b) + 2)
  return b.slice(start, start + length)
}

/** `onTooLarge`: an edit holds one value that no message can take. It stays here, unsent, until it is taken out again. */
export function countAcksExactly(provider: HocuspocusProvider, onTooLarge?: () => void): void {
  const p = provider as unknown as Inside
  const socket = () => p.configuration.websocketProvider
  // How far the sync has come, and on which connection. joining: the server has not got our state yet · live: it has.
  let reached: 'joining' | 'live' = 'joining'
  let on = -1
  const isOpen = () => socket().webSocket?.readyState === 1
  const phase = () => (isOpen() && on === socket().identifier ? reached : 'closed')
  const reach = (to: 'joining' | 'live') => {
    reached = to
    on = socket().identifier
  }
  /** our state fitted into the answer to the server's question */
  let whole = true
  /** what waits because of such a value, and how many of the changes counted it is */
  let held: Uint8Array | null = null
  let waiting = 0
  const { send, startSync, onMessage, incrementUnsyncedChanges } = p
  p.startSync = () => {
    const before = p.unsyncedChanges
    const again = phase() === 'live'
    if (!again) reach('joining')
    startSync.call(p)
    // asked for once more on the same connection (the watchdog): what is on its way still is
    if (again) p.unsyncedChanges = before
  }
  p.incrementUnsyncedChanges = () => {
    // part of the state that is about to be sent, whose one answer is counted already
    if (phase() !== 'joining') incrementUnsyncedChanges.call(p)
  }
  p.send = (message, args, broadcast = false) => {
    // Nothing is left for the next connection: that one starts with a sign-in and a sync of its own.
    if (args?.update ? phase() !== 'live' : !isOpen()) {
      // the other tabs of this browser still hear of it
      if (broadcast && p.isConnected) p.mux(() => p.broadcast(message, args))
      return
    }
    // Too much for one message: the server would close the connection, and with it every page on it.
    if (args?.update && (held || args.update.byteLength > MAX_UPDATE)) {
      let parts: Uint8Array[] | null = null
      // the counts that the answers to these parts take the place of
      let counted = 1
      if (held && Y.decodeUpdate(args.update).ds.clients.size > 0 && (parts = splitUpdate(Y.mergeUpdates([held, args.update])))) {
        // the value was deleted (undo): what waited goes now, without it
        counted += waiting
        held = null
        waiting = 0
      }
      parts ??= splitUpdate(args.update)
      if (!parts) {
        // stays counted, "not uploaded"
        const first = !held
        held = held ? Y.mergeUpdates([held, args.update]) : args.update
        waiting++
        if (first) onTooLarge?.()
        return
      }
      for (const update of parts) send.call(p, message, { ...args, update }, broadcast)
      for (let i = counted; i < parts.length; i++) incrementUnsyncedChanges.call(p)
      for (let i = parts.length; i < counted; i++) p.decrementUnsyncedChanges()
      return
    }
    if (args?.encoder && lengthOf(args.encoder) > MAX_UPDATE) {
      whole = false
      return
    }
    send.call(p, message, args, broadcast)
  }
  p.onMessage = (event) => {
    const asked = asksForState(event.data)
    whole = true
    if (asked && phase() !== 'live') {
      // a new connection: it gets the whole state, and that is looked at anew
      held = null
      waiting = 0
    }
    onMessage.call(p, event) // answers at once
    if (!asked) return
    // a second question gets a second answer
    if (phase() === 'live') incrementUnsyncedChanges.call(p)
    // asked before we did: the one answer to come is the one to this
    else if (phase() === 'closed') p.resetUnsyncedChanges()
    reach('live')
    if (whole) return
    // the state goes as one large edit, which is sent in parts; its count takes the place of the answer to the state
    p.documentUpdateHandler(Y.encodeStateAsUpdate(p.document, stateVectorIn(event.data)), null)
    p.decrementUnsyncedChanges()
  }
}
