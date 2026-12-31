// The tunnel overlays (deploy/compose.tunnel*.yaml, docs/adr/3200-*): only the app goes out, nothing is
// published on the computer, the visitor's address is the real one, and the tunnel stays shut until the
// server is ready. Nothing is started here: `docker compose config` only reads the files, and the check runs
// in a shell with a made-up `wget`. Those two parts are skipped where Docker Compose or `sh` is missing.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (file: string) => readFileSync(path.join(repo, file), 'utf8').replace(/\r\n/g, '\n')
const overlay = read('deploy/compose.tunnel.yaml')
const cloudflare = read('deploy/compose.tunnel-cloudflare.yaml')

describe('tunnel overlay: the files', () => {
  it('pins the images and names their licences', () => {
    assert.match(overlay, /# Tailscale, BSD-3-Clause.*\n\s+image: tailscale\/tailscale:v\d+\.\d+\.\d+\n/)
    assert.match(cloudflare, /# cloudflared, Apache-2\.0.*\n\s+image: cloudflare\/cloudflared:\d{4}\.\d+\.\d+\n/)
  })

  it('serve.json opens port 443 and leads to the app only', () => {
    assert.deepEqual(JSON.parse(read('deploy/tunnel/serve.json')), {
      TCP: { 443: { HTTPS: true } },
      Web: { '${TS_CERT_DOMAIN}:443': { Handlers: { '/': { Proxy: 'http://app:3000' } } } },
      AllowFunnel: { '${TS_CERT_DOMAIN}:443': true },
    })
  })

  it('the example .env holds no key, and the default compose file knows nothing of a tunnel', () => {
    const example = read('.env.example')
    for (const k of ['TUNNEL_NAME', 'TS_AUTHKEY', 'TUNNEL_TOKEN']) assert.match(example, new RegExp(`^${k}=$`, 'm'), k)
    assert.doesNotMatch(read('compose.yaml'), /tunnel|TS_AUTHKEY/i)
  })
})

describe("tunnel overlay: the visitor's address", () => {
  const trust = /^\s+TRUST_PROXY: (\S+)$/m.exec(overlay)![1].split(',')
  const peer = '172.21.0.3' // the tunnel container

  it('is the one the tunnel names, not the tunnel itself and not one the visitor made up', async () => {
    const { trustedClientIp, _test } = await import('./guard')
    const list = _test.buildTrustList(trust)
    const app = Fastify({ trustProxy: trust })
    app.get('/ip', async (req) => req.ip)
    const seen = async (xff: string) => {
      const http = (await app.inject({ url: '/ip', remoteAddress: peer, headers: { 'x-forwarded-for': xff } })).body
      assert.equal(trustedClientIp(peer, xff, list), http, 'the collaboration socket sees the same address')
      return http
    }
    // Tailscale replaces the header with the visitor's address
    assert.equal(await seen('203.0.113.7'), '203.0.113.7')
    assert.equal(await seen('2001:db8::7'), '2001:db8::7')
    // Cloudflare adds the visitor's address after whatever the visitor sent
    assert.equal(await seen('10.0.0.5, 198.51.100.9'), '198.51.100.9')
    assert.equal(await seen('203.0.113.7, 127.0.0.1, 198.51.100.9'), '198.51.100.9')
    await app.close()
  })
})

const compose = (files: string[], env: Record<string, string>, dir: string) => {
  const envFile = path.join(dir, 'env')
  writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(''))
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(COMPOSE_|INKLING_|TS_|TUNNEL_|SIGNUP_|PUBLIC_URL|NODE_ENV|TRUST_PROXY|COOKIE_SECURE|POSTGRES_)/.test(k)))
  return spawnSync('docker', ['compose', '--env-file', envFile, ...files.flatMap((f) => ['-f', f]), 'config', '--format', 'json'], { cwd: repo, env: clean, encoding: 'utf8' })
}
const hasCompose = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' }).status === 0

