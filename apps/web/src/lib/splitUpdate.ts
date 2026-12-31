import * as Y from 'yjs'

export const MAX_UPDATE = 1024 * 1024
/**
 * The server closes a connection that sends more than 2 MB at once (collab.ts, MAX_PAYLOAD), and says so in a way Hocuspocus
 * takes for good. Less a little for the document's name around the update.
 */
export const MAX_PIECE = 2 * MAX_UPDATE - 1024

type Struct = { id: { client: number; clock: number }; length: number; content?: unknown; write: (encoder: unknown, offset: number) => void }
type Piece = { clock: number; bytes: Uint8Array }

const encode = (s: Struct, content: unknown, from: number): Piece => {
  const enc = new Y.UpdateEncoderV1()
  // the struct itself stays as it is: only what is written of it is another
  const part = content === s.content ? s : (Object.create(s, { content: { value: content } }) as Struct)
  part.write(enc, from)
  return { clock: s.id.clock + from, bytes: enc.toUint8Array() }
}

/**
 * One struct as pieces of at most `max` bytes. Text can be cut anywhere: each part follows the one before, as when Yjs itself
 * cuts it because somebody types into it. `gone`: it was deleted, so that it was there is all that has to be said.
 */
function piecesOf(s: Struct, max: number, gone: () => boolean): Piece[] {
  const whole = encode(s, s.content, 0)
  if (whole.bytes.byteLength + HEADER <= max) return [whole]
  if (gone()) return [encode(s, new Y.ContentDeleted(s.length), 0)]
  if (!(s.content instanceof Y.ContentString)) return [whole]
  const { str } = s.content
  const out: Piece[] = []
  // three bytes at most for each unit; the ids of its neighbours go in front
  const step = Math.max(2, Math.floor((max - 3 * HEADER) / 3))
  for (let from = 0, to = 0; from < str.length; from = to) {
    to = Math.min(str.length, from + step)
    // not between the two halves of one character
    if (to < str.length && (str.charCodeAt(to - 1) & 0xfc00) === 0xd800) to--
    out.push(encode(s, new Y.ContentString(str.slice(0, to)), from))
  }
  return out
}

/**
 * A Yjs update as several, each at most `max` bytes, to be applied in any order (docs/adr/3046-*, 3115-*). A single value that is
 * larger (a picture pasted as text into a block) goes alone if the server takes it at all; null when it does not.
 */
export function splitUpdate(update: Uint8Array, max = MAX_UPDATE): Uint8Array[] | null {
  if (update.byteLength <= max) return [update]
  const { structs, ds } = Y.decodeUpdate(update) as unknown as { structs: Struct[]; ds: { clients: Map<number, { clock: number; len: number }[]> } }
  const out: Uint8Array[] = []
  const isGone = (s: Struct) => (ds.clients.get(s.id.client) ?? []).some((d) => d.clock <= s.id.clock && s.id.clock + s.length <= d.clock + d.len)
  // runs of one client: what a part consists of, each with a header of its own
  let runs: { client: number; clock: number; pieces: Uint8Array[] }[] = []
  let size = 0
  const end = () => {
    if (runs.length) out.push(join([uint(runs.length), ...runs.flatMap((r) => [uint(r.pieces.length), uint(r.client), uint(r.clock), ...r.pieces]), uint(0)]))
    runs = []
    size = 0
  }
  for (const s of structs) {
    for (const { clock, bytes } of piecesOf(s, max, () => isGone(s))) {
      if (bytes.byteLength + HEADER > Math.max(max, MAX_PIECE)) return null
      if (size + bytes.byteLength + HEADER > max) end()
      let run = runs[runs.length - 1]
      if (run?.client !== s.id.client) {
        runs.push((run = { client: s.id.client, clock, pieces: [] }))
        size += HEADER
      }
      run.pieces.push(bytes)
      size += bytes.byteLength
    }
  }
  end()
  // what was deleted, last: 10 bytes for each stretch at most
  const gone = [...ds.clients].flatMap(([client, items]) => items.map((d) => ({ client, ...d })))
  for (let i = 0; i < gone.length; i += DELETIONS) {
    const some = gone.slice(i, i + DELETIONS)
    out.push(join([uint(0), uint(some.length), ...some.flatMap((d) => [uint(d.client), uint(1), uint(d.clock), uint(d.len)])]))
  }
  return out
}

/** room for the numbers in front of a run */
const HEADER = 32
const DELETIONS = 20_000

/** lib0's variable-length number */
function uint(n: number): Uint8Array {
  const b: number[] = []
  while (n > 127) {
    b.push(128 | n % 128)
    n = Math.floor(n / 128)
  }
  b.push(n)
  return Uint8Array.from(b)
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.byteLength
  }
  return out
}
