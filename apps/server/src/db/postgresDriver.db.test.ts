// What patches/postgres@3.4.9.patch changes in postgres.js (docs/adr/2934-*): when a connection is cut, every
// query it holds fails, and nothing of it is left for the next connection; a query that cannot be sent spoils no
// other; and what must work as before.
// A new version of the driver: drop the patch from pnpm-workspace.yaml and run this file. What passes needs no patch.
// run-tests: db-exclusive (holds many connections and expects answers within seconds)
// Run: cd apps/server && DATABASE_URL=postgres://… node ../../scripts/run-tests.mjs --db postgresDriver
import assert from 'node:assert/strict'
import net from 'node:net'
import { after, before, describe, it } from 'node:test'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import postgres from 'postgres'

const HAS_DB = !!process.env.DATABASE_URL
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('[db] postgres.js when connections are cut', { skip: !HAS_DB }, () => {
  if (!HAS_DB) return
  const real = new URL(process.env.DATABASE_URL!)
  /** The pool talks to Postgres through this server, which cuts connections as a network does. */
  const pairs = new Set<net.Socket>()
  const proxy = net.createServer((from) => {
    const to = net.connect(Number(real.port) || 5432, real.hostname)
    pairs.add(from)
    from.pipe(to)
    to.pipe(from)
    for (const s of [from, to]) {
      s.on('error', () => {})
      s.on('close', () => {
        pairs.delete(from)
        from.destroy()
        to.destroy()
      })
    }
  })
  const cut = (how: 'reset' | 'end', share = 1) => {
    for (const s of [...pairs]) if (Math.random() < share) how === 'reset' ? s.resetAndDestroy() : s.end()
  }

  const admin = postgres(real.href, { max: 1, onnotice: () => {} })
  const uncaught: unknown[] = []
  const note = (err: unknown) => void uncaught.push(err)
  const pools: postgres.Sql[] = []
  const pool = (max: number) => {
    const url = new URL(real)
    url.hostname = '127.0.0.1'
    url.port = String((proxy.address() as net.AddressInfo).port)
    const sql = postgres(url.href, { max, onnotice: () => {}, connect_timeout: 10 })
    pools.push(sql)
    return sql
  }
  before(async () => {
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()))
    await admin`CREATE TABLE driver_probe (id bigserial PRIMARY KEY, done boolean)`
    process.on('unhandledRejection', note)
  })
  after(async () => {
    process.off('unhandledRejection', note)
    await Promise.all(pools.map((p) => p.end({ timeout: 1 })))
    await admin`DROP TABLE driver_probe`
    await admin.end()
    proxy.close()
    cut('reset')
  })

  /** How it ended, or 'never' after `ms`. */
  const ending = (p: Promise<unknown>, ms = 4_000) =>
    Promise.race([p.then((v) => ({ v }), (err: unknown) => ({ err })), sleep(ms).then(() => 'never' as const)])

  for (const how of ['reset', 'end'] as const) {
    it(`${how}: what is asked as soon as a query has failed is answered or refused`, { timeout: 60_000 }, async () => {
      const sql = pool(1)
      for (let i = 0; i < 10; i++) {
        await sql`SELECT 1`
        const slow = sql`SELECT pg_sleep(5)`.execute()
        await sleep(20)
        const next = slow.catch(() => {
          // the socket has failed and is not closed yet
          return Promise.all([ending(sql`SELECT ${i}::int AS i`.then((r) => r[0].i)), ending(sql.begin((tx) => tx`SELECT ${i}::int AS i`).then((r) => r[0].i))])
        })
        cut(how)
        for (const end of (await next) as unknown[]) {
          assert.notEqual(end, 'never')
          if ('v' in (end as object)) assert.equal((end as { v: unknown }).v, i, 'the answer is its own')
        }
        assert.deepEqual(await ending(sql`SELECT 7 AS n`.then((r) => r[0].n)), { v: 7 }, 'and the pool works again soon')
      }
    })
  }

  it('a transaction, or a reserved connection, that was cut sends nothing more', { timeout: 60_000 }, async () => {
    const sql = pool(1)
    const late: unknown[] = []
    const whole = sql.begin(async (tx) => {
      await tx`INSERT INTO driver_probe (done) VALUES (false)`
      const waits = [ending(tx`SELECT pg_sleep(5)`), ending(tx`SELECT 1`), ending(tx`SELECT 2`)]
      await sleep(20)
      cut('reset')
      late.push(...(await Promise.all(waits)))
      late.push(await ending(tx`INSERT INTO driver_probe (done) VALUES (false)`))
    })
    assert.ok('err' in ((await ending(whole)) as object))
    await sleep(200)
    assert.equal(late.length, 4)
    for (const end of late) assert.ok(typeof end === 'object' && end !== null && 'err' in end, String(end))

    const own = await sql.reserve()
    await own`SELECT 1`
    cut('reset')
    await sleep(100)
    assert.ok('err' in ((await ending(own`INSERT INTO driver_probe (done) VALUES (false)`)) as object))
    own.release()
    assert.deepEqual(await ending(sql`SELECT 7 AS n`.then((r) => r[0].n)), { v: 7 })
    assert.equal((await admin`SELECT count(*)::int AS n FROM driver_probe`)[0].n, 0)
  })

  // the loop just ends, as if there were no more rows: the driver's way, patched or not
  it('a cursor whose connection is cut between two parts ends', { timeout: 30_000 }, async () => {
    const sql = pool(1)
    const read = (async () => {
      for await (const _ of sql`SELECT generate_series(1, 1000) AS n`.cursor(10)) {
        cut('reset')
        await sleep(100)
      }
    })()
    assert.notEqual(await ending(read), 'never')
    assert.deepEqual(await ending(sql`SELECT 7 AS n`.then((r) => r[0].n)), { v: 7 })
  })

  it('end() ends although the connection it waits for is cut', { timeout: 30_000 }, async () => {
    const sql = pool(2)
    const slow = ending(sql`SELECT pg_sleep(5)`)
    await sleep(100)
    const ended = sql.end()
    await sleep(50)
    cut('reset')
    assert.notEqual(await ending(ended), 'never')
    assert.ok('err' in ((await slow) as object))
  })

  it('under load: every query ends, with its own answer, and transactions are whole or not there', { timeout: 90_000 }, async () => {
    const sql = pool(14)
    let go = true
    let asked = 0
    const open = new Set<number>()
    const wrong: string[] = []
    const work = async (what: string, ask: (n: number) => Promise<number>) => {
      while (go) {
        const n = asked++
        open.add(n)
        await ask(n).then(
          (got) => void (got !== n && wrong.push(`${what} ${n} got ${got}`)),
          () => {},
        )
        open.delete(n)
        if (n % 5 === 0) await sleep(1)
      }
    }
    const change = (n: number) =>
      sql.begin(async (tx) => {
        const [r] = await tx`INSERT INTO driver_probe (done) VALUES (false) RETURNING id`
        await tx`UPDATE driver_probe SET done = true WHERE id = ${r.id}`
        return n
      }) as Promise<number>
    for (let i = 0; i < 20; i++) void work('change', change)
    for (let i = 0; i < 10; i++) void work('read', (n) => sql`SELECT ${n}::int AS n, pg_sleep(0.002)`.then((r) => r[0].n as number))
    for (let i = 0; i < 80; i++) {
      await sleep(90)
      cut(i % 3 ? 'reset' : 'end', 0.7)
    }
    go = false
    for (const until = Date.now() + 45_000; open.size && Date.now() < until; ) await sleep(50)
    assert.equal(open.size, 0, 'queries that were never answered')
    assert.deepEqual(wrong, [])
    assert.deepEqual([...(await admin`SELECT count(*)::int AS n FROM driver_probe WHERE NOT done`)], [{ n: 0 }], 'no half of a transaction is there')
  })

  it('nothing was left without a handler', () => {
    assert.deepEqual(uncaught, [])
  })
})

