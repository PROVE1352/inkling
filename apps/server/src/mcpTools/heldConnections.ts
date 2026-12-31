import { AsyncLocalStorage } from 'node:async_hooks'
import { db } from '../db/index'

/** Jobs of their own that a request only starts (storing and indexing an open document, the notification worker): one at a time, on their own timers. */
const OWN_JOBS = /\/src\/(collab|snapshotStore|docIndexer|slack\/notify)\.ts/

/**
 * Test-only: finds statements that ask the pool for a second connection while their own transaction holds one. With ten
 * of them at once nobody gets one, and the whole server waits (docs/adr/2768-*). Patches `db` for the test process;
 * `take()` returns where it happened since the last call.
 */
export function watchHeldConnections(): { take: () => string[] } {
  const inside = new AsyncLocalStorage<{ open: boolean }>()
  const found = new Set<string>()
  const note = () => {
    if (!inside.getStore()?.open) return // work started in a transaction and still running after it holds nothing
    const at = (new Error().stack ?? '').replaceAll('\\', '/').split('\n').filter((l) => /\/src\//.test(l) && !/heldConnections|node_modules/.test(l))
    if (at.some((l) => OWN_JOBS.test(l))) return
    found.add(at.slice(0, 2).map((l) => l.replace(/^\s*at /, '').replace(/\(?\S*\/src\//, '(src/')).join(' < '))
  }
  const target = db as unknown as Record<string, (...args: unknown[]) => unknown>
  const transaction = db.transaction.bind(db) as (fn: (tx: unknown) => Promise<unknown>, cfg?: unknown) => Promise<unknown>
  target.transaction = (fn, cfg) => {
    note()
    const held = { open: true }
    return transaction((tx) => inside.run(held, () => (fn as (tx: unknown) => Promise<unknown>)(tx)), cfg).finally(() => (held.open = false))
  }
  for (const name of ['execute', 'select', 'selectDistinct', 'insert', 'update', 'delete']) {
    const orig = target[name].bind(db)
    target[name] = (...args) => {
      note()
      return orig(...args)
    }
  }
  return {
    take: () => {
      const out = [...found].sort()
      found.clear()
      return out
    },
  }
}
