/**
 * How often one collab socket may speak and how much it may have open, on every server (docs/adr/3117-*). Nobody at work comes
 * near these: fast typing is 20 messages a second; the most comes from a page with many people on it, since each tab sends
 * back every cursor move it hears of (30 people moving at once: about 300 a second).
 *
 * Too many messages are not refused but read later: the socket is paused, so what follows waits on the way (TCP), and what had
 * arrived by then waits here. Nothing is thrown away and the client notices nothing but the delay. Documents past the cap are refused one by one, and the others
 * go on; only a socket that names thousands of documents is cut.
 */

export const FRAMES_BURST = 5_000
export const FRAMES_PER_SEC = 1_000
/** Read again when this many messages fit, so that a flood does not pause and resume at each one. */
const FRAMES_RESUME = 250
/** Documents open at once on one socket: a page and every page embedded in it share the tab's one. */
export const MAX_DOCS_PER_SOCKET = 500
/** Documents one socket has named and not closed, signed in or not: Hocuspocus keeps a record of each. */
export const MAX_NAMES_PER_SOCKET = 2_000

export interface SocketLimits {
  tokens: number
  at: number
  paused: boolean
  /** Cut off for what it sent: nothing more of it is handled. */
  cut: boolean
  /** Documents signed in to, or about to be. */
  docs: Set<string>
  names: Set<string>
}

export function newSocketLimits(now = Date.now()): SocketLimits {
  return { tokens: FRAMES_BURST, at: now, paused: false, cut: false, docs: new Set(), names: new Set() }
}

/** Test and log hook. */
export const socketRateStats = { pauses: 0, refusedDocs: 0, read: 0 }

/** Counts one message; how many ms to read nothing more (0 = go on). */
export function countFrame(l: SocketLimits, now = Date.now()): number {
  l.tokens = Math.min(FRAMES_BURST, l.tokens + ((now - l.at) / 1000) * FRAMES_PER_SEC) - 1
  l.at = now
  return l.tokens >= 0 ? 0 : Math.ceil(((FRAMES_RESUME - l.tokens) / FRAMES_PER_SEC) * 1000)
}

/** What this needs of a `ws` socket. */
interface PausableSocket {
  emit(event: string | symbol, ...args: unknown[]): boolean
  pause(): void
  resume(): void
}

/**
 * Hands the messages of a socket to its listeners at the rate. pause() alone does not: ws goes on with everything it has
 * received, which on Linux was up to 180 KB at a time, 4,000 small messages. Those wait here, in their order, and the socket is
 * read again when none is left. When it closes they are handed on first, as edits that did arrive.
 */
export function readAtRate(socket: PausableSocket, l: SocketLimits): void {
  const emit = socket.emit.bind(socket)
  const held: unknown[][] = []
  const handOn = (message: unknown[]) => {
    const wait = countFrame(l)
    socketRateStats.read++
    if (wait > 0) {
      l.paused = true
      socketRateStats.pauses++
      socket.pause()
      setTimeout(goOn, wait).unref()
    }
    emit('message', ...message)
  }
  const goOn = () => {
    l.paused = false
    while (held.length && !l.paused && !l.cut) handOn(held.shift()!)
    if (!l.paused) socket.resume()
  }
  socket.emit = (event, ...args) => {
    if (event === 'message') {
      if (l.cut) return true
      if (l.paused) held.push(args)
      else handOn(args)
      return true
    }
    if (event === 'close') for (const message of held.splice(0)) if (!l.cut) emit('message', ...message)
    return emit(event, ...args)
  }
}

/** Notes the document a message names; false = far more than any tab has. */
export function noteFrameName(l: SocketLimits, name: string): boolean {
  if (l.names.has(name)) return true
  l.names.add(name)
  return l.names.size <= MAX_NAMES_PER_SOCKET
}

/** Runs a document's sign-in when there is room for one more on its socket. */
export async function withinDocLimit<T>(l: SocketLimits | undefined, name: string, signIn: () => Promise<T>): Promise<T> {
  if (!l) return signIn()
  if (!l.docs.has(name) && l.docs.size >= MAX_DOCS_PER_SOCKET) {
    socketRateStats.refusedDocs++
    throw Object.assign(new Error('Too many documents on one connection'), { reason: 'too-many-documents' })
  }
  l.docs.add(name)
  try {
    return await signIn()
  } catch (err) {
    l.docs.delete(name)
    throw err
  }
}

/** The document's connection on this socket ended. */
export function forgetDoc(l: SocketLimits, name: string): void {
  l.docs.delete(name)
  l.names.delete(name)
}
