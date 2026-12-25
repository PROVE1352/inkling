import type postgres from 'postgres'

/** What `begin` gets for a transaction that only reads; Postgres refuses a write in it. */
export const READ_ONLY = 'read only'

/**
 * Transactions take a place before they ask the pool for a connection (docs/adr/2931-*). There are fewer places than
 * connections, so statements outside a transaction always find one, whatever the transactions wait for: a
 * page still opens while a long import holds its workspace and ten writes queue behind it. Neither
 * writes nor reads can take every place, so a search does not wait for those writes, and slow searches
 * leave room for a write. Without a place a transaction waits, as it did for a connection; the ones that
 * have a place end by the timeouts of the pool (index.ts).
 */
export function limitTransactions(client: postgres.Sql, places: { all: number; each: number }): void {
  const begin = client.begin as (...args: unknown[]) => Promise<unknown>
  type Kind = 'read' | 'write'
  const running = { read: 0, write: 0 }
  const waiting: { kind: Kind; go: () => void }[] = []
  const room = (kind: Kind) => running.read + running.write < places.all && running[kind] < places.each

  Object.assign(client, {
    async begin(...args: unknown[]) {
      const kind: Kind = args[0] === READ_ONLY ? 'read' : 'write'
      if (room(kind)) running[kind]++
      else await new Promise<void>((go) => waiting.push({ kind, go }))
      try {
        return await begin(...args)
      } finally {
        running[kind]--
        // the free place goes to the one that waited longest and may have it
        const next = waiting.findIndex((w) => room(w.kind))
        if (next >= 0) {
          const [w] = waiting.splice(next, 1)
          running[w.kind]++
          w.go()
        }
      }
    },
  })
}
