import type postgres from 'postgres'

type Work = (sql: Sql) => unknown
/** The parts of postgres.js's transaction object that send something. */
interface Sql {
  unsafe: (...args: unknown[]) => { reject: (err: unknown) => void }
  savepoint: (fn: Work) => Promise<unknown>
}
interface State {
  over: boolean
}

/**
 * A transaction ends with its connection (docs/adr/2932-*). When the connection is cut in the middle (Postgres
 * restarts, or ends a transaction that did nothing for a minute), postgres.js 3.4 fails `begin` but lets the
 * code go on, and sends what it still asks for, and the ROLLBACK after it, down the same connection object. That
 * one belongs to the pool again: the statement is written on its own, outside any transaction, or the process
 * dies on a socket that is gone, and the connection never returns to the pool. So a transaction that is over
 * sends nothing: its next statement throws, and postgres.js never hears that the code came to its end.
 */
export function endWithConnection(client: postgres.Sql): void {
  const begin = client.begin as unknown as (...args: unknown[]) => Promise<unknown>
  Object.assign(client, {
    begin(...args: unknown[]) {
      const work = args.pop() as Work
      const state: State = { over: false }
      const whole = begin(...args, (sql: Sql) => tied(sql, work, state))
      const end = () => {
        state.over = true
      }
      whole.then(end, end)
      return whole
    },
  })
}

/**
 * An error of the driver after which the connection closes: Postgres said FATAL, or the socket failed
 * (`syscall`) or closed. The query hears it before `begin` does, and code that catches it may ask for more.
 */
function closes(err: unknown): boolean {
  const e = err as { severity?: unknown; code?: unknown; syscall?: unknown } | null | undefined
  return e?.severity === 'FATAL' || e?.code === 'CONNECTION_CLOSED' || e?.syscall !== undefined
}

async function tied(sql: Sql, work: Work, state: State): Promise<unknown> {
  const { unsafe, savepoint } = sql
  const check = () => {
    if (state.over) throw new Error('This transaction is over; its connection was closed or it has already ended')
  }
  sql.unsafe = (...args) => {
    check()
    const query = unsafe(...args)
    const { reject } = query
    query.reject = (err) => {
      if (closes(err)) state.over = true
      reject(err)
    }
    return query
  }
  sql.savepoint = async (fn) => {
    check()
    // the code's own error is not the connection's: a file that is missing has a `syscall` too
    let own: unknown
    const inner = (sp: Sql) =>
      tied(sp, fn, state).catch((err) => {
        own = err
        throw err
      })
    try {
      return await savepoint(inner)
    } catch (err) {
      if (err !== own && closes(err)) state.over = true
      throw err
    }
  }
  try {
    const result = await work(sql)
    if (!state.over) return result
  } catch (err) {
    // the connection may have closed at the moment this was thrown
    await new Promise((r) => setImmediate(r))
    if (!state.over) throw err
  }
  return new Promise(() => {})
}
