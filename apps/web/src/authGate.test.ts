import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { meQueryOptions } from './api'
import { authGate, authRetryDelay, parseRetryAfter, shouldRetryAuth, type AuthQuery } from './lib/authGate'

// AUTH-429 (docs/adr/2615-*): only a 401 from /auth/me sends to /login; the request limit, a server
// error or no answer keep the screen waiting, and the query asks again by itself.
const realFetch = globalThis.fetch
const q = (over: Partial<AuthQuery>): AuthQuery => ({ data: undefined, error: null, failureReason: null, fetchStatus: 'idle', ...over })
const http = (status: number) => ({ status })

describe('authGate', () => {
  it('sends to /login only for a 401', () => {
    assert.equal(authGate(q({ error: http(401), failureReason: http(401) })), 'login')
    for (const s of [403, 404, 429, 500, 502, 503]) assert.equal(authGate(q({ error: http(s) })), 'unreachable', String(s))
    assert.equal(authGate(q({ error: new TypeError('Failed to fetch') })), 'unreachable')
  })

  it('keeps the screen when a refetch fails, except for a 401', () => {
    const data = { id: 'u' }
    assert.equal(authGate(q({ data, error: http(429) })), 'ok')
    assert.equal(authGate(q({ data, failureReason: http(503), fetchStatus: 'fetching' })), 'ok')
    assert.equal(authGate(q({ data, error: http(401) })), 'login')
    // right after signing in: the data was written by hand, the old 401 is still the last failure
    assert.equal(authGate(q({ data, failureReason: http(401) })), 'ok')
  })

  it('tells the first answer from a wait between tries', () => {
    assert.equal(authGate(q({ fetchStatus: 'fetching' })), 'loading')
    assert.equal(authGate(q({ fetchStatus: 'fetching', failureReason: http(429) })), 'unreachable')
    assert.equal(authGate(q({ fetchStatus: 'paused' })), 'unreachable')
  })

  it('retries what may pass and waits at least Retry-After', () => {
    for (const e of [http(429), http(500), http(503), new TypeError('x')]) assert.equal(shouldRetryAuth(e), true)
    for (const e of [http(401), http(403), http(404)]) assert.equal(shouldRetryAuth(e), false)
    const d = authRetryDelay(0, { status: 429, retryAfterMs: 42_000 })
    assert.ok(d >= 42_000 && d <= 43_000, String(d))
    assert.equal(authRetryDelay(0, http(500)), 1000)
    assert.equal(authRetryDelay(20, http(500)), 30_000)
    assert.equal(parseRetryAfter('7'), 7000)
    assert.equal(parseRetryAfter('Thu, 24 Dec 2026 10:00:05 GMT', Date.parse('2026-12-24T10:00:00Z')), 5000)
    assert.equal(parseRetryAfter(null), null)
    assert.equal(parseRetryAfter('soon'), null)
  })
})

describe('the /auth/me query', () => {
  afterEach(() => {
    globalThis.fetch = realFetch
  })

  function run(answers: (() => Response)[]) {
    let calls = 0
    globalThis.fetch = (async () => answers[Math.min(calls++, answers.length - 1)]()) as typeof fetch
    const client = new QueryClient()
    const observer = new QueryObserver(client, meQueryOptions())
    const seen: string[] = []
    const stop = observer.subscribe((r) => {
      const g = authGate(r)
      if (seen.at(-1) !== g) seen.push(g)
    })
    return {
      seen,
      calls: () => calls,
      end: () => {
        stop()
        client.clear()
      },
    }
  }
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
  const until = async (cond: () => boolean) => {
    const end = Date.now() + 5000
    while (!cond()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((r) => setTimeout(r, 10))
    }
  }

  it('a 429 is asked again after Retry-After and never reads as signed out', async () => {
    const started = Date.now()
    const t = run([
      json(429, { error: { code: 'RATE_LIMITED', message: 'x' } }, { 'retry-after': '1' }),
      json(200, { user: { id: 'u1', email: 'a@example.com', name: 'A', locale: null } }),
    ])
    try {
      await until(() => t.seen.at(-1) === 'ok')
      assert.ok(Date.now() - started >= 1000)
      assert.equal(t.calls(), 2)
      assert.ok(t.seen.includes('unreachable'), t.seen.join())
      assert.ok(!t.seen.includes('login'), t.seen.join())
    } finally {
      t.end()
    }
  })

  it('a 401 is final', async () => {
    const t = run([json(401, { error: { code: 'UNAUTHORIZED', message: 'x' } })])
    try {
      await until(() => t.seen.at(-1) === 'login')
      assert.equal(t.calls(), 1)
    } finally {
      t.end()
    }
  })
})
