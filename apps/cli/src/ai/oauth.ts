import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { CliError, EXIT } from './errors'
import { homeFile, lock, LockBusy } from './files'
import { request } from './net'
import { LOGIN_HINT, readAgentFile, saveConnection } from './store'
import type { Connection } from './store'

/**
 * Sign in as an AI connection the way Claude Code does (docs/adr/2621-*): dynamic client
 * registration, PKCE (S256) and a redirect to a port on this machine. The person allows it, picks
 * read or read and write and what it may see on the server's consent screen.
 */

const CONSENT_WAIT_MS = 5 * 60_000
const b64url = (b: Buffer) => b.toString('base64url')

interface TokenAnswer {
  access_token?: unknown
  refresh_token?: unknown
  expires_in?: unknown
  error?: unknown
  error_description?: unknown
}

async function tokenRequest(server: string, form: Record<string, string>): Promise<{ status: number; body: TokenAnswer }> {
  const res = await request(server, '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
    timeoutMs: 20_000,
  })
  const body = (await res.json().catch(() => ({}))) as TokenAnswer
  return { status: res.status, body }
}

const words = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').slice(0, 300) : '')

function fromAnswer(body: TokenAnswer): Pick<Connection, 'access' | 'refresh' | 'expiresAt'> | null {
  if (typeof body.access_token !== 'string') return null
  const sec = typeof body.expires_in === 'number' && body.expires_in > 0 ? body.expires_in : 3600
  return {
    access: body.access_token,
    ...(typeof body.refresh_token === 'string' ? { refresh: body.refresh_token } : {}),
    expiresAt: Date.now() + sec * 1000,
  }
}

/** Open the address in the person's browser. False when there is none to open (SSH, no display). */
export function openBrowser(url: string): boolean {
  const own = process.env.BROWSER?.trim()
  if (own === 'none') return false
  let cmd: string
  let args = [url]
  if (own) cmd = own
  else if (process.env.SSH_CONNECTION || process.env.SSH_TTY) return false
  else if (process.platform === 'darwin') cmd = 'open'
  else if (process.platform === 'win32') {
    cmd = 'rundll32'
    args = ['url.dll,FileProtocolHandler', url]
  } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) cmd = 'xdg-open'
  else return false
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true })
    p.on('error', () => {}) // the address is printed as well
    p.unref()
    return true
  } catch {
    return false
  }
}