describe('[db] postgres.js otherwise', { skip: !HAS_DB, timeout: 60_000 }, () => {
  if (!HAS_DB) return
  const sql = postgres(process.env.DATABASE_URL!, { max: 3, onnotice: () => {} })
  after(() => sql.end())

  it('many queries down one connection, prepared or not, and one that fails between them', async () => {
    const answers = await Promise.allSettled(Array.from({ length: 300 }, (_, i) => (i === 150 ? sql`SELECT 1 / 0` : i % 2 ? sql`SELECT ${i}::int AS n` : sql.unsafe(`SELECT ${i} AS n`))))
    for (const [i, a] of answers.entries()) i === 150 ? assert.equal(a.status, 'rejected') : assert.equal(a.status === 'fulfilled' && a.value[0].n, i)
  })

  it('a query that cannot be sent fails alone, and the others get their answers', async () => {
    const one = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
    type On = postgres.Sql | postgres.TransactionSql
    const many = Array.from({ length: 65_600 }, (_, i) => i)
    const noValue = (on: On) => on`SELECT ${undefined as never}::int AS n`
    const tooMany = (on: On) => on.unsafe(`SELECT ${many.map((i) => `$${i + 1}`).join('+')}`, many)
    const good = (on: On, i: number) => on.unsafe(`SELECT ${i} AS n, pg_sleep(0.02)`).then((r) => r[0].n as number)
    const told = (p: Promise<unknown>) => p.then(() => 'answered', (e: { code?: string }) => e.code)
    const outcome = (on: On) =>
      Promise.race([Promise.all([told(noValue(on)), good(on, 1), told(noValue(on)), good(on, 2), told(tooMany(on)), good(on, 3)]), sleep(5_000).then(() => 'never')])
    const want = ['UNDEFINED_VALUE', 1, 'UNDEFINED_VALUE', 2, 'MAX_PARAMETERS_EXCEEDED', 3]
    try {
      assert.deepEqual(await outcome(one), want, 'on a new connection')
      const first = good(one, 0)
      assert.deepEqual(await outcome(one), want, 'behind another one')
      assert.equal(await first, 0)
      const own = await one.reserve()
      assert.deepEqual(await outcome(own), want, 'on a reserved connection')
      own.release()
      // a transaction fails with the statement, as after any error
      await assert.rejects(one.begin(async (tx) => void (await outcome(tx))), { code: 'UNDEFINED_VALUE' })
      assert.equal(await Promise.race([good(one, 7), sleep(3_000)]), 7)
    } finally {
      await one.end({ timeout: 1 })
    }
  })

  it('a transaction that begins behind a full line of queries is one', async () => {
    const one = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} })
    try {
      await one`CREATE TEMP TABLE line (n int)`
      for (const ahead of [98, 99, 100, 101, 250]) {
        const before = Array.from({ length: ahead }, (_, i) => one.unsafe(`SELECT ${i}`).execute())
        const tx = one.begin(async (t) => {
          await t`INSERT INTO line VALUES (${ahead})`
          return 'done'
        })
        const after = one`INSERT INTO line VALUES (${ahead + 1000})`.execute()
        assert.equal(await Promise.race([tx.catch((e: Error) => e.message), sleep(5_000)]), 'done', `behind ${ahead}`)
        await Promise.all([...before, after])
        await one`ROLLBACK` // would undo them if a BEGIN had been left open
        assert.equal((await one`SELECT count(*)::int AS n FROM line WHERE n IN (${ahead}, ${ahead + 1000})`)[0].n, 2, `behind ${ahead}`)
      }
    } finally {
      await one.end({ timeout: 1 })
    }
  })

  it('cursors to the end and left early, large results, arrays', async () => {
    let n = 0
    for await (const rows of sql`SELECT generate_series(1, 5000) AS n`.cursor(700)) n += rows.length
    assert.equal(n, 5000)
    for await (const rows of sql`SELECT generate_series(1, 5000) AS n`.cursor(10)) {
      assert.equal(rows.length, 10)
      break
    }
    const [big] = await sql`SELECT repeat('x', 20000000) AS x, ARRAY[1, 2] AS a`
    assert.equal(big.x.length, 20_000_000)
    assert.deepEqual(big.a, [1, 2])
  })

  it('transactions, savepoints and reserved connections', async () => {
    const got = await sql.begin(async (tx) => {
      await tx`CREATE TEMP TABLE t (n int) ON COMMIT DROP`
      await tx`INSERT INTO t VALUES (1)`
      await tx.savepoint(async (sp) => {
        await sp`INSERT INTO t VALUES (2)`
        throw new Error('back')
      }).catch(() => {})
      return (await tx`SELECT array_agg(n) AS n FROM t`)[0].n
    })
    assert.deepEqual(got, [1])
    const own = await sql.reserve()
    const pid = async () => (await own`SELECT pg_backend_pid() AS p`)[0].p
    assert.equal(await pid(), await pid())
    own.release()
    assert.equal((await Promise.all(Array.from({ length: 20 }, () => sql`SELECT 1 AS n`))).length, 20)
  })

  it('COPY in and out', async () => {
    const own = await sql.reserve()
    await own`CREATE TEMP TABLE c (n int)`
    await pipeline(Readable.from(['1\n2\n', '3\n']), await own`COPY c FROM STDIN`.writable())
    let out = ''
    for await (const chunk of await own`COPY c TO STDOUT`.readable()) out += chunk
    assert.equal(out, '1\n2\n3\n')
    await own`DROP TABLE c`
    own.release()
  })

  it('LISTEN goes on after its connection was cut', async () => {
    const heard: string[] = []
    let listening = 0
    await sql.listen('driver_probe', (m) => void heard.push(m), () => void listening++)
    await sql.notify('driver_probe', 'one')
    for (let i = 0; i < 100 && heard.length < 1; i++) await sleep(20)
    await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query ILIKE 'listen "driver_probe"%' AND pid <> pg_backend_pid()`
    for (let i = 0; i < 250 && listening < 2; i++) await sleep(20)
    await sql.notify('driver_probe', 'two')
    for (let i = 0; i < 100 && heard.length < 2; i++) await sleep(20)
    assert.deepEqual(heard, ['one', 'two'])
  })
})
