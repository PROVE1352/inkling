// The id of a page a device made before the server knew of it (docs/adr/3040-*).
//
// The device does not send an id. It sends a key, and both sides derive the id from the key and the
// signed-in account: SHA-256, the first 16 bytes, marked as a version 8 UUID. So a request can only name
// pages its own account made this way: never somebody else's page, never one the server numbered itself
// (version 4), and no answer says whether such an id exists. The same key again is the same page.
//
// The hash is written out because the browser needs it without `crypto.subtle`, which is missing on a
// plain-http address in a home network, and synchronously, before anything is stored.

// this package is compiled without the types of a browser or of Node; both have these
declare const TextEncoder: new () => { encode: (text: string) => Uint8Array }
declare const crypto: { getRandomValues: (into: Uint8Array) => Uint8Array }

/** 128 random bits as hex, or `workspaceKey` for the one page per workspace that every device must agree on. */
export const CLIENT_KEY_RE = /^[0-9a-f]{32}$/

const K = new Uint32Array(64)
const H0 = new Uint32Array(8)
{
  // the first 32 bits of the fractional parts of the cube and square roots of the first 64 primes
  const frac = (x: number) => ((x - Math.floor(x)) * 0x100000000) | 0
  let n = 0
  for (let p = 2; n < 64; p++) {
    let prime = true
    for (let d = 2; d * d <= p; d++) if (p % d === 0) prime = false
    if (!prime) continue
    if (n < 8) H0[n] = frac(Math.sqrt(p))
    K[n++] = frac(Math.cbrt(p))
  }
}

/** SHA-256 of a short text (UTF-8). */
export function sha256(text: string): Uint8Array {
  const input = new TextEncoder().encode(text)
  const bytes = new Uint8Array(((input.length + 8) >> 6) * 64 + 64)
  bytes.set(input)
  bytes[input.length] = 0x80
  const view = new DataView(bytes.buffer)
  view.setUint32(bytes.length - 4, input.length * 8)
  const h = H0.slice()
  const w = new Uint32Array(64)
  const rot = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(at + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = w[i - 16] + s0 + w[i - 7] + s1
    }
    let [a, b, c, d, e, f, g, x] = h
    for (let i = 0; i < 64; i++) {
      const t1 = (x + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      x = g
      g = f
      f = e
      e = (d + t1) | 0
      d = c
      c = b
      b = a
      a = (t1 + t2) | 0
    }
    ;[a, b, c, d, e, f, g, x].forEach((v, i) => (h[i] += v))
  }
  const out = new Uint8Array(32)
  const o = new DataView(out.buffer)
  h.forEach((v, i) => o.setUint32(i * 4, v))
  return out
}

const hex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('')

/** The page id that `key` stands for when `userId` sends it. */
export function clientPageId(userId: string, key: string): string {
  const b = sha256(`inkling:page:${userId}:${key}`).slice(0, 16)
  b[6] = (b[6] & 0x0f) | 0x80
  b[8] = (b[8] & 0x3f) | 0x80
  const s = hex(b)
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}

/** A new random key. `crypto.getRandomValues` works without https, `randomUUID` does not. */
export function newClientKey(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)))
}

/** The key every device of a person derives for one purpose in a workspace (`n`: the next one, after a trashed one). */
export function workspaceKey(purpose: string, workspaceId: string, n = 0): string {
  return hex(sha256(`inkling:${purpose}:${workspaceId}:${n}`).slice(0, 16))
}
