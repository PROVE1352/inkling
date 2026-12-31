import type { HocuspocusProviderWebsocket } from '@hocuspocus/provider'

// The socket tries again at growing distances, up to 30 s. When this device's network comes back, or somebody looks at
// the tab again, the rest of that pause is only waiting (docs/adr/3045-*).

/** What of the socket this reads; `webSocket` is null while it waits for its next try. */
type State = Pick<HocuspocusProviderWebsocket, 'status' | 'shouldConnect' | 'webSocket'>
type Socket = State & {
  connect: () => Promise<unknown>
  on: (event: 'status', fn: (e: { status: string }) => void) => unknown
  configuration: { delay: number; minDelay: number }
}

/** Between two tries. Its status then still says "connecting". One that is trying, connected or told to stop is not. */
export function isWaiting(ws: State): boolean {
  return ws.shouldConnect && ws.status !== 'connected' && !ws.webSocket
}

/** Tries within this time after being asked, each device at another moment: they may all have been away together. */
export const SPREAD_MS = 1_000
/** A server that is down is not asked more often than this, however often somebody changes tabs. */
export const APART_MS = 3_000

/** For one socket: a function that asks it to try now. */
export function createReconnect(ws: Socket, now: () => number = Date.now, random: () => number = Math.random): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  // every try counts, also those the socket makes by itself
  let tried = now()
  let tries = 0
  ws.on('status', ({ status }: { status: string }) => {
    if (status !== 'connecting') return
    tried = now()
    tries++
  })
  return () => {
    if (timer || !isWaiting(ws)) return
    const asked = tries
    timer = setTimeout(
      () => {
        timer = undefined
        // it may have tried by itself since it was asked
        if (tries !== asked || !isWaiting(ws)) return
        // connect() starts its pauses over, at a second. It reads them at once, so they are longer for this call only.
        const c = ws.configuration
        const { delay, minDelay } = c
        c.delay = c.minDelay = Math.max(APART_MS, minDelay)
        void ws.connect()
        Object.assign(c, { delay, minDelay })
      },
      Math.max(0, tried + APART_MS - now()) + random() * SPREAD_MS,
    )
  }
}

/**
 * For a token that may take long (the sync check, docs/adr/3046-*). The server closes a socket on which nobody has signed in
 * for 30 s, with a code after which Hocuspocus does not try again: a page with a socket of its own would stay unsent.
 * So once there is a token the socket is opened again; that asks for a token anew, and gets one.
 */
export function withSocket(token: () => Promise<string>, socket: () => Pick<Socket, 'shouldConnect' | 'connect'> | null): () => Promise<string> {
  return async () => {
    const t = await token()
    const ws = socket()
    if (ws && !ws.shouldConnect) void ws.connect()
    return t
  }
}