/** Wait on 127.0.0.1 for the consent screen's answer. */
async function listen(state: string): Promise<{ redirectUri: string; code: Promise<string>; close: () => void }> {
  let ok: (code: string) => void
  let bad: (err: Error) => void
  const code = new Promise<string>((res, rej) => {
    ok = res
    bad = rej
  })
  code.catch(() => {}) // reported where it is awaited
  const srv = createServer((req, res) => {
    const say = (status: number, text: string) =>
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' }).end(`${text}\n`)
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method !== 'GET' || u.pathname !== '/callback') return void say(404, 'Not found')
    // someone else's answer (another tab, another page on this machine) does not end the wait
    if (u.searchParams.get('state') !== state) return void say(400, 'This answer does not belong to the login that is waiting.')
    const got = u.searchParams.get('code')
    if (got) {
      say(200, 'inklingctl is connected. You can close this window.')
      ok(got)
    } else {
      say(200, 'The connection was not allowed. You can close this window.')
      const why = u.searchParams.get('error')
      bad(new CliError(EXIT.AUTH, why === 'access_denied' ? 'the connection was not allowed in the browser' : `the server answered ${words(why) || 'without a code'}`))
    }
  })
  await new Promise<void>((res, rej) => {
    srv.once('error', rej)
    srv.listen(0, '127.0.0.1', res)
  })
  const timer = setTimeout(() => bad(new CliError(EXIT.AUTH, 'nobody allowed the connection within 5 minutes; run `inklingctl login` again')), CONSENT_WAIT_MS)
  return {
    redirectUri: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/callback`,
    code,
    close: () => {
      clearTimeout(timer)
      srv.close()
      srv.closeIdleConnections()
    },
  }
}

export async function browserLogin(server: string, opts: { name: string; readOnly: boolean; open: boolean; say: (line: string) => void }): Promise<Connection> {
  const verifier = b64url(randomBytes(32))
  const state = b64url(randomBytes(24))
  const back = await listen(state)
  try {
    const reg = await request(server, '/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        client_name: opts.name,
        redirect_uris: [back.redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
      timeoutMs: 20_000,
    })
    const client = (await reg.json().catch(() => null)) as { client_id?: unknown; error_description?: unknown } | null
    if (!reg.ok || typeof client?.client_id !== 'string') {
      const why = words(client?.error_description)
      throw new CliError(reg.status === 429 || reg.status === 503 ? EXIT.LIMIT : EXIT.FAILED, why || `${server} did not register this client (HTTP ${reg.status}); is it an Inkling server?`)
    }
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: client.client_id,
      redirect_uri: back.redirectUri,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
      state,
      scope: opts.readOnly ? 'read' : 'read write',
    })
    const url = `${server}/oauth/authorize?${q.toString()}`
    const opened = opts.open && openBrowser(url)
    opts.say(`${opened ? 'Allow the connection in the browser that opened. If none did, open' : 'Open this address in a browser and allow the connection'}:\n${url}`)
    const code = await back.code
    const { status, body } = await tokenRequest(server, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: back.redirectUri,
      client_id: client.client_id,
    })
    const got = status === 200 ? fromAnswer(body) : null
    if (!got) throw new CliError(EXIT.AUTH, `the server did not give a token: ${words(body.error_description) || `HTTP ${status}`}`)
    return { kind: 'oauth', clientId: client.client_id, name: opts.name, ...got }
  } finally {
    back.close()
  }
}

/** Renew this long before the token runs out. */
const EARLY_MS = 60_000

export const expiring = (c: Connection) => c.kind === 'oauth' && !!c.refresh && (c.expiresAt ?? 0) - Date.now() < EARLY_MS

/**
 * A fresh access token. The refresh token works once, and using an old one again ends the whole
 * connection (the server takes it for theft), so runs that happen at the same time take turns: the
 * second finds the token the first one saved.
 */
export async function refresh(server: string, held: Connection): Promise<Connection> {
  let release: () => void
  try {
    release = await lock(homeFile('agent.lock'), 30_000)
  } catch (err) {
    if (err instanceof LockBusy) throw new CliError(EXIT.FAILED, `another inklingctl (process ${err.pid}) is renewing the connection and does not finish; try again`)
    // nowhere to save the next refresh token: do not spend this one
    if ((held.expiresAt ?? 0) > Date.now()) return held
    throw new CliError(EXIT.AUTH, `the token ran out and ${homeFile()} cannot be written to save a new one (${(err as Error).message}); allow writing there, or pass an ink_agt_ token in INKLING_TOKEN`)
  }
  try {
    const now = readAgentFile()?.connections[server]
    if (now?.ended) throw new CliError(EXIT.AUTH, `this connection has ended (${now.ended}): ${LOGIN_HINT}`)
    if (now && now.access !== held.access && !expiring(now)) return now
    const cur = now ?? held
    if (!cur.refresh) throw new CliError(EXIT.AUTH, `the connection ran out: ${LOGIN_HINT}`)
    const { status, body } = await tokenRequest(server, { grant_type: 'refresh_token', refresh_token: cur.refresh, ...(cur.clientId ? { client_id: cur.clientId } : {}) })
    const got = status === 200 ? fromAnswer(body) : null
    if (got) {
      const next: Connection = { ...cur, ...got }
      saveConnection(server, next)
      return next
    }
    if (status === 400 && (body.error === 'invalid_grant' || body.error === 'invalid_client')) {
      markEnded(server, cur, 'disconnected or expired')
      throw new CliError(EXIT.AUTH, `this connection has ended (disconnected or expired): ${LOGIN_HINT}`)
    }
    throw new CliError(status === 429 ? EXIT.LIMIT : EXIT.NETWORK, `the server did not renew the connection (HTTP ${status}); try again in a minute`)
  } finally {
    release()
  }
}

/** Remember the end and drop the secrets: later runs stop at once, and a dead token is not tried again (the server counts those towards an IP ban). */
export function markEnded(server: string, c: Connection, why: string): void {
  try {
    saveConnection(server, { kind: c.kind, access: '', ...(c.name ? { name: c.name } : {}), ended: why })
  } catch {
    // the answer to this run is the same
  }
}
