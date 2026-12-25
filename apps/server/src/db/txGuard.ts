import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe } from 'node:diagnostics_channel'
import type postgres from 'postgres'

/**
 * Finds code that waits for something else while it holds a transaction (docs/adr/2930-*).
 *
 * A transaction keeps one of the pool's connections until it ends. Code inside it that asks the pool
 * for another one (`db` where `tx` was meant) works until as many requests as there are connections do
 * the same: then each waits for a connection only the others can give back, and the server answers
 * nobody. The same goes for a request to another server or a password hash awaited in a transaction:
 * its speed decides how long the connection and the row locks are held.
 *
 * On when the server runs from its sources (the tests, `pnpm dev`), never in the built server: there
 * `txGuard` is null and `noteWait` does nothing. A finding is printed when it happens and the process
 * ends with exit code 1, which fails the test file. How to fix one is in the ADR.
 */

interface OpenTx {
  /** Where it was opened. */
  from: string[]
  ended: boolean
  /** It used the pool, which may have opened a socket for that. */
  pool: boolean
  /** Uses of `db` inside it whose query has not been sent yet; a query is sent from a microtask, without its caller's stack. */
  uses: string[][]
}

const open = new AsyncLocalStorage<OpenTx>()
const seen = new Set<string>()

/** Server source frames above the caller, nearest first: `routes/pages.ts:12 name`. */
function frames(): string[] {
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 60
  const stack = new Error().stack ?? ''
  Error.stackTraceLimit = limit
  const out: string[] = []
  for (const line of stack.split('\n')) {
    const m = /apps\/server\/src\/([^\s():]+):(\d+)/.exec(line)
    if (!m || /^db\/(index|txEnd|txGuard|txSlots)\.ts$/.test(m[1])) continue
    const name = /^\s+at (?:async )?([\w$.<>]+) \(/.exec(line)?.[1]
    out.push(`${m[1]}:${m[2]}${name ? ` ${name}` : ''}`)
  }
  return out
}

function current(): OpenTx | undefined {
  const tx = open.getStore()
  return tx && !tx.ended ? tx : undefined
}

function report(what: string, at: string[], tx: OpenTx): void {
  const text = `${what} | at ${at.slice(0, 8).join(' < ') || '(unknown)'} | transaction opened at ${tx.from.slice(0, 4).join(' < ') || '(unknown)'}`
  if (seen.has(text)) return
  seen.add(text)
  console.error(`[tx-guard] ${text}`)
}

/** Says that the caller is about to wait for something slow that is not the database. */
export let noteWait: (what: string) => void = () => {}

/**
 * Runs `fn` as if it were outside the transaction: for work that is started in one and that the
 * transaction does not wait for. Every use says why that is so; there is no other way to be let through.
 */
export let notAwaited: <T>(fn: () => T) => T = (fn) => fn()

/** Findings so far; the guard's own test takes them so that they do not fail the process. */
export function takeTxFindings(): string[] {
  const out = [...seen]
  seen.clear()
  return out
}

/** Watches the pool. Changes `client` in place; the returned `db` must be the one the server uses. */
export function installTxGuard<D extends object>(client: postgres.Sql, makeDb: () => D): D {
  const { begin, unsafe } = client as unknown as Record<'begin' | 'unsafe', (...a: unknown[]) => unknown>
  Object.assign(client, {
    begin(...args: unknown[]) {
      const outer = current()
      if (outer) {
        outer.pool = true
        report('a second transaction', frames(), outer)
      }
      const tx: OpenTx = { from: frames(), ended: false, pool: false, uses: [] }
      const fn = args.pop() as (sql: unknown) => unknown
      const done = begin(...args, (sql: unknown) => open.run(tx, () => fn(sql))) as Promise<unknown>
      return done.finally(() => {
        tx.ended = true
      })
    },
    unsafe(query: string, ...rest: unknown[]) {
      const tx = current()
      if (tx && !query.startsWith('begin ')) {
        tx.pool = true
        report(`the pool: ${query.replace(/\s+/g, ' ').slice(0, 120)}`, tx.uses.shift() ?? frames(), tx)
      }
      return unsafe(query, ...rest)
    },
  })
  notAwaited = (fn) => open.exit(fn)
  noteWait = (what) => {
    const tx = current()
    if (tx) report(what, frames(), tx)
  }
  // Another server: fetch, and every other socket (http, SMTP) but those the pool opens for a use reported above.
  subscribe('undici:request:create', () => noteWait('a request to another server'))
  subscribe('net.client.socket', () => {
    if (!current()?.pool) noteWait('a connection to another server')
  })
  process.on('exit', () => {
    if (seen.size && !process.exitCode) process.exitCode = 1
  })
  const real = makeDb()
  return new Proxy(real, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target) as unknown
      if (typeof prop === 'symbol' || prop.startsWith('$') || prop === '_') return v
      const tx = current()
      if (tx && prop !== 'transaction') tx.uses.push(frames())
      return typeof v === 'function' ? v.bind(target) : v
    },
  })
}
