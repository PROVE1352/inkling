import { availableParallelism } from 'node:os'
import type { FastifyRequest } from 'fastify'
import { noteWait } from './db/txGuard'
import { tooMany } from './guard'
import { networkKey } from './ipPrefix'

/**
 * Password hashes run a few at a time (docs/adr/2844-*). Each argon2 call takes a thread of Node's pool
 * of four, a processor core and 19 MB, so a burst of sign-ins without a limit stops file reads and
 * everything else on the server. The rest wait; when there is no place left the request is refused with
 * 429 before anything about the account is decided, so the answer is the same for an address with an
 * account and one without.
 *
 * Who may wait:
 *   - people who are signed in have places of their own and go first; a few each;
 *   - everyone else shares one line. While half of it is free anybody may use it (a school or an office is
 *     one network); after that each network keeps to its share, so one network cannot fill the line.
 */
export const HASHES_AT_ONCE = availableParallelism() > 2 ? 2 : 1
/** Waiting requests of people who are not signed in: about two seconds of work at 60 ms a hash. */
export const LINE_MAX = 64
/** From this length on, a network with NETWORK_SHARE requests waiting gets no further place. */
export const LINE_BUSY = 32
export const NETWORK_SHARE = 8
export const PEOPLE_MAX = 16
export const PERSON_SHARE = 4
const RETRY_AFTER_S = 2

let running = 0
/** Test hook: hashes made and checked so far. */
export const hashStats = { done: 0 }
interface Line {
  waiting: (() => void)[]
  /** How many of them wait per network, or per person. */
  by: Map<string, number>
}
const people: Line = { waiting: [], by: new Map() }
const strangers: Line = { waiting: [], by: new Map() }

/** Who asks: the request, or null for the server's own hashes (made at boot, never refused). */
export type HashFor = FastifyRequest | null

/** The place in the line this request takes; 429 when there is none. */
function place(req: HashFor): { line: Line; key: string } {
  if (!req) return { line: people, key: '' }
  // req.user is set only after this request's own credential was checked (requireUser)
  if (req.user) {
    const key = req.user.id
    if (people.waiting.length >= PEOPLE_MAX || (people.by.get(key) ?? 0) >= PERSON_SHARE) throw tooMany(RETRY_AFTER_S)
    return { line: people, key }
  }
  const key = networkKey(req.ip)
  const n = strangers.waiting.length
  if (n >= LINE_MAX || (n >= LINE_BUSY && (strangers.by.get(key) ?? 0) >= NETWORK_SHARE)) throw tooMany(RETRY_AFTER_S)
  return { line: strangers, key }
}

export async function inHashLine<T>(req: HashFor, hash: () => Promise<T>): Promise<T> {
  noteWait('a password hash')
  if (running < HASHES_AT_ONCE) running++
  else {
    const { line, key } = place(req)
    line.by.set(key, (line.by.get(key) ?? 0) + 1)
    // woken by the one that finished, which leaves its place at work to this one
    await new Promise<void>((go) => line.waiting.push(go))
    const left = line.by.get(key)! - 1
    if (left > 0) line.by.set(key, left)
    else line.by.delete(key)
  }
  try {
    hashStats.done++
    return await hash()
  } finally {
    const next = people.waiting.shift() ?? strangers.waiting.shift()
    if (next) next()
    else running--
  }
}