describe('tunnel overlay: what compose makes of it', { skip: !hasCompose && 'needs docker compose' }, () => {
  type Service = { ports?: unknown[]; networks: Record<string, unknown>; environment: Record<string, string>; image: string }
  let dir = ''
  before(() => { dir = mkdtempSync(path.join(tmpdir(), 'inkling-tunnel-')) })
  after(() => rmSync(dir, { recursive: true, force: true }))

  // An .env that gets everything wrong: open sign-up, development mode, no trusted proxy
  const env = {
    INKLING_DATA_NAME: 'inkling', POSTGRES_PASSWORD: 'pw', PUBLIC_URL: 'https://inkling.example.ts.net', SIGNUP_REQUIRE_KEY: '0',
    NODE_ENV: 'development', TRUST_PROXY: 'false', COOKIE_SECURE: '0', TS_AUTHKEY: 'sentinel-authkey', TUNNEL_TOKEN: 'sentinel-token',
  }
  const base = ['compose.yaml', 'deploy/compose.tunnel.yaml']

  for (const [name, files] of [['Tailscale', base], ['Cloudflare', [...base, 'deploy/compose.tunnel-cloudflare.yaml']]] as const) {
    it(`${name}: no port on the computer, no way from the tunnel to the database or the backups`, () => {
      const r = compose([...files], env, dir)
      assert.equal(r.status, 0, r.stderr)
      const services = JSON.parse(r.stdout).services as Record<string, Service>
      assert.deepEqual(Object.keys(services).sort(), ['app', 'backup', 'db', 'tunnel', 'tunnel-check'])
      for (const [k, s] of Object.entries(services)) assert.deepEqual(s.ports ?? [], [], `${k} publishes a port`)
      assert.deepEqual(Object.keys(services.tunnel.networks), ['tunnel'])
      assert.deepEqual(Object.keys(services['tunnel-check'].networks), ['tunnel'])
      for (const k of ['db', 'backup']) assert.deepEqual(Object.keys(services[k].networks), ['default'], k)
      const { NODE_ENV, SIGNUP_REQUIRE_KEY, COOKIE_SECURE, TRUST_PROXY, PUBLIC_URL } = services.app.environment
      assert.deepEqual({ NODE_ENV, SIGNUP_REQUIRE_KEY, COOKIE_SECURE, TRUST_PROXY, PUBLIC_URL }, {
        NODE_ENV: 'production', SIGNUP_REQUIRE_KEY: '1', COOKIE_SECURE: '1', TRUST_PROXY: 'loopback,uniquelocal', PUBLIC_URL: env.PUBLIC_URL,
      })
      assert.doesNotMatch(r.stdout, /sentinel/, 'a key is in the configuration')
      assert.equal(services.tunnel.image.startsWith(name === 'Cloudflare' ? 'cloudflare/' : 'tailscale/'), true)
    })
  }

  it('without PUBLIC_URL compose refuses', () => {
    const r = compose(base, { ...env, PUBLIC_URL: '' }, dir)
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /PUBLIC_URL/)
  })

  it('without the overlay nothing of it is there', () => {
    const r = compose(['compose.yaml'], env, dir)
    assert.equal(r.status, 0, r.stderr)
    const c = JSON.parse(r.stdout) as { services: Record<string, Service>; networks: object; secrets?: object }
    assert.deepEqual(Object.keys(c.services).sort(), ['app', 'backup', 'db'])
    assert.deepEqual(Object.keys(c.networks), ['default'])
    assert.equal(c.secrets, undefined)
    assert.equal(c.services.app.environment.SIGNUP_REQUIRE_KEY, '0')
    assert.equal(c.services.app.ports?.length, 1)
  })
})

const hasSh = spawnSync('sh', ['-c', 'exit 0']).status === 0

describe('tunnel overlay: the check before the tunnel opens', { skip: !hasSh && 'needs sh' }, () => {
  // The text of tunnel-check's `command: - |` block, as compose hands it to the shell
  const block = /\n {4}command:\n {6}- \|\n((?: {8}.*\n)+)/.exec(overlay)![1]
  const script = block.replace(/^ {8}/gm, '').replaceAll('$$', '$')
  let dir = ''
  before(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'inkling-tunnel-'))
    writeFileSync(path.join(dir, 'wget'), '#!/bin/sh\n[ -n "$MODE" ] || exit 1\nprintf %s "$MODE"\n')
    chmodSync(path.join(dir, 'wget'), 0o755)
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  const ready = { delegated: false, signupKeyRequired: true, mailEnabled: false, setupPending: false }
  const run = (url: string, mode: object | null, name = 'inkling') => {
    // the made-up wget is put first inside the shell: on Windows `sh` sets a PATH of its own
    const r = spawnSync('sh', ['-c', `PATH="$(cd "$FAKE" && pwd):$PATH"\n${script}`], {
      env: { ...process.env, FAKE: dir.replaceAll('\\', '/'), PUBLIC_URL: url, TUNNEL_NAME: name, MODE: mode ? JSON.stringify(mode) : '' },
      encoding: 'utf8',
    })
    return { open: r.status === 0, text: r.stdout + r.stderr }
  }

  it('opens when an account exists and sign-up needs a key', () => {
    for (const url of ['https://inkling.tail1234.ts.net', 'https://inkling.tail1234.ts.net/', 'https://notes.example.com']) {
      const r = run(url, ready)
      assert.ok(r.open, r.text)
    }
    assert.ok(run('https://team-notes.tail1234.ts.net', ready, 'team-notes').open)
  })

  it('stays shut before the first account, with open sign-up, and when the app or an older one says nothing of it', () => {
    const shut = (mode: object | null, why: RegExp) => {
      const r = run('https://inkling.tail1234.ts.net', mode)
      assert.equal(r.open, false, r.text)
      assert.match(r.text, why)
    }
    shut({ ...ready, setupPending: true }, /no administrator account yet/)
    shut({ ...ready, signupKeyRequired: false }, /without a key/)
    shut({ signupKeyRequired: true }, /no administrator account yet/)
    shut({ ...ready, setupPending: true, instanceNotice: '"setupPending":false' }, /no administrator account yet/)
    shut(null, /does not answer/)
  })

  it('stays shut when the address cannot be the one of the tunnel', () => {
    for (const url of ['http://localhost:3000', 'https://', 'https://inkling.tail1234.ts.net:8443', 'https://inkling.tail1234.ts.net/notes', 'https://notes.tail1234.ts.net']) {
      const r = run(url, ready)
      assert.equal(r.open, false, url)
      assert.match(r.text, /PUBLIC_URL must/, url)
    }
  })
})
