// The line for password hashes (docs/adr/2844-*): who gets a place when it is long, with hashes that are
// held by the test, so nothing here depends on time.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FastifyRequest } from 'fastify'
import { HASHES_AT_ONCE, inHashLine, LINE_BUSY, LINE_MAX, NETWORK_SHARE, PEOPLE_MAX, PERSON_SHARE } from './hashGate'
import { networkKey } from './ipPrefix'

const from = (ip: string) => ({ ip }) as FastifyRequest
const person = (id: string) => ({ ip: '198.51.100.7', user: { id } }) as unknown as FastifyRequest

/** Asks for one hash per request at once; nothing finishes before `release`. */
function crowd() {
  let open!: () => void
  const held = new Promise<void>((r) => (open = r))
  const all: Promise<unknown>[] = []
  const order: string[] = []
  return {
    order,
    /** true when it got a place, false when it was refused. */
    async ask(req: FastifyRequest | null, name = ''): Promise<boolean> {
      let refused = false
      all.push(inHashLine(req, async () => { await held; order.push(name) }).catch((e: { status?: number }) => { assert.equal(e.status, 429); refused = true }))
      await new Promise((r) => setImmediate(r))
      return !refused
    },
    async release() { open(); await Promise.all(all) },
  }
}

it('networks: IPv4 /24, IPv6 /48, mapped IPv4 as IPv4', () => {
  assert.equal(networkKey('203.0.113.9'), '203.0.113.0/24')
  assert.equal(networkKey('::ffff:203.0.113.9'), '203.0.113.0/24')
  assert.equal(networkKey('2001:db8:1:ab::5'), networkKey('2001:db8:1:ff::9'))
  assert.notEqual(networkKey('2001:db8:1:ab::5'), networkKey('2001:db8:2:ab::5'))
})

it('one network fills half of the line at most; others and people who are signed in still get in', async () => {
  const c = crowd()
  let attacker = 0
  for (let i = 0; i < 300; i++) if (await c.ask(from(`203.0.113.${i % 250}`), 'attacker')) attacker++
  assert.equal(attacker, HASHES_AT_ONCE + LINE_BUSY)
  let others = 0
  for (let i = 0; i < NETWORK_SHARE + 3; i++) if (await c.ask(from('192.0.2.5'), 'other')) others++
  assert.equal(others, NETWORK_SHARE)
  // even with the line full
  let more = 0
  for (let i = 0; i < 100; i++) if (await c.ask(from(`10.${i}.0.1`))) more++
  assert.equal(more, LINE_MAX - LINE_BUSY - NETWORK_SHARE)
  let mine = 0
  for (let i = 0; i < PERSON_SHARE + 3; i++) if (await c.ask(person('p'), 'person')) mine++
  assert.equal(mine, PERSON_SHARE)
  let people = mine
  for (let i = 0; i < 50; i++) if (await c.ask(person(`q${i}`))) people++
  assert.equal(people, PEOPLE_MAX)
  assert.equal(await c.ask(null), true) // the server's own
  await c.release()
  // people first, once the ones already at work are done
  assert.deepEqual(new Set(c.order.slice(HASHES_AT_ONCE, HASHES_AT_ONCE + PERSON_SHARE)), new Set(['person']))
})

it('a class of 34 behind one address signs in at once, and everything is free again after it', async () => {
  for (let round = 0; round < 2; round++) {
    const c = crowd()
    let ok = 0
    for (let i = 0; i < 34; i++) if (await c.ask(from('203.0.113.1'))) ok++
    assert.equal(ok, Math.min(34, HASHES_AT_ONCE + LINE_BUSY))
    await c.release()
  }
})

it('a hash that fails gives its place back', async () => {
  for (let i = 0; i < 100; i++) await assert.rejects(inHashLine(from('192.0.2.1'), async () => { throw new Error('no') }), /no/)
  assert.equal(await inHashLine(from('192.0.2.1'), async () => 'ok'), 'ok')
})

it('every route hands its request to hashPassword / verifyPassword', () => {
  const src = path.dirname(fileURLToPath(import.meta.url))
  const missing: string[] = []
  for (const f of readdirSync(src, { recursive: true }).map(String)) {
    if (!/^(routes|account)[\\/].*\.ts$/.test(f) || /test/i.test(f)) continue
    readFileSync(path.join(src, f), 'utf8').split('\n').forEach((line, i) => {
      if (/\b(hashPassword|verifyPassword|hashSharePassword|checkSharePassword|spendPasswordCheck)\((?!.*\breq\b)/.test(line) && !/^\s*(\*|\/\/)/.test(line)) missing.push(`${f}:${i + 1}`)
    })
  }
  // the throwaway hash made at boot
  assert.deepEqual(missing.filter((m) => !m.startsWith('account/loginId.ts')), [])
})
