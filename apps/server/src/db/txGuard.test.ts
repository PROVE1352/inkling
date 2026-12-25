// What the transaction guard reports and what it lets through (docs/adr/2930-*), on a stand-in for the pool.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import type postgres from 'postgres'
import { installTxGuard, notAwaited, noteWait, takeTxFindings } from './txGuard'

const client = {
  begin: async (fn: (sql: unknown) => unknown) => fn({ unsafe: async () => [] }),
  unsafe: async (_query: string) => [] as unknown[],
}
const db = installTxGuard(client as unknown as postgres.Sql, () => ({
  // like drizzle: the query is sent when it is awaited, not when it is written
  select: (query: string) => ({ then: (done: (rows: unknown) => void, failed: (e: unknown) => void) => void client.unsafe(query).then(done, failed) }),
  transaction: (fn: (tx: { select: (q: string) => Promise<unknown[]> }) => unknown) =>
    client.begin((sql) => fn({ select: (q) => (sql as { unsafe: (q: string) => Promise<unknown[]> }).unsafe(q) })),
}))

describe('transaction guard', () => {
  it('lets queries outside a transaction, on the transaction itself, and after it pass', async () => {
    await db.select('one')
    let later!: () => Promise<void>
    await db.transaction(async (tx) => {
      await tx.select('two')
      later = async () => void (await db.select('three'))
    })
    await later()
    assert.deepEqual(takeTxFindings(), [])
  })

  it('reports a query on the pool with the place that wrote it, once', async () => {
    const helper = async () => db.select('SELECT 1')
    const run = () =>
      db.transaction(async (tx) => {
        await tx.select('fine')
        await helper()
      })
    for (let i = 0; i < 2; i++) await run()
    const found = takeTxFindings()
    assert.equal(found.length, 1, found.join('\n'))
    assert.match(found[0], /^the pool: SELECT 1 \| at db\/txGuard\.test\.ts:\d+ helper < db\/txGuard\.test\.ts:\d+ .* \| transaction opened at db\/txGuard\.test\.ts:\d+ /)
  })

  it('reports a second transaction, a password hash and a request to another server', async () => {
    const server = createServer((_req, res) => res.end('ok')).listen(0, '127.0.0.1')
    await new Promise((r) => server.once('listening', r))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    await db.transaction(async () => {
      await db.transaction(async () => undefined)
      noteWait('a password hash')
    })
    await db.transaction(async () => void (await (await fetch(url)).text()))
    server.close()
    const found = takeTxFindings().map((f) => f.split(' | ')[0])
    assert.ok(found.includes('a second transaction') && found.includes('a password hash') && found.includes('a request to another server'), found.join('\n'))
  })

  it('lets work through that the transaction starts and does not wait for', async () => {
    await db.transaction(async () => {
      notAwaited(() => void db.select('store'))
      await new Promise((r) => setImmediate(r))
    })
    assert.deepEqual(takeTxFindings(), [])
  })
})
