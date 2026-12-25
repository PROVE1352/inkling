// How many transactions run at once, and who gets the place that becomes free (docs/adr/2931-*).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type postgres from 'postgres'
import { limitTransactions, READ_ONLY } from './txSlots'

/** A client whose transactions last until the test ends them. `r…` read, all others write. */
function client(all: number, each: number) {
  const open = new Map<string, (err?: Error) => void>()
  const started: string[] = []
  const c = {
    begin: (...args: string[]) => {
      const name = args[args.length - 1]
      started.push(name)
      return new Promise((done, fail) => open.set(name, (err) => (err ? fail(err) : done(name))))
    },
  }
  limitTransactions(c as unknown as postgres.Sql, { all, each })
  const turn = () => new Promise((r) => setImmediate(r))
  return {
    started,
    begin: async (...names: string[]) => {
      const p = names.map((n) => (n[0] === 'r' ? c.begin(READ_ONLY, n) : c.begin(n)))
      await turn()
      return p
    },
    end: async (name: string, err?: Error) => {
      open.get(name)!(err)
      await turn()
    },
  }
}

describe('places for transactions', () => {
  it('the next in line takes the place of one that ends, also of one that fails; none is lost', async () => {
    const c = client(2, 2)
    const [a, b, d, e] = await c.begin('a', 'b', 'd', 'e')
    const failed = assert.rejects(a, /broken/)
    assert.deepEqual(c.started, ['a', 'b'])
    await c.end('a', new Error('broken'))
    await failed
    assert.deepEqual(c.started, ['a', 'b', 'd'])
    await c.end('b')
    await c.end('d')
    await c.end('e')
    assert.deepEqual(await Promise.all([b, d, e]), ['b', 'd', 'e'])
    await c.begin('f', 'g', 'h')
    assert.deepEqual(c.started, ['a', 'b', 'd', 'e', 'f', 'g'])
  })

  it('writes leave room for a read and reads for a write', async () => {
    const c = client(4, 3)
    await c.begin('a', 'b', 'c', 'd', 'e', 'r1', 'r2')
    assert.deepEqual(c.started, ['a', 'b', 'c', 'r1'])
    await c.end('r1') // two writes wait longer, but writes have all they may have
    assert.deepEqual(c.started, ['a', 'b', 'c', 'r1', 'r2'])
    await c.end('a')
    assert.deepEqual(c.started.slice(5), ['d'])

    const s = client(4, 3)
    await s.begin('r1', 'r2', 'r3', 'r4', 'a')
    assert.deepEqual(s.started, ['r1', 'r2', 'r3', 'a'])
  })
})
